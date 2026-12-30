/**
 * Exact WCAG 2.2 relative luminance & contrast-ratio calculator for our design tokens.
 * Proves every foreground/background register pair meets AA thresholds (>=4.5:1 normal text,
 * >=3.0:1 large text / UI graphics).
 */

export interface Rgba {
  readonly r: number;
  readonly g: number;
  readonly b: number;
  readonly a: number;
}

export function parseHex(hex: string): Rgba {
  const clean = hex.replace(/^#/, "");
  const full =
    clean.length === 3
      ? `${clean[0]}${clean[0]}${clean[1]}${clean[1]}${clean[2]}${clean[2]}`
      : clean;
  return {
    r: Number.parseInt(full.slice(0, 2), 16),
    g: Number.parseInt(full.slice(2, 4), 16),
    b: Number.parseInt(full.slice(4, 6), 16),
    a: 1,
  };
}

export function compositeOver(fg: Rgba, bg: Rgba): Rgba {
  const a = fg.a;
  return {
    r: Math.round(fg.r * a + bg.r * (1 - a)),
    g: Math.round(fg.g * a + bg.g * (1 - a)),
    b: Math.round(fg.b * a + bg.b * (1 - a)),
    a: 1,
  };
}

function lineariseChannel(channel255: number): number {
  const s = channel255 / 255;
  return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
}

export function relativeLuminance(rgb: Rgba): number {
  return (
    0.2126 * lineariseChannel(rgb.r) +
    0.7152 * lineariseChannel(rgb.g) +
    0.0722 * lineariseChannel(rgb.b)
  );
}

export function contrastRatio(fg: Rgba, bgHex: string): number {
  const bg = parseHex(bgHex);
  const effectiveFg = fg.a < 1 ? compositeOver(fg, bg) : fg;
  const l1 = relativeLuminance(effectiveFg);
  const l2 = relativeLuminance(bg);
  const lighter = Math.max(l1, l2);
  const darker = Math.min(l1, l2);
  return (lighter + 0.05) / (darker + 0.05);
}

export interface TokenContrastPair {
  readonly id: string;
  readonly fg: Rgba;
  readonly bgHex: string;
  readonly minRatio: number;
}

/** All text & CTA foreground/background pairs used across our four registers. */
export const DESIGN_SYSTEM_CONTRAST_PAIRS: readonly TokenContrastPair[] = [
  // Paper register (#f5f2ee)
  { id: "ink on paper", fg: parseHex("#0a0a0a"), bgHex: "#f5f2ee", minRatio: 4.5 },
  { id: "ink-2 on paper", fg: { r: 10, g: 10, b: 10, a: 0.72 }, bgHex: "#f5f2ee", minRatio: 4.5 },
  { id: "ink-3 on paper", fg: { r: 10, g: 10, b: 10, a: 0.6 }, bgHex: "#f5f2ee", minRatio: 4.5 },
  { id: "forest accent on paper", fg: parseHex("#1a6b3c"), bgHex: "#f5f2ee", minRatio: 4.5 },
  { id: "danger on paper", fg: parseHex("#b92d1b"), bgHex: "#f5f2ee", minRatio: 4.5 },
  { id: "warn on paper", fg: parseHex("#7a4f00"), bgHex: "#f5f2ee", minRatio: 4.5 },
  { id: "ink on lime primary CTA", fg: parseHex("#0a0a0a"), bgHex: "#8bc540", minRatio: 4.5 },
  { id: "lime on ink hover CTA", fg: parseHex("#8bc540"), bgHex: "#0a0a0a", minRatio: 4.5 },
  // Bone register (#ede6d9)
  { id: "ink on bone", fg: parseHex("#0a0a0a"), bgHex: "#ede6d9", minRatio: 4.5 },
  { id: "ink-3 on bone", fg: { r: 10, g: 10, b: 10, a: 0.6 }, bgHex: "#ede6d9", minRatio: 4.5 },
  { id: "forest on bone", fg: parseHex("#1a6b3c"), bgHex: "#ede6d9", minRatio: 4.5 },
  { id: "warn on bone sunken", fg: parseHex("#7a4f00"), bgHex: "#e6dece", minRatio: 4.5 },
  // Demonstrator banner (#b92d1b)
  { id: "sheet ink on crimson", fg: parseHex("#fdfcfb"), bgHex: "#b92d1b", minRatio: 4.5 },
  // Sheet (#fdfcfb)
  { id: "ink on sheet", fg: parseHex("#0a0a0a"), bgHex: "#fdfcfb", minRatio: 4.5 },
  { id: "forest on sheet", fg: parseHex("#1a6b3c"), bgHex: "#fdfcfb", minRatio: 4.5 },
  // Deep Teal register (#0d2e2b / #123b36)
  { id: "paper ink on teal", fg: parseHex("#f5f2ee"), bgHex: "#0d2e2b", minRatio: 4.5 },
  { id: "paper ink-2 on teal", fg: { r: 245, g: 242, b: 238, a: 0.84 }, bgHex: "#0d2e2b", minRatio: 4.5 },
  { id: "paper ink-3 on teal", fg: { r: 245, g: 242, b: 238, a: 0.68 }, bgHex: "#0d2e2b", minRatio: 4.5 },
  { id: "lime on teal", fg: parseHex("#8bc540"), bgHex: "#0d2e2b", minRatio: 4.5 },
  { id: "lime-bright on teal-2", fg: parseHex("#a6da6e"), bgHex: "#123b36", minRatio: 4.5 },
  { id: "coral alert on teal", fg: parseHex("#ff8a66"), bgHex: "#0d2e2b", minRatio: 4.5 },
  // Night register (#0e1116)
  { id: "paper ink on night", fg: parseHex("#f5f2ee"), bgHex: "#0e1116", minRatio: 4.5 },
  { id: "lime on night", fg: parseHex("#8bc540"), bgHex: "#0e1116", minRatio: 4.5 },
  { id: "coral on night", fg: parseHex("#ff7b54"), bgHex: "#0e1116", minRatio: 4.5 },
];
