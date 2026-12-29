# TDR 0018 — Agent changes in isolated Git worktrees

Status: Accepted (2026-12-10)

## Context

Phase 3 lets agents change code. The approved rule is that the owner approves only the merge,
and that until then their working copy is never touched. M12 agents could only read.

## Decision

**One worktree per run.** When an agent has a tool that changes files, the run needs one of
the project's linked repositories. Before the run starts, the local agent creates a Git
worktree (`git worktree add -b acc/<id> … HEAD`) in **its own data folder** (`worktrees` next to
its config, or `workspacesDir`). The worktree is never inside an allowed folder. This works only
where the owner turned Git changes on for that folder on the computer (`acc-agent git-write`),
and only when the repository is on a branch; that branch is where an approved merge goes.

**Tools.** `write_file`, `edit_file` (one exact, unique piece of text), `delete_file`,
`view_changes` and `run_check`. `list_files` and `read_file` on the run's repository read the
worktree, so the agent sees its own edits. The agent checks every path. It must be relative,
must not contain `..`, and must not contain excluded names (`.git`, `.env`, keys…). Whatever part
of the path already exists must really be inside the worktree, so a link cannot lead out. Links
are never written through. Writes are capped at 1 MB per call. `run_check` runs a task the owner
configured for that folder, in the same place inside the worktree, with the usual task limits.
The worktree has no installed dependencies unless the task installs them.

**Review.** When the run ends with changes (whatever its status), the server stores the
changed files, the diff and its SHA-256. It then creates an `agent.merge` approval, requested by
the agent and valid for 7 days. A run without changes removes its worktree.

**Merge.** On approval, the local agent:

1. Refuses if the repository is no longer on the target branch, or if the diff's hash differs
   from the reviewed one.
2. Commits in the worktree, with the owner's own Git identity, without hooks.
3. Replays that commit on the owner's current HEAD, inside the worktree.
4. Fast-forwards the owner's branch (`merge --ff-only`).

If anything conflicts, or local changes are in the way, the worktree goes back to its reviewed
state and nothing in the owner's working copy changes. After a merge, the worktree and its branch
are removed. Discarding (rejecting) removes them too.

**Audit.** `approval.request` is recorded with actor `agent`. `approval.approve` and
`approval.reject` are recorded with actor `user`. The merge itself is recorded as `agent.merge`.

## Consequences

- The owner sees exactly what will land before anything lands.
- A run that ends while the computer is offline keeps its worktree, and the run page says so.
  Worktrees of interrupted runs stay in the agent's data folder until removed.
- Parallel runs on one repository each get their own worktree; merging one may make another
  conflict. The owner then discards it, or runs it again.
