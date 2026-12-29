# Development Standards

## Workflow

- `main` is always releasable. Work happens on short-lived branches (`phase-N/<topic>`,
  `feat/<topic>`, `fix/<topic>`) merged by pull request after CI passes.
- One coherent feature per branch (spec Rule 3): acceptance criteria → design → implementation →
  tests → review → docs → roadmap update.
- Commits are small checkpoints with conventional prefixes (`feat:`, `fix:`, `docs:`, `chore:`,
  `test:`, `refactor:`).
- A new major technology needs a TDR in `docs/tdr/` before it is merged.

## Code

- TypeScript strict mode, including `noUncheckedIndexedAccess` and `exactOptionalPropertyTypes`.
- Validate every external input with Zod (`packages/contracts` for HTTP, `apps/server/src/config.ts`
  for environment).
- Server modules live in `apps/server/src/modules/<name>/` and talk to other modules only through
  their exported service functions. Packages never import from apps (enforced by ESLint).
- No placeholder features presented as working (Rule 5). Unbuilt UI is labelled **Planned**.
- No secrets in code or Git. New configuration goes into `config.ts` and `.env.example`.

## Database

- Change the Drizzle schema in `packages/db/src/schema/`, then `pnpm db:generate`, review the SQL,
  and commit it. Never edit a merged migration. Hand-written SQL uses `drizzle-kit generate --custom`.
- Migrations run before the server starts in every environment.

## Testing strategy

| Layer       | Tool       | Runs against                                          | Where                                |
| ----------- | ---------- | ----------------------------------------------------- | ------------------------------------ |
| Unit        | Vitest     | Nothing external (injected fakes)                     | `src/**/*.test.ts`, `test/*.test.ts` |
| Integration | Vitest     | Real Postgres (`TEST_DATABASE_URL`, skipped if unset) | `test/*.integration.test.ts`         |
| End to end  | Playwright | Real server + web + database                          | `apps/web/e2e/`                      |

`pnpm check` must pass before a branch is merged; CI also runs e2e, a production dependency audit,
and gitleaks. Report actual results; never mark a test as passing that did not run (spec §28).

## Deployment strategy

Phase 1 runs locally on the user's machine (server bound to `127.0.0.1`, Postgres in Docker).
Hosted environments (staging, production) with separate credentials, release channels, and
rollback are introduced when the product needs remote access, with a TDR at that time.
