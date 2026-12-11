// 本地检查：本机没有 Deno，所以按 sites-building 的规程跑"credential-free handler check"
// —— 注入一个无凭证的假 Storage，驱动真实的 function/routes.mjs 本身。
// 这只证明业务路由的行为，不证明平台 Storage 真的连通（那一步要在部署后的站点上验）。
// 本文件在 dev/ 下，故意放在 functionDirectory 之外，不会被打进发布包。
import { application } from '../function/routes.mjs';

class BackendError extends Error {
  constructor(code, status) {
    super(code);
    this.code = code;
    this.status = status;
  }
}

function fakeStorage(initial = {}) {
  const map = new Map(Object.entries(initial));
  // 按线上实测的形状造假：对象不存在时平台抛的是 **BackendError 实例**（code+status），
  // 不是普通 Error。上一版假 Storage 抛普通 Error，所以本地 29 项全绿、线上却把
  // storage_object_not_found 直接漏进了响应。假依赖必须照抄真依赖的"类型"，不只照抄字段。
  const notFound = () => new BackendError('storage_object_not_found', 404);
  const exists = () => new BackendError('object_exists', 409);
  const calls = [];
  return {
    map,
    calls,
    async download(path) {
      calls.push({ op: 'download', path });
      if (!map.has(path)) throw notFound();
      const held = map.get(path);
      return new Response(held.bytes, { status: 200, headers: { 'content-type': held.contentType } });
    },
    async upload(path, body, options = {}) {
      calls.push({ op: 'upload', path, upsert: options.upsert });
      if (map.has(path) && options.upsert === false) throw exists();
      const buf = new Uint8Array(await new Response(body).arrayBuffer());
      map.set(path, { bytes: buf, contentType: options.contentType || 'application/octet-stream' });
      return { Key: path };
    },
    async remove(paths) {
      const list = Array.isArray(paths) ? paths : [paths];
      calls.push({ op: 'remove', paths: list });
      for (const path of list) if (!map.has(path)) throw notFound();
      for (const path of list) map.delete(path);
      return { ok: true, deleted: list.length };
    },
  };
}

function harness(options = {}) {
  const storage = options.storage || fakeStorage(options.initial);
  const handle = application({ storage, BackendError });
  const call = async (pathname, { method = 'POST', body, headers } = {}) => {
    const request = new Request('https://example.invalid' + pathname, {
      method,
      headers: { 'content-type': 'application/json', ...headers },
      body: body === undefined ? undefined : (typeof body === 'string' ? body : JSON.stringify(body)),
    });
    try {
      return { ctx: await handle({ request, user: null }), storage };
    } catch (error) {
      if (error instanceof BackendError) {
        return { ctx: { status: error.status, body: { ok: false, error: error.code } }, storage };
      }
      throw error;
    }
  };
  return { call, storage };
}

let failures = 0;
function check(label, condition, detail) {
  if (condition) {
    console.log('  PASS  ' + label);
  } else {
    failures++;
    console.log('  FAIL  ' + label + (detail === undefined ? '' : '  <- ' + JSON.stringify(detail)));
  }
}

const json = async response => (response.status === 204 ? null : response.json());

console.log('\n== 同频 路B 中转：本地 handler 检查（假 Storage） ==\n');

// 1. 只读路由
{
  const { call } = harness();
  const health = await call('/functions/v1/app/api/health', { method: 'GET' });
  check('health 返回 200 且带服务端时钟',
    health.ctx.status === 200 && (await json(health.ctx)).now > 0, health.ctx);
  const logical = await call('/app/api/health', { method: 'GET' });
  const physical = await call('/functions/v1/app-d' + '0'.repeat(32) + '/api/health', { method: 'GET' });
  check('逻辑名与物理名两种 pathname 都认',
    logical.ctx.status === 200 && physical.ctx.status === 200,
    { logical: logical.ctx.status, physical: physical.ctx.status });
  const unknown = await call('/app/api/nope', { method: 'GET' });
  check('未知路由 404', unknown.ctx.status === 404 && unknown.ctx.body.error === 'not_found', unknown.ctx.body);
}

// 2. create → invite → join → state → open 正常链路（两侧各自带自己那一半的凭证）
let code, tokenA, tokenB, invite;
{
  const { call, storage } = harness();
  const created = await call('/app/api/pair/create');
  const body = await json(created.ctx);
  code = body.code; tokenA = body.token_a;
  const slot = (role) => JSON.parse(new TextDecoder().decode(storage.map.get(`pair/${code}/${role}.json`).bytes));
  const room = () => JSON.parse(new TextDecoder().decode(storage.map.get(`pair/${code}/key.json`).bytes));
  invite = room().invite; tokenB = room().token_b;
  check('create 用 201 返回服务端生成的 8 位配对码与 role=a',
    created.ctx.status === 201 && /^[A-HJ-NP-Z2-9]{8}$/.test(code) && body.role === 'a', body);
  // 第七轮点出的后门：create 曾经把 token_b 回给 A，于是唯一知道配对码的人手里就握着另一半的钥匙。
  check('create 的响应里没有 token_b —— A 拿到的只有自己那半的凭证',
    !('token_b' in body) && /^[A-HJ-NP-Z2-9]{16}$/.test(tokenA || ''), body);
  check('B 的钥匙与邀请函只活在 key.json 里：状态对象 a.json 不含它们（否则会被高频覆写抹掉）',
    !JSON.stringify(slot('a')).includes(tokenB) && !JSON.stringify(slot('a')).includes(invite), slot('a'));
  check('钥匙不出现在任何状态响应投影里（view 是白名单，不是删除清单）',
    !JSON.stringify(await json((await call('/app/api/pair/state', { body: { code, role: 'a', holding: false, token: tokenA } })).ctx)).includes(tokenB));
  check('create 落下 a 与 key 两个对象，没有 b',
    storage.map.size === 2 && !storage.map.has(`pair/${code}/b.json`), [...storage.map.keys()]);

  const lonely = await json((await call('/app/api/pair/state', { body: { code, role: 'a', holding: true, token: tokenA } })).ctx);
  check('只有一个人时：paired=false、both_holding=false',
    lonely.paired === false && lonely.both_holding === false && lonely.peer === null, lonely);

  const noCred = await call('/app/api/pair/state', { body: { code, role: 'a', holding: true } });
  check('A 不带自己那半的凭证发状态 → 401（配对码不再等于身份）',
    noCred.ctx.status === 401 && noCred.ctx.body.error === 'role_token_mismatch', noCred.ctx.body);

  // 用户点名的回归用例：A 拿 create 响应里能读到的任何东西去 join。
  const stealWithOwn = await call('/app/api/pair/join', { body: { code, token: tokenA } });
  check('A 用自己的配对码 + 自己的 token_a 去 join B → 401，抢不到 B 的位置',
    stealWithOwn.ctx.status === 401 && stealWithOwn.ctx.body.error === 'role_token_mismatch', stealWithOwn.ctx.body);
  const impersonate = await call('/app/api/pair/join', { body: { code } });
  check('A 只报配对码 join → 401，且没有落下 b 对象（真 B 之后仍能正常加入）',
    impersonate.ctx.status === 401 && !storage.map.has(`pair/${code}/b.json`), impersonate.ctx.body);

  const inviteNoCred = await call('/app/api/pair/invite', { body: { code } });
  check('不带 A 凭证要邀请函 → 401：否则知道配对码的人能自己铸一张 B 的门禁卡',
    inviteNoCred.ctx.status === 401 && inviteNoCred.ctx.body.error === 'role_token_mismatch', inviteNoCred.ctx.body);
  const inv = await json((await call('/app/api/pair/invite', { body: { code, token: tokenA } })).ctx);
  const iFromPath = /(?:^|&)i=([A-HJ-NP-Z2-9]{16})/.exec(inv.b_path || '');
  check('invite 只回链接的后半，且里面是邀请函编号、不是钥匙',
    /^\?pair=[A-HJ-NP-Z2-9]{8}&i=[A-HJ-NP-Z2-9]{16}#demo$/.test(inv.b_path || '')
    && !inv.b_path.includes(tokenB) && iFromPath && iFromPath[1] === invite, inv);

  const wrongKey = await call('/app/api/pair/join', { body: { code, token: 'ABCDEFGHJKLMNPQR' } });
  check('凭证不对 → 401，不用 404 掩盖原因、也不给"房间已满"这种假解释',
    wrongKey.ctx.status === 401 && wrongKey.ctx.body.error === 'role_token_mismatch', wrongKey.ctx.body);

  const joined = await json((await call('/app/api/pair/join',
    { body: { code: code.slice(0, 4) + '-' + code.slice(4), invite: (iFromPath ? iFromPath[1] : '').toLowerCase() } })).ctx);
  tokenB = joined.token_b;
  check('B 点开邀请函（码带分隔符、编号大小写混写都认）→ 分配 role=b，钥匙在这一刻才交给他',
    joined.role === 'b' && /^[A-HJ-NP-Z2-9]{16}$/.test(tokenB || '') && tokenB === room().token_b, joined);
  check('join 立刻落下 b 对象（holding 初始为 false）', slot('b').holding === false);

  const third = await call('/app/api/pair/join', { body: { code, invite } });
  check('同一张邀请函重复兑现且上一位仍在同步 → 409 pair_full（邀请函不等于无限占位）',
    third.ctx.status === 409 && third.ctx.body.error === 'pair_full', third.ctx.body);
  check('第三人被拒时没有覆写已在场的 B 对象',
    slot('b').holding === false && storage.map.size === 3, [...storage.map.keys()]);
  // 这是线上那个坑的回归位：占位不再依赖 upsert:false 的错误形状。
  check('整条链路不使用 upsert:false（不把产品语义押在未文档化的冲突错误上）',
    storage.calls.every(item => item.upsert !== false),
    storage.calls.filter(item => item.upsert === false));

  const halfA = await json((await call('/app/api/pair/state', { body: { code, role: 'a', holding: true, token: tokenA } })).ctx);
  check('A 按住、B 未按：paired=true 但 both_holding=false',
    halfA.paired === true && halfA.both_holding === false && halfA.peer.holding === false, halfA);

  // 抢位的另一条路：不 join，直接冒充 b 发状态。校验必须发生在写之前，否则这条路照样能覆写 b.json。
  const forgedState = await call('/app/api/pair/state', { body: { code, role: 'b', holding: true } });
  check('绕过 join 直接发 role=b 的 state（无凭证）→ 401，且 b.json 没有被覆写',
    forgedState.ctx.status === 401 && forgedState.ctx.body.error === 'role_token_mismatch'
    && slot('b').holding === false, forgedState.ctx.body);

  const both = await json((await call('/app/api/pair/state', { body: { code, role: 'b', holding: true, token: tokenB } })).ctx);
  check('两边都按住：both_holding=true', both.both_holding === true && both.peer.holding === true, both);

  const firstOpen = await json((await call('/app/api/pair/open', { body: { code, role: 'a', token: tokenA } })).ctx);
  check('第一个人标记裂开时不删对象（要等两个人都打开）',
    firstOpen.peer_opened_at === null && firstOpen.cleared === false && storage.map.size === 3, firstOpen);
  const forgedOpen = await call('/app/api/pair/open', { body: { code, role: 'b' } });
  check('无凭证的 role=b open → 401，冒充者清不掉房间也开不了盖',
    forgedOpen.ctx.status === 401 && storage.map.size === 3, forgedOpen.ctx.body);
  const secondOpen = await json((await call('/app/api/pair/open', { body: { code, role: 'b', token: tokenB } })).ctx);
  check('第二个人带凭证标记后房间对象全部清空', secondOpen.cleared === true && storage.map.size === 0, secondOpen);
}

// 2b. 凭证与状态分对象存放的真实含义：A 的高频同步不能把 B 的钥匙写没。
{
  const { call, storage } = harness();
  const created = await json((await call('/app/api/pair/create')).ctx);
  const live = created.code, own = created.token_a;
  const room = () => JSON.parse(new TextDecoder().decode(storage.map.get(`pair/${live}/key.json`).bytes));
  const slotA = () => JSON.parse(new TextDecoder().decode(storage.map.get(`pair/${live}/a.json`).bytes));
  const key = room().token_b, ticket = room().invite;
  // 上一版把 token_b 塞在 a.json 里，于是 A 每 500ms 一次的 state 覆写直接把钥匙抹了：
  // 真 B 之后 join 永远 401。这条用例就是那个 bug 的回归位——先按住，再让对方进。
  await call('/app/api/pair/state', { body: { code: live, role: 'a', holding: true, token: own } });
  await call('/app/api/pair/state', { body: { code: live, role: 'a', holding: false, token: own } });
  check('A 同步过状态之后 a.json 仍然不含钥匙与邀请函（凭证不跟着状态走）',
    !JSON.stringify(slotA()).includes(key) && !JSON.stringify(slotA()).includes(ticket), slotA());
  const lateJoin = await json((await call('/app/api/pair/join', { body: { code: live, invite: ticket } })).ctx);
  check('A 已经按住又松开，B 之后仍能凭邀请函加入（不会被自己人的同步锁在门外）',
    lateJoin.role === 'b', lateJoin);
}

// 3. 输入校验与拒绝路径
{
  const { call, storage } = harness();
  const created = await json((await call('/app/api/pair/create')).ctx);
  const live = created.code;

  const badMethod = await call('/app/api/pair/create', { method: 'GET' });
  check('写路由的 GET 显式 405（不会落到 404 蒙混过去）',
    badMethod.ctx.status === 405 && badMethod.ctx.body.error === 'method_not_allowed', badMethod.ctx.body);
  const inviteMethod = await call('/app/api/pair/invite', { method: 'GET' });
  check('invite 也是写路由：GET 同样 405（它会改响应里能不能拿到转交凭据）',
    inviteMethod.ctx.status === 405 && inviteMethod.ctx.body.error === 'method_not_allowed', inviteMethod.ctx.body);

  const badCode = await call('/app/api/pair/join', { body: { code: 'AB' } });
  check('太短的配对码 400 invalid_code_format', badCode.ctx.status === 400 && badCode.ctx.body.error === 'invalid_code_format', badCode.ctx.body);

  const traversal = await call('/app/api/pair/join', { body: { code: '../../../../etc/passwd' } });
  check('路径遍历式配对码被格式校验挡掉（归一化后不成形）',
    traversal.ctx.status === 400 && traversal.ctx.body.error === 'invalid_code_format', traversal.ctx.body);

  const ghost = await call('/app/api/pair/join', { body: { code: 'ZZZZ2222' } });
  check('加入不存在的房间 404 pair_not_found，且平台的内部码不外泄',
    ghost.ctx.status === 404 && ghost.ctx.body.error === 'pair_not_found'
    && !JSON.stringify(ghost.ctx.body).includes('storage_object_not_found'), ghost.ctx.body);

  const noType = await call('/app/api/pair/join', { body: '{}', headers: { 'content-type': 'text/plain' } });
  check('非 JSON content-type 400', noType.ctx.status === 400, noType.ctx.body);

  const broken = await call('/app/api/pair/join', { body: '{oops', headers: { 'content-type': 'application/json' } });
  check('坏 JSON 400', broken.ctx.status === 400, broken.ctx.body);

  const huge = await call('/app/api/pair/state', { body: JSON.stringify({ code: live, role: 'a', holding: false, pad: 'x'.repeat(9000) }) });
  check('超大 body 413 payload_too_large', huge.ctx.status === 413 && huge.ctx.body.error === 'payload_too_large', huge.ctx.body);

  const notBool = await call('/app/api/pair/state', { body: { code: live, role: 'a', holding: 'yes' } });
  check('holding 不是布尔值 400', notBool.ctx.status === 400, notBool.ctx.body);

  const wrongRole = await call('/app/api/pair/state', { body: { code: live, role: 'c', holding: true } });
  check('role 不是 a/b 400', wrongRole.ctx.status === 400, wrongRole.ctx.body);

  check('被拒绝的请求没有在存储里留下任何新对象', storage.map.size === 2, [...storage.map.keys()]);
}

// 4. 对方记录过期：人走了不能算"还在按住"
{
  const stale = Date.now() - 99999;
  const KEY = 'ABCDEFGHIJKLMNOP';
  const storage = fakeStorage({
    'pair/AAAA2222/a.json': {
      contentType: 'application/json',
      bytes: new TextEncoder().encode(JSON.stringify({ role: 'a', holding: true, opened_at: null, updated_at: stale })),
    },
    'pair/AAAA2222/key.json': { contentType: 'application/json', bytes: new TextEncoder().encode(JSON.stringify({ token_b: KEY })) },
  });
  const { call } = harness({ storage });
  const seen = await json((await call('/app/api/pair/state', { body: { code: 'AAAA2222', role: 'b', holding: true, token: KEY } })).ctx);
  check('对方 holding 为真但记录已过期：peer.stale=true 且 both_holding=false',
    seen.peer.holding === true && seen.peer.stale === true && seen.both_holding === false, seen);
}

// 5. 刷新后的重新加入：不能把自己永久锁在门外
{
  const age = Date.now() - 99999;
  const KEY = 'QRSTUVWX23456789';
  const TICKET = 'AAAA2222BBBB3333';
  const OWN = 'ZZZZ9999YYYY8888';
  const room = (bRecord) => fakeStorage({
    'pair/BBBB3333/a.json': { contentType: 'application/json', bytes: new TextEncoder().encode(JSON.stringify({ role: 'a', holding: true, opened_at: null, updated_at: Date.now() })) },
    'pair/BBBB3333/key.json': { contentType: 'application/json', bytes: new TextEncoder().encode(JSON.stringify({ token_a: OWN, token_b: KEY, invite: TICKET })) },
    'pair/BBBB3333/b.json': { contentType: 'application/json', bytes: new TextEncoder().encode(JSON.stringify(bRecord)) },
  });
  const resumed = await harness({ storage: room({ role: 'b', holding: true, opened_at: null, updated_at: age }) })
    .call('/app/api/pair/join', { body: { code: 'BBBB3333', invite: TICKET } });
  const resumedBody = await json(resumed.ctx);
  check('上一位 B 早已停止同步 → 邀请函照样能兑现并接管，标记 resumed',
    resumed.ctx.status === 200 && resumedBody.resumed === true && resumedBody.token_b === KEY, resumedBody);

  const thief = await harness({ storage: room({ role: 'b', holding: true, opened_at: null, updated_at: age }) })
    .call('/app/api/pair/join', { body: { code: 'BBBB3333', token: 'ZZZZZZZZZZZZZZZZ' } });
  check('接管同样要正确凭证：掉线的 B 不等于位置对外开放',
    thief.ctx.status === 401 && thief.ctx.body.error === 'role_token_mismatch', thief.ctx.body);

  // A 的凭证不是万能钥匙：它既兑不了邀请函，也不能冒充 B 写状态。
  const ownAsTicket = await harness({ storage: room({ role: 'b', holding: true, opened_at: null, updated_at: age }) })
    .call('/app/api/pair/join', { body: { code: 'BBBB3333', invite: OWN } });
  check('拿 A 自己的凭证当邀请函兑现 → 401（两侧凭证不可互换）',
    ownAsTicket.ctx.status === 401 && ownAsTicket.ctx.body.error === 'role_token_mismatch', ownAsTicket.ctx.body);
  const ownAsB = await harness({ storage: room({ role: 'b', holding: false, opened_at: null, updated_at: age }) })
    .call('/app/api/pair/state', { body: { code: 'BBBB3333', role: 'b', holding: true, token: OWN } });
  check('拿 A 自己的凭证发 role=b 的 state → 401',
    ownAsB.ctx.status === 401 && ownAsB.ctx.body.error === 'role_token_mismatch', ownAsB.ctx.body);

  const busy = await harness({ storage: room({ role: 'b', holding: true, opened_at: null, updated_at: Date.now() }) })
    .call('/app/api/pair/join', { body: { code: 'BBBB3333', invite: TICKET } });
  check('对方还在同步 → 仍然 pair_full，不让第三人挤进来',
    busy.ctx.status === 409 && busy.ctx.body.error === 'pair_full', busy.ctx.body);

  const opened = await harness({ storage: room({ role: 'b', holding: false, opened_at: age, updated_at: age }) })
    .call('/app/api/pair/join', { body: { code: 'BBBB3333', invite: TICKET } });
  check('房间已经裂开过 → pair_already_open，接管也救不回来',
    opened.ctx.status === 409 && opened.ctx.body.error === 'pair_already_open', opened.ctx.body);
}

// 6. 存储故障不能被说成"配对码不对"或"已被别人占用"
{
  const broken = fakeStorage();
  broken.upload = async () => { throw new Error('provider exploded'); };
  const outageCreate = harness({ storage: broken });
  const failed = await outageCreate.call('/app/api/pair/create');
  check('create 遇到存储故障 → 503 storage_unavailable',
    failed.ctx.status === 503 && failed.ctx.body.error === 'storage_unavailable', failed.ctx.body);

  const readFail = fakeStorage();
  readFail.download = async () => { throw new Error('provider exploded'); };
  readFail.upload = async () => { throw new Error('provider exploded'); };
  const outageJoin = await harness({ storage: readFail }).call('/app/api/pair/join', { body: { code: 'AAAA2222' } });
  check('join 遇到存储故障 → 503，不谎报 pair_not_found',
    outageJoin.ctx.status === 503 && outageJoin.ctx.body.error === 'storage_unavailable', outageJoin.ctx.body);
}

console.log('\n' + (failures ? `FAIL ${failures} 项` : '全部通过') + '\n');
process.exit(failures ? 1 : 0);
