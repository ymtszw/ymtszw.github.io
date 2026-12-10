import { chromium } from 'playwright-core';
import path from 'node:path';
import fs from 'node:fs/promises';
import os from 'node:os';

const PROFILE_DIR =
  process.env.TWILOG_CHROME_PROFILE_DIR ||
  path.join(os.homedir(), '.chrome-profiles', 'twilog-sync');
const SETTING_URL = 'https://twilog.togetter.com/setting';
const DOWNLOAD_DIR = path.join(os.homedir(), 'Downloads');

async function main() {
  const headless = process.env.HEADLESS !== 'false';
  const context = await chromium.launchPersistentContext(PROFILE_DIR, {
    channel: 'chrome',
    headless,
    acceptDownloads: true,
    viewport: { width: 1280, height: 900 },
  });

  try {
    const page = context.pages()[0] || (await context.newPage());
    await page.goto(SETTING_URL, { waitUntil: 'domcontentloaded', timeout: 30000 });
    await page.waitForLoadState('networkidle', { timeout: 10000 }).catch(() => {});

    const utf8Button = page
      .locator('a, button, input[type="submit"], input[type="button"]')
      .filter({ hasText: /CSV\s*\(?\s*UTF-?8\s*\)?/i })
      .first();

    if ((await utf8Button.count()) === 0) {
      console.error(
        `AUTH_REQUIRED: UTF-8 CSV button not found at ${page.url()}. ` +
          `Please log in to Twilog using the dedicated Chrome profile (${PROFILE_DIR}) and close the browser.`
      );
      process.exitCode = 2;
      return;
    }

    const [download] = await Promise.all([
      page.waitForEvent('download', { timeout: 60000 }),
      utf8Button.click(),
    ]);

    const suggested = download.suggestedFilename() || 'twilog_utf8.csv';
    const destPath = path.join(DOWNLOAD_DIR, suggested);
    await download.saveAs(destPath);

    const stat = await fs.stat(destPath);
    console.log(`Downloaded: ${destPath} (${stat.size} bytes)`);

    await cleanupOldCsvs(DOWNLOAD_DIR, destPath);
  } finally {
    await context.close();
  }
}

const RETENTION_DAYS = 3;
const MS_PER_DAY = 24 * 60 * 60 * 1000;
const TWILOG_CSV_PATTERN = /^gada_twt-(\d{2})(\d{2})(\d{2})\.csv$/;

/**
 * Deletes `gada_twt-YYMMDD.csv` files in `downloadDir` older than `RETENTION_DAYS`
 * relative to today's local calendar date, excluding `keepPath`.
 */
async function cleanupOldCsvs(downloadDir, keepPath) {
  const now = new Date();
  const todayUtcMs = Date.UTC(now.getFullYear(), now.getMonth(), now.getDate());
  const keepName = path.basename(keepPath);
  const entries = await fs.readdir(downloadDir, { withFileTypes: true });

  for (const entry of entries) {
    if (!entry.isFile() || entry.name === keepName) continue;
    const match = TWILOG_CSV_PATTERN.exec(entry.name);
    if (!match) continue;

    const year = 2000 + Number(match[1]);
    const month = Number(match[2]) - 1;
    const day = Number(match[3]);
    const fileUtcMs = Date.UTC(year, month, day);
    const ageDays = (todayUtcMs - fileUtcMs) / MS_PER_DAY;

    if (ageDays > RETENTION_DAYS) {
      const targetPath = path.join(downloadDir, entry.name);
      await fs.unlink(targetPath);
      console.log(`Deleted old CSV: ${targetPath}`);
    }
  }
}

main().catch((err) => {
  console.error('ERROR:', err.message || err);
  process.exit(1);
});
