#!/usr/bin/env -S node --import tsx
import { parseArgs } from 'node:util';
import {
  addRoot,
  addTask,
  defaultConfigPath,
  loadConfig,
  removeRoot,
  removeTask,
  saveConfig,
  setGitWrite,
  setDesktop,
  setPc,
  setNotesWrite,
  setWorkflows,
  addMcpServer,
  removeMcpServer,
} from './config.js';
import { pairDevice, startAgent } from './connection.js';

const USAGE = `AI Command Center local agent

Usage:
  acc-agent pair <server-url> <code> [--name <device name>]
                                   Pair this computer using the code shown in Settings → Devices
  acc-agent folders                List the folders this agent allows
  acc-agent allow <name> <folder>  Allow a folder (restart the agent afterwards)
  acc-agent revoke <name>          Stop allowing a folder (restart the agent afterwards)
  acc-agent git-write <name> on|off
                                   Allow Git commits, branches, pull and push in a folder.
                                   Each one still needs your approval in the app. Off by default.
  acc-agent workflows <name> on|off
                                   Allow the scripts in the folder's workflows/ to run.
                                   Each new version still needs your approval in the app.
  acc-agent notes-write <name> on|off
                                   Allow the app to save new notes (research) in a folder.
                                   Only new Markdown files; existing notes are never changed.
  acc-agent desktop on|off         Allow agent runs to use this computer's screen, mouse and
                                   keyboard. Each run is started and watched by you in the app,
                                   and only works while you are signed in and not locked.
  acc-agent pc on|off              Quick actions (on by default): open apps, folders, websites
                                   and windows, and set the volume, when you ask in a chat or
                                   by voice. Nothing is deleted, sent or bought this way.
  acc-agent tasks                  List the tasks the app may ask to run
  acc-agent task add <task> --folder <name> [--cwd <sub-folder>] [--timeout <seconds>] -- <command> [args...]
                                   Allow a command, e.g.  task add test --folder app -- npm test
                                   It runs without a shell, with a clean environment, and only
                                   after you approve each run in the app.
  acc-agent task remove <task>     Remove a task
  acc-agent mcp                    List the MCP servers the app may use on this computer
  acc-agent mcp add <name> [--env KEY=value]... [--cwd <folder>] -- <command> [args...]
                                   Offer an MCP server that runs here, e.g.
                                   mcp add files -- npx -y @modelcontextprotocol/server-filesystem C:/Docs
                                   The app sees its tools; you decide per tool what agents may do.
                                   --env values (such as its own API key) stay on this computer.
  acc-agent mcp remove <name>      Stop offering an MCP server
  acc-agent start                  Connect and serve requests (Ctrl+C to stop)
  acc-agent status                 Show the config file and pairing

Options:
  --config <file>   Config file (default: ~/.acc-agent/config.json, or $ACC_AGENT_CONFIG)
`;

async function main(argv: string[]): Promise<number> {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      config: { type: 'string' },
      name: { type: 'string' },
      folder: { type: 'string' },
      cwd: { type: 'string' },
      timeout: { type: 'string' },
      env: { type: 'string', multiple: true },
      help: { type: 'boolean', short: 'h' },
    },
  });
  const [command, ...args] = positionals;
  const file = values.config ?? defaultConfigPath();
  if (values.help || !command) {
    console.log(USAGE);
    return command || values.help ? 0 : 1;
  }
  const config = await loadConfig(file);

  switch (command) {
    case 'pair': {
      const [serverUrl, code] = args;
      if (!serverUrl || !code) break;
      const paired = await pairDevice(serverUrl, code, values.name);
      await saveConfig(file, {
        ...config,
        serverUrl,
        deviceId: paired.device.id,
        deviceName: paired.device.name,
        token: paired.token,
      });
      console.log(`Paired as "${paired.device.name}". Config saved to ${file}`);
      if (config.roots.length === 0) {
        console.log('Next: allow a folder with  acc-agent allow <name> <folder>');
      }
      console.log('Then run:  acc-agent start');
      return 0;
    }
    case 'folders': {
      if (config.roots.length === 0) console.log('No folders allowed yet.');
      for (const r of config.roots) {
        const flags = [
          r.gitWrite && 'Git changes allowed',
          r.workflows && 'workflows on',
          r.notesWrite && 'saving notes allowed',
        ].filter(Boolean);
        console.log(`${r.name}\t${r.path}${flags.length ? `\t(${flags.join(', ')})` : ''}`);
      }
      return 0;
    }
    case 'allow': {
      const [name, folder] = args;
      if (!name || !folder) break;
      const next = await addRoot(config, name, folder);
      await saveConfig(file, next);
      console.log(`Allowed "${name}" → ${next.roots.at(-1)?.path}`);
      return 0;
    }
    case 'revoke': {
      const [name] = args;
      if (!name) break;
      await saveConfig(file, removeRoot(config, name));
      console.log(`"${name}" is no longer allowed.`);
      return 0;
    }
    case 'git-write': {
      const [name, state] = args;
      if (!name || (state !== 'on' && state !== 'off')) break;
      await saveConfig(file, setGitWrite(config, name, state === 'on'));
      console.log(
        `Git changes in "${name}" are ${state === 'on' ? 'allowed (each one approved in the app)' : 'off'}.`,
      );
      return 0;
    }
    case 'workflows': {
      const [name, state] = args;
      if (!name || (state !== 'on' && state !== 'off')) break;
      await saveConfig(file, setWorkflows(config, name, state === 'on'));
      console.log(
        `Workflows in "${name}" are ${state === 'on' ? 'allowed (each new version approved in the app)' : 'off'}.`,
      );
      return 0;
    }
    case 'notes-write': {
      const [name, state] = args;
      if (!name || (state !== 'on' && state !== 'off')) break;
      await saveConfig(file, setNotesWrite(config, name, state === 'on'));
      console.log(
        `Saving new notes in "${name}" is ${state === 'on' ? 'allowed (only new files, each saved by you in the app)' : 'off'}.`,
      );
      return 0;
    }
    case 'desktop': {
      const [state] = args;
      if (state !== 'on' && state !== 'off') break;
      await saveConfig(file, setDesktop(config, state === 'on'));
      console.log(
        state === 'on'
          ? 'Desktop control is on: agent runs you start in the app may use this screen, mouse and keyboard. Restart the agent to apply.'
          : 'Desktop control is off. Restart the agent to apply.',
      );
      return 0;
    }
    case 'pc': {
      const [state] = args;
      if (state !== 'on' && state !== 'off') break;
      await saveConfig(file, setPc(config, state === 'on'));
      console.log(
        state === 'on'
          ? 'Quick actions are on: when you ask, the app may open apps, folders, websites and windows here and set the volume. Restart the agent to apply.'
          : 'Quick actions are off. Restart the agent to apply.',
      );
      return 0;
    }
    case 'tasks': {
      if (config.tasks.length === 0) console.log('No tasks yet.');
      for (const t of config.tasks) {
        const where = t.cwd ? `${t.root}/${t.cwd}` : t.root;
        console.log(`${t.name}\t${where}\t${[t.command, ...t.args].join(' ')}\t(${t.timeoutSec}s)`);
      }
      return 0;
    }
    case 'task': {
      const [action, name, command, ...commandArgs] = args;
      if (action === 'remove' && name) {
        await saveConfig(file, removeTask(config, name));
        console.log(`Task "${name}" removed.`);
        return 0;
      }
      if (action !== 'add' || !name || !command || !values.folder) break;
      const timeoutSec = values.timeout === undefined ? undefined : Number(values.timeout);
      if (timeoutSec !== undefined && !Number.isInteger(timeoutSec)) {
        throw new Error('--timeout must be a whole number of seconds');
      }
      await saveConfig(
        file,
        addTask(config, {
          name,
          root: values.folder,
          command,
          args: commandArgs,
          ...(values.cwd === undefined ? {} : { cwd: values.cwd }),
          ...(timeoutSec === undefined ? {} : { timeoutSec }),
        }),
      );
      console.log(`Task "${name}" added. Restart the agent to offer it to the app.`);
      return 0;
    }
    case 'mcp': {
      const [action, name, mcpCommand, ...mcpArgs] = args;
      if (!action) {
        if (config.mcp.length === 0) console.log('No MCP servers yet.');
        for (const s of config.mcp) {
          const env = Object.keys(s.env);
          console.log(
            `${s.name}\t${[s.command, ...s.args].join(' ')}${env.length ? `\t(env: ${env.join(', ')})` : ''}`,
          );
        }
        return 0;
      }
      if (action === 'remove' && name) {
        await saveConfig(file, removeMcpServer(config, name));
        console.log(`MCP server "${name}" removed. Restart the agent to apply.`);
        return 0;
      }
      if (action !== 'add' || !name || !mcpCommand) break;
      const env: Record<string, string> = {};
      for (const pair of values.env ?? []) {
        const eq = pair.indexOf('=');
        if (eq < 1) throw new Error('--env needs KEY=value');
        env[pair.slice(0, eq)] = pair.slice(eq + 1);
      }
      await saveConfig(
        file,
        addMcpServer(config, {
          name,
          command: mcpCommand,
          args: mcpArgs,
          env,
          ...(values.cwd === undefined ? {} : { cwd: values.cwd }),
        }),
      );
      console.log(
        `MCP server "${name}" added. Restart the agent, then connect it under Integrations in the app.`,
      );
      return 0;
    }
    case 'status': {
      console.log(`Config: ${file}`);
      console.log(
        config.token
          ? `Paired as "${config.deviceName}" with ${config.serverUrl}`
          : 'Not paired yet.',
      );
      console.log(`Allowed folders: ${config.roots.length}`);
      console.log(`Tasks: ${config.tasks.length}`);
      console.log(`MCP servers: ${config.mcp.length}`);
      console.log(`Desktop control: ${config.desktop ? 'on' : 'off'}`);
      console.log(`Quick actions: ${config.pc ? 'on' : 'off'}`);
      return 0;
    }
    case 'start': {
      const agent = startAgent({
        config,
        onStatus: (status, detail) =>
          console.log(`[${new Date().toISOString()}] ${status}${detail ? ` (${detail})` : ''}`),
      });
      const stop = () => agent.stop();
      process.once('SIGINT', stop);
      process.once('SIGTERM', stop);
      const reason = await agent.done;
      if (reason === 'unauthorized') {
        console.error('The server no longer accepts this computer. Pair it again.');
        return 2;
      }
      if (reason === 'replaced') {
        console.error('Another agent connected with the same pairing; this one stopped.');
        return 3;
      }
      return 0;
    }
    default:
      console.error(`Unknown command: ${command}\n`);
  }
  console.log(USAGE);
  return 1;
}

main(process.argv.slice(2)).then(
  (code) => {
    process.exitCode = code;
  },
  (err: unknown) => {
    console.error(err instanceof Error ? err.message : err);
    process.exitCode = 1;
  },
);
