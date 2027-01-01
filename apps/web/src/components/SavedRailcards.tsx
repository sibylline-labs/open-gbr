import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Plus, Trash2 } from "lucide-react";
import { type FormEvent, useState } from "react";
import type { RailcardCode, SavedRailcard } from "../../../accounts/src/contract.ts";
import { railcardsQuery, removeRailcard, saveRailcard, vaultWriter } from "../lib/account.ts";
import { RAILCARDS } from "../lib/corridors.ts";
import { t, type Locale } from "../lib/i18n.ts";
import { londonNow } from "../lib/journey-search.ts";
import { isExpired } from "../lib/saved.ts";
import { Problem } from "./Problem.tsx";
import { useAction } from "./use-action.ts";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Field } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { Status } from "@/components/ui/status";

const CODES = RAILCARDS.flatMap(({ id }) => (id === "none" ? [] : [id]));

/** The Railcards a passenger holds, one of them the default that fills in a search. */
export function SavedRailcards({ locale }: { readonly locale: Locale }) {
  const queryClient = useQueryClient();
  const { data: cards, error } = useQuery(railcardsQuery);
  const action = useAction();
  const [code, setCode] = useState<RailcardCode>("YNG");
  const [label, setLabel] = useState("");
  const [expiresOn, setExpiresOn] = useState("");
  const [isDefault, setIsDefault] = useState(true);
  const [saved, setSaved] = useState(false);
  const today = londonNow().date;
  const dated = new Intl.DateTimeFormat(locale, { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });

  /** Taken before a request is sent, so that a reply from a session that has ended is dropped. */
  const keeper = () => {
    const write = vaultWriter(queryClient);
    return (next: readonly SavedRailcard[]) => write(railcardsQuery.queryKey, next);
  };
  const save = (event: FormEvent) => {
    event.preventDefault();
    setSaved(false);
    const keep = keeper();
    void action.run(async () => {
      const kept = keep(
        await saveRailcard({
          code,
          isDefault,
          ...(label.trim() === "" ? {} : { label: label.trim() }),
          ...(expiresOn === "" ? {} : { expiresOn }),
        }),
      );
      if (!kept) return;
      setLabel("");
      setExpiresOn("");
      setSaved(true);
      setCode((now) => CODES.find((next) => next !== now && !(cards ?? []).some((held) => held.code === next)) ?? now);
    });
  };
  const makeDefault = (card: SavedRailcard) => {
    setSaved(false);
    const keep = keeper();
    void action.run(async () =>
      keep(await saveRailcard({ code: card.code, label: card.label, isDefault: true, ...(card.expiresOn ? { expiresOn: card.expiresOn } : {}) })),
    );
  };

  return (
    <Card className="grid content-start gap-5" render={<section aria-labelledby="railcards-heading" />}>
      <div>
        <h2 id="railcards-heading" className="type-h3 text-ink">
          {t(locale, "saved.railcards.heading")}
        </h2>
        <p className="mt-1 text-row text-ink-2">{t(locale, "saved.railcards.note")}</p>
      </div>
      {error && <Problem locale={locale} error={error} />}
      {cards !== undefined &&
        (cards.length === 0 ? (
          <p className="text-row text-ink-2">{t(locale, "saved.railcards.none")}</p>
        ) : (
          <ul className="grid list-none divide-y divide-hairline p-0">
            {cards.map((card) => {
              const name = t(locale, `railcard.${card.code}`);
              const expired = isExpired(card, today);
              return (
                <li key={card.code} className="flex flex-wrap items-center justify-between gap-3 py-3">
                  <span className="grid min-w-0 gap-1">
                    <span className="flex flex-wrap items-center gap-2 text-row text-ink">
                      <span className="wrap-anywhere">{card.label === "" ? name : `${card.label} \u00b7 ${name}`}</span>
                      {card.isDefault && <Badge tone="accent">{t(locale, "saved.default")}</Badge>}
                      {expired && <Badge tone="warn">{t(locale, "saved.expired")}</Badge>}
                    </span>
                    {card.expiresOn && (
                      <span className="text-ui text-ink-2">
                        {t(locale, "saved.expires", { date: dated.format(new Date(`${card.expiresOn}T00:00:00Z`)) })}
                      </span>
                    )}
                  </span>
                  <span className="flex flex-wrap gap-2">
                    {!card.isDefault && !expired && (
                      <Button size="sm" disabled={action.busy} aria-label={t(locale, "saved.makeDefaultNamed", { name })} onClick={() => makeDefault(card)}>
                        {t(locale, "saved.makeDefault")}
                      </Button>
                    )}
                    <Button
                      size="sm"
                      disabled={action.busy}
                      aria-label={t(locale, "saved.removeNamed", { name })}
                      onClick={() => {
                        setSaved(false);
                        const keep = keeper();
                        void action.run(async () => keep(await removeRailcard(card.code)));
                      }}
                    >
                      <Trash2 aria-hidden="true" />
                      {t(locale, "saved.remove")}
                    </Button>
                  </span>
                </li>
              );
            })}
          </ul>
        ))}
      <form noValidate onSubmit={save} className="grid justify-items-start gap-4 border-t border-hairline pt-5">
        <h3 className="text-row font-semibold text-ink">{t(locale, "saved.railcards.add")}</h3>
        <Field label={t(locale, "search.railcardLabel")} className="w-full">
          <Select
            options={CODES.map((id) => ({ value: id, label: t(locale, `railcard.${id}`) }))}
            value={code}
            onValueChange={setCode}
          />
        </Field>
        <Field label={t(locale, "saved.railcards.label")} className="w-full">
          <Input autoComplete="off" maxLength={40} value={label} onChange={(e) => setLabel(e.currentTarget.value)} />
        </Field>
        <Field label={t(locale, "saved.railcards.expiry")} className="w-full">
          <Input type="date" min={today} value={expiresOn} onChange={(e) => setExpiresOn(e.currentTarget.value)} />
        </Field>
        <Checkbox
          label={t(locale, "saved.railcards.useDefault")}
          checked={isDefault}
          onCheckedChange={(next) => setIsDefault(next === true)}
        />
        {action.refusal !== null && <Problem locale={locale} error={action.refusal} />}
        {saved && (
          <Status live tone="good">
            {t(locale, "saved.railcards.saved")}
          </Status>
        )}
        <Button type="submit" disabled={action.busy}>
          <Plus aria-hidden="true" />
          {t(locale, "saved.railcards.save")}
        </Button>
      </form>
    </Card>
  );
}
