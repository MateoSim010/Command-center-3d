import { createHash } from 'node:crypto';
import {
  editResultRequestSchema,
  MAX_RESULT_TEXT,
  type ResultDetail,
  resultFileName,
  type ResultKind,
  resultKindForFile,
  resultKindForText,
  type ResultSummary,
  type ResultVersion,
  saveResultRequestSchema,
  TEXT_RESULT_KINDS,
  updateResultRequestSchema,
} from '@acc/contracts';
import { type Database, schema } from '@acc/db';
import { and, desc, eq, inArray, sql } from 'drizzle-orm';
import { AppError } from '../../http/errors.js';
import type { AuditService } from '../audit/service.js';
import type { DevicesService } from '../devices/service.js';
import { researchMarkdown } from '../research/markdown.js';
import type { ResearchService } from '../research/service.js';

const { results, resultVersions, messages, conversations, agentRuns, projects, devices } = schema;
type Row = typeof results.$inferSelect;
type VersionRow = typeof resultVersions.$inferSelect;

const notFound = () => new AppError(404, 'not_found', 'Result not found');
const sha256 = (b: Buffer | string) => createHash('sha256').update(b).digest('hex');

/** A title from the text: its first heading or first line. */
function titleOf(text: string, fallback: string) {
  const line = text
    .split('\n')
    .map((l) => l.replace(/^#+\s*|^```\w*|[*_`]/g, '').trim())
    .find((l) => l.length > 0);
  return (line ?? fallback).slice(0, 120);
}

export type ResultService = ReturnType<typeof createResultService>;

/**
 * Result workspace (Phase 7 · M45, TDR 0051). Content is always taken from the source by the
 * server (a reply, a run, research or a file), never from the browser, except the owner's own
 * edits of a text result, which become a new version.
 */
export function createResultService(deps: {
  db: Database;
  audit: AuditService;
  devices: Pick<DevicesService, 'readFile' | 'readBinary'>;
  research: Pick<ResearchService, 'detail'>;
}) {
  const { db, audit } = deps;

  async function owned(ownerId: string, id: string) {
    const [row] = await db
      .select()
      .from(results)
      .where(and(eq(results.id, id), eq(results.ownerId, ownerId)))
      .limit(1);
    if (!row) throw notFound();
    return row;
  }

  async function assertProject(ownerId: string, projectId: string | null | undefined) {
    if (!projectId) return;
    const [p] = await db
      .select({ id: projects.id })
      .from(projects)
      .where(and(eq(projects.id, projectId), eq(projects.ownerId, ownerId)))
      .limit(1);
    if (!p) throw new AppError(404, 'not_found', 'Project not found');
  }

  async function summaries(ownerId: string, rows: Row[]): Promise<ResultSummary[]> {
    if (rows.length === 0) return [];
    const ids = rows.map((r) => r.id);
    const counts = await db
      .select({
        resultId: resultVersions.resultId,
        versions: sql<number>`count(*)::int`,
        approved: sql<
          number | null
        >`max(${resultVersions.version}) filter (where ${resultVersions.approvedAt} is not null)`,
      })
      .from(resultVersions)
      .where(inArray(resultVersions.resultId, ids))
      .groupBy(resultVersions.resultId);
    const projectIds = [...new Set(rows.map((r) => r.projectId).filter((p): p is string => !!p))];
    const names = projectIds.length
      ? await db
          .select({ id: projects.id, name: projects.name })
          .from(projects)
          .where(and(eq(projects.ownerId, ownerId), inArray(projects.id, projectIds)))
      : [];
    return rows.map((r) => {
      const c = counts.find((x) => x.resultId === r.id);
      return {
        id: r.id,
        title: r.title,
        kind: r.kind as ResultKind,
        origin: r.origin,
        projectId: r.projectId,
        projectName: names.find((n) => n.id === r.projectId)?.name ?? null,
        versions: c?.versions ?? 0,
        approvedVersion: c?.approved ?? null,
        createdAt: r.createdAt.toISOString(),
        updatedAt: r.updatedAt.toISOString(),
      };
    });
  }

  async function versionView(rows: VersionRow[]): Promise<ResultVersion[]> {
    const deviceIds = [...new Set(rows.map((v) => v.deviceId).filter((d): d is string => !!d))];
    const names = deviceIds.length
      ? await db
          .select({ id: devices.id, name: devices.name })
          .from(devices)
          .where(inArray(devices.id, deviceIds))
      : [];
    return rows.map((v) => ({
      version: v.version,
      content: v.content,
      file:
        v.filePath && v.fileRoot
          ? {
              deviceId: v.deviceId ?? '00000000-0000-4000-8000-000000000000',
              deviceName: names.find((n) => n.id === v.deviceId)?.name ?? '',
              root: v.fileRoot,
              path: v.filePath,
              size: v.fileSize ?? 0,
              sha256: v.fileSha256 ?? '',
            }
          : null,
      source: v.source,
      note: v.note,
      approvedAt: v.approvedAt?.toISOString() ?? null,
      createdAt: v.createdAt.toISOString(),
    }));
  }

  async function detail(ownerId: string, id: string): Promise<ResultDetail> {
    const row = await owned(ownerId, id);
    const [summary] = await summaries(ownerId, [row]);
    const history = await db
      .select()
      .from(resultVersions)
      .where(eq(resultVersions.resultId, id))
      .orderBy(desc(resultVersions.version));
    return { ...summary!, history: await versionView(history) };
  }

  /** What a source holds, read by the server from the owner's own data. */
  async function fromSource(
    ownerId: string,
    source: ReturnType<typeof saveResultRequestSchema.parse>['source'],
  ) {
    switch (source.type) {
      case 'message': {
        const [m] = await db
          .select({
            content: messages.content,
            role: messages.role,
            status: messages.status,
            projectId: conversations.projectId,
            conversation: conversations.title,
          })
          .from(messages)
          .innerJoin(conversations, eq(conversations.id, messages.conversationId))
          .where(and(eq(messages.id, source.id), eq(conversations.ownerId, ownerId)))
          .limit(1);
        if (!m) throw new AppError(404, 'not_found', 'Reply not found');
        if (m.role !== 'assistant' || m.status !== 'complete' || !m.content.trim()) {
          throw new AppError(400, 'bad_request', 'Only a finished reply can be saved');
        }
        return {
          kind: resultKindForText(m.content),
          origin: 'generated' as const,
          content: m.content,
          title: titleOf(m.content, m.conversation),
          projectId: m.projectId,
          label: m.conversation,
          id: source.id,
        };
      }
      case 'run': {
        const [r] = await db
          .select()
          .from(agentRuns)
          .where(and(eq(agentRuns.id, source.id), eq(agentRuns.ownerId, ownerId)))
          .limit(1);
        if (!r) throw new AppError(404, 'not_found', 'Run not found');
        if (!r.result?.trim())
          throw new AppError(400, 'bad_request', 'This run has no answer to save');
        return {
          kind: resultKindForText(r.result),
          origin: 'generated' as const,
          content: r.result,
          title: titleOf(r.result, r.task),
          projectId: r.projectId,
          label: `${r.agentName}: ${r.task.slice(0, 80)}`,
          id: source.id,
        };
      }
      case 'research': {
        const d = await deps.research.detail(ownerId, source.id);
        if (!d.research.report)
          throw new AppError(400, 'bad_request', 'This research has no report yet');
        const [run] = await db
          .select({ projectId: agentRuns.projectId })
          .from(agentRuns)
          .where(eq(agentRuns.id, source.id))
          .limit(1);
        return {
          kind: 'document' as ResultKind,
          origin: 'generated' as const,
          content: researchMarkdown(d),
          title: d.research.report.title.slice(0, 120),
          projectId: run?.projectId ?? null,
          label: d.research.question.slice(0, 120),
          id: source.id,
        };
      }
      case 'file': {
        const kind = resultKindForFile(source.path);
        const name = source.path.split('/').pop() ?? source.path;
        const query = { root: source.root, path: source.path };
        if (TEXT_RESULT_KINDS.includes(kind)) {
          const f = await deps.devices.readFile(ownerId, source.deviceId, query);
          return {
            kind,
            origin: 'input' as const,
            content: f.content,
            file: { deviceId: source.deviceId, ...query, size: f.size, sha256: sha256(f.content) },
            title: name,
            projectId: null,
            label: `${source.root}/${source.path}`,
            id: null,
          };
        }
        const f = await deps.devices.readBinary(ownerId, source.deviceId, query);
        return {
          kind,
          origin: 'input' as const,
          content: null,
          file: { deviceId: source.deviceId, ...query, size: f.size, sha256: sha256(f.bytes) },
          title: name,
          projectId: null,
          label: `${source.root}/${source.path}`,
          id: null,
        };
      }
    }
  }

  async function addVersion(
    resultId: string,
    v: Omit<typeof resultVersions.$inferInsert, 'resultId' | 'version'>,
  ) {
    return db.transaction(async (tx) => {
      // One writer at a time per result, so version numbers never clash.
      await tx.execute(sql`select 1 from ${results} where ${results.id} = ${resultId} for update`);
      const [{ next }] = (await tx
        .select({ next: sql<number>`coalesce(max(${resultVersions.version}), 0) + 1` })
        .from(resultVersions)
        .where(eq(resultVersions.resultId, resultId))) as [{ next: number }];
      await tx.insert(resultVersions).values({ ...v, resultId, version: next });
      await tx.update(results).set({ updatedAt: new Date() }).where(eq(results.id, resultId));
      return next;
    });
  }

  return {
    async list(
      ownerId: string,
      query: { projectId?: string | undefined; kind?: string | undefined },
    ) {
      const rows = await db
        .select()
        .from(results)
        .where(
          and(
            eq(results.ownerId, ownerId),
            query.projectId ? eq(results.projectId, query.projectId) : undefined,
            query.kind ? eq(results.kind, query.kind) : undefined,
          ),
        )
        .orderBy(desc(results.updatedAt))
        .limit(500);
      return summaries(ownerId, rows);
    },

    detail,

    /** Saves a source as a new result, or as a new version of one of the same kind. */
    async save(ownerId: string, input: unknown): Promise<ResultDetail> {
      const req = saveResultRequestSchema.parse(input);
      const got = await fromSource(ownerId, req.source);
      if (got.content !== null && got.content.length > MAX_RESULT_TEXT) {
        throw new AppError(400, 'too_large', 'This is too long to keep as a result');
      }
      let id = req.resultId;
      if (id) {
        const row = await owned(ownerId, id);
        if (row.kind !== got.kind || row.origin !== got.origin) {
          throw new AppError(409, 'kind_mismatch', 'A new version must be the same kind of result');
        }
      } else {
        const projectId = req.projectId === undefined ? got.projectId : req.projectId;
        await assertProject(ownerId, projectId);
        const [row] = await db
          .insert(results)
          .values({
            ownerId,
            projectId,
            title: req.title ?? got.title,
            kind: got.kind,
            origin: got.origin,
          })
          .returning();
        id = row!.id;
      }
      const file = 'file' in got ? got.file : null;
      const version = await addVersion(id, {
        content: got.content,
        deviceId: file?.deviceId ?? null,
        fileRoot: file?.root ?? null,
        filePath: file?.path ?? null,
        fileSize: file?.size ?? null,
        fileSha256: file?.sha256 ?? null,
        source: { type: req.source.type, id: got.id, label: got.label },
        note: req.note ?? '',
      });
      await audit.record({
        actorType: 'user',
        actorId: ownerId,
        ownerId,
        action: 'result.save',
        targetType: 'result',
        targetId: id,
        metadata: { kind: got.kind, version, source: req.source.type },
      });
      return detail(ownerId, id);
    },

    /** The owner's edit of a generated text result: a new version. Files stay read-only. */
    async edit(ownerId: string, id: string, input: unknown): Promise<ResultDetail> {
      const req = editResultRequestSchema.parse(input);
      const row = await owned(ownerId, id);
      if (row.origin !== 'generated' || !TEXT_RESULT_KINDS.includes(row.kind as ResultKind)) {
        throw new AppError(409, 'read_only', 'This result is a read-only preview of a file');
      }
      const version = await addVersion(id, {
        content: req.content,
        source: { type: 'edit', id: null, label: 'Edited' },
        note: req.note ?? '',
      });
      await audit.record({
        actorType: 'user',
        actorId: ownerId,
        ownerId,
        action: 'result.edit',
        targetType: 'result',
        targetId: id,
        metadata: { version },
      });
      return detail(ownerId, id);
    },

    async update(ownerId: string, id: string, input: unknown): Promise<ResultDetail> {
      const req = updateResultRequestSchema.parse(input);
      await owned(ownerId, id);
      if (req.projectId !== undefined) await assertProject(ownerId, req.projectId);
      await db
        .update(results)
        .set({ ...req, updatedAt: new Date() })
        .where(eq(results.id, id));
      return detail(ownerId, id);
    },

    /** Marks a version approved (or not). Approval is the owner's record, audited. */
    async approve(ownerId: string, id: string, version: number, approved: boolean) {
      await owned(ownerId, id);
      const updated = await db
        .update(resultVersions)
        .set({ approvedAt: approved ? new Date() : null })
        .where(and(eq(resultVersions.resultId, id), eq(resultVersions.version, version)))
        .returning({ id: resultVersions.id });
      if (updated.length === 0) throw new AppError(404, 'not_found', 'Version not found');
      await audit.record({
        actorType: 'user',
        actorId: ownerId,
        ownerId,
        action: approved ? 'result.approve' : 'result.unapprove',
        targetType: 'result',
        targetId: id,
        metadata: { version },
      });
      return detail(ownerId, id);
    },

    async remove(ownerId: string, id: string) {
      const row = await owned(ownerId, id);
      await db.delete(results).where(eq(results.id, id));
      await audit.record({
        actorType: 'user',
        actorId: ownerId,
        ownerId,
        action: 'result.delete',
        targetType: 'result',
        targetId: id,
        metadata: { title: row.title, kind: row.kind },
      });
    },

    /**
     * A version's bytes: text from here, a file from its computer. A file that changed since
     * the version was saved is refused for export; a preview may ask for it anyway (`changed`
     * says so).
     */
    async content(ownerId: string, id: string, version: number, opts: { allowChanged: boolean }) {
      const row = await owned(ownerId, id);
      const [v] = await db
        .select()
        .from(resultVersions)
        .where(and(eq(resultVersions.resultId, id), eq(resultVersions.version, version)))
        .limit(1);
      if (!v) throw new AppError(404, 'not_found', 'Version not found');
      const name = resultFileName(
        row.title,
        row.kind as ResultKind,
        version,
        v.filePath ?? undefined,
      );
      let bytes: Buffer;
      let changed = false;
      if (v.content !== null) {
        // Text, also a text file of the owner's: the version keeps what it was.
        bytes = Buffer.from(v.content, 'utf8');
      } else {
        if (!v.deviceId || !v.fileRoot || !v.filePath) {
          throw new AppError(410, 'file_gone', 'The computer this file was on is no longer paired');
        }
        const f = await deps.devices.readBinary(ownerId, v.deviceId, {
          root: v.fileRoot,
          path: v.filePath,
        });
        changed = sha256(f.bytes) !== v.fileSha256;
        if (changed && !opts.allowChanged) {
          throw new AppError(
            409,
            'file_changed',
            'The file changed on the computer since this version was saved',
          );
        }
        bytes = f.bytes;
      }
      if (!opts.allowChanged) {
        await audit.record({
          actorType: 'user',
          actorId: ownerId,
          ownerId,
          action: 'result.export',
          targetType: 'result',
          targetId: id,
          metadata: { version },
        });
      }
      return { name, bytes, changed, kind: row.kind as ResultKind };
    },
  };
}
