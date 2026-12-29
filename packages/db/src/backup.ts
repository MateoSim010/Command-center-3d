import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { open, rename, rm, stat } from 'node:fs/promises';
import { createInterface } from 'node:readline';
import { PassThrough } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { createGunzip, createGzip } from 'node:zlib';
import postgres from 'postgres';
import { runMigrations } from './migrate.js';

/**
 * Backups (Phase 6 · M37, TDR 0043): every table of the database, as JSON lines, gzipped and
 * encrypted with AES-256-GCM under a key derived from the master key. A backup only counts when
 * a restore of it into a scratch database gave back every row (spec §12.4).
 *
 * File: "ACCBACKUP1\n", one header line of JSON (authenticated, not secret), the ciphertext, and
 * the 16-byte GCM tag.
 */

const MAGIC = 'ACCBACKUP1\n';
const TAG_BYTES = 16;
const BATCH = 500;

export interface BackupHeader {
  v: 1;
  createdAt: string;
  /** Migrations applied in the database that was backed up. */
  migrations: number;
  salt: string;
  iv: string;
}

export interface BackupSummary {
  tables: number;
  rows: number;
  /** Rows per table. */
  counts: Record<string, number>;
}

type Sql = postgres.Sql | postgres.TransactionSql;

function keyFor(masterKey: string, salt: Buffer): Buffer {
  return Buffer.from(
    hkdfSync('sha256', Buffer.from(masterKey, 'base64'), salt, 'acc-backup-v1', 32),
  );
}

const ident = (name: string) => `"${name.replaceAll('"', '""')}"`;

async function tables(sql: Sql): Promise<string[]> {
  const rows = await sql<{ name: string }[]>`
    select table_name as name from information_schema.tables
    where table_schema = 'public' and table_type = 'BASE TABLE' order by table_name`;
  return rows.map((r) => r.name);
}

interface Column {
  name: string;
  generated: boolean;
  identity: boolean;
}

async function columns(sql: Sql, table: string): Promise<Column[]> {
  const rows = await sql<{ name: string; is_generated: string; identity: string | null }[]>`
    select column_name as name, is_generated, identity_generation as identity
    from information_schema.columns
    where table_schema = 'public' and table_name = ${table} order by ordinal_position`;
  return rows.map((r) => ({
    name: r.name,
    generated: r.is_generated === 'ALWAYS',
    identity: r.identity !== null,
  }));
}

async function migrationCount(sql: Sql): Promise<number> {
  const [row] = await sql<{ n: number }[]>`
    select count(*)::int as n from drizzle.__drizzle_migrations`.catch(() => [{ n: 0 }]);
  return row?.n ?? 0;
}

/**
 * Tables in an order where each comes after the tables it refers to (self-references and
 * cycles are left to the session setting that skips foreign-key checks, when allowed).
 */
async function insertOrder(sql: Sql, names: string[]): Promise<string[]> {
  const refs = await sql<{ child: string; parent: string }[]>`
    select c.conrelid::regclass::text as child, c.confrelid::regclass::text as parent
    from pg_constraint c join pg_namespace n on n.oid = c.connamespace
    where c.contype = 'f' and n.nspname = 'public'`;
  const strip = (t: string) => t.replace(/^public\./, '').replace(/^"|"$/g, '');
  const deps = new Map(names.map((n) => [n, new Set<string>()]));
  for (const r of refs) {
    const child = strip(r.child);
    const parent = strip(r.parent);
    if (child !== parent && deps.has(child) && deps.has(parent)) deps.get(child)!.add(parent);
  }
  const out: string[] = [];
  const seen = new Set<string>();
  const visit = (n: string, path: Set<string>) => {
    if (seen.has(n) || path.has(n)) return;
    path.add(n);
    for (const p of deps.get(n) ?? []) visit(p, path);
    path.delete(n);
    seen.add(n);
    out.push(n);
  };
  for (const n of names) visit(n, new Set());
  return out;
}

/** Writes a backup of the database at `url` to `file`. Written to a temporary name first. */
export async function createBackup(
  url: string,
  masterKey: string,
  file: string,
): Promise<{ header: BackupHeader; summary: BackupSummary }> {
  const sql = postgres(url, { max: 1, onnotice: () => {} });
  const salt = randomBytes(16);
  const iv = randomBytes(12);
  const tmp = `${file}.partial`;
  try {
    const header: BackupHeader = {
      v: 1,
      createdAt: new Date().toISOString(),
      migrations: await migrationCount(sql),
      salt: salt.toString('base64'),
      iv: iv.toString('base64'),
    };
    const headerLine = `${JSON.stringify(header)}\n`;
    const cipher = createCipheriv('aes-256-gcm', keyFor(masterKey, salt), iv);
    cipher.setAAD(Buffer.from(MAGIC + headerLine));
    const out = createWriteStream(tmp);
    out.write(MAGIC + headerLine);

    const lines = new PassThrough();
    const summary: BackupSummary = { tables: 0, rows: 0, counts: {} };
    const done = pipeline(lines, createGzip(), cipher, out, { end: false }).then(
      () =>
        new Promise<void>((resolve, reject) => {
          out.end(cipher.getAuthTag(), (err?: Error | null) => (err ? reject(err) : resolve()));
        }),
    );
    const write = (line: string) =>
      lines.write(`${line}\n`) ? Promise.resolve() : new Promise((r) => lines.once('drain', r));

    // One snapshot for every table.
    await sql.begin('isolation level repeatable read read only', async (tx) => {
      for (const table of await tables(tx)) {
        const cols = await columns(tx, table);
        const kept = cols.filter((c) => !c.generated).map((c) => c.name);
        const drop = cols.filter((c) => c.generated).map((c) => c.name);
        await write(JSON.stringify({ table, columns: kept }));
        let count = 0;
        const query = `select (to_jsonb(t)${drop.length ? ` - array[${drop.map((d) => `'${d.replaceAll("'", "''")}'`).join(',')}]` : ''})::text as r from public.${ident(table)} t`;
        for await (const rows of tx.unsafe(query).cursor(BATCH)) {
          for (const row of rows as unknown as { r: string }[]) await write(row.r);
          count += rows.length;
        }
        summary.counts[table] = count;
        summary.tables += 1;
        summary.rows += count;
      }
    });
    await write(JSON.stringify({ summary }));
    lines.end();
    await done;
    await rename(tmp, file);
    return { header, summary };
  } catch (error) {
    await rm(tmp, { force: true }).catch(() => {});
    throw error;
  } finally {
    await sql.end({ timeout: 5 });
  }
}

/** Reads the header without decrypting anything. */
export async function readBackupHeader(
  file: string,
): Promise<{ header: BackupHeader; start: number }> {
  const fh = await open(file, 'r');
  try {
    const buf = Buffer.alloc(4096);
    const { bytesRead } = await fh.read(buf, 0, buf.length, 0);
    const text = buf.subarray(0, bytesRead).toString('utf8');
    if (!text.startsWith(MAGIC)) throw new BackupError('This is not a Command Center backup');
    const end = text.indexOf('\n', MAGIC.length);
    if (end < 0) throw new BackupError('The backup is damaged');
    const header = JSON.parse(text.slice(MAGIC.length, end)) as BackupHeader;
    if (header.v !== 1) throw new BackupError('This backup was made by a newer version');
    return { header, start: Buffer.byteLength(text.slice(0, end + 1)) };
  } finally {
    await fh.close();
  }
}

export class BackupError extends Error {}

type Line =
  | { kind: 'table'; table: string; columns: string[] }
  | { kind: 'row'; row: Record<string, unknown> }
  | { kind: 'summary'; summary: BackupSummary };

/**
 * Decrypts and reads a backup line by line. Throws when the key is wrong or the file was
 * changed: the tag is checked at the end, so callers must not keep what they read on failure.
 */
async function* readBackup(file: string, masterKey: string): AsyncGenerator<Line> {
  const { header, start } = await readBackupHeader(file);
  const size = (await stat(file)).size;
  if (size < start + TAG_BYTES) throw new BackupError('The backup is damaged');
  const fh = await open(file, 'r');
  const tag = Buffer.alloc(TAG_BYTES);
  await fh.read(tag, 0, TAG_BYTES, size - TAG_BYTES);
  const headerBytes = Buffer.alloc(start);
  await fh.read(headerBytes, 0, start, 0);
  await fh.close();
  const decipher = createDecipheriv(
    'aes-256-gcm',
    keyFor(masterKey, Buffer.from(header.salt, 'base64')),
    Buffer.from(header.iv, 'base64'),
  );
  decipher.setAAD(headerBytes);
  decipher.setAuthTag(tag);
  const plain = createReadStream(file, { start, end: size - TAG_BYTES - 1 })
    .pipe(decipher)
    .on('error', () => {})
    .pipe(createGunzip());
  const failed = new Promise<never>((_, reject) => {
    const fail = () =>
      reject(new BackupError('The backup cannot be read with this master key, or it was changed'));
    decipher.on('error', fail);
    plain.on('error', fail);
  });
  failed.catch(() => {});
  const reader = createInterface({ input: plain, crlfDelay: Infinity });
  const it = reader[Symbol.asyncIterator]();
  for (;;) {
    const next = await Promise.race([it.next(), failed]);
    if (next.done) break;
    const parsed = JSON.parse(next.value) as Record<string, unknown>;
    if (
      typeof parsed.table === 'string' &&
      Array.isArray(parsed.columns) &&
      Object.keys(parsed).length === 2
    ) {
      yield { kind: 'table', table: parsed.table, columns: parsed.columns as string[] };
    } else if (parsed.summary && Object.keys(parsed).length === 1) {
      yield { kind: 'summary', summary: parsed.summary as BackupSummary };
    } else {
      yield { kind: 'row', row: parsed };
    }
  }
  // The stream ended: a wrong tag shows up as an error right at the end.
  await Promise.race([new Promise((r) => setImmediate(r)), failed]);
}

async function isEmpty(sql: Sql): Promise<string | null> {
  for (const table of await tables(sql)) {
    const [row] = await sql.unsafe(`select exists (select 1 from public.${ident(table)}) as any`);
    if ((row as unknown as { any: boolean }).any) return table;
  }
  return null;
}

/**
 * Restores a backup into the database at `url`, which gets the migrations first and must hold
 * no data. Everything happens in one transaction: a failure leaves the database empty.
 */
export async function restoreBackup(
  url: string,
  masterKey: string,
  file: string,
): Promise<BackupSummary> {
  const { header } = await readBackupHeader(file);
  await runMigrations(url);
  const sql = postgres(url, { max: 1, onnotice: () => {} });
  try {
    if (header.migrations > (await migrationCount(sql))) {
      throw new BackupError('This backup was made by a newer version. Update first.');
    }
    const full = await isEmpty(sql);
    if (full) {
      throw new BackupError(
        `The database is not empty (table "${full}"). Restore into a new database.`,
      );
    }
    const names = await tables(sql);
    const order = await insertOrder(sql, names);
    const rank = new Map(order.map((n, i) => [n, i]));
    let summary: BackupSummary | null = null;
    const counts: Record<string, number> = {};

    await sql.begin(async (tx) => {
      // Lets rows that refer to each other go in in any order; needs a superuser, so optional.
      await tx.unsafe('set local session_replication_role = replica').catch(() => {});
      // Rows are buffered per table, then written in reference order.
      const pending = new Map<string, { columns: string[]; rows: Record<string, unknown>[] }>();
      let current: string | null = null;
      for await (const line of readBackup(file, masterKey)) {
        if (line.kind === 'table') {
          current = rank.has(line.table) ? line.table : null;
          if (current) pending.set(current, { columns: line.columns, rows: [] });
        } else if (line.kind === 'row') {
          if (current) pending.get(current)!.rows.push(line.row);
        } else {
          summary = line.summary;
        }
      }
      if (!summary) throw new BackupError('The backup is incomplete');
      for (const table of order) {
        const data = pending.get(table);
        if (!data) continue;
        const target = await columns(tx, table);
        const use = target
          .filter((c) => !c.generated && data.columns.includes(c.name))
          .map((c) => ident(c.name));
        const overriding = target.some((c) => c.identity) ? ' overriding system value' : '';
        for (let i = 0; i < data.rows.length; i += BATCH) {
          const chunk = data.rows.slice(i, i + BATCH);
          await tx.unsafe(
            `insert into public.${ident(table)} (${use.join(',')})${overriding} select ${use.join(',')} from jsonb_populate_recordset(null::public.${ident(table)}, $1::text::jsonb)`,
            [JSON.stringify(chunk)],
          );
        }
        counts[table] = data.rows.length;
      }
    });
    const s = summary as BackupSummary | null;
    if (!s) throw new BackupError('The backup is incomplete');
    for (const [table, n] of Object.entries(s.counts)) {
      if (rank.has(table) && (counts[table] ?? 0) !== n) {
        throw new BackupError(`Table "${table}" is incomplete in the backup`);
      }
    }
    return s;
  } finally {
    await sql.end({ timeout: 5 });
  }
}

/** The same address with another database name. */
export function withDatabase(url: string, name: string): string {
  const u = new URL(url);
  u.pathname = `/${name}`;
  return u.toString();
}

/**
 * Proves a backup can be restored: into a new scratch database next to the real one, then the
 * row counts are compared with the backup's own, and the scratch database is dropped.
 */
export async function verifyBackup(
  url: string,
  masterKey: string,
  file: string,
): Promise<BackupSummary> {
  const base = new URL(url).pathname.slice(1) || 'acc';
  const scratch = `${base}_restore_check_${randomBytes(4).toString('hex')}`;
  const admin = postgres(url, { max: 1, onnotice: () => {} });
  try {
    await admin.unsafe(`create database ${ident(scratch)}`);
    const target = withDatabase(url, scratch);
    const summary = await restoreBackup(target, masterKey, file);
    const check = postgres(target, { max: 1, onnotice: () => {} });
    try {
      for (const [table, n] of Object.entries(summary.counts)) {
        const [row] = await check.unsafe(`select count(*)::int as n from public.${ident(table)}`);
        const got = (row as unknown as { n: number }).n;
        if (got !== n) {
          throw new BackupError(`Restored table "${table}" has ${got} rows, not ${n}`);
        }
      }
    } finally {
      await check.end({ timeout: 5 });
    }
    return summary;
  } finally {
    await admin.unsafe(`drop database if exists ${ident(scratch)} with (force)`).catch(() => {});
    await admin.end({ timeout: 5 });
  }
}
