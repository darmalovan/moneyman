import os from "node:os";
import fs from "node:fs";
import path from "node:path";
import { glob } from "glob";
import sanitize from "sanitize-filename";
import { createLogger } from "./logger.js";
import type { ImageWithCaption } from "../types.js";

const logger = createLogger("failureScreenshot");
const tempFolder = path.join(fs.realpathSync(os.tmpdir()), "moneyman");

export function getFailureScreenShotPath(label: string) {
  const folder = sanitize(label, { replacement: "_" }) || "unknown-login";
  const accountDir = path.join(tempFolder, folder);
  fs.mkdirSync(accountDir, { recursive: true });

  const screenshotDir = fs.mkdtempSync(path.join(accountDir, "screenshot-"));
  const filePath = path.join(screenshotDir, `${Date.now()}.png`);
  logger("getFailureScreenShotPath %o", filePath);

  return filePath;
}

/**
 * Copies screenshots into MONEYMAN_SCREENSHOTS_DIR, when set, so they survive
 * the cleanup below (e.g. for upload as a CI artifact). Keeps the
 * `<account>/screenshot-*\/<timestamp>.png` layout of the temp folder.
 */
function exportFailureScreenShots(photos: string[]) {
  const exportDir = process.env.MONEYMAN_SCREENSHOTS_DIR;
  if (!exportDir || photos.length === 0) return;
  for (const photoPath of photos) {
    try {
      const target = path.join(exportDir, path.relative(tempFolder, photoPath));
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.copyFileSync(photoPath, target);
    } catch (e) {
      logger("Failed to export failure screenshot %o", photoPath, e);
    }
  }
  logger("Exported %d failure screenshots to %o", photos.length, exportDir);
}

export async function sendFailureScreenShots(
  sendPhotos: (photos: Array<ImageWithCaption>) => Promise<unknown>,
) {
  try {
    const photos = await glob(`${tempFolder}/**/*.png`, { absolute: true });
    exportFailureScreenShots(photos);
    await sendPhotos(
      photos.map((photoPath) => ({
        photoPath,
        caption: `[${path.basename(path.dirname(path.dirname(photoPath)))}] Failure screenshot`,
      })),
    );
    fs.rmSync(tempFolder, { recursive: true, force: true });
  } catch (e) {
    logger("Failed to collect failure screenshots", e);
  }
}
