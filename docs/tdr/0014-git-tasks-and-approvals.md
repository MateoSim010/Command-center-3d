# TDR 0014 — Git, local tasks and approvals

Status: Accepted (2026-12-10)

## Context

Phase 2 · M9 adds Git for linked repositories (status, history, diffs, and commit, branch, pull
and push) and lets the app run a few commands in a project folder, such as tests. These are the
first features that change things on the user's computer. Spec §9 asks for explicit approval of
higher-risk actions and an audit trail. Spec §10.3 asks for sandboxing "enforced by
infrastructure, not merely AI instructions". Spec §10.5 asks for standard user rights and never an
unrestricted shell. Phase 3 will let AI agents propose actions, so the approval step must be a real
gate that a later caller cannot skip, not a confirm dialog.

## Decision

**Two independent gates for every change.**

1. **The computer allows it.** Git writes are off for every allowed folder until the owner runs
   `acc-agent git-write <folder> on` on that computer. Tasks exist only when the owner adds them
   there with `acc-agent task add <name> --folder <folder> -- <command> [args…]`. The agent
   enforces both. The server can see the settings but cannot change them.
2. **The owner approves each operation in the app.** A request (commit, switch or create a branch,
   pull, push, run a task) only creates a pending row in `approvals`. The row holds a one-line
   summary and the exact parameters the agent will receive. **Approve and run** moves it from
   `pending` to `running` with one conditional update, so it runs at most once. Pending approvals
   expire after an hour. The result (Git output, or the task's exit code and output) is stored
   with the approval.

A forged or replayed approval still fails if the computer does not allow the operation; a test
writes one straight into the database to check this.

**Approve what was reviewed.** A commit carries the HEAD it was reviewed at and the content hash of
every selected file, as Git computes it (`git hash-object`). The agent refuses with `stale` if
either changed, so an edit made after review is never committed. A push carries the branch and
HEAD in the same way. A rename commits both paths.

**Git hardening** (agent, every command):

- Run without a shell (`spawn`), with `GIT_TERMINAL_PROMPT=0` (never wait for a password),
  `GIT_LITERAL_PATHSPECS=1` (file names are never patterns), and a scrubbed environment.
- Hooks are off (`core.hooksPath` set to an empty folder). A hook is arbitrary code that the
  approval did not cover.
- No external diff or text-conversion programs, no pager, no colour, no `ext::` remotes.
- Pull is `--ff-only --no-rebase`: no merge commits, nothing rewritten. Push is never forced, so a
  diverged branch fails.
- The repository's top level must be inside the allowed folder. A folder that is only part of a
  larger repository is refused, because Git would act on all of it.
- The excluded names from M6 (`.env*`, keys, `.ssh`, …) are left out of status and commit file
  lists, and refused for diffs and commits.

**Tasks** run the configured command without a shell. The server only ever sends the task's name.
Each task runs in its folder:

- with a scrubbed environment: `PATH`, home and temp folders, locale; no tokens or keys from the
  agent's environment; `CI=1`;
- with a time limit (default 10 minutes, at most 1 hour); on timeout or **Stop** the whole process
  tree is killed (process group on macOS/Linux, `taskkill /T` on Windows);
- with output capped at 256 KB, keeping the end, where failures are;
- at most one run per task, and two tasks at a time per computer.

`.cmd` and `.bat` files are refused because Windows can only start them through `cmd.exe`. Tasks
finish in the background; the app polls the approval.

**Audit.** `git.read` for each view (status, history, commit, diff: the file path, never content).
`approval.request`, `approval.approve` and `approval.reject`. Then the operation itself (`git.commit`,
`git.switch`, `git.pull`, `git.push`, `task.run`) with its outcome, exit code or error.

**Interrupted work.** If the server restarts while operations are running, it marks them failed on
start instead of leaving them open.

## Alternatives considered

- **Confirm dialog only (no stored approval):** nothing for a later AI caller to stop at. Rejected.
- **Server-side allowlist of commands:** a compromised server could widen it. The agent's own config
  decides, as with allowed folders (TDR 0011).
- **Arbitrary commands with a shell after approval:** quoting and environment leaks; and it is
  exactly the "unrestricted shell" §10.5 rules out.
- **Containers for tasks now:** stronger isolation, but Docker would be required on the user's
  computer. Planned for untrusted code in Phase 3. M9 tasks are commands the owner wrote and
  allowed themselves.
- **Running repository hooks:** useful for linting, but it means running code nobody approved. Off;
  add the linter as a task instead.

## Consequences

- The `approvals` table is the base for Phase 3's risk-tiered approval engine. Risk levels and AI
  requesters are added there; the run-once rule and storing exact parameters stay.
- Pull and push use the user's own Git credentials (credential manager or SSH agent). If none is
  set up, they fail at once instead of prompting.
- Task output is shown when the task finishes, not streamed live. Streaming can be added to the agent
  protocol later.
- On Windows, npm-style `.cmd` shims cannot be tasks. Use `node <script>` or an `.exe` (follow-up:
  a vetted way to start package-manager scripts).
