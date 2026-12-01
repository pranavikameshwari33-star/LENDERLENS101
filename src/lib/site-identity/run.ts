import "server-only";

/**
 * Read the lender's website through AnySearch, then compare it with the RBI
 * record, deterministically.
 *
 * At most three AnySearch calls: the home page, then (only if the home page
 * does not already show the matched record's CIN) up to two pages linked from
 * it that a lender is most likely to print its CIN on — grievance, disclosures,
 * contact, about, privacy, terms. The extra pages are read in parallel, so the
 * whole check takes at most two timeouts (about 20 seconds).
 *
 * The RBI record is looked up here, by id, in the server's own index. The
 * browser says which record the verification matched; it never supplies the
 * CIN or name being compared against.
 */

import { findByCin } from "../index/search";
import { loadEntityIndex, type EntityIndex } from "../index/store";
import { extractPage, type ExtractResult } from "./anysearch";
import { isMailProviderDomain, normalizeCin } from "../normalize";
import {
  choosePages,
  evaluateSiteIdentity,
  extractLinks,
  findCins,
  pageText,
  type ReadPage,
} from "./evaluate";
import type { SiteIdentityRecord, SiteIdentityResult } from "./types";

export interface SiteIdentityRequest {
  readonly hostname: string;
  /** The id of the RBI record the verification matched, or null when it matched none. */
  readonly recordId: string | null;
  /** True when the website came from the RBI record rather than from the user. */
  readonly discovered: boolean;
}

export interface SiteIdentityDeps {
  readonly extract?: (url: string) => Promise<ExtractResult>;
  readonly index?: EntityIndex;
  readonly now?: Date;
}

export const MAX_EXTRA_PAGES = 2;

function toReadPage(result: ExtractResult): ReadPage {
  return result.ok
    ? { url: result.url, ok: true, title: result.title, text: pageText(result.content), failure: null }
    : { url: result.url, ok: false, title: null, text: "", failure: result.failure };
}

export function recordFor(recordId: string | null, index: EntityIndex): SiteIdentityRecord | null {
  if (!recordId) return null;
  const entity = index.byId.get(recordId);
  return entity ? { id: entity.id, name: entity.name, cin: entity.cin } : null;
}

export async function checkSiteIdentity(
  request: SiteIdentityRequest,
  deps: SiteIdentityDeps = {},
): Promise<SiteIdentityResult> {
  const index = deps.index ?? loadEntityIndex();
  const extract = deps.extract ?? ((url: string) => extractPage(url));
  const record = recordFor(request.recordId, index);

  const homeUrl = `https://${request.hostname}/`;
  const home = await extract(homeUrl);
  const pages: ReadPage[] = [toReadPage(home)];

  // Stop at the home page when it already shows the matched record's CIN:
  // nothing a further page says could change the outcome, so it is not spent.
  const recordCin = record?.cin ? normalizeCin(record.cin) : null;
  const homeConfirms = home.ok && recordCin !== null && findCins(pages[0].text).includes(recordCin);

  if (home.ok && !homeConfirms) {
    const extra = choosePages(extractLinks(home.content, homeUrl, request.hostname), homeUrl, MAX_EXTRA_PAGES);
    const results = await Promise.all(extra.map((link) => extract(link.url)));
    pages.push(...results.map(toReadPage));
  }

  return evaluateSiteIdentity({
    hostname: request.hostname,
    discovered: request.discovered,
    record,
    pages,
    now: deps.now,
    lookupCin: (cin) => {
      const owner = findByCin(cin, index)[0];
      if (!owner) return null;
      const domains = [...owner.hostnames, ...owner.emailDomains.filter((domain) => !isMailProviderDomain(domain))];
      return { name: owner.name, standing: owner.standing, domains };
    },
  });
}
