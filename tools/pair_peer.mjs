// 验收用的"第二客户端"：一个独立进程，凭配对码 + 邀请函编号加入房间并按住自己那一半。
// 它证明的是通道成立（两个互不相干的客户端经服务端看见彼此），
// 不证明"两个人"——真双人的那一步必须由两台设备各自的人完成，帖子里也是这么写的。
// 用法：node tools/pair_peer.mjs <配对码> <邀请函> [按住秒数]
//      第二个参数取自 B 链接里的 ?i=（第七轮之前那里放的是 B 侧钥匙 ?t=，仍然认）。
// 上一版这里把 argv 下标写错了（BASE 取成了 argv[3]），于是这个客户端压根没加入成功，
// 页面一直停在"还差一个人"且始终没有裂开——那次"失败"反倒成了核心不变量最硬的一次通过。
const BASE = (process.env.SITES_BASE || 'https://tongpin-mevf20jzzf5.qoder.zone').replace(/\/+$/, '');
const API = BASE + '/functions/v1/app';
const code = process.argv[2];
const credential = process.argv[3];
const holdSeconds = Number(process.argv[4] || 25);

async function call(route, body) {
  const response = await fetch(API + route, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: BASE },
    body: JSON.stringify(body),
    cache: 'no-store',
  });
  const json = await response.json().catch(() => ({}));
  return { status: response.status, body: json };
}

if (!code || !credential) { console.log('缺少配对码或邀请函：node tools/pair_peer.mjs <配对码> <邀请函> [按住秒数]'); process.exit(1); }

// 交给服务端的可能是邀请函编号（新链接），也可能是老链接里那把直接放出来的钥匙：
// 两条路服务端都认，钥匙在兑现之后才回给这个进程。
const joined = await call('/api/pair/join', { code, invite: credential, token: credential });
console.log('join ->', joined.status, JSON.stringify({ ...joined.body, token_b: joined.body.token_b ? '<16 位，已取用>' : undefined }));
if (joined.status !== 200) process.exit(1);
const role = joined.body.role;
const token = joined.body.token_b;

const deadline = Date.now() + holdSeconds * 1000;
let last = null;
while (Date.now() < deadline) {
  const t0 = Date.now();
  const state = await call('/api/pair/state', { code, role, holding: true, token });
  const line = JSON.stringify({ ms: Date.now() - t0, both_holding: state.body.both_holding, peer: state.body.peer });
  if (line !== last) { console.log(line); last = line; }
  if (state.body.peer && state.body.peer.opened_at) {
    // 真机上两边各自都会调 open，房间对象由第二个到达的人清掉；这里跟着做，验收不留残留。
    const own = await call('/api/pair/open', { code, role, token });
    console.log('对方已标记裂开，第二客户端也标记 open ->', JSON.stringify(own.body));
    process.exit(0);
  }
  await new Promise(r => setTimeout(r, 500));
}
console.log('第二客户端松开（不再同步 holding）');
