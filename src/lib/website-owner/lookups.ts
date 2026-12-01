/**
 * The three RBI lookups the owner check needs, built once per index.
 *
 *   - domain -> record: registrable e-mail domains the RBI records, keeping
 *     only the domains recorded for exactly one record, free-mail excluded;
 *   - CIN -> record;
 *   - every registered NBFC / ARC name and every bank name, in canonical form,
 *     for an exact scan of page text.
 *
 * Only currently registered records and banks take part. The cancelled list
 * is not an owner a website can be "found in RBI records" as.
 *
 * Pure: takes an index, imports nothing from the server.
 */

import type { EntityIndex } from "../index/store";
import type { IndexedEntity } from "../index/types";
import { isMailProviderDomain, normalizeCin, normalizeName, registrableDomain } from "../normalize";
import type { WebsiteOwnerRecord } from "./types";

// ---------------------------------------------------------------------------
// Canonical names
// ---------------------------------------------------------------------------

/** Words that are spelled more than one way in company names. */
const WORD_FORMS: Readonly<Record<string, string>> = {
  PVT: "PRIVATE",
  LTD: "LIMITED",
};

/**
 * A name reduced to the form two spellings of it share: case, punctuation and
 * "&" -> "AND" (via normalizeName), and "Pvt" = "Private", "Ltd" = "Limited".
 * "Innofin Solutions Pvt. Ltd." and "INNOFIN SOLUTIONS PRIVATE LIMITED" are
 * the same; nothing fuzzier than that is.
 */
export function canonicalTokens(value: string): string[] {
  const normalized = normalizeName(value);
  if (normalized.length === 0) return [];
  return normalized.split(" ").map((token) => WORD_FORMS[token] ?? token);
}

export function canonicalName(value: string): string {
  return canonicalTokens(value).join(" ");
}

/**
 * Names of regulators, which every lender's text cites ("registered with the
 * Reserve Bank of India") and which are not records in the RBI's lists. They
 * contain the name of a bank that is ("Bank of India"), so they are blanked
 * out before a text is scanned for registered names.
 */
const REGULATOR_NAMES: readonly (readonly string[])[] = [canonicalTokens("Reserve Bank of India")];

function maskRegulatorNames(tokens: string[]): string[] {
  const masked = [...tokens];
  for (const name of REGULATOR_NAMES) {
    for (let start = 0; start + name.length <= masked.length; start += 1) {
      if (name.every((token, i) => masked[start + i] === token)) {
        for (let i = 0; i < name.length; i += 1) masked[start + i] = "\u0000";
      }
    }
  }
  return masked;
}

// ---------------------------------------------------------------------------
// The lookups
// ---------------------------------------------------------------------------

export interface OwnerLookups {
  /** The single record whose RBI-recorded e-mail domain this is, or null. */
  readonly recordForDomain: (domain: string) => WebsiteOwnerRecord | null;
  readonly recordForCin: (cin: string) => WebsiteOwnerRecord | null;
  /** Every registered NBFC, ARC or bank named in the text, in order of appearance. */
  readonly recordsNamedIn: (text: string) => WebsiteOwnerRecord[];
}

const OWNER_STANDINGS = new Set(["registered", "bank"]);

/** Registrable, non-free domains the RBI records for an entity. */
export function domainsOnRecord(entity: IndexedEntity): string[] {
  const domains = new Set<string>();
  for (const value of [...entity.emailDomains, ...entity.hostnames]) {
    if (isMailProviderDomain(value)) continue;
    const domain = registrableDomain(value);
    if (domain && !isMailProviderDomain(domain)) domains.add(domain);
  }
  return [...domains];
}

function toRecord(entity: IndexedEntity): WebsiteOwnerRecord {
  return {
    id: entity.id,
    name: entity.name,
    cin: entity.cin,
    standing: entity.standing,
    domains: domainsOnRecord(entity),
  };
}

export function buildOwnerLookups(entities: readonly IndexedEntity[]): OwnerLookups {
  const owners = entities.filter((entity) => OWNER_STANDINGS.has(entity.standing));

  const byEmailDomain = new Map<string, IndexedEntity[]>();
  const byCin = new Map<string, IndexedEntity>();
  const byName = new Map<string, IndexedEntity>();
  let longestName = 1;

  for (const entity of owners) {
    const emailDomains = new Set(
      entity.emailDomains
        .filter((value) => !isMailProviderDomain(value))
        .map((value) => registrableDomain(value))
        .filter((value): value is string => value !== null && !isMailProviderDomain(value)),
    );
    for (const domain of emailDomains) {
      const list = byEmailDomain.get(domain) ?? [];
      list.push(entity);
      byEmailDomain.set(domain, list);
    }

    const cin = entity.cin ? normalizeCin(entity.cin) : null;
    if (cin) byCin.set(cin, entity);

    const tokens = canonicalTokens(entity.name);
    if (tokens.length > 0) {
      byName.set(tokens.join(" "), entity);
      longestName = Math.max(longestName, tokens.length);
    }
  }

  return {
    recordForDomain(domain) {
      const found = byEmailDomain.get(domain);
      // A domain the RBI records for more than one record identifies none of them.
      return found && found.length === 1 ? toRecord(found[0]) : null;
    },
    recordForCin(cin) {
      const normalized = normalizeCin(cin);
      const entity = normalized ? byCin.get(normalized) : undefined;
      return entity ? toRecord(entity) : null;
    },
    recordsNamedIn(text) {
      // Every run of 1..longestName words is looked up whole, so a name is only
      // ever found as a complete, exact name.
      const tokens = maskRegulatorNames(canonicalTokens(text));
      const found: IndexedEntity[] = [];
      for (let start = 0; start < tokens.length; start += 1) {
        let candidate = "";
        for (let length = 1; length <= longestName && start + length <= tokens.length; length += 1) {
          candidate = length === 1 ? tokens[start] : `${candidate} ${tokens[start + length - 1]}`;
          const entity = byName.get(candidate);
          if (entity && !found.includes(entity)) found.push(entity);
        }
      }
      // A name inside a longer registered name ("X Finance Limited" within
      // "X Finance Limited Partners") is the longer one only.
      const names = found.map((entity) => ` ${canonicalName(entity.name)} `);
      return found
        .filter((entity, i) => !names.some((other, j) => j !== i && other.includes(names[i])))
        .map(toRecord);
    },
  };
}

const cache = new WeakMap<EntityIndex, OwnerLookups>();

export function ownerLookupsFor(index: EntityIndex): OwnerLookups {
  let lookups = cache.get(index);
  if (!lookups) {
    lookups = buildOwnerLookups(index.entities);
    cache.set(index, lookups);
  }
  return lookups;
}
