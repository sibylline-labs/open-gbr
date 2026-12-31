import type { Locale } from "./i18n.ts";

export interface Copy {
  readonly en: string;
  readonly cy: string;
}

export const pick = (locale: Locale, copy: Copy): string => (locale === "cy-GB" ? copy.cy : copy.en);

export type TcoPosture = "standard" | "gold";

export interface PostureSummary {
  readonly id: TcoPosture;
  readonly label: Copy;
  readonly badge: Copy;
  readonly annualUsd: string;
  readonly annualGbp: string;
  readonly tenYearGbp: string;
  readonly allInTenYearGbp: string;
  readonly ceilingShare: string;
  readonly rpoRto: Copy;
  readonly summary: Copy;
}

export const TCO_POSTURES: Readonly<Record<TcoPosture, PostureSummary>> = {
  standard: {
    id: "standard",
    label: { en: "Multi-Cloud Prod", cy: "Aml-Gwmwl Cynhyrchu" },
    badge: { en: "99.99% effective · Multi-AZ RPO=0", cy: "99.99% effeithiol · Aml-AZ RPO=0" },
    annualUsd: "$400k \u2013 $655k / yr",
    annualGbp: "\u00a3315k \u2013 \u00a3520k / yr",
    tenYearGbp: "\u00a33.2m\u2013\u00a35.2m",
    allInTenYearGbp: "\u00a321m\u2013\u00a332m",
    ceilingShare: "0.4%\u20130.6%",
    rpoRto: {
      en: "Zero RPO within region (3-AZ HA); seconds RPO / ~60s DNS failover to GCP London & NL.",
      cy: "Sero RPO o fewn rhanbarth (3-AZ HA); eiliadau RPO / ~60e fethiant DNS i GCP Llundain a\u2019r Iseldiroedd.",
    },
    summary: {
      en: "Cloudflare Enterprise primary edge + PlanetScale Metal NVMe 3-AZ HA + warm GCP Cloud Run fallback across europe-west2 & europe-west4 + non-Cloudflare DNS failover.",
      cy: "Ymyl sylfaenol Cloudflare Enterprise + PlanetScale Metal NVMe 3-AZ HA + copi wrth gefn cynnes GCP Cloud Run ar draws europe-west2 ac europe-west4 + fethiant DNS annibynnol.",
    },
  },
  gold: {
    id: "gold",
    label: { en: "Gold-Plated Zero-RPO", cy: "Sero-RPO Llawn" },
    badge: { en: "99.999% SLA · Cross-Region RPO=0", cy: "SLA 99.999% · Traws-Ranbarth RPO=0" },
    annualUsd: "$435k \u2013 $725k / yr",
    annualGbp: "\u00a3345k \u2013 \u00a3575k / yr",
    tenYearGbp: "\u00a33.5m\u2013\u00a35.8m",
    allInTenYearGbp: "\u00a322m\u2013\u00a333m",
    ceilingShare: "0.4%\u20130.7%",
    rpoRto: {
      en: "Literal cross-region RPO=0 via Cloud Spanner Enterprise Plus Multi-Region (eur7, 5-replica Paxos) + live 5\u201310% active GCP canary.",
      cy: "RPO=0 traws-ranbarth llythrennol drwy Cloud Spanner Enterprise Plus Aml-Ranbarth (eur7, 5 copi Paxos) + 5\u201310% canari byw GCP.",
    },
    summary: {
      en: "Adds Cloud Spanner Enterprise Plus Multi-Region (3 nodes on 3-yr CUD), Cloud Armor Enterprise Annual, and live 5\u201310% GCP canary traffic so failover is proven every second.",
      cy: "Yn ychwanegu Cloud Spanner Enterprise Plus Aml-Ranbarth (3 nod ar gontract 3 blynedd), Cloud Armor Enterprise Blynyddol, a 5\u201310% o draffig canari byw GCP fel bod fethiant yn cael ei brofi bob eiliad.",
    },
  },
};

export interface ChecklistRow {
  readonly id: string;
  readonly demand: Copy;
  readonly stack: Copy;
  readonly standardUsd: string;
  readonly goldUsd: string;
  readonly note: Copy;
}

export const CHECKLIST_ROWS: readonly ChecklistRow[] = [
  {
    id: "waf",
    demand: { en: "1. Gov-level WAF & DDoS", cy: "1. WAF a DDoS lefel llywodraeth" },
    stack: {
      en: "Cloudflare Enterprise WAF + Bot Mgmt + API Shield + PCI 4.0 + GCP Cloud Armor Enterprise on fallback",
      cy: "Cloudflare Enterprise WAF + Rheoli Botiau + API Shield + PCI 4.0 + GCP Cloud Armor Enterprise wrth gefn",
    },
    standardUsd: "In CF Ent + $2.4k",
    goldUsd: "In CF Ent + $36k",
    note: {
      en: "Same edge WAF family used across GOV.UK; Cloud Armor Enterprise Paygo ($200/mo) or Annual ($3k/mo for 100 resources) protects GCP fallback.",
      cy: "Yr un teulu WAF ymyl a ddefnyddir ar GOV.UK; Cloud Armor Enterprise Paygo ($200/mis) neu Flynyddol ($3k/mis am 100 adnodd) yn amddiffyn GCP.",
    },
  },
  {
    id: "cdn",
    demand: { en: "2. CDN for 300M req/day", cy: "2. CDN ar gyfer 300M cais/dydd" },
    stack: {
      en: "Cloudflare Enterprise Core (CDN, DNS, DDoS, Workers, DOs, R2, Queues, Logpush, 330+ PoPs, $0 egress)",
      cy: "Craidd Cloudflare Enterprise (CDN, DNS, DDoS, Workers, DOs, R2, Queues, Logpush, 330+ PoP, $0 allforio)",
    },
    standardUsd: "$180k \u2013 $300k",
    goldUsd: "$180k \u2013 $300k",
    note: {
      en: "300M req/day is 9B/mo (~3,500 RPS average). Workers & R2 carry zero bandwidth egress tax.",
      cy: "Mae 300M cais/dydd yn 9B/mis (~3,500 cais/eiliad ar gyfartaledd). Dim treth allforio data ar Workers nac R2.",
    },
  },
  {
    id: "dr",
    demand: { en: "3. Geo-diverse DR / BCP env", cy: "3. Amgylchedd DR / BCP aml-ranbarth" },
    stack: {
      en: "GCP Cloud Run in europe-west2 (London) + europe-west4 (NL) + GCS dual-region mirror",
      cy: "GCP Cloud Run yn europe-west2 (Llundain) + europe-west4 (Iseldiroedd) + drych GCS deuranbarth",
    },
    standardUsd: "$5k \u2013 $15k",
    goldUsd: "$35k \u2013 $75k",
    note: {
      en: "20 warm standby instances scale to 1,000+ in seconds; Gold runs 5\u201310% live canary traffic continuously so DR is never untested.",
      cy: "20 enghraifft wrth gefn gynnes yn graddio i 1,000+ mewn eiliadau; mae Sero-RPO yn rhedeg 5\u201310% o draffig canari byw yn barhaus.",
    },
  },
  {
    id: "pitr",
    demand: { en: "4. PITR for full data footprint", cy: "4. PITR ar gyfer yr holl ddata" },
    stack: {
      en: "DO SQLite 30-day continuous PITR ($0) + PlanetScale WAL PITR (2\u00d7 disk included) + Spanner 7-day PITR",
      cy: "DO SQLite PITR 30 diwrnod ($0) + PlanetScale WAL PITR (2\u00d7 disg cynwysedig) + Spanner PITR 7 diwrnod",
    },
    standardUsd: "$3k \u2013 $8k",
    goldUsd: "$3k \u2013 $8k",
    note: {
      en: "Extra backup retention on PlanetScale is $0.023/GB-mo (10 TB of compressed backups = $230/mo).",
      cy: "Mae storfa copi wrth gefn ychwanegol ar PlanetScale yn $0.023/GB-mis (10 TB = $230/mis).",
    },
  },
  {
    id: "zero-rpo",
    demand: { en: "5. Zero RPO & RTO storage", cy: "5. Storfa sero RPO a RTO" },
    stack: {
      en: "Multi-AZ zero-RPO (PlanetScale 3-AZ HA + DOs) or Cloud Spanner Ent Plus Multi-Region (eur7, 3 nodes, 3-yr CUD)",
      cy: "Aml-AZ sero-RPO (PlanetScale 3-AZ HA + DOs) neu Cloud Spanner Ent Plus Aml-Ranbarth (eur7, 3 nod, CUD 3 blynedd)",
    },
    standardUsd: "Included in #6",
    goldUsd: "$70k \u2013 $110k",
    note: {
      en: "3 Spanner Enterprise Plus multi-region nodes handle ~6,000 write TPS, 30,000 read QPS & 30 TiB with 99.999% SLA (5.26 min/yr max).",
      cy: "Mae 3 nod aml-ranbarth Spanner Enterprise Plus yn trin ~6,000 TPS ysgrifennu, 30,000 QPS darllen a 30 TiB gyda SLA 99.999%.",
    },
  },
  {
    id: "iops",
    demand: { en: "6. Tiered storage w/ guaranteed IOPS", cy: "6. Storfa haenog gydag IOPS gwarantedig" },
    stack: {
      en: "Hot: PlanetScale Metal M-640 local NVMe (40k+ IOPS, unlimited I/O) \u00b7 Cold: R2 + GCS Archive (20 TB)",
      cy: "Poeth: PlanetScale Metal M-640 NVMe lleol (40k+ IOPS, I/O diderfyn) \u00b7 Oer: R2 + Archif GCS (20 TB)",
    },
    standardUsd: "$40k",
    goldUsd: "$40k",
    note: {
      en: "Metal M-640 (3-node HA, 8 vCPU, 64 GB, 1.8 TB NVMe) = $3,002/mo. 10-year LENNON archive on R2 ($0.0185/GB) + GCS Archive ($0.0012/GB) = ~$4k/yr.",
      cy: "Metal M-640 (3 nod HA, 8 vCPU, 64 GB, 1.8 TB NVMe) = $3,002/mis. Archif LENNON 10 mlynedd ar R2 + Archif GCS = ~$4k/flwyddyn.",
    },
  },
  {
    id: "kv",
    demand: { en: "7. KV system for cache", cy: "7. System KV ar gyfer storfa dros dro" },
    stack: {
      en: "Cloudflare Edge Cache API ($0) + Workers KV + GCP Memorystore Valkey HA (fallback)",
      cy: "Cloudflare Edge Cache API ($0) + Workers KV + GCP Memorystore Valkey HA (wrth gefn)",
    },
    standardUsd: "$7k \u2013 $10k",
    goldUsd: "$7k \u2013 $10k",
    note: {
      en: "500M KV reads/mo = ~$250/mo; Memorystore Valkey HA across London & Europe = ~$350/mo. Avoid KV as a hard dependency during GCP outages.",
      cy: "500M darlleniad KV/mis = ~$250/mis; Memorystore Valkey HA yn Llundain ac Ewrop = ~$350/mis.",
    },
  },
  {
    id: "lb-dns",
    demand: { en: "8. Load balancers & independent DNS", cy: "8. Cydbwyso llwyth a DNS annibynnol" },
    stack: {
      en: "Route 53 / NS1 secondary DNS (outside CF) + CF Global Anycast LB + GCP Global External ALB",
      cy: "DNS eilaidd Route 53 / NS1 (tu allan i CF) + CF Global Anycast LB + GCP Global External ALB",
    },
    standardUsd: "$21k \u2013 $37k",
    goldUsd: "$21k \u2013 $37k",
    note: {
      en: "Non-Cloudflare health-checked DNS (~2\u20133B queries/mo) ensures a CF control-plane fault cannot trap failover to GCP.",
      cy: "Mae DNS annibynnol (~2\u20133B ymholiad/mis) yn sicrhau na all nam Cloudflare rwystro fethiant i GCP.",
    },
  },
  {
    id: "envs",
    demand: { en: "9. Dev / test / staging envs", cy: "9. Amgylcheddau datblygu / prawf / llwyfannu" },
    stack: {
      en: "Scale-to-zero CF preview Workers + Cloud Run staging + PlanetScale Metal M-160 staging + dev branches",
      cy: "Workers rhagolwg CF graddio-i-sero + llwyfannu Cloud Run + PlanetScale Metal M-160 + canghennau datblygu",
    },
    standardUsd: "$18k \u2013 $30k",
    goldUsd: "$18k \u2013 $30k",
    note: {
      en: "Serverless non-prod costs near $0 when idle instead of mirroring 24/7 idle K8s clusters across 4 environments.",
      cy: "Mae amgylcheddau di-weinydd yn costio bron dim pan maent yn segur, yn hytrach na chlystyrau K8s segur 24/7.",
    },
  },
  {
    id: "blue-green",
    demand: { en: "10. Blue / green RDBMS", cy: "10. RDBMS glas / gwyrdd" },
    stack: {
      en: "PlanetScale Vitess Deploy Requests (VReplication shadow cutover/revert) + cross-region M-320RR replica",
      cy: "Ceisiadau Gosod PlanetScale Vitess (newid/dychwelyd cysgodol VReplication) + copi M-320RR traws-ranbarth",
    },
    standardUsd: "$8k \u2013 $18k",
    goldUsd: "$8k \u2013 $18k",
    note: {
      en: "Online non-blocking schema migrations and instant cutover/revert are built into Vitess and Spanner at $0 licence tax.",
      cy: "Mae mudo sgema di-flocio a newid/dychwelyd ar unwaith wedi\u2019u cynnwys yn Vitess a Spanner am $0 treth drwydded.",
    },
  },
  {
    id: "sec-obs",
    demand: { en: "+ Observability, SIEM, KMS & Audits", cy: "+ Arsylwadwyedd, SIEM, KMS ac Archwiliadau" },
    stack: {
      en: "CF Logpush \u2192 R2, OTel/Grafana/Logfire, PagerDuty, Cloud KMS/HSM, CREST pen-tests, PCI-DSS 4.0 QSA & ISO 27001",
      cy: "CF Logpush \u2192 R2, OTel/Grafana/Logfire, PagerDuty, Cloud KMS/HSM, profion CREST, PCI-DSS 4.0 QSA ac ISO 27001",
    },
    standardUsd: "$80k \u2013 $140k",
    goldUsd: "$80k \u2013 $140k",
    note: {
      en: "Included so nobody can claim security tooling, compliance audits, or HSM key management were omitted.",
      cy: "Cynwysedig fel na all neb honni bod offer diogelwch, archwiliadau cydymffurfiaeth neu reoli allweddi HSM wedi\u2019u hepgor.",
    },
  },
];

export interface ScaleTierRow {
  readonly tier: Copy;
  readonly shape: Copy;
  readonly readQps: string;
  readonly writeTps: string;
  readonly gbVolumeCost: string;
  readonly sustainedMaxNote: Copy;
}

export const SCALE_TIERS: readonly ScaleTierRow[] = [
  {
    tier: { en: "Today (reference repo)", cy: "Heddiw (storfa gyfeirio)" },
    shape: { en: "1 TisLedger DO shard, no PlanetScale", cy: "1 darn DO TisLedger, dim PlanetScale" },
    readQps: "100k+ RPS",
    writeTps: "~300 TPS",
    gbVolumeCost: "~£10k / yr",
    sustainedMaxNote: {
      en: "Hits 10 GB SQLite cap in weeks at national volume; built for zero-key reproducibility.",
      cy: "Yn cyrraedd terfyn 10 GB SQLite mewn wythnosau ar raddfa genedlaethol; wedi\u2019i adeiladu ar gyfer atgynhyrchu hawdd.",
    },
  },
  {
    tier: { en: "Tier 1 \u00b7 National GB Prod", cy: "Haen 1 \u00b7 Cynhyrchu GB" },
    shape: { en: "256 DO shards + 1\u00d7 PlanetScale Metal M-320 + R2 + 2 Queues", cy: "256 darn DO + 1\u00d7 PlanetScale Metal M-320 + R2 + 2 Giw" },
    readQps: "100k \u2013 500k+ RPS",
    writeTps: "5k \u2013 10k TPS",
    gbVolumeCost: "£25k \u2013 £35k list (£100k \u2013 £250k Ent)",
    sustainedMaxNote: {
      en: "10\u201320\u00d7 Britain\u2019s worst-ever ticketing spike (~500 TPS) for a rounding error.",
      cy: "10\u201320\u00d7 y pigyn tocynnau uchaf erioed ym Mhrydain (~500 TPS) am ffracsiwn bychan.",
    },
  },
  {
    tier: { en: "Tier 2 \u00b7 Burst Over-Provision", cy: "Haen 2 \u00b7 Gor-ddarparu Pigyn" },
    shape: { en: "1,000 DO shards + 16-shard Vitess Metal + 20 Queues", cy: "1,000 darn DO + 16 darn Vitess Metal + 20 Giw" },
    readQps: "1M+ RPS",
    writeTps: "80k \u2013 100k TPS",
    gbVolumeCost: "£200k list (£350k \u2013 £500k Ent)",
    sustainedMaxNote: {
      en: "Even sustaining 100k orders/sec 24/7 (3.15 trillion tickets/yr — 6,000\u00d7 UK rail) is ~£1.4m/yr direct to Metal (~£17m/yr via DOs).",
      cy: "Hyd yn oed cynnal 100k archeb/eiliad 24/7 (3.15 triliwn tocyn/flwyddyn) yw ~£1.4m/flwyddyn yn uniongyrchol i Metal.",
    },
  },
  {
    tier: { en: "Tier 3 \u00b7 Platform Ceiling", cy: "Haen 3 \u00b7 Terfyn Llwyfan" },
    shape: { en: "1,000+ DO shards + 40-shard Vitess Metal (1M QPS benchmark)", cy: "1,000+ darn DO + 40 darn Vitess Metal (meincnod 1M QPS)" },
    readQps: "1M \u2013 10M+ RPS",
    writeTps: "200k \u2013 300k TPS",
    gbVolumeCost: "~£475k / yr list",
    sustainedMaxNote: {
      en: "Sells a ticket to every person in Great Britain in under 4 minutes; RDG\u2019s RARS2 melts orders of magnitude earlier.",
      cy: "Yn gwerthu tocyn i bob person ym Mhrydain mewn llai na 4 munud; byddai RARS2 RDG yn dod i ben ymhell cyn hyn.",
    },
  },
];

export interface TenYearRow {
  readonly item: Copy;
  readonly annual: string;
  readonly tenYear: string;
  readonly basis: Copy;
  readonly tone?: "accent" | "warn" | "ink";
}

export const TEN_YEAR_STACKUP: readonly TenYearRow[] = [
  {
    item: { en: "Multi-cloud infra, failover, zero-RPO DB & PCI/ISO audits", cy: "Seilwaith aml-gwmwl, fethiant, cronfa sero-RPO ac archwiliadau" },
    annual: "£0.35m \u2013 £0.58m",
    tenYear: "£3.5m \u2013 £5.8m",
    basis: { en: "CF Enterprise + GCP active canary + Cloud Spanner Ent Plus / PlanetScale Metal + non-CF DNS", cy: "CF Enterprise + canari byw GCP + Cloud Spanner Ent Plus / PlanetScale Metal + DNS annibynnol" },
    tone: "accent",
  },
  {
    item: { en: "Senior engineering & 24/7 SRE team (12\u201318 heads)", cy: "T\u00eem peirianneg uwch a SRE 24/7 (12\u201318 o bobl)" },
    annual: "£1.8m \u2013 £2.7m",
    tenYear: "£18.0m \u2013 £27.0m",
    basis: { en: "£150k/head fully loaded UK cost (incl. NI, pension & on-call rota)", cy: "£150k y pen yn llawn (yn cynnwys YG, pensiwn a rota ar alwad)" },
    tone: "accent",
  },
  {
    item: { en: "Card acquiring at real CCS RM6325 Interchange++", cy: "Caffael cardiau ar CCS RM6325 Interchange++ go iawn" },
    annual: "£11.0m \u2013 £16.0m",
    tenYear: "£110.0m \u2013 £160.0m",
    basis: { en: "£3.5bn/yr GMV @ ~0.45% blended (0.2% UK debit cap / 0.3% credit cap; drops to ~£11m/yr w/ 30% Pay by Bank). Zero if GBR is Merchant of Record.", cy: "£3.5bn/flwyddyn ar ~0.45% cymysg (terfyn debyd 0.2% / credyd 0.3%; ~£11m/flwyddyn gyda 30% Talu drwy Fanc)." },
    tone: "ink",
  },
  {
    item: { en: "Combined Tech + 24/7 Team + Card Acquiring", cy: "Cyfanswm Technoleg + T\u00eem 24/7 + Caffael Cardiau" },
    annual: "£13.2m \u2013 £19.3m",
    tenYear: "£131.5m \u2013 £192.8m",
    basis: { en: "Even before stripping acquiring out onto GBR\u2019s own CCS merchant account.", cy: "Hyd yn oed cyn tynnu caffael cardiau allan i gyfrif masnachwr CCS GBR ei hun." },
    tone: "accent",
  },
  {
    item: { en: "DFTO 069/25 published ceiling (inc-VAT)", cy: "Terfyn cyhoeddedig DFTO 069/25 (gan gynnwys TAW)" },
    annual: "£80.4m",
    tenYear: "£804.0m",
    basis: { en: "£670m ex-VAT (£804m inc-VAT) over 10 years — leaving £500m\u2013£600m+ for call centres, legacy SI margin & bloat.", cy: "£670m heb TAW (£804m gyda TAW) dros 10 mlynedd — gan adael £500m\u2013£600m+ ar gyfer canolfannau galwadau a gwastraff." },
    tone: "warn",
  },
];

export interface BloatTax {
  readonly number: string;
  readonly title: Copy;
  readonly legacyCost: string;
  readonly modernCost: string;
  readonly explanation: Copy;
}

export const LEGACY_BLOAT_TAXES: readonly BloatTax[] = [
  {
    number: "TAX 01",
    title: { en: "The AWS / GCP Origin Egress Tax", cy: "Treth Allforio Tarddiad AWS / GCP" },
    legacyCost: "$460k \u2013 $650k / yr",
    modernCost: "$0 egress",
    explanation: {
      en: "300M requests/day \u00d7 50 KB = 450 TB/month. Direct cloud egress at $0.085\u2013$0.12/GB burns half a million a year in bandwidth alone. Cloudflare CDN + R2 egress is $0.",
      cy: "300M cais/dydd \u00d7 50 KB = 450 TB/mis. Mae allforio cwmwl uniongyrchol yn llosgi hanner miliwn y flwyddyn mewn lled band yn unig. Mae allforio Cloudflare CDN + R2 yn $0.",
    },
  },
  {
    number: "TAX 02",
    title: { en: "The 8\u00d7 Idle VM / K8s Tax", cy: "Treth 8\u00d7 VM / K8s Segur" },
    legacyCost: "95% idle compute",
    modernCost: "Scale-to-zero",
    explanation: {
      en: "Sizing always-on EC2/EKS clusters for 10\u00d7 storm peak 24/7 across 4 environments \u00d7 2 DR regions pays around the clock for empty metal. Workers & Cloud Run scale to zero in non-prod and standby.",
      cy: "Mae maint clwstwr EC2/EKS ar gyfer pigyn storm 10\u00d7 24/7 ar draws 4 amgylchedd \u00d7 2 ranbarth DR yn talu am galedwedd gwag. Mae Workers a Cloud Run yn graddio i sero.",
    },
  },
  {
    number: "TAX 03",
    title: { en: "Core-Licensed Legacy RDBMS Tax", cy: "Treth Trwydded Graidd RDBMS Etifeddol" },
    legacyCost: "$500k \u2013 $1M+ / yr",
    modernCost: "$0 licence fee",
    explanation: {
      en: "Oracle or SQL Server Enterprise licensed per vCPU across prod + HA standby + blue/green + DR + staging costs half a million before a single disk spins. PlanetScale Metal & Spanner carry zero core-licence tax.",
      cy: "Mae trwyddedu Oracle neu SQL Server fesul vCPU ar draws cynhyrchu, wrth gefn, glas/gwyrdd a DR yn costio hanner miliwn cyn unrhyw ddisg. Dim treth drwydded ar Metal na Spanner.",
    },
  },
  {
    number: "TAX 04",
    title: { en: "Per-Request WAF & Verbose Log Tax", cy: "Treth WAF Fesul Cais a Chofnodion Llaw" },
    legacyCost: "$500k \u2013 $1M / yr",
    modernCost: "Flat Ent + R2 logs",
    explanation: {
      en: "Legacy per-GB/per-request WAFs (Akamai/Imperva) plus Splunk ingesting verbose Java stack traces quietly double the bill. Flat Cloudflare Enterprise + Logpush to R2 caps both.",
      cy: "Mae WAFs etifeddol fesul cais a Splunk yn llyncu cofnodion Java yn dyblu\u2019r bil. Mae Cloudflare Enterprise fflat + Logpush i R2 yn capio\u2019r ddau.",
    },
  },
];

export interface SourceReceipt {
  readonly label: string;
  readonly href: string;
  readonly note: Copy;
}

export const TCO_SOURCES: readonly SourceReceipt[] = [
  {
    label: "ORR Rail Trends & Passenger Usage (FY 2024\u201325)",
    href: "https://www.gov.uk/government/statistics/rail-trends-2025/rail-trends-2025",
    note: { en: "1.73 billion GB rail journeys (1.49B ex-Elizabeth line).", cy: "1.73 biliwn o deithiau rheilffordd GB (1.49B heb linell Elizabeth)." },
  },
  {
    label: "UK Find a Tender \u2014 DFTO 069/25 (120045-2026)",
    href: "https://www.find-tender.service.gov.uk/Notice/120045-2026",
    note: { en: "£670m ex-VAT (£804m inc-VAT) over 5\u201310 years.", cy: "£670m heb TAW (£804m gyda TAW) dros 5\u201310 mlynedd." },
  },
  {
    label: "Cloudflare Workers, Durable Objects, R2 & Queues Pricing",
    href: "https://developers.cloudflare.com/workers/platform/pricing/",
    note: { en: "Published list rates & Durable Objects 10 GB SQLite GA limits.", cy: "Prisiau cyhoeddedig a therfynau 10 GB SQLite GA Durable Objects." },
  },
  {
    label: "PlanetScale Metal Pricing & 1M QPS Vitess Benchmark",
    href: "https://planetscale.com/benchmarks/vitess",
    note: { en: "Local NVMe Metal SKUs (M-160 to M-640), unlimited IOPS, 99.99%\u201399.999% SLA.", cy: "Modelau Metal NVMe lleol (M-160 i M-640), IOPS diderfyn, SLA 99.99%\u201399.999%." },
  },
  {
    label: "Google Cloud Run, Cloud Armor & Cloud Spanner Pricing",
    href: "https://cloud.google.com/spanner/pricing",
    note: { en: "europe-west2/europe-west4 Cloud Run, Cloud Armor Enterprise & Spanner Ent Plus Multi-Region.", cy: "Cloud Run europe-west2/europe-west4, Cloud Armor Enterprise a Spanner Ent Plus Aml-Ranbarth." },
  },
  {
    label: "Crown Commercial Service RM6325 & GOV.UK Pay Terms",
    href: "https://www.crowncommercial.gov.uk/agreements/RM6325",
    note: { en: "Public-sector Interchange++ acquiring & Subsidy Control Act 2022 rules on GOV.UK Pay.", cy: "Caffael Interchange++ sector cyhoeddus a rheolau Deddf Rheoli Cymorthdaliadau 2022 ar GOV.UK Pay." },
  },
];
