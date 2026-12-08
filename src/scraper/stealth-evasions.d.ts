// Type declarations for the individual stealth evasions, which the
// puppeteer-extra-plugin-stealth package ships without types.
declare module "puppeteer-extra-plugin-stealth/evasions/user-agent-override/index.js" {
  import type { PuppeteerExtraPlugin } from "puppeteer-extra-plugin";
  export default function UserAgentOverride(opts?: {
    userAgent?: string;
    locale?: string;
    maskLinux?: boolean;
  }): PuppeteerExtraPlugin;
}

declare module "puppeteer-extra-plugin-stealth/evasions/webgl.vendor/index.js" {
  import type { PuppeteerExtraPlugin } from "puppeteer-extra-plugin";
  export default function WebglVendor(opts?: {
    vendor?: string;
    renderer?: string;
  }): PuppeteerExtraPlugin;
}
