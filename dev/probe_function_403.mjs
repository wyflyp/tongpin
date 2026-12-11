// 诊断：浏览器同源 fetch 打 /functions/v1/app/api/pair/create 为什么 403
// 用 Playwright 真实网络栈，并把请求头/响应头打出来。
import { chromium } from 'playwright-core';
import { homedir } from 'node:os';

const BASE = process.env.BASE || 'https://tongpin-mevf20jzzf5.qoder.zone';
const EXE = process.env.CHROME || `${homedir()}/AppData/Local/ms-playwright/chromium-1254/chrome-win64/chrome.exe`;

(async () => {
  // 网关按 UA 拦自动化：UA 里带 HeadlessChrome 直接 BOT_DETECTED。
  // 所以线上验 ⑤ 必须用有头模式（真实 Chrome UA），不能拿假 UA 冒充 —— 那是在骗自己。
  const browser = await chromium.launch({ executablePath: EXE, headless: process.env.HEADED !== '1' });
  const ctx = await browser.newContext();
  const page = await ctx.newPage();
  console.log('UA = ' + await page.evaluate(() => navigator.userAgent).catch(() => '?'));
  page.on('request', (r) => {
    if (r.url().includes('/functions/')) {
      console.log('\n>> ' + r.method() + ' ' + r.url());
      console.log('   headers: ' + JSON.stringify(r.headers(), null, 0).slice(0, 500));
    }
  });
  page.on('response', async (res) => {
    if (res.url().includes('/functions/')) {
      console.log('<< ' + res.status() + ' ' + res.url());
      console.log('   resp-headers: ' + JSON.stringify(res.headers()).slice(0, 400));
      console.log('   body: ' + (await res.text().catch(() => '')).slice(0, 300));
    }
  });
  await page.goto(BASE + '/?fresh=' + Date.now(), { waitUntil: 'domcontentloaded' });
  const out = await page.evaluate(async () => {
    const r = await fetch('/functions/v1/app/api/pair/create', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({}), credentials: 'same-origin', cache: 'no-store'
    });
    return { status: r.status, body: (await r.text()).slice(0, 300), origin: location.origin };
  });
  console.log('\n页面内直接 fetch 结果: ' + JSON.stringify(out));
  await browser.close();
})();
