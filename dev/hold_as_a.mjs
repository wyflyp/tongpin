// 验收用的"A 那一半"：一个独立进程持续按住，与浏览器里的 B 侧页面分属两个进程，
// 唯一共享的是服务端房间状态 —— 与 tools/pair_peer.mjs 互为镜像，
// 专门用来复现"B 顺着链接进来后能不能真的裂开"。
// 用法：node dev/hold_as_a.mjs <配对码> <token_a> [按住秒数]
// 这行用法本身就是第七轮验收的产物：上一版它只要一个配对码就能冒充 A 按住，
// 于是"知道这八个字的人"等于持有这一半 —— 那正是要修掉的缺陷。
const BASE = (process.env.SITES_BASE || 'https://tongpin-mevf20jzzf5.qoder.zone').replace(/\/+$/, '');
const API = BASE + '/functions/v1/app';
const code = process.argv[2];
const tokenA = process.argv[3];
const holdSeconds = Number(process.argv[4] || 40);

async function call(route, body) {
  const response = await fetch(API + route, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: BASE },
    body: JSON.stringify(body),
    cache: 'no-store',
  });
  return { status: response.status, body: await response.json().catch(() => ({})) };
}

if (!code || !tokenA) { console.log('缺少参数：node dev/hold_as_a.mjs <配对码> <token_a> [按住秒数]'); process.exit(1); }

const deadline = Date.now() + holdSeconds * 1000;
let last = null;
while (Date.now() < deadline) {
  const state = await call('/api/pair/state', { code, role: 'a', holding: true, token: tokenA });
  const line = JSON.stringify({ both_holding: state.body.both_holding, peer: state.body.peer });
  if (line !== last) { console.log(line); last = line; }
  if (state.body.peer && state.body.peer.opened_at) {
    const own = await call('/api/pair/open', { code, role: 'a', token: tokenA });
    console.log('对方已标记裂开，A 侧进程跟着标记 open ->', JSON.stringify(own.body));
    process.exit(0);
  }
  await new Promise(r => setTimeout(r, 500));
}
console.log('A 侧进程松开（不再同步 holding）');
