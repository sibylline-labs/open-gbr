/** The travel conditions in the reader's language. English is rail-core's own summary of each clause, and never the published text. */
import { type Citation, NRCOT_CLAUSES } from "@open-gbr/rail-core";
import type { Locale } from "./i18n.ts";

type Clause = keyof typeof NRCOT_CLAUSES;

const WELSH: Readonly<Record<Clause, string>> = {
  "6.1": "Rhaid cael tocyn dilys cyn mynd ar y trên, oni bai na ellid prynu un yn yr orsaf, bod hysbysiad neu aelod o staff wedi caniatáu hynny, neu nad oedd y cyfleusterau tocynnau yn hygyrch i chi.",
  "8.2": "Gall fod gan Gerdyn Rheilffordd ei gyfyngiadau ei hun, sy’n berthnasol i docynnau a brynwyd gydag ef.",
  "8.4": "Mae tocyn Cerdyn Rheilffordd heb y Cerdyn yn cael ei drin fel bod heb docyn dilys.",
  "8.5": "Os gwnaethoch anghofio’r Cerdyn Rheilffordd, mae’r gweithredwr yn ad-dalu’r pris ychwanegol neu’r Tocyn Cosb, unwaith mewn 12 mis.",
  "9.2": "Heb docyn dilys gellir codi’r pris sengl llawn neu Docyn Cosb arnoch, neu eich riportio i’w herlyn.",
  "9.4": "Os yw cysylltiad sy’n hwyr neu wedi’i ganslo yn gwneud i chi golli’r trên a archebwyd, cewch ddal yr un nesaf gan weithredwr eich tocyn.",
  "9.5": "Os defnyddiwch docyn â chyfyngiad amser (fel Allfrig) ar yr adeg anghywir, rydych yn talu’r gwahaniaeth hyd at y pris dilys rhataf. Mae tocyn Ymlaen Llaw ar y trên anghywir yn cyfrif fel dim tocyn.",
  "10.1": "Gellir codi Tocyn Cosb lle mae hysbysiadau rhybudd i’w gweld.",
  "11.2": "Os yw oedi’n peri i’ch tocyn ddod i ben ar ganol taith, cewch orffen y daith o hyd.",
  "13.1": "Heb lwybr na gweithredwr wedi’i nodi, mae tocyn yn ddilys ar drenau uniongyrchol ac ar deithiau y mae cynlluniwr teithiau yn eu dangos ar ei gyfer, yn amodol ar gyfyngiadau amser.",
  "14.1": "Ni chaniateir cyfuno rhai tocynnau â thocynnau eraill; mae eu telerau’n dweud hynny.",
  "14.2": "Gellir cyfuno tocynnau os yw eich trenau’n galw yn yr orsaf lle rydych yn newid o un tocyn i’r nesaf.",
  "14.3": "Gyda Thocyn Tymor, Parth neu docyn ardal arall, nid oes rhaid i’r trên alw lle mae’r tocyn hwnnw’n gorffen a’r llall yn dechrau.",
  "14.4": "Mae hollti lle mae’r trên yn codi teithwyr yn unig yn annilysu’r tocyn i’r orsaf honno; lle mae’n gollwng teithwyr yn unig, y tocyn ohoni.",
  "21.1": "Mae teithwyr anabl ac eraill sydd angen cymorth ychwanegol yn ei gael ar gais, heb gost ychwanegol.",
  "21.2": "Argymhellir trefnu ymlaen llaw (mae rhai gweithredwyr yn gofyn am hyd at 2 awr), ond bydd staff yn helpu o hyd os nad ydych wedi trefnu.",
  "28.2": "Os yw tarfu’n eich atal rhag cwblhau’ch taith, mae gweithredwyr yn darparu ffordd arall lle bo’n rhesymol bosibl, neu lety dros nos os oes angen.",
  "28.3": "Os caiff eich trên ei ganslo, fel arfer cewch deithio ar hyd at ddau drên cyn neu ar ei ôl gyda’r un gweithredwr, neu hawlio ad-daliad llawn.",
  "28.4": "Os yw’ch trên yn debygol o fod dros 60 munud yn hwyr, cewch deithio ar ddyddiad diweddarach, dan gyfyngiadau tebyg.",
  "29.1": "Gall y gwerthwr ad-dalu tocyn heb ei ddefnyddio, oni bai bod ei delerau’n dweud yn wahanol, os gwnewch gais cyn iddo ddod yn ddilys.",
  "29.2": "Gall ad-daliad o’ch dewis chi gynnwys tâl gweinyddu o hyd at £5 y tocyn.",
  "30.1": "Os caiff eich trên ei ganslo, ei ohirio neu ei aildrefnu ac nad ydych yn teithio, neu os trowch yn ôl i’r man cychwyn, cewch ad-daliad llawn heb ffi. Mae Tocynnau Tymor yn wahanol.",
  "30.2": "Hawliwch ad-daliad oherwydd tarfu o fewn 28 diwrnod i’r dyddiad teithio a fwriadwyd.",
  "32.1": "Mae iawndal yn ddyledus am oedi o 60 munud neu fwy, beth bynnag yw’r achos, wedi’i fesur wrth gyrraedd pen eich taith.",
  "33.1": "Hawliwch iawndal am oedi o fewn 28 diwrnod i gwblhau’r daith.",
  "33.3": "Ar 60 munud neu fwy, y lleiafswm yw 50% o bris y tocyn sengl neu o ran hwyr tocyn dwyffordd.",
};

/** What a passenger most often needs with no signal. */
export const OFFLINE_CLAUSES: readonly Citation[] = (["28.3", "9.5", "14.2", "32.1", "30.1", "21.2"] as const).map(
  (clause) => NRCOT_CLAUSES[clause],
);

/** A clause's summary, and the language it is in: a citation with no Welsh is shown in English. */
export function summaryOf({ source, clause, summary }: Citation, locale: Locale): { readonly text: string; readonly lang: Locale } {
  const welsh = locale === "cy-GB" && source === "NRCoT" && Object.hasOwn(WELSH, clause) ? WELSH[clause as Clause] : null;
  return welsh === null ? { text: summary, lang: "en-GB" } : { text: welsh, lang: locale };
}
