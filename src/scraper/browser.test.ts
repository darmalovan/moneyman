import { EventEmitter, getEventListeners } from "node:events";
import puppeteer from "puppeteer-extra";
import StealthPlugin from "puppeteer-extra-plugin-stealth";
import UserAgentOverride from "puppeteer-extra-plugin-stealth/evasions/user-agent-override/index.js";
import WebglVendor from "puppeteer-extra-plugin-stealth/evasions/webgl.vendor/index.js";
import {
  acceptLanguage,
  createBrowser,
  createSecureBrowserContext,
  stealthOptions,
} from "./browser.js";

jest.mock("puppeteer-extra", () => ({
  __esModule: true,
  default: { use: jest.fn(), launch: jest.fn() },
}));
jest.mock("puppeteer-extra-plugin-stealth", () => {
  const enabledEvasions = new Set([
    "navigator.webdriver",
    "navigator.languages",
    "user-agent-override",
    "webgl.vendor",
  ]);
  return {
    __esModule: true,
    default: jest.fn(() => ({ name: "stealth", enabledEvasions })),
  };
});
jest.mock(
  "puppeteer-extra-plugin-stealth/evasions/user-agent-override/index.js",
  () => ({
    __esModule: true,
    default: jest.fn((opts) => ({ name: "user-agent-override", opts })),
  }),
);
jest.mock(
  "puppeteer-extra-plugin-stealth/evasions/webgl.vendor/index.js",
  () => ({
    __esModule: true,
    default: jest.fn((opts) => ({ name: "webgl.vendor", opts })),
  }),
);

// Captured at import time, before beforeEach clears the mocks.
const registeredPlugins = jest
  .mocked(puppeteer.use)
  .mock.calls.map(([plugin]) => plugin as unknown as { name: string });

describe("stealth setup", () => {
  it("replaces the default user-agent and WebGL evasions with consistent Linux ones", () => {
    const stealth = jest.mocked(StealthPlugin).mock.results[0].value;
    expect([...stealth.enabledEvasions]).toEqual(["navigator.webdriver"]);
    expect(registeredPlugins.map(({ name }) => name)).toEqual([
      "stealth",
      "user-agent-override",
      "webgl.vendor",
    ]);
  });

  it("does not mask Linux as another OS", () => {
    expect(UserAgentOverride).toHaveBeenCalledWith({
      maskLinux: false,
      locale: acceptLanguage,
    });
  });

  it("reports a Linux GPU, not the default Mac one", () => {
    expect(WebglVendor).toHaveBeenCalledWith(stealthOptions.webgl);
    expect(stealthOptions.webgl.renderer).toMatch(/Mesa/);
    expect(stealthOptions.webgl.renderer).not.toMatch(/Iris OpenGL Engine/);
  });
});

function fakeBrowser() {
  const kill = jest.fn();
  const browser = Object.assign(new EventEmitter(), {
    process: () => ({ kill }),
  });
  return { browser, kill };
}

describe("createBrowser", () => {
  beforeEach(() => jest.clearAllMocks());

  it("does not pass the AbortSignal through puppeteer-extra", async () => {
    const { browser } = fakeBrowser();
    jest.mocked(puppeteer.launch).mockResolvedValue(browser as never);

    await createBrowser(undefined, new AbortController().signal);

    expect(jest.mocked(puppeteer.launch).mock.calls[0][0]).not.toHaveProperty(
      "signal",
    );
  });

  it("kills the browser process when the signal aborts", async () => {
    const { browser, kill } = fakeBrowser();
    jest.mocked(puppeteer.launch).mockResolvedValue(browser as never);
    const abort = new AbortController();

    await createBrowser(undefined, abort.signal);
    abort.abort();

    expect(kill).toHaveBeenCalledWith("SIGKILL");
  });

  it("removes its abort listener once the browser disconnects", async () => {
    const { browser } = fakeBrowser();
    jest.mocked(puppeteer.launch).mockResolvedValue(browser as never);
    const abort = new AbortController();

    await createBrowser(undefined, abort.signal);
    browser.emit("disconnected");

    expect(getEventListeners(abort.signal, "abort")).toEqual([]);
  });

  it("does not launch when already aborted", async () => {
    const abort = new AbortController();
    abort.abort(new Error("stop"));

    await expect(createBrowser(undefined, abort.signal)).rejects.toThrow(
      "stop",
    );
    expect(puppeteer.launch).not.toHaveBeenCalled();
  });

  it("kills the browser if the signal aborts during launch", async () => {
    const { browser, kill } = fakeBrowser();
    const abort = new AbortController();
    jest.mocked(puppeteer.launch).mockImplementation(async () => {
      abort.abort(new Error("stop"));
      return browser as never;
    });

    await expect(createBrowser(undefined, abort.signal)).rejects.toThrow(
      "stop",
    );
    expect(kill).toHaveBeenCalledWith("SIGKILL");
  });
});

describe("persistent browser profile", () => {
  beforeEach(() => jest.clearAllMocks());

  function browserWithContexts() {
    const { browser } = fakeBrowser();
    const makeContext = () => Object.assign(new EventEmitter(), {});
    const defaultContext = makeContext();
    return Object.assign(browser, {
      defaultBrowserContext: jest.fn(() => defaultContext),
      createBrowserContext: jest.fn(async () => makeContext()),
      defaultContext,
    });
  }

  it("launches with the profile directory as userDataDir", async () => {
    const browser = browserWithContexts();
    jest.mocked(puppeteer.launch).mockResolvedValue(browser as never);

    await createBrowser(undefined, undefined, true, "/root/max-profile");

    expect(jest.mocked(puppeteer.launch).mock.calls[0][0]).toMatchObject({
      userDataDir: "/root/max-profile",
    });
  });

  it("shares the default context, set up once, when a profile is used", async () => {
    const browser = browserWithContexts();
    jest.mocked(puppeteer.launch).mockResolvedValue(browser as never);
    const initDomainTracking = jest.fn(async () => {});

    const launched = await createBrowser(undefined, undefined, true, "/p");
    const first = await createSecureBrowserContext(
      launched,
      "max" as never,
      initDomainTracking,
    );
    const second = await createSecureBrowserContext(
      launched,
      "max" as never,
      initDomainTracking,
    );

    expect(first).toBe(browser.defaultContext);
    expect(second).toBe(browser.defaultContext);
    expect(browser.createBrowserContext).not.toHaveBeenCalled();
    expect(browser.defaultContext.listenerCount("targetcreated")).toBe(1);
  });

  it("uses a fresh incognito context per account without a profile", async () => {
    const browser = browserWithContexts();
    jest.mocked(puppeteer.launch).mockResolvedValue(browser as never);

    const launched = await createBrowser();
    await createSecureBrowserContext(launched, "max" as never, jest.fn());
    await createSecureBrowserContext(launched, "max" as never, jest.fn());

    expect(browser.createBrowserContext).toHaveBeenCalledTimes(2);
    expect(browser.defaultBrowserContext).not.toHaveBeenCalled();
  });
});

describe("browser fingerprint launch settings", () => {
  beforeEach(() => jest.clearAllMocks());

  it("uses a desktop-sized window and screen instead of the headless 800x600", async () => {
    jest
      .mocked(puppeteer.launch)
      .mockResolvedValue(fakeBrowser().browser as never);

    await createBrowser();

    const options = jest.mocked(puppeteer.launch).mock.calls[0][0];
    expect(options).toMatchObject({ defaultViewport: null });
    expect(options?.args).toEqual(
      expect.arrayContaining([
        "--window-size=1920,1080",
        "--screen-info={1920x1080}",
      ]),
    );
  });

  it("sets languages natively, matching the user agent override's locale", async () => {
    jest
      .mocked(puppeteer.launch)
      .mockResolvedValue(fakeBrowser().browser as never);

    await createBrowser();

    const { args } = jest.mocked(puppeteer.launch).mock.calls[0][0] ?? {};
    expect(args).toEqual(
      expect.arrayContaining([
        "--lang=en-US",
        `--accept-lang=${acceptLanguage}`,
      ]),
    );
    // Chrome adds q-values itself; a list with q-values gets them doubled.
    expect(acceptLanguage).not.toMatch(/;q=/);
  });

  it("leaves languages to Chrome instead of the stealth languages evasion", () => {
    const stealth = registeredPlugins[0] as unknown as {
      enabledEvasions: Set<string>;
    };
    expect(stealth.enabledEvasions.has("navigator.languages")).toBe(false);
  });
});
