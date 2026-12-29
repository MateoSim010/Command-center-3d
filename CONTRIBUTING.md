# Contributing

Thanks for helping with AI Command Center. Code, bug reports, translations, documentation and
testing are all welcome.

Please be kind: everyone here follows the [code of conduct](CODE_OF_CONDUCT.md). Report security
problems through the [security policy](SECURITY.md), never in a public issue.

## Before you start

- **Small fix** (a typo, a clear bug, a translation): open a pull request right away.
- **New feature or bigger change:** open an issue first, so we can agree on the approach before
  you spend time on it. The [roadmap](docs/roadmap.md) shows what has been built so far.
- **Taking an existing issue:** leave a comment, so two people don't do the same work.

## Set up your computer

You need Node 24 or newer, pnpm 12 or newer, and Docker.

1. Fork the repository on GitHub, then clone your fork:

   ```bash
   git clone https://github.com/YOUR-NAME/Command-center-3d.git
   cd Command-center-3d
   pnpm install
   cp .env.example .env
   ```

2. Generate a key with `openssl rand -base64 32` and put it in `.env` as `MASTER_KEY`.

3. Start the database and the app:

   ```bash
   pnpm db:up
   pnpm db:migrate
   pnpm dev
   ```

4. Open http://localhost:5173 and create an account. It exists only on your computer.

You don't need a paid AI account. The tests use a stand-in for the AI providers, and
[Ollama](https://ollama.com/download) runs free models locally.

## Find your way around

| Folder               | What is in it                                                |
| -------------------- | ------------------------------------------------------------ |
| `apps/web`           | The web app (React)                                          |
| `apps/server`        | The API; each feature is a folder in `src/modules`           |
| `apps/agent`         | The local agent that reaches your files and computer         |
| `apps/voice`         | The voice satellite (Python)                                 |
| `packages/contracts` | Shapes of the data that the web app and server exchange      |
| `packages/db`        | Database schema and migrations                               |
| `packages/ai`        | AI providers, and the stand-ins that the tests use           |
| `packages/security`  | Encryption, tokens and other security code                   |
| `packages/sdk`       | Typed client for your own scripts                            |
| `docs/tdr`           | Why things are built the way they are, one file per decision |

The [architecture](docs/architecture.md) page explains how these fit together.

## Make your change

1. Create a branch, such as `fix/short-description` or `feat/short-description`.
2. Keep it to one topic. Small pull requests are reviewed faster.
3. Follow the [development standards](docs/development.md). The ones people miss most:
   - Text on screen goes in the English, Dutch and German files in `apps/web/src/i18n`. If you don't
     speak one of them, use the English text there and say so in your pull request.
   - Never edit a migration that is already merged. Change the schema and run `pnpm db:generate`.
   - A major new technology needs a short decision record in `docs/tdr`.
4. Add or update tests for what you changed.
5. Run the checks:

   ```bash
   pnpm check       # formatting, lint, types, unit and integration tests
   pnpm test:e2e    # browser tests, for changes people can see
   ```

   The first browser test run needs a browser:
   `pnpm --filter @acc/web exec playwright install chromium`

   Integration tests are skipped if `TEST_DATABASE_URL` is not set. `.env.example` sets it.

6. Start commit messages with `feat:`, `fix:`, `docs:`, `test:`, `refactor:` or `chore:`.

## Open the pull request

Describe what changed and why, and add a screenshot if it changes the screen. If you couldn't run
some of the checks, say which ones. The same checks run on GitHub, and they need to pass before a
merge.

You may use AI tools. Read and test the result yourself first, and be ready to explain it.

By contributing, you agree that your work is released under the [MIT license](LICENSE).
