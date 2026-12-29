export {
  type AgentConfig,
  addRoot,
  addTask,
  agentConfigSchema,
  loadConfig,
  removeRoot,
  removeTask,
  saveConfig,
  setGitWrite,
} from './config.js';
export {
  AGENT_VERSION,
  type AgentStatus,
  connectUrl,
  pairDevice,
  type RunningAgent,
  startAgent,
  type StopReason,
} from './connection.js';
export { type DesktopDriver, fakeDesktopDriver } from './desktop.js';
export { fakePcDriver, type PcDriver } from './pc.js';
export { AgentError, DEFAULT_EXCLUDES, resolveInRoot } from './guard.js';
export { createContext, handle, MAX_READ_BYTES } from './handlers.js';
export { MAX_CONCURRENT_TASKS } from './tasks.js';
