// 同频 · 路B「真双人」中转。
//
// 为什么状态放在 Storage 而不是数据库：
// 这个 backend 是 legacy 分配，Function 侧的数据库适配器只用 anonymous key 发请求，
// 于是要让 Function 能读写，那张表就必须把 select/insert/update 授给 anonymous —— 而作品
// 承诺的恰恰是"配对信息不给任何未配对的人"。function_backend 才能做到表零匿名授权，
// 但规范明确"existing legacy allocation cannot be switched in place"，今晚换不动。
// 所以这里不建表：房间状态是两个极小的 JSON 对象，只有 Function 能读写它们，
// 浏览器只能调同源 /functions/v1/app，永远拿不到对象路径，也拿不到任何存储凭证。
//
// v1.1 的关键改动（第七轮验收点出的后门，见 docs/设计.md R50）：
// create 曾经把 token_b 一起回给 A —— 于是"唯一知道配对码的人"手里就握着另一半的钥匙，
// 抢位只是从"任何人可抢"变成"A 可抢"，防线被它自己的下发方式拆掉了。
// 现在 A 的响应里只有它自己那半的凭证 token_a；B 那一半的钥匙从不在任何响应里给 A，
// A 能拿到的只是一张**邀请函**：链接带过去，谁点开谁成为 B，钥匙在那一刻才交给来的人。
export function application({ storage, BackendError }) {
  const fail = (code, status) => { throw new BackendError(code, status); };
  // 去掉 I/O/0/1，抄写时不歧义；同时这个格式把路径遍历挡在门外（路径段只由它拼出）。
  const CODE_CHARS = /^[A-HJ-NP-Z2-9]{8}$/;
  // 凭证一律 16 位：配对码是"这颗胶囊在哪"，可以念出口；凭证是"谁有资格按住哪一半"，不该被念出来。
  const TOKEN_CHARS = /^[A-HJ-NP-Z2-9]{16}$/;
  const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const CONTENT_TYPE = 'application/json; charset=utf-8';
  const STALE_MS = 4000;   // 对方记录超过这个年龄：当作不在按住（人走了、页面挂了、标签页被冻结）

  const slotPath = (code, role) => `pair/${code}/${role}.json`;
  // 凭证单独一个对象，create 写一次之后再没人能改写它。
  // 这不是洁癖：上一版把 token_b 塞在 a.json 里，而 state 每次同步都要整份覆写 a.json ——
  // 于是 A 只要按住一次，存在 a.json 里的钥匙就被抹掉，真 B 从此再也加不进来。
  // 状态是高频覆写的，凭证不是；两者放同一个对象，凭证就会被状态写没。
  const keyPath = code => `pair/${code}/key.json`;
  const bytes = value => new TextEncoder().encode(JSON.stringify(value));

  // 查询串里可能带连字符与大小写（链接是发给对方的），归一化后再校验。
  function normalizeCode(raw) {
    if (typeof raw !== 'string') return null;
    const compact = raw.toUpperCase().replace(/[^A-HJ-NP-Z2-9]/g, '');
    return CODE_CHARS.test(compact) ? compact : null;
  }

  function normalizeToken(raw) {
    if (typeof raw !== 'string') return null;
    const compact = raw.toUpperCase().replace(/[^A-HJ-NP-Z2-9]/g, '');
    return TOKEN_CHARS.test(compact) ? compact : null;
  }

  function randomFrom(length) {
    const pick = new Uint8Array(length);
    crypto.getRandomValues(pick);
    let out = '';
    for (let i = 0; i < length; i++) out += ALPHABET[pick[i] % ALPHABET.length];
    return out;
  }

  const newCode = () => randomFrom(8);
  const newToken = () => randomFrom(16);

  async function input(request) {
    if (!request.headers.get('content-type')?.startsWith('application/json')) fail('invalid_input', 400);
    const reader = request.body?.getReader();
    if (!reader) fail('invalid_input', 400);
    let size = 0;
    const chunks = [];
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.length;
        if (size > 8192) { await reader.cancel(); fail('payload_too_large', 413); }
        chunks.push(value);
      }
    } finally {
      reader.releaseLock();
    }
    const merged = new Uint8Array(size);
    let offset = 0;
    for (const chunk of chunks) { merged.set(chunk, offset); offset += chunk.length; }
    try {
      return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(merged));
    } catch {
      fail('invalid_input', 400);
    }
  }

  // null = 这个槽位还不存在；抛错 = 存储本身出了问题。两者绝不能混为一谈，
  // 否则一次存储抖动会被说成"配对码不对"，用户会以为对方没创建过。
  // 线上实测（tools/verify_pair_channel.mjs）：对象不存在时平台抛的是 **BackendError 实例**
  // （code=storage_object_not_found、status=404）。所以"不存在"必须先于 instanceof 认出来——
  // 顺序写反时这个内部码会直接漏进响应，把 404 pair_not_found 说成 storage_object_not_found。
  const isMissing = error => error?.code === 'storage_object_not_found'
    || error?.code === 'object_not_found' || error?.status === 404;

  async function peek(code, role) {
    try {
      const found = await storage.download(slotPath(code, role));
      if (!found.ok) fail('storage_unavailable', 503);
      return JSON.parse(await found.text());
    } catch (error) {
      if (isMissing(error)) return null;
      if (error instanceof BackendError) throw error;
      fail('storage_unavailable', 503);
    }
  }

  // 房间是否存在、两侧各自的凭证、那张邀请函，都只读这个不会再被写的对象。
  async function peekRoom(code) {
    try {
      const found = await storage.download(keyPath(code));
      if (!found.ok) fail('storage_unavailable', 503);
      return JSON.parse(await found.text());
    } catch (error) {
      if (isMissing(error)) return null;
      if (error instanceof BackendError) throw error;
      fail('storage_unavailable', 503);
    }
  }

  async function write(code, role, record) {
    try {
      await storage.upload(slotPath(code, role), bytes(record), { contentType: CONTENT_TYPE, upsert: true });
    } catch (error) {
      if (error instanceof BackendError && !isMissing(error)) throw error;
      fail('storage_unavailable', 503);
    }
  }

  async function writeRoom(code, record) {
    try {
      await storage.upload(keyPath(code), bytes(record), { contentType: CONTENT_TYPE, upsert: true });
    } catch (error) {
      if (error instanceof BackendError && !isMissing(error)) throw error;
      fail('storage_unavailable', 503);
    }
  }

  // 占位用"先读后写"，不用 upsert:false：后者在"已存在"时抛的错误形状没有任何文档保证
  // （线上第一次验收就在这条路上收到 503），而这条通道真正需要的只是顺序语义——
  // B 已在场时第三个人要被告知"房间已满"。读一次 b 就能说清，且 download + upsert:true
  // 是 500ms 轮询一直在用、已验证可用的两条调用。
  // 代价写明白：两人同一毫秒拿同一个码加入，后写的覆盖前一个，被覆盖的那位重进一次。
  // 8 位随机码 + 只有彼此知道链接，这个概率远低于网络本身的抖动。

  // 白名单式投影：这里是唯一决定"状态对象里什么东西出现在响应"的地方。逐字段挑，不是逐字段删——
  // 将来往状态对象里加任何东西，默认都不会漏给用户。
  // （凭证已经搬到独立的 key.json，投影再怎么改也碰不到它。）
  function view(record, now) {
    if (!record) return null;
    return {
      role: record.role,
      holding: record.holding === true,
      opened_at: typeof record.opened_at === 'number' ? record.opened_at : null,
      updated_at: record.updated_at,
      stale: !(typeof record.updated_at === 'number') || now - record.updated_at > STALE_MS,
    };
  }

  // 调用者交来的凭证要和它声称的那一半对上。两侧对称（v1.1）：
  // 上一版只有 B 侧验凭证，A 侧拿配对码当凭证，于是"知道码的人"能覆写 a.json。
  // 现在 A 也必须带它自己那半的钥匙——配对码只是房间坐标，它不再等于任何人的身份。
  function credentialFor(room, role) {
    return role === 'a' ? room.token_a : room.token_b;
  }

  return async ctx => {
    const request = ctx.request;
    // 网关把逻辑名 app 换成物理名 app-d{32hex}，Provider 又可能先剥掉 /functions/v1，
    // 两种 pathname 形状都要认（规范第 33-40 行），所以匹配后再取业务路由。
    const pathname = new URL(request.url).pathname;
    const match = pathname.match(/^\/(?:functions\/v1\/)?(?:app|app-d[0-9a-f]{32})(\/.*)?$/);
    if (!match) fail('not_found', 404);
    const route = match[1] || '/';

    // 写路由一律 POST；GET 到这些路径要显式 405，而不是让它悄悄落到 404。
    const WRITES = ['/api/pair/create', '/api/pair/invite', '/api/pair/join', '/api/pair/state', '/api/pair/open'];
    if (WRITES.includes(route) && request.method !== 'POST') fail('method_not_allowed', 405);

    // 只做连通性与延迟探测，不碰存储，所以 GET 无副作用。
    if (route === '/api/health' && request.method === 'GET') {
      return Response.json({ ok: true, now: Date.now(), stale_ms: STALE_MS });
    }

    if (route === '/api/pair/create' && request.method === 'POST') {
      const now = Date.now();
      for (let attempt = 0; attempt < 4; attempt++) {
        const code = newCode();
        if (await peekRoom(code)) continue;   // 极小概率撞码：换一个再来
        const room = { token_a: newToken(), token_b: newToken(), invite: newToken(), created_at: now };
        // 凭证与状态分两次写，但并发发出：两个都成功才算房间成立，否则一律 503 让 A 重试。
        await Promise.all([
          writeRoom(code, room),
          write(code, 'a', { role: 'a', holding: false, opened_at: null, updated_at: now }),
        ]);
        // 响应里只有 A 自己那半的凭证。token_b 不在这里、也不在任何给 A 的响应里出现——
        // 它是邀请函被点开之后才交给来的人的那把钥匙（见 join 的 invite 分支）。
        return Response.json({ ok: true, code, role: 'a', token_a: room.token_a, created_at: now }, { status: 201 });
      }
      fail('storage_unavailable', 503);
    }

    if (route === '/api/pair/invite' && request.method === 'POST') {
      const body = await input(request);
      const code = normalizeCode(body?.code);
      if (!code) fail('invalid_code_format', 400);
      const room = await peekRoom(code);
      if (!room) fail('pair_not_found', 404);
      // 只有创建者能开票：否则任何知道配对码的人都能自己铸一张 B 的门禁卡，
      // 那等于把第六轮堵住的门从另一个方向打开。
      if (normalizeToken(body?.token) !== normalizeToken(room.token_a)) fail('role_token_mismatch', 401);
      // 服务端只拼"链接的后半"：Function 看到的 host 不一定是用户浏览器里的 host
      // （网关会重写 pathname），拼完整 URL 反而可能拼出一个打不开的地址。
      // 前半由 A 的页面用 location.origin 补上——那一段里没有凭证，只有邀请函的编号。
      return Response.json({
        ok: true,
        code,
        b_path: '?pair=' + code + '&i=' + room.invite + '#demo',
      });
    }

    if (route === '/api/pair/join' && request.method === 'POST') {
      const body = await input(request);
      const code = normalizeCode(body?.code);
      if (!code) fail('invalid_code_format', 400);
      // 房间是否存在与凭证是否对，都只看 key.json；b 槽位的占用情况同一次并发读回来，
      // 但判定顺序是先凭证后占位 —— 否则拿着错凭证的人能靠 409 探出"这个码有人用过"。
      const [room, previous] = await Promise.all([peekRoom(code), peek(code, 'b')]);
      if (!room) fail('pair_not_found', 404);
      const given = normalizeToken(body?.token);
      const redeem = normalizeToken(body?.invite);
      // 两条进门的路：
      // ① 点开邀请函（?i=）——这是正常路径。邀请函不是钥匙，它只证明"有人把这一半转交给我"，
      //    兑现之后钥匙才交给来的人；A 的内存里从头到尾没有过它。
      // ② 直接带钥匙（上一版链接 ?t= 还在别人手里，不能让他们半路失效）——钥匙对得上同样能进。
      // 都不对 → 401，不用 404 掩盖原因（用户明确要求）。
      if (redeem && redeem === normalizeToken(room.invite)) {
        // 兑现成功；下面把 token_b 交给这位来的人。
      } else if (given && given === normalizeToken(room.token_b)) {
        // 老链接：凭证本身即入场券。
      } else {
        fail('role_token_mismatch', 401);
      }
      const now = Date.now();
      if (previous) {
        // 另一半已经有人：只有当对方超过 STALE_MS 没再同步（页面关了/人走了）才接管，
        // 否则刷新一次就把自己永久锁在外面，这个作品不该有这种行为。
        // 接管同样要求凭证正确：换凭证的人不能靠"上一位掉线"挤进来。
        if (previous.opened_at) fail('pair_already_open', 409);
        if (now - previous.updated_at <= STALE_MS) fail('pair_full', 409);
      }
      await write(code, 'b', { role: 'b', holding: false, opened_at: null, updated_at: now });
      // 这是 token_b 唯一一次离开服务端：交给真的把这一半接过去的那个人。
      return Response.json({ ok: true, code, role: 'b', token_b: room.token_b, resumed: Boolean(previous) });
    }

    if (route === '/api/pair/state' && request.method === 'POST') {
      const body = await input(request);
      const code = normalizeCode(body?.code);
      const role = body?.role;
      if (!code || (role !== 'a' && role !== 'b')) fail('invalid_input', 400);
      if (typeof body?.holding !== 'boolean') fail('invalid_input', 400);
      const now = Date.now();
      const record = { role, holding: body.holding, opened_at: null, updated_at: now };
      // 每一次写自己之前都要先验凭证：绕过 join 直接发一个 role=b 的 state，
      // 照样能覆写 b.json 把真 B 挡在门外 —— 那和抢位置是同一个缺陷的另一条路。
      // 代价说清楚：两侧每轮都多读一个凭证对象（与读对方并发），实测数字写在验收里。
      const room = await peekRoom(code);
      if (!room) fail('pair_not_found', 404);
      if (normalizeToken(body?.token) !== normalizeToken(credentialFor(room, role))) {
        fail('role_token_mismatch', 401);
      }
      let peerRaw;
      if (role === 'b') {
        peerRaw = await peek(code, 'a');
        if (!peerRaw) fail('pair_not_found', 404);
        await write(code, role, record);
      } else {
        peerRaw = (await Promise.all([write(code, role, record), peek(code, 'b')]))[1];
      }
      // join 一成功就落下 holding:false 的对象，因此"对方对象不存在"恰好等于"还没人加入"。
      const peer = view(peerRaw, now);
      return Response.json({
        ok: true,
        now,
        self: { role, holding: body.holding, opened_at: null, updated_at: now, stale: false },
        peer,
        paired: Boolean(peer),
        both_holding: body.holding === true && Boolean(peer) && peer.holding && !peer.stale,
      });
    }

    if (route === '/api/pair/open' && request.method === 'POST') {
      const body = await input(request);
      const code = normalizeCode(body?.code);
      const role = body?.role;
      if (!code || (role !== 'a' && role !== 'b')) fail('invalid_input', 400);
      const now = Date.now();
      const room = await peekRoom(code);
      if (!room) fail('pair_not_found', 404);
      if (normalizeToken(body?.token) !== normalizeToken(credentialFor(room, role))) {
        fail('role_token_mismatch', 401);
      }
      let peerRaw;
      if (role === 'b') {
        peerRaw = await peek(code, 'a');
        if (!peerRaw) fail('pair_not_found', 404);
      } else {
        peerRaw = await peek(code, 'b');
      }
      await write(code, role, { role, holding: true, opened_at: now, updated_at: now });
      const peer = view(peerRaw, now);
      let cleared = false;
      if (peer?.opened_at) {
        // 两个人都裂开了才删；删除失败不影响已经发生的裂开，只是留下几个小对象。
        try {
          await storage.remove([slotPath(code, 'a'), slotPath(code, 'b'), keyPath(code)]);
          cleared = true;
        } catch { cleared = false; }
      }
      return Response.json({ ok: true, now, peer_opened_at: peer?.opened_at || null, cleared });
    }

    fail('not_found', 404);
  };
}
