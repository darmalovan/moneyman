import { EventEmitter, getEventListeners } from "node:events";
import puppeteer from "puppeteer-extra";
import { createBrowser } from "./browser.js";

jest.mock("puppeteer-extra", () => ({
  __esModule: true,
  default: { use: jest.fn(), launch: jest.fn() },
}));
jest.mock("puppeteer-extra-plugin-stealth", () => ({
  __esModule: true,
  default: jest.fn(() => ({})),
}));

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
