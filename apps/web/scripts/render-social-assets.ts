/**
 * Renders every route's link-preview card and the PNG icons in `apps/web/public/` with headless
 * Chromium, from `icon.svg`, `PAGE_HEADS`, and the bundled brand fonts. Run it after changing the
 * brand mark or any page's card copy, inspect the results, then commit them:
 *
 *   bunx playwright-core@1.66.1 install chromium-headless-shell   # once
 *   bun apps/web/scripts/render-social-assets.ts
 */

import { mkdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { chromium } from "playwright-core";
import { PAGE_HEADS, type PageHead } from "../src/lib/page-head.ts";

const PUBLIC = join(import.meta.dir, "..", "public");
const { resolve } = createRequire(import.meta.url);

const icon = readFileSync(join(PUBLIC, "icon.svg"), "utf8");
// Home screens mask the icon themselves, so the touch icon fills its square.
const squareIcon = icon.replace('rx="28"', 'rx="0"').replace(/<rect x="10"[^>]*\/>/, "");

function fontFace(family: string, file: string, style = "normal"): string {
  const data = readFileSync(resolve(file)).toString("base64");
  return `@font-face{font-family:"${family}";src:url(data:font/woff2;base64,${data}) format("woff2");font-weight:100 1000;font-style:${style}}`;
}

const FONTS_CSS = [
  fontFace("Playfair Display", "@fontsource-variable/playfair-display/files/playfair-display-latin-wght-normal.woff2"),
  fontFace(
    "Playfair Display",
    "@fontsource-variable/playfair-display/files/playfair-display-latin-wght-italic.woff2",
    "italic",
  ),
  fontFace("DM Sans", "@fontsource-variable/dm-sans/files/dm-sans-latin-wght-normal.woff2"),
].join("\n");

const escapeHtml = (value: string): string =>
  value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");

function renderCard({ path, card }: PageHead): string {
  const hostPath = path === "/" ? "opengbr.sibylline.group" : `opengbr.sibylline.group${path}`;
  const statsHtml = card.stats
    .map(
      ({ value, label }) => `<div><dt>${escapeHtml(value)}</dt><dd>${escapeHtml(label)}</dd></div>`,
    )
    .join("\n");

  return `<!doctype html><html lang="en-GB"><head><meta charset="utf-8"><style>
${FONTS_CSS}
*{box-sizing:border-box;margin:0}
body{width:1200px;height:630px;background:#0d2e2b;color:#f5f2ee;font-family:"DM Sans";display:flex;flex-direction:column;padding:56px 72px 0;overflow:hidden}
header{display:flex;align-items:center;gap:20px;font:500 38px "Playfair Display";letter-spacing:-.01em}
header svg{width:64px;height:64px}
header span:last-child{margin-left:auto;font:500 22px "DM Sans";letter-spacing:0;color:#a6da6e}
h1{margin-top:46px;font:500 84px/1.05 "Playfair Display";letter-spacing:-.03em}
h1 em{color:#8bc540}
p{margin-top:24px;font-size:26px;line-height:1.4;color:#d3dcd6}
dl{display:grid;grid-template-columns:1fr 1fr 1.15fr;margin-top:auto;border-top:1px solid rgb(245 242 238/.28)}
dl div{padding:20px 0 22px 28px;border-left:1px solid rgb(245 242 238/.28)}
dl div:first-child{padding-left:0;border-left:0}
dt{font:500 40px/1.1 "Playfair Display";font-variant-numeric:lining-nums}
dd{margin-top:5px;font-size:22px;color:#d3dcd6}
footer{margin:0 -72px;padding:15px 72px 17px;background:#8bc540;color:#0d2e2b;font-size:24px;font-weight:650;display:flex;justify-content:space-between;gap:24px}
</style></head><body>
<header>${icon}<span>Open GBR</span><span>${escapeHtml(card.badge)}</span></header>
<h1>${escapeHtml(card.line1)}<br>${escapeHtml(card.line2Prefix)}<em>${escapeHtml(card.line2Emphasis)}</em></h1>
<p>${escapeHtml(card.subtitle)}</p>
<dl>
${statsHtml}
</dl>
<footer><span>${escapeHtml(hostPath)}</span><span>${escapeHtml(card.footerNote)}</span></footer>
</body></html>`;
}

const iconPage = (svg: string, size: number): string =>
  `<!doctype html><style>*{margin:0}svg{display:block;width:${size}px;height:${size}px}</style>${svg}`;

// PLAYWRIGHT_CHANNEL=chrome uses the installed Chrome instead of the downloaded headless shell.
const channel = process.env.PLAYWRIGHT_CHANNEL;
const browser = await chromium.launch(channel === undefined ? {} : { channel });
try {
  const shots = [
    ...Object.values(PAGE_HEADS).map((page) => ({
      file: page.image.slice(1),
      width: 1200,
      height: 630,
      html: renderCard(page),
    })),
    { file: "apple-touch-icon.png", width: 180, height: 180, html: iconPage(squareIcon, 180) },
    { file: "favicon-32x32.png", width: 32, height: 32, html: iconPage(icon, 32) },
  ];
  for (const { file, width, height, html } of shots) {
    const outPath = join(PUBLIC, file);
    mkdirSync(dirname(outPath), { recursive: true });
    const page = await browser.newPage({ viewport: { width, height } });
    await page.setContent(html);
    await page.evaluate("document.fonts.ready.then(() => undefined)");
    await page.screenshot({ path: outPath, omitBackground: file.startsWith("favicon") });
    await page.close();
    console.log(`  OK: ${file} (${width}x${height})`);
  }
} finally {
  await browser.close();
}
