// 第十四轮改完之后重拍的三张证据图（真实鼠标点击，线上域名）。
// 用法：node dev/shot_final.mjs            → 线上
//      BASE=http://127.0.0.1:8811 node dev/shot_final.mjs
import { chromium } from 'playwright-core';
import { homedir } from 'node:os';

const BASE = process.env.BASE || 'https://tongpin-mevf20jzzf5.qoder.zone';
const OUT = process.env.OUT || 'C:/Users/23265/Documents/Qoder/2026-11-28/3f89da41/docs/screenshots';
const EXE = `${homedir()}/AppData/Local/ms-playwright/chromium-1254/chrome-win64/chrome.exe`;

async function clickCenter(page, sel) {
  const box = await page.locator(sel).boundingBox();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.up();
}

const browser = await chromium.launch({ headless: true, executablePath: EXE });
const ctx = await browser.newContext({ viewport: { width: 420, height: 900 }, deviceScaleFactor: 2 });
const page = await ctx.newPage();

// 一、首页：创建按钮从灰变可用 + 那行灰字
await page.goto(BASE + '/?fresh=' + Date.now(), { waitUntil: 'domcontentloaded' });
await page.waitForTimeout(900);
await page.screenshot({ path: `${OUT}/M1-a.png`, fullPage: false });
console.log('首页: create=' + (await page.getAttribute('#btn-create', 'disabled')) +
  ' note=' + (await page.textContent('.create-note')).trim());

// 二、开盖页（未播放态）
await page.goto(BASE + '/?fresh=' + Date.now() + '#demo', { waitUntil: 'domcontentloaded' });
await page.click('#btn-skip');
await page.waitForSelector('#demo-hold:not([hidden])');
await clickCenter(page, '#pad-l');
await clickCenter(page, '#pad-r');
await page.waitForSelector('#demo-open:not([hidden])', { timeout: 12000 });
await page.waitForTimeout(700);
await page.screenshot({ path: `${OUT}/M5-d-new-letter-b.png`, fullPage: false });

// 三、播放到一半暂停：能看到「▶ 继续」和停在中间的红色高亮
await clickCenter(page, '#btn-play');
await page.waitForTimeout(6200);            // 16.9 秒的录音走到约三分之一
await clickCenter(page, '#btn-play');       // 暂停
await page.waitForTimeout(1400);            // 等 1.4 秒，证明它没有偷偷继续走
const st = await page.evaluate(() => ({
  label: document.getElementById('btn-play').textContent.trim().slice(0, 12),
  cls: document.getElementById('btn-play').className,
  bg: getComputedStyle(document.getElementById('btn-play')).backgroundColor,
  wave: document.getElementById('wave-note').textContent.trim().slice(0, 24)
}));
await page.screenshot({ path: `${OUT}/M5-e-play-paused.png`, fullPage: false });
console.log('暂停态: ' + JSON.stringify(st));
await browser.close();
