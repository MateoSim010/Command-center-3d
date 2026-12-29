# TDR 0006 — Envelope-encrypted secret storage

Status: Accepted (2026-12-09)

## Context

Provider API keys must be stored (spec §11.3–11.4) and never hardcoded (Rule 6).

## Decision

- `secrets` table stores AES-256-GCM ciphertext encrypted with a per-secret random data key (DEK).
- The DEK is wrapped with a master key from a `KeyProvider`. Phase 1: `StaticKeyProvider` reading a
  32-byte base64 key from `MASTER_KEY`. Later: OS keychain (Windows DPAPI/Credential Manager) or KMS.
- `key_version` column enables rotation.
- The owner and purpose are bound into the ciphertext as AES-GCM additional data, so a secret
  copied to another user or purpose fails to decrypt.
- Plaintext secrets never leave the server's `secrets`/`ai` modules; the client only sees masks.

## Alternatives

- Plain env vars per provider: no per-user/project credentials, no UI management.
- HashiCorp Vault / cloud secret managers now: operational overhead for a local single-user MVP.

## Consequences

Losing the master key makes stored secrets unrecoverable (by design); this is documented in setup.
