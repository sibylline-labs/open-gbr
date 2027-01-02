/**
 * Clause index of the National Rail Conditions of Travel (edition of 30 July 2026), plus the
 * operator and Railcard terms a passenger answer can rest on. Summaries are our own paraphrase,
 * never the published text: https://www.nationalrail.co.uk/nrcot/
 */
export const NRCOT_EDITION = "2026-07-30";
export const NRCOT_URL = "https://www.nationalrail.co.uk/nrcot/";

export type PolicyLocale = "en-GB" | "cy-GB";

export type PolicySource =
  | "NRCoT"
  | "RSPS5045"
  | "operator-delay-repay-scheme"
  | "railcard-terms";

export interface Citation {
  readonly source: PolicySource;
  readonly clause: string;
  readonly summary: string;
}

const nrcot = (clause: string, summary: string): Citation => ({ source: "NRCoT", clause, summary });

export const NRCOT_CLAUSES = {
  "6.1": nrcot("6.1", "Hold a valid ticket before boarding unless none could be bought at the station, a notice or staff member allowed it, or the ticket facilities were not accessible to you."),
  "8.2": nrcot("8.2", "A Railcard can carry its own restrictions, which apply to tickets bought with it."),
  "8.4": nrcot("8.4", "A Railcard ticket without the Railcard is treated as no valid ticket."),
  "8.5": nrcot("8.5", "If you forgot the Railcard, the operator refunds the extra fare or Penalty Fare, once in any 12 months."),
  "9.2": nrcot("9.2", "Without a valid ticket you can be charged the full single fare or a Penalty Fare, or be reported for prosecution."),
  "9.4": nrcot("9.4", "If a delayed or cancelled connection makes you miss your booked train, you may take the next one run by your ticket's operator."),
  "9.5": nrcot("9.5", "On a time-restricted ticket (such as Off-Peak) used at the wrong time you pay the difference to the cheapest valid fare. Advance tickets on the wrong train count as no ticket."),
  "10.1": nrcot("10.1", "A Penalty Fare may be charged where warning notices are displayed."),
  "11.2": nrcot("11.2", "If a delay makes your ticket expire mid-journey, you may still finish the journey."),
  "13.1": nrcot("13.1", "Without a stated route or operator, a ticket is valid on direct trains and on itineraries a journey planner shows for it, subject to time restrictions."),
  "14.1": nrcot("14.1", "Some tickets may not be combined with other tickets; their terms say so."),
  "14.2": nrcot("14.2", "Tickets may be combined if your trains call at the station where you change from one ticket to the next."),
  "14.3": nrcot("14.3", "With a Season, Zonal or other area ticket, the train need not call where that ticket ends and the other begins."),
  "14.4": nrcot("14.4", "A split at a pick-up-only call invalidates the ticket to that station; at a set-down-only call, the ticket from it."),
  "21.1": nrcot("21.1", "Disabled passengers and others needing extra help get assistance on request at no extra cost."),
  "21.2": nrcot("21.2", "Booking ahead is recommended (some operators ask for up to 2 hours), but staff still help if you have not booked."),
  "28.2": nrcot("28.2", "If disruption stops you completing your journey, operators provide another way where reasonably possible, or overnight accommodation if necessary."),
  "28.3": nrcot("28.3", "If your train is cancelled you may normally travel up to two trains before or after it with the same operator, or claim a full refund."),
  "28.4": nrcot("28.4", "If your train is likely to be more than 60 minutes late you may travel at a later date, under comparable restrictions."),
  "29.1": nrcot("29.1", "An unused ticket may be refunded by the retailer, unless its terms say otherwise, if you apply before it becomes valid."),
  "29.2": nrcot("29.2", "A voluntary refund may carry an administration charge of up to £5 per ticket."),
  "30.1": nrcot("30.1", "If your train is cancelled, delayed or rescheduled and you do not travel, or you turn back to where you started, you get a full refund with no fee. Season Tickets differ."),
  "30.2": nrcot("30.2", "Claim a disruption refund within 28 days of the intended travel date."),
  "32.1": nrcot("32.1", "Compensation is due for a delay of 60 minutes or more, whatever the cause, measured on arrival at your destination."),
  "33.1": nrcot("33.1", "Claim delay compensation within 28 days of completing the journey."),
  "33.3": nrcot("33.3", "At 60 minutes or more the minimum is 50% of the price of the single ticket or of the delayed portion of a return."),
} as const satisfies Record<string, Citation>;

export type NrcotClause = keyof typeof NRCOT_CLAUSES;

export const WELSH_NRCOT_CLAUSES: Readonly<Record<NrcotClause, string>> = {
  "6.1": "Rhaid cael tocyn dilys cyn mynd ar y tr\u00ean, oni bai na ellid prynu un yn yr orsaf, bod hysbysiad neu aelod o staff wedi caniat\u00e1u hynny, neu nad oedd y cyfleusterau tocynnau yn hygyrch i chi.",
  "8.2": "Gall fod gan Gerdyn Rheilffordd ei gyfyngiadau ei hun, sy\u2019n berthnasol i docynnau a brynwyd gydag ef.",
  "8.4": "Mae tocyn Cerdyn Rheilffordd heb y Cerdyn yn cael ei drin fel bod heb docyn dilys.",
  "8.5": "Os gwnaethoch anghofio\u2019r Cerdyn Rheilffordd, mae\u2019r gweithredwr yn ad-dalu\u2019r pris ychwanegol neu\u2019r Tocyn Cosb, unwaith mewn 12 mis.",
  "9.2": "Heb docyn dilys gellir codi\u2019r pris sengl llawn neu Docyn Cosb arnoch, neu eich riportio i\u2019w herlyn.",
  "9.4": "Os yw cysylltiad sy\u2019n hwyr neu wedi\u2019i ganslo yn gwneud i chi golli\u2019r tr\u00ean a archebwyd, cewch ddal yr un nesaf gan weithredwr eich tocyn.",
  "9.5": "Os defnyddiwch docyn \u00e2 chyfyngiad amser (fel Allfrig) ar yr adeg anghywir, rydych yn talu\u2019r gwahaniaeth hyd at y pris dilys rhataf. Mae tocyn Ymlaen Llaw ar y tr\u00ean anghywir yn cyfrif fel dim tocyn.",
  "10.1": "Gellir codi Tocyn Cosb lle mae hysbysiadau rhybudd i\u2019w gweld.",
  "11.2": "Os yw oedi\u2019n peri i\u2019ch tocyn ddod i ben ar ganol taith, cewch orffen y daith o hyd.",
  "13.1": "Heb lwybr na gweithredwr wedi\u2019i nodi, mae tocyn yn ddilys ar drenau uniongyrchol ac ar deithiau y mae cynlluniwr teithiau yn eu dangos ar ei gyfer, yn amodol ar gyfyngiadau amser.",
  "14.1": "Ni chaniateir cyfuno rhai tocynnau \u00e2 thocynnau eraill; mae eu telerau\u2019n dweud hynny.",
  "14.2": "Gellir cyfuno tocynnau os yw eich trenau\u2019n galw yn yr orsaf lle rydych yn newid o un tocyn i\u2019r nesaf.",
  "14.3": "Gyda Thocyn Tymor, Parth neu docyn ardal arall, nid oes rhaid i\u2019r tr\u00ean alw lle mae\u2019r tocyn hwnnw\u2019n gorffen a\u2019r llall yn dechrau.",
  "14.4": "Mae hollti lle mae\u2019r tr\u00ean yn codi teithwyr yn unig yn annilysu\u2019r tocyn i\u2019r orsaf honno; lle mae\u2019n gollwng teithwyr yn unig, y tocyn ohoni.",
  "21.1": "Mae teithwyr anabl ac eraill sydd angen cymorth ychwanegol yn ei gael ar gais, heb gost ychwanegol.",
  "21.2": "Argymhellir trefnu ymlaen llaw (mae rhai gweithredwyr yn gofyn am hyd at 2 awr), ond bydd staff yn helpu o hyd os nad ydych wedi trefnu.",
  "28.2": "Os yw tarfu\u2019n eich atal rhag cwblhau\u2019ch taith, mae gweithredwyr yn darparu ffordd arall lle bo\u2019n rhesymol bosibl, neu lety dros nos os oes angen.",
  "28.3": "Os caiff eich tr\u00ean ei ganslo, fel arfer cewch deithio ar hyd at ddau dr\u00ean cyn neu ar ei \u00f4l gyda\u2019r un gweithredwr, neu hawlio ad-daliad llawn.",
  "28.4": "Os yw\u2019ch tr\u00ean yn debygol o fod dros 60 munud yn hwyr, cewch deithio ar ddyddiad diweddarach, dan gyfyngiadau tebyg.",
  "29.1": "Gall y gwerthwr ad-dalu tocyn heb ei ddefnyddio, oni bai bod ei delerau\u2019n dweud yn wahanol, os gwnewch gais cyn iddo ddod yn ddilys.",
  "29.2": "Gall ad-daliad o\u2019ch dewis chi gynnwys t\u00e2l gweinyddu o hyd at \u00a35 y tocyn.",
  "30.1": "Os caiff eich tr\u00ean ei ganslo, ei ohirio neu ei aildrefnu ac nad ydych yn teithio, neu os trowch yn \u00f4l i\u2019r man cychwyn, cewch ad-daliad llawn heb ffi. Mae Tocynnau Tymor yn wahanol.",
  "30.2": "Hawliwch ad-daliad oherwydd tarfu o fewn 28 diwrnod i\u2019r dyddiad teithio a fwriadwyd.",
  "32.1": "Mae iawndal yn ddyledus am oedi o 60 munud neu fwy, beth bynnag yw\u2019r achos, wedi\u2019i fesur wrth gyrraedd pen eich taith.",
  "33.1": "Hawliwch iawndal am oedi o fewn 28 diwrnod i gwblhau\u2019r daith.",
  "33.3": "Ar 60 munud neu fwy, y lleiafswm yw 50% o bris y tocyn sengl neu o ran hwyr tocyn dwyffordd.",
};

export const OPERATOR_DELAY_REPAY: Citation = {
  source: "operator-delay-repay-scheme",
  clause: "Passenger's Charter",
  summary: "Delay Repay 15 and 30 minute bands are set by each operator's Passenger's Charter, above the industry minimum.",
};

export const RAILCARD_MINIMUM_FARE_TERMS: Citation = {
  source: "railcard-terms",
  clause: "Minimum fare and time restrictions",
  summary: "Some Railcards set a minimum fare or a start time on weekdays, with exceptions by card, date and ticket type.",
};

const WELSH_OPERATOR_DELAY_REPAY =
  "Gosodir bandiau Ad-daliad Oedi 15 a 30 munud gan Siarter Teithwyr pob gweithredwr, uwchlaw isafswm y diwydiant.";
const WELSH_RAILCARD_MINIMUM_FARE_TERMS =
  "Mae rhai Cardiau Rheilffordd yn gosod pris isaf neu amser cychwyn ar ddiwrnodau\u2019r wythnos, gydag eithriadau yn \u00f4l cerdyn, dyddiad a math o docyn.";

/** Welsh summary for a known policy citation, or `null` when none exists. */
export function welshCitationSummary({ source, clause }: Pick<Citation, "source" | "clause">): string | null {
  if (source === "NRCoT" && Object.hasOwn(WELSH_NRCOT_CLAUSES, clause)) {
    return WELSH_NRCOT_CLAUSES[clause as NrcotClause];
  }
  if (source === "operator-delay-repay-scheme" && clause === OPERATOR_DELAY_REPAY.clause) {
    return WELSH_OPERATOR_DELAY_REPAY;
  }
  if (source === "railcard-terms" && clause === RAILCARD_MINIMUM_FARE_TERMS.clause) {
    return WELSH_RAILCARD_MINIMUM_FARE_TERMS;
  }
  return null;
}

/** Returns `citation` with its summary localised for `locale` when a translation exists. */
export function localiseCitation(citation: Citation, locale: PolicyLocale): Citation {
  if (locale === "en-GB") return citation;
  const welsh = welshCitationSummary(citation);
  return welsh === null ? citation : { ...citation, summary: welsh };
}
