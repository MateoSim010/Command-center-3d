import type { CitationState, ReportVerification, ResearchReport } from '@acc/contracts';

/**
 * Text as compared for quotes: case, accents, quote marks, dashes, ellipses and spacing do not
 * count, so a faithful quote is found even when the page typesets it differently.
 */
export function normalizeForQuote(text: string): string {
  return (
    text
      .normalize('NFKD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase()
      // Quote marks do not count: pages and quotes set them differently.
      .replace(/[‘’‚‛′`'“”„‟″"«»]/g, '')
      .replace(/[‐‑‒–—―−]/g, '-')
      .replace(/…/g, '...')
      .replace(/\s+/g, ' ')
      .trim()
  );
}

/** A quote counts when it occurs in the source; "..." in a quote may skip text in between. */
export function quoteFound(sourceText: string, quote: string): boolean {
  const source = normalizeForQuote(sourceText);
  const parts = normalizeForQuote(quote)
    .split(/\s*(?:\.\.\.|\[\.\.\.\])\s*/)
    .map((p) => p.trim())
    .filter((p) => p.length > 0);
  if (parts.length === 0) return false;
  let from = 0;
  for (const part of parts) {
    const at = source.indexOf(part, from);
    if (at < 0) return false;
    from = at + part.length;
  }
  return true;
}

/** Checks every citation of a report against the text of the sources this research read. */
export function verifyReport(
  report: Pick<ResearchReport, 'findings'>,
  sources: ReadonlyMap<number, string>,
): ReportVerification {
  let verified = 0;
  let total = 0;
  let unsupported = 0;
  const citations = report.findings.map((finding) => {
    const states = finding.citations.map((c): CitationState => {
      total++;
      const text = sources.get(c.source);
      if (text === undefined) return 'unknown_source';
      if (!quoteFound(text, c.quote)) return 'not_found';
      verified++;
      return 'verified';
    });
    if (!states.includes('verified')) unsupported++;
    return states;
  });
  return { citations, verified, total, unsupported };
}

/** What the researcher is told after handing in a report: the check, and what to fix. */
export function verificationMessage(
  report: Pick<ResearchReport, 'findings'>,
  v: ReportVerification,
): string {
  const lines = [`Report saved. ${v.verified} of ${v.total} quotes were found in their sources.`];
  report.findings.forEach((f, i) => {
    f.citations.forEach((c, j) => {
      const state = v.citations[i]?.[j];
      if (state === 'not_found') {
        lines.push(
          `- Finding ${i + 1}, source [${c.source}]: the quote was not found in that page. Copy the exact words from the page, or remove the citation.`,
        );
      } else if (state === 'unknown_source') {
        lines.push(
          `- Finding ${i + 1}: there is no source [${c.source}] in this research. Cite only pages you read with read_web_page.`,
        );
      }
    });
  });
  lines.push(
    v.verified === v.total
      ? 'All quotes check out. Now give your final answer: a short summary for the owner.'
      : 'Correct these and call submit_report again with the whole report, or explain in your final answer why they stay.',
  );
  return lines.join('\n');
}
