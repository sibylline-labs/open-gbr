import { t, type Locale } from "../lib/i18n.ts";

export interface FooterProps {
  readonly locale: Locale;
}

export function Footer({ locale }: FooterProps) {
  return (
    <footer className="reg-night border-t border-hairline py-16">
      <div className="mx-auto max-w-wide px-6 lg:px-10">
        <div className="grid grid-cols-1 gap-10 lg:grid-cols-12">
          <div className="lg:col-span-5">
            <div className="flex items-center gap-3">
              <svg
                aria-hidden="true"
                viewBox="0 0 36 36"
                className="h-8 w-8 shrink-0"
                fill="none"
              >
                <rect width="36" height="36" rx="8" fill="#123b36" />
                <path
                  d="M7 14H29M7 22H29"
                  stroke="#f5f2ee"
                  strokeWidth="2.4"
                  strokeLinecap="round"
                />
                <path
                  d="M13 9L22 14L13 19M23 17L14 22L23 27"
                  stroke="#8bc540"
                  strokeWidth="2.4"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              </svg>
              <span className="font-display text-h3 text-ink">
                {t(locale, "nav.brand")}
              </span>
            </div>
            <p className="mt-4 max-w-copy text-ui text-ink-2">
              {t(locale, "footer.tagline")}
            </p>
            <p className="mt-4 rounded-lg border border-hairline bg-panel p-3.5 font-mono text-micro text-ink-3">
              {t(locale, "footer.disclaimer")}
            </p>
          </div>

          <div className="grid grid-cols-1 gap-8 sm:grid-cols-3 lg:col-span-7">
            <div>
              <h2 className="eyebrow">{t(locale, "footer.colDocs")}</h2>
              <ul className="mt-3 space-y-2 text-ui text-ink-2">
                <li>
                  <a
                    href="https://docs.sibylline.group/hera/"
                    className="hover:text-gold"
                    rel="noreferrer"
                  >
                    Hera SDK (Effect v4 LTS)
                  </a>
                </li>
                <li>
                  <a
                    href="https://docs.sibylline.group/pragma/"
                    className="hover:text-gold"
                    rel="noreferrer"
                  >
                    Pragma 2.0 Architecture Gates
                  </a>
                </li>
                <li>
                  <a
                    href="https://docs.sibylline.group/mandate/"
                    className="hover:text-gold"
                    rel="noreferrer"
                  >
                    Mandate Passkey Checkout
                  </a>
                </li>
              </ul>
            </div>

            <div>
              <h2 className="eyebrow">{t(locale, "footer.colRepo")}</h2>
              <ul className="mt-3 space-y-2 text-ui text-ink-2">
                <li>
                  <a
                    href="https://github.com/sibylline-labs/open-gbr"
                    className="hover:text-gold"
                    rel="noreferrer"
                  >
                    GitHub Repository (MIT)
                  </a>
                </li>
                <li>
                  <a
                    href="https://github.com/sibylline-labs/open-gbr/blob/main/NOTICE.md"
                    className="hover:text-gold"
                    rel="noreferrer"
                  >
                    NOTICE.md — Six Real Walls
                  </a>
                </li>
                <li>
                  <a
                    href="https://github.com/sibylline-labs/open-gbr/blob/main/CONTRIBUTING.md"
                    className="hover:text-gold"
                    rel="noreferrer"
                  >
                    CONTRIBUTING.md
                  </a>
                </li>
              </ul>
            </div>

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
