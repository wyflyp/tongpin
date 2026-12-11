// M3' 真双人通道验收：两个互不相干的 HTTP 客户端，走公网。A 只认识那 8 位配对码，
// B 只认识 A 转交给他的那张邀请函。这不是"同一台设备开两个标签页冒充两个人"——
// 两边连进程都不是同一个，唯一共享的东西是服务端的房间状态。用法：node tools/verify_pair_channel.mjs [base]
const BASE = (process.argv[2] || 'https://tongpin-mevf20jzzf5.qoder.zone').replace(/\/+$/, '');
const API = BASE + '/functions/v1/app';

// 网关对写请求做同源校验：不带 Origin 时实测 403 sites_gateway_origin_forbidden。
// 浏览器本来就自动带 Origin，脚本要当一个客户端就得带上同一个值——
// 这是补上浏览器自带的一环，不是绕过。
async function call(route, body, method = 'POST') {
  const t0 = Date.now();
  const response = await fetch(API + route, {
    method,
    headers: body ? { 'content-type': 'application/json', origin: BASE } : { origin: BASE },
    body: body ? JSON.stringify(body) : undefined,
    cache: 'no-store',
  });
  const text = await response.text();
  let json;
  try { json = JSON.parse(text); } catch { json = { raw: text.slice(0, 160) }; }
  return { status: response.status, body: json, ms: Date.now() - t0 };
}

const results = [];
function record(label, ok, detail) {
  results.push({ label, ok });
  console.log((ok ? '  PASS  ' : '  FAIL  ') + label + '   ' + JSON.stringify(detail));
}

console.log('\n== 同频 路B 真双人通道 · 线上验收 ==\n目标 ' + API + '\n');

// 0. Function 是否真的随发布挂上
const health = await call('/api/health', null, 'GET');
record('GET /api/health 200 且带服务端时钟',
  health.status === 200 && health.body.ok === true && health.body.now > 0,
  { status: health.status, ms: health.ms, body: health.body });

const foreign = await fetch(API + '/api/pair/create', {
  method: 'POST', headers: { 'content-type': 'application/json', origin: 'https://example.invalid' },
  body: '{}',
});
const foreignText = await foreign.text();
record('换个 Origin 的写请求被网关挡住（只说明这道门在，不等于隔离已经完备）',
  foreign.status === 403, { status: foreign.status, body: foreignText.slice(0, 120) });

// 1. 两台设备各自只知道自己的入口
const created = await call('/api/pair/create', {});
const code = created.body.code;
const keyA = created.body.token_a;
record('A 申请配对码 201，只拿到自己那一半的凭证 —— 响应里没有 B 的钥匙',
  created.status === 201 && /^[A-HJ-NP-Z2-9]{8}$/.test(code || '')
  && /^[A-HJ-NP-Z2-9]{16}$/.test(keyA || '') && !('token_b' in created.body),
  { status: created.status, code, role: created.body.role, keys: Object.keys(created.body).sort(), ms: created.ms });

// 第七轮验收点出的后门：create 曾经把 token_b 一起交给 A，于是"唯一知道配对码的人"
// 手里就握着另一半的钥匙。这条用例就是它的回归位。
const stealWithOwn = await call('/api/pair/join', { code, token: keyA });
record('A 用自己的码 + 自己的 token_a 去 join B → 401（两侧凭证不可互换）',
  stealWithOwn.status === 401 && stealWithOwn.body.error === 'role_token_mismatch', { status: stealWithOwn.status, body: stealWithOwn.body });

// 上一版这里用 'QQQQ1111' 当"乱猜的码"，结果收到 400：1 是抄写易混字符，
// 服务端在字符表里就没有它，压根没走到"查房间"那一步。所以两种拒绝分开验。
const badGuess = await call('/api/pair/join', { code: 'QQQQ1111' });
record('含易混字符的配对码：格式层就挡掉（400 invalid_code_format）',
  badGuess.status === 400 && badGuess.body.error === 'invalid_code_format', { status: badGuess.status, body: badGuess.body });

const ghostGuess = await call('/api/pair/join', { code: 'QQQQHHHH' });
record('格式合法但没人创建过的配对码：404 pair_not_found，内部存储码不外泄',
  ghostGuess.status === 404 && ghostGuess.body.error === 'pair_not_found'
  && !JSON.stringify(ghostGuess.body).includes('storage_object_not_found'),
  { status: ghostGuess.status, body: ghostGuess.body });

// 第六轮验收点出的缺陷：拿着配对码（甚至就是 A 本人）能不能直接抢下 B 那一半。
const steal = await call('/api/pair/join', { code });
record('只有配对码、没有任何凭证 → 401 role_token_mismatch，A 自己也抢不到 B',
  steal.status === 401 && steal.body.error === 'role_token_mismatch', { status: steal.status, body: steal.body });

const wrongKey = await call('/api/pair/join', { code, token: 'ABCDEFGHJKLMNPQR' });
record('凭证不对 → 401，不用 404 掩盖原因、也不给"房间已满"这种假解释',
  wrongKey.status === 401 && wrongKey.body.error === 'role_token_mismatch', { status: wrongKey.status, body: wrongKey.body });

// 邀请函：A 能开票，但票上不是钥匙；钥匙在 B 点开的那一刻才交给他。
const inviteNoCred = await call('/api/pair/invite', { code });
record('不带 A 凭证要邀请函 → 401（否则知道码的人能自己铸一张 B 的门禁卡）',
  inviteNoCred.status === 401 && inviteNoCred.body.error === 'role_token_mismatch', { status: inviteNoCred.status, body: inviteNoCred.body });
const invited = await call('/api/pair/invite', { code, token: keyA });
const inviteFromPath = /(?:^|&)i=([A-HJ-NP-Z2-9]{16})/.exec(invited.body.b_path || '');
const invite = inviteFromPath ? inviteFromPath[1] : null;
record('invite 只回链接的后半，且给出去的是邀请函编号、不是 B 的钥匙',
  invited.status === 200 && /^\?pair=[A-HJ-NP-Z2-9]{8}&i=[A-HJ-NP-Z2-9]{16}#demo$/.test(invited.body.b_path || '') && Boolean(invite),
  { status: invited.status, b_path: invited.body.b_path });

const joined = await call('/api/pair/join', { code: code.slice(0, 4) + '-' + code.slice(4), invite: (invite || '').toLowerCase() });
const keyB = joined.body.token_b;
record('B 点开邀请函（码带分隔符、编号大小写混写都认）→ role=b，钥匙在这一刻才交给他',
  joined.status === 200 && joined.body.role === 'b' && /^[A-HJ-NP-Z2-9]{16}$/.test(keyB || ''),
  { status: joined.status, body: { ...joined.body, token_b: keyB ? '<16 位，已取用>' : undefined } });

const third = await call('/api/pair/join', { code, invite });
record('同一张邀请函重复兑现且上一位仍在同步 → 409 pair_full（邀请函不等于无限占位）',
  third.status === 409 && third.body.error === 'pair_full', { status: third.status, body: third.body });

// 老版链接（直接放钥匙 ?t=）继续认：已经发出去的东西不能半路失效。
const legacy = await call('/api/pair/join', { code, token: keyB });
record('上一版直接放钥匙的链接仍然可用（不让已经发出去的东西半路失效）',
  legacy.status === 409 && legacy.body.error === 'pair_full', { status: legacy.status, body: legacy.body });

// 2. 只有一个人按住：不允许裂开
await call('/api/pair/state', { code, role: 'a', holding: true, token: keyA });
const forgedState = await call('/api/pair/state', { code, role: 'b', holding: true });
record('绕过 join 直接冒充 b 发状态（无凭证）→ 401，且没有把另一半写成"正在按住"',
  forgedState.status === 401 && forgedState.body.error === 'role_token_mismatch',
  { status: forgedState.status, body: forgedState.body });
const forgedA = await call('/api/pair/state', { code, role: 'a', holding: true });
record('A 不带自己那半的凭证发状态 → 401（配对码不再等于身份）',
  forgedA.status === 401 && forgedA.body.error === 'role_token_mismatch', { status: forgedA.status, body: forgedA.body });
const oneSide = await call('/api/pair/state', { code, role: 'b', holding: false, token: keyB });
record('A 按住、B 未按 → both_holding=false',
  oneSide.body.both_holding === false && oneSide.body.peer && oneSide.body.peer.holding === true,
  { peer: oneSide.body.peer, both_holding: oneSide.body.both_holding });
// 3. 两个人真的同时按住：跨进程看到彼此。
//    同一瞬间各发一次是不成立的断言——两边的"写自己 + 读对方"是并发跑的，
//    A 的读完全可能落在 B 的写之前（上一轮就是这样假失败：a=false、b=true）。
//    真机上是两台设备各 500ms 轮询一次，所以正确的验收是：并发按下之后，
//    下一轮双方都必须观察到 both_holding=true，并记下这一轮收敛用了多久。
const [firstA, firstB] = await Promise.all([
  call('/api/pair/state', { code, role: 'a', holding: true, token: keyA }),
  call('/api/pair/state', { code, role: 'b', holding: true, token: keyB }),
]);
const t0 = Date.now();
const [aSeen, bSeen] = await Promise.all([
  call('/api/pair/state', { code, role: 'a', holding: true, token: keyA }),
  call('/api/pair/state', { code, role: 'b', holding: true, token: keyB }),
]);
record('两边同时按住 → 下一轮两个进程都观察到 both_holding=true',
  aSeen.body.both_holding === true && bSeen.body.both_holding === true,
  {
    a: aSeen.body.both_holding, b: bSeen.body.both_holding,
    converged_in_ms: Date.now() - t0,
    first_round: { a: firstA.body.both_holding, b: firstB.body.both_holding },
    note: 'first_round 出现 false 属正常：两侧并发，读对方可能早于对方写入',
  });

// 钥匙只该交到真的把那一半接过去的人手上：A 侧的每一次响应都不该有它。
record('A 侧全部响应（create / invite / state / open 失败若干）里都读不到 B 的钥匙',
  ![created, invited, forgedA, firstA, aSeen, stealWithOwn, steal, wrongKey, third, forgedState].some(r => JSON.stringify(r.body).includes(keyB)),
  { checked: ['create', 'invite', 'state(a)', 'join/state 的失败响应'] });
// 邀请函编号和 B 的钥匙必须是两个值，否则"票"就是"钥匙"，A 手上等于又有了一把。
record('邀请函编号与 B 的钥匙是两个不同的值（票不是钥匙）',
  Boolean(invite) && Boolean(keyB) && invite !== keyB && invite !== keyA, { invite_head: (invite || '').slice(0, 4) + '…', key_head: (keyB || '').slice(0, 4) + '…' });

// 4. 一边松开，另一边不能算成"两个人"
await call('/api/pair/state', { code, role: 'a', holding: false, token: keyA });
const released = await call('/api/pair/state', { code, role: 'b', holding: true, token: keyB });
record('A 松开后 B 仍按住 → both_holding=false',
  released.body.both_holding === false, { peer: released.body.peer, both_holding: released.body.both_holding });

// 4.5 上一位 B 掉线（页面被系统冻结就不再同步）：不能把房间永久占住。
//     等待时长取服务端 stale_ms 之上一点，正好对应前端 autoJoin 的那一次重试间隔。
await new Promise(r => setTimeout(r, (health.body.stale_ms || 4000) + 400));
const takeover = await call('/api/pair/join', { code, token: keyB });
record('上一位 B 停止同步后允许接管（resumed=true），刷新不会把自己永久锁在门外',
  takeover.status === 200 && takeover.body.role === 'b' && takeover.body.resumed === true,
  { status: takeover.status, body: takeover.body });

// 4.6 接管这条路同样要有钥匙：掉线的 B 不等于位置对外开放。
const thiefAfterStale = await call('/api/pair/join', { code });
record('槽位空出来后，无钥匙的 join 仍然 401（不是"上一个 B 走了所以谁都能进"）',
  thiefAfterStale.status === 401 && thiefAfterStale.body.error === 'role_token_mismatch',
  { status: thiefAfterStale.status, body: thiefAfterStale.body });

// 5. 裂开标记与清理
const openA = await call('/api/pair/open', { code, role: 'a', token: keyA });
record('第一个人标记裂开时不删房间', openA.body.cleared === false, openA.body);
const forgedOpen = await call('/api/pair/open', { code, role: 'b' });
record('无凭证冒充 b 开盖 → 401，既清不掉房间也开不了盖',
  forgedOpen.status === 401 && forgedOpen.body.error === 'role_token_mismatch',
  { status: forgedOpen.status, body: forgedOpen.body });
const openB = await call('/api/pair/open', { code, role: 'b', token: keyB });
record('第二个人带凭证标记后房间对象清空', openB.body.cleared === true, openB.body);
const after = await call('/api/pair/join', { code, invite });
record('清空后同一配对码连邀请函都兑不动（404 pair_not_found，钥匙对象一起删掉了）',
  after.status === 404 && after.body.error === 'pair_not_found', { status: after.status, body: after.body });

// 6. 同步延迟：spike 定的门槛是 1500ms。用一间新开的双人房间量，量完双方标记清空，不留垃圾。
//    这一轮 A 侧也每轮多读一个凭证对象，所以 A/B 两侧分别采样。
const probeRoom = await call('/api/pair/create', {});
const probeCode = probeRoom.body.code;
const probeKeyA = probeRoom.body.token_a;
const probePath = (await call('/api/pair/invite', { code: probeCode, token: probeKeyA })).body.b_path || '';
const probeTicket = /i=([A-HJ-NP-Z2-9]{16})/.exec(probePath)?.[1];
const probeJoin = await call('/api/pair/join', { code: probeCode, invite: probeTicket });
const probeKeyB = probeJoin.body.token_b;
const samples = [];
for (let i = 0; i < 8; i++) {
  const probe = await call('/api/pair/state', { code: probeCode, role: 'a', holding: false, token: probeKeyA });
  samples.push(probe.ms);
  await new Promise(r => setTimeout(r, 120));
}
// B 侧每轮多读一个凭证对象，所以单独量它：凭证校验不能把"同时按住"拖出体感。
const bSamples = [];
for (let i = 0; i < 8; i++) {
  const probe = await call('/api/pair/state', { code: probeCode, role: 'b', holding: false, token: probeKeyB });
  bSamples.push(probe.ms);
  await new Promise(r => setTimeout(r, 120));
}
await call('/api/pair/open', { code: probeCode, role: 'a', token: probeKeyA });
const probeClose = await call('/api/pair/open', { code: probeCode, role: 'b', token: probeKeyB });
const sorted = samples.slice().sort((x, y) => x - y);
const sortedB = bSamples.slice().sort((x, y) => x - y);
const p50 = sorted[Math.floor(sorted.length / 2)];
const max = sorted[sorted.length - 1];
const p50b = sortedB[Math.floor(sortedB.length / 2)];
const maxb = sortedB[sortedB.length - 1];
record('state 往返延迟 8 次采样（A 侧，本轮起也要带凭证）：中位数与最大值都 < 1500ms',
  p50 < 1500 && max < 1500, { p50, max, samples });
record('带凭证校验的 B 侧同样 < 1500ms（多读一个凭证对象的代价）',
  p50b < 1500 && maxb < 1500, { p50: p50b, max: maxb, samples: bSamples });
record('量完延迟的房间也被两个人标记清空（零残留）', probeClose.body.cleared === true, probeClose.body);

const failed = results.filter(r => !r.ok);
console.log('\n' + (failed.length ? `FAIL ${failed.length} / ${results.length}` : `全部通过 ${results.length} 项`) + '\n');
process.exit(failed.length ? 1 : 0);
