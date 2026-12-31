import { Link } from "@tanstack/react-router";
import { ArrowUpRight } from "lucide-react";
import type { ReactNode } from "react";
import { t, type Locale, type TranslationKey } from "../lib/i18n.ts";
import { API_LINK, REPO_LINKS, STACK_LINKS, type ProjectLink } from "../lib/project-links.ts";
import { useApp } from "./AppState.tsx";
import { Page } from "./Page.tsx";
import { ScrollRegion } from "./ScrollRegion.tsx";
import { buttonVariants } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { CopyButton } from "@/components/ui/copy-button";

const MCP_CONFIG = `{
  "mcpServers": {
    "open-gbr": {
      "type": "http",
      "url": "https://opengbr.sibylline.group/mcp"
    }
  }
}`;

const TOOLS: readonly (readonly [name: string, purpose: TranslationKey])[] = [
  ["rail_search_split_tickets", "docs.toolSearch"],
  ["rail_live_departures", "docs.toolLive"],
  ["rail_book_with_mandate", "docs.toolBook"],
  ["rail_inspect_eticket", "docs.toolInspect"],
  ["rail_check_delay_repay", "docs.toolRepay"],
  ["rail_search_stations", "docs.toolStations"],
  ["rail_get_fares", "docs.toolFares"],
  ["rail_live_trains", "docs.toolTrains"],
  ["rail_live_train_detail", "docs.toolTrainDetail"],
  ["rail_live_signals", "docs.toolSignals"],
  ["rail_claim_delay_repay", "docs.toolClaim"],
];

const ROUTES: readonly (readonly [route: string, purpose: TranslationKey])[] = [
  ["GET /v1/stations", "docs.apiStations"],
  ["GET /v1/journeys/search", "docs.apiSearch"],
  ["GET /v1/fares", "docs.apiFares"],
  ["GET /v1/stations/:crs/departures", "docs.apiDepartures"],
  ["GET /v1/stations/:crs/delay-repay", "docs.apiPreview"],
  ["POST /v1/tickets/issue", "docs.apiIssue"],
  ["POST /v1/tickets/delay-repay", "docs.apiClaim"],
  ["POST /v1/tickets/google-wallet", "docs.apiGoogleWallet"],
];

const KEY_COMMAND = `bunx cf workers secrets update RDM_DARWIN_API_KEY \\
  --worker open-gbr-darwin-ingest \\
  --text:file ./rdm-darwin-key.txt`;

function Code({ label, children }: { readonly label: string; readonly children: string }) {
  return (
    <ScrollRegion label={label} className="mt-4 rounded-sm border border-hairline bg-sunken p-4">
      <pre className="font-mono text-code text-ink">{children}</pre>
    </ScrollRegion>
  );
}

function Reference({ rows, locale }: { readonly rows: typeof TOOLS; readonly locale: Locale }) {
  return (
    <dl className="mt-4 divide-y divide-hairline border-y border-hairline">
      {rows.map(([name, purpose]) => (
        <div key={name} className="grid gap-x-6 gap-y-0.5 py-2.5 md:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
          <dt className="font-mono text-code wrap-anywhere text-ink">{name}</dt>
          <dd className="text-row text-ink-2">{t(locale, purpose)}</dd>
        </div>
      ))}
    </dl>
  );
}

const Section = ({ title, children }: { readonly title: string; readonly children: ReactNode }) => (
  <Card render={<section />} aria-label={title}>
    <h2 className="type-h3 text-ink">{title}</h2>
    {children}
  </Card>
);

function LinkList({ title, links }: { readonly title: string; readonly links: readonly ProjectLink[] }) {
  return (
    <Section title={title}>
      <ul className="mt-4 divide-y divide-hairline border-t border-hairline">
        {links.map((link) => (
          <li key={link.href}>
            <a
              href={link.href}
              rel="noreferrer"
              className="flex min-h-12 items-center justify-between gap-3 text-ui font-medium text-ink no-underline"
            >
              {link.label}
              <ArrowUpRight aria-hidden="true" className="size-4 shrink-0 text-accent" />
            </a>
          </li>
        ))}
      </ul>
    </Section>
  );
}

export function Docs() {
  const { locale } = useApp();
  return (
    <Page title={t(locale, "docs.heading")} lead={t(locale, "docs.lead")}>
      <div className="grid grid-cols-1 gap-6">
        <Section title={t(locale, "docs.mcp")}>
          <p className="mt-2 max-w-copy text-row text-ink-2">{t(locale, "docs.mcpLead")}</p>
          <Code label={t(locale, "docs.mcp")}>{MCP_CONFIG}</Code>
          <div className="mt-3 mb-6">
            <CopyButton
              text={MCP_CONFIG}
              doneLabel={t(locale, "copy.done")}
              refusedLabel={t(locale, "copy.refused")}
            >
              {t(locale, "docs.copyConfig")}
            </CopyButton>
          </div>
          <Reference rows={TOOLS} locale={locale} />
        </Section>
        <Section title={t(locale, "docs.api")}>
          <p className="mt-2 max-w-copy text-row text-ink-2">{t(locale, "docs.apiLead")}</p>
          <Reference rows={ROUTES} locale={locale} />
          <a href={API_LINK.href} rel="noreferrer" className="mt-4 inline-block text-ui font-semibold text-accent">
            {t(locale, "docs.apiMore")}
          </a>
        </Section>
        <Section title={t(locale, "docs.build")}>
          <p className="mt-2 mb-4 max-w-copy text-row text-ink-2">{t(locale, "docs.buildLead")}</p>
          <Link to="/developers" className={buttonVariants()}>
            {t(locale, "docs.buildLink")}
          </Link>
        </Section>
        <Section title={t(locale, "docs.key")}>
          <ol className="mt-3 grid max-w-copy list-decimal gap-2 pl-5 text-row text-ink-2">
            <li>
              {t(locale, "docs.keyAccount")}{" "}
              <a href="https://raildata.org.uk/" rel="noreferrer" className="text-accent">
                raildata.org.uk
              </a>
            </li>
            <li>{t(locale, "docs.keySubscribe")}</li>
            <li>{t(locale, "docs.keyStore")}</li>
          </ol>
          <Code label={t(locale, "docs.key")}>{KEY_COMMAND}</Code>
        </Section>
        <div className="grid gap-6 md:grid-cols-2">
          <LinkList title={t(locale, "footer.colDocs")} links={STACK_LINKS} />
          <LinkList title={t(locale, "footer.colRepo")} links={REPO_LINKS} />
        </div>
      </div>
    </Page>
  );
}
