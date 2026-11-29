import { STATUS_WORDS } from "@/lib/site-identity/types";
import type { WebsiteOwnerFindings } from "@/lib/website-owner/types";

import { Callout, Panel, PanelHeader } from "./ui";

/**
 * Who owns this website, as LenderLens worked it out: from the domain the
 * RBI records, or from the CINs and registered names printed on the site.
 * Every line here is a fact read from the RBI data or the site. No score.
 */
export function WebsiteOwnerPanel({ owner }: { owner: WebsiteOwnerFindings }) {
  const read = owner.pages.filter((page) => page.ok).length;
  const hint =
    owner.foundBy === "domain"
      ? `Matched from the RBI's records alone; the site itself was not read.`
      : owner.status === "COMPLETED"
        ? `LenderLens read ${read === 1 ? "1 page" : `${read} pages`} of ${owner.hostname} and looked for CINs and registered names.`
        : `LenderLens tried to read ${owner.hostname}.`;
  const tone = owner.verdict === "red" ? "error" : owner.verdict === "gray" ? "info" : null;

  return (
    <Panel className="overflow-hidden">
      <PanelHeader eyebrow="This website" title="Who owns it" hint={hint} />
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

        {owner.cins.length > 0 || owner.namesFound.length > 0 ? (
          <dl className="grid gap-2 text-[0.8125rem] sm:grid-cols-2">
            <div>
              <dt className="eyebrow">CINs on the site</dt>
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

        {owner.pages.length > 0 ? (
          <div>
            <p className="eyebrow">Pages read</p>
            <ul className="mt-1.5 space-y-1">
              {owner.pages.map((page) => (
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

        {owner.status !== "COMPLETED" ? (
          <p className="text-xs text-[var(--text-muted)]">Status: {owner.status}</p>
        ) : null}
      </div>
    </Panel>
  );
}
