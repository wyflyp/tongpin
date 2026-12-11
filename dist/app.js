// 同频 · M0.5 演示首屏状态机（纯本地、无后端依赖）
(function () {
  'use strict';
  var $ = function (s) { return document.querySelector(s); };

  var views = { home: $('#view-home'), demo: $('#view-demo') };
  var stages = { sealed: $('#demo-sealed'), hold: $('#demo-hold'), open: $('#demo-open'), pair: $('#demo-pair') };
  var cdNum = $('#cd-num');
  var capsuleHold = $('#capsule-hold');
  var statusEl = $('#hold-status');
  var pads = { l: $('#pad-l'), r: $('#pad-r') };
  var halves = { l: $('#hold-l'), r: $('#hold-r') };

  var cdTimer = null, openTimer = null;
  var held = { l: false, r: false };
  var cracked = false;
  var minHoldMs = 150; // 防止点击式“假按”
  var holdSince = { l: 0, r: 0 };
  var holdPointer = { l: null, r: null }; // 开盖需要两个不同的 pointerId
  // 路A 模拟侧：独立状态，不参与 pointerId 判定（设计决策见 docs/设计.md R24）
  var sim = { armed: false, side: null, held: false, since: 0, pointerId: null };
  var simStateEl = $('#sim-state');
  var PAD_LABELS = { l: '按住左半<i>A</i>', r: '按住右半<i>B</i>' };
  // 鼠标/触控板只有一个指针，"同时按住两半"在物理上做不到。这一路的说法因此不能写"按住"：
  // 点一下＝这一半处于按住状态，再点一下＝松开。要裂开必须点两下 —— 因为它要的是两个人。
  var MOUSE_LABELS = { l: '点一下：这一半在按住<i>A</i>', r: '点一下：这一半在按住<i>B</i>' };
  var MOUSE_HELD_LABELS = { l: '再点一下：松开<i>A</i>', r: '再点一下：松开<i>B</i>' };
  var inputMode = null;   // 'touch' | 'mouse'，首次 pointerdown 定一次，之后不再改（避免文案来回闪）
  var hintEl = $('#hold-hint');
  var holdPoll = null;    // 按住时长轮询：两人都按住后持续检测是否已满 minHoldMs
  // 路B 真双人：两半的现状经服务端中转（dist/pair.js → /functions/v1/app）。
  // peer 是服务端回给你的对方快照，peerSince 是"本机第一次看到他按住"的本地时刻 ——
  // 不用对方时间戳做持续时长判断，两台手机时钟不同步，只有各自本地计时才靠得住。
  var pair = { real: false, role: null, code: null, token: null, bPath: null, peer: null, peerSince: 0, poll: null, rtt: 0, error: null, busy: false, offlineShown: false, blocked: false };
  var pairLiveEl = $('#pair-live'), peerStateEl = $('#peer-state'), badgeEl = $('#demo-badge');
  var realOpenNoteEl = $('#real-open-note');
  var PAIR_ERRORS = {
    pair_not_found: '这个配对码没有对应的房间（可能已经结束或清理了）。',
    pair_full: '另一半已经有人在按了 —— 一颗胶囊只有两个位置。',
    pair_already_open: '这颗胶囊已经裂开过了。',
    invalid_code_format: '配对码格式不对：8 位，不含 I、O、0、1。',
    // 这条不是错误，是这个作品的一句话：另一半不是谁抢到算谁的，它跟着那张转交出去的邀请函。
    role_token_mismatch: '念出配对码不够 —— 另一半交给拿到邀请函的那个人。请让对方点链接，不要抄码。',
    storage_unavailable: '服务端存储暂时没应答，真双人通道不可用。',
    function_unavailable: '线上版本还没有带上中转 Function。',
    network_unreachable: '网络不通，真双人通道不可用。'
  };
  function pairErrorText(error) {
    return PAIR_ERRORS[error && error.code] || ('真双人通道不可用（' + ((error && error.code) || '未知原因') + '）。');
  }

  function showStage(name) {
    Object.keys(stages).forEach(function (k) { stages[k].hidden = (k !== name); });
  }

  // 首页「创建一颗胶囊」= 真的能创建。走的就是路B 那套申请配对码 + 生成邀请函，
  // 只是入口从演示里挪到了首页 —— 一个能用的流程不该被标成"即将开放"。
  var pendingCreate = false;

  function route() {
    var isDemo = (location.hash === '#demo');
    views.home.hidden = isDemo;
    views.demo.hidden = !isDemo;
    if (isDemo) startDemo(); else stopDemo();
    window.scrollTo(0, 0);
  }

  function startDemo() {
    // 首页「创建一颗胶囊」进来的人：直接落到真双人创建流程，不跑演示倒计时
    if (pendingCreate) {
      pendingCreate = false;
      showStage('pair');
      if (pair.real && pair.code) { renderPairScreen(); }
      else if (!pair.busy) { createPair(); }
      return;
    }
    // 只拿到配对码、没有钥匙的人：不给他跑倒计时，先让他看见为什么进不去
    if (pair.blocked) { showStage('pair'); renderPairScreen(); return; }
    showStage('sealed');
    resetHold();
    var n = 10;
    cdNum.textContent = '00:' + String(n).padStart(2, '0');
    clearInterval(cdTimer);
    var go = function () { clearInterval(cdTimer); cdTimer = null; showStage('hold'); };
    cdTimer = setInterval(function () {
      n -= 1;
      if (n <= 0) { go(); return; }
      cdNum.textContent = '00:' + String(n).padStart(2, '0');
    }, 1000);
    var skip = $('#btn-skip');
    if (skip) skip.onclick = function () { if (cdTimer) go(); };
  }

  function stopDemo() { clearInterval(cdTimer); cdTimer = null; clearTimeout(openTimer); stopHoldPoll(); stopPairPoll(); abortPlay(); }

  // ====== 路A：模拟对方侧 ======
  // 设计决策（R24）：模拟侧走独立状态 sim，不写 holdPointer/held、不参与 pointerId 判定。
  // 理由：模拟方不是真的第二个人，若混进 pointerId 判定，"两个不同 pointerId"这个
  // 立场表达就会被我们自己伪造掉。宁可让它显式可辨，也不假装成立。
  function simPresent(side) { return sim.held && sim.side === side; }
  // ====== 在场判定：真实按住 / 路A 模拟 / 路B 对方 ======
  function mySide() { return pair.role === 'b' ? 'r' : 'l'; }
  function peerSide() { return pair.role === 'b' ? 'l' : 'r'; }
  function peerHolding() { return Boolean(pair.peer && pair.peer.holding && !pair.peer.stale); }
  function present(side) {
    if (pair.real && side === peerSide()) return peerHolding();   // 对方那一半只认服务端转来的事实
    return held[side] || simPresent(side);
  }
  function sinceOf(side) {
    if (pair.real && side === peerSide()) return pair.peerSince || Date.now();
    return held[side] ? holdSince[side] : sim.since;
  }

  // 触屏路径一行不动：分流只看首次 pointerdown 的 pointerType，并且只决定文案与"点/按"的语义。
  function setInputMode(pt) {
    var mode = (pt === 'mouse') ? 'mouse' : 'touch';
    if (inputMode === mode) return;
    inputMode = mode;
    document.body.classList.remove('input-touch', 'input-mouse');
    document.body.classList.add('input-' + mode);
    if (hintEl) {
      hintEl.textContent = (mode === 'mouse' && !pair.real)
        ? '一只鼠标只有一个指针 —— 所以要你点两下，才等于两个人的在场'
        : '这里需要两个不同的手 · 也即两个不同的人';
    }
    ['l', 'r'].forEach(function (side) {
      if (!(sim.armed && sim.side === side)) pads[side].innerHTML = padLabel(side);
    });
  }
  function padLabel(side) {
    // 真双人（路B）不改说法：那一半本来就该由对方按住，本机只需要按住自己这一半，鼠标按得住。
    if (inputMode !== 'mouse' || pair.real) return PAD_LABELS[side];
    return held[side] ? MOUSE_HELD_LABELS[side] : MOUSE_LABELS[side];
  }
  function simLabel() {
    return inputMode === 'mouse'
      ? '点一下（模拟对方）<i>模拟 · 非真实双人</i>'
      : '长按此处（模拟对方）<i>模拟 · 非真实双人</i>';
  }

  function armSim(side) {
    if (sim.armed && sim.side === side) return;
    disarmSim();
    sim.armed = true; sim.side = side;
    pads[side].classList.add('sim');
    pads[side].innerHTML = simLabel();
    simStateEl.hidden = false;
    simStateEl.textContent = '另一侧已变成「模拟对方」按钮 —— 单人可继续，但它不是真的第二个人';
  }
  function disarmSim() {
    if (!sim.armed) return;
    var side = sim.side;
    endSimHold();
    sim.armed = false; sim.side = null;
    pads[side].classList.remove('sim');
    pads[side].innerHTML = padLabel(side);
    simStateEl.hidden = true;
    simStateEl.className = 'sim-state';
  }
  // 路B 真双人态：对方那一半在本机上不可按。这不是功能缺失，是作品的立场——
  // 那一半本来就不该由你按。模拟按钮在这里也必须消失，否则"真双人"会被我们自己降级。
  function restorePads() {
    ['l', 'r'].forEach(function (side) {
      pads[side].classList.remove('remote');
      halves[side].classList.remove('remote');
      pads[side].disabled = false;
      if (!sim.armed || sim.side !== side) pads[side].innerHTML = padLabel(side);
    });
    if (pairLiveEl) pairLiveEl.hidden = true;
    if (badgeEl) badgeEl.textContent = '演示模式 · 非真实双人 · 示例内容';
  }
  function applyPairPads() {
    ['l', 'r'].forEach(function (side) {
      pads[side].classList.remove('sim');
      pads[side].innerHTML = padLabel(side);
    });
    if (sim.armed) { sim.armed = false; sim.side = null; sim.held = false; sim.since = 0; }
    var mine = mySide(), theirs = peerSide();
    pads[mine].classList.remove('remote');
    halves[mine].classList.remove('remote');
    pads[mine].disabled = false;
    pads[theirs].classList.add('remote');
    halves[theirs].classList.add('remote');
    pads[theirs].disabled = true;
    pads[theirs].innerHTML = (theirs === 'l' ? 'A' : 'B') + ' 的一半<i>在对方手机里</i>';
    if (pairLiveEl) pairLiveEl.hidden = false;
    if (badgeEl) badgeEl.textContent = '真双人通道 · 服务端中转 · 示例内容仍是演示素材';
  }
  function startSimHold(side) {
    if (cracked || !sim.armed || sim.side !== side) return;
    sim.held = true; sim.since = Date.now();
    pads[side].classList.add('simheld');
    halves[side].classList.add('simmed');
    capsuleHold.classList.add('hold-' + side, 'sim-' + side);
    statusEl.textContent = '还差一个人 —— 这一半只有你能按，另一半要由另一个人按住';
    statusEl.classList.add('lacking');
    simStateEl.textContent = '模拟中 —— 演示模式 · 非真实双人';
    simStateEl.classList.add('on');
    startHoldPoll();
  }
  function endSimHold() {
    if (!sim.held) return;
    var side = sim.side;
    sim.held = false; sim.since = 0; sim.pointerId = null;
    pads[side].classList.remove('simheld');
    halves[side].classList.remove('simmed');
    capsuleHold.classList.remove('hold-' + side, 'sim-' + side);
    simStateEl.classList.remove('on');
    simStateEl.textContent = '另一侧已变成「模拟对方」按钮 —— 单人可继续，但它不是真的第二个人';
  }

  // 按住时长轮询：两人都按住后，每 60ms 检查是否已持续满 minHoldMs。
  // 为什么需要它：sustained 判定若只在 pointerdown 那一瞬间求值，
  // 则 holdSince[刚按下的一侧] 恰为 now，elapsed 恒为 0 → 两人正确同时按住也永远裂不开。
  function startHoldPoll() {
    if (holdPoll) return;
    holdPoll = setInterval(function () {
      if (cracked) { stopHoldPoll(); return; }
      if (!present('l') || !present('r')) return;
      var sustained = (Date.now() - sinceOf('l') >= minHoldMs) && (Date.now() - sinceOf('r') >= minHoldMs);
      if (sustained) { stopHoldPoll(); crackOpen(); }
    }, 60);
  }
  function stopHoldPoll() { if (holdPoll) { clearInterval(holdPoll); holdPoll = null; } }

  function resetHold() {
    cracked = false;
    stopHoldPoll();
    disarmSim();
    held.l = held.r = false;
    holdSince.l = holdSince.r = 0;
    holdPointer.l = holdPointer.r = null;
    activePointersReset();
    capsuleHold.classList.remove('cracked', 'shake', 'hold-l', 'hold-r', 'sim-l', 'sim-r');
    pads.l.classList.remove('held'); pads.r.classList.remove('held');
    halves.l.classList.remove('press'); halves.r.classList.remove('press');
    var note = $('#sim-open-note'); if (note) note.hidden = true;
    var mnote = $('#mouse-open-note'); if (mnote) mnote.hidden = true;
    if (realOpenNoteEl) realOpenNoteEl.hidden = true;
    if (pair.real) {
      pair.peer = null; pair.peerSince = 0;
      applyPairPads();
      statusEl.textContent = '你是 ' + pair.role.toUpperCase() + ' —— 只有你这一半能按，另一半在对方手里';
      startPairPoll();
    } else {
      restorePads();
      statusEl.textContent = '两边同时按住，胶囊才会裂开';
    }
    statusEl.className = 'hold-status';
    renderPairLive();
  }
  function activePointersReset() { for (var k in activePointers) delete activePointers[k]; }

  function setHold(side, on, pointerId) {
    if (cracked) return;
    if (on && !held[side]) holdSince[side] = Date.now();
    held[side] = on;
    holdPointer[side] = on ? pointerId : null;
    pads[side].classList.toggle('held', on);
    halves[side].classList.toggle('press', on);
    capsuleHold.classList.toggle('hold-' + side, on); // 驱动独立裂纹生长
    if (!(sim.armed && sim.side === side)) pads[side].innerHTML = padLabel(side);

    // 真双人态走另一条叙述：本机只有自己那一半，sim 机制整套不用（也不该用）。
    if (pair.real) {
      if (held[side]) {
        statusEl.textContent = peerHolding() ? '两边都按住了 —— 保持住，别松' : '还差一个人 —— 对方那一半还没按住';
        statusEl.classList.toggle('lacking', !peerHolding());
        startPairPoll();
        if (present('l') && present('r')) startHoldPoll();
      } else {
        statusEl.textContent = peerHolding()
          ? (peerSide() === 'l' ? 'A' : 'B') + ' 那一半松开了。两个人要一直按着。'
          : '你是 ' + pair.role.toUpperCase() + ' —— 只有你这一半能按，另一半在对方手里';
        stopHoldPoll();
      }
      renderPairLive();
      return;
    }

    var other = side === 'l' ? 'r' : 'l';
    if (held.l && held.r) {
      if (holdPointer.l !== null && holdPointer.l === holdPointer.r) {
        // 同一指针按不住两半：拒绝，并说出作品的立场
        statusEl.textContent = '同一只手按不住两半 —— 请换一只手，或让另一个人来';
        statusEl.classList.add('lacking');
        return;
      }
      // 两个不同 pointerId 都按住：启动轮询，满 minHoldMs 后裂开
      if (!cracked) startHoldPoll();
    } else if (held[side] && !simPresent(other)) {
      statusEl.textContent = '还差一个人 —— 这一半只有你能按，另一半要由另一个人按住';
      statusEl.classList.add('lacking');
      armSim(other); // 路A：另一侧转为模拟按钮
      if (simPresent(other)) startHoldPoll();
    } else if (held[side]) {
      statusEl.textContent = '还差一个人 —— 这一半只有你能按，另一半要由另一个人按住';
      statusEl.classList.add('lacking');
    } else if (held[other] || simPresent(other)) {
      statusEl.textContent = (other === 'l' ? 'A' : 'B') + ' 那一半松开了。两个人要一直按着。';
    } else {
      // 两侧全松：撤销模拟按钮，回到诚实的初始态（否则右半还挂着「模拟对方」却无人按住）
      disarmSim();
      statusEl.textContent = '两边同时按住，胶囊才会裂开';
      statusEl.classList.remove('lacking');
    }
    if (!present('l') || !present('r')) stopHoldPoll();
  }

  function crackOpen() {
    cracked = true;
    var usedSim = sim.held;
    // 鼠标那次开盖要说清楚自己是怎么来的：两次点击，不是一个人在两只手上各按一半。
    var usedMouse = mouseClickMode();
    var real = pair.real;
    stopPairPoll();   // 裂开之后不再同步：房间随即由两个人各自标记为已打开
    if (real && window.TongpinPair) {
      TongpinPair.open(pair.code, pair.role, pair.token).catch(function () { /* 通知失败不影响本机已发生的裂开 */ });
    }
    statusEl.textContent = '对上了。';
    statusEl.classList.remove('lacking');
    statusEl.classList.add('locked');
    capsuleHold.classList.add('shake');
    requestAnimationFrame(function () {
      capsuleHold.classList.add('cracked');
    });
    openTimer = setTimeout(function () {
      showStage('open'); drawWave(false);
      var note = $('#sim-open-note'); if (note) note.hidden = !usedSim;
      var mnote = $('#mouse-open-note'); if (mnote) mnote.hidden = !usedMouse;
      if (realOpenNoteEl) realOpenNoteEl.hidden = !real;
    }, 900);
  }

  // 按住交互：pad 按钮与胶囊两半都可触发；pointer 统一鼠标/触屏；记录 pointerId
  var activePointers = {}; // pointerId -> side
  // 鼠标/触控板 + 单人演示 = "点一下=这一半处于按住状态"。真双人（路B）不在这条分支里：
  // 那一半由对方设备按住，本机只需按住自己这一半，鼠标按得住，说法也仍是"按住"。
  function mouseClickMode() { return inputMode === 'mouse' && !pair.real; }
  ['l', 'r'].forEach(function (side) {
    [pads[side], halves[side]].forEach(function (el) {
      el.style.touchAction = 'none';
      el.addEventListener('pointerdown', function (e) {
        e.preventDefault();
        if (!inputMode) setInputMode(e.pointerType);
        if (pair.real && side !== mySide()) {
          // 对方那一半在本机永远按不动 —— 按钮 disabled 挡住了 pad，svg 那半还要在这里挡
          statusEl.textContent = '这一半在对方手机里 —— 你按不了它';
          statusEl.classList.add('lacking');
          return;
        }
        // 鼠标路径不捕获指针：捕获会把后续 mouseup 重定向回第一个按钮，"再点一下松开"就收不到了。
        if (!mouseClickMode() && el.setPointerCapture) { try { el.setPointerCapture(e.pointerId); } catch (x) {} }
        if (sim.armed && sim.side === side && !held[side]) {
          var realPid = holdPointer[side === 'l' ? 'r' : 'l'];
          if (mouseClickMode() || realPid === null || e.pointerId === realPid) {
            // 没有另一只真手，或按上来的还是同一根指针 → 这才是"单人"，走模拟
            sim.pointerId = e.pointerId;   // 仅用于释放对齐，不参与开盖判定
            startSimHold(side);
            return;
          }
          // 出现了第二个不同的 pointerId：那是真另一只手，撤销模拟按钮，走真实判定，
          // 否则真双人会被我们误标成"模拟"——把诚实标注用反了方向。
          disarmSim();
        }
        if (mouseClickMode()) {
          // 一次点击只可能命中一个按钮，所以"两半都在按住"必然来自两次独立点击。
          // 这里给一个按侧别命名的标记（不是伪造成第二个 pointerId）：鼠标的"同一只手"
          // 判定本来就不成立 —— 它只有一个指针，缺的就是那第二个人。
          if (held[side]) { setHold(side, false); return; }
          setHold(side, true, 'click-' + side);
          return;
        }
        activePointers[e.pointerId] = side;
        setHold(side, true, e.pointerId);
      });
      el.addEventListener('pointerup', function (e) { if (!mouseClickMode()) release(side, e.pointerId); });
      el.addEventListener('pointercancel', function (e) { if (!mouseClickMode()) release(side, e.pointerId); });
      el.addEventListener('pointerleave', function (e) { if (!mouseClickMode() && held[side] && activePointers[e.pointerId] === side) release(side, e.pointerId); });
    });
  });
  function release(side, pid) {
    if (sim.held && sim.side === side && sim.pointerId === pid && !mouseClickMode()) { endSimHold(); if (!present('l') || !present('r')) stopHoldPoll(); return; }
    if (holdPointer[side] === pid) { delete activePointers[pid]; setHold(side, false); }
  }
  // 兜底：pointerup 丢失（滑出屏幕/系统中断）时按 pointerId 精确释放
  window.addEventListener('pointerup', function (e) {
    if (mouseClickMode()) return;   // 鼠标路径的"松开"由再点一次完成，pointerup 不是松开指令
    if (sim.held && sim.pointerId === e.pointerId) { endSimHold(); if (!present('l') || !present('r')) stopHoldPoll(); return; }
    var side = activePointers[e.pointerId];
    if (side) release(side, e.pointerId);
  });

  $('#btn-replay').addEventListener('click', function () { startDemo(); });

  // ====== 路B：真双人配对（服务端中转，见 function/routes.mjs） ======
  var pairCodeEl = $('#pair-code'), pairModeEl = $('#pair-mode'), pairFootEl = $('#pair-foot');
  var SYNC_MS = 500;

  function roleTag() { return (pair.role || '').toUpperCase(); }
  function shareLink() {
    if (pair.role !== 'a') return null;   // 邀请函是 A 发出去的：B 手上没有可转发的东西，也不该有
    var base = location.href.split('#')[0].split('?')[0];
    // A 手上只有这张邀请函：链接里带的是"有人把另一半转交给我"这个凭据，不是那一半的钥匙。
    // 钥匙在对方点开时才由服务端交给他 —— A 的内存里从头到尾没出现过它（R50）。
    return base + (pair.bPath || ('?pair=' + pair.code + '#demo'));
  }
  function renderPairScreen() {
    if (!pairCodeEl) return;
    pairCodeEl.textContent = pair.code ? (window.TongpinPair ? TongpinPair.format(pair.code) : pair.code) : '——';
    if (pairModeEl) {
      pairModeEl.textContent = '当前通道：服务端中转 · 我是 ' + (roleTag() || '—')
        + (pair.role === 'b' ? '（邀请函已兑现）' : '（另一半在邀请函里，不在我手上）')
        + ' · ' + (pair.rtt ? '上次同步 ' + pair.rtt + 'ms' : '尚未同步');
    }
  }
  function renderPeerState() {
    if (!peerStateEl) return;
    if (!pair.code) { peerStateEl.textContent = '还没有配对码 —— 上面那个按钮会向服务端申请一个。'; return; }
    if (!pair.peer) { peerStateEl.textContent = '对方还没加入。加入之后，这一格会变成"已就位"。'; return; }
    peerStateEl.textContent = peerHolding() ? '对方正在按住 —— 保持住，别松手' : '对方已就位，还没按住';
    peerStateEl.classList.toggle('on', peerHolding());
  }
  function renderPairLive() {
    if (!pairLiveEl) return;
    if (!pair.real) { pairLiveEl.hidden = true; return; }
    pairLiveEl.hidden = false;
    pairLiveEl.className = 'pair-live' + (peerHolding() ? ' on' : '');
    var name = peerSide() === 'l' ? 'A' : 'B';
    pairLiveEl.textContent = '真双人进行中 · 你是 ' + roleTag() + ' · ' + name + ' 那边：'
      + (pair.peer ? (peerHolding() ? '正在按住' : '未按住') : '还没加入')
      + ' · 同步 ' + (pair.rtt || 0) + 'ms'
      + (pair.error ? ' · ' + pair.error : '');
    renderPeerState();
    renderPairScreen();
  }

  function startPairPoll() {
    if (pair.poll || !pair.real || !pair.code || !window.TongpinPair) return;
    pair.poll = setInterval(function () {
      if (!pair.real || cracked) { stopPairPoll(); return; }
      var t0 = Date.now();
      TongpinPair.sync(pair.code, pair.role, held[mySide()], pair.token).then(function (result) {
        pair.rtt = Date.now() - t0;
        pair.error = null;
        clearOffline();
        if (pair.offlineShown) {
          pair.offlineShown = false;
          if (pairFootEl) pairFootEl.textContent = '通道恢复了 —— 两个人各按住自己那一半就行。';
        }
        var wasHolding = peerHolding();
        pair.peer = result.peer || null;
        // 对方的"开始按住"用本机第一次观察到的时刻计时：两台手机时钟不同步，
        // 只有各自本地观察到的连续时长才撑得起"同时按住"这四个字。
        if (peerHolding()) { if (!wasHolding) pair.peerSince = Date.now(); }
        else pair.peerSince = 0;
        renderPairLive();
        if (present('l') && present('r')) startHoldPoll();
      }, function (error) {
        pair.error = pairErrorText(error);
        pair.peer = null; pair.peerSince = 0;
        // 轮询连续 15 秒接不上，才说"这条路撑不住"：一次抖动不算。
        if (error && OFFLINE_CODES[error.code]) noteOffline();
        renderPairLive();
      });
    }, SYNC_MS);
  }
  function stopPairPoll() { if (pair.poll) { clearInterval(pair.poll); pair.poll = null; } }

  function enterRealPair(result) {
    pair.real = true; pair.code = result.code; pair.role = result.role;
    // 每个人手里只有自己那一半的凭证：create 给 A 的是 token_a，join 给 B 的是 token_b。
    // 两个字段不会同时出现在同一个响应里，所以这里不存在"顺手把对方的钥匙读进内存"的可能。
    pair.token = result.token_a || result.token_b || null;
    pair.peer = null; pair.peerSince = 0; pair.error = null;
    applyPairPads();
    renderPairLive();
    startPairPoll();
    var btn = $('#btn-pair');
    if (btn) btn.textContent = '配对码 ' + TongpinPair.format(pair.code) + ' · 真双人进行中 →';
    // 顺着链接进来的人，落地就该看见自己那一半能按 —— 别让他再去找按钮
    if (pair.role === 'b') showStage('hold');
    if (statusEl && !stages.hold.hidden) {
      statusEl.textContent = '你是 ' + roleTag() + ' —— 只有你这一半能按，另一半在对方手机里';
    }
  }
  // 路B 连不上时不做勉强的第二通道：15 秒都没有一次成功往返，就把它说破。
  // "我们没做出来"在这里变成"我们想清楚了" —— 这个作品的意义是同时在场，降级成留言就不是它了。
  var OFFLINE_MS = 15000;
  // 只有"连不上"这一类才升级成诚实提示：钥匙不对（role_token_mismatch）是另一件事，
  // 把它的说明盖成"网络不通"就变成新的谎话了。
  var OFFLINE_CODES = { network_unreachable: true, function_unavailable: true, storage_unavailable: true };
  var OFFLINE_NOTE = '网络不太通，两个人同时在线这件事可能撑不住。你可以先把这句话录下来发给对方 —— 但那样它就只是一条消息了。这个胶囊的意义是同时在场，所以这里我们不假装它能用。';
  var offlineTimer = null;
  function noteOffline() {
    if (offlineTimer) return;
    offlineTimer = setTimeout(function () {
      offlineTimer = null;
      if (pair.error && pairFootEl) { pairFootEl.textContent = OFFLINE_NOTE; pair.offlineShown = true; }
    }, OFFLINE_MS);
  }
  function clearOffline() { if (offlineTimer) { clearTimeout(offlineTimer); offlineTimer = null; } }

  function failRealPair(error) {
    pair.real = false; pair.busy = false;
    stopPairPoll();
    restorePads();
    pair.error = pairErrorText(error);
    if (pairFootEl) pairFootEl.textContent = pair.error + ' 演示模式不受影响 —— 它本来就不依赖后端。';
    if (error && OFFLINE_CODES[error.code]) noteOffline();
    renderPairLive();
  }
  function createPair() {
    if (!window.TongpinPair) { failRealPair({ code: 'function_unavailable' }); return; }
    pair.busy = true;
    if (pairFootEl) pairFootEl.textContent = '正在向服务端申请配对码…';
    TongpinPair.create().then(function (result) {
      pair.busy = false;
      enterRealPair(result);
      if (pairFootEl) pairFootEl.textContent = '配对码已拿到，正在生成给对方那张邀请函…';
      // 邀请函单独要一次：服务端拼好链接的后半，里面只有"转交"这个凭据，没有那一半的钥匙。
      TongpinPair.invite(result.code, pair.token).then(function (inv) {
        pair.bPath = inv.b_path;
        if (pairFootEl) pairFootEl.textContent = '把下面这条链接发给对方（别只发那八个字）：它是邀请函，不是钥匙 —— 谁点开，另一半就交给谁。';
      }, function (error) {
        pair.error = pairErrorText(error);
        if (pairFootEl) pairFootEl.textContent = '邀请函没能生成：' + pair.error + ' 你可以重试，或先把配对码发给对方 —— 但只有码的人占不住另一半。';
      });
    }, function (error) { failRealPair(error); });
  }
  function joinPair(credential, allowRetry) {
    if (!window.TongpinPair) { failRealPair({ code: 'function_unavailable' }); return; }
    var code = TongpinPair.codeFromUrl();
    if (!code) { failRealPair({ code: 'invalid_code_format' }); return; }
    pair.busy = true;
    if (pairFootEl) pairFootEl.textContent = '正在兑现邀请函，认领 B 那一半…';
    TongpinPair.join(code, credential).then(function (result) {
      pair.busy = false;
      // 钥匙在这里交给来的人：join 的成功响应是它唯一一次离开服务端。
      // 不在这里把它留在内存里，B 之后每一次同步都会被服务端当成冒充 —— 上一版就是这样：
      // 页面显示"钥匙已认"，实际上从未同步成功过。
      enterRealPair(result);
      if (pairFootEl) pairFootEl.textContent = result.resumed
        ? '接管了 B 那一半（上一位已经超过 4 秒没有同步）。'
        : '你占了 B 那一半。回到按住画面，等两个人同时按住。';
    }, function (error) {
      // B 刚刷新页面时，上一位自己的槽位还没过期：等它变陈旧再试一次，只试一次。
      if (error && error.code === 'pair_full' && allowRetry) {
        pair.busy = false;
        if (pairFootEl) pairFootEl.textContent = '上一位（可能就是你自己的刷新）还没退出，等 4 秒后自动重试一次…';
        setTimeout(function () { joinPair(credential, false); }, 4600);
        return;
      }
      failRealPair(error);
    });
  }

  var btnCreate = $('#btn-create');
  if (btnCreate) btnCreate.addEventListener('click', function () {
    pendingCreate = true;
    if (location.hash === '#demo') startDemo(); else location.hash = '#demo';
  });
  var btnPair = $('#btn-pair');
  if (btnPair) btnPair.addEventListener('click', function () {
    showStage('pair');
    if (pair.real && pair.code) { renderPairLive(); return; }
    if (pair.busy) return;
    createPair();
  });
  var btnPairCopy = $('#btn-pair-copy');
  if (btnPairCopy) btnPairCopy.addEventListener('click', function () {
    if (!pair.code) { btnPairCopy.textContent = '还没有配对码'; setTimeout(function () { btnPairCopy.textContent = '复制分享链接'; }, 1800); return; }
    var link = shareLink();
    if (!link) { btnPairCopy.textContent = '另一半该由对方发给你'; setTimeout(function () { btnPairCopy.textContent = '复制分享链接'; }, 1800); return; }
    var txt = TongpinPair.format(pair.code) + '\n' + link;
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(txt).then(function () { btnPairCopy.textContent = '已复制'; }, function () { btnPairCopy.textContent = '复制失败，请长按选中'; });
    } else {
      btnPairCopy.textContent = '请长按选中复制';
    }
    setTimeout(function () { btnPairCopy.textContent = '复制分享链接'; }, 1800);
  });
  var btnPairBack = $('#btn-pair-back');
  if (btnPairBack) btnPairBack.addEventListener('click', function () { pair.blocked = false; showStage('hold'); renderPairLive(); });
  // 从 A 发来的链接进来的人：链接里是邀请函，点开就兑现成 B 那一半，不用先点任何按钮。
  // 刻意不提供"手输配对码加入"：只有码就没有转交凭据，那正是我们要堵住的抢位；
  // 但只拿着码的人得知道为什么进不去，所以这条路径要说破，而不是静默退回演示。
  function handlePairEntryFromUrl() {
    if (!window.TongpinPair) return;
    var code = TongpinPair.codeFromUrl();
    if (!code) return;
    var credential = null;
    var invite = TongpinPair.inviteFromUrl();
    if (invite) credential = { invite: invite };
    else {
      // 上一版的链接把钥匙直接放在 ?t= 里。已经发出去的东西不能半路失效，所以这条路继续认；
      // 但新链接不再这么拼 —— 直接放钥匙的链接一旦被转发，那一半就真的交出去了。
      var token = TongpinPair.tokenFromUrl();
      if (token) credential = { token: token };
    }
    if (!credential) {
      // 一次性拦截：他把这句话看完、点「回到演示按住」之后，路A 照常可走
      pair.blocked = true;
      if (peerStateEl) peerStateEl.textContent = '这八个字找不到另一半。';
      if (pairFootEl) pairFootEl.textContent = '只有配对码的人，服务端不会把另一半交给他 —— 这是刻意的：另一半由拿到邀请函的那个人保管。请让对方把完整链接发过来。';
      return;
    }
    joinPair(credential, true);
  }

  // ====== 波形：真人录音在场时画它自己的振幅包络，拿不到才回落成示意条 ======
  function seeded(seedStr) {
    var h = 2166136261;
    for (var i = 0; i < seedStr.length; i++) { h ^= seedStr.charCodeAt(i); h = Math.imul(h, 16777619); }
    return function () { h = Math.imul(h ^ (h >>> 15), 2246822507); h = Math.imul(h ^ (h >>> 13), 3266489909); return ((h ^= h >>> 16) >>> 0) / 4294967296; };
  }
  var waveCanvas = $('#wave');
  var waveNote = $('#wave-note');
  var WAVE_BARS = 64;
  // 包络值来自 tools/voice_peaks.py：50ms 一格 RMS，按这段声音自己的最大值归一化。
  // 0.003 那一格是真的安静，不是画错了，所以这里只做显示压缩（0.45 次幂），不平滑、不补框。
  function displayGamma(x) { return Math.pow(Math.min(1, Math.max(0, x)), 0.45); }

  function computeHeights() {
    var i, out = [];
    if (realPeaks && voiceReady) {
      var v = realPeaks.peaks, span = v.length / WAVE_BARS;
      for (i = 0; i < WAVE_BARS; i++) {
        var a = Math.floor(i * span), b = Math.max(a + 1, Math.floor((i + 1) * span)), s = 0, k = a;
        for (; k < b && k < v.length; k++) s += v[k];
        out.push(displayGamma(s / (Math.min(b, v.length) - a)));
      }
      return out;
    }
    var rnd = seeded('tongpin-demo-A');
    for (i = 0; i < WAVE_BARS; i++) {
      out.push((0.25 + rnd() * 0.75) * Math.sin((i / WAVE_BARS) * Math.PI));
    }
    return out;
  }

  var waveHeights = null;
  function waveReset() { waveHeights = null; }

  function markWaveNote() {
    if (!waveNote) return;
    if (realPeaks && voiceReady) {
      waveNote.className = 'wave-note';
      waveNote.textContent = '波形是这段录音自己的能量包络 · 每格 ' + (realPeaks.bucket_ms || 50) +
        'ms 有效值 · 共 ' + realPeaks.peaks.length + ' 格（凹陷处是他停下来的地方）';
    } else {
      waveNote.className = 'wave-note fake';
      waveNote.textContent = '波形不可用 —— 这一条只是示意图，不是这段声音的形状。';
    }
    var open = document.getElementById('demo-open');
    if (open && !open.hidden) drawWave(false);   // 开盖页已在眼前时，让画布和这句说明同步
  }

  function drawWave(progress) {
    var ctx = waveCanvas.getContext('2d');
    var w = waveCanvas.width, hgt = waveCanvas.height, mid = hgt / 2;
    if (!waveHeights) waveHeights = computeHeights();
    ctx.clearRect(0, 0, w, hgt);
    ctx.strokeStyle = '#6E675C'; ctx.lineWidth = 1;
    ctx.beginPath(); ctx.moveTo(4, mid); ctx.lineTo(w - 4, mid); ctx.stroke();
    var bars = WAVE_BARS, bw = (w - 16) / bars;
    for (var i = 0; i < bars; i++) {
      var a = Math.max(2, waveHeights[i] * (mid - 8));
      var played = (progress !== false) && (i / bars <= progress);
      ctx.strokeStyle = played ? '#B4432E' : '#2B2926';
      ctx.globalAlpha = played ? 0.9 : 0.75;
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(8 + i * bw + bw / 2, mid - a);
      ctx.lineTo(8 + i * bw + bw / 2, mid + a);
      ctx.stroke();
    }
    ctx.globalAlpha = 1;
  }

  function loadPeaks() {
    return fetch('assets/voice-peak.json', { method: 'GET', cache: 'no-store' })
      .then(function (r) { return r.ok ? r.json() : Promise.reject(new Error('HTTP ' + r.status)); })
      .then(function (j) { return (j && j.peaks && j.peaks.length >= WAVE_BARS) ? j : null; })
      .catch(function () { return null; });
  }

  // ====== 音频：优先真人录音 assets/voice-sample.wav，缺失则回落示意音 ======
  // M5′：真人样本由 tools/record_voice.py 录制 → tools/verify_voice.py 校验 → 放入
  // assets/ 目录即自动生效（无需改本文件）。载入失败静默回落，绝不白屏。
  var VOICE_SRC = 'assets/voice-sample.wav';
  var voiceEl = null, voiceReady = false, voiceMeta = null, realPeaks = null;

  function loadVoice() {
    return fetch(VOICE_SRC, { method: 'GET', cache: 'no-store' })
      .then(function (r) { return r.ok ? r.blob() : Promise.reject(new Error('HTTP ' + r.status)); })
      // 站点把 .wav 发成 application/octet-stream。实测这个浏览器能嗅探出 WAV，但"评委能不能听到
      // 这段人声"不该押在容器嗅探上（blob URL 的嗅探行为各家并不可保证），所以类型由我们自己补。
      .then(function (blob) {
        voiceEl = new Audio(URL.createObjectURL(new Blob([blob], { type: 'audio/wav' })));
        voiceEl.preload = 'auto';
        return new Promise(function (resolve) {
          var settled = false;
          var ok = function () { if (!settled) { settled = true; voiceReady = true; resolve(true); } };
          var bad = function () { if (!settled) { settled = true; resolve(false); } };
          voiceEl.addEventListener('loadedmetadata', function () {
            voiceMeta = {
              duration: voiceEl.duration,
              size: blob.size,
              type: blob.type || 'audio/wav'
            };
            ok();
          });
          voiceEl.addEventListener('error', bad);
          setTimeout(bad, 6000);
          voiceEl.load();
        });
      })
      .catch(function () { return false; });
  }

  function fmtDur(sec) {
    if (!isFinite(sec) || sec <= 0) return '';
    var m = Math.floor(sec / 60), s = Math.round(sec % 60);
    return m > 0 ? m + '分' + s + '秒' : s + '秒';
  }

  function markRealVoice() {
    if (!voiceReady || !voiceMeta) return;
    var d = fmtDur(voiceMeta.duration);
    var note = document.getElementById('play-note');
    if (note) note.textContent = '真人录音 · A 的声音';
    var vm = document.getElementById('voice-meta');
    if (vm) vm.textContent = '语音 ' + d + ' · 真人录音';
    var sm = document.getElementById('seal-a-meta');
    if (sm) sm.textContent = '一段语音 · ' + d + ' · 封入于 11 月 3 日';
    waveReset(); markWaveNote();
  }

  // 真人录音没能落进来时，不留一句"上线前替换"的空承诺。
  function markSampleVoice() {
    var note = document.getElementById('play-note');
    if (note) note.textContent = '这一段还是示意音 —— 真实的声音没能录进来';
    waveReset(); markWaveNote();
  }

  // 示意音：WebAudio 两音衰减（真人录音缺失时的回落）
  var audioCtx = null;
  function chime() {
    try {
      audioCtx = audioCtx || new (window.AudioContext || window.webkitAudioContext)();
      var t0 = audioCtx.currentTime;
      [[220, 0, 1.4], [329.63, 0.5, 1.8]].forEach(function (spec) {
        var o = audioCtx.createOscillator(), g = audioCtx.createGain();
        o.type = 'sine'; o.frequency.value = spec[0];
        g.gain.setValueAtTime(0, t0 + spec[1]);
        g.gain.linearRampToValueAtTime(0.18, t0 + spec[1] + 0.06);
        g.gain.exponentialRampToValueAtTime(0.001, t0 + spec[1] + spec[2]);
        o.connect(g); g.connect(audioCtx.destination);
        o.start(t0 + spec[1]); o.stop(t0 + spec[1] + spec[2] + 0.1);
      });
    } catch (e) { /* 无音频环境时静默 */ }
  }

  // ====== 播放 / 暂停 / 继续 ======
  // 进度源用 voiceEl.currentTime（真人录音），而不是自己按 performance.now() 推算：
  // 暂停后 audio 元素本身停住，进度天然对得上，恢复时不必再补偏移量。
  // 回落示意音（WebAudio chime）没有可暂停的元素，才用累加时间轴 fakeAcc。
  var playBtn = $('#btn-play'), playIco = $('#play-ico'), playTxt = $('#play-txt');
  var playState = 'idle', playRaf = null, playReset = null;
  var useRealClock = false, fakeAcc = 0, fakeT0 = 0, fakeDur = 2600;

  function setPlayState(s) {
    playState = s;
    if (!playBtn) return;
    playBtn.classList.toggle('is-playing', s === 'playing');
    playBtn.classList.toggle('is-paused', s === 'paused');
    if (playIco) playIco.textContent = (s === 'playing') ? '⏸' : '▶';
    if (playTxt) playTxt.textContent = (s === 'playing') ? '暂停' : (s === 'paused' ? '继续' : '播放');
  }
  function stopPlayRaf() { if (playRaf) { cancelAnimationFrame(playRaf); playRaf = null; } }
  function playProgress() {
    if (useRealClock && voiceEl && isFinite(voiceEl.duration) && voiceEl.duration > 0) {
      return Math.min(1, voiceEl.currentTime / voiceEl.duration);
    }
    return Math.min(1, (fakeAcc + (performance.now() - fakeT0)) / fakeDur);
  }
  function playTick() {
    var pr = playProgress();
    drawWave(pr);
    if (pr >= 1) { endPlay(); return; }
    if (playState === 'playing') playRaf = requestAnimationFrame(playTick);
  }
  function endPlay() {
    stopPlayRaf(); drawWave(1); setPlayState('idle');
    clearTimeout(playReset);
    playReset = setTimeout(function () { if (playState === 'idle') drawWave(false); }, 700);
  }
  // 音频被系统/浏览器拦下时（自动播放策略）退回示意音，并把高亮长度也换成示意音的长度 ——
  // 否则高亮按 17 秒走、耳朵里只有 2.3 秒，那是另一种不诚实。
  function startPlay() {
    clearTimeout(playReset);
    useRealClock = false; fakeAcc = 0; fakeDur = 2600;
    if (voiceReady && voiceEl) {
      try { voiceEl.currentTime = 0; } catch (e) {}
      useRealClock = true;
      var p = voiceEl.play();
      if (p && p.then) p.then(null, function () { useRealClock = false; chime(); });
    } else {
      chime();
    }
    fakeT0 = performance.now();
    setPlayState('playing');
    stopPlayRaf(); playRaf = requestAnimationFrame(playTick);
  }
  function pausePlay() {
    if (useRealClock && voiceEl) { try { voiceEl.pause(); } catch (e) {} }
    else { fakeAcc += performance.now() - fakeT0; }
    stopPlayRaf();          // 高亮停在最后一帧，不复位
    setPlayState('paused');
  }
  function resumePlay() {
    if (useRealClock && voiceEl) {
      var p = voiceEl.play();
      if (p && p.then) p.then(null, function () { useRealClock = false; fakeAcc = fakeDur * playProgress(); fakeT0 = performance.now(); chime(); });
    } else {
      fakeT0 = performance.now();
    }
    setPlayState('playing');
    stopPlayRaf(); playRaf = requestAnimationFrame(playTick);
  }
  // 离开开盖页：真正停掉声音，别让它在下拉的另一屏里继续放
  function abortPlay() {
    if (playState !== 'idle' && useRealClock && voiceEl) { try { voiceEl.pause(); } catch (e) {} }
    stopPlayRaf(); clearTimeout(playReset); setPlayState('idle');
  }

  if (playBtn) playBtn.addEventListener('click', function () {
    if (playState === 'playing') pausePlay();
    else if (playState === 'paused') resumePlay();
    else startPlay();
  });

  // 预载真人录音 + 它的能量包络（任一失败静默回落，且回落要说成实话）
  Promise.all([loadVoice(), loadPeaks()]).then(function (res) {
    realPeaks = res[1];
    if (res[0]) markRealVoice(); else markSampleVoice();
  });

  // 链接入口要在 route() 之前判：startDemo 要看 pair.blocked 决定落在哪一屏。
  handlePairEntryFromUrl();
  window.addEventListener('hashchange', route);
  route();
})();
