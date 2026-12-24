/**
 * Generate the ADMIN app icons and favicon: yellow mark on black.
 * The mark itself lives in icon-mark.mjs. The public site has its own
 * black-on-yellow set: see generate-site-pwa-icons.mjs.
 *
 * Run: cd admin && node scripts/generate-icons.mjs
 */

import sharp from "sharp";
import { writeFileSync } from "fs";
import { join, dirname } from "path";
import { fileURLToPath } from "url";
import { iconSvg, toIco } from "./icon-mark.mjs";

const __dirname = dirname(fileURLToPath(import.meta.url));
const publicDir = join(__dirname, "..", "public");
const icoPath = join(__dirname, "..", "app", "favicon.ico");

// Chrome treats the icon URLs of installed apps as immutable: when the artwork
// changes, bump the -vN suffix here, in the manifest and in the page <head>,
// or installed apps keep the old icon.
// Keep the files under the previous names: a browser holding an older cached
// manifest still asks for them, and Chrome refuses to install without them.
const targets = [
  [join(publicDir, "icon-192-v2.png"), 192],
  [join(publicDir, "icon-512-v2.png"), 512],
  [join(publicDir, "apple-touch-icon-v2.png"), 180],
  [join(publicDir, "favicon.png"), 32],
];

const render = (size) => sharp(Buffer.from(iconSvg(size, "admin"))).png().toBuffer();

for (const [path, size] of targets) {
  const png = await render(size);
  writeFileSync(path, png);
  console.log(`Generated ${path} (${(png.length / 1024).toFixed(1)} KB)`);
}

const ico = [];
for (const size of [16, 32, 48]) ico.push({ size, png: await render(size) });
writeFileSync(icoPath, toIco(ico));
console.log(`Generated ${icoPath}`);
