import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Plus, Trash2 } from "lucide-react";
import { type FormEvent, useState } from "react";
import type { SavedCommute } from "../../../accounts/src/contract.ts";
import { commutesQuery, removeCommute, saveCommute, vaultWriter } from "../lib/account.ts";
import { t, type Locale } from "../lib/i18n.ts";
import { commuteName } from "../lib/saved.ts";
import { stationName } from "../lib/stations.ts";
import { Problem } from "./Problem.tsx";
import { StationField } from "./StationField.tsx";
import { useAction } from "./use-action.ts";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Field } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Status } from "@/components/ui/status";

/** The journeys a passenger makes often, each a one-tap search on the home page and the live page. */
export function SavedCommutes({ locale }: { readonly locale: Locale }) {
  const queryClient = useQueryClient();
  const { data: commutes, error } = useQuery(commutesQuery);
  const action = useAction();
  const [from, setFrom] = useState<string | null>(null);
  const [to, setTo] = useState<string | null>(null);
  const [label, setLabel] = useState("");
  const [checked, setChecked] = useState(false);
  const [saved, setSaved] = useState(false);
  const nameOf = (crs: string) => stationName(crs, locale);
  const missing = t(locale, "search.stationNeeded");
  const errors = {
    from: from ? undefined : missing,
    to: !to ? missing : to === from ? t(locale, "search.sameStation") : undefined,
  };

  /** Taken before a request is sent, so that a reply from a session that has ended is dropped. */
  const keeper = () => {
    const write = vaultWriter(queryClient);
    return (next: readonly SavedCommute[]) => write(commutesQuery.queryKey, next);
  };
  const save = (event: FormEvent) => {
    event.preventDefault();
    setChecked(true);
    setSaved(false);
    if (!from || !to || errors.from || errors.to) return;
    const keep = keeper();
    void action.run(async () => {
      if (!keep(await saveCommute({ originCrs: from, destCrs: to, ...(label.trim() === "" ? {} : { label: label.trim() }) }))) return;
      setLabel("");
      setFrom(null);
      setTo(null);
      setChecked(false);
      setSaved(true);
    });
  };

  return (
    <Card className="grid content-start gap-5" render={<section aria-labelledby="commutes-heading" />}>
      <div>
        <h2 id="commutes-heading" className="type-h3 text-ink">
          {t(locale, "saved.commutes.heading")}
        </h2>
        <p className="mt-1 text-row text-ink-2">{t(locale, "saved.commutes.note")}</p>
      </div>
      {error && <Problem locale={locale} error={error} />}
      {commutes !== undefined &&
        (commutes.length === 0 ? (
          <p className="text-row text-ink-2">{t(locale, "saved.commutes.none")}</p>
        ) : (
          <ul className="grid list-none divide-y divide-hairline p-0">
            {commutes.map((commute) => (
              <li key={commute.id} className="flex flex-wrap items-center justify-between gap-3 py-3">
                <span className="grid min-w-0 text-row text-ink">
                  <span className="wrap-anywhere">{commuteName(commute, nameOf)}</span>
                  {commute.label !== "" && (
                    <span className="text-ui text-ink-2">
                      {nameOf(commute.originCrs)} {"\u2192"} {nameOf(commute.destCrs)}
                    </span>
                  )}
                </span>
                <Button
                  size="sm"
                  disabled={action.busy}
                  aria-label={t(locale, "saved.removeNamed", { name: commuteName(commute, nameOf) })}
                  onClick={() => {
                    setSaved(false);
                    const keep = keeper();
                    void action.run(async () => keep(await removeCommute(commute.id)));
                  }}
                >
                  <Trash2 aria-hidden="true" />
                  {t(locale, "saved.remove")}
                </Button>
              </li>
            ))}
          </ul>
        ))}
      <form noValidate onSubmit={save} className="grid justify-items-start gap-4 border-t border-hairline pt-5">
        <h3 className="text-row font-semibold text-ink">{t(locale, "saved.commutes.add")}</h3>
        <StationField
          locale={locale}
          label={t(locale, "search.fromLabel")}
          value={from}
          onChange={setFrom}
          error={checked ? errors.from : undefined}
          className="w-full"
        />
        <StationField
          locale={locale}
          label={t(locale, "search.toLabel")}
          value={to}
          onChange={setTo}
          error={checked ? errors.to : undefined}
          className="w-full"
        />
        <Field label={t(locale, "saved.commutes.name")} className="w-full">
          <Input autoComplete="off" maxLength={40} value={label} onChange={(e) => setLabel(e.currentTarget.value)} />
        </Field>
        {action.refusal !== null && <Problem locale={locale} error={action.refusal} />}
        {saved && (
          <Status live tone="good">
            {t(locale, "saved.commutes.saved")}
          </Status>
        )}
        <Button type="submit" disabled={action.busy}>
          <Plus aria-hidden="true" />
          {t(locale, "saved.commutes.save")}
        </Button>
      </form>
    </Card>
  );
}
