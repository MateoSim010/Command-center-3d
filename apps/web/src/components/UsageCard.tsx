import { useProviders } from '../api/providers.js';
import { useUsage } from '../api/usage.js';
import { formatUsd } from '../format.js';
import { useErrorText, usePreferences, useT } from '../i18n/index.js';
import { BudgetEditor } from './BudgetEditor.js';
import { Card, FormError } from './ui.js';

/** Month-to-date spend with breakdowns and the global budget (spec §29). */
export function UsageCard() {
  const t = useT();
  const errorText = useErrorText();
  const { language } = usePreferences();
  const tokens = new Intl.NumberFormat(language, { notation: 'compact' });
  const usage = useUsage();
  const providers = useProviders();
  const modelName = (id: string) =>
    providers.data?.flatMap((p) => p.models).find((m) => m.id === id)?.displayName ?? id;
  const u = usage.data;
  const month = u
    ? new Date(u.periodStart).toLocaleDateString(language, { month: 'long', timeZone: 'UTC' })
    : '';

  return (
    <Card>
      <h2 className="mb-1 font-medium">{t('usage.title')}</h2>
      <p className="mb-3 text-sm text-muted">{t('usage.intro')}</p>
      {usage.isPending && <p className="text-sm text-faint">{t('app.loading')}</p>}
      <FormError message={errorText(usage.error)} />
      {u && (
        <div className="flex flex-col gap-5">
          <div>
            <p className="text-3xl font-semibold tracking-tight" data-testid="usage-total">
              {formatUsd(u.total.costUsd)}
            </p>
            <p className="text-xs text-faint">
              {[
                t('usage.soFar', { month }),
                u.total.replies === 1
                  ? t('usage.repliesOne')
                  : t('usage.repliesMany', { count: u.total.replies }),
                t('usage.tokens', {
                  input: tokens.format(u.total.inputTokens),
                  output: tokens.format(u.total.outputTokens),
                }),
                ...(u.includesEstimates ? [t('usage.estimates')] : []),
              ].join(' · ')}
            </p>
          </div>

          {u.byModel.length > 0 && (
            <table className="w-full text-sm">
              <caption className="sr-only">{t('usage.byModel')}</caption>
              <thead>
                <tr className="text-left text-xs text-faint">
                  <th className="pb-1 font-normal">{t('usage.model')}</th>
                  <th className="pb-1 text-right font-normal">{t('usage.replies')}</th>
                  <th className="pb-1 text-right font-normal">{t('usage.cost')}</th>
                </tr>
              </thead>
              <tbody>
                {u.byModel.map((row) => (
                  <tr key={row.model} className="border-t border-line">
                    <td className="py-1.5">{modelName(row.model)}</td>
                    <td className="py-1.5 text-right text-muted">{row.replies}</td>
                    <td className="py-1.5 text-right">{formatUsd(row.costUsd)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}

          <div className="border-t border-line pt-4">
            <h3 className="mb-2 text-sm font-medium">{t('usage.globalBudget')}</h3>
            <BudgetEditor projectId={null} budget={u.budgets.find((b) => b.projectId === null)} />
          </div>
        </div>
      )}
    </Card>
  );
}
