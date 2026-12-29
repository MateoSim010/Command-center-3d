import { DECISION_TRANSITIONS, type DecisionStatus, isDecisionEditable } from '@acc/contracts';
import { ArrowLeft } from 'lucide-react';
import { type FormEvent, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import {
  useDecision,
  useDecisionStatus,
  useSupersedeDecision,
  useUpdateDecision,
} from '../api/decisions.js';
import {
  cleanDraft,
  DECISION_STATUS_LABEL,
  DecisionFields,
  DecisionStatusBadge,
  draftOf,
  type DecisionDraft,
} from '../components/Decisions.js';
import { Button, Card, FormError } from '../components/ui.js';
import { relativeTime } from '../format.js';
import { type MessageKey, useErrorText, usePreferences, useT } from '../i18n/index.js';

const ACTION_LABEL: Record<Exclude<DecisionStatus, 'superseded'>, MessageKey> = {
  proposed: 'decisions.action.proposed',
  under_review: 'decisions.action.under_review',
  approved: 'decisions.action.approved',
  rejected: 'decisions.action.rejected',
  deprecated: 'decisions.action.deprecated',
};

/** One decision: what, why, rejected options, its history, and what can be done with it. */
export function DecisionPage() {
  const { id = '' } = useParams();
  // A new decision (after replacing one) starts with a fresh page, not the open form.
  return <DecisionView key={id} id={id} />;
}

function DecisionView({ id }: { id: string }) {
  const t = useT();
  const errorText = useErrorText();
  const navigate = useNavigate();
  const { language } = usePreferences();
  const detail = useDecision(id);
  const setStatus = useDecisionStatus(id);
  const update = useUpdateDecision(id);
  const supersede = useSupersedeDecision(id);
  const [note, setNote] = useState('');
  const [mode, setMode] = useState<'view' | 'edit' | 'supersede'>('view');
  const [draft, setDraft] = useState<DecisionDraft | null>(null);

  if (detail.isError) {
    return (
      <div className="mx-auto max-w-3xl px-6 py-10">
        <FormError message={errorText(detail.error)} />
      </div>
    );
  }
  const d = detail.data?.decision;
  const events = detail.data?.events ?? [];
  if (!d) return null;
  const next = DECISION_TRANSITIONS[d.status].filter(
    (s): s is Exclude<DecisionStatus, 'superseded'> => s !== 'superseded',
  );
  const open = (m: 'edit' | 'supersede') => {
    setDraft(draftOf(d));
    setMode(m);
  };
  const save = (e: FormEvent) => {
    e.preventDefault();
    if (!draft) return;
    if (mode === 'edit') {
      update.mutate(cleanDraft(draft), { onSuccess: () => setMode('view') });
    } else {
      supersede.mutate(
        { ...cleanDraft(draft), ...(note.trim() && { note: note.trim() }) },
        { onSuccess: (created) => void navigate(`/decisions/${created.id}`) },
      );
    }
  };

  return (
    <div className="mx-auto flex max-w-3xl flex-col gap-6 px-6 py-10">
      <Link
        to={`/projects/${d.projectId}`}
        className="flex items-center gap-2 text-sm text-muted hover:text-fg"
      >
        <ArrowLeft className="size-4" aria-hidden /> {t('decisions.backToProject')}
      </Link>
      <div className="flex items-start justify-between gap-4">
        <h1 className="text-xl font-semibold">{d.title}</h1>
        <DecisionStatusBadge status={d.status} />
      </div>

      {mode === 'view' ? (
        <Card className="flex flex-col gap-4 text-sm">
          <section>
            <h2 className="text-xs text-faint">{t('decisions.field.decision')}</h2>
            <p className="mt-1 whitespace-pre-wrap">{d.decision}</p>
          </section>
          {d.reasons && (
            <section>
              <h2 className="text-xs text-faint">{t('decisions.field.reasons')}</h2>
              <p className="mt-1 whitespace-pre-wrap text-muted">{d.reasons}</p>
            </section>
          )}
          {d.context && (
            <section>
              <h2 className="text-xs text-faint">{t('decisions.field.context')}</h2>
              <p className="mt-1 whitespace-pre-wrap text-muted">{d.context}</p>
            </section>
          )}
          {d.alternatives.length > 0 && (
            <section>
              <h2 className="text-xs text-faint">{t('decisions.field.alternatives')}</h2>
              <ul className="mt-1 flex flex-col gap-1">
                {d.alternatives.map((a, i) => (
                  <li key={i} className="text-muted">
                    <span className="text-fg">{a.option}</span>
                    {a.reason && <> — {a.reason}</>}
                  </li>
                ))}
              </ul>
            </section>
          )}
          <p className="text-xs text-faint">
            {d.source.kind === 'agent_run' && d.source.id ? (
              <Link to={`/activity/runs/${d.source.id}`} className="text-accent hover:underline">
                {t('decisions.proposedByRun')}
              </Link>
            ) : (
              t('decisions.byYou')
            )}
            {d.decidedAt &&
              ` · ${t('decisions.decided', { when: relativeTime(d.decidedAt, new Date(), language) })}`}
          </p>
          {d.supersededBy && (
            <Link
              to={`/decisions/${d.supersededBy}`}
              className="text-sm text-accent hover:underline"
            >
              {t('decisions.seeReplacement')}
            </Link>
          )}
          {d.supersedes && (
            <Link to={`/decisions/${d.supersedes}`} className="text-sm text-accent hover:underline">
              {t('decisions.seeReplaced')}
            </Link>
          )}
        </Card>
      ) : (
        <Card>
          <form onSubmit={save} className="flex flex-col gap-3">
            <h2 className="font-medium">
              {mode === 'edit' ? t('decisions.edit') : t('decisions.supersede')}
            </h2>
            {mode === 'supersede' && (
              <p className="text-xs text-faint">{t('decisions.supersedeHint')}</p>
            )}
            {draft && <DecisionFields draft={draft} onChange={setDraft} />}
            {mode === 'supersede' && (
              <input
                className="rounded-lg border border-line bg-bg px-3 py-2.5 text-sm"
                aria-label={t('decisions.note')}
                placeholder={t('decisions.note')}
                value={note}
                onChange={(e) => setNote(e.target.value)}
              />
            )}
            <div className="flex gap-2">
              <Button
                type="submit"
                disabled={
                  !draft?.title.trim() ||
                  !draft.decision.trim() ||
                  update.isPending ||
                  supersede.isPending
                }
              >
                {mode === 'edit' ? t('decisions.save') : t('decisions.supersedeSave')}
              </Button>
              <Button variant="ghost" onClick={() => setMode('view')}>
                {t('decisions.cancel')}
              </Button>
            </div>
            <FormError message={errorText(update.error ?? supersede.error)} />
          </form>
        </Card>
      )}

      {mode === 'view' && (next.length > 0 || d.status === 'approved') && (
        <Card className="flex flex-col gap-3">
          <input
            className="rounded-lg border border-line bg-bg px-3 py-2.5 text-sm"
            aria-label={t('decisions.note')}
            placeholder={t('decisions.note')}
            value={note}
            onChange={(e) => setNote(e.target.value)}
          />
          <div className="flex flex-wrap gap-2">
            {next.map((s) => (
              <Button
                key={s}
                variant={s === 'approved' ? 'primary' : 'ghost'}
                className="px-3 py-2 text-sm"
                disabled={setStatus.isPending}
                onClick={() =>
                  setStatus.mutate(
                    { status: s, ...(note.trim() && { note: note.trim() }) },
                    { onSuccess: () => setNote('') },
                  )
                }
              >
                {t(ACTION_LABEL[s])}
              </Button>
            ))}
            {isDecisionEditable(d.status) && (
              <Button variant="ghost" className="px-3 py-2 text-sm" onClick={() => open('edit')}>
                {t('decisions.edit')}
              </Button>
            )}
            {d.status === 'approved' && (
              <Button
                variant="ghost"
                className="px-3 py-2 text-sm"
                onClick={() => open('supersede')}
              >
                {t('decisions.supersede')}
              </Button>
            )}
          </div>
          {d.status === 'approved' && (
            <p className="text-xs text-faint">{t('decisions.fixedHint')}</p>
          )}
          <FormError message={errorText(setStatus.error)} />
        </Card>
      )}

      <Card>
        <h2 className="font-medium">{t('decisions.history')}</h2>
        <ol
          className="mt-3 flex flex-col gap-2 border-l border-line pl-3 text-sm"
          data-testid="decision-history"
        >
          {events.map((e) => (
            <li key={e.id}>
              <span className="text-muted">
                {e.kind === 'created'
                  ? t('decisions.event.created', {
                      status: t(DECISION_STATUS_LABEL[e.toStatus ?? 'proposed']),
                    })
                  : e.kind === 'edited'
                    ? t('decisions.event.edited', {
                        fields: Object.keys(e.changes ?? {})
                          .map((f) => t(`decisions.field.${f}` as MessageKey))
                          .join(', '),
                      })
                    : t('decisions.event.status', {
                        status: t(DECISION_STATUS_LABEL[e.toStatus ?? 'proposed']),
                      })}
              </span>
              {e.actorType === 'agent' && (
                <span className="text-faint"> · {t('decisions.byAgent')}</span>
              )}
              <span className="text-faint">
                {' '}
                · {relativeTime(e.createdAt, new Date(), language)}
              </span>
              {e.note && <p className="text-xs text-faint">“{e.note}”</p>}
            </li>
          ))}
        </ol>
      </Card>
    </div>
  );
}
