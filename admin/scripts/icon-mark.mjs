/**
 * The Positron mark, shared by every icon generator in this folder.
 *
 * Three orbits around a core with a plus sign: the plus is what makes it a
 * positron, so it stays legible at every size. Same geometry as the inline
 * logo in the site masthead and the admin nav bar (100x100 viewBox).
 */

export const INK = "#121212";
export const YELLOW = "#ffcc14";

/** The bare mark in a 100x100 box. `gap` separates the core from the orbits. */
export function mark({ line = INK, plus = YELLOW, gap = YELLOW, small = false } = {}) {
  // Below ~48px the orbits need more weight and the core more room, otherwise
  // the plus sign disappears.
  const stroke = small ? 7 : 6;
  const core = small ? 25 : 19;
  const arm = small ? 16 : 12;
  const plusWidth = small ? 10 : 7.5;
  const orbit = (deg) =>
    `<ellipse cx="50" cy="50" rx="46" ry="16" transform="rotate(${deg} 50 50)"/>`;
  return `
    <g fill="none" stroke="${line}" stroke-width="${stroke}">${orbit(0)}${orbit(60)}${orbit(120)}</g>
    ${gap === "none" ? "" : `<circle cx="50" cy="50" r="${core + 3}" fill="${gap}"/>`}
    <circle cx="50" cy="50" r="${core}" fill="${line}"/>
    <path d="M50 ${50 - arm}v${arm * 2}M${50 - arm} 50h${arm * 2}" stroke="${plus}" stroke-width="${plusWidth}"/>`;
}

/**
 * Full-bleed square app icon. The mark stays inside the central 80% circle, so
 * Android can crop it to any shape and iOS can round the corners.
 * Favicons are never cropped, so they use nearly the whole square.
 *
 * theme "site"  = black mark on yellow (public site)
 * theme "admin" = yellow mark on black (admin), so the two apps are easy to
 *                 tell apart on a home screen
 */
export function iconSvg(size, theme) {
  const small = size < 48;
  if (size <= 16) return tinySvg(size, theme);
  const [bg, line] = theme === "admin" ? [INK, YELLOW] : [YELLOW, INK];
  const box = small ? 96 : 76; // mark width as % of the icon
  const pad = (100 - box) / 2;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100" width="${size}" height="${size}">
  <rect width="100" height="100" fill="${bg}"/>
  <g transform="translate(${pad} ${pad}) scale(${box / 100})">${mark({ line, plus: bg, gap: bg, small })}
  </g>
</svg>`;
}

/** 16px: orbits turn to mush, so only the core and its plus, on whole pixels. */
function tinySvg(size, theme) {
  const [bg, line] = theme === "admin" ? [INK, YELLOW] : [YELLOW, INK];
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16" width="${size}" height="${size}">
  <rect width="16" height="16" fill="${bg}"/>
  <circle cx="8" cy="8" r="7.5" fill="${line}"/>
  <path d="M8 3v10M3 8h10" stroke="${bg}" stroke-width="4"/>
</svg>`;
}

/** Pack PNG buffers into one .ico (PNG-encoded entries, all current browsers). */
export function toIco(images) {
  const header = Buffer.alloc(6 + 16 * images.length);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(images.length, 4);
  let offset = header.length;
  images.forEach(({ size, png }, i) => {
    const at = 6 + 16 * i;
    header.writeUInt8(size >= 256 ? 0 : size, at);
    header.writeUInt8(size >= 256 ? 0 : size, at + 1);
    header.writeUInt16LE(1, at + 4);
    header.writeUInt16LE(32, at + 6);
    header.writeUInt32LE(png.length, at + 8);
    header.writeUInt32LE(offset, at + 12);
    offset += png.length;
  });
  return Buffer.concat([header, ...images.map((i) => i.png)]);
}
