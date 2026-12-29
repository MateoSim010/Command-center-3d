# TDR 0021 — Workflows: scripts that run on your computer without AI

Status: Accepted (2026-12-11)

## Context

Phase 4 · M16 (spec §14.3, Phase 4). A workflow is a deterministic script that runs without an AI
model or coding agent at run time. The hard rule from Phase 2 stays: the server can never make
the owner's computer run code the owner did not put there and approve.

## Decision

**Workflows are files in the repository.** A workflow is a TypeScript (`.ts`, `.mts`),
JavaScript (`.js`, `.mjs`, `.cjs`) or Python (`.py`) file in the `workflows/` folder of a linked
Git repository, at most 256 KB. The first comment line is its description. Workflows are versioned
with Git like the rest of the code, and nothing about them is stored only on the server.

**Off until the owner turns them on, per folder.** The local agent lists, reads and runs
workflows only for folders with `workflows: true` in its own config
(`acc-agent workflows <folder> on`). Otherwise it answers `not_allowed`.

**The server names a version, never code.** To run, the server sends the file name and the SHA-256
of the content it showed the owner. The agent reads the file again, and if the hash differs it
refuses (`stale`). The server cannot send a script, arguments or a different interpreter:
Node.js runs JavaScript and TypeScript (the agent's own `node`, with type stripping), and
`python3` (`python` on Windows) runs Python, with `-u`.

**Each new version is approved once.** The first run of a version creates a
`workflow.approve` approval that shows the exact code. Its risk is high (`new_code`: code that has
not run before will run on your computer), so it needs the explicit acknowledgement. After
approval the server records the (repository, file, hash) as trusted in `workflow_versions`.
Later runs of that version start at once, and any change to the file is a new version. A rejected
or expired approval cancels the waiting run.

**Running.** Runs go through the agent's task runner, with the same limits as tasks: the
repository as working directory, a time limit (default 300 s, at most 3600 s), output capped and
marked as cut, and a stop. Input is JSON (at most 32 KB) in `ACC_WORKFLOW_INPUT`. A script returns
a result by printing a line `::result::` followed by JSON. The last such line counts. Runs record
status, exit code, duration, output, result and error. Runs still running when the server stops
are marked interrupted at start. Starting, approving and finishing are audited (`workflow.*`).

## Consequences

- No AI cost at run time. Development-time cost (an agent writing a workflow) stays with agent
  runs.
- An approved version runs with the owner's own permissions; there is no sandbox yet. The approval
  screen says so. Container sandboxes stay on the security roadmap.
- Workflows need the computer online. Cloud execution is deferred.
- Schedules, event triggers and retry/resume come in M17, the Studio (editor, test runs, version
  diff, AI-assisted writing) in M18, and the library with import/export and security inspection
  in M19.
