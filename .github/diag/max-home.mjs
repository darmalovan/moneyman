// Temporary diagnostic: load Max's public homepage (no login) and report what it serves.
// Sends a screenshot to the configured Telegram chat; prints no IPs or page text.
import puppeteer from "puppeteer";
import { config } from "./dst/config.js";

const out = (k, v) => console.log(`${k}: ${v}`);
const browser = await puppeteer.launch({
  headless: true,
  executablePath: process.env.PUPPETEER_EXECUTABLE_PATH,
  // Same flags the moneyman scraper uses, to reproduce what it sees.
  args: ["--disable-dev-shm-usage", "--no-sandbox", "--disable-blink-features=AutomationControlled"],
  ignoreDefaultArgs: ["--enable-automation"],
});
const page = await browser.newPage();
const statuses = [];
page.on("response", (r) => {
  if (r.request().isNavigationRequest()) statuses.push(`${r.status()} ${new URL(r.url()).hostname}`);
});
try {
  await page.goto("https://www.max.co.il", { waitUntil: "networkidle2", timeout: 60000 });
} catch (e) {
  out("goto error", e.message);
}
await new Promise((r) => setTimeout(r, 5000));
const info = await page.evaluate(() => ({
  title: document.title,
  host: location.hostname,
  path: location.pathname,
  personalArea: !!document.querySelector(".personal-area > a.go-to-personal-area"),
  personalAreaLoose: !!document.querySelector(".personal-area, a.go-to-personal-area"),
  radware: /perfdrive|radware|captcha|shieldsquare/i.test(document.documentElement.outerHTML),
  iframes: [...document.querySelectorAll("iframe")].map((f) => { try { return new URL(f.src).hostname; } catch { return ""; } }).filter(Boolean),
}));
out("navigations", statuses.join(" | "));
for (const [k, v] of Object.entries(info)) out(k, JSON.stringify(v));
const shot = "/tmp/max-home.png";
await page.screenshot({ path: shot, fullPage: false });
await browser.close();

const tg = config.options.notifications.telegram;
if (tg) {
  const fs = await import("node:fs");
  const form = new FormData();
  form.append("chat_id", tg.chatId);
  form.append("caption", `[diag] Max homepage via home exit node: title="${info.title}", personal-area=${info.personalArea}, radware=${info.radware}`);
  form.append("photo", new Blob([fs.readFileSync(shot)]), "max-home.png");
  const res = await fetch(`https://api.telegram.org/bot${tg.apiKey}/sendPhoto`, { method: "POST", body: form });
  out("telegram", res.ok ? "sent" : `failed ${res.status}`);
} else {
  out("telegram", "not configured");
}
