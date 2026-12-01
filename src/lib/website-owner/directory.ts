/**
 * The website-owner rule that runs before any AnySearch call: is the site (or
 * app) in RBI's directory of digital lending apps?
 *
 * Listed, as an app of at least one lender the RBI's lists still have -> LOW
 * RISK, "Listed in RBI's directory of digital lending apps as an app of
 * <lenders>". When every lender listing it is on the cancelled list, the
 * listing is not enough and the usual check runs instead.
 *
 * Wording: the directory is what regulated lenders report to the RBI about
 * the apps they lend through. LenderLens says the site or app is LISTED there,
 * and never that the RBI approved, verified or endorsed it.
 *
 * Pure.
 */

import { lenderStillListed, matchDirectory, type DirectoryLookups } from "../dla/directory";
import type { DirectoryLender } from "../dla/types";
import type { WebsiteOwnerFindings } from "./types";

/** At most this many lenders are named in the headline; every one is in the report. */
export const LENDERS_IN_STATEMENT = 3;

function nameList(names: readonly string[]): string {
  if (names.length <= 1) return names[0] ?? "";
  return `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
}

/** "A", "A and B", "A, B and C", or "A, B, C and 12 other lenders". */
export function lendersPhrase(lenders: readonly DirectoryLender[]): string {
  const names = lenders.map((lender) => lender.name);
  if (names.length <= LENDERS_IN_STATEMENT) return nameList(names);
  const rest = names.length - LENDERS_IN_STATEMENT;
  return `${names.slice(0, LENDERS_IN_STATEMENT).join(", ")} and ${rest} other ${rest === 1 ? "lender" : "lenders"}`;
}

/**
 * The finding when the directory lists this site or app, or null when it
 * does not (or lists it only for lenders whose registration is cancelled).
 *
 * @param app the app an app-store link identifies ("android:<package>",
 *   "ios:<id>"), or null for a website
 */
export function ownerByDirectory(
  hostname: string,
  domain: string,
  app: string | null,
  lookups: DirectoryLookups | null,
): WebsiteOwnerFindings | null {
  if (!lookups) return null;
  const match = matchDirectory(hostname, app, lookups);
  if (!match) return null;
  const live = match.lenders.filter(lenderStillListed);
  if (live.length === 0) return null;

  // Lenders whose registration is cancelled stay in the report, after the others.
  const lenders = [...live, ...match.lenders.filter((lender) => !lenderStillListed(lender))];
  const appNames = [...new Set(lenders.flatMap((lender) => lender.apps.map((entry) => entry.app)).filter(Boolean))];
  const subject = match.matchedBy === "app" ? `This app${appNames[0] ? ` (${appNames[0]})` : ""}` : match.key;
  const cancelled = match.lenders.length - live.length;
  const source = match.source;

  return {
    hostname,
    domain,
    status: "COMPLETED",
    outcome: "dla_listed",
    verdict: "green",
    owner: null,
    foundBy: "directory",
    directory: { ...match, lenders },
    sources: [],
    cins: [],
    namesFound: [],
    searches: [],
    warnings: [],
    brandChecks: [],
    pages: [],
    statement: `${subject}: listed in RBI's directory of digital lending apps as an app of ${lendersPhrase(live)}.`,
    details: [
      live.length === 1
        ? "One lender reports lending through it to the RBI. It is named below, with its official complaint contact."
        : `${live.length} lenders report lending through it to the RBI. Each is named below, with its official complaint contact.`,
      ...(cancelled > 0
        ? [`${cancelled === 1 ? "One more lender lists it, but its" : `${cancelled} more lenders list it, but their`} registration is on the RBI's cancelled list.`]
        : []),
      "A listing says which regulated lenders lend through it. It is not a guarantee about any particular offer: check that your loan agreement names one of these lenders.",
      `Directory exported from rbi.org.in on ${source.asOf}; it gives no date of its own.`,
    ],
  };
}
