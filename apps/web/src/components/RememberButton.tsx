import { MAX_MEMORY_TEXT } from '@acc/contracts';
import { Brain, Check } from 'lucide-react';
import { Link } from 'react-router';
import { useCreateMemory } from '../api/memories.js';
import { useErrorText, useT } from '../i18n/index.js';

/**
 * "Remember this" (M57): keeps a message of a conversation in the owner's memory, for this
 * project or (in the inbox) everywhere. Long messages keep their start.
 */
export function RememberButton({
  text,
  conversationId,
  projectId,
  className = '',
}: {
  text: string;
  conversationId: string;
  projectId: string | null;
  className?: string;
}) {
  const t = useT();
  const errorText = useErrorText();
  const create = useCreateMemory();
  if (create.isSuccess) {
    return (
      <span className={`flex items-center gap-1 text-xs text-faint ${className}`} role="status">
        <Check className="size-3.5" aria-hidden /> {t('memory.remembered')}{' '}
        <Link to="/memory" className="text-accent hover:underline">
          {t('memory.open')}
        </Link>
      </span>
    );
  }
  return (
    <span className={`flex flex-wrap items-center gap-2 ${className}`}>
      <button
        type="button"
        disabled={create.isPending}
        className="flex items-center gap-1 text-xs text-faint hover:text-muted"
        onClick={() =>
          create.mutate({
            text: text.trim().slice(0, MAX_MEMORY_TEXT),
            conversationId,
            projectId,
          })
        }
      >
        <Brain className="size-3.5" aria-hidden /> {t('memory.remember')}
      </button>
      {create.error && (
        <span className="text-xs text-danger" role="alert">
          {errorText(create.error)}
        </span>
      )}
    </span>
  );
}
