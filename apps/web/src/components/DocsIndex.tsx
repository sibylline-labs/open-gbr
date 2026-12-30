import { ArrowUpRight } from "lucide-react";
import { t, type Locale } from "../lib/i18n.ts";
import { REPO_LINKS, STACK_LINKS, type ProjectLink } from "../lib/project-links.ts";
import { SectionHeading } from "./SectionHeading.tsx";
import { Card } from "./ui/Card.tsx";

function LinkList({ title, links }: { readonly title: string; readonly links: readonly ProjectLink[] }) {
  return (
    <Card>
      <h2 className="font-display text-h3 text-ink">{title}</h2>
      <ul className="mt-4 divide-y divide-hairline border-t border-hairline">
        {links.map((link) => (
          <li key={link.href}>
            <a
              href={link.href}
              rel="noreferrer"
              className="flex min-h-12 items-center justify-between gap-3 text-ui font-medium text-ink hover:text-gold"
            >
              {link.label}
              <ArrowUpRight aria-hidden="true" className="h-4 w-4 shrink-0 text-gold" />
            </a>
          </li>
        ))}
      </ul>
    </Card>
  );
}

export function DocsIndex({ locale }: { readonly locale: Locale }) {
  return (
    <section aria-labelledby="docs-heading" className="py-14 lg:py-20">
      <div className="mx-auto max-w-wide px-4 sm:px-6 lg:px-10">
        <SectionHeading
          id="docs-heading"
          title={t(locale, "docs.heading")}
          lead={t(locale, "docs.lead")}
          level={1}
        />
        <div className="mt-10 grid grid-cols-1 gap-6 md:grid-cols-2">
          <LinkList title={t(locale, "footer.colDocs")} links={STACK_LINKS} />
          <LinkList title={t(locale, "footer.colRepo")} links={REPO_LINKS} />
        </div>
      </div>
    </section>
  );
}
