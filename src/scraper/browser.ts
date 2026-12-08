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

/** Plain language list: Chrome adds the q-values to Accept-Language itself. */
export const acceptLanguage = "en-US,en,he";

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
// Languages come from --lang/--accept-lang; this evasion would drop "he".
stealth.enabledEvasions.delete("navigator.languages");
puppeteer.use(stealth);
puppeteer.use(UserAgentOverride(stealthOptions.userAgent));
puppeteer.use(WebglVendor(stealthOptions.webgl));

export const browserArgs = [
  "--disable-dev-shm-usage",
  "--no-sandbox",
  // Reduce easy automation fingerprints used by anti-bot providers.
  "--disable-blink-features=AutomationControlled",
  // A typical desktop size instead of the 800x600 headless default.
  "--window-size=1920,1080",
  // Headless reports an 800x600 screen unless told otherwise.
  "--screen-info={1920x1080}",
  // Set the languages natively (navigator.languages and Accept-Language),
  // instead of overriding navigator properties from page scripts.
  "--lang=en-US",
  `--accept-lang=${acceptLanguage}`,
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
    // Use the real window size rather than emulating an 800x600 viewport.
    defaultViewport: null,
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
        // No navigator overrides here: defining properties on the navigator
        // object itself is an easy automation tell. The stealth plugin and
        // the --lang/--accept-lang flags cover webdriver and languages.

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
