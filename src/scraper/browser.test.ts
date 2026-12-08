import { EventEmitter, getEventListeners } from "node:events";
import puppeteer from "puppeteer-extra";
import StealthPlugin from "puppeteer-extra-plugin-stealth";
import UserAgentOverride from "puppeteer-extra-plugin-stealth/evasions/user-agent-override/index.js";
import WebglVendor from "puppeteer-extra-plugin-stealth/evasions/webgl.vendor/index.js";
import { acceptLanguage, createBrowser, stealthOptions } from "./browser.js";

jest.mock("puppeteer-extra", () => ({
  __esModule: true,
  default: { use: jest.fn(), launch: jest.fn() },
}));
jest.mock("puppeteer-extra-plugin-stealth", () => {
  const enabledEvasions = new Set([
    "navigator.webdriver",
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
