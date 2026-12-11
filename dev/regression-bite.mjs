// 这一组探针不是"检查写得好"的证明，而是"检查真的能咬住 bug"的证明：
// 每个探针把 function/routes.mjs 改回出事的那一版（只做文本替换，改的是临时副本），
// 用同一条真实用例驱动它，看本地检查是否立刻回吐错误。改对了才继续，改错了就是假绿。
// 只是本地临时探针，不进发布包（dev/ 在 functionDirectory 之外）。
import { readFileSync, writeFileSync, rmSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';

const source = readFileSync(resolve(import.meta.dirname, '../function/routes.mjs'), 'utf8');

class BackendError extends Error {
  constructor(code, status) { super(code); this.code = code; this.status = status; }
}

function fakeStorage(initial = {}) {
  const map = new Map(Object.entries(initial));
  return {
    map,
    async download(path) {
      if (!map.has(path)) throw new BackendError('storage_object_not_found', 404);
      const held = map.get(path);
      return new Response(held.bytes, { status: 200, headers: { 'content-type': held.contentType } });
    },
    async upload(path, body, options = {}) {
      map.set(path, { bytes: new Uint8Array(await new Response(body).arrayBuffer()), contentType: options.contentType || 'application/octet-stream' });
      return { Key: path };
    },
    async remove(paths) { (Array.isArray(paths) ? paths : [paths]).forEach(p => map.delete(p)); return { ok: true }; },
  };
}

// 把改动后的 routes.mjs 落成临时文件再 import（query 参数防缓存），拿到就删。
async function loadRoutes(routesText, tag) {
  const tmp = resolve(import.meta.dirname, `.routes-probe-${tag}.mjs`);
  writeFileSync(tmp, routesText);
  const { application } = await import(pathToFileURL(tmp).href + '?probe=' + tag);
  rmSync(tmp, { force: true });
  return () => {
    const storage = fakeStorage();
    const handle = application({ storage, BackendError });
    const call = async (route, body, method = 'POST') => {
      const request = new Request('https://example.invalid/app' + route, {
        method, headers: { 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body),
      });
      try {
        const r = await handle({ request, user: null });
        return { status: r.status, body: r.status === 204 ? null : await r.json() };
      } catch (error) {
        if (error instanceof BackendError) return { status: error.status, body: { ok: false, error: error.code } };
        throw error;
      }
    };
    return { call, storage };
  };
}

let bites = 0;
function report(label, caught, detail) {
  if (caught) { bites++; console.log('  咬住  ' + label + '  <- ' + JSON.stringify(detail)); }
  else { console.log('  漏了  ' + label + '  <- ' + JSON.stringify(detail)); }
}

console.log('\n== 回归探针：把修复改回出事那一版，检查必须变红 ==\n');

// 探针 1 · 线上第一轮验收踩的坑：peek 里 instanceof BackendError 抢在"不存在"识别之前
{
  const broken = source.replace(
    '      if (isMissing(error)) return null;\n      if (error instanceof BackendError) throw error;',
    '      if (error instanceof BackendError) throw error;\n      if (isMissing(error)) return null;',
  );
  if (broken === source) { console.log('  探针 1 没有替换成功'); }
  else {
    const harness = await loadRoutes(broken, 'peek-order');
    const { call } = harness();
    const ghost = await call('/api/pair/join', { code: 'ZZZZ2222' });
    report('探针 1 恢复旧顺序后，"加入不存在的房间"漏出平台内部码',
      JSON.stringify(ghost.body).includes('storage_object_not_found'), ghost.body);
  }
}

// 探针 2 · 第六轮验收点出的缺陷：join 不验凭证，只报配对码就能抢到 B
{
  const broken = source.replace(
    /      const given = normalizeToken\(body\?\.token\);[\s\S]*?fail\('role_token_mismatch', 401\);\n      \}/,
    '      // 删掉凭证校验：这就是第六轮验收前线上跑着的行为\n',
  );
  if (broken === source) { console.log('  探针 2 没有替换成功'); }
  else {
    const harness = await loadRoutes(broken, 'no-token');
    const { call, storage } = harness();
    const created = await call('/api/pair/create', {});
    const stolen = await call('/api/pair/join', { code: created.body.code });
    report('探针 2 删掉凭证校验后，"只报配对码 join → 401"这条用例立刻变红',
      stolen.status === 200 && stolen.body.role === 'b', { status: stolen.status, body: stolen.body, keys: [...storage.map.keys()] });
  }
}

// 探针 3 · 第七轮验收点出的后门：create 把 B 的钥匙一起回给 A。
// 这是用户点名那条回归用例的"改回 bug 必须变红"版本：
// 只要 create 还回 token_b，A 就能拿它 join 自己的码并抢到 B。
{
  const broken = source.replace(
    'return Response.json({ ok: true, code, role: \'a\', token_a: room.token_a, created_at: now }, { status: 201 });',
    'return Response.json({ ok: true, code, role: \'a\', token_a: room.token_a, token_b: room.token_b, created_at: now }, { status: 201 });',
  );
  if (broken === source) { console.log('  探针 3 没有替换成功'); }
  else {
    const harness = await loadRoutes(broken, 'create-leaks-key');
    const { call } = harness();
    const created = await call('/api/pair/create', {});
    // A 只做一件事：把 create 响应里能读到的那个 16 位值当凭证交回去。
    const stolen = await call('/api/pair/join', { code: created.body.code, token: created.body.token_b });
    report('探针 3 让 create 重新回吐 token_b 后，"A 用 create 响应里的凭证 join → 401"立刻变红',
      stolen.status === 200 && stolen.body.role === 'b', { status: stolen.status, body: stolen.body });
  }
}

// 探针 4 · 上一轮自己抓到的坑：凭证存在状态对象里，于是 A 的一次同步把它写没了
{
  const broken = source
    .replace("write(code, 'a', { role: 'a', holding: false, opened_at: null, updated_at: now })",
      "write(code, 'a', { role: 'a', holding: false, opened_at: null, updated_at: now, token_a: room.token_a, token_b: room.token_b, invite: room.invite })")
    .replace('      const found = await storage.download(keyPath(code));',
      '      const found = await storage.download(slotPath(code, \'a\'));');
  if (broken === source) { console.log('  探针 4 没有替换成功'); }
  else {
    const { call, storage } = (await loadRoutes(broken, 'token-in-state'))();
    const created = await call('/api/pair/create', {});
    const { code, token_a: own } = created.body;
    // 邀请函从 key.json 读：两个版本都还写它，区别只在 peekRoom 去哪里找它。
    const invite = JSON.parse(new TextDecoder().decode(storage.map.get('pair/' + code + '/key.json').bytes)).invite;
    await call('/api/pair/state', { code, role: 'a', holding: true, token: own });   // A 按住一次
    const lateJoin = await call('/api/pair/join', { code, invite });
    report('探针 4 把凭证搬回状态对象后，"A 同步过之后 B 仍能兑现邀请函"立刻变红',
      lateJoin.status === 401, { join: lateJoin.body });
  }
}

console.log('\n' + (bites === 4 ? `四个坑都咬住了（${bites}/4）` : `只咬住 ${bites}/4 个，检查有盲区`) + '\n');
process.exit(bites === 4 ? 0 : 1);
