import { Link } from "@tanstack/react-router";
import { ArrowLeft, ArrowRight, BookOpen, ChevronDown, FileText } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { DOCS_SIDEBAR, sidebarGroupContains, type DocsSidebarItem } from "../../lib/docs/sidebar.ts";
import type { DocPage } from "../../lib/docs/registry.ts";
import { t, type Locale } from "../../lib/i18n.ts";
import { useApp } from "../AppState.tsx";
import { DocMarkdown } from "./DocMarkdown.tsx";
import { Button } from "@/components/ui/button";
import { Sheet } from "@/components/ui/sheet";
import { cn } from "@/lib/sibylline-cn";

function SidebarTree({
  items,
  currentPath,
  onNavigate,
}: {
  readonly items: readonly DocsSidebarItem[];
  readonly currentPath: string;
  readonly onNavigate?: (() => void) | undefined;
}) {
  return (
    <ul className="space-y-0.5">
      {items.map((item) => {
        if (item.link) {
          const active = item.link === currentPath;
          return (
            <li key={item.link}>
              <Link
                to={item.link as "/docs"}
                aria-current={active ? "page" : undefined}
                onClick={onNavigate}
                className={cn(
                  "block rounded-xs border-l-2 py-1.5 pr-2 pl-3 font-sans text-ui leading-snug whitespace-nowrap no-underline transition-colors",
                  active
                    ? "border-accent bg-sunken font-semibold text-ink"
                    : "border-transparent text-ink-2 hover:border-hairline-strong hover:text-ink",
                )}
              >
                {item.label}
              </Link>
            </li>
          );
        }
        if (item.items) {
          const openByDefault = !item.collapsed || sidebarGroupContains(item, currentPath);
          return (
            <li key={item.label} className="pt-1">
              <details open={openByDefault} className="group/side">
                <summary className="flex cursor-pointer list-none items-center justify-between rounded-xs px-3 py-1.5 font-sans text-micro font-semibold text-ink-2 hover:text-ink [&::-webkit-details-marker]:hidden">
                  <span>{item.label}</span>
                  <ChevronDown
                    aria-hidden="true"
                    className="size-3.5 shrink-0 text-ink-3 transition-transform group-open/side:rotate-180"
                  />
                </summary>
                <div className="mt-0.5 ml-2 border-l border-hairline pl-2">
                  <SidebarTree items={item.items} currentPath={currentPath} onNavigate={onNavigate} />
                </div>
              </details>
            </li>
          );
        }
        return null;
      })}
    </ul>
  );
}

function SidebarNav({
  currentPath,
  locale,
  onNavigate,
}: {
  readonly currentPath: string;
  readonly locale: Locale;
  readonly onNavigate?: (() => void) | undefined;
}) {
  return (
    <nav aria-label={t(locale, "docs.navLabel")} className="space-y-4">
      {DOCS_SIDEBAR.map((group) => {
        const alwaysOpen = group.label === "Start Here";
        const containsCurrent = sidebarGroupContains(group, currentPath);
        if (alwaysOpen) {
          return (
            <div key={group.label}>
              <h2 className="mb-1.5 px-3 type-eyebrow text-ink-3">{group.label}</h2>
              {group.items && <SidebarTree items={group.items} currentPath={currentPath} onNavigate={onNavigate} />}
            </div>
          );
        }
        return (
          <details
            key={`${group.label}-${containsCurrent ? "active" : "idle"}`}
            open={containsCurrent}
            className="group/section border-t border-hairline pt-3"
          >
            <summary className="flex cursor-pointer list-none items-center justify-between rounded-xs px-3 py-1 type-eyebrow text-ink-2 hover:text-ink [&::-webkit-details-marker]:hidden">
              <span className={cn(containsCurrent && "font-semibold text-accent")}>{group.label}</span>
              <ChevronDown
                aria-hidden="true"
                className="size-3.5 shrink-0 text-ink-3 transition-transform group-open/section:rotate-180"
              />
            </summary>
            {group.items && (
              <div className="mt-1.5">
                <SidebarTree items={group.items} currentPath={currentPath} onNavigate={onNavigate} />
              </div>
            )}
          </details>
        );
      })}
    </nav>
  );
}

export function DocsShell({ page }: { readonly page: DocPage }) {
  const { locale } = useApp();
  const [drawerOpen, setDrawerOpen] = useState(false);
  const desktopSidebarRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const container = desktopSidebarRef.current;
    if (!container) return;
    const active = container.querySelector<HTMLElement>('a[aria-current="page"]');
    if (!active) return;
    const containerRect = container.getBoundingClientRect();
    const activeRect = active.getBoundingClientRect();
    if (activeRect.top < containerRect.top + 24 || activeRect.bottom > containerRect.bottom - 24) {
      const targetTop =
        container.scrollTop + (activeRect.top - containerRect.top) - container.clientHeight / 2 + activeRect.height / 2;
      container.scrollTop = Math.max(0, targetTop);
    }
  }, [page.route]);

  return (
    <div className="mx-auto max-w-site px-4 py-8 sm:px-6 lg:py-12">
      {/* Mobile docs drawer trigger */}
      <div className="mb-6 flex items-center justify-between gap-3 border-b border-hairline pb-4 lg:hidden">
        <Sheet
          side="left"
          open={drawerOpen}
          onOpenChange={setDrawerOpen}
          title={t(locale, "docs.browseDocs")}
          closeLabel={t(locale, "a11y.closeMenu")}
          trigger={
            <Button variant="secondary" size="sm">
              <BookOpen aria-hidden="true" className="size-4 text-accent" />
              <span>{t(locale, "docs.browseDocs")}</span>
            </Button>
          }
        >
          <SidebarNav currentPath={page.route} locale={locale} onNavigate={() => setDrawerOpen(false)} />
        </Sheet>
        <span className="type-eyebrow text-ink-3">{page.pillar}</span>
      </div>

      <div className="lg:grid lg:grid-cols-[16rem_minmax(0,1fr)] lg:gap-10">
        {/* Desktop sticky 3-zone sidebar */}
        <aside className="hidden lg:block">
          <div
            ref={desktopSidebarRef}
            className="sticky top-32 max-h-[calc(100dvh-9rem)] overflow-y-auto pr-2 pb-8"
          >
            <SidebarNav currentPath={page.route} locale={locale} />
          </div>
        </aside>

        {/* Main documentation article */}
        <article
          lang={locale === "cy-GB" ? "en-GB" : undefined}
          className="min-w-0 max-w-3xl"
        >
          <header className="border-b border-hairline pb-6">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <p className="type-eyebrow text-accent">{page.pillar}</p>
              <div className="flex flex-wrap items-center gap-3">
                <a
                  href={page.mdRoute}
                  className="inline-flex items-center gap-1.5 font-mono text-micro text-ink-2 no-underline hover:text-accent"
                >
                  <FileText aria-hidden="true" className="size-3.5 text-ink-3" />
                  <span>{t(locale, "docs.viewMarkdown")}</span>
                </a>
                <a
                  href="/llms-overview.txt"
                  className="font-mono text-micro text-ink-2 no-underline hover:text-accent"
                >
                  {t(locale, "docs.llmsOverview")}
                </a>
              </div>
            </div>
            <h1 className="mt-2 type-h2 text-ink">{page.title}</h1>
            <p className="mt-3 max-w-copy text-lead text-ink-2">{page.description}</p>
          </header>

          {page.headings.length >= 3 && (
            <nav
              aria-label={t(locale, "docs.onThisPage")}
              className="mt-6 rounded-sm border border-hairline bg-sunken px-4 py-3"
            >
              <p className="type-eyebrow text-ink-3">{t(locale, "docs.onThisPage")}</p>
              <ul className="mt-2 flex flex-wrap gap-x-5 gap-y-2 text-micro">
                {page.headings
                  .filter((h) => h.level === 2)
                  .map((heading) => (
                    <li key={heading.id}>
                      <a href={`#${heading.id}`} className="inline-block py-1 text-ink-2 no-underline hover:text-accent">
                        {heading.text}
                      </a>
                    </li>
                  ))}
              </ul>
            </nav>
          )}

          <div className="mt-7">
            <DocMarkdown blocks={page.blocks} locale={locale} />
          </div>

          {(page.prev || page.next) && (
            <nav
              aria-label="Pagination"
              className="mt-12 grid grid-cols-1 gap-4 border-t border-hairline pt-6 sm:grid-cols-2"
            >
              {page.prev ? (
                <Link
                  to={page.prev.link as "/docs"}
                  className="group flex flex-col gap-1 rounded-sm border border-hairline bg-panel p-4 no-underline transition-colors hover:border-accent"
                >
                  <span className="inline-flex items-center gap-1 font-mono text-micro text-ink-3">
                    <ArrowLeft aria-hidden="true" className="size-3.5" />
                    {t(locale, "docs.prevPage")}
                  </span>
                  <span className="font-sans text-ui font-semibold text-ink group-hover:text-accent">
                    {page.prev.label}
                  </span>
                </Link>
              ) : (
                <div />
              )}
              {page.next && (
                <Link
                  to={page.next.link as "/docs"}
                  className="group flex flex-col items-end gap-1 rounded-sm border border-hairline bg-panel p-4 text-right no-underline transition-colors hover:border-accent"
                >
                  <span className="inline-flex items-center gap-1 font-mono text-micro text-ink-3">
                    {t(locale, "docs.nextPage")}
                    <ArrowRight aria-hidden="true" className="size-3.5" />
                  </span>
                  <span className="font-sans text-ui font-semibold text-ink group-hover:text-accent">
                    {page.next.label}
                  </span>
                </Link>
              )}
            </nav>
          )}
        </article>
      </div>
    </div>
  );
}
