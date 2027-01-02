import type { TranslationKey } from "./i18n.ts";

/** External documentation and repository links shared by the footer and the docs page. */

export interface ProjectLink {
  readonly href: string;
  readonly label: string;
  readonly labelKey: TranslationKey;
}

export const REPO = "https://github.com/sibylline-labs/open-gbr";

export const STACK_LINKS: readonly ProjectLink[] = [
  { href: "https://docs.sibylline.group/hera/", label: "Hera SDK (Effect v4 LTS)", labelKey: "footer.linkHera" },
  { href: "https://docs.sibylline.group/pragma/", label: "Pragma 2.0 Architecture Gates", labelKey: "footer.linkPragma" },
  { href: "https://docs.sibylline.group/mandate/", label: "Mandate Passkey Checkout", labelKey: "footer.linkMandate" },
];

export const NOTICE_LINK: ProjectLink = {
  href: `${REPO}/blob/main/NOTICE.md`,
  label: "NOTICE.md \u2014 Six Real Walls",
  labelKey: "footer.linkNotice",
};

export const API_LINK: ProjectLink = {
  href: `${REPO}/blob/main/docs/API.md`,
  label: "docs/API.md",
  labelKey: "footer.linkApi",
};

export const REPO_LINKS: readonly ProjectLink[] = [
  { href: REPO, label: "GitHub Repository (MIT)", labelKey: "footer.linkGithub" },
  NOTICE_LINK,
  API_LINK,
  { href: `${REPO}/blob/main/CONTRIBUTING.md`, label: "CONTRIBUTING.md", labelKey: "footer.linkContributing" },
];
