import { Link } from "@tanstack/react-router";
import { ArrowRight, ArrowUpRight, Bot, Info, Lightbulb, TriangleAlert } from "lucide-react";
import type { ReactNode } from "react";
import { t, type Locale } from "../../lib/i18n.ts";
import type { DocBlock, DocStepItem } from "../../lib/docs/markdown.ts";
import { ScrollRegion } from "../ScrollRegion.tsx";
import { Card } from "@/components/ui/card";
import { CopyButton } from "@/components/ui/copy-button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { cn } from "@/lib/sibylline-cn";

const INLINE_TOKEN_RE = /(\*\*[^*]+\*\*|\*[^*\n]+\*|`[^`\n]+`|\[[^\]]+\]\([^)]+\))/g;

function isInternalAppLink(href: string): boolean {
  return href.startsWith("/") && !href.endsWith(".md") && !href.endsWith(".txt");
}

function renderInline(text: string): ReactNode[] {
  const nodes: ReactNode[] = [];
  let lastIndex = 0;
  let key = 0;

  for (const match of text.matchAll(INLINE_TOKEN_RE)) {
    const idx = match.index ?? 0;
    if (idx > lastIndex) {
      nodes.push(text.slice(lastIndex, idx));
    }
    const token = match[0]!;
    if (token.startsWith("**") && token.endsWith("**")) {
      nodes.push(
        <strong key={key++} className="font-semibold text-ink">
          {renderInline(token.slice(2, -2))}
        </strong>,
      );
    } else if (token.startsWith("*") && token.endsWith("*")) {
      nodes.push(
        <em key={key++} className="italic">
          {renderInline(token.slice(1, -1))}
        </em>,
      );
    } else if (token.startsWith("`") && token.endsWith("`")) {
      nodes.push(
        <code
          key={key++}
          className="rounded-xs border border-hairline bg-sunken px-1.5 py-0.5 font-mono text-[0.875em] wrap-anywhere text-ink"
        >
          {token.slice(1, -1)}
        </code>,
      );
    } else if (token.startsWith("[")) {
      const parsed = token.match(/^\[([^\]]+)\]\(([^)]+)\)$/);
      if (parsed) {
        const [, label, href] = parsed;
        if (isInternalAppLink(href!)) {
          nodes.push(
            <Link
              key={key++}
              to={href! as "/docs"}
              className="font-medium text-accent underline decoration-accent/50 underline-offset-3 hover:decoration-accent"
            >
              {renderInline(label!)}
            </Link>,
          );
        } else {
          nodes.push(
            <a
              key={key++}
              href={href}
              rel={href!.startsWith("http") ? "noreferrer" : undefined}
              className="inline-flex items-baseline gap-0.5 font-medium text-accent underline decoration-accent/50 underline-offset-3 hover:decoration-accent"
            >
              <span>{renderInline(label!)}</span>
              {href!.startsWith("http") && <ArrowUpRight aria-hidden="true" className="inline size-3.5 shrink-0 self-center" />}
            </a>,
          );
        }
      } else {
        nodes.push(token);
      }
    }
    lastIndex = idx + token.length;
  }

  if (lastIndex < text.length) {
    nodes.push(text.slice(lastIndex));
  }
  return nodes;
}

function CodeBlock({
  lang,
  title,
  code,
  locale,
}: {
  readonly lang: string;
  readonly title: string | null;
  readonly code: string;
  readonly locale: Locale;
}) {
  const isExampleOutput = title === "Example output";
  const label = title ?? (lang === "text" ? "Snippet" : lang);
  return (
    <div className="my-5 overflow-hidden rounded-sm border border-hairline bg-sunken">
      <div className="flex items-center justify-between gap-3 border-b border-hairline px-3.5 py-2">
        <span
          className={cn(
            "font-mono text-micro",
            isExampleOutput ? "font-semibold text-ink" : "text-ink-3",
          )}
        >
          {label}
        </span>
        {!isExampleOutput && (
          <CopyButton
            text={code}
            size="sm"
            variant="ghost"
            doneLabel={t(locale, "copy.done")}
            refusedLabel={t(locale, "copy.refused")}
          >
            {t(locale, "docs.copyCode")}
          </CopyButton>
        )}
      </div>
      <ScrollRegion label={label} className="p-4">
        <pre className="font-mono text-code leading-relaxed text-ink">{code}</pre>
      </ScrollRegion>
    </div>
  );
}

function AsideBlock({
  tone,
  title,
  blocks,
  locale,
}: {
  readonly tone: "tip" | "note" | "caution";
  readonly title: string;
  readonly blocks: readonly DocBlock[];
  readonly locale: Locale;
}) {
  const Icon = tone === "tip" ? Lightbulb : tone === "caution" ? TriangleAlert : Info;
  const borderTone =
    tone === "caution" ? "border-l-warn" : tone === "tip" ? "border-l-accent" : "border-l-hairline-strong";
  const iconTone = tone === "caution" ? "text-warn" : tone === "tip" ? "text-accent" : "text-ink-2";

  return (
    <aside
      aria-label={title}
      className={cn("my-6 rounded-sm border border-hairline border-l-3 bg-sunken p-4", borderTone)}
    >
      <div className="flex items-center gap-2 font-sans text-ui font-semibold text-ink">
        <Icon aria-hidden="true" className={cn("size-4 shrink-0", iconTone)} />
        <span>{title}</span>
      </div>
      <div className="mt-2 space-y-2 text-row text-ink-2">
        <DocMarkdown blocks={blocks} locale={locale} nested />
      </div>
    </aside>
  );
}

function StepsBlock({ steps, locale }: { readonly steps: readonly DocStepItem[]; readonly locale: Locale }) {
  return (
    <ol className="my-6 space-y-6">
      {steps.map((step) => (
        <li key={`${step.number}-${step.title}`} className="relative pl-11">
          <div className="absolute top-0.5 left-0 flex items-center gap-1">
            <span className="flex size-7 items-center justify-center rounded-xs border border-hairline-strong bg-sunken font-mono text-micro font-semibold text-ink tabular-nums">
              {step.number}
            </span>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="font-sans text-lead font-semibold text-ink">{renderInline(step.title)}</h3>
            {step.agent && (
              <span
                title={t(locale, "docs.agentStep")}
                className="inline-flex items-center gap-1 font-mono text-micro text-accent"
              >
                <Bot aria-hidden="true" className="size-4 shrink-0" />
                <span className="sr-only">{t(locale, "docs.agentStep")}</span>
              </span>
            )}
          </div>
          <div className="mt-2">
            <DocMarkdown blocks={step.blocks} locale={locale} nested />
          </div>
        </li>
      ))}
    </ol>
  );
}

export function DocMarkdown({
  blocks,
  locale,
  nested = false,
}: {
  readonly blocks: readonly DocBlock[];
  readonly locale: Locale;
  readonly nested?: boolean;
}) {
  return (
    <div className={cn(nested ? "space-y-3" : "space-y-4")}>
      {blocks.map((block, index) => {
        switch (block.type) {
          case "heading": {
            if (block.level === 2) {
              return (
                <h2
                  key={block.id}
                  id={block.id}
                  className="pt-6 pb-1 type-h3 border-b border-hairline text-ink first:pt-0"
                >
                  {renderInline(block.text)}
                </h2>
              );
            }
            if (block.level === 3) {
              return (
                <h3 key={block.id} id={block.id} className="pt-4 font-sans text-lead font-semibold text-ink">
                  {renderInline(block.text)}
                </h3>
              );
            }
            return (
              <h4 key={block.id} id={block.id} className="pt-3 font-sans text-ui font-semibold text-ink">
                {renderInline(block.text)}
              </h4>
            );
          }

          case "paragraph":
            return (
              <p key={index} className="max-w-copy text-row leading-relaxed text-ink-2">
                {renderInline(block.text)}
              </p>
            );

          case "code":
            return <CodeBlock key={index} lang={block.lang} title={block.title} code={block.code} locale={locale} />;

          case "list": {
            const ListTag = block.ordered ? "ol" : "ul";
            return (
              <ListTag
                key={index}
                className={cn(
                  "max-w-copy space-y-2 pl-5 text-row leading-relaxed text-ink-2",
                  block.ordered ? "list-decimal" : "list-disc",
                )}
              >
                {block.items.map((item, itemIdx) => (
                  <li key={itemIdx}>{renderInline(item)}</li>
                ))}
              </ListTag>
            );
          }

          case "table": {
            const colTracks = block.headers.map((_, colIdx) => (colIdx === 0 ? "text" : "long")) as readonly (
              | "text"
              | "long"
            )[];
            return (
              <div key={index} className="my-5">
                <Table
                  label={block.headers.join(", ")}
                  columns={colTracks}
                  stack={block.headers.length >= 4 ? "3xl" : "2xl"}
                  density="compact"
                >
                  <TableHeader>
                    <TableRow>
                      {block.headers.map((header, hIdx) => (
                        <TableHead key={hIdx} className="h-auto py-2 whitespace-normal leading-tight">
                          {renderInline(header)}
                        </TableHead>
                      ))}
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {block.rows.map((row, rIdx) => (
                      <TableRow key={rIdx} align="top">
                        {block.headers.map((header, cIdx) => (
                          <TableCell
                            key={cIdx}
                            primary={cIdx === 0}
                            label={cIdx === 0 ? undefined : header}
                            wrap
                          >
                            {renderInline(row[cIdx] ?? "")}
                          </TableCell>
                        ))}
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>
            );
          }

          case "blockquote":
            return (
              <blockquote
                key={index}
                className="my-4 max-w-copy border-l-2 border-hairline-strong pl-4 text-row text-ink-2 italic"
              >
                {renderInline(block.text)}
              </blockquote>
            );

          case "hr":
            return <hr key={index} className="my-6 border-hairline" />;

          case "aside":
            return <AsideBlock key={index} tone={block.tone} title={block.title} blocks={block.blocks} locale={locale} />;

          case "steps":
            return <StepsBlock key={index} steps={block.steps} locale={locale} />;

          case "cards":
            return (
              <div key={index} className="my-5 grid grid-cols-1 gap-4 sm:grid-cols-2">
                {block.cards.map((card) => (
                  <Card
                    key={card.href}
                    className="group flex flex-col justify-between gap-2 transition-colors hover:border-accent"
                  >
                    <div>
                      <Link
                        to={card.href as "/docs"}
                        className="inline-flex items-center gap-1.5 font-sans text-ui font-semibold text-ink no-underline group-hover:text-accent"
                      >
                        <span>{card.title}</span>
                        <ArrowRight aria-hidden="true" className="size-4 shrink-0 text-accent" />
                      </Link>
                      {card.summary && <p className="mt-1.5 text-micro leading-relaxed text-ink-2">{renderInline(card.summary)}</p>}
                    </div>
                  </Card>
                ))}
              </div>
            );
        }
      })}
    </div>
  );
}
