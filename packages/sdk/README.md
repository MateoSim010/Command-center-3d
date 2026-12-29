# @acc/sdk

Typed client for the AI Command Center API (Phase 6 · M40, TDR 0046). Use it from your own
scripts and tools. It signs in with a personal access token.

1. In the app: **Settings → API tokens → Create token**. Choose "Only read" unless the script
   must change things. Copy the token: it is shown once.
2. In your script (inside this repository, or after copying `packages/sdk`):

```ts
import { createAccClient } from '@acc/sdk';

const acc = createAccClient({
  baseUrl: 'http://localhost:3000',
  token: process.env.ACC_TOKEN!, // acc_pat_…
});

const projects = await acc.projects.list();
const decisions = await acc.decisions.list(projects[0]!.id);

// With a "Read and change" token: start an agent and wait for its answer.
const [researcher] = (await acc.agents.list()).filter((a) => a.name === 'Researcher');
const run = await acc.agents.run(researcher!.id, {
  projectId: projects[0]!.id,
  task: 'Summarise the open decisions',
});
const done = await acc.runs.wait(run.id);
console.log(done.run.status, done.run.result);
```

Tasks work the same way. Without an `agentId`, the orchestrator makes a plan that may wait for your
approval in the app:

```ts
const task = await acc.tasks.create({
  projectId: projects[0]!.id,
  description: 'Prepare the launch checklist',
});
const { task: now, events } = await acc.tasks.get(task.id);
console.log(now.status, events.length);
await acc.tasks.cancel(task.id); // `retry` starts a failed or cancelled task again
const open = await acc.tasks.list({ active: 'true' });
```

Every answer is checked against the app's own contracts. Errors arrive as `AccApiError` with
`status` and `code`, for example `token_scope` when a read token tries to change something.

A token can never manage tokens, sign in, see AI provider keys, reach backups or pair
computers. Runs started with a token have the same limits, budgets and approvals as runs
started in the app.
