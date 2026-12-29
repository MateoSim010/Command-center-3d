import type { ResearchDetail } from '@acc/contracts';

const KIND_LABEL: Record<string, string> = {
  general: 'General',
  scientific: 'Scientific',
  technical: 'Technical',
  market: 'Market',
  product: 'Product',
  fact_check: 'Fact check',
};

const MARK = { verified: '✓', not_found: '✗ quote not found', unknown_source: '✗ unknown source' };

/** A YAML string, quoted so any text is safe in front matter. */
const yaml = (s: string) => JSON.stringify(s);

/**
 * The report as a Markdown note: front matter for Obsidian, findings with numbered citations and
 * whether each quote was found, contradictions, open questions and the list of sources with
 * when they were read and the hash of what was read.
 */
export function researchMarkdown(d: ResearchDetail): string {
  const { research: r, sources } = d;
  const report = r.report;
  const lines: string[] = [
    '---',
    `title: ${yaml(report?.title ?? r.question)}`,
    `question: ${yaml(r.question)}`,
    `kind: ${r.kind}`,
    `date: ${r.createdAt.slice(0, 10)}`,
    `model: ${yaml(r.run.model ?? '')}`,
    `research_id: ${r.id}`,
    ...(r.verification
      ? [`quotes_verified: ${r.verification.verified}/${r.verification.total}`]
      : []),
    'tags: [research]',
    '---',
    '',
    `# ${report?.title ?? r.question}`,
    '',
    `> ${r.question.replace(/\n/g, '\n> ')}`,
    '',
    `${KIND_LABEL[r.kind] ?? r.kind} research · ${r.createdAt.slice(0, 10)} · ${sources.length} sources${r.verification ? ` · ${r.verification.verified} of ${r.verification.total} quotes found in their source` : ''}`,
    '',
  ];
  if (!report) {
    lines.push('No report was handed in.', '');
  } else {
    if (report.verdict) lines.push(`**Verdict:** ${report.verdict.replace(/_/g, ' ')}`, '');
    lines.push('## Summary', '', report.summary, '', '## Findings', '');
    report.findings.forEach((f, i) => {
      const cites = f.citations.map((c) => `[${c.source}]`).join('');
      lines.push(`${i + 1}. ${f.claim} ${cites} _(confidence: ${f.confidence})_`);
      f.citations.forEach((c, j) => {
        const state = r.verification?.citations[i]?.[j];
        lines.push(`    - [${c.source}] “${c.quote}”${state ? ` ${MARK[state]}` : ''}`);
      });
    });
    lines.push('');
    if (report.contradictions.length) {
      lines.push('## Contradictions', '');
      for (const c of report.contradictions) {
        lines.push(`- **${c.about}** ${c.sources.map((n) => `[${n}]`).join('')}: ${c.explanation}`);
      }
      lines.push('');
    }
    if (report.open_questions.length) {
      lines.push('## Open questions', '', ...report.open_questions.map((q) => `- ${q}`), '');
    }
  }
  lines.push('## Sources', '');
  for (const s of sources) {
    const rating = s.rating
      ? ` · rated ${s.rating}/5${s.ratingReason ? `: ${s.ratingReason}` : ''}`
      : '';
    const published = s.signals.published ? ` · published ${s.signals.published}` : '';
    lines.push(
      `${s.n}. [${(s.title || s.domain).replace(/[[\]]/g, '')}](${s.finalUrl}) · ${s.domain} (${s.signals.kind})${published}${rating}`,
      `    - Read ${s.fetchedAt.slice(0, 16).replace('T', ' ')} UTC · sha256 ${s.contentHash.slice(0, 16)}`,
    );
  }
  lines.push('');
  return lines.join('\n');
}
