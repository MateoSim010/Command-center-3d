# TDR 0023 — Workflow Studio: edit, compare, write with AI

Status: Accepted (2026-12-11)

## Context

Phase 4 · M18 (spec §14.3: "Code-based Workflow Studio", "Track actual development-time and
execution-time costs separately"). Until M18 the owner wrote workflow files in their own editor.
The Studio lets them create and change workflows in the Command Center, see what changed since
the version they approved, and let AI draft the code. Running stays AI-free and approval-gated.

## Decision

**Editing writes the file on the computer.** Saving sends the code and the version it was edited
from (`baseHash`, or null for a new file) to the agent (`workflow.write`). The agent writes only
when workflows are on for that folder. It writes only to `workflows/<name>` with a workflow
extension, creating the folder if needed. It never writes through a link. It writes to a temporary
file and renames it, so nobody sees half a file. It refuses to create a file that exists
(`conflict`) or to replace one that changed since the edit began (`stale`). Saving is the owner's
own action and is audited (`workflow.save`); it is not an approval. The next run of the new
version waits for approval, showing the code.

**Compare with what was approved.** When a version is approved its code is stored with it
(`workflow_versions.content`). The Studio shows a line diff between the editor and the last
approved version. It is computed in the browser and skipped for very large files.

**Write with AI.** The owner describes what the workflow should do, or what to change. The server
makes one model call (routed and budget-checked like other AI work) that must call
`submit_workflow` with the complete file and a summary. The prompt gives the rules: a one-line
description comment, input from `ACC_WORKFLOW_INPUT`, the result after `::result::`, built-ins
only, and nothing destructive or secret. The draft goes into the editor; nothing is saved or run
until the owner does that.

**Development cost apart from running.** Each draft is recorded as ordinary usage, so it counts
toward budgets. It is also recorded in `workflow_drafts`, per workflow file. The Studio shows
"writing with AI so far: $x · running: no AI cost". Audited as `workflow.draft`.

## Consequences

- The server can now write files on the computer, but only in `workflows/`, only where the owner
  turned workflows on, and never anything that runs without the owner approving that exact code.
- There is no syntax check or test run of unsaved code. A test run is a normal run of the saved
  version, after approval.
- The editor is a plain text area. A richer code editor can replace it without changing the API.
