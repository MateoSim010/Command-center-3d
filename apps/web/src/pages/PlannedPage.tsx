import type { Section } from '../sections.js';
import { PlannedBadge } from '../components/ui.js';
import { useT } from '../i18n/index.js';

/**
 * Shown for sections that are not built yet (spec Rule 5: never present unbuilt
 * functionality as working).
 */
export function PlannedPage({ section }: { section: Section }) {
  const Icon = section.icon;
  const t = useT();
  return (
    <div className="mx-auto flex min-h-full max-w-lg flex-col items-center justify-center gap-4 px-6 text-center">
      <div className="rounded-2xl border border-line bg-surface p-4">
        <Icon className="size-6 text-muted" aria-hidden />
      </div>
      <h1 className="text-2xl font-semibold">{t(section.label)}</h1>
      <PlannedBadge>{t('planned.badge', { phase: section.planned?.phase ?? '' })}</PlannedBadge>
      <p className="text-sm leading-relaxed text-muted">
        {section.planned && t(section.planned.description)}
      </p>
    </div>
  );
}
