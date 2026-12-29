import type { Budget } from '@acc/contracts';
import { type FormEvent, useState } from 'react';
import { useRemoveBudget, useSetBudget } from '../api/usage.js';
import { formatUsd } from '../format.js';
import { type MessageKey, useErrorText, useT } from '../i18n/index.js';
import { Button, FormError, TextField } from './ui.js';

const STATE_TEXT: Record<Budget['state'], MessageKey> = {
  ok: 'budget.ok',
  warning: 'budget.warning',
  exceeded: 'budget.exceeded',
};

function BudgetMeter({ budget }: { budget: Budget }) {
  const t = useT();
  const pct = Math.min(100, (budget.spentUsd / budget.monthlyLimitUsd) * 100);
  const color =
    budget.state === 'exceeded'
      ? 'bg-danger'
      : budget.state === 'warning'
        ? 'bg-warn'
        : 'bg-accent';
  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex items-baseline justify-between text-sm">
        <span>
          {formatUsd(budget.spentUsd)}{' '}
          <span className="text-muted">
            {t('budget.ofThisMonth', { limit: formatUsd(budget.monthlyLimitUsd) })}
          </span>
        </span>
        <span className="text-xs text-muted" data-testid="budget-state">
          {t(STATE_TEXT[budget.state])}
        </span>
      </div>
      <div
        className="h-1.5 overflow-hidden rounded-full bg-raised"
        role="meter"
        aria-label={t('budget.used')}
        aria-valuemin={0}
        aria-valuemax={budget.monthlyLimitUsd}
        aria-valuenow={budget.spentUsd}
      >
        <div className={`h-full ${color}`} style={{ width: `${pct}%` }} />
      </div>
      <p className="text-xs text-faint">
        {budget.hardLimit ? t('budget.hard') : t('budget.soft')}{' '}
        {t('budget.alertAt', { pct: budget.alertThresholdPct })}
      </p>
    </div>
  );
}

/** Shows and edits one monthly budget (global when projectId is null). */
export function BudgetEditor({
  projectId,
  budget,
}: {
  projectId: string | null;
  budget: Budget | undefined;
}) {
  const t = useT();
  const errorText = useErrorText();
  const save = useSetBudget(projectId);
  const remove = useRemoveBudget(projectId);
  const [editing, setEditing] = useState(false);
  const [limit, setLimit] = useState('');
  const [threshold, setThreshold] = useState('80');
  const [hard, setHard] = useState(true);

  const open = () => {
    setLimit(budget ? String(budget.monthlyLimitUsd) : '');
    setThreshold(String(budget?.alertThresholdPct ?? 80));
    setHard(budget?.hardLimit ?? true);
    setEditing(true);
  };

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    try {
      await save.mutateAsync({
        monthlyLimitUsd: Number(limit),
        alertThresholdPct: Number(threshold),
        hardLimit: hard,
      });
      setEditing(false);
    } catch {
      // Shown below.
    }
  };

  if (editing) {
    return (
      <form onSubmit={(e) => void submit(e)} className="flex flex-col gap-3">
        <div className="grid grid-cols-2 gap-3">
          <TextField
            label={t('budget.limit')}
            type="number"
            min="0.01"
            step="0.01"
            required
            value={limit}
            onChange={(e) => setLimit(e.target.value)}
          />
          <TextField
            label={t('budget.alertPct')}
            type="number"
            min="1"
            max="100"
            required
            value={threshold}
            onChange={(e) => setThreshold(e.target.value)}
          />
        </div>
        <label className="flex items-center gap-2 text-sm text-muted">
          <input type="checkbox" checked={hard} onChange={(e) => setHard(e.target.checked)} />
          {t('budget.block')}
        </label>
        <FormError message={errorText(save.error)} />
        <div className="flex gap-2">
          <Button type="submit" disabled={save.isPending}>
            {t('budget.save')}
          </Button>
          <Button variant="ghost" onClick={() => setEditing(false)}>
            {t('common.cancel')}
          </Button>
        </div>
      </form>
    );
  }

  return (
    <div className="flex flex-col gap-3">
      {budget ? (
        <BudgetMeter budget={budget} />
      ) : (
        <p className="text-sm text-faint">{t('budget.none')}</p>
      )}
      <FormError message={errorText(remove.error)} />
      <div className="flex gap-2">
        <Button variant="ghost" className="px-2.5 py-1.5 text-xs" onClick={open}>
          {budget ? t('budget.change') : t('budget.set')}
        </Button>
        {budget && (
          <Button
            variant="ghost"
            className="px-2.5 py-1.5 text-xs"
            onClick={() => remove.mutate()}
            disabled={remove.isPending}
          >
            {t('budget.remove')}
          </Button>
        )}
      </div>
    </div>
  );
}
