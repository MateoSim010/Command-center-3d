# TDR 0061 — The agent team: Marketing, Data analyst and Personal assistant

Status: Accepted (2026-12-25)

## Context

Phase 10 asks for one coordinated team: a Master agent that plans and assigns, and Research,
Developer, Marketing, Data and Personal Assistant agents. The orchestrator (TDR 0019) is the Master
agent. It drafts the plan, chooses agents by their track record, runs independent steps in
parallel and passes results on, and tasks (TDR 0060) track it. Research (Researcher, Web
researcher), development (Code reader, Developer, Reviewer) and the screen (Desktop operator)
were built in already. What was missing: agents for marketing, data and the owner's own
overview, tools that give those agents something real to work with, and the owner's control
over the team: pause, resume and give work to another agent.

## Decision

**Three more built-ins.** They are created for every owner like the others (existing owners get
them on the next list). None changes files, operates the screen or reaches another application,
so a plan of them may start without approval (TDR 0060).

- **Marketing:** notes, the content calendar, the product numbers (when allowed), decisions;
  `draft_marketing_item`. Its instructions:
  - never invent numbers, reviews, quotes or results;
  - write in the tone the notes ask for (Dutch: B1);
  - posts stay drafts; nothing goes out.
- **Data analyst:** folders, files and `table_summary`. Every number it reports comes from that
  tool.
- **Personal assistant:** `list_tasks`, `project_overview`, notes and decisions. It answers
  with priorities: what needs the owner first. Every status and number comes from the tools.

**New tools** (catalogue in contracts, run on the server):

- `list_tasks`: the owner's tasks across projects (title, status, priority, project, age,
  error). It is the one tool that reaches beyond the run's project. It shows only task metadata
  the owner already sees in the Activity Center, which is what an assistant needs.
- `project_overview`: what needs the owner, the work of 7 days, knowledge and this month's AI
  costs. It covers this project or all of them (at most 20) and comes from the project overview
  (M22).
- `table_summary`: a CSV or TSV file from a project folder, parsed on the server (quoted cells,
  `,` `;` or tab, Dutch and English number formats, € and %).
  - Number columns: sum, mean, min and max.
  - Text columns: the most common values.
  - Totals per value of a column, at most 30 groups.
  - At most 50,000 rows.

  Models are poor at adding up many numbers, so the tool counts.

- `marketing_calendar`: the posts with channel, status, day and text.
- `draft_marketing_item`: adds a post as **draft**, noting which run drafted it, audited as
  `marketing.item_draft` by the agent. Approving and posting stay the owner's (TDR 0032).
- `marketing_numbers`: the product's counts (never names) and revenue. These are sent to the
  model the agent uses, so they are only read when the owner turns on **Let agents read these
  numbers** on the Marketing page (`marketing_settings.agents_read_numbers`, default off).
  Otherwise the tool says so and tells the agent not to guess. This follows the owner's rule
  that data from the app goes to outside services only with their approval.

**Pause and resume.** `agents.paused_at`. `POST /api/v1/agents/:id/pause` and `/resume`,
audited.

- A paused agent starts no new run (409 `agent_paused`); a run already going goes on and can be
  stopped on its page.
- The orchestrator does not offer paused agents when it plans.
- A plan step for a paused agent waits with the note "Waiting: … is paused."
- On resume, running plans move on at once.

**Reassign.** `PUT /api/v1/plans/:id/steps/:stepId/agent {agentId}` gives a step that has not
started to another agent, in a draft or a running plan. The repository rule applies: an agent
that changes files needs the plan's repository. It is audited as `plan.reassign`. The plan page
shows **Give to** on waiting steps of a running plan.

**Start again.** `POST /api/v1/tasks/:id/retry {agentId?}` starts a failed or cancelled task as
a new task with the same work and priority. A run may go to another agent; a plan is drafted
again. The task page has **Start again**, with the agent to choose for a run. It is audited as
`task.retry`. Automatic retries with a limit follow in M56.

## Consequences

- The team covers the six roles of the request without new infrastructure: one catalogue, one
  run loop, one orchestrator.
- `list_tasks` is the first tool that is not limited to the run's project. Any new tool like it
  must stay limited to what the owner already sees.
- Product numbers reach a model only after the owner's switch. Drafts never leave the Command
  Center.
- Not yet: the agent's own workspace in the 3D world (M60), and its memory (M57).
