import type { Agent, AgentRun, AgentTool } from '@acc/contracts';
import { type MessageKey, useT } from '../i18n/index.js';

/** Built-in specialists are shown in the interface language while the owner keeps their name. */
const BUILTIN: Record<string, { name: string; label: MessageKey; description: MessageKey }> = {
  researcher: {
    name: 'Researcher',
    label: 'agents.builtin.researcher',
    description: 'agents.builtin.researcherHint',
  },
  code_reader: {
    name: 'Code reader',
    label: 'agents.builtin.code_reader',
    description: 'agents.builtin.code_readerHint',
  },
  reviewer: {
    name: 'Reviewer',
    label: 'agents.builtin.reviewer',
    description: 'agents.builtin.reviewerHint',
  },
  developer: {
    name: 'Developer',
    label: 'agents.builtin.developer',
    description: 'agents.builtin.developerHint',
  },
  web_researcher: {
    name: 'Web researcher',
    label: 'agents.builtin.web_researcher',
    description: 'agents.builtin.web_researcherHint',
  },
  desktop_operator: {
    name: 'Desktop operator',
    label: 'agents.builtin.desktop_operator',
    description: 'agents.builtin.desktop_operatorHint',
  },
  marketing: {
    name: 'Marketing',
    label: 'agents.builtin.marketing',
    description: 'agents.builtin.marketingHint',
  },
  data_analyst: {
    name: 'Data analyst',
    label: 'agents.builtin.data_analyst',
    description: 'agents.builtin.data_analystHint',
  },
  assistant: {
    name: 'Personal assistant',
    label: 'agents.builtin.assistant',
    description: 'agents.builtin.assistantHint',
  },
};

export function useAgentText() {
  const t = useT();
  const builtin = (a: Pick<Agent, 'builtin' | 'name'>) =>
    a.builtin && BUILTIN[a.builtin]?.name === a.name ? BUILTIN[a.builtin] : undefined;
  return {
    name: (a: Pick<Agent, 'builtin' | 'name'>) => {
      const b = builtin(a);
      return b ? t(b.label) : a.name;
    },
    description: (a: Agent) => {
      const b = builtin(a);
      return b ? t(b.description) : a.description;
    },
  };
}

export const TOOL_LABEL: Record<AgentTool, MessageKey> = {
  list_project_folders: 'agents.tool.list_project_folders',
  search_notes: 'agents.tool.search_notes',
  read_note: 'agents.tool.read_note',
  list_files: 'agents.tool.list_files',
  read_file: 'agents.tool.read_file',
  git_status: 'agents.tool.git_status',
  git_log: 'agents.tool.git_log',
  git_diff: 'agents.tool.git_diff',
  write_file: 'agents.tool.write_file',
  edit_file: 'agents.tool.edit_file',
  delete_file: 'agents.tool.delete_file',
  view_changes: 'agents.tool.view_changes',
  run_check: 'agents.tool.run_check',
  web_search: 'agents.tool.web_search',
  read_web_page: 'agents.tool.read_web_page',
  submit_report: 'agents.tool.submit_report',
  desktop_screenshot: 'agents.tool.desktop_screenshot',
  desktop_click: 'agents.tool.desktop_click',
  desktop_type: 'agents.tool.desktop_type',
  desktop_key: 'agents.tool.desktop_key',
  desktop_scroll: 'agents.tool.desktop_scroll',
  desktop_confirm: 'agents.tool.desktop_confirm',
  list_decisions: 'agents.tool.list_decisions',
  propose_decision: 'agents.tool.propose_decision',
  list_tasks: 'agents.tool.list_tasks',
  project_overview: 'agents.tool.project_overview',
  table_summary: 'agents.tool.table_summary',
  marketing_calendar: 'agents.tool.marketing_calendar',
  draft_marketing_item: 'agents.tool.draft_marketing_item',
  marketing_numbers: 'agents.tool.marketing_numbers',
  propose_memory: 'agents.tool.propose_memory',
};

const RUN_STATUS: Record<AgentRun['status'], MessageKey> = {
  running: 'runs.status.running',
  succeeded: 'runs.status.succeeded',
  failed: 'runs.status.failed',
  stopped: 'runs.status.stopped',
  interrupted: 'runs.status.interrupted',
};

const RUN_STYLE: Record<AgentRun['status'], string> = {
  running: 'border-accent/50 text-accent',
  succeeded: 'border-ok/40 text-ok',
  failed: 'border-danger/40 text-danger',
  stopped: 'border-line text-faint',
  interrupted: 'border-line text-faint',
};

export function RunStatusBadge({ status }: { status: AgentRun['status'] }) {
  const t = useT();
  return (
    <span
      data-testid="run-status"
      className={`shrink-0 rounded-full border px-2 py-0.5 text-[11px] font-medium ${RUN_STYLE[status]}`}
    >
      {t(RUN_STATUS[status])}
    </span>
  );
}
