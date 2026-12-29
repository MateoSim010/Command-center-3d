/** Colour for one line of a unified diff. */
export const LINE_STYLE = (line: string) =>
  line.startsWith('+++') || line.startsWith('---')
    ? 'text-faint'
    : line.startsWith('+')
      ? 'bg-ok/10 text-ok'
      : line.startsWith('-')
        ? 'bg-danger/10 text-danger'
        : line.startsWith('@@')
          ? 'text-accent'
          : '';

/** A unified diff, coloured by line. */
export function PatchView({ patch, testId }: { patch: string; testId?: string }) {
  return (
    <pre
      data-testid={testId}
      className="max-h-[60vh] overflow-auto rounded-xl border border-line bg-bg py-2 font-mono text-xs leading-relaxed"
    >
      {patch.split('\n').map((line, i) => (
        <div key={i} className={`px-3 ${LINE_STYLE(line)}`}>
          {line || ' '}
        </div>
      ))}
    </pre>
  );
}
