// Rasterises assets/brand/*.svg into the app icon (.ico), web favicons and PWA icons.
// Usage: node scripts/build-brand.mjs
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Resvg } from "@resvg/resvg-js";
import pngToIco from "png-to-ico";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const brand = path.join(root, "assets/brand");
const desktopRes = path.join(root, "apps/desktop/resources");
const clientPublic = path.join(root, "packages/client/public");
fs.mkdirSync(desktopRes, { recursive: true });
fs.mkdirSync(clientPublic, { recursive: true });

const full = fs.readFileSync(path.join(brand, "logo.svg"), "utf8");
const small = fs.readFileSync(path.join(brand, "logo-16.svg"), "utf8");

const render = (svg, size) => new Resvg(svg, { fitTo: { mode: "width", value: size } }).render().asPng();

// .ico: the simplified mark below 32px so it stays legible
const sizes = [16, 24, 32, 48, 64, 128, 256];
const pngs = sizes.map((s) => render(s < 32 ? small : full, s));
fs.writeFileSync(path.join(desktopRes, "icon.ico"), await pngToIco(pngs));
fs.writeFileSync(path.join(desktopRes, "icon.png"), render(full, 512));

// Tray: the 16px mark outside a call; in a call a ball that shows the microphone: grey (silent),
// green (sending voice), grey with a red slash (muted) or a red cross (deafened).
// Full-size shapes only: at 16px tray size a badge on the logo was unreadable.
const ball = (hi, lo, extra = "") => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512" width="512" height="512">
  <defs><radialGradient id="b" cx="0.36" cy="0.3" r="0.85"><stop offset="0" stop-color="${hi}"/><stop offset="1" stop-color="${lo}"/></radialGradient></defs>
  <circle cx="256" cy="256" r="212" fill="url(#b)" stroke="#0B0D11" stroke-width="36"/>${extra}</svg>`;
const strike = (d) => `<path d="${d}" fill="none" stroke="#0B0D11" stroke-width="150" stroke-linecap="round"/><path d="${d}" fill="none" stroke="#FF3B5C" stroke-width="88" stroke-linecap="round"/>`;
const tray = {
  "tray.png": small,
  "tray-voice.png": ball("#C3CAD6", "#7C8594"),
  "tray-speaking.png": ball("#8CF5B8", "#22C46B"),
  "tray-muted.png": ball("#C3CAD6", "#7C8594", strike("M84 428 L428 84")),
  "tray-deafened.png": ball("#C3CAD6", "#7C8594", strike("M108 108 L404 404 M404 108 L108 404")),
};
for (const [name, svg] of Object.entries(tray)) fs.writeFileSync(path.join(desktopRes, name), render(svg, 32));

fs.writeFileSync(path.join(clientPublic, "favicon.svg"), small);
fs.writeFileSync(path.join(clientPublic, "icon-192.png"), render(full, 192));
fs.writeFileSync(path.join(clientPublic, "icon-512.png"), render(full, 512));
fs.writeFileSync(path.join(clientPublic, "logo.svg"), full);
// iOS home screen: Safari ignores SVG and manifest icons, wants an opaque square PNG and rounds it itself
// (transparent corners would show as black) → full-bleed background, no own rounding or edge stroke.
const fullBleed = full
  .replace(/<rect x="8" y="8"[^>]*\/>/, '<rect width="512" height="512" fill="url(#bg)"/>')
  .replace(/<rect x="9\.5"[^>]*\/>/, "");
fs.writeFileSync(path.join(clientPublic, "apple-touch-icon.png"), render(fullBleed, 180));
fs.writeFileSync(path.join(clientPublic, "icon-maskable-512.png"), render(fullBleed, 512));
fs.writeFileSync(path.join(root, "packages/client/src/assets/logo.svg"), full);

console.log("brand assets written:", sizes.join(","), "+ favicon, pwa icons");
