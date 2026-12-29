import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  parseWorkflowResult,
  type TaskResult,
  type WorkflowListResult,
  type WorkflowSource,
} from '@acc/contracts';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { AgentError } from '../src/guard.js';
import { createContext, handle, type HandlerContext } from '../src/handlers.js';
import { describe as describeScript, runtimeFor } from '../src/workflows.js';

let base: string;
let repo: string;

const sha = (s: string) => createHash('sha256').update(s).digest('hex');
const REPORT = [
  '// Counts to the number it is given.',
  'const input = JSON.parse(process.env.ACC_WORKFLOW_INPUT || "null");',
  'console.log("counting to", input.n);',
  'console.log("::result::" + JSON.stringify({ total: input.n, file: process.env.ACC_WORKFLOW_FILE }));',
  '',
].join('\n');
const TYPED = [
  '/** Typed workflow. */',
  'const n: number = 2;',
  'console.log(`::result::${n * 21}`);',
  '',
].join('\n');

beforeEach(async () => {
  base = await mkdtemp(path.join(os.tmpdir(), 'acc-agent-wf-'));
  repo = path.join(base, 'app');
  await mkdir(path.join(repo, 'workflows'), { recursive: true });
  await writeFile(path.join(repo, 'workflows', 'report.mjs'), REPORT);
  await writeFile(path.join(repo, 'workflows', 'typed.ts'), TYPED);
  await writeFile(path.join(repo, 'workflows', 'notes.md'), '# not a workflow');
  await writeFile(path.join(base, 'outside.mjs'), 'console.log("escaped")');
});
afterEach(async () => {
  await rm(base, { recursive: true, force: true });
});

const ctx = (workflows = true): HandlerContext =>
  createContext([{ name: 'app', path: repo, ...(workflows ? { workflows } : {}) }]);
const target = { root: 'app', path: '' };

async function rejects(p: Promise<unknown>, code: string) {
  const err = await p.then(
    () => null,
    (e: unknown) => e,
  );
  expect(err).toBeInstanceOf(AgentError);
  expect((err as AgentError).code).toBe(code);
}

describe('workflows on the local agent', () => {
  it('lists the scripts in workflows/ with their version and description', async () => {
    const list = (await handle(ctx(), 'workflow.list', target)) as WorkflowListResult;
    expect(list).toEqual({
      enabled: true,
      workflows: [
        {
          file: 'report.mjs',
          language: 'javascript',
          hash: sha(REPORT),
          size: Buffer.byteLength(REPORT),
          description: 'Counts to the number it is given.',
        },
        {
          file: 'typed.ts',
          language: 'typescript',
          hash: sha(TYPED),
          size: Buffer.byteLength(TYPED),
          description: 'Typed workflow.',
        },
      ],
    });
    const source = (await handle(ctx(), 'workflow.read', {
      ...target,
      file: 'report.mjs',
    })) as WorkflowSource;
    expect(source.content).toBe(REPORT);
  });

  it('nothing is listed, read or run where workflows are off', async () => {
    expect(await handle(ctx(false), 'workflow.list', target)).toEqual({
      enabled: false,
      workflows: [],
    });
    await rejects(
      handle(ctx(false), 'workflow.read', { ...target, file: 'report.mjs' }),
      'not_allowed',
    );
    await rejects(
      handle(ctx(false), 'workflow.run', {
        ...target,
        file: 'report.mjs',
        hash: sha(REPORT),
        runId: 'r1',
        input: '{}',
        timeoutSec: 30,
      }),
      'not_allowed',
    );
  });

  it('runs exactly the approved version, with its input, and hands back the result', async () => {
    const result = (await handle(ctx(), 'workflow.run', {
      ...target,
      file: 'report.mjs',
      hash: sha(REPORT),
      runId: 'r1',
      input: JSON.stringify({ n: 3 }),
      timeoutSec: 30,
    })) as TaskResult;
    expect(result.exitCode).toBe(0);
    expect(result.output).toContain('counting to 3');
    expect(parseWorkflowResult(result.output)).toEqual({ total: 3, file: 'report.mjs' });

    const typed = (await handle(ctx(), 'workflow.run', {
      ...target,
      file: 'typed.ts',
      hash: sha(TYPED),
      runId: 'r2',
      input: 'null',
      timeoutSec: 30,
    })) as TaskResult;
    expect(typed.exitCode, typed.output).toBe(0);
    expect(parseWorkflowResult(typed.output)).toBe(42);

    await rejects(
      handle(ctx(), 'workflow.run', {
        ...target,
        file: 'report.mjs',
        hash: sha('something else'),
        runId: 'r3',
        input: '{}',
        timeoutSec: 30,
      }),
      'stale',
    );
  }, 30_000);

  it('only files directly in workflows/, never paths or links that lead out', async () => {
    await symlink(path.join(base, 'outside.mjs'), path.join(repo, 'workflows', 'link.mjs'));
    const list = (await handle(ctx(), 'workflow.list', target)) as WorkflowListResult;
    expect(list.workflows.map((w) => w.file)).not.toContain('link.mjs');
    await rejects(handle(ctx(), 'workflow.read', { ...target, file: 'link.mjs' }), 'outside_root');
    await expect(
      handle(ctx(), 'workflow.read', { ...target, file: '../outside.mjs' }),
    ).rejects.toThrow();
    await rejects(handle(ctx(), 'workflow.read', { ...target, file: 'notes.md' }), 'bad_request');
  });

  it('a repository without workflows/ simply has none', async () => {
    await rm(path.join(repo, 'workflows'), { recursive: true });
    expect(await handle(ctx(), 'workflow.list', target)).toEqual({ enabled: true, workflows: [] });
  });
});

describe('workflow helpers', () => {
  it('reads the description from the first comment', () => {
    expect(describeScript('#!/usr/bin/env python3\n# Sends the report\nprint(1)')).toBe(
      'Sends the report',
    );
    expect(describeScript('"""Cleans up."""\n')).toBe('Cleans up.');
    expect(describeScript('const a = 1;')).toBeNull();
  });

  it('starts Node with this agent’s own Node, Python from PATH', () => {
    expect(runtimeFor('typescript', 'a.ts').command).toBe(process.execPath);
    expect(runtimeFor('python', 'a.py', 'linux')).toEqual({
      command: 'python3',
      args: ['-u', 'a.py'],
    });
    expect(runtimeFor('python', 'a.py', 'win32').command).toBe('python');
  });

  it('takes the last result line, as JSON when it is JSON', () => {
    expect(parseWorkflowResult('a\n::result::{"x":1}\nb\n::result::2\n')).toBe(2);
    expect(parseWorkflowResult('::result:: plain text')).toBe('plain text');
    expect(parseWorkflowResult('no result')).toBeNull();
  });

  it('saves workflow files only in workflows/, only when on, never over a changed file', async () => {
    const write = (params: object, workflows = true) =>
      handle(ctx(workflows), 'workflow.write', { ...target, ...params });
    const NEW = '// New one.\nconsole.log("::result::1");\n';
    await rejects(write({ file: 'new.mjs', content: NEW, baseHash: null }, false), 'not_allowed');
    await rejects(write({ file: '../x.mjs', content: NEW, baseHash: null }), 'bad_request');
    await rejects(write({ file: 'notes.md', content: NEW, baseHash: null }), 'bad_request');

    const created = (await write({ file: 'new.mjs', content: NEW, baseHash: null })) as {
      hash: string;
      description: string;
    };
    expect(created).toMatchObject({ hash: sha(NEW), description: 'New one.' });
    expect(await readFile(path.join(repo, 'workflows', 'new.mjs'), 'utf8')).toBe(NEW);
    // Creating it again, or saving from a version that is not the file's, is refused.
    await rejects(write({ file: 'new.mjs', content: NEW, baseHash: null }), 'conflict');
    await rejects(write({ file: 'new.mjs', content: 'x', baseHash: sha('other') }), 'stale');
    const edited = NEW.replace('1', '2');
    expect(await write({ file: 'new.mjs', content: edited, baseHash: sha(NEW) })).toMatchObject({
      hash: sha(edited),
    });
    expect((await readdir(path.join(repo, 'workflows'))).filter((f) => f.endsWith('.tmp'))).toEqual(
      [],
    );

    // Links are never written through.
    await symlink(path.join(base, 'outside.mjs'), path.join(repo, 'workflows', 'link.mjs'));
    await rejects(write({ file: 'link.mjs', content: NEW, baseHash: null }), 'bad_request');
    expect(await readFile(path.join(base, 'outside.mjs'), 'utf8')).toBe('console.log("escaped")');

    // A repository without the folder gets one.
    await rm(path.join(repo, 'workflows'), { recursive: true });
    await write({ file: 'first.py', content: '# First.\n', baseHash: null });
    expect(await readdir(path.join(repo, 'workflows'))).toEqual(['first.py']);
  });
});
