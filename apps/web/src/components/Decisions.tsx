import type { Decision, DecisionAlternative, DecisionStatus } from '@acc/contracts';
import { Plus, Scale, X } from 'lucide-react';
import { type FormEvent, useId, useState } from 'react';
import { Link } from 'react-router';
import { useCreateDecision, useDecisions } from '../api/decisions.js';
import { relativeTime } from '../format.js';
import { type MessageKey, useErrorText, usePreferences, useT } from '../i18n/index.js';
import { Button, Card, FormError } from './ui.js';

const fieldClass =
  'rounded-lg border border-line bg-bg px-3 py-2.5 text-sm text-fg focus:border-accent focus:outline-none';

export const DECISION_STATUS_LABEL: Record<DecisionStatus, MessageKey> = {
  proposed: 'decisions.status.proposed',
  under_review: 'decisions.status.under_review',
  approved: 'decisions.status.approved',
  rejected: 'decisions.status.rejected',
  superseded: 'decisions.status.superseded',
  deprecated: 'decisions.status.deprecated',
};

const STATUS_STYLE: Record<DecisionStatus, string> = {
  proposed: 'border-warn/50 text-warn',
  under_review: 'border-warn/50 text-warn',
  approved: 'border-ok/40 text-ok',
  rejected: 'border-danger/40 text-danger',
  superseded: 'border-line text-faint',
  deprecated: 'border-line text-faint',
};

export function DecisionStatusBadge({ status }: { status: DecisionStatus }) {
  const t = useT();
  return (
    <span
      className={`shrink-0 rounded-full border px-2 py-0.5 text-xs ${STATUS_STYLE[status]}`}
      data-testid="decision-status"
    >
      {t(DECISION_STATUS_LABEL[status])}
    </span>
  );
}

export interface DecisionDraft {
  title: string;
  context: string;
  decision: string;
  reasons: string;
  alternatives: DecisionAlternative[];
}

export const emptyDraft = (): DecisionDraft => ({
  title: '',
  context: '',
  decision: '',
  reasons: '',
  alternatives: [],
});

export const draftOf = (d: Decision): DecisionDraft => ({
  title: d.title,
  context: d.context,
  decision: d.decision,
  reasons: d.reasons,
  alternatives: d.alternatives,
});

/** The fields of a decision: used to record, edit and supersede one. */
export function DecisionFields({
  draft,
  onChange,
}: {
  draft: DecisionDraft;
  onChange: (next: DecisionDraft) => void;
}) {
  const t = useT();
  const id = useId();
  const set = <K extends keyof DecisionDraft>(key: K, value: DecisionDraft[K]) =>
    onChange({ ...draft, [key]: value });
  const setAlt = (i: number, alt: DecisionAlternative) =>
    set(
      'alternatives',
      draft.alternatives.map((a, j) => (j === i ? alt : a)),
    );

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-col gap-1.5">
        <label className="text-sm text-muted" htmlFor={`${id}-title`}>
          {t('decisions.field.title')}
        </label>
        <input
          id={`${id}-title`}
          className={fieldClass}
          value={draft.title}
          maxLength={200}
          onChange={(e) => set('title', e.target.value)}
          placeholder={t('decisions.field.titlePlaceholder')}
        />
      </div>
      <div className="flex flex-col gap-1.5">
        <label className="text-sm text-muted" htmlFor={`${id}-decision`}>
          {t('decisions.field.decision')}
        </label>
        <textarea
          id={`${id}-decision`}
          rows={2}
          className={fieldClass}
          value={draft.decision}
          onChange={(e) => set('decision', e.target.value)}
        />
      </div>
      <div className="flex flex-col gap-1.5">
        <label className="text-sm text-muted" htmlFor={`${id}-reasons`}>
          {t('decisions.field.reasons')}
        </label>
        <textarea
          id={`${id}-reasons`}
          rows={2}
          className={fieldClass}
          value={draft.reasons}
          onChange={(e) => set('reasons', e.target.value)}
        />
      </div>
      <div className="flex flex-col gap-1.5">
        <label className="text-sm text-muted" htmlFor={`${id}-context`}>
          {t('decisions.field.context')}
        </label>
        <textarea
          id={`${id}-context`}
          rows={2}
          className={fieldClass}
          value={draft.context}
          onChange={(e) => set('context', e.target.value)}
        />
      </div>
      <fieldset className="flex flex-col gap-2">
        <legend className="mb-1.5 text-sm text-muted">{t('decisions.field.alternatives')}</legend>
        {draft.alternatives.map((a, i) => (
          <div
            key={i}
            className="flex flex-col gap-2 rounded-lg border border-line p-2 sm:flex-row"
          >
            <input
              className={`${fieldClass} sm:w-2/5`}
              aria-label={t('decisions.field.option')}
              placeholder={t('decisions.field.option')}
              value={a.option}
              onChange={(e) => setAlt(i, { ...a, option: e.target.value })}
            />
            <input
              className={`${fieldClass} min-w-0 flex-1`}
              aria-label={t('decisions.field.whyNot')}
              placeholder={t('decisions.field.whyNot')}
              value={a.reason}
              onChange={(e) => setAlt(i, { ...a, reason: e.target.value })}
            />
            <button
              type="button"
              className="self-end rounded-lg p-2 text-muted hover:text-danger sm:self-center"
              aria-label={t('decisions.field.removeOption')}
              onClick={() =>
                set(
                  'alternatives',
                  draft.alternatives.filter((_, j) => j !== i),
                )
              }
            >
              <X className="size-4" aria-hidden />
            </button>
          </div>
        ))}
        {draft.alternatives.length < 20 && (
          <button
            type="button"
            className="flex items-center gap-1 self-start text-sm text-accent hover:underline"
            onClick={() => set('alternatives', [...draft.alternatives, { option: '', reason: '' }])}
          >
            <Plus className="size-3.5" aria-hidden /> {t('decisions.field.addOption')}
          </button>
        )}
      </fieldset>
    </div>
  );
}

/** Alternatives without an option are left out when saving. */
export const cleanDraft = (d: DecisionDraft): DecisionDraft => ({
  ...d,
  alternatives: d.alternatives
    .map((a) => ({ option: a.option.trim(), reason: a.reason.trim() }))
    .filter((a) => a.option),
});

const isReady = (d: DecisionDraft) => d.title.trim() !== '' && d.decision.trim() !== '';

function NewDecision({ projectId, onDone }: { projectId: string; onDone: () => void }) {
  const t = useT();
  const errorText = useErrorText();
  const create = useCreateDecision(projectId);
  const [draft, setDraft] = useState(emptyDraft);
  const [decided, setDecided] = useState(false);

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!isReady(draft)) return;
    create.mutate(
      { ...cleanDraft(draft), status: decided ? 'approved' : 'proposed' },
      { onSuccess: onDone },
    );
  };

  return (
    <form onSubmit={submit} className="mt-3 flex flex-col gap-3 rounded-xl border border-line p-3">
      <DecisionFields draft={draft} onChange={setDraft} />
      <label className="flex items-center gap-2 text-sm text-muted">
        <input type="checkbox" checked={decided} onChange={(e) => setDecided(e.target.checked)} />
        {t('decisions.alreadyDecided')}
      </label>
      <div className="flex gap-2">
        <Button type="submit" disabled={!isReady(draft) || create.isPending}>
          {decided ? t('decisions.record') : t('decisions.propose')}
        </Button>
        <Button variant="ghost" onClick={onDone}>
          {t('decisions.cancel')}
        </Button>
      </div>
      <FormError message={errorText(create.error)} />
    </form>
  );
}

function DecisionItem({ d }: { d: Decision }) {
  const t = useT();
  const { language } = usePreferences();
  return (
    <li>
      <Link
        to={`/decisions/${d.id}`}
        className="block rounded-xl border border-line p-3 hover:border-accent/60"
        data-testid="decision-item"
      >
        <div className="flex items-start justify-between gap-3">
          <p className="min-w-0 text-sm font-medium">{d.title}</p>
          <DecisionStatusBadge status={d.status} />
        </div>
        <p className="mt-1 line-clamp-2 text-sm text-muted">{d.decision}</p>
        <p className="mt-1 text-xs text-faint">
          {d.source.kind === 'agent_run' ? `${t('decisions.byAgent')} · ` : ''}
          {relativeTime(d.decidedAt ?? d.updatedAt, new Date(), language)}
        </p>
      </Link>
    </li>
  );
}

/**
 * A project's decisions (M32, spec §6.6): what waits to be decided, what holds, and earlier
 * ones. Approved decisions are what chats and agents in the project are told to respect.
 */
export function DecisionsCard({ projectId, archived }: { projectId: string; archived: boolean }) {
  const t = useT();
  const list = useDecisions(projectId).data ?? [];
  const [adding, setAdding] = useState(false);
  const waiting = list.filter((d) => d.status === 'proposed' || d.status === 'under_review');
  const holding = list.filter((d) => d.status === 'approved');
  const earlier = list.filter((d) => ['rejected', 'superseded', 'deprecated'].includes(d.status));

  return (
    <Card>
      <div className="flex items-start justify-between gap-3">
        <div>
          <h2 className="flex items-center gap-2 font-medium">
            <Scale className="size-4 text-accent" aria-hidden /> {t('decisions.title')}
          </h2>
          <p className="mt-1 text-xs text-faint">{t('decisions.intro')}</p>
        </div>
        {!archived && !adding && (
          <Button
            variant="ghost"
            className="shrink-0 px-2.5 py-1.5 text-xs"
            onClick={() => setAdding(true)}
          >
            <Plus className="size-3.5" aria-hidden /> {t('decisions.new')}
          </Button>
        )}
      </div>
      {adding && <NewDecision projectId={projectId} onDone={() => setAdding(false)} />}
      {list.length === 0 && !adding && (
        <p className="mt-3 text-sm text-faint">{t('decisions.empty')}</p>
      )}
      {waiting.length > 0 && (
        <section className="mt-4">
          <h3 className="mb-2 text-xs font-medium uppercase tracking-wide text-faint">
            {t('decisions.waiting')}
          </h3>
          <ul className="flex flex-col gap-2">
            {waiting.map((d) => (
              <DecisionItem key={d.id} d={d} />
            ))}
          </ul>
        </section>
      )}
      {holding.length > 0 && (
        <section className="mt-4">
          <h3 className="mb-2 text-xs font-medium uppercase tracking-wide text-faint">
            {t('decisions.holding')}
          </h3>
          <ul className="flex flex-col gap-2">
            {holding.map((d) => (
              <DecisionItem key={d.id} d={d} />
            ))}
          </ul>
        </section>
      )}
      {earlier.length > 0 && (
        <details className="mt-4">
          <summary className="cursor-pointer text-xs font-medium uppercase tracking-wide text-faint">
            {t('decisions.earlier', { count: earlier.length })}
          </summary>
          <ul className="mt-2 flex flex-col gap-2">
            {earlier.map((d) => (
              <DecisionItem key={d.id} d={d} />
            ))}
          </ul>
        </details>
      )}
    </Card>
  );
}
