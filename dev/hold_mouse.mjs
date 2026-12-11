// 真输入回归：Playwright 的 mouse / touch API，不再用合成 PointerEvent。
// 起因：之前多次报"路A 走完"，用的都是页面里 dispatchEvent 的合成事件，
// 真实鼠标产生不出那个序列（一只鼠标只有一个指针），电脑评委其实走不通。
// 用法：先起静态服务（python -m http.server 8811 --directory dist），再 node dev/hold_mouse.mjs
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

function findExe() {
  if (existsSync(EXE)) return EXE;
  throw new Error('找不到 chromium：' + EXE);
}

async function openDemo(browser, hasTouch) {
  const ctx = await browser.newContext({ hasTouch, viewport: { width: 420, height: 900 } });
  const page = await ctx.newPage();
  await page.goto(BASE + '/?fresh=' + Date.now() + '#demo', { waitUntil: 'domcontentloaded' });
  await page.click('#btn-skip');           // 跳过 10 秒倒计时
  await page.waitForSelector('#demo-hold:not([hidden])');
  return { ctx, page };
}

async function label(page, sel) { return (await page.textContent(sel) || '').trim(); }
async function shown(page, sel) { return await page.isVisible(sel); }

async function clickCenter(page, sel) {
  const box = await page.locator(sel).boundingBox();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.up();
}

// 真触屏：CDP 派发 touch 事件，两个触点 = 两个不同 pointerId
async function touchStart(page, sels) {
  const cdp = await page.context().newCDPSession(page);
  const points = [];
  for (const s of sels) {
    const box = await page.locator(s).boundingBox();
    points.push({ x: box.x + box.width / 2, y: box.y + box.height / 2, id: points.length + 1 });
  }
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: points });
  return { cdp, points };
}

const browser = await chromium.launch({ headless: true, executablePath: findExe() });

// ===== 1. 鼠标：点两下才裂开，且说法不是"按住" =====
console.log('\n== 鼠标路径（真实 mouse.down/up）==');
{
  const { ctx, page } = await openDemo(browser, false);
  ok('开局仍是原说法「按住左半」', (await label(page, '#pad-l')).startsWith('按住左半'), await label(page, '#pad-l'));

  await clickCenter(page, '#pad-l');
  const bodyCls = await page.getAttribute('body', 'class');
  ok('首次按下判定为 mouse，body 挂上 input-mouse', /input-mouse/.test(bodyCls), bodyCls);
  ok('提示行换成鼠标版', (await label(page, '#hold-hint')).includes('一只鼠标只有一个指针'), await label(page, '#hold-hint'));
  ok('左半进入"已按住"状态（持续，不是一闪而过）', await page.locator('#pad-l').evaluate(el => el.classList.contains('held')));
  ok('左半文案变成「再点一下：松开」', (await label(page, '#pad-l')).startsWith('再点一下'), await label(page, '#pad-l'));
  ok('右半变成模拟按钮，且说法是"点一下"不是"长按"', (await label(page, '#pad-r')).startsWith('点一下（模拟对方）'), await label(page, '#pad-r'));

  await clickCenter(page, '#pad-r');
  await page.waitForSelector('#demo-open:not([hidden])', { timeout: 4000 }).catch(() => {});
  ok('两次点击后裂开', await shown(page, '#demo-open'));
  ok('开盖页声明这是鼠标开盖', (await label(page, '#mouse-open-note')).includes('一只鼠标只有一个指针'));
  ok('开盖页同时声明 B 侧是模拟', await shown(page, '#sim-open-note'));
  ok('波形用的是真实包络（本地 voice-peak.json 在场）', (await label(page, '#wave-note')).includes('能量包络'), await label(page, '#wave-note'));
  ok('B 侧是新文字', (await label(page, '#letter-b')).startsWith('我其实想问的是'));
  await ctx.close();
}

// ===== 2. 鼠标：只点一下打不开；再点一下能松开 =====
console.log('\n== 鼠标路径的反面（一次点击不算在场）==');
{
  const { ctx, page } = await openDemo(browser, false);
  await clickCenter(page, '#pad-l');
  await page.waitForTimeout(1200);
  ok('只点一下不会裂开', !(await shown(page, '#demo-open')));
  await clickCenter(page, '#pad-l');
  await page.waitForTimeout(400);
  ok('再点一下松开，回到未按住', !(await page.locator('#pad-l').evaluate(el => el.classList.contains('held'))));
  ok('松开后右半撤销模拟按钮（两侧全松不假装有人）', (await label(page, '#pad-r')).startsWith('点一下：这一半在按住'), await label(page, '#pad-r'));
  await ctx.close();
}

// ===== 3. 触屏：文案与判定一行都没被改动 =====
console.log('\n== 触屏路径（真实 touch，两个 pointerId）==');
{
  const { ctx, page } = await openDemo(browser, true);
  const t = await touchStart(page, ['#pad-l']);
  await page.waitForTimeout(200);
  const bodyCls = await page.getAttribute('body', 'class');
  ok('首次按下判定为 touch，body 挂上 input-touch', /input-touch/.test(bodyCls), bodyCls);
  ok('提示行保持原句', (await label(page, '#hold-hint')).includes('两个不同的手'), await label(page, '#hold-hint'));
  ok('模拟按钮仍是「长按此处」的说法', (await label(page, '#pad-r')).startsWith('长按此处'), await label(page, '#pad-r'));

  const box = await page.locator('#pad-r').boundingBox();
  await t.cdp.send('Input.dispatchTouchEvent', {
    type: 'touchStart',
    touchPoints: [t.points[0], { x: box.x + box.width / 2, y: box.y + box.height / 2, id: 2 }],
  });
  await page.waitForSelector('#demo-open:not([hidden])', { timeout: 4000 }).catch(() => {});
  ok('双指各按一半 → 裂开', await shown(page, '#demo-open'));
  ok('真双指不标模拟', !(await shown(page, '#sim-open-note')));
  ok('真双指不标鼠标开盖', !(await shown(page, '#mouse-open-note')));
  await ctx.close();
}

console.log('\n' + (fail === 0 ? '全部通过' : '有失败项') + '（通过 ' + pass + ' / 失败 ' + fail + '）');
await browser.close();
process.exit(fail === 0 ? 0 : 1);
