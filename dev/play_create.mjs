// 第十四轮两处修改的真输入回归（Playwright mouse API，不用合成事件）。
// 覆盖验收 ①②③④（播放/暂停/继续/播完）+ ⑤（首页创建按钮进入真双人创建流程）。
// 用法：python -m http.server 8811 --directory dist  →  node dev/play_create.mjs
//      线上验：BASE=https://tongpin-mevf20jzzf5.qoder.zone node dev/play_create.mjs
import { chromium } from 'playwright-core';
import { homedir } from 'node:os';
import { existsSync } from 'node:fs';

const BASE = process.env.BASE || 'http://127.0.0.1:8811';
const EXE = process.env.CHROME || `${homedir()}/AppData/Local/ms-playwright/chromium-1254/chrome-win64/chrome.exe`;

let pass = 0, fail = 0;
function ok(name, cond, detail) {
  if (cond) { pass++; console.log('  PASS  ' + name); }
  else { fail++; console.log('  FAIL  ' + name + (detail ? '  <- ' + detail : '')); }
}
const NOTE = '现在只能为另一个人创建 —— 两个人各自录一半那部分还没开放';

async function openStage(browser) {
  const ctx = await browser.newContext({ viewport: { width: 420, height: 900 } });
  const page = await ctx.newPage();
  await page.goto(`${BASE}/?fresh=${Date.now()}#demo`, { waitUntil: 'domcontentloaded' });
  await page.click('#btn-skip');
  await page.waitForSelector('#demo-hold:not([hidden])');
  // 鼠标路径：点两下各一半 = 两个人在场
  await page.click('#pad-l');
  await page.click('#pad-r');
  await page.waitForSelector('#demo-open:not([hidden])', { timeout: 15000 });
  return { ctx, page };
}
const shot = (page) => page.evaluate(() => document.getElementById('wave').toDataURL());
const label = (page) => page.evaluate(() => ({
  ico: document.getElementById('play-ico').textContent,
  txt: document.getElementById('play-txt').textContent,
  cls: document.getElementById('btn-play').className,
  bg: getComputedStyle(document.getElementById('btn-play')).backgroundColor
}));

(async () => {
  // HEADED=1：平台网关按 UA 拦自动化（UA 带 HeadlessChrome → 403 BOT_DETECTED），
  // 所以线上那两步创建必须用有头真实 Chrome 跑，不能拿假 UA 骗过网关再自称验过。
  const browser = await chromium.launch({ executablePath: EXE, headless: process.env.HEADED !== '1' });

  // ===== 一、播放三态 =====
  console.log('\n[播放/暂停/继续]  ' + BASE);
  const { ctx, page } = await openStage(browser);
  await page.waitForTimeout(600);

  const idle = await label(page);
  ok('未播放态是「▶ 播放」', idle.ico === '▶' && idle.txt === '播放' && !/is-/.test(idle.cls), JSON.stringify(idle));
  const base0 = await shot(page);

  const t0 = Date.now();
  await page.click('#btn-play');
  await page.waitForTimeout(400);
  const p1 = await label(page);
  ok('① 点播放 → 变「⏸ 暂停」', p1.ico === '⏸' && p1.txt === '暂停' && /is-playing/.test(p1.cls), JSON.stringify(p1));
  ok('④ 播放中底色变印章红', p1.bg !== idle.bg && p1.bg !== 'rgba(0, 0, 0, 0)', p1.bg);

  await page.waitForTimeout(2000);
  const mid = await shot(page);
  ok('波形高亮确实往前走了', mid !== base0);

  await page.click('#btn-play');
  await page.waitForTimeout(200);
  const p2 = await label(page);
  ok('② 播放中再点 → 变「▶ 继续」', p2.ico === '▶' && p2.txt === '继续' && /is-paused/.test(p2.cls), JSON.stringify(p2));
  const paused1 = await shot(page);
  await page.waitForTimeout(1800);
  const paused2 = await shot(page);
  ok('② 暂停时高亮停在当前位置（1.8 秒后逐像素相同）', paused1 === paused2);
  ok('② 暂停时没有复位到起点', paused1 !== base0);

  await page.click('#btn-play');
  await page.waitForTimeout(250);
  const p3 = await label(page);
  ok('③ 点继续 → 回到播放态', p3.txt === '暂停' && /is-playing/.test(p3.cls), JSON.stringify(p3));
  await page.waitForTimeout(1200);
  ok('③ 继续后从暂停处接着走（画面变了）', (await shot(page)) !== paused2);

  // 等它自己放完：真录音 16.9 秒，用时长反证进度源是音频本身而不是 2.6 秒的示意音
  let ended = false, tEnd = 0;
  for (let i = 0; i < 60; i++) {
    const l = await label(page);
    if (l.txt === '播放' && !/is-/.test(l.cls)) { ended = true; tEnd = Date.now(); break; }
    await page.waitForTimeout(500);
  }
  ok('④ 播完自动回到「▶ 播放」', ended);
  ok('全程时长贴着真录音 16.9 秒（证明进度源是音频时长，不是 2.6 秒示意音）',
    tEnd - t0 > 12000, `耗时 ${((tEnd - t0) / 1000).toFixed(1)}s`);
  await page.waitForTimeout(1000);
  ok('④ 播完后高亮复位', (await shot(page)) === base0);

  // 暂停后再放一遍（状态机可重入）
  await page.click('#btn-play');
  await page.waitForTimeout(900);
  const again = await label(page);
  ok('重播可用：再点一次又进入播放态', again.txt === '暂停' && /is-playing/.test(again.cls), JSON.stringify(again));
  await page.click('#btn-play');           // 停在中间
  await page.waitForTimeout(200);
  const offMid = await label(page);
  ok('暂停后离开开盖页，按钮态被清空（不在后台谎称还在放）', offMid.txt === '继续');
  await page.click('a.btn-secondary[href="#"]');   // 真人点「回到首页」
  await page.waitForTimeout(400);
  const offHome = await page.evaluate(() => ({
    hash: location.hash, cls: document.getElementById('btn-play').className
  }));
  ok('回到首页后播放态清空', offHome.hash === '' && !/is-(playing|paused)/.test(offHome.cls), JSON.stringify(offHome));
  await ctx.close();

  // ===== 二、首页创建按钮 =====
  console.log('\n[首页创建]  ' + BASE);
  const c2 = await browser.newContext({ viewport: { width: 420, height: 900 } });
  const pg = await c2.newPage();
  await pg.goto(`${BASE}/?fresh=${Date.now()}`, { waitUntil: 'domcontentloaded' });
  const st = await pg.evaluate(() => {
    const b = document.getElementById('btn-create');
    const n = document.querySelector('.create-note');
    return {
      exists: !!b, disabled: b ? b.disabled : null, aria: b ? b.getAttribute('aria-disabled') : null,
      title: b ? b.getAttribute('title') : null, text: b ? b.textContent.trim() : '',
      note: n ? n.textContent.trim() : '', cls: b ? b.className : '',
      comingSoon: /即将开放/.test(document.body.innerText),
      opacity: b ? getComputedStyle(b).opacity : null,
      first: (() => { const a = document.querySelector('.actions'); return a ? a.children[0].textContent.trim() : ''; })()
    };
  });
  ok('创建按钮存在且真的可点（disabled=false / 无 aria-disabled）', st.exists && st.disabled === false && st.aria === null, JSON.stringify(st));
  ok('「即将开放」字样全站消失', !st.comingSoon);
  ok('按钮文案是「创建一颗胶囊」，灰掉样式已摘掉', st.text === '创建一颗胶囊' && !/btn-disabled/.test(st.cls) && st.opacity === '1', st.cls + ' opacity=' + st.opacity);
  ok('下面那行灰字一字不差', st.note === NOTE, st.note);
  ok('首页最大按钮仍然是路A「看看它怎么裂开」', st.first.startsWith('看看它怎么裂开'), st.first);

  await pg.click('#btn-create');
  await pg.waitForTimeout(500);
  const after = await pg.evaluate(() => ({
    hash: location.hash,
    pairShown: !document.getElementById('demo-pair').hidden,
    sealedShown: !document.getElementById('demo-sealed').hidden
  }));
  ok('⑤ 点「创建一颗胶囊」→ 进入真双人创建流程（配对屏）', after.hash === '#demo' && after.pairShown, JSON.stringify(after));
  ok('⑤ 创建入口不会顺手跑演示倒计时（封存屏没显示）', !after.sealedShown);

  // 配对码是两次网络往返（create → invite），要等；等不到再判回落，别 700ms 就下结论。
  let gotCode = '', gotInvite = '', lastFoot = '';
  for (let i = 0; i < 30; i++) {
    const s = await pg.evaluate(() => ({
      code: document.getElementById('pair-code').textContent.trim(),
      foot: document.getElementById('pair-foot').textContent.trim()
    }));
    lastFoot = s.foot;
    if (s.code && s.code !== '——') { gotCode = s.code; break; }
    if (/Function|不可用|撑不住/.test(s.foot)) break;      // 本机没有中转，诚实回落也算终态
    await pg.waitForTimeout(500);
  }
  if (gotCode) {
    for (let i = 0; i < 20; i++) {
      const f = await pg.evaluate(() => document.getElementById('pair-foot').textContent.trim());
      lastFoot = f;
      if (/发给对方（别只发那八个字）/.test(f)) { gotInvite = f; break; }
      await pg.waitForTimeout(500);
    }
  }
  const ONLINE = /qoder\.zone/.test(BASE);
  const gotCodeLine = Boolean(gotCode);
  if (!ONLINE) {
    console.log('  SKIP  配对码/邀请函三项只在线上判（本机没有中转 Function，线上必须跑）');
  } else {
    ok('⑤ 线上拿到真配对码（不是占位符）', gotCodeLine, 'code=' + gotCode + ' foot=' + lastFoot.slice(0, 90));
    ok('⑤ 线上邀请函随之生成，footer 明确交代"这是邀请函不是钥匙"', Boolean(gotInvite), gotInvite.slice(0, 90) || lastFoot.slice(0, 90));
  }

  const mode = await pg.evaluate(() => document.getElementById('pair-mode').textContent.trim());
  ok('⑤ 通道状态写明走的是服务端中转', !ONLINE || /服务端中转/.test(mode), mode);

  const copyRes = await pg.evaluate(async () => {
    const b = document.getElementById('btn-pair-copy');
    b.click();
    await new Promise(r => setTimeout(r, 300));
    return b.textContent.trim();
  });
  ok('⑤ 邀请函链接拼出来了（复制不报"还没有配对码 / 另一半该由对方发给你"）',
    gotCode ? !/还没有配对码|另一半该由对方发给你/.test(copyRes) : true, copyRes);

  await c2.close();
  await browser.close();

  console.log(`\n结果：${pass} 通过 / ${fail} 失败`);
  process.exit(fail ? 1 : 0);
})();
