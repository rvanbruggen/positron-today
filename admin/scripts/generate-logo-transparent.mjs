/**
 * Generate a transparent, high-resolution PNG of the Positron atom mark.
 *
 * Same mark as the app icons (icon-mark.mjs), but rendered on a fully
 * transparent background — for slide decks, social cards, letterheads,
 * any context where the mark needs to sit on top of a non-white surface.
 *
 * Lives in admin/scripts/ because sharp is already installed here.
 *
 * Run from the admin directory:
 *   node scripts/generate-logo-transparent.mjs           # default 2048×2048
 *   node scripts/generate-logo-transparent.mjs 4096      # custom size
 *
 * Output: site/src/assets/logo-transparent.png
 */

import sharp from "sharp";
import { writeFileSync } from "fs";
import { fileURLToPath } from "url";
import { dirname, join } from "path";
import { mark } from "./icon-mark.mjs";

const __dirname = dirname(fileURLToPath(import.meta.url));
const outDir = join(__dirname, "..", "..", "site", "src", "assets");

const size = Number(process.argv[2]) || 2048;

const svg = `
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512" width="${size}" height="${size}">
  <g transform="translate(76 76) scale(3.6)">${mark()}</g>
</svg>`;

const buf = await sharp(Buffer.from(svg))
  .resize(size, size)
  .png()
  .toBuffer();

const path = join(outDir, "logo-transparent.png");
writeFileSync(path, buf);
console.log(`Generated logo-transparent.png at ${size}×${size} (${(buf.length / 1024).toFixed(1)} KB)`);
console.log(`→ ${path}`);
