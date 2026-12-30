/** Page titles, descriptions and link-preview tags, shared by the root document and every route. */

export const SITE_ORIGIN = "https://opengbr.sibylline.group";

const PREVIEW_IMAGE = `${SITE_ORIGIN}/og-image.png`;
const PREVIEW_IMAGE_ALT =
  "Open GBR. UK train tickets, with no booking fee. All 2,632 GB stations, £0-fee split ticketing and RSPS3001 test eTickets.";

export interface PageHead {
  readonly path: `/${string}`;
  readonly title: string;
  readonly description: string;
}

export const HOME_PAGE: PageHead = {
  path: "/",
  title: "Open GBR — UK train tickets, with no booking fee",
  description:
    "Search trains between any two Great Britain stations, split tickets for less with no booking fee, and get a test eTicket. An open-source demonstrator.",
};

/** Tags that are the same on every page. */
export const SITE_META = [
  { property: "og:type", content: "website" },
  { property: "og:site_name", content: "Open GBR" },
  { property: "og:locale", content: "en_GB" },
  { property: "og:image", content: PREVIEW_IMAGE },
  { property: "og:image:width", content: "1200" },
  { property: "og:image:height", content: "630" },
  { property: "og:image:type", content: "image/png" },
  { property: "og:image:alt", content: PREVIEW_IMAGE_ALT },
  { name: "twitter:card", content: "summary_large_image" },
  { name: "twitter:image", content: PREVIEW_IMAGE },
  { name: "twitter:image:alt", content: PREVIEW_IMAGE_ALT },
];

/**
 * The tags one page owns. The router lets a page's `meta` replace the root's but adds `links` up,
 * so the canonical link belongs here and never on the root.
 */
export function pageHead({ path, title, description }: PageHead) {
  const url = `${SITE_ORIGIN}${path}`;
  return {
    meta: [
      { title },
      { name: "description", content: description },
      { property: "og:title", content: title },
      { property: "og:description", content: description },
      { property: "og:url", content: url },
      { name: "twitter:title", content: title },
      { name: "twitter:description", content: description },
    ],
    links: [{ rel: "canonical", href: url }],
  };
}
