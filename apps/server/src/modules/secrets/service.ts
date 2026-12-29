import { type Database, schema } from '@acc/db';
import { decryptSecret, encryptSecret, type KeyProvider } from '@acc/security';
import { and, eq } from 'drizzle-orm';

const { secrets } = schema;

export type SecretsService = ReturnType<typeof createSecretsService>;

/** Additional authenticated data: a ciphertext only decrypts for its owner and purpose. */
const context = (ownerId: string, purpose: string) => `acc:secret:${ownerId}:${purpose}`;

/**
 * Credential storage (spec §11.4). Plaintext is returned only to server-side callers that
 * need it to act (the ai module); it is never sent to the client or written to logs.
 */
export function createSecretsService(deps: { db: Database; keys: KeyProvider }) {
  const { db, keys } = deps;
  return {
    /** Encrypts and stores a secret. Accepts a transaction so callers can stay atomic. */
    async store(
      ownerId: string,
      purpose: string,
      plaintext: string,
      tx: Pick<Database, 'insert'> = db,
    ): Promise<string> {
      const enc = await encryptSecret(keys, plaintext, context(ownerId, purpose));
      const [row] = await tx
        .insert(secrets)
        .values({ ownerId, purpose, ...enc })
        .returning({ id: secrets.id });
      if (!row) throw new Error('insert returned no row');
      return row.id;
    },

    async reveal(ownerId: string, id: string): Promise<string> {
      const [row] = await db
        .select()
        .from(secrets)
        .where(and(eq(secrets.id, id), eq(secrets.ownerId, ownerId)))
        .limit(1);
      if (!row) throw new Error('secret not found');
      return decryptSecret(keys, row, context(ownerId, row.purpose));
    },

    async remove(ownerId: string, id: string, tx: Pick<Database, 'delete'> = db): Promise<void> {
      await tx.delete(secrets).where(and(eq(secrets.id, id), eq(secrets.ownerId, ownerId)));
    },
  };
}
