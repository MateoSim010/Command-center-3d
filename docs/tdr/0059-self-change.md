# TDR 0059 — Changing the Command Center itself

Status: Accepted (2026-12-24)

## Context

The owner wants to ask the Command Center for a change to itself, directly or through Claude
Code. They chose that small changes may merge by themselves after green tests, while large ones
wait for their approval (Phase 9). The Developer agent (TDR 0018) already changes a repository in
its own Git worktree, runs the checks the owner allows, and asks for approval before the merge.
The review (M15) adds a risk rating. What was missing: a way to ask from a conversation, knowing
which repository is the Command Center's own code, and a rule that merges small changes.

## Decision

**Setup (Settings → Change the Command Center itself).** The owner chooses a linked Git
repository and the check that must pass, both stored per owner (`self_change_config`). The card
shows the setup steps on the computer: allow the folder, turn on Git changes, and add the check.
The check is a task such as `pnpm run check:self`, a new root script. It installs the
dependencies in the fresh worktree, then runs format, lint, typecheck and the unit tests. The
local agent's own tests are left out: some only work with Windows developer mode, and changes
to the agent are never small anyway. Integration tests skip without a test database, as in any
fresh copy; CI still runs everything.

**Asking.** The chat instructions describe a ```change block `{"request","title"}`. The chat shows
it as a card with the request (editable), the repository and the check, and **Make this change**.
`POST /api/v1/self/changes` starts the built-in Developer on that repository. Its task has the
title as its first line, so that line becomes the commit subject. It also has the owner's words
and how to work: follow the code's style, keep the change small, add tests, and run the check
until it passes after the last edit. The run is marked `self_change`. With the owner's Claude
subscription connected, automatic model choice runs it through Claude Code (TDR 0034).

**The rule.** When such a run ends with changes and the merge approval is pending, the server
decides once (`selfChangeDecision`). It is small only if all of these hold:

- merging by itself is on, the run succeeded, and the chosen check passed after the last edit;
- at most 6 files and 150 changed lines; nothing deleted or moved; no binary changes;
- nothing in the database, dependencies, lockfile, CI, sign-in, secrets, tokens, devices, audit,
  this rule itself, the HTTP layer, security, the local agent, the voice satellite, Docker,
  scripts or the assistants' instruction files;
- the risk is not high or critical.

A small change is approved by the rule: the merge runs as usual, and the audit records
`approval.approve` with actor `system` and the rule. Anything else stays pending and records
`self.review_needed` with the reasons. The run carries the decision, and the chat card shows it:
"Merged by your rule", or "Waiting for your approval" with the reasons in plain words.

## Alternatives

- **Open a pull request on GitHub and merge on green CI.** That matches how the code is built
  today, but it needs a GitHub token or `gh` on the computer, and a way to follow CI. The app's
  merge approval already shows the exact diff, the checks and the review. A push to GitHub
  stays the owner's step (or Claude Code's, when they ask for it).
- **Let Claude Code change the code with its own tools.** It would bypass the worktree, the
  checks and the approvals (TDR 0034). Claude Code is used as the model only.
- **Count only lines.** One line in a migration or in the sign-in code can matter more than a
  hundred lines of text. The sensitive paths keep those for the owner.

## Consequences

- "Make the orb a bit bigger" can land without a click, and the chat says why it did or did not.
- A merged change is in the owner's working copy. The running Command Center uses it after a
  restart (and a build, for the local dashboard). It is not pushed anywhere by itself.
- The local check is the "green tests". CI runs the full suite again once the owner pushes.
