// 声音地图册的"命根子"：线上真实点一次「导出长图」，把下载到的 PNG 存下来并量尺寸。
import { chromium } from 'playwright-core';
import { homedir } from 'node:os';

const BASE = process.env.BASE || 'https://sound-atlas-mevf20jzzf5.qoder.zone';
const OUT = 'C:/Users/23265/Documents/Qoder/2026-11-28/3f89da41/docs/screenshots';
const EXE = `${homedir()}/AppData/Local/ms-playwright/chromium-1254/chrome-win64/chrome.exe`;

const browser = await chromium.launch({ headless: true, executablePath: EXE });
const ctx = await browser.newContext({ viewport: { width: 420, height: 900 }, acceptDownloads: true });
const page = await ctx.newPage();
await page.goto(BASE + '/', { waitUntil: 'domcontentloaded' });

await page.click('#btn-demo');
await page.waitForTimeout(300);
await page.click('#btn-add-all');
await page.waitForTimeout(300);
await page.click('#btn-to-atlas');
await page.waitForSelector('#view-atlas:not([hidden])');
await page.screenshot({ path: `${OUT}/SA-b-map.png`, fullPage: true });

const dl = page.waitForEvent('download', { timeout: 15000 });
await page.click('#btn-export');
const file = await dl;
const p = `${OUT}/SA-c-export.png`;
await file.saveAs(p);
const note = (await page.textContent('#export-note') || '').trim();
await page.screenshot({ path: `${OUT}/SA-d-exported.png`, fullPage: true });

const buf = await file.createReadStream().then(s => new Response(s).arrayBuffer()).catch(async () => {
  const fs = await import('node:fs/promises'); return await fs.readFile(p);
});
const u8 = new Uint8Array(buf);
const w = (u8[16] << 24) | (u8[17] << 16) | (u8[18] << 8) | u8[19];
const h = (u8[20] << 24) | (u8[21] << 16) | (u8[22] << 8) | u8[23];
console.log(JSON.stringify({ suggested: file.suggestedFilename(), bytes: u8.length, png: `${w}x${h}`, note }));
await browser.close();
