// 鼠标路径的两张证据图（真实 mouse.down/up，非合成事件）：按住态 + 开盖声明。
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
await page.goto(BASE + '/?fresh=' + Date.now() + '#demo', { waitUntil: 'domcontentloaded' });
await page.click('#btn-skip');
await page.waitForSelector('#demo-hold:not([hidden])');
await clickCenter(page, '#pad-l');
await page.waitForTimeout(400);
await page.screenshot({ path: `${OUT}/M6-a-mouse-held.png`, fullPage: false });
await clickCenter(page, '#pad-r');
await page.waitForSelector('#demo-open:not([hidden])', { timeout: 6000 });
await page.waitForTimeout(500);
await page.screenshot({ path: `${OUT}/M6-b-mouse-open.png`, fullPage: false });
const facts = {
  hint: (await page.textContent('#hold-hint'))?.trim(),
  mouseNote: (await page.textContent('#mouse-open-note'))?.trim().slice(0, 40),
  wave: (await page.textContent('#wave-note'))?.trim().slice(0, 30),
  letter: (await page.textContent('#letter-b'))?.trim().slice(0, 20),
};
console.log(JSON.stringify(facts, null, 1));
await browser.close();
