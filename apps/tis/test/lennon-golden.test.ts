import { expect, test } from "bun:test";
import { Effect } from "effect";
import { buildDelayRepayJournal, buildTicketSaleJournal, formatLennonNightlyExport } from "../src/lennon.ts";

// admits: boundary-io: the clearing house parses these bytes, so a sale or Delay Repay line may never change shape.
test("the nightly export of sales and Delay Repay is byte-identical", async () => {
  const records = await Effect.runPromise(
    Effect.gen(function* () {
      const sale = yield* buildTicketSaleJournal({
        utn: "ZZGOLD00001",
        reconcileKey: "rk-gold",
        legs: [
          {
            originCrs: "PAD",
            destinationCrs: "CDF",
            farePence: 4101,
            ticketType: "SVR",
            tocShares: [
              { tocCode: "GW", weight: 2 },
              { tocCode: "XC", weight: 1 },
            ],
          },
        ],
      });
      const repay = yield* buildDelayRepayJournal({
        utn: "ZZGOLD00001",
        claimReconcileKey: "dr-gold",
        delayedToc: "GW",
        deltaPence: 1026,
      });
      const nightly = yield* formatLennonNightlyExport({
        batchId: "b1",
        reconcileKey: "rk-batch",
        businessDate: "2026-12-29",
        externalRef: "LENNON-20261229-000001",
        lines: [...sale.lines, ...repay.lines],
      });
      return nightly.records;
    }),
  );
  expect(records).toEqual([
    "HDR|LENNON|V1|2026-12-29|b1|LENNON-20261229-000001|rk-batch",
    "TXN|rk-gold:debit:passenger|ticket_sale|ZZGOLD00001|ZZ|passenger:cash|DEBIT|4101",
    "TXN|rk-gold:credit:GW|ticket_sale|ZZGOLD00001|GW|toc:GW:revenue|CREDIT|2734",
    "TXN|rk-gold:credit:XC|ticket_sale|ZZGOLD00001|XC|toc:XC:revenue|CREDIT|1367",
    "TXN|dr-gold:debit:GW|delay_repay|ZZGOLD00001|GW|toc:GW:delay-repay|DEBIT|1026",
    "TXN|dr-gold:credit:passenger|delay_repay|ZZGOLD00001|GW|passenger:cash|CREDIT|1026",
    "TOC|GW|REVENUE_P=2734|DELAY_REPAY_P=1026|NET_P=1708",
    "TOC|XC|REVENUE_P=1367|DELAY_REPAY_P=0|NET_P=1367",
    "TRL|LINES=5|DEBIT_P=5127|CREDIT_P=5127|BALANCED=TRUE",
  ]);
});
