/**
 * When is the lender's website read?
 *
 * After the verification, whenever there is a website to read and its answer
 * could matter:
 *
 *   - the website the user entered, or, for a company search, the one the RBI
 *     record itself points to (its published website, else the domain of the
 *     contact address the RBI holds for it);
 *   - not when the RBI's lists or the user's own answers have already settled
 *     it (a cancelled or conflicting registration, a critical signal, a RED
 *     verdict): the check can only confirm or add caution, and there is
 *     nothing to add to either of those;
 *   - not when the RBI reference data could not be read, since there is no
 *     record to compare the site with.
 *
 * Pure, and free of server-only imports, so the browser asks the same
 * question the server does.
 */

import { isMailProviderDomain } from "../normalize";
import type { VerificationResult } from "../verify/types";

export interface SiteIdentityTrigger {
  readonly check: boolean;
  /** Why, in one line. */
  readonly reason: string;
  /** The website to read. */
  readonly hostname: string | null;
  /** True when the website came from the RBI record rather than from the user. */
  readonly discovered: boolean;
  /** The RBI record the verification matched, to compare against. */
  readonly recordId: string | null;
}

/** Where the RBI's own record says this lender lives on the web. */
function publishedWebsiteFor(result: VerificationResult): string | null {
  const entity = result.regulatory.primary?.entity;
  if (!entity) return null;

  const published = entity.hostnames?.[0];
  if (published) return published;

  return (entity.emailDomains ?? []).find((domain) => !isMailProviderDomain(domain)) ?? null;
}

export function siteIdentityTrigger(result: VerificationResult): SiteIdentityTrigger {
  const recordId = result.regulatory.primary?.entity.id ?? null;
  const no = (reason: string): SiteIdentityTrigger => ({
    check: false,
    reason,
    hostname: result.website.hostname,
    discovered: false,
    recordId,
  });

  if (result.registryUnavailableReason) {
    return no("The RBI reference data could not be read, so there is no record to compare the website with.");
  }

  if (result.websiteOwner?.outcome === "dla_listed") {
    return no("RBI's directory of digital lending apps already lists it.");
  }

  if (result.websiteOwner) {
    return no("The website was already read to work out who owns it.");
  }

  if (result.regulatory.status === "cancelled" || result.regulatory.status === "conflicting") {
    return no("The RBI's own lists already answer this.");
  }

  if (result.signals.some((signal) => signal.severity === "critical")) {
    return no("What you were asked for is conclusive on its own.");
  }

  if (result.verdict === "red") {
    return no("The result is already high risk; the website could not change that.");
  }

  if (result.website.hostname) {
    return {
      check: true,
      reason: "Reading the website to see which company it says it is.",
      hostname: result.website.hostname,
      discovered: false,
      recordId,
    };
  }

  const published = publishedWebsiteFor(result);
  if (published) {
    return {
      check: true,
      reason: `The RBI's records point to ${published} for this lender, so that website is being read.`,
      hostname: published,
      discovered: true,
      recordId,
    };
  }

  return no("No website address was supplied, and the RBI records point to none for this lender.");
}
