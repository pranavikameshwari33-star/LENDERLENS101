import type { Verdict } from "@/lib/verify/types";
import { STATUS_WORDS, type SiteIdentityResult } from "@/lib/site-identity/types";

import { Callout, Panel, PanelHeader } from "./ui";

/**
 * What the lender's own website shows: the CIN and registered name it prints,
 * compared exactly with the RBI record.
 *
 * It sits below the verification and is written as a footnote to it. It never
 * carries a verdict of its own and there is no score: the only thing it can do
 * to the banner is lower a GREEN (see `verify/headline.ts`), and when it does,
 * the reason is the first finding shown here.
 */
export function SiteIdentityPanel({
  siteIdentity,
  verdict,
}: {
  siteIdentity: SiteIdentityResult;
  verdict: Verdict;
}) {
  const { status, hostname, record, pages, findings, caution, outcome } = siteIdentity;
  const read = pages.filter((page) => page.ok).length;

  const hint =
    status !== "COMPLETED"
      ? `LenderLens tried to read ${hostname}.`
      : record
        ? `LenderLens read ${read === 1 ? "1 page" : `${read} pages`} of ${hostname} and compared ` +
          `${read === 1 ? "it" : "them"} with the RBI record for ${record.name}.`
        : `LenderLens read ${read === 1 ? "1 page" : `${read} pages`} of ${hostname} and looked for a CIN.`;

  return (
    <Panel className="mt-4 overflow-hidden">
      <PanelHeader eyebrow="The lender's website" title="What the website shows" hint={hint} />

      <div className="space-y-3 px-5 py-4">
        {status !== "COMPLETED" ? (
          <Callout tone="info">
            The website could not be read: {STATUS_WORDS[status]}. The result above is unchanged.
            <span className="mt-1 block text-xs text-[var(--text-muted)]">Status: {status}</span>
          </Callout>
        ) : (
          <>
            {caution ? (
              <Callout tone="warning" title="Caution">
                {findings[0]}
              </Callout>
            ) : null}

            <ul className="space-y-2">
              {(caution ? findings.slice(1) : findings).map((finding) => (
                <li
                  key={finding}
                  className="flex gap-2.5 text-[0.875rem] leading-relaxed text-[var(--text-secondary)]"
                >
                  <span aria-hidden="true" className="mt-2 h-1 w-1 shrink-0 rounded-full bg-[var(--signal-neutral)]" />
                  <span>{finding}</span>
                </li>
              ))}
            </ul>

            {outcome === "confirms" && verdict === "green" ? (
              <p className="text-[0.8125rem] leading-relaxed text-[var(--text-muted)]">
                This agrees with the result above.
              </p>
            ) : null}

            {outcome === "confirms" && verdict !== "green" ? (
              <p className="text-[0.8125rem] leading-relaxed text-[var(--text-muted)]">
                This does not change the result above. Anyone can copy a registered company&apos;s CIN
                onto a website, so a CIN on the site cannot show who is contacting you.
              </p>
            ) : null}

            {outcome === "unverified_claim" ? (
              <p className="text-[0.8125rem] leading-relaxed text-[var(--text-muted)]">
                An unverified claim does not change the result above.
              </p>
            ) : null}
          </>
        )}

        {pages.length > 0 ? (
          <div>
            <p className="eyebrow">Pages read</p>
            <ul className="mt-1.5 space-y-1">
              {pages.map((page) => (
                <li key={page.url} className="break-all text-xs leading-relaxed text-[var(--text-muted)]">
                  {page.ok ? (
                    <a
                      href={page.url}
                      target="_blank"
                      rel="noopener noreferrer nofollow"
                      className="underline decoration-[var(--border-strong)] underline-offset-2 hover:text-[var(--text-secondary)]"
                    >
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
      </div>
    </Panel>
  );
}
