import { STATUS_WORDS } from "@/lib/site-identity/types";
import type { DirectoryMatch } from "@/lib/dla/types";
import type { BrandCheck, WebsiteOwnerFindings } from "@/lib/website-owner/types";

import { Callout, Panel, PanelHeader } from "./ui";

const BRAND_RESULT_WORDS: Record<BrandCheck["result"], (domain: string) => string> = {
  vouches: (domain) => `names or links to ${domain}.`,
  warns: (domain) => `names ${domain} only beside a warning.`,
  silent: (domain) => `was read and does not name or link to ${domain}.`,
  unreadable: () => "could not be read.",
};

const linkClass =
  "underline decoration-[var(--border-strong)] underline-offset-2 hover:text-[var(--text-secondary)]";

/**
 * Who owns this website, as LenderLens worked it out: from the domain the
 * RBI records, or from the CINs and registered names in web search results
 * about the domain and on the site's own pages. Every line here is a fact read
 * from the RBI data, a search result or the site. No score.
 */
export function WebsiteOwnerPanel({ owner }: { owner: WebsiteOwnerFindings }) {
  const read = owner.pages.filter((page) => page.ok).length;
  const searched = owner.searches.filter((search) => search.ok).length;
  const hint =
    owner.foundBy === "directory"
      ? `Found in RBI's directory of digital lending apps; nothing was searched.`
      : owner.foundBy === "domain"
      ? `Matched from the RBI's records alone; nothing was searched.`
      : owner.searches.length > 0 || owner.pages.length > 0
        ? `LenderLens ran ${searched === 1 ? "1 web search" : `${searched} web searches`} for who owns ${owner.domain}, ` +
          `read ${read === 1 ? "1 page" : `${read} pages`} of the site, and looked for CINs and registered names.`
        : `LenderLens did not search for ${owner.domain}.`;
  const tone = owner.verdict === "red" ? "error" : owner.verdict === "gray" ? "info" : null;

  return (
    <Panel className="overflow-hidden">
      <PanelHeader
        eyebrow={owner.directory?.matchedBy === "app" ? "This app" : "This website"}
        title={owner.directory ? "Who lends through it" : "Who owns it"}
        hint={hint}
      />
      <div className="space-y-3 px-5 py-4">
        {tone ? (
          <Callout tone={tone}>{owner.statement}</Callout>
        ) : (
          <p className="text-[0.9375rem] font-medium leading-relaxed text-[var(--text-primary)]">{owner.statement}</p>
        )}

        {owner.details.length > 0 ? (
          <ul className="space-y-1.5">
            {owner.details.map((detail) => (
              <li key={detail} className="text-[0.875rem] leading-relaxed text-[var(--text-secondary)]">
                {detail}
              </li>
            ))}
          </ul>
        ) : null}

        {owner.directory ? <DirectoryLenders directory={owner.directory} /> : null}

        {owner.sources.length > 0 ? (
          <div>
            <p className="eyebrow">Where the owner was found</p>
            <ul className="mt-1.5 space-y-1">
              {owner.sources.map((source) => (
                <li key={`${source.url} ${source.query ?? ""}`} className="break-all text-xs leading-relaxed text-[var(--text-muted)]">
                  <a href={source.url} target="_blank" rel="noopener noreferrer nofollow" className={linkClass}>
                    {source.title ? `${source.title} — ${source.url}` : source.url}
                  </a>{" "}
                  {source.via === "page" ? "(a page of the site)" : `(search “${source.query}”)`}
                </li>
              ))}
            </ul>
          </div>
        ) : null}

        {owner.brandChecks.length > 0 ? (
          <div>
            <p className="eyebrow">What the company&apos;s RBI-recorded website says</p>
            <ul className="mt-1.5 space-y-2">
              {owner.brandChecks.map((check) => (
                <li key={check.officialDomain} className="text-xs leading-relaxed text-[var(--text-muted)]">
                  <span className="font-medium text-[var(--text-secondary)]">{check.officialDomain}</span> —{" "}
                  {BRAND_RESULT_WORDS[check.result](owner.domain)}
                  {[...check.vouchedBy, ...check.warnedBy].map((source) => (
                    <span key={source.url} className="mt-1 block break-all">
                      <a href={source.url} target="_blank" rel="noopener noreferrer nofollow" className={linkClass}>
                        {source.title ? `${source.title} — ${source.url}` : source.url}
                      </a>
                      : “…{source.excerpt}…”
                    </span>
                  ))}
                  <span className="mt-1 block">
                    Pages read:{" "}
                    {check.pages
                      .map((page) => (page.ok ? page.url : `${page.url} (not read)`))
                      .join(", ")}
                    .{" "}
                    {check.searches.map((search) => (
                      <span key={search.query}>
                        Search “{search.query}”:{" "}
                        {search.ok
                          ? `${search.results} results, ${search.used} on ${check.officialDomain}`
                          : `could not run (${search.failure ? STATUS_WORDS[search.failure] : "unknown reason"})`}
                        .{" "}
                      </span>
                    ))}
                  </span>
                </li>
              ))}
            </ul>
          </div>
        ) : null}

        {owner.cins.length > 0 || owner.namesFound.length > 0 ? (
          <dl className="grid gap-2 text-[0.8125rem] sm:grid-cols-2">
            <div>
              <dt className="eyebrow">CINs found</dt>
              <dd className="mt-1 text-[var(--text-secondary)]">
                {owner.cins.length === 0
                  ? "None"
                  : owner.cins.map(({ cin, recordName }) => (
                      <span key={cin} className="block">
                        <span className="tabular">{cin}</span> — {recordName ?? "in no RBI record"}
                      </span>
                    ))}
              </dd>
            </div>
            <div>
              <dt className="eyebrow">RBI-registered companies named</dt>
              <dd className="mt-1 text-[var(--text-secondary)]">
                {owner.namesFound.length === 0
                  ? "None"
                  : owner.namesFound.map((name) => (
                      <span key={name} className="block">
                        {name}
                      </span>
                    ))}
              </dd>
            </div>
          </dl>
        ) : null}

        {owner.searches.length > 0 ? (
          <div>
            <p className="eyebrow">Searches</p>
            <ul className="mt-1.5 space-y-1">
              {owner.searches.map((search) => (
                <li key={search.query} className="text-xs leading-relaxed text-[var(--text-muted)]">
                  “{search.query}” —{" "}
                  {search.ok
                    ? `${search.results} results, ${search.used} about ${owner.domain}`
                    : `could not run (${search.failure ? STATUS_WORDS[search.failure] : "unknown reason"})`}
                </li>
              ))}
            </ul>
          </div>
        ) : null}

        {owner.warnings.length > 0 ? (
          <div>
            <p className="eyebrow">Results that warn about this site (not used)</p>
            <ul className="mt-1.5 space-y-1">
              {owner.warnings.map((warning) => (
                <li key={warning.url} className="break-all text-xs leading-relaxed text-[var(--text-muted)]">
                  <a href={warning.url} target="_blank" rel="noopener noreferrer nofollow" className={linkClass}>
                    {warning.title ? `${warning.title} — ${warning.url}` : warning.url}
                  </a>{" "}
                  (says “{warning.word}”)
                </li>
              ))}
            </ul>
          </div>
        ) : null}

        {owner.pages.length > 0 ? (
          <div>
            <p className="eyebrow">Pages read</p>
            <ul className="mt-1.5 space-y-1">
              {owner.pages.map((page) => (
                <li key={page.url} className="break-all text-xs leading-relaxed text-[var(--text-muted)]">
                  {page.ok ? (
                    <a href={page.url} target="_blank" rel="noopener noreferrer nofollow" className={linkClass}>
                      {page.title ? `${page.title} — ${page.url}` : page.url}
                    </a>
                  ) : (
                    <span>
                      {page.url} — not read ({page.failure ? STATUS_WORDS[page.failure] : "unknown reason"})
                    </span>
                  )}
                </li>
              ))}
            </ul>
          </div>
        ) : null}

        {owner.fromCache && owner.checkedAt ? (
          <p className="text-xs text-[var(--text-muted)]">
            Worked out at {owner.checkedAt.slice(0, 16).replace("T", " ")} UTC and reused: LenderLens keeps a
            website&apos;s result for 24 hours, so the same site gets the same answer.
          </p>
        ) : null}

        {owner.status !== "COMPLETED" ? (
          <p className="text-xs text-[var(--text-muted)]">Status: {owner.status}</p>
        ) : null}
      </div>
    </Panel>
  );
}

const STANDING_WORDS: Record<string, string> = {
  registered: "registered with the RBI",
  bank: "in the RBI's list of banks",
  cancelled: "registration cancelled by the RBI",
  cancellation_record: "in the RBI's cancellation record",
};

/**
 * The lenders RBI's directory of digital lending apps lists for this site or
 * app, each with its RBI record (when its name matches one exactly) and its
 * official complaint contact. Only what the directory and the RBI's lists say.
 */
function DirectoryLenders({ directory }: { directory: DirectoryMatch }) {
  return (
    <div>
      <p className="eyebrow">
        Lenders listing it in RBI&apos;s directory ({directory.lenders.length})
      </p>
      <ul className="mt-1.5 space-y-2.5">
        {directory.lenders.map((lender) => (
          <li key={lender.record?.id ?? lender.name} className="text-[0.8125rem] leading-relaxed">
            <span className="font-medium text-[var(--text-primary)]">{lender.name}</span>
            <span className="text-[var(--text-muted)]">
              {" "}
              — {lender.lenderType || "Lender"}
              {lender.record
                ? `, ${STANDING_WORDS[lender.record.standing] ?? lender.record.standing}${lender.record.cin ? `, CIN ${lender.record.cin}` : ""}`
                : ", name not matched to an RBI record"}
            </span>
            {lender.complaintEmails.length > 0 ? (
              <span className="block text-xs text-[var(--text-secondary)]">
                Official complaint contact:{" "}
                {lender.complaintEmails.map((email, i) => (
                  <span key={email}>
                    {i > 0 ? ", " : ""}
                    <a href={`mailto:${email}`} className={linkClass}>
                      {email}
                    </a>
                  </span>
                ))}
              </span>
            ) : null}
            <span className="block break-all text-xs text-[var(--text-muted)]">
              Listed as: {[...new Set(lender.apps.map((entry) => entry.app))].join(", ")}
              {(() => {
                const owners = [...new Set(lender.apps.map((entry) => entry.appOwner))].filter(
                  (name) => name && !/^self[\s-]*owned/i.test(name),
                );
                return owners.length > 0 ? ` (run by ${owners.join(", ")})` : "";
              })()}
            </span>
          </li>
        ))}
      </ul>
      <p className="mt-2 text-xs text-[var(--text-muted)]">
        Source: {directory.source.label}, exported from rbi.org.in on {directory.source.asOf}.
      </p>
    </div>
  );
}
