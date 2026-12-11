import { chromium } from 'playwright-core';
import { homedir } from 'node:os';
const EXE = `${homedir()}/AppData/Local/ms-playwright/chromium-1254/chrome-win64/chrome.exe`;
const b = await chromium.launch({ headless: true, executablePath: EXE });
const p = await (await b.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2 })).newPage();
await p.goto('https://tongpin-mevf20jzzf5.qoder.zone/?fresh=' + Date.now(), { waitUntil: 'domcontentloaded' });
await p.waitForTimeout(800);
await p.screenshot({ path: 'C:/Users/23265/Documents/Qoder/2026-11-28/3f89da41/docs/screenshots/M1-a-mobile.png' });
console.log(await p.evaluate(() => {
  const n = document.querySelector('.create-note').getBoundingClientRect();
  const c = document.querySelector('#btn-create').getBoundingClientRect();
  return JSON.stringify({ noteTop: Math.round(n.top), noteH: Math.round(n.height), btnBottom: Math.round(c.bottom), overlap: n.top < c.bottom, lines: Math.round(n.height / 18) });
}));
await b.close();
