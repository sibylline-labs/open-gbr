/**
 * Open letter text, constituent MP email template builder, and client API calls for `/open-letter`.
 */
import type {
  MailtoRecordedResult,
  MpContact,
  MpEmailSentResult,
  OpenLetterSummary,
  SignedResult,
  VerificationConfirmed,
  VerificationPurpose,
  VerificationStarted,
  WithdrawnResult,
} from "../../../campaign/src/contract.ts";
import { callApi, postApi } from "./api.ts";

export type {
  MailtoRecordedResult,
  MpContact,
  MpEmailSentResult,
  OpenLetterSummary,
  SignedResult,
  VerificationConfirmed,
  VerificationPurpose,
  VerificationStarted,
  WithdrawnResult,
};

export interface OpenLetterAsk {
  readonly id: string;
  readonly heading: string;
  readonly body: string;
}

export const OPEN_LETTER_PARAGRAPHS: readonly string[] = [
  "In December 2026, DfT Operator Limited published tender DFTO 069/25 (Find a Tender notices 115137-2026 and 120045-2026) with an estimated ceiling of £670m ex-VAT (£804m inc-VAT) over five to ten years to build and operate Great British Railways’ online retail platform.",
  "We recognise that a national retail contract includes legitimate non-software costs: ten years of card acquiring across billions of pounds of rail fares, 24/7 passenger contact centres, and Passenger Assist operations. Even after accounting generously for card acquiring, multi-cloud failover, zero-RPO databases, and a dedicated 24/7 engineering and SRE team, over £500m of that ceiling remains unexplained.",
  "Software is no longer the bottleneck. Open GBR (opengbr.sibylline.group) is a live, MIT-licensed UK rail retail reference implementation already running in public across Great Britain’s 2,632 stations: official RSPS5045 fares, zero-booking-fee NRCoT Condition 19 split-ticketing, live National Rail trains and signalling, automatic Delay Repay calculation, FOIA-spec RSPS3001 Aztec / PDF / Apple Wallet / Google Wallet test eTickets, bilingual English/Welsh WCAG 2.2 AA accessibility, and adversarial testing across 1,000 simulated crash and retry schedules.",
  "Before taxpayers are locked into a decade-long proprietary mega-contract, we call on the Department for Transport, DfT Operator Limited, and Parliament to act on three straightforward principles:",
];

export const OPEN_LETTER_ASKS: readonly OpenLetterAsk[] = [
  {
    id: "unbundle",
    heading: "1. Unbundle software delivery from payment acquiring and call centres",
    body: "Procure card acquiring (via CCS RM6325 / Open Banking Pay by Bank), contact centres, and software engineering transparently as separate lots so £500m+ of software and integrator margin cannot hide inside a single £804m managed-service ceiling.",
  },
  {
    id: "public-code",
    heading: "2. Mandate “public money, public code” for GBR retail software",
    body: "Any taxpayer-funded national rail retail website, API gateway, fares engine, and ticketing layer should be published under an open-source licence so taxpayers own what they pay for, independent engineers can audit fare calculations, and Great Britain never pays twice for vendor lock-in.",
  },
  {
    id: "open-access",
    heading: "3. Modernise RDG/RSP accreditation and open industry APIs",
    body: "Replace opaque, multi-year accreditation gates around RARS2 seat availability, RSP barcode signing keys, and LENNON settlement with transparent, affordable, conformance-tested access so zero-booking-fee public and independent rail retail can flourish.",
  },
];

export const DEFAULT_MP_SUBJECT =
  "DFTO 069/25 (£804m Great British Railways retail tender) — open-source evidence from a constituent";

export interface MpTemplateInput {
  readonly mp: MpContact;
  readonly senderName: string;
  readonly postalAddress: string;
}

/** Builds a respectful, evidence-backed constituent letter ready to edit, copy, open in mailto:, or send directly. */
export function buildMpEmailTemplate({ mp, senderName, postalAddress }: MpTemplateInput): {
  readonly subject: string;
  readonly body: string;
} {
  const greetingName = mp.fullTitle ?? (mp.name ? `${mp.name} MP` : "Member of Parliament");
  const nameLine = senderName.trim() || "[Your full name]";
  const addressLine = postalAddress.trim()
    ? `${postalAddress.trim()}, ${mp.postcode}`
    : `[Your street address], ${mp.postcode}`;

  const body = [
    `Dear ${greetingName},`,
    "",
    `I am writing to you as a constituent in ${mp.constituencyName} regarding DfT Operator Limited’s procurement DFTO 069/25 (Find a Tender notices 115137-2026 and 120045-2026), which budgets up to £670m ex-VAT (£804m inc-VAT) over 5–10 years for Great British Railways’ online retail platform.`,
    "",
    "To be fair, part of that ceiling pays for ten years of card acquiring and 24/7 passenger contact centres. However, an open, primary-source cost breakdown shows that national-scale multi-cloud hosting, zero-RPO databases, and a dedicated 24/7 SRE and engineering team cost roughly £22m–£33m over ten years — leaving more than £500m of the £804m ceiling unexplained.",
    "",
    "This is not theoretical. Engineers have already published a working, MIT-licensed open-source reference implementation called Open GBR at https://opengbr.sibylline.group (itemised cost breakdown at https://opengbr.sibylline.group/cost-of-ownership). It already covers all 2,632 Great Britain stations, automatic £0-booking-fee split-ticketing, live train tracking, Delay Repay calculations, bilingual English/Welsh WCAG 2.2 AA accessibility, and official-format RSPS3001 test eTickets.",
    "",
    "As my representative, would you please write to the Secretary of State for Transport and DfT Operator Limited to ask:",
    "",
    "1. Why software engineering is bundled with card acquiring and call centres inside a single £804m contract rather than competitively unbundled?",
    "2. Whether GBR’s taxpayer-funded retail software will be released as open source (“public money, public code”) to prevent another decade of proprietary vendor lock-in?",
    "3. What steps DfT will take to open RDG/RSP ticketing accreditation (RARS2, RSP signing keys, LENNON) so Britain’s railway benefits from transparent, zero-booking-fee ticketing?",
    "",
    "Thank you for your time. I would be grateful if you could share any response you receive from the Department for Transport.",
    "",
    "Yours sincerely,",
    nameLine,
    addressLine,
  ].join("\n");

  return { subject: DEFAULT_MP_SUBJECT, body };
}

/** Builds a standards-compliant `mailto:` URI (capped cleanly for mail clients that truncate very long URLs). */
export function buildMailtoHref({
  to,
  subject,
  body,
}: {
  readonly to: string;
  readonly subject: string;
  readonly body: string;
}): string {
  const params = new URLSearchParams();
  params.set("subject", subject);
  params.set("body", body);
  // URLSearchParams encodes spaces as `+`; RFC 6068 mailto URIs expect `%20` for universal mail-client compatibility.
  return `mailto:${encodeURIComponent(to)}?${params.toString().replaceAll("+", "%20")}`;
}

export async function fetchOpenLetter(params: {
  readonly q?: string;
  readonly limit?: number;
  readonly offset?: number;
} = {}): Promise<OpenLetterSummary> {
  const qs = new URLSearchParams();
  if (params.q && params.q.trim() !== "") qs.set("q", params.q.trim());
  if (params.limit !== undefined) qs.set("limit", String(params.limit));
  if (params.offset !== undefined) qs.set("offset", String(params.offset));
  const suffix = qs.toString() ? `?${qs.toString()}` : "";
  const { data } = await callApi<OpenLetterSummary>(`/api/open-letter${suffix}`);
  return data;
}

export async function lookupMp(postcode: string): Promise<MpContact> {
  const { data } = await callApi<MpContact>(`/api/open-letter/mp?postcode=${encodeURIComponent(postcode)}`);
  return data;
}

export async function startEmailVerification(
  email: string,
  purpose: VerificationPurpose,
): Promise<VerificationStarted> {
  const { data } = await postApi<VerificationStarted>("/api/open-letter/verify/start", { email, purpose });
  return data;
}

export async function confirmEmailVerification(
  email: string,
  code: string,
  purpose: VerificationPurpose,
  attempt: string,
): Promise<VerificationConfirmed> {
  const { data } = await postApi<VerificationConfirmed>("/api/open-letter/verify/confirm", {
    email,
    code,
    purpose,
    attempt,
  });
  return data;
}

export async function signOpenLetter(payload: {
  readonly token: string;
  readonly displayName: string;
  readonly roleOrOrg?: string;
  readonly postcode?: string;
  readonly constituencyId?: number;
  readonly constituencyName?: string;
  readonly mpName?: string;
}): Promise<SignedResult> {
  const { data } = await postApi<SignedResult>("/api/open-letter/sign", payload);
  return data;
}

export async function sendDirectMpLetter(payload: {
  readonly token: string;
  readonly postcode: string;
  readonly senderName: string;
  readonly postalAddress: string;
  readonly subject: string;
  readonly body: string;
}): Promise<MpEmailSentResult> {
  const { data } = await postApi<MpEmailSentResult>("/api/open-letter/mp-email", payload);
  return data;
}

export async function recordMailtoOpened(postcode: string): Promise<MailtoRecordedResult> {
  const { data } = await postApi<MailtoRecordedResult>("/api/open-letter/mailto", { postcode });
  return data;
}

export async function withdrawOpenLetterSignature(token: string): Promise<WithdrawnResult> {
  const { data } = await postApi<WithdrawnResult>("/api/open-letter/withdraw", { token });
  return data;
}
