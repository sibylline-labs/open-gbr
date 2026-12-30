import { Link } from "@tanstack/react-router";
import { t } from "../lib/i18n.ts";
import { useApp } from "./AppState.tsx";
import { Page } from "./Page.tsx";

export function NotFound() {
  const { locale } = useApp();
  return (
    <Page title={t(locale, "missing.heading")} lead={t(locale, "missing.lead")}>
      <Link to="/" className="text-ui font-semibold text-accent">
        {t(locale, "missing.cta")}
      </Link>
    </Page>
  );
}
