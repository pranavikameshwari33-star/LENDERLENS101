/**
 * How a link in RBI's directory of digital lending apps (DLAs), or a website a
 * user enters, is reduced to the key it is matched on.
 *
 *   - An app-store link is matched on the app, never on the store's website:
 *     "android:<package>" (Google Play and every other Android store, which
 *     share the package name) or "ios:<App Store id>".
 *   - A website is matched on its main domain, worked out with the Public
 *     Suffix List INCLUDING its private section: "loans.example.co.in" ->
 *     "example.co.in". A site on a shared host (vercel.app, web.app,
 *     github.io, netlify.app, wixsite.com, blogspot.com ...) has a suffix from
 *     the private section, and is matched only on its full hostname, so one
 *     customer's site there never matches another's.
 *   - Link shorteners and page builders (bit.ly, linktr.ee, sites.google.com,
 *     forms.gle ...) are never matched at all: anyone can make a link there,
 *     and the link says nothing about who runs what it points to.
 *
 * Pure; no server import.
 */

import { parse } from "tldts";

/**
 * Hosts whose links anyone can make, and which say nothing about who runs the
 * page they lead to: link shorteners, deep-link redirectors, link-in-bio and
 * page builders, form and file hosts. A link on one of these (or a sub-domain
 * of one) is never matched. This is a list of kinds of service, not of lenders.
 */
export const NEVER_MATCH_HOSTS: readonly string[] = [
  // Link shorteners and redirectors
  "bit.ly", "bitly.com", "tinyurl.com", "t.co", "goo.gl", "ow.ly", "is.gd", "buff.ly", "rebrand.ly",
  "cutt.ly", "shorturl.at", "rb.gy", "tiny.cc", "s.id", "lnkd.in", "t.ly", "v.gd", "short.gy", "bl.ink",
  "shorte.st", "adf.ly", "wa.me", "wa.link",
  // App deep-link redirectors and e-mail link wrappers
  "onelink.me", "app.link", "page.link", "smart.link",
  "protect.checkpoint.com", "safelinks.protection.outlook.com", "urldefense.com", "urldefense.proofpoint.com",
  // Link-in-bio and page builders
  "linktr.ee", "linktree.com", "beacons.ai", "bio.link", "taplink.cc", "lnk.bio", "about.me", "carrd.co",
  "sites.google.com", "wordpress.com", "weebly.com", "canva.site", "my.canva.site",
  "notion.site", "jimdosite.com", "webnode.page", "strikingly.com", "mystrikingly.com", "godaddysites.com",
  // Forms and file hosts
  "forms.gle", "docs.google.com", "drive.google.com", "forms.office.com", "typeform.com", "jotform.com",
  "dropbox.com", "s3.amazonaws.com",
];

/** Lower case, no trailing dot, no leading "www.". Null for anything that is not a hostname. */
export function cleanHost(value: string): string | null {
  const host = value.trim().toLowerCase().replace(/\.+$/, "").replace(/^www\./, "");
  if (!host.includes(".") || !/^[a-z0-9.-]+$/.test(host)) return null;
  return host;
}

/** The host is, or is under, a link shortener or page builder. */
export function isNeverMatchHost(hostname: string): boolean {
  const host = cleanHost(hostname);
  if (!host) return true;
  if (/(^|\.)s3[.-]([a-z0-9-]+\.)?amazonaws\.com$/.test(host)) return true;
  return NEVER_MATCH_HOSTS.some((blocked) => host === blocked || host.endsWith(`.${blocked}`));
}

/**
 * The key a website is matched on: its main domain by the Public Suffix List
 * (private section included), or its full hostname when its suffix comes from
 * the private section (a shared host). Null for a link shortener, a page
 * builder, an IP address, or anything that is not a hostname.
 */
export function siteKey(hostname: string): string | null {
  const host = cleanHost(hostname);
  if (!host || isNeverMatchHost(host)) return null;
  const parsed = parse(host, { allowPrivateDomains: true });
  if (parsed.isIp || !parsed.domain || (!parsed.isIcann && !parsed.isPrivate)) return null;
  if (parsed.isPrivate) return host;
  return parsed.domain;
}

/** An Android package name: two or more dotted Java-style segments. */
const ANDROID_PACKAGE = /^[a-z][a-z0-9_]*(\.[a-z0-9_]+)+$/i;

/**
 * The app a store link identifies, or null when it identifies none:
 *   - "android:<package>": an `id=`, `pkg=` or `appId=` parameter (Google
 *     Play, Mi, Samsung and other Android stores; `market://` links), or a
 *     path segment that is a package name (Indus and similar stores);
 *   - "ios:<id>": an App Store link (".../id1234567890").
 */
export function appKey(url: URL): string | null {
  const host = url.hostname.toLowerCase();
  const apple = /^(apps|itunes)\.apple\.com$/.test(host) ? url.pathname.match(/\/id(\d{5,})/) : null;
  if (apple) return `ios:${apple[1]}`;

  for (const name of ["id", "pkg", "appId", "appid", "packageName"]) {
    const value = url.searchParams.get(name)?.trim();
    if (value && ANDROID_PACKAGE.test(value)) return `android:${value.toLowerCase()}`;
  }
  for (const segment of url.pathname.split("/")) {
    if (ANDROID_PACKAGE.test(segment) && segment.split(".").length >= 3 && !/\.(html?|php|aspx?|jsp)$/i.test(segment)) {
      return `android:${segment.toLowerCase()}`;
    }
  }
  return null;
}

/** Every link in a cell of free text, parsed. Bare "www." links are read as https. */
export function linksIn(text: string): URL[] {
  const found: URL[] = [];
  const pattern = /\b((?:https?|market|oaps|vivomarket):\/\/[^\s,;"'<>]+|www\.[^\s,;"'<>]+)/gi;
  for (const match of text.matchAll(pattern)) {
    const raw = match[1].replace(/[).\]]+$/, "");
    try {
      found.push(new URL(/^www\./i.test(raw) ? `https://${raw}` : raw));
    } catch {
      // Not a URL after all.
    }
  }
  // A cell holding only a bare domain ("zedfinance.com", "moneyview.in/personal-loan").
  if (found.length === 0) {
    const bare = text.trim().replace(/^\?+/, "");
    if (/^[a-z0-9-]+(\.[a-z0-9-]+)+(\/\S*)?$/i.test(bare)) {
      try {
        found.push(new URL(`https://${bare}`));
      } catch {
        // Not a URL.
      }
    }
  }
  return found;
}

/** Whether a link is a web page (http/https), as opposed to a store's app-scheme link. */
export function isWebLink(url: URL): boolean {
  return url.protocol === "http:" || url.protocol === "https:";
}
