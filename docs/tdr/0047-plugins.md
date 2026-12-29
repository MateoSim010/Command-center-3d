# TDR 0047 — Plugins

Status: Accepted (2026-12-23)

## Context

Spec §27 Phase 6 asks for a plugin ecosystem. The owner can already share one workflow as a
file (M19), but a way of working is usually more than that: a few agents with their
instructions, the integrations they use and the workflows around them. Sharing that by hand
means copying instructions and settings one by one. Installing it should never give the shared
parts more power than the owner would give the same parts made themselves.

## Decision

**A plugin is one JSON file** (`acc-plugin/1`) with a name (`a-z0-9-`), a version (`x.y.z`), a
description and up to:

- 20 agents: name, description, instructions, tools, and the names of integrations in the
  plugin it uses. No model: the owner's routing chooses one;
- 10 integration templates: a name and an address only. A token is never part of a plugin;
  the owner adds their own;
- 20 workflows, as workflow packages (M19), with their own code hash.

The file carries a SHA-256 over its contents. A file whose hash does not match is refused as
damaged or edited. The hash shows integrity, not who made it: there is no signing, since there
is no marketplace or publisher yet.

**The same rules as the owner's own.** The plugin schema applies the rules of the agent form: no
agent mixes the web with private data, the desktop with other tools, or integrations with
other tools. Workflows go through the same import as M19.

**Inspect, then install what was inspected.** `POST /api/v1/plugins/inspect` shows what the plugin
adds, the names it is added under (`Name (plugin)` when a name is taken), and what to watch:
agents that may change files, use the desktop, read private data or use the web; where each
integration sends data; and the security findings of each workflow. Installing sends the hash
the owner saw (`approvedHash`); a different file is refused. A plugin of the same name is
installed only after the old one is removed.

**Installing starts safe.** Integrations start without a token and with every tool at "Ask
first". Workflow files are saved in a repository the owner chooses, never over an existing
file. They are not approved, and their schedules start switched off. If a step fails, what was
already added is taken away again. `plugin.install` is audited with the hash.

**Removing.** Removing a plugin removes the agents and integrations it added that still exist.
Workflow files stay: they are files in the owner's repository now, and may have been changed.
The answer names them. `plugin.remove` is audited.

**Making a plugin.** Settings → Plugins → Make a plugin puts the owner's own agents (not the
built-in ones), integrations on the web (not local MCP servers, which only exist on one
computer) and workflows into a file. An agent can only go in together with the integrations
it uses. Never in the file: tokens, keys, run history, inputs or webhook tokens.
`plugin.export` is audited.

**Storage.** A `plugins` row per installed plugin: name, version, description, hash and the ids
of what it added (`items`), unique per owner and name.

## Consequences

- A plugin is a convenient way to copy definitions, not a trust grant: everything it adds
  meets the same approvals, budgets and permissions as before.
- No updates in place yet: remove and install the new version. Agents' runs and history stay
  when an agent is removed, as for any agent.
- A marketplace, publisher signatures and multi-user sharing are left for when the owner asks
  for them (roadmap Phase 6).
