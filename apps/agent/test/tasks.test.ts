import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { type AgentTask, MAX_TASK_OUTPUT_BYTES, type TaskResult } from '@acc/contracts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { addTask, agentConfigSchema } from '../src/config.js';
import { createContext, handle } from '../src/handlers.js';

let base: string;

beforeAll(async () => {
  base = await mkdtemp(path.join(os.tmpdir(), 'acc-agent-tasks-'));
});
afterAll(async () => {
  await rm(base, { recursive: true, force: true });
});

/** Tasks run Node itself, so the tests work the same on Windows, macOS and Linux. */
const node = (name: string, script: string, timeoutSec = 30): AgentTask => ({
  name,
  root: 'app',
  cwd: '',
  command: process.execPath,
  args: ['-e', script],
  timeoutSec,
});

const ctx = (...tasks: AgentTask[]) => createContext([{ name: 'app', path: base }], [], tasks);
const runTask = (c: ReturnType<typeof ctx>, name: string, runId = name) =>
  handle(c, 'task.run', { runId, name }) as Promise<TaskResult>;

describe('local tasks', () => {
  it('runs a configured command in its folder and reports output and exit code', async () => {
    const c = ctx(
      node('where', 'console.log(process.cwd()); console.error("warn"); process.exit(3)'),
    );
    const result = await runTask(c, 'where');
    expect(result).toMatchObject({ exitCode: 3, stopped: null, truncated: false });
    expect(result.output).toContain(path.basename(base));
    expect(result.output).toContain('warn');
    expect(c.running.size).toBe(0);
  });

  it('runs only tasks from the config, by name', async () => {
    await expect(runTask(ctx(), 'rm')).rejects.toMatchObject({ code: 'unknown_task' });
    await expect(
      handle(ctx(), 'task.run', { runId: 'x', name: 'x', command: 'sh', args: ['-c', 'id'] }),
    ).rejects.toMatchObject({ code: 'unknown_task' });
  });

  it('gives tasks a clean environment without the agent secrets', async () => {
    process.env.ACC_TEST_SECRET_TOKEN = 'do-not-leak';
    try {
      const result = await runTask(
        ctx(node('env', 'console.log(JSON.stringify(Object.keys(process.env)))')),
        'env',
      );
      const keys = JSON.parse(result.output) as string[];
      expect(keys).not.toContain('ACC_TEST_SECRET_TOKEN');
      expect(keys.some((k) => k.toUpperCase() === 'PATH')).toBe(true);
      expect(keys).toContain('CI');
    } finally {
      delete process.env.ACC_TEST_SECRET_TOKEN;
    }
  });

  it('stops a task that runs too long', async () => {
    const result = await runTask(ctx(node('slow', 'setInterval(() => {}, 1000)', 1)), 'slow');
    expect(result.stopped).toBe('timeout');
    expect(result.durationMs).toBeGreaterThanOrEqual(900);
  });

  it('can be canceled, and one run of a task at a time', async () => {
    const c = ctx(node('wait', 'console.log("started"); setInterval(() => {}, 1000)'));
    const running = runTask(c, 'wait', 'run-1');
    await expect(runTask(c, 'wait', 'run-2')).rejects.toMatchObject({ code: 'busy' });
    await new Promise((r) => setTimeout(r, 300));
    expect(await handle(c, 'task.cancel', { runId: 'run-1' })).toEqual({ canceled: true });
    expect((await running).stopped).toBe('canceled');
    expect(await handle(c, 'task.cancel', { runId: 'run-1' })).toEqual({ canceled: false });
  });

  it('keeps the end of long output', async () => {
    const script = `process.stdout.write("x".repeat(${MAX_TASK_OUTPUT_BYTES})); console.log("THE END")`;
    const result = await runTask(ctx(node('loud', script)), 'loud');
    expect(result.truncated).toBe(true);
    expect(result.output.length).toBe(MAX_TASK_OUTPUT_BYTES);
    expect(result.output.trimEnd().endsWith('THE END')).toBe(true);
  });

  it('reports a command that does not exist', async () => {
    const missing = { ...node('missing', ''), command: 'acc-no-such-command', args: [] };
    await expect(runTask(ctx(missing), 'missing')).rejects.toMatchObject({ code: 'not_found' });
  });

  it('validates tasks when they are added to the config', () => {
    const config = agentConfigSchema.parse({ roots: [{ name: 'app', path: base }] });
    const ok = addTask(config, { name: 'test', root: 'app', command: 'npm', args: ['test'] });
    expect(ok.tasks[0]).toMatchObject({ cwd: '', timeoutSec: 600 });
    expect(() => addTask(ok, { name: 'test', root: 'app', command: 'x' })).toThrow(/already/);
    expect(() => addTask(config, { name: 'Bad Name', root: 'app', command: 'x' })).toThrow();
    expect(() => addTask(config, { name: 'x', root: 'nope', command: 'x' })).toThrow(/folder/);
    expect(() => addTask(config, { name: 'x', root: 'app', command: 'build.cmd' })).toThrow(
      /shell/,
    );
    expect(() => addTask(config, { name: 'x', root: 'app', command: 'x', cwd: '../up' })).toThrow(
      /inside/,
    );
  });
});
