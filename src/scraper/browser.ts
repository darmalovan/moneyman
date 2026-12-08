import type { CompanyTypes } from "israeli-bank-scrapers";
import puppeteer from "puppeteer-extra";
import {
  TargetType,
  type Browser,
  type BrowserContext,
  type LaunchOptions,
} from "puppeteer";
import { createLogger } from "../utils/logger.js";
import {
  runInLoggerContext,
  loggerContextStore,
} from "../utils/asyncContext.js";
import type { DomainTracker } from "../security/domains.js";
import { solveTurnstile } from "./cloudflareSolver.js";

import StealthPlugin from "puppeteer-extra-plugin-stealth";
import UserAgentOverride from "puppeteer-extra-plugin-stealth/evasions/user-agent-override/index.js";
import WebglVendor from "puppeteer-extra-plugin-stealth/evasions/webgl.vendor/index.js";

export const acceptLanguage = "en-US,en;q=0.9,he;q=0.8";

/**
 * Present one consistent Linux desktop identity. By default the stealth
 * plugin rewrites a Linux user agent to Windows and reports a Mac GPU, which
 * contradicts the rest of the (Linux container) fingerprint.
 */
export const stealthOptions = {
  userAgent: { maskLinux: false, locale: acceptLanguage },
  webgl: {
    vendor: "Google Inc. (Intel)",
    renderer:
      "ANGLE (Intel, Mesa Intel(R) UHD Graphics 620 (KBL GT2), OpenGL 4.6)",
  },
};

const stealth = StealthPlugin();
stealth.enabledEvasions.delete("user-agent-override");
stealth.enabledEvasions.delete("webgl.vendor");
puppeteer.use(stealth);
puppeteer.use(UserAgentOverride(stealthOptions.userAgent));
puppeteer.use(WebglVendor(stealthOptions.webgl));

export const browserArgs = [
  "--disable-dev-shm-usage",
  "--no-sandbox",
  // Reduce easy automation fingerprints used by anti-bot providers.
  "--disable-blink-features=AutomationControlled",
];
const logger = createLogger("browser");

export async function createBrowser(
  executablePath?: string,
  signal?: AbortSignal,
  headless = true,
  userDataDir?: string,
): Promise<Browser> {
  // `signal` is deliberately not passed to puppeteer: puppeteer-extra
  // deep-merges the launch options, turning the AbortSignal into a plain
  // object that crashes puppeteer's launcher. We handle the abort ourselves,
  // matching puppeteer's behaviour of killing the browser process.
  const options = {
    headless,
    args: browserArgs,
    executablePath: executablePath || undefined,
    userDataDir: userDataDir || undefined,
    // Hide the "Chrome is being controlled by automated software" marker.
    ignoreDefaultArgs: ["--enable-automation"],
  } satisfies LaunchOptions;

  logger("Creating browser", options);
  signal?.throwIfAborted();
  const browser = await puppeteer.launch(options);
  if (userDataDir) browserProfiles.add(browser);
  if (signal) {
    const onAbort = () => browser.process()?.kill("SIGKILL");
    if (signal.aborted) {
      onAbort();
      signal.throwIfAborted();
    }
    signal.addEventListener("abort", onAbort, { once: true });
    browser.once("disconnected", () =>
      signal.removeEventListener("abort", onAbort),
    );
  }
  return browser;
}

export async function createSecureBrowserContext(
  browser: Browser,
  companyId: CompanyTypes,
  initDomainTracking: DomainTracker["initDomainTracking"],
): Promise<BrowserContext> {
  // With a persistent profile (userDataDir), only the default context keeps
  // its cookies on disk; a new context would be incognito and start fresh.
  const persistent = browserProfiles.has(browser);
  const context = persistent
    ? browser.defaultBrowserContext()
    : await browser.createBrowserContext();
  await initDomainTracking(context, companyId);
  if (!preparedContexts.has(context)) {
    preparedContexts.add(context);
    await initCloudflareSkipping(context);
  }
  return context;
}

/** Browsers launched with a persistent profile. */
const browserProfiles = new WeakSet<Browser>();
/** Contexts already set up, so a shared default context isn't set up twice. */
const preparedContexts = new WeakSet<BrowserContext>();

async function initCloudflareSkipping(browserContext: BrowserContext) {
  const activeContext = loggerContextStore.getStore();

  const cfParam = "__cf_chl_rt_tk";

  logger("Setting up Cloudflare skipping");
  browserContext.on(
    "targetcreated",
    runInLoggerContext(async (target) => {
      if (target.type() === TargetType.PAGE) {
        logger("Target created %o", target.type());
        const page = await target.page();
        if (!page) return;

        // The user agent (headless marker stripped, platform, client hints)
        // is set by the stealth plugin's UserAgentOverride. Calling
        // page.setUserAgent here would reset its platform values, and
        // evaluating on the page races with the scraper's first navigation.
        await page.setExtraHTTPHeaders({ "accept-language": acceptLanguage });
        await page.evaluateOnNewDocument(() => {
          // Apply lightweight stealth patches before page scripts run.
          Object.defineProperty(navigator, "webdriver", {
            get: () => undefined,
          });
          Object.defineProperty(navigator, "language", {
            get: () => "en-US",
          });
          Object.defineProperty(navigator, "languages", {
            get: () => ["en-US", "en", "he"],
          });
        });

        page.on(
          "framenavigated",
          runInLoggerContext((frame) => {
            const url = frame.url();
            if (!url || url === "about:blank") return;
            logger("Frame navigated", {
              url,
              parentFrameUrl: frame.parentFrame()?.url(),
            });
            if (url.includes(cfParam)) {
              logger("Cloudflare challenge detected");
              solveTurnstile(page).then(
                (res) => {
                  logger(`Cloudflare challenge ended with ${res} for ${url}`);
                },
                (error) => {
                  logger(`Cloudflare challenge failed for ${url}`, error);
                },
              );
            }
          }, activeContext),
        );
      }
    }, activeContext),
  );
}
