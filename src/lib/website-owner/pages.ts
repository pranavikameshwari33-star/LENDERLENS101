/**
 * Which pages of a site to read for its owner: the home page, then up to four
 * same-site pages it links to as About, Privacy, Terms or Contact, at most one
 * of each. These are the pages a company prints its legal name and CIN on.
 * Pure.
 */

import type { PageLink } from "../site-identity/evaluate";

export const OWNER_PAGE_CATEGORIES: readonly (readonly [string, RegExp])[] = [
  ["about", /about|who[- ]?we[- ]?are|our[- ]?company/i],
  ["privacy", /privacy/i],
  ["terms", /terms|conditions|t-?and-?c/i],
  ["contact", /contact|reach[- ]?us/i],
];

export const MAX_OWNER_EXTRA_PAGES = 4;

const SKIPPED_FILES = /\.(pdf|jpe?g|png|gif|svg|webp|zip|docx?|xlsx?|mp4|mp3)(\?|$)/i;

export function chooseOwnerPages(
  links: readonly PageLink[],
  homeUrl: string,
  max = MAX_OWNER_EXTRA_PAGES,
): PageLink[] {
  const home = new URL(homeUrl).toString();
  const usable = links.filter((link) => link.url !== home && !SKIPPED_FILES.test(link.url));
  const chosen: PageLink[] = [];

  for (const [, pattern] of OWNER_PAGE_CATEGORIES) {
    if (chosen.length >= max) break;
    const match = usable.find(
      (link) => !chosen.includes(link) && pattern.test(`${new URL(link.url).pathname} ${link.label}`),
    );
    if (match) chosen.push(match);
  }
  return chosen;
}

/** The one About page a site links to, if any: for reading an official site. */
export function chooseAboutPage(links: readonly PageLink[], homeUrl: string): PageLink | null {
  const home = new URL(homeUrl).toString();
  const about = OWNER_PAGE_CATEGORIES.find(([name]) => name === "about")![1];
  return (
    links.find(
      (link) => link.url !== home && !SKIPPED_FILES.test(link.url) && about.test(`${new URL(link.url).pathname} ${link.label}`),
    ) ?? null
  );
}

/**
 * The page where a regulated lender lists its lending service providers and
 * digital lending apps (the RBI's Digital Lending Directions require one), or
 * its lending partners. This is where an operator names its brand sites.
 */
export const LENDING_APPS_PAGE =
  /lending[-_ ]?service[-_ ]?providers?|\blsps?\b|digital[-_ ]?lending|\bdlas?\b|lending[-_ ]?apps?|lending[-_ ]?partners?|our[-_ ]?apps?/i;

/** The one lending-service-providers / digital-lending-apps page a site links to, if any. */
export function chooseLendingAppsPage(links: readonly PageLink[], homeUrl: string): PageLink | null {
  const home = new URL(homeUrl).toString();
  return (
    links.find(
      (link) =>
        link.url !== home &&
        !SKIPPED_FILES.test(link.url) &&
        LENDING_APPS_PAGE.test(`${new URL(link.url).pathname} ${link.label}`),
    ) ?? null
  );
}
