/** External documentation and repository links shared by the footer and the docs page. */

export interface ProjectLink {
  readonly href: string;
  readonly label: string;
}

export const REPO = "https://github.com/sibylline-labs/open-gbr";

export const STACK_LINKS: readonly ProjectLink[] = [
  { href: "https://docs.sibylline.group/hera/", label: "Hera SDK (Effect v4 LTS)" },
  { href: "https://docs.sibylline.group/pragma/", label: "Pragma 2.0 Architecture Gates" },
  { href: "https://docs.sibylline.group/mandate/", label: "Mandate Passkey Checkout" },
];

export const NOTICE_LINK: ProjectLink = {
  href: `${REPO}/blob/main/NOTICE.md`,
  label: "NOTICE.md \u2014 Six Real Walls",
};

export const API_LINK: ProjectLink = { href: `${REPO}/blob/main/docs/API.md`, label: "docs/API.md" };

export const REPO_LINKS: readonly ProjectLink[] = [
  { href: REPO, label: "GitHub Repository (MIT)" },
  NOTICE_LINK,
  API_LINK,
  { href: `${REPO}/blob/main/CONTRIBUTING.md`, label: "CONTRIBUTING.md" },
];
