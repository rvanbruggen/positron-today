/**
 * Generate the app icons and favicons for the PUBLIC positron.today site:
 * black mark on yellow. The mark itself lives in icon-mark.mjs. The admin has
 * its own yellow-on-black set: see generate-icons.mjs.
 *
 * Lives in admin/scripts/ because that's where sharp is already installed;
 * writes into ../../site/src/assets/ where Eleventy passthrough picks the
 * files up.
 *
 * Run: cd admin && node scripts/generate-site-pwa-icons.mjs
 */

import sharp from "sharp";
import { writeFileSync } from "fs";
import { join, dirname } from "path";
import { fileURLToPath } from "url";
import { iconSvg, toIco } from "./icon-mark.mjs";

const __dirname = dirname(fileURLToPath(import.meta.url));
const outDir = join(__dirname, "..", "..", "site", "src", "assets");
const icoPath = join(outDir, "favicon.ico");

// Chrome treats the icon URLs of installed apps as immutable: when the artwork
// changes, bump the -vN suffix here, in the manifest and in the page <head>,
// or installed apps keep the old icon.
// Keep the files under the previous names: a browser holding an older cached
// manifest still asks for them, and Chrome refuses to install without them.
const targets = [
  [join(outDir, "icon-192-v2.png"), 192],
  [join(outDir, "icon-512-v2.png"), 512],
  [join(outDir, "apple-touch-icon-v2.png"), 180],
  [join(outDir, "favicon-32x32.png"), 32],
  [join(outDir, "favicon-16x16.png"), 16],
];

const render = (size) => sharp(Buffer.from(iconSvg(size, "site"))).png().toBuffer();

for (const [path, size] of targets) {
  const png = await render(size);
  writeFileSync(path, png);
  console.log(`Generated ${path} (${(png.length / 1024).toFixed(1)} KB)`);
}

const ico = [];
for (const size of [16, 32, 48]) ico.push({ size, png: await render(size) });
writeFileSync(icoPath, toIco(ico));
console.log(`Generated ${icoPath}`);
