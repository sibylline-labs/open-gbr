import { t, type Locale } from "../lib/i18n.ts";
import { REPO_LINKS, STACK_LINKS, type ProjectLink } from "../lib/project-links.ts";
import { BrandMark } from "./BrandMark.tsx";

export interface FooterProps {
  readonly locale: Locale;
}

function FooterLinks({ locale, title, links }: { readonly locale: Locale; readonly title: string; readonly links: readonly ProjectLink[] }) {
  return (
    <div className="min-w-0">
      <h2 className="type-eyebrow text-ink-3">{title}</h2>
      <ul className="mt-3 text-row text-ink-2">
        {links.map((link) => (
          <li key={link.href}>
            <a href={link.href} className="inline-block py-1 wrap-break-word" rel="noreferrer">
              {t(locale, link.labelKey)}
            </a>
          </li>
        ))}
      </ul>
    </div>
  );
}

const FOOTER_SPEC_KEYS = [
  "footer.specFares",
  "footer.specTimetables",
  "footer.specBarcode",
  "footer.specDarwin",
  "footer.specNrcot",
] as const;

export function Footer({ locale }: FooterProps) {
  return (
    <footer className="reg-night border-t border-hairline py-12 lg:py-16">
      <div className="mx-auto max-w-site px-4 sm:px-6">
        <div className="grid grid-cols-1 gap-10 lg:grid-cols-12">
          <div className="lg:col-span-5">
            <div className="flex items-center gap-3">
              <BrandMark />
              <span className="type-h3 text-ink">{t(locale, "nav.brand")}</span>
            </div>
            <p className="mt-4 max-w-copy text-row text-ink-2">{t(locale, "footer.tagline")}</p>
            <p className="mt-4 rounded-sm border border-hairline bg-panel p-3.5 text-micro text-ink-3">
              {t(locale, "footer.disclaimer")}
            </p>
          </div>

          <div className="grid grid-cols-1 gap-8 sm:grid-cols-2 lg:col-span-7 lg:grid-cols-3">
            <FooterLinks locale={locale} title={t(locale, "footer.colDocs")} links={STACK_LINKS} />
            <FooterLinks locale={locale} title={t(locale, "footer.colRepo")} links={REPO_LINKS} />
            <div className="min-w-0 sm:col-span-2 lg:col-span-1">
              <h2 className="type-eyebrow text-ink-3">{t(locale, "footer.colStandards")}</h2>
              <ul className="mt-3 grid grid-cols-1 gap-2 font-mono text-micro text-ink-2 sm:grid-cols-2 sm:gap-x-8 lg:block lg:space-y-2">
                {FOOTER_SPEC_KEYS.map((key) => (
                  <li key={key} className="wrap-break-word">
                    {t(locale, key)}
                  </li>
                ))}
              </ul>
            </div>
          </div>
        </div>
      </div>
    </footer>
  );
}
