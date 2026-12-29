import { z } from 'zod';
import { RETRY_LIMITS } from './workflow-triggers.js';
import {
  MAX_WORKFLOW_BYTES,
  WORKFLOW_FILE_PATTERN,
  WORKFLOW_LANGUAGES,
  WORKFLOW_TIMEOUT,
  type WorkflowLanguage,
} from './workflows.js';

/**
 * The workflow library (Phase 4 · M19): export and import of workflows as files, a security
 * inspection of their code, and the history of approved versions.
 */

// ── Security inspection ────────────────────────────────────────────────────────────────────────

export const INSPECTION_SEVERITIES = ['info', 'warning', 'danger'] as const;
export type InspectionSeverity = (typeof INSPECTION_SEVERITIES)[number];

export const INSPECTION_CODES = {
  runs_programs: 'warning',
  network: 'info',
  deletes_files: 'warning',
  reads_environment: 'info',
  dynamic_code: 'danger',
  hidden_code: 'danger',
  embedded_secret: 'danger',
  outside_paths: 'warning',
} as const satisfies Record<string, InspectionSeverity>;
export type InspectionCode = keyof typeof INSPECTION_CODES;

export const inspectionFindingSchema = z.object({
  code: z.enum(Object.keys(INSPECTION_CODES) as [InspectionCode, ...InspectionCode[]]),
  severity: z.enum(INSPECTION_SEVERITIES),
  /** 1-based line of the first match. */
  line: z.number().int(),
  /** The matched text, cut short. */
  excerpt: z.string(),
});
export type InspectionFinding = z.infer<typeof inspectionFindingSchema>;

type Rule = { code: InspectionCode; languages?: WorkflowLanguage[]; pattern: RegExp };

const JS: WorkflowLanguage[] = ['typescript', 'javascript'];
const PY: WorkflowLanguage[] = ['python'];

const RULES: Rule[] = [
  {
    code: 'runs_programs',
    languages: JS,
    pattern: /\bchild_process\b|\b(?:execSync|spawnSync|execFile)\s*\(/,
  },
  {
    code: 'runs_programs',
    languages: PY,
    pattern: /\bsubprocess\b|\bos\.(?:system|popen|exec\w*|spawn\w*)\s*\(/,
  },
  {
    code: 'network',
    languages: JS,
    pattern: /\bfetch\s*\(|\bnode:(?:https?|net|tls|dgram)\b|\bWebSocket\b/,
  },
  {
    code: 'network',
    languages: PY,
    pattern: /\b(?:requests|urllib|http\.client|socket|httpx|aiohttp)\b/,
  },
  {
    code: 'deletes_files',
    languages: JS,
    pattern: /\b(?:unlink|unlinkSync|rmSync|rmdirSync|rmdir)\s*\(|\brm\s*\(\s*[^)]*recursive/,
  },
  {
    code: 'deletes_files',
    languages: PY,
    pattern: /\b(?:os\.remove|os\.unlink|os\.rmdir|shutil\.rmtree)\s*\(|\.unlink\s*\(/,
  },
  {
    code: 'reads_environment',
    languages: JS,
    pattern: /\bprocess\.env(?!\.ACC_WORKFLOW_)\b(?:\.|\[)/,
  },
  {
    code: 'reads_environment',
    languages: PY,
    pattern: /\bos\.(?:environ|getenv)\b(?![^\n]*ACC_WORKFLOW_)/,
  },
  {
    code: 'dynamic_code',
    languages: JS,
    pattern: /\beval\s*\(|\bnew\s+Function\s*\(|\bvm\.run\w*\s*\(/,
  },
  { code: 'dynamic_code', languages: PY, pattern: /\b(?:eval|exec|compile|__import__)\s*\(/ },
  {
    code: 'hidden_code',
    pattern:
      /\b(?:atob|b64decode|fromCharCode)\b|Buffer\.from\([^)]*['"]base64['"]|\\x[0-9a-f]{2}(?:\\x[0-9a-f]{2}){7,}/i,
  },
  {
    code: 'embedded_secret',
    pattern:
      /\b(?:sk-ant-[\w-]{10,}|sk-[A-Za-z0-9]{20,}|gh[pousr]_[A-Za-z0-9]{30,}|AKIA[0-9A-Z]{16}|xox[baprs]-[\w-]{10,})|-----BEGIN [A-Z ]*PRIVATE KEY-----/,
  },
  {
    code: 'outside_paths',
    pattern:
      /['"`](?:\/(?:etc|usr|var|root|home|Users|bin|System)\/|~\/|[A-Za-z]:\\\\|\.\.\/\.\.\/)/,
  },
];

const LONG_LINE = 1000;

/**
 * Looks for what a reviewer should check before approving: programs it starts, network use,
 * deletions, environment and secrets, dynamic or hidden code, paths outside the repository.
 * A static, pattern-based aid: no findings does not prove the code is safe.
 */
export function inspectWorkflow(content: string, language: WorkflowLanguage): InspectionFinding[] {
  const lines = content.split(/\r?\n/);
  const found = new Map<InspectionCode, InspectionFinding>();
  lines.forEach((text, i) => {
    for (const rule of RULES) {
      if (found.has(rule.code) || (rule.languages && !rule.languages.includes(language))) continue;
      const m = rule.pattern.exec(text);
      if (m) {
        found.set(rule.code, {
          code: rule.code,
          severity: INSPECTION_CODES[rule.code],
          line: i + 1,
          excerpt: (rule.code === 'embedded_secret' ? `${m[0].slice(0, 8)}…` : m[0]).slice(0, 80),
        });
      }
    }
    if (!found.has('hidden_code') && text.length > LONG_LINE) {
      found.set('hidden_code', {
        code: 'hidden_code',
        severity: 'danger',
        line: i + 1,
        excerpt: `${text.length} characters on one line`,
      });
    }
  });
  const order = { danger: 0, warning: 1, info: 2 } as const;
  return [...found.values()].sort(
    (a, b) => order[a.severity] - order[b.severity] || a.line - b.line,
  );
}

// ── Export and import ──────────────────────────────────────────────────────────────────────────

export const WORKFLOW_PACKAGE_FORMAT = 'acc-workflow/1';

/**
 * A shareable workflow: its code and how its triggers are set up. Never the trigger inputs, the
 * webhook tokens, run history or results: sharing logic must not share credentials or data.
 */
export const workflowPackageSchema = z.object({
  format: z.literal(WORKFLOW_PACKAGE_FORMAT),
  file: z.string().regex(WORKFLOW_FILE_PATTERN),
  language: z.enum(WORKFLOW_LANGUAGES),
  description: z.string().nullable(),
  content: z.string().max(MAX_WORKFLOW_BYTES),
  hash: z.string().regex(/^[0-9a-f]{64}$/),
  exportedAt: z.iso.datetime(),
  triggers: z
    .array(
      z.object({
        kind: z.enum(['schedule', 'webhook']),
        cron: z.string().max(100).nullable(),
        timeoutSec: z.number().int().min(1).max(WORKFLOW_TIMEOUT.maxSec),
        maxAttempts: z.number().int().min(1).max(RETRY_LIMITS.maxAttempts),
        retryDelaySec: z.number().int().min(RETRY_LIMITS.minDelaySec).max(RETRY_LIMITS.maxDelaySec),
      }),
    )
    .max(20),
});
export type WorkflowPackage = z.infer<typeof workflowPackageSchema>;

export const importWorkflowRequestSchema = z.object({
  package: workflowPackageSchema,
  /** Save it under another name (keeps the extension rules). */
  file: z.string().regex(WORKFLOW_FILE_PATTERN).optional(),
});
export type ImportWorkflowRequest = z.input<typeof importWorkflowRequestSchema>;

export const importWorkflowResponseSchema = z.object({
  file: z.string(),
  hash: z.string(),
  /** Imported triggers start switched off. */
  triggers: z.number().int(),
  inspection: z.array(inspectionFindingSchema),
});

// ── Approved versions ──────────────────────────────────────────────────────────────────────────

export const workflowVersionSchema = z.object({
  hash: z.string(),
  approvedAt: z.iso.datetime(),
  /** Null for versions approved before M18 stored the code. */
  content: z.string().nullable(),
});
export type WorkflowVersion = z.infer<typeof workflowVersionSchema>;
export const listWorkflowVersionsResponseSchema = z.object({
  versions: z.array(workflowVersionSchema),
});
