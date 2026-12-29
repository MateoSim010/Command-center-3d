import type {
  Conversation,
  ConversationDetail,
  Message,
  MessageRetrieval,
  MessageRouting,
} from '@acc/contracts';
import {
  createConversationRequestSchema,
  createMessageRequestSchema,
  DEFAULT_CONVERSATION_TITLE,
  listConversationsQuerySchema,
  updateConversationRequestSchema,
} from '@acc/contracts';
import { type Database, schema } from '@acc/db';
import { and, asc, desc, eq, isNotNull, isNull, type SQL } from 'drizzle-orm';
import type { ChatTurn } from '@acc/ai';
import { AppError } from '../../http/errors.js';
import type { AuditService } from '../audit/service.js';
import type { ProjectsService } from '../projects/service.js';

const { conversations, messages, projects: projectsTable } = schema;

const notFound = () => new AppError(404, 'not_found', 'Conversation not found');

export type ConversationsService = ReturnType<typeof createConversationsService>;

/** Titles derived from the first message: one line, at most 60 characters. */
export function titleFromMessage(content: string): string {
  const line = content.replace(/\s+/g, ' ').trim();
  return line.length <= 60 ? line : `${line.slice(0, 57).trimEnd()}…`;
}

export function createConversationsService(deps: {
  db: Database;
  audit: AuditService;
  projects: ProjectsService;
}) {
  const { db, audit, projects } = deps;

  async function getOwned(ownerId: string, id: string) {
    const [row] = await db
      .select()
      .from(conversations)
      .where(and(eq(conversations.id, id), eq(conversations.ownerId, ownerId)))
      .limit(1);
    if (!row) throw notFound();
    return row;
  }

  async function detail(ownerId: string, id: string): Promise<ConversationDetail> {
    const row = await getOwned(ownerId, id);
    const msgs = await db
      .select()
      .from(messages)
      .where(eq(messages.conversationId, id))
      .orderBy(asc(messages.createdAt), asc(messages.id));
    return { ...toConversation(row), messages: msgs.map(toMessage) };
  }

  return {
    async list(ownerId: string, query: unknown): Promise<Conversation[]> {
      const q = listConversationsQuerySchema.parse(query);
      const filters: SQL[] = [
        eq(conversations.ownerId, ownerId),
        q.archived ? isNotNull(conversations.archivedAt) : isNull(conversations.archivedAt),
      ];
      if (q.projectId) filters.push(eq(conversations.projectId, q.projectId));
      if (q.inbox) filters.push(isNull(conversations.projectId));
      const rows = await db
        .select()
        .from(conversations)
        .where(and(...filters))
        .orderBy(desc(conversations.updatedAt))
        .limit(q.limit);
      return rows.map(toConversation);
    },

    get: detail,

    async create(ownerId: string, input: unknown): Promise<ConversationDetail> {
      const data = createConversationRequestSchema.parse(input);
      if (data.workstreamId && !data.projectId) {
        throw new AppError(400, 'bad_request', 'A workstream requires a project');
      }
      if (data.projectId) {
        await projects.assertAssignable(ownerId, data.projectId, data.workstreamId);
      }
      const [row] = await db
        .insert(conversations)
        .values({
          ownerId,
          projectId: data.projectId,
          workstreamId: data.workstreamId,
          title: data.title ?? DEFAULT_CONVERSATION_TITLE,
        })
        .returning();
      if (!row) throw new Error('insert returned no row');
      return { ...toConversation(row), messages: [] };
    },

    async update(ownerId: string, id: string, input: unknown): Promise<ConversationDetail> {
      const data = updateConversationRequestSchema.parse(input);
      const current = await getOwned(ownerId, id);

      // Resolve the target project/workstream. Moving projects clears the workstream unless
      // a new one is given; a workstream change alone must belong to the current project.
      const projectId = data.projectId !== undefined ? data.projectId : current.projectId;
      const workstreamId =
        data.workstreamId !== undefined
          ? data.workstreamId
          : data.projectId !== undefined && data.projectId !== current.projectId
            ? null
            : current.workstreamId;
      if (workstreamId && !projectId) {
        throw new AppError(400, 'bad_request', 'A workstream requires a project');
      }
      if (projectId && (projectId !== current.projectId || workstreamId !== current.workstreamId)) {
        await projects.assertAssignable(ownerId, projectId, workstreamId);
      }

      await db
        .update(conversations)
        .set({
          projectId,
          workstreamId,
          ...(data.title !== undefined && { title: data.title }),
          ...(data.archived !== undefined && {
            archivedAt: data.archived ? new Date() : null,
          }),
        })
        .where(eq(conversations.id, id));

      if (data.archived !== undefined && data.archived !== (current.archivedAt !== null)) {
        await audit.record({
          actorType: 'user',
          actorId: ownerId,
          action: data.archived ? 'conversation.archive' : 'conversation.unarchive',
          targetType: 'conversation',
          targetId: id,
        });
      }
      return detail(ownerId, id);
    },

    /**
     * Stores a user message. The first message of an untitled conversation also sets its
     * title. AI replies are added by the ai module (Phase 1 M3).
     */
    async addUserMessage(ownerId: string, id: string, input: unknown): Promise<Message> {
      const data = createMessageRequestSchema.parse(input);
      const current = await getOwned(ownerId, id);
      if (current.archivedAt) {
        throw new AppError(409, 'conversation_archived', 'This conversation is archived');
      }
      return db.transaction(async (tx) => {
        const [msg] = await tx
          .insert(messages)
          .values({ conversationId: id, role: 'user', content: data.content })
          .returning();
        if (!msg) throw new Error('insert returned no row');
        await tx
          .update(conversations)
          .set({
            updatedAt: msg.createdAt,
            ...(current.title === DEFAULT_CONVERSATION_TITLE && {
              title: titleFromMessage(data.content),
            }),
          })
          .where(eq(conversations.id, id));
        return toMessage(msg);
      });
    },
  };
}

export interface ReplyResult {
  content: string;
  model: string;
  inputTokens: number;
  outputTokens: number;
  costUsd: number;
}

/** What the chat module needs to generate a reply. */
export interface ReplyContext {
  turns: ChatTurn[];
  projectId: string | null;
  projectDefaultModel: string | null;
}

/** Message rows for assistant replies (used by the chat module). */
export function createReplyStore(db: Database) {
  return {
    /**
     * Checks that a reply can be generated and returns the conversation history to send.
     * Failed or empty replies are left out of the history.
     */
    async prepare(ownerId: string, conversationId: string): Promise<ReplyContext> {
      const [found] = await db
        .select({ conv: conversations, projectDefaultModel: projectsTable.defaultModel })
        .from(conversations)
        .leftJoin(projectsTable, eq(projectsTable.id, conversations.projectId))
        .where(and(eq(conversations.id, conversationId), eq(conversations.ownerId, ownerId)))
        .limit(1);
      if (!found) throw notFound();
      const conv = found.conv;
      if (conv.archivedAt) {
        throw new AppError(409, 'conversation_archived', 'This conversation is archived');
      }
      const rows = await db
        .select()
        .from(messages)
        .where(eq(messages.conversationId, conversationId))
        .orderBy(asc(messages.createdAt), asc(messages.id));
      if (rows.some((m) => m.status === 'streaming')) {
        throw new AppError(409, 'reply_in_progress', 'A reply is already being generated');
      }
      const turns: ChatTurn[] = rows
        .filter(
          (m): m is typeof m & { role: 'user' | 'assistant' } =>
            (m.role === 'user' || m.role === 'assistant') &&
            m.status === 'complete' &&
            m.content.trim() !== '',
        )
        .map((m) => ({ role: m.role, content: m.content }));
      if (turns.at(-1)?.role !== 'user') {
        throw new AppError(409, 'nothing_to_respond', 'The last message already has a reply');
      }
      return {
        turns,
        projectId: conv.projectId,
        projectDefaultModel: found.projectDefaultModel ?? null,
      };
    },

    async start(
      conversationId: string,
      routing: MessageRouting,
      retrieval: MessageRetrieval | null = null,
    ): Promise<Message> {
      const [row] = await db
        .insert(messages)
        .values({
          conversationId,
          role: 'assistant',
          content: '',
          status: 'streaming',
          model: routing.model,
          routing,
          retrieval,
        })
        .returning();
      if (!row) throw new Error('insert returned no row');
      return toMessage(row);
    },

    async complete(messageId: string, result: ReplyResult): Promise<Message> {
      return db.transaction(async (tx) => {
        const [row] = await tx
          .update(messages)
          .set({ ...result, status: 'complete' })
          .where(eq(messages.id, messageId))
          .returning();
        if (!row) throw new Error('message not found');
        await tx
          .update(conversations)
          .set({ updatedAt: new Date() })
          .where(eq(conversations.id, row.conversationId));
        return toMessage(row);
      });
    },

    /**
     * Stores a finished assistant message that no model wrote, such as a spoken confirmation
     * or a status answer from a voice satellite (TDR 0031).
     */
    async note(conversationId: string, content: string): Promise<Message> {
      return db.transaction(async (tx) => {
        const [row] = await tx
          .insert(messages)
          .values({ conversationId, role: 'assistant', content, status: 'complete' })
          .returning();
        if (!row) throw new Error('insert returned no row');
        await tx
          .update(conversations)
          .set({ updatedAt: row.createdAt })
          .where(eq(conversations.id, conversationId));
        return toMessage(row);
      });
    },

    /** Keeps any partial text so nothing generated is lost. */
    async fail(
      messageId: string,
      partial: { content: string; model: string | null; error: string; costUsd: number | null },
    ): Promise<Message> {
      const [row] = await db
        .update(messages)
        .set({ ...partial, status: 'error' })
        .where(eq(messages.id, messageId))
        .returning();
      if (!row) throw new Error('message not found');
      return toMessage(row);
    },

    /** On startup: replies that were streaming when the server stopped can never finish. */
    async recoverInterrupted(): Promise<number> {
      const rows = await db
        .update(messages)
        .set({ status: 'error', error: 'Interrupted because the server restarted.' })
        .where(eq(messages.status, 'streaming'))
        .returning({ id: messages.id });
      return rows.length;
    },
  };
}

export type ReplyStore = ReturnType<typeof createReplyStore>;

function toConversation(row: typeof conversations.$inferSelect): Conversation {
  return {
    id: row.id,
    projectId: row.projectId,
    workstreamId: row.workstreamId,
    title: row.title,
    archivedAt: row.archivedAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

function toMessage(row: typeof messages.$inferSelect): Message {
  return {
    id: row.id,
    conversationId: row.conversationId,
    role: row.role,
    content: row.content,
    status: row.status,
    model: row.model,
    inputTokens: row.inputTokens,
    outputTokens: row.outputTokens,
    error: row.error,
    costUsd: row.costUsd,
    routing: row.routing,
    retrieval: row.retrieval as MessageRetrieval | null,
    createdAt: row.createdAt.toISOString(),
  };
}
