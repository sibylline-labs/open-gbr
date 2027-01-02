import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { formatGbp } from "@open-gbr/rail-core";
import { sameSession } from "../lib/account.ts";
import { quoteRefund, type RefundAsk, type RefundQuote, refundTicket } from "../lib/aftercare.ts";
import { t } from "../lib/i18n.ts";
import { ticketSigner, useVaultSigner } from "../lib/use-vault-signer.ts";
import { type AftercareProps, DisruptedTrain, QuoteLines, useAftercare } from "./AftercareParts.tsx";
import { useApp } from "./AppState.tsx";
import { Problem } from "./Problem.tsx";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Disclosure } from "@/components/ui/disclosure";
import { Status } from "@/components/ui/status";

/** Shows what a ticket is worth handed back, and hands it back against one signature. */
export function RefundTicket({ locale, ticket, end, held = false }: AftercareProps) {
  const { signedIn } = useApp();
  const queryClient = useQueryClient();
  const hasVaultPasskey = useVaultSigner(signedIn);
  const [ask, setAsk] = useState<RefundAsk>({});
  const [quote, setQuote] = useState<RefundQuote | null>(null);
  const { busy, refusal, run, clear } = useAftercare(end);
  // A quote stands for one set of answers, so a new answer takes it away.
  const change = (next: RefundAsk) => {
    clear();
    setQuote(null);
    setAsk(next);
  };
  const sign = (agreed: RefundQuote) =>
    run(async () => {
      const receipt = await refundTicket(ticket, ask, agreed, ticketSigner(hasVaultPasskey, ticket.trip.signer), sameSession(queryClient));
      await end({ how: "refunded", paidBackPence: receipt.netRefundPence });
    });

  return (
    <Disclosure summary={t(locale, "refund.heading")} className="border-t-0">
      <div className="grid justify-items-start gap-5">
        <p className="max-w-copy">{t(locale, "refund.lead")}</p>
        {ticket.trip.couponType === "return" && (
          <Checkbox
            label={t(locale, "refund.outwardUsed")}
            description={t(locale, "refund.outwardUsedNote")}
            checked={ask.outwardUsed === true}
            onCheckedChange={(used) => change(used ? { outwardUsed: true } : {})}
          />
        )}
        <DisruptedTrain
          locale={locale}
          ticket={ticket}
          leg={ask.outwardUsed ? "return" : "outward"}
          serviceId={ask.serviceId}
          onChange={(serviceId) =>
            change({ ...(ask.outwardUsed ? { outwardUsed: true } : {}), ...(serviceId === undefined ? {} : { serviceId }) })
          }
        />
        {quote === null ? (
          <Button size="sm" disabled={busy} onClick={() => void run(async () => setQuote(await quoteRefund(ticket, ask)))}>
            {t(locale, "refund.check")}
          </Button>
        ) : (
          <div className="grid w-full justify-items-start gap-4">
            <div className="w-full">
              <QuoteLines
                lines={[
                  [t(locale, "aftercare.paid"), quote.farePence],
                  ...(quote.usedOutwardPence > 0 ? [[t(locale, "refund.usedPart"), quote.usedOutwardPence, "minus"] as const] : []),
                  ...(quote.alreadyPaidPence > 0 ? [[t(locale, "refund.alreadyPaid"), quote.alreadyPaidPence, "minus"] as const] : []),
                  [t(locale, "aftercare.fee"), quote.adminFeePence, "minus"],
                  [t(locale, "refund.youGet"), quote.netPence],
                ]}
              />
            </div>
            {quote.circumstance === "disruption" && <p className="max-w-copy">{t(locale, "aftercare.noFee")}</p>}
            <p className="max-w-copy">{t(locale, "refund.warning")}</p>
            <Button variant="primary" disabled={busy || held} onClick={() => void sign(quote)}>
              {t(locale, "refund.button", { amount: formatGbp(quote.netPence) })}
            </Button>
          </div>
        )}
        {held && !busy && <p role="status">{t(locale, "aftercare.held")}</p>}
        {busy && (
          <Status live tone="busy">
            {t(locale, "aftercare.busy")}
          </Status>
        )}
        {refusal !== null && <Problem locale={locale} error={refusal} />}
      </div>
    </Disclosure>
  );
}
