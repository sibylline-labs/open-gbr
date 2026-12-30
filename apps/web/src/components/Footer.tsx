import { t, type Locale } from "../lib/i18n.ts";
import { REPO_LINKS, STACK_LINKS, type ProjectLink } from "../lib/project-links.ts";
import { BrandMark } from "./BrandMark.tsx";

export interface FooterProps {
  readonly locale: Locale;
}

function FooterLinks({ title, links }: { readonly title: string; readonly links: readonly ProjectLink[] }) {
  return (
    <div>
      <h2 className="eyebrow">{title}</h2>
      <ul className="mt-3 text-ui text-ink-2">
        {links.map((link) => (
          <li key={link.href}>
            <a href={link.href} className="inline-block py-1 hover:text-gold" rel="noreferrer">
              {link.label}
            </a>
          </li>
        ))}
      </ul>
    </div>
  );
}

export function Footer({ locale }: FooterProps) {
  return (
    <footer className="reg-night border-t border-hairline py-12 lg:py-16">
      <div className="mx-auto max-w-wide px-4 sm:px-6 lg:px-10">
        <div className="grid grid-cols-1 gap-10 lg:grid-cols-12">
          <div className="lg:col-span-5">
            <div className="flex items-center gap-3">
              <BrandMark />
              <span className="font-display text-h3 text-ink">{t(locale, "nav.brand")}</span>
            </div>
            <p className="mt-4 max-w-copy text-ui text-ink-2">{t(locale, "footer.tagline")}</p>
            <p className="mt-4 rounded-sm border border-hairline bg-panel p-3.5 text-micro text-ink-3">
              {t(locale, "footer.disclaimer")}
            </p>
          </div>

          <div className="grid grid-cols-1 gap-8 sm:grid-cols-3 lg:col-span-7">
            <FooterLinks title={t(locale, "footer.colDocs")} links={STACK_LINKS} />
            <FooterLinks title={t(locale, "footer.colRepo")} links={REPO_LINKS} />
            <div>
              <h2 className="eyebrow">{t(locale, "footer.colStandards")}</h2>
              <ul className="mt-3 space-y-2 font-mono text-micro text-ink-2">
                <li>RSPS5045 · UK Fares &amp; Routeing</li>
                <li>RSPS5046 · GB Timetables</li>
                <li>RSPS3001 v03-00 · Type 06 Aztec</li>
                <li>Darwin LDBWS · Live Departures</li>
                <li>NRCoT Cond. 19 · Split-Ticketing</li>
              </ul>
            </div>
          </div>
        </div>
      </div>
    </footer>
  );
}
