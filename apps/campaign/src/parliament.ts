/**
 * UK Parliament Members API client (`clients.parliament` in `pragma.ts`).
 *
 * Uses the public, zero-key Open Parliament Licence v3.0 API at `members-api.parliament.uk`
 * to resolve a UK postcode to its constituency, current sitting MP, and official parliamentary contact details.
 *
 * Invariant: direct emails are only ever permitted to an `@parliament.uk` address returned by this API.
 */
import { Effect } from "effect";
import { CampaignCodes, type MpContact, type UkPostcode } from "./contract.ts";
import { errorName, log } from "./log.ts";

const DEFAULT_BASE = "https://members-api.parliament.uk";
const TIMEOUT_MS = 8_000;
const PARLIAMENT_EMAIL_RE = /^[^\s@"<>,;:]+@parliament\.uk$/i;
const CACHE_TTL_MS = 6 * 60 * 60 * 1000;
const CACHE_MAX = 512;

export interface ParliamentFetcher {
  (input: string | URL, init?: RequestInit): Promise<Response>;
}

interface CacheEntry {
  readonly contact: MpContact;
  readonly expiresAt: number;
}

const cache = new Map<string, CacheEntry>();

export function clearParliamentCache(): void {
  cache.clear();
}

export function isOfficialParliamentEmail(email: string | null): email is string {
  return email !== null && PARLIAMENT_EMAIL_RE.test(email.trim());
}

interface ConstituencySearchResponse {
  readonly items?: readonly {
    readonly value?: {
      readonly id?: number;
      readonly name?: string;
      readonly currentRepresentation?: {
        readonly member?: {
          readonly value?: {
            readonly id?: number;
            readonly nameDisplayAs?: string;
            readonly nameFullTitle?: string;
            readonly latestParty?: {
              readonly name?: string;
              readonly abbreviation?: string;
            };
          };
        };
      } | null;
    };
  }[];
}

interface MemberContactResponse {
  readonly value?: readonly {
    readonly type?: string;
    readonly typeId?: number;
    readonly isPreferred?: boolean;
    readonly line1?: string | null;
    readonly line2?: string | null;
    readonly line3?: string | null;
    readonly postcode?: string | null;
    readonly phone?: string | null;
    readonly email?: string | null;
  }[];
}

function pickParliamentaryContact(contacts: MemberContactResponse["value"]): {
  readonly email: string | null;
  readonly phone: string | null;
  readonly address: string;
} {
  const entries = contacts ?? [];
  const parliamentary = entries.find((entry) => entry.typeId === 1) ?? entries[0];
  const emailCandidates = [
    entries.find((entry) => entry.typeId === 1 && typeof entry.email === "string" && entry.email.trim() !== "")?.email,
    entries.find((entry) => entry.isPreferred && typeof entry.email === "string" && entry.email.trim() !== "")?.email,
    entries.find((entry) => entry.typeId === 4 && typeof entry.email === "string" && entry.email.trim() !== "")?.email,
    entries.find((entry) => typeof entry.email === "string" && entry.email.trim() !== "")?.email,
  ];
  const rawEmail = emailCandidates.find((value): value is string => typeof value === "string")?.trim() ?? null;
  const email = rawEmail !== null && rawEmail.includes("@") ? rawEmail.toLowerCase() : null;
  const phone = parliamentary?.phone?.trim() || null;
  const addressParts = [parliamentary?.line1, parliamentary?.line2, parliamentary?.line3, parliamentary?.postcode]
    .map((part) => part?.trim())
    .filter((part): part is string => Boolean(part));
  const address = addressParts.length > 0 ? addressParts.join(", ") : "House of Commons, London, SW1A 0AA";
  return { email, phone, address };
}

function fetchJson<T>(fetcher: ParliamentFetcher, url: string) {
  return Effect.tryPromise({
    try: async () => {
      const res = await fetcher(url, {
        headers: {
          accept: "application/json",
          "user-agent": "Open-GBR/1.0 (+https://opengbr.sibylline.group/open-letter)",
        },
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      if (!res.ok) {
        throw new Error(`HTTP ${res.status}`);
      }
      return (await res.json()) as T;
    },
    catch: errorName,
  });
}

export function lookupMpByPostcode(
  postcode: UkPostcode,
  options: {
    readonly baseUrl?: string;
    readonly fetcher?: ParliamentFetcher;
    readonly now?: number;
  } = {},
): Effect.Effect<MpContact, ReturnType<typeof CampaignCodes.make>> {
  const now = options.now ?? Date.now();
  const cached = cache.get(postcode);
  if (cached && cached.expiresAt > now) {
    return Effect.succeed(cached.contact);
  }

  const base = (options.baseUrl?.trim() || DEFAULT_BASE).replace(/\/+$/, "");
  const fetcher: ParliamentFetcher = options.fetcher ?? ((input, init) => fetch(input, init));

  return Effect.gen(function* () {
    const searchUrl = `${base}/api/Location/Constituency/Search?searchText=${encodeURIComponent(postcode)}&take=1`;
    const search = yield* fetchJson<ConstituencySearchResponse>(fetcher, searchUrl).pipe(
      Effect.catch((err) =>
        Effect.andThen(
          log.error("campaign.parliament_failed", { stage: "search", error_name: err }),
          Effect.fail(CampaignCodes.make("parliament_unreachable")),
        ),
      ),
    );

    const constituency = search.items?.[0]?.value;
    if (!constituency || typeof constituency.id !== "number" || typeof constituency.name !== "string") {
      return yield* CampaignCodes.make("unknown_postcode");
    }

    const member = constituency.currentRepresentation?.member?.value;
    if (!member || typeof member.id !== "number" || typeof member.nameDisplayAs !== "string") {
      const vacantContact: MpContact = {
        postcode,
        constituencyId: constituency.id,
        constituencyName: constituency.name,
        vacant: true,
        memberId: null,
        name: null,
        fullTitle: null,
        party: null,
        partyAbbreviation: null,
        email: null,
        phone: null,
        parliamentaryAddress: "House of Commons, London, SW1A 0AA",
        parliamentUrl: null,
      };
      return vacantContact;
    }

    const contactUrl = `${base}/api/Members/${member.id}/Contact`;
    const contactResponse = yield* fetchJson<MemberContactResponse>(fetcher, contactUrl).pipe(
      Effect.catch((err) =>
        Effect.andThen(
          log.error("campaign.parliament_failed", { stage: "contact", error_name: err }),
          Effect.fail(CampaignCodes.make("parliament_unreachable")),
        ),
      ),
    );

    const details = pickParliamentaryContact(contactResponse.value);
    const result: MpContact = {
      postcode,
      constituencyId: constituency.id,
      constituencyName: constituency.name,
      vacant: false,
      memberId: member.id,
      name: member.nameDisplayAs,
      fullTitle: member.nameFullTitle ?? `${member.nameDisplayAs} MP`,
      party: member.latestParty?.name ?? null,
      partyAbbreviation: member.latestParty?.abbreviation ?? null,
      email: details.email,
      phone: details.phone,
      parliamentaryAddress: details.address,
      parliamentUrl: `https://members.parliament.uk/member/${member.id}/contact`,
    };

    if (cache.size >= CACHE_MAX) {
      const oldest = cache.keys().next().value;
      if (oldest !== undefined) cache.delete(oldest);
    }
    cache.set(postcode, { contact: result, expiresAt: now + CACHE_TTL_MS });
    return result;
  });
}
