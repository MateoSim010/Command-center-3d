import { describe, expect, it } from 'vitest';
import { inspectWorkflow } from './workflow-library.js';

const codes = (content: string, language: 'typescript' | 'javascript' | 'python' = 'javascript') =>
  inspectWorkflow(content, language).map((f) => `${f.severity}:${f.code}@${f.line}`);

describe('workflow inspection', () => {
  it('finds nothing in a plain workflow', () => {
    expect(
      codes(
        [
          '// Adds numbers.',
          "const input = JSON.parse(process.env.ACC_WORKFLOW_INPUT || 'null');",
          "console.log('::result::' + JSON.stringify(input));",
        ].join('\n'),
      ),
    ).toEqual([]);
  });

  it('flags what a reviewer should look at, most serious first', () => {
    expect(
      codes(
        [
          "import { execSync } from 'node:child_process';",
          "const res = await fetch('https://example.com');",
          'const token = process.env.GITHUB_TOKEN;',
          "eval(atob('Y29uc29sZS5sb2coMSk='));",
          "fs.rmSync('/etc/hosts');",
        ].join('\n'),
      ),
    ).toEqual([
      'danger:dynamic_code@4',
      'danger:hidden_code@4',
      'warning:runs_programs@1',
      'warning:deletes_files@5',
      'warning:outside_paths@5',
      'info:network@2',
      'info:reads_environment@3',
    ]);
  });

  it('knows Python and hides most of a secret it finds', () => {
    const findings = inspectWorkflow(
      [
        'import subprocess, os, shutil',
        "key = 'sk-ant-api03-abcdefghijklmnop'",
        "shutil.rmtree('build')",
        "home = os.environ['HOME']",
        "data = os.environ.get('ACC_WORKFLOW_INPUT')",
      ].join('\n'),
      'python',
    );
    expect(findings.map((f) => `${f.code}@${f.line}`)).toEqual([
      'embedded_secret@2',
      'runs_programs@1',
      'deletes_files@3',
      'reads_environment@4',
    ]);
    expect(findings[0]?.excerpt).toBe('sk-ant-a…');
    expect(codes('x = 1\n' + 'a'.repeat(1200), 'python')).toEqual(['danger:hidden_code@2']);
  });
});
