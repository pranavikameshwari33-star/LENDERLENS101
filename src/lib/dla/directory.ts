/**
 * Load RBI's directory of digital lending apps and look a website or app up
 * in it.
 *
 * A website matches a listing when its main domain (Public Suffix List,
 * private section included) is the main domain of a web link in the
 * directory; on a shared host the full hostname must match (see links.ts).
 * An app-store link matches on the app itself.
 *
 * App stores are recognised from the directory itself, not from a list of
 * names. A host is a store when any listed link on it identifies an app (a
 * package name or an App Store id), or when every row linking to it says the
 * app is available on a store, none says a website, and the rows are for at
 * least two different apps ("Indus App Store", "Huawei AppGallery"; a
 * lender's own site, mislabelled "Play Store" on one row, is not a store).
 * A store's links are never matched as a website, and a
 * website on the same main domain (pay.google.com beside play.google.com) is
 * matched only on its full hostname.
 *
 * No Next.js, database or network dependency; the build script imports the
 * file path from here.
 */

import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

import type { EntityIndex } from "../index/store";
import type { IndexedEntity } from "../index/types";
import { canonicalName } from "../website-owner/lookups";
import { appKey, cleanHost, isNeverMatchHost, isWebLink, linksIn, siteKey } from "./links";
import {
  DLA_FORMAT_VERSION,
  type DirectoryLender,
  type DirectoryMatch,
  type DlaDirectoryFile,
  type DlaListing,
} from "./types";

/** Relative to the project root. */
export const DLA_FILE_PATH = "data/index/dla-directory.json";

let loaded: { readonly file: DlaDirectoryFile | null } | null = null;

/** The compiled directory, or null when it has not been built (the check is then skipped). */
export function loadDlaDirectory(root: string = process.cwd()): DlaDirectoryFile | null {
  if (loaded) return loaded.file;
  const file = path.join(root, DLA_FILE_PATH);
  let parsed: DlaDirectoryFile | null = null;
  if (existsSync(file)) {
    try {
      const candidate = JSON.parse(readFileSync(file, "utf8")) as DlaDirectoryFile;
      if (candidate.formatVersion === DLA_FORMAT_VERSION && Array.isArray(candidate.listings)) parsed = candidate;
      else console.warn(`[dla] ${DLA_FILE_PATH} was built by another version; run \`npm run build:dla\`.`);
    } catch (error) {
      console.warn(`[dla] ${DLA_FILE_PATH} could not be read: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  loaded = { file: parsed };
  return parsed;
}

/** Test seam. */
export function resetDlaDirectoryCache(): void {
  loaded = null;
}

// ---------------------------------------------------------------------------
// Lender names -> RBI records
// ---------------------------------------------------------------------------

/**
 * A name without its notes: a parenthetical of three or more words ("(OLD
 * NAME ...)", "(MERGED WITH ...)", "(TO CAT B IN JUNE 2023)") is dropped, a
 * short one that is part of the name ("(P)", "(INDIA)") is kept.
 */
export function lenderDisplayName(value: string): string {
  const bare = value
    .replace(/\(([^()]*)\)?/g, (whole, inner: string) => (inner.trim().split(/\s+/).length >= 3 ? " " : ` ${whole} `))
    .replace(/\s+/g, " ")
    .replace(/[,\s]+$/, "")
    .trim();
  return bare.length > 0 ? bare : value.trim();
}

/**
 * A lender name in the form an RBI record's name shares: notes dropped (see
 * lenderDisplayName), a leading "The" dropped, Pvt / (P) = Private and
 * Ltd = Limited.
 */
export function lenderNameKey(value: string): string {
  const tokens = canonicalName(lenderDisplayName(value)).split(" ");
  return tokens
    .map((token, i) => (token === "P" && tokens[i + 1] === "LIMITED" ? "PRIVATE" : token))
    .join(" ")
    .replace(/^THE /, "");
}

const STANDING_RANK: Readonly<Record<string, number>> = { registered: 0, bank: 0, cancelled: 1, cancellation_record: 2 };

function recordsByName(entities: readonly IndexedEntity[]): Map<string, IndexedEntity> {
  const byName = new Map<string, IndexedEntity>();
  const consider = (key: string, entity: IndexedEntity) => {
    if (key.length === 0) return;
    const existing = byName.get(key);
    if (!existing || (STANDING_RANK[entity.standing] ?? 9) < (STANDING_RANK[existing.standing] ?? 9)) {
      byName.set(key, entity);
    }
  };
  for (const entity of entities) {
    if (!(entity.standing in STANDING_RANK)) continue;
    consider(lenderNameKey(entity.name), entity);
  }
  // Former names the RBI records ("formerly known as ..."), only where no
  // record has that name as its current one.
  const current = new Set(byName.keys());
  for (const entity of entities) {
    if (!(entity.standing in STANDING_RANK)) continue;
    for (const alternate of entity.alternateNames ?? []) {
      const key = lenderNameKey(alternate);
      if (!current.has(key)) consider(key, entity);
    }
  }
  return byName;
}

// ---------------------------------------------------------------------------
// The lookups
// ---------------------------------------------------------------------------

/** "Available on" naming a website. */
const WEB_CHANNEL = /\b(web|website|websites|site|msite|online|browser|portal)\b/i;
/** "Available on" naming an app store. */
const STORE_CHANNEL = /store|play|app\s*gallery|\bios\b|android|apple|galaxy|indusapp|\bapps?\b/i;

export interface DirectoryLookups {
  /** The listings for a website, by its hostname. Empty when it matches none. */
  readonly forHost: (hostname: string) => { key: string; listings: DlaListing[] } | null;
  /** The listings for an app ("android:<package>", "ios:<id>"). */
  readonly forApp: (key: string) => DlaListing[];
  /** The host is an app store's (some listed link on it identifies an app). */
  readonly isStoreHost: (hostname: string) => boolean;
  readonly lenderRecord: (lender: string) => IndexedEntity | null;
  readonly file: DlaDirectoryFile;
}

export function buildDirectoryLookups(file: DlaDirectoryFile, entities: readonly IndexedEntity[]): DirectoryLookups {
  const parsed = file.listings.map((listing) => ({ listing, links: linksIn(listing.link) }));

  // Pass 1: which hosts are app stores, and which main domains they sit on.
  const storeHosts = new Set<string>();
  const channels = new Map<string, { storeApps: Set<string>; web: number }>();
  for (const { listing, links } of parsed) {
    for (const url of links) {
      const host = cleanHost(url.hostname);
      if (!host || !isWebLink(url)) continue;
      if (appKey(url)) storeHosts.add(host);
      const said = channels.get(host) ?? { storeApps: new Set<string>(), web: 0 };
      if (WEB_CHANNEL.test(listing.availableOn)) said.web += 1;
      else if (STORE_CHANNEL.test(listing.availableOn)) said.storeApps.add(listing.app.toLowerCase().replace(/[^a-z0-9]+/g, ""));
      channels.set(host, said);
    }
  }
  for (const [host, said] of channels) if (said.storeApps.size >= 2 && said.web === 0) storeHosts.add(host);
  const storeDomains = new Set<string>();
  for (const host of storeHosts) {
    const key = siteKey(host);
    if (key) storeDomains.add(key);
  }

  const keyForHost = (hostname: string): string | null => {
    const host = cleanHost(hostname);
    if (!host || storeHosts.has(host) || isNeverMatchHost(host)) return null;
    const key = siteKey(host);
    if (!key) return null;
    // A main domain shared with an app store: only the full hostname is this site's.
    return storeDomains.has(key) ? host : key;
  };

  // Pass 2: index every listing by website and by app.
  const bySite = new Map<string, DlaListing[]>();
  const byApp = new Map<string, DlaListing[]>();
  const add = (map: Map<string, DlaListing[]>, key: string, listing: DlaListing) => {
    const list = map.get(key) ?? [];
    if (!list.includes(listing)) list.push(listing);
    map.set(key, list);
  };
  for (const { listing, links } of parsed) {
    for (const url of links) {
      const app = appKey(url);
      if (app) {
        add(byApp, app, listing);
        continue;
      }
      if (!isWebLink(url)) continue;
      const key = keyForHost(url.hostname);
      if (key) add(bySite, key, listing);
    }
  }

  const byName = recordsByName(entities);

  return {
    forHost(hostname) {
      const key = keyForHost(hostname);
      if (!key) return null;
      const listings = bySite.get(key);
      return listings && listings.length > 0 ? { key, listings } : null;
    },
    forApp(key) {
      return byApp.get(key) ?? [];
    },
    isStoreHost(hostname) {
      const host = cleanHost(hostname);
      return host !== null && storeHosts.has(host);
    },
    lenderRecord(lender) {
      return byName.get(lenderNameKey(lender)) ?? null;
    },
    file,
  };
}

const lookupsCache = new WeakMap<EntityIndex, WeakMap<DlaDirectoryFile, DirectoryLookups>>();

export function directoryLookupsFor(index: EntityIndex, file: DlaDirectoryFile): DirectoryLookups {
  let perIndex = lookupsCache.get(index);
  if (!perIndex) {
    perIndex = new WeakMap();
    lookupsCache.set(index, perIndex);
  }
  let lookups = perIndex.get(file);
  if (!lookups) {
    lookups = buildDirectoryLookups(file, index.entities);
    perIndex.set(file, lookups);
  }
  return lookups;
}

// ---------------------------------------------------------------------------
// Matching
// ---------------------------------------------------------------------------

/** The lenders behind a set of listings, one entry per lender (by RBI record when known). */
export function lendersFor(listings: readonly DlaListing[], lookups: DirectoryLookups): DirectoryLender[] {
  const groups = new Map<string, { name: string; lenderType: string; record: IndexedEntity | null; rows: DlaListing[] }>();
  for (const listing of listings) {
    const record = lookups.lenderRecord(listing.lender);
    const key = record ? record.id : `name:${lenderNameKey(listing.lender)}`;
    // The RBI record's name when there is one (one spelling for one lender), else the directory's.
    const name = record ? record.name : lenderDisplayName(listing.lender);
    const group = groups.get(key) ?? { name, lenderType: listing.lenderType, record, rows: [] };
    group.rows.push(listing);
    groups.set(key, group);
  }
  return [...groups.values()]
    .map((group) => ({
      name: group.name,
      lenderType: group.lenderType,
      record: group.record
        ? { id: group.record.id, name: group.record.name, cin: group.record.cin, standing: group.record.standing }
        : null,
      complaintEmails: [...new Set(group.rows.flatMap((row) => row.grievanceEmails))],
      apps: group.rows.map((row) => ({ app: row.app, appOwner: row.appOwner, link: row.link, row: row.row })),
    }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

/** Whether the RBI's lists still have the lender: true unless its only record is a cancelled one. */
export function lenderStillListed(lender: DirectoryLender): boolean {
  return lender.record === null || lender.record.standing === "registered" || lender.record.standing === "bank";
}

/**
 * Look a website (and, for an app-store link, the app) up in the directory.
 * Null when nothing matches. An app-store page matches only on its app, never
 * on the store's own domain.
 */
export function matchDirectory(
  hostname: string,
  app: string | null,
  lookups: DirectoryLookups,
): DirectoryMatch | null {
  if (app) {
    const listings = lookups.forApp(app);
    if (listings.length > 0) {
      return { key: app, matchedBy: "app", lenders: lendersFor(listings, lookups), source: lookups.file.source };
    }
    return null;
  }
  if (lookups.isStoreHost(hostname)) return null;
  const site = lookups.forHost(hostname);
  if (!site) return null;
  return { key: site.key, matchedBy: "website", lenders: lendersFor(site.listings, lookups), source: lookups.file.source };
}
