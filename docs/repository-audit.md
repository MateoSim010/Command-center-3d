# Repository Audit (Phase 0)

Date: 2026-12-09. Branch audited: `main` at `07233f6`.

## Findings

| Item                       | Finding                                                                                    |
| -------------------------- | ------------------------------------------------------------------------------------------ |
| Structure                  | `README.md` (1 line) and an untracked spec file `MASTER_PRODUCT_SPECT.md` (filename typo). |
| History                    | One commit ("Initial commit").                                                             |
| Code, dependencies, config | None.                                                                                      |
| Database, migrations       | None.                                                                                      |
| UI                         | None.                                                                                      |
| Integrations               | None.                                                                                      |
| Tests, CI, deployment      | None.                                                                                      |
| Secrets in repo            | None found.                                                                                |

**Conclusion:** greenfield. No existing functionality can be broken; nothing is reusable except the
specification. The spec was moved to `docs/MASTER_PRODUCT_SPEC.md` (typo fixed) and committed.

## Development environment

Linux (GitHub Codespace): Node 24, pnpm 12, Python 3.14, Docker 29. No Rust toolchain.
Consequence: Windows-specific components (spec §10.2, §10.5, §10.6, §10.8, §11.2 Windows Hello)
cannot be built or tested here; they need a Windows machine or Windows CI runner (Phase 2+).

## Issues raised against the specification (Rule 10)

| #   | Issue                                                                                    | Resolution proposed                                                                                    |
| --- | ---------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| 1   | Scope spans several products (orchestration, workflow engine, CAD, mobile, marketplace). | Commit to Phases 0–2; re-plan Phases 3–6 after Phase 2 ships.                                          |
| 2   | Windows-first product, Linux dev environment.                                            | Platform-neutral TypeScript core; Windows-native pieces deferred and tested on Windows.                |
| 3   | Desktop app implied early.                                                               | Phase 1 is a locally served web app; desktop shell decided by a later TDR.                             |
| 4   | "Adaptive" systems are unspecified and untestable as written.                            | Each starts as explicit, user-editable rules; learning added later.                                    |
| 5   | Subscription/CLI/gateway access may conflict with provider terms.                        | Phase 1 uses official APIs with user-supplied keys only.                                               |
| 6   | Full security feature set (KMS, CMK, passkeys, MFA, residency) up front.                 | Interfaces designed now; minimum secure implementation first ([security-model.md](security-model.md)). |
| 7   | GUI automation / CAD integrations are brittle.                                           | Investigated per application on demand; never claimed before validation (spec §16).                    |
