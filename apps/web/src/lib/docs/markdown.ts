/**
 * Pure zero-dependency YAML frontmatter & Markdown AST parser for Open GBR docs.
 * Supports GFM tables, fenced code blocks (with optional `title="..."`), headings with stable
 * anchor slugs, lists, blockquotes, horizontal rules, and three structured directives:
 *   - `:::tip[Title]`, `:::note[Title]`, `:::caution[Title]`
 *   - `:::steps` (containing `#### Step N: Heading` or `#### Step N: Heading [agent]`)
 *   - `:::cards` (containing `- [Title](/docs/...) — Description`)
 */

export interface DocFrontmatter {
  readonly title: string;
  readonly description: string;
  readonly pillar?: string;
  readonly tier?: string;
}

export interface DocHeading {
  readonly level: 2 | 3;
  readonly text: string;
  readonly id: string;
}

export interface DocCardLink {
  readonly title: string;
  readonly href: string;
  readonly summary: string;
}

export interface DocStepItem {
  readonly number: number;
  readonly title: string;
  readonly agent: boolean;
  readonly blocks: readonly DocBlock[];
}

export type DocBlock =
  | { readonly type: "heading"; readonly level: 2 | 3 | 4; readonly text: string; readonly id: string }
  | { readonly type: "paragraph"; readonly text: string }
  | { readonly type: "code"; readonly lang: string; readonly title: string | null; readonly code: string }
  | { readonly type: "list"; readonly ordered: boolean; readonly items: readonly string[] }
  | { readonly type: "table"; readonly headers: readonly string[]; readonly rows: readonly (readonly string[])[] }
  | { readonly type: "blockquote"; readonly text: string }
  | { readonly type: "hr" }
  | { readonly type: "aside"; readonly tone: "tip" | "note" | "caution"; readonly title: string; readonly blocks: readonly DocBlock[] }
  | { readonly type: "steps"; readonly steps: readonly DocStepItem[] }
  | { readonly type: "cards"; readonly cards: readonly DocCardLink[] };

export interface ParsedDocMarkdown {
  readonly frontmatter: DocFrontmatter;
  readonly body: string;
  readonly blocks: readonly DocBlock[];
  readonly headings: readonly DocHeading[];
  readonly wordCount: number;
}

export function slugifyHeading(text: string): string {
  return text
    .toLowerCase()
    .replace(/`([^`]+)`/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .replace(/[^a-z0-9\s-]/g, "")
    .trim()
    .replace(/\s+/g, "-")
    .replace(/-+/g, "-");
}

export function parseFrontmatter(raw: string): { readonly frontmatter: DocFrontmatter; readonly body: string } {
  const normalized = raw.replace(/\r\n/g, "\n");
  const match = normalized.match(/^---\n([\s\S]*?)\n---\n?([\s\S]*)$/);
  if (!match) {
    return {
      frontmatter: { title: "", description: "" },
      body: normalized,
    };
  }
  const fm = match[1]!;
  const body = match[2]!;
  const readField = (name: string): string => {
    const field = fm.match(new RegExp(`^${name}:\\s*(.*)$`, "m"));
    if (!field) return "";
    const val = field[1]!.trim();
    if (val === ">" || val === "|") {
      const idx = fm.indexOf(field[0]) + field[0].length;
      const tail = fm.slice(idx).match(/^\n([ \t]+.+(?:\n[ \t]+.+)*)/);
      return tail ? tail[1]!.replace(/\n[ \t]+/g, " ").trim() : "";
    }
    return val.replace(/^["']|["']$/g, "").trim();
  };
  const pillar = readField("pillar");
  const tier = readField("tier");
  return {
    frontmatter: {
      title: readField("title"),
      description: readField("description"),
      ...(pillar ? { pillar } : {}),
      ...(tier ? { tier } : {}),
    },
    body,
  };
}

function splitTableRow(line: string): string[] {
  const trimmed = line.trim().replace(/^\|/, "").replace(/\|$/, "");
  const cells: string[] = [];
  let current = "";
  let inCode = false;
  for (let i = 0; i < trimmed.length; i += 1) {
    const ch = trimmed[i]!;
    if (ch === "\\" && trimmed[i + 1] === "|") {
      current += "|";
      i += 1;
      continue;
    }
    if (ch === "`") inCode = !inCode;
    if (ch === "|" && !inCode) {
      cells.push(current.trim());
      current = "";
    } else {
      current += ch;
    }
  }
  cells.push(current.trim());
  return cells;
}

function isTableSeparator(line: string): boolean {
  const trimmed = line.trim();
  if (!trimmed.includes("|") || !trimmed.includes("-")) return false;
  const cells = splitTableRow(trimmed);
  return cells.length > 0 && cells.every((c) => /^:?-{2,}:?$/.test(c));
}

function parseCodeFenceHeader(raw: string): { readonly lang: string; readonly title: string | null } {
  const trimmed = raw.trim();
  if (!trimmed) return { lang: "text", title: null };
  const titleMatch = trimmed.match(/title="([^"]+)"/);
  const title = titleMatch ? titleMatch[1]! : null;
  const lang = trimmed.split(/\s+/)[0] ?? "text";
  return { lang, title };
}

function findDirectiveEnd(lines: readonly string[], startIndex: number): number {
  let depth = 1;
  let inFence = false;
  for (let i = startIndex + 1; i < lines.length; i += 1) {
    const trimmed = lines[i]!.trim();
    if (trimmed.startsWith("```")) {
      inFence = !inFence;
      continue;
    }
    if (inFence) continue;
    if (/^:::[a-z]/i.test(trimmed)) {
      depth += 1;
    } else if (trimmed === ":::") {
      depth -= 1;
      if (depth === 0) return i;
    }
  }
  return lines.length;
}

function parseStepsContent(innerLines: readonly string[], slugCounts: Map<string, number>): readonly DocStepItem[] {
  const steps: DocStepItem[] = [];
  let current: { number: number; title: string; agent: boolean; lines: string[] } | null = null;

  for (const line of innerLines) {
    const match = line.match(/^#{3,4}\s+(?:Step\s+(\d+)\s*:\s*)?(.+?)\s*$/);
    if (match) {
      if (current) {
        steps.push({
          number: current.number,
          title: current.title,
          agent: current.agent,
          blocks: parseBlocks(current.lines, slugCounts),
        });
      }
      const rawTitle = match[2]!;
      const agent = /\s*\[agent\]\s*$/i.test(rawTitle);
      const title = rawTitle.replace(/\s*\[agent\]\s*$/i, "").trim();
      const num = match[1] ? Number(match[1]) : steps.length + 1;
      current = { number: num, title, agent, lines: [] };
    } else if (current) {
      current.lines.push(line);
    }
  }

  if (current) {
    steps.push({
      number: current.number,
      title: current.title,
      agent: current.agent,
      blocks: parseBlocks(current.lines, slugCounts),
    });
  }
  return steps;
}

function parseCardsContent(innerLines: readonly string[]): readonly DocCardLink[] {
  const cards: DocCardLink[] = [];
  for (const line of innerLines) {
    const match = line.trim().match(/^[-*]\s+\[([^\]]+)\]\(([^)]+)\)\s*(?:[—–-]\s*(.*))?$/);
    if (match) {
      cards.push({
        title: match[1]!.trim(),
        href: match[2]!.trim(),
        summary: (match[3] ?? "").trim(),
      });
    }
  }
  return cards;
}

function nextSlug(base: string, counts: Map<string, number>): string {
  const clean = base || "section";
  const count = counts.get(clean) ?? 0;
  counts.set(clean, count + 1);
  return count === 0 ? clean : `${clean}-${count + 1}`;
}

function parseBlocks(lines: readonly string[], slugCounts: Map<string, number>): DocBlock[] {
  const blocks: DocBlock[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i]!;
    const trimmed = line.trim();

    if (trimmed === "") {
      i += 1;
      continue;
    }

    // Directives: :::tip[Title], :::note[Title], :::caution[Title], :::steps, :::cards
    const asideMatch = trimmed.match(/^:::(tip|note|caution)(?:\[([^\]]+)\])?$/i);
    if (asideMatch) {
      const end = findDirectiveEnd(lines, i);
      const tone = asideMatch[1]!.toLowerCase() as "tip" | "note" | "caution";
      const defaultTitle = tone === "tip" ? "Tip" : tone === "caution" ? "Caution" : "Note";
      const inner = lines.slice(i + 1, end);
      blocks.push({
        type: "aside",
        tone,
        title: asideMatch[2]?.trim() || defaultTitle,
        blocks: parseBlocks(inner, slugCounts),
      });
      i = end + 1;
      continue;
    }

    if (trimmed === ":::steps") {
      const end = findDirectiveEnd(lines, i);
      blocks.push({
        type: "steps",
        steps: parseStepsContent(lines.slice(i + 1, end), slugCounts),
      });
      i = end + 1;
      continue;
    }

    if (trimmed === ":::cards") {
      const end = findDirectiveEnd(lines, i);
      blocks.push({
        type: "cards",
        cards: parseCardsContent(lines.slice(i + 1, end)),
      });
      i = end + 1;
      continue;
    }

    // Fenced code blocks
    if (trimmed.startsWith("```")) {
      const { lang, title } = parseCodeFenceHeader(trimmed.slice(3));
      const codeLines: string[] = [];
      i += 1;
      while (i < lines.length && !lines[i]!.trim().startsWith("```")) {
        codeLines.push(lines[i]!);
        i += 1;
      }
      if (i < lines.length) i += 1;
      blocks.push({ type: "code", lang, title, code: codeLines.join("\n") });
      continue;
    }

    // Horizontal rule
    if (/^(-{3,}|\*{3,}|_{3,})$/.test(trimmed)) {
      blocks.push({ type: "hr" });
      i += 1;
      continue;
    }

    // Headings (##, ###, ####)
    const headingMatch = line.match(/^(#{2,4})\s+(.+)$/);
    if (headingMatch) {
      const level = headingMatch[1]!.length as 2 | 3 | 4;
      const text = headingMatch[2]!.trim();
      const id = nextSlug(slugifyHeading(text), slugCounts);
      blocks.push({ type: "heading", level, text, id });
      i += 1;
      continue;
    }

    // Tables
    if (trimmed.includes("|") && i + 1 < lines.length && isTableSeparator(lines[i + 1]!)) {
      const headers = splitTableRow(line);
      i += 2;
      const rows: string[][] = [];
      while (i < lines.length && lines[i]!.trim() !== "" && lines[i]!.includes("|")) {
        rows.push(splitTableRow(lines[i]!));
        i += 1;
      }
      blocks.push({ type: "table", headers, rows });
      continue;
    }

    // Blockquotes
    if (trimmed.startsWith(">")) {
      const quoteLines: string[] = [];
      while (i < lines.length && lines[i]!.trim().startsWith(">")) {
        quoteLines.push(lines[i]!.trim().replace(/^>\s?/, ""));
        i += 1;
      }
      blocks.push({ type: "blockquote", text: quoteLines.join(" ") });
      continue;
    }

    // Lists (ordered or unordered)
    if (/^[-*]\s+/.test(trimmed) || /^\d+\.\s+/.test(trimmed)) {
      const ordered = /^\d+\.\s+/.test(trimmed);
      const itemPattern = ordered ? /^\d+\.\s+(.*)$/ : /^[-*]\s+(.*)$/;
      const items: string[] = [];
      while (i < lines.length) {
        const cur = lines[i]!.trim();
        const match = cur.match(itemPattern);
        if (match) {
          items.push(match[1]!.trim());
          i += 1;
        } else if (cur !== "" && /^\s{2,}/.test(lines[i]!) && items.length > 0) {
          items[items.length - 1] = `${items[items.length - 1]} ${cur}`;
          i += 1;
        } else {
          break;
        }
      }
      blocks.push({ type: "list", ordered, items });
      continue;
    }

    // Paragraph
    const paraLines: string[] = [];
    while (i < lines.length) {
      const cur = lines[i]!;
      const curTrim = cur.trim();
      if (
        curTrim === "" ||
        curTrim.startsWith("```") ||
        curTrim.startsWith(":::") ||
        curTrim.startsWith(">") ||
        /^#{1,4}\s+/.test(cur) ||
        /^(-{3,}|\*{3,}|_{3,})$/.test(curTrim) ||
        /^[-*]\s+/.test(curTrim) ||
        /^\d+\.\s+/.test(curTrim) ||
        (curTrim.includes("|") && i + 1 < lines.length && isTableSeparator(lines[i + 1]!))
      ) {
        break;
      }
      paraLines.push(curTrim);
      i += 1;
    }
    if (paraLines.length > 0) {
      blocks.push({ type: "paragraph", text: paraLines.join(" ") });
    } else {
      i += 1;
    }
  }

  return blocks;
}

export function countMarkdownWords(body: string): number {
  const stripped = body.replace(/```[\s\S]*?```/g, " ").replace(/:::[a-z[\]\s-]*/gi, " ");
  const matches = stripped.match(/\b[\w'-]+\b/g);
  return matches ? matches.length : 0;
}

export function parseDocMarkdown(raw: string): ParsedDocMarkdown {
  const { frontmatter, body } = parseFrontmatter(raw);
  const slugCounts = new Map<string, number>();
  const blocks = parseBlocks(body.split("\n"), slugCounts);
  const headings: DocHeading[] = [];
  for (const block of blocks) {
    if (block.type === "heading" && (block.level === 2 || block.level === 3)) {
      headings.push({ level: block.level, text: block.text, id: block.id });
    }
  }
  return {
    frontmatter,
    body,
    blocks,
    headings,
    wordCount: countMarkdownWords(body),
  };
}
