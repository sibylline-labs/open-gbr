/**
 * Renders the link-preview card and PNG icons in `apps/web/public/` with headless Chromium, from
 * `icon.svg` and the bundled brand fonts. Run it after changing the brand mark or the card copy,
 * look at the result, then commit it:
 *
 *   bunx playwright-core@1.66.1 install chromium-headless-shell   # once
 *   bun apps/web/scripts/render-social-assets.ts
 */

import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { chromium } from "playwright-core";

const PUBLIC = join(import.meta.dir, "..", "public");
const { resolve } = createRequire(import.meta.url);

const icon = readFileSync(join(PUBLIC, "icon.svg"), "utf8");
// Home screens mask the icon themselves, so the touch icon fills its square.
const squareIcon = icon.replace('rx="28"', 'rx="0"').replace(/<rect x="10"[^>]*\/>/, "");

function fontFace(family: string, file: string, style = "normal"): string {
  const data = readFileSync(resolve(file)).toString("base64");
  return `@font-face{font-family:"${family}";src:url(data:font/woff2;base64,${data}) format("woff2");font-weight:100 1000;font-style:${style}}`;
}

const card = `<!doctype html><html lang="en-GB"><head><meta charset="utf-8"><style>
${fontFace("Playfair Display", "@fontsource-variable/playfair-display/files/playfair-display-latin-wght-normal.woff2")}
${fontFace("Playfair Display", "@fontsource-variable/playfair-display/files/playfair-display-latin-wght-italic.woff2", "italic")}
${fontFace("DM Sans", "@fontsource-variable/dm-sans/files/dm-sans-latin-wght-normal.woff2")}
*{box-sizing:border-box;margin:0}
body{width:1200px;height:630px;background:#0d2e2b;color:#f5f2ee;font-family:"DM Sans";display:flex;flex-direction:column;padding:56px 72px 0;overflow:hidden}
header{display:flex;align-items:center;gap:20px;font:500 38px "Playfair Display";letter-spacing:-.01em}
header svg{width:64px;height:64px}
header span:last-child{margin-left:auto;font:500 22px "DM Sans";letter-spacing:0;color:#a6da6e}
h1{margin-top:46px;font:500 88px/1.04 "Playfair Display";letter-spacing:-.03em}
h1 em{color:#8bc540}
p{margin-top:24px;font-size:27px;line-height:1.4;color:#d3dcd6}
dl{display:grid;grid-template-columns:1fr 1fr 1.25fr;margin-top:auto;border-top:1px solid rgb(245 242 238/.28)}
dl div{padding:20px 0 22px 28px;border-left:1px solid rgb(245 242 238/.28)}
dl div:first-child{padding-left:0;border-left:0}
dt{font:500 42px/1.1 "Playfair Display";font-variant-numeric:lining-nums}
dd{margin-top:5px;font-size:22px;color:#d3dcd6}
footer{margin:0 -72px;padding:15px 72px 17px;background:#8bc540;color:#0d2e2b;font-size:24px;font-weight:650;display:flex;justify-content:space-between}
</style></head><body>
<header>${icon}<span>Open GBR</span><span>MIT licensed</span></header>
<h1>UK train tickets,<br>with <em>no booking fee</em></h1>
<p>An open-source UK national rail retail reference</p>
<dl>
<div><dt>All 2,632</dt><dd>GB stations</dd></div>
<div><dt>£0 fee</dt><dd>split ticketing</dd></div>
<div><dt>RSPS3001</dt><dd>real-format test eTickets</dd></div>
</dl>
<footer><span>opengbr.sibylline.group</span><span>Demonstrator: not valid for travel</span></footer>
</body></html>`;

const iconPage = (svg: string, size: number): string =>
  `<!doctype html><style>*{margin:0}svg{display:block;width:${size}px;height:${size}px}</style>${svg}`;

// PLAYWRIGHT_CHANNEL=chrome uses the installed Chrome instead of the downloaded headless shell.
const channel = process.env.PLAYWRIGHT_CHANNEL;
const browser = await chromium.launch(channel === undefined ? {} : { channel });
try {
  const shots = [
    { file: "og-image.png", width: 1200, height: 630, html: card },
    { file: "apple-touch-icon.png", width: 180, height: 180, html: iconPage(squareIcon, 180) },
    { file: "favicon-32x32.png", width: 32, height: 32, html: iconPage(icon, 32) },
  ];
  for (const { file, width, height, html } of shots) {
    const page = await browser.newPage({ viewport: { width, height } });
    await page.setContent(html);
    await page.evaluate("document.fonts.ready.then(() => undefined)");
    await page.screenshot({ path: join(PUBLIC, file), omitBackground: file.startsWith("favicon") });
    await page.close();
    console.log(`  OK: ${file} (${width}x${height})`);
  }
} finally {
  await browser.close();
}
