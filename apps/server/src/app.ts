import {
  createAnthropicAdapter,
  createOllamaAdapter,
  createClaudeCodeAdapter,
  createOmniRouteAdapter,
  type ProviderAdapter,
} from '@acc/ai';
import type { Database } from '@acc/db';
import { sql } from 'drizzle-orm';
import { StaticKeyProvider } from '@acc/security';
import cookie from '@fastify/cookie';
import cors from '@fastify/cors';
import rateLimit from '@fastify/rate-limit';
import websocket from '@fastify/websocket';
import Fastify, { type FastifyInstance } from 'fastify';
import type { Config } from './config.js';
import { registerCsrfProtection } from './http/csrf.js';
import { registerErrorHandlers } from './http/errors.js';
import { registerWebApp } from './http/web.js';
import { aiRoutes } from './modules/ai/routes.js';
import { createAiService, isKnownModel } from './modules/ai/service.js';
import { settingsRoutes } from './modules/settings/routes.js';
import { createSettingsService } from './modules/settings/service.js';
import { usageRoutes } from './modules/usage/routes.js';
import { createUsageService } from './modules/usage/service.js';
import { auditRoutes } from './modules/audit/routes.js';
import { createAuditService } from './modules/audit/service.js';
import { authRoutes } from './modules/auth/routes.js';
import { createAuthService } from './modules/auth/service.js';
import { registerSessionHook } from './modules/auth/session.js';
import { createResponder } from './modules/chat/responder.js';
import { personaPrompt } from './modules/chat/persona.js';
import { chatRoutes } from './modules/chat/routes.js';
import { createVoiceHub, type VoiceHub } from './modules/voice/hub.js';
import { voiceRoutes } from './modules/voice/routes.js';
import { createVoiceService } from './modules/voice/service.js';
import { createVoiceCommands } from './modules/voice/commands.js';
import { conversationRoutes } from './modules/conversations/routes.js';
import { createConversationsService, createReplyStore } from './modules/conversations/service.js';
import { createAgentHub } from './modules/devices/hub.js';
import { deviceRoutes } from './modules/devices/routes.js';
import { createDevicesService } from './modules/devices/service.js';
import { gitRoutes } from './modules/git/routes.js';
import { createGitService } from './modules/git/service.js';
import { createLiveHub, type LiveHub } from './modules/live/hub.js';
import { liveRoutes } from './modules/live/routes.js';
import { workflowRoutes } from './modules/workflows/routes.js';
import { createWorkflowService, type WorkflowService } from './modules/workflows/service.js';
import { knowledgeRoutes } from './modules/knowledge/routes.js';
import { agentRoutes } from './modules/agents/routes.js';
import { type AgentService, createAgentService } from './modules/agents/service.js';
import { createPlanService } from './modules/agents/plans.js';
import { createReviewService } from './modules/agents/review.js';
import { createWorkspaces } from './modules/agents/workspace.js';
import { createEmbeddingService } from './modules/knowledge/embeddings.js';
import { createKnowledgeService } from './modules/knowledge/service.js';
import { healthRoutes } from './modules/health/routes.js';
import { projectRoutes } from './modules/projects/routes.js';
import { createProjectsService } from './modules/projects/service.js';
import { createSecretsService } from './modules/secrets/service.js';
import { marketingRoutes } from './modules/marketing/routes.js';
import { createMarketingService, type MarketingService } from './modules/marketing/service.js';
import { decisionRoutes } from './modules/decisions/routes.js';
import { createDecisionService } from './modules/decisions/service.js';
import { memoryRoutes } from './modules/memory/routes.js';
import { briefingRoutes } from './modules/briefing/routes.js';
import { createBriefingService } from './modules/briefing/service.js';
import {
  createDailyBriefingService,
  DAILY_BRIEFING_MS,
  type DailyBriefingService,
} from './modules/briefing/daily.js';
import {
  createNotificationActions,
  notificationActionRoutes,
} from './modules/notifications/actions.js';
import { notificationRoutes } from './modules/notifications/routes.js';
import { pushRoutes } from './modules/push/routes.js';
import { createPushService, type PushOptions } from './modules/push/service.js';
import {
  ALERTS_MS,
  createNotificationService,
  type NotificationService,
} from './modules/notifications/service.js';
import { createMemoryService } from './modules/memory/service.js';
import type { McpConnector } from './modules/integrations/mcp.js';
import { integrationRoutes } from './modules/integrations/routes.js';
import { backupRoutes } from './modules/backups/routes.js';
import { systemRoutes } from './modules/system/routes.js';
import { registerTokenHook } from './modules/tokens/hook.js';
import { tokenRoutes } from './modules/tokens/routes.js';
import { createTokenService } from './modules/tokens/service.js';
import { createSystemService } from './modules/system/service.js';
import { createBackupService, type BackupService } from './modules/backups/service.js';
import { createIntegrationService } from './modules/integrations/service.js';
import { workspaceRoutes } from './modules/project-workspaces/routes.js';
import { createWorkspaceService } from './modules/project-workspaces/service.js';
import { desktopRoutes } from './modules/desktop/routes.js';
import { pcRoutes } from './modules/pc/routes.js';
import { selfRoutes } from './modules/self/routes.js';
import { createSelfService } from './modules/self/service.js';
import { taskRoutes } from './modules/tasks/routes.js';
import { createTaskService, TASK_WORKER_MS, type TaskService } from './modules/tasks/service.js';
import { createWorkTools } from './modules/tasks/work.js';
import { createPcService } from './modules/pc/service.js';
import { createDesktopService } from './modules/desktop/service.js';
import { pluginRoutes } from './modules/plugins/routes.js';
import { resultRoutes } from './modules/results/routes.js';
import { createResultService } from './modules/results/service.js';
import { createPluginService } from './modules/plugins/service.js';
import { researchRoutes } from './modules/research/routes.js';
import { createResearchService, type ResearchService } from './modules/research/service.js';
import type { WebAccessOptions } from './modules/research/web.js';

export interface AppDependencies {
  config: Pick<
    Config,
    | 'NODE_ENV'
    | 'WEB_ORIGIN'
    | 'LOG_LEVEL'
    | 'SESSION_TTL_DAYS'
    | 'AUTH_RATE_LIMIT_MAX'
    | 'MASTER_KEY'
    | 'ANTHROPIC_BASE_URL'
  > & { WEB_DIST?: string | undefined; RESEARCH_ALLOW_HOSTS?: string[]; TRUST_PROXY?: boolean };
  db: Database;
  /** Resolves when the database answers; rejects otherwise. */
  pingDatabase: () => Promise<void>;
  version: string;
  /** How often the workflow scheduler looks for due schedules and retries; 0 = off (tests). */
  workflowSchedulerMs?: number;
  /** How often the task worker looks for due schedules, time limits and queued work; 0 = off. */
  taskWorkerMs?: number;
  /** Gives tests the task service, to run the worker by hand. */
  onTasks?: (tasks: TaskService) => void;
  /** Gives tests the services they drive directly. */
  onServices?: (services: { workflows: WorkflowService; live: LiveHub }) => void;
  /** Override provider adapters (tests). Defaults to the real providers. */
  adapters?: ProviderAdapter[];
  /** How the marketing page reaches the product (tests: a fake product). Defaults to fetch. */
  marketingFetch?: typeof fetch;
  /** How research reaches the search service and web pages (tests: fakes). */
  researchFetch?: typeof fetch;
  researchWeb?: WebAccessOptions;
  /** How often due research schedules are started; 0 turns the scheduler off (tests). */
  researchSchedulerMs?: number;
  /** Desktop control: wait between an action and its screenshot (tests: 0). */
  desktopSettleMs?: number;
  /** For tests: reach stand-in MCP servers (M35). */
  mcpConnect?: McpConnector;
  /** Hands the research service to tests (to run due schedules on demand). */
  onResearch?: (research: ResearchService) => void;
  /** Where backups go and which database they copy (M37). Unset: backups are not available. */
  backups?: { dir: string; databaseUrl: string };
  /** How often due backups are looked for; 0 turns it off (tests). Default 10 minutes. */
  backupSchedulerMs?: number;
  /** Hands the backup service to tests. */
  onBackups?: (backups: BackupService) => void;
  /** How often due maintenance is looked for; 0 turns it off (tests). Default 1 hour. */
  maintenanceSchedulerMs?: number;
  /** For tests: a stand-in push service (M62). */
  push?: PushOptions;
  /** How often due daily briefings are looked for; 0 turns it off (tests). Default 1 minute. */
  dailyBriefingMs?: number;
  /** How often waiting alerts are looked at (M65); 0 turns it off (tests). Default 10 seconds. */
  alertsMs?: number;
  /** Hands the notification service to tests (M65). */
  onNotifications?: (notifications: NotificationService) => void;
  /** Hands the daily briefing service to tests (M64). */
  onDailyBriefing?: (daily: DailyBriefingService) => void;
}

const DAY_MS = 24 * 60 * 60 * 1000;

export async function buildApp(deps: AppDependencies): Promise<FastifyInstance> {
  const { config } = deps;
  const app = Fastify({
    logger: {
      level: config.LOG_LEVEL,
      // Never log cookies or credentials (docs/security-model.md, control 9).
      redact: ['req.headers.cookie', 'req.headers.authorization', 'res.headers["set-cookie"]'],
    },
    bodyLimit: 1024 * 1024,
    trustProxy: config.TRUST_PROXY ?? false,
  });

  registerErrorHandlers(app);
  await app.register(cors, { origin: config.WEB_ORIGIN, credentials: true });
  await app.register(cookie);
  await app.register(rateLimit, { global: false });
  // Agent frames carry file contents (≤ 1 MB, JSON-escaped).
  await app.register(websocket, { options: { maxPayload: 4 * 1024 * 1024 } });
  registerCsrfProtection(app);

  const audit = createAuditService(deps.db);
  const auth = createAuthService({
    db: deps.db,
    audit,
    sessionTtlMs: config.SESSION_TTL_DAYS * DAY_MS,
  });
  // Secure cookies need HTTPS; a local install on http://localhost runs without them.
  const secureCookies =
    config.NODE_ENV === 'production' && config.WEB_ORIGIN.startsWith('https://');
  registerSessionHook(app, auth, { secureCookies });
  // Personal access tokens (M40): after the session hook, so a session cookie wins.
  const tokens = createTokenService({ db: deps.db, audit });
  registerTokenHook(app, tokens);
  await app.register(tokenRoutes, { tokens });

  await app.register(healthRoutes, { pingDatabase: deps.pingDatabase, version: deps.version });
  await app.register(authRoutes, {
    auth,
    secureCookies,
    rateLimit: { max: config.AUTH_RATE_LIMIT_MAX, timeWindowMs: 15 * 60 * 1000 },
  });
  await app.register(auditRoutes, { audit });
  const settings = createSettingsService({ db: deps.db, audit });
  await app.register(settingsRoutes, { settings });

  const adapters = deps.adapters ?? [
    createAnthropicAdapter(config.ANTHROPIC_BASE_URL ? { baseURL: config.ANTHROPIC_BASE_URL } : {}),
    createOllamaAdapter(),
    createOmniRouteAdapter(),
    createClaudeCodeAdapter(),
  ];
  const projects = createProjectsService({
    db: deps.db,
    audit,
    isKnownModel: (id) => isKnownModel(adapters, id),
  });
  const conversations = createConversationsService({ db: deps.db, audit, projects });
  await app.register(projectRoutes, { projects, db: deps.db });
  await app.register(conversationRoutes, { conversations });

  const secrets = createSecretsService({
    db: deps.db,
    keys: new StaticKeyProvider(config.MASTER_KEY),
  });
  const ai = createAiService({ db: deps.db, audit, secrets, adapters });
  await app.register(aiRoutes, { ai });
  const usage = createUsageService({ db: deps.db, audit });
  await app.register(usageRoutes, { usage });
  const marketing: MarketingService = createMarketingService({
    db: deps.db,
    audit,
    secrets,
    ...(deps.marketingFetch && { fetch: deps.marketingFetch }),
  });
  await app.register(marketingRoutes, { marketing });

  // The voice hub needs the reply pipeline, which is built further down.
  const voiceRef: { hub?: VoiceHub } = {};
  const devices = createDevicesService({
    db: deps.db,
    audit,
    hub: () => hub,
    voice: () => {
      if (!voiceRef.hub) throw new Error('voice hub not ready');
      return voiceRef.hub;
    },
  });
  const hub = createAgentHub({
    authenticate: (token) => devices.authenticate(token),
    touch: (deviceId) => devices.touch(deviceId),
    log: app.log,
  });
  app.addHook('onClose', (_instance, done) => {
    hub.closeAll();
    done();
  });
  await app.register(deviceRoutes, {
    devices,
    hub,
    pairRateLimit: { max: config.AUTH_RATE_LIMIT_MAX, timeWindowMs: 15 * 60 * 1000 },
  });
  const embeddings = createEmbeddingService({ db: deps.db, audit, ai });
  const knowledge = createKnowledgeService({ db: deps.db, audit, hub, embeddings });
  await app.register(knowledgeRoutes, { knowledge, embeddings });
  const git = createGitService({ db: deps.db, audit, hub, log: app.log });
  await app.register(gitRoutes, { git });
  const workflows = createWorkflowService({
    db: deps.db,
    audit,
    hub,
    git,
    ai,
    usage,
    log: app.log,
  });
  await app.register(workflowRoutes, {
    workflows,
    webhookRateLimit: { max: 60, timeWindowMs: 60 * 1000 },
  });
  const live = createLiveHub(deps.db, app.log);
  await app.register(liveRoutes, { live });
  app.addHook('onClose', async () => {
    await live.close();
  });
  deps.onServices?.({ workflows, live });
  const schedulerMs = deps.workflowSchedulerMs ?? 15_000;
  if (schedulerMs > 0) app.addHook('onReady', () => workflows.startScheduler(schedulerMs));
  app.addHook('onClose', (_instance, done) => {
    workflows.stopScheduler();
    done();
  });
  // Research and agents need each other: research starts runs, runs use research's tools.
  const agentsRef: { service?: AgentService } = {};
  const research = createResearchService({
    db: deps.db,
    audit,
    secrets,
    agents: () => {
      if (!agentsRef.service) throw new Error('agents not ready');
      return agentsRef.service;
    },
    hub,
    log: app.log,
    web: deps.researchWeb ?? { allowHosts: config.RESEARCH_ALLOW_HOSTS ?? [] },
    ...(deps.researchFetch && { fetch: deps.researchFetch }),
  });
  await app.register(researchRoutes, { research });
  deps.onResearch?.(research);
  const researchSchedulerMs = deps.researchSchedulerMs ?? 60_000;
  if (researchSchedulerMs > 0) {
    app.addHook('onReady', () => research.startScheduler(researchSchedulerMs));
  }
  app.addHook('onClose', (_instance, done) => {
    research.stopScheduler();
    done();
  });
  // Notifications (M58): the owner's inbox, filled by tasks, schedules, decisions and memory.
  // Web Push (M62): alerts reach the owner's devices while the app is closed, encrypted.
  const push = createPushService({
    db: deps.db,
    secrets,
    audit,
    log: app.log,
    ...(deps.push && { options: deps.push }),
  });
  await app.register(pushRoutes, { push });
  const notifications = createNotificationService({
    db: deps.db,
    audit,
    log: app.log,
    push: (ownerId, notice) => push.alert(ownerId, notice),
  });
  deps.onNotifications?.(notifications);
  await app.register(notificationRoutes, { notifications });
  // Alerts held by quiet hours or bundling (M65) go out when their time has come.
  const alertsMs = deps.alertsMs ?? ALERTS_MS;
  if (alertsMs > 0) {
    let timer: NodeJS.Timeout | undefined;
    app.addHook('onReady', () => {
      timer = setInterval(() => {
        notifications
          .runWaiting()
          .catch((err: unknown) => app.log.error({ err }, 'waiting alerts failed'));
      }, alertsMs);
      timer.unref();
    });
    app.addHook('onClose', (_instance, done) => {
      clearInterval(timer);
      done();
    });
  }
  const decisions = createDecisionService({ db: deps.db, audit, notify: notifications.notify });
  // Memory (M57): what replies and agents may remember, chosen per question.
  const memory = createMemoryService({
    db: deps.db,
    audit,
    notify: notifications.notify,
    resolve: notifications.resolve,
  });
  await app.register(memoryRoutes, { memory });
  const memoryFor = async (ownerId: string, projectId: string | null, question: string) =>
    (await settings.get(ownerId)).useMemory
      ? (await memory.relevant(ownerId, projectId, question)).block
      : '';
  await app.register(decisionRoutes, { decisions });
  await app.register(workspaceRoutes, { workspaces: createWorkspaceService({ db: deps.db }) });
  const desktop = createDesktopService({
    db: deps.db,
    hub,
    audit,
    log: app.log,
    ...(deps.desktopSettleMs !== undefined && { settleMs: deps.desktopSettleMs }),
  });
  await app.register(desktopRoutes, { desktop });
  // Quick actions on the owner's computer (M51), from chat, buttons and voice.
  const pc = createPcService({ db: deps.db, audit, hub: () => hub });
  await app.register(pcRoutes, { pc });
  const integrations = createIntegrationService({
    db: deps.db,
    audit,
    secrets,
    hub,
    ...(deps.mcpConnect && { connect: deps.mcpConnect }),
    // A call waiting for the owner, or no longer waiting: refresh their run pages.
    notify: (owner, runId) => {
      const payload = JSON.stringify({ owner, topic: 'integration_calls', id: runId });
      deps.db
        .execute(sql`select pg_notify('acc_live', ${payload})`)
        .catch((err: unknown) => app.log.warn({ err }, 'integration live notice failed'));
    },
  });
  await app.register(integrationRoutes, { integrations });
  const backups = createBackupService({
    db: deps.db,
    audit,
    masterKey: config.MASTER_KEY,
    target: deps.backups,
    notify: (owner) => {
      const payload = JSON.stringify({ owner, topic: 'backups', id: owner });
      deps.db
        .execute(sql`select pg_notify('acc_live', ${payload})`)
        .catch((err: unknown) => app.log.warn({ err }, 'backup live notice failed'));
    },
  });
  deps.onBackups?.(backups);
  await app.register(backupRoutes, { backups });
  const backupSchedulerMs = deps.backupSchedulerMs ?? 10 * 60_000;
  let backupTimer: NodeJS.Timeout | undefined;
  if (deps.backups && backupSchedulerMs > 0) {
    app.addHook('onReady', () => {
      backupTimer = setInterval(() => {
        backups.runDue().catch((err: unknown) => app.log.error({ err }, 'scheduled backup failed'));
      }, backupSchedulerMs);
      backupTimer.unref();
    });
  }
  app.addHook('onClose', (_instance, done) => {
    clearInterval(backupTimer);
    done();
  });
  const system = createSystemService({
    db: deps.db,
    audit,
    version: deps.version,
    hub,
    usage,
    backups,
    diskPath: deps.backups?.dir ?? process.cwd(),
  });
  await app.register(systemRoutes, { system });
  const maintenanceMs = deps.maintenanceSchedulerMs ?? 60 * 60_000;
  let maintenanceTimer: NodeJS.Timeout | undefined;
  if (maintenanceMs > 0) {
    app.addHook('onReady', () => {
      maintenanceTimer = setInterval(() => {
        system.runDue().catch((err: unknown) => app.log.error({ err }, 'maintenance failed'));
      }, maintenanceMs);
      maintenanceTimer.unref();
    });
  }
  app.addHook('onClose', (_instance, done) => {
    clearInterval(maintenanceTimer);
    done();
  });
  // The agent team's tools (M55): tasks are made after the agent service, so looked up late.
  const tasksRef: { service?: TaskService } = {};
  const agents = createAgentService({
    db: deps.db,
    audit,
    ai,
    usage,
    tools: {
      knowledge,
      devices,
      git,
      workspaces: createWorkspaces(hub),
      research: research.tools,
      desktop: desktop.tools,
      decisions: decisions.tools,
      work: createWorkTools(deps.db, () => tasksRef.service),
      marketing: marketing.tools,
      memory: memory.tools,
    },
    git,
    desktop,
    decisions,
    memory: memoryFor,
    integrations,
    log: app.log,
  });
  agentsRef.service = agents;
  const self = createSelfService({ db: deps.db, audit, agents, git, hub: () => hub, log: app.log });
  await app.register(selfRoutes, { self });
  const plans = createPlanService({
    db: deps.db,
    audit,
    ai,
    usage,
    agents,
    git,
    // Plans whose steps only read start without approval, unless the owner turned that off (M54).
    autoStart: async (ownerId) => (await settings.get(ownerId)).autoStartPlans,
    log: app.log,
  });
  const tasks = createTaskService({
    db: deps.db,
    audit,
    agents,
    plans,
    git,
    log: app.log,
    notify: notifications.notify,
    resolve: notifications.resolve,
  });
  tasksRef.service = tasks;
  deps.onTasks?.(tasks);
  const taskWorkerMs = deps.taskWorkerMs ?? TASK_WORKER_MS;
  app.addHook('onClose', (_instance, done) => {
    tasks.stopWorker();
    done();
  });
  await app.register(taskRoutes, { tasks });
  // Acting from a notification (M63): approve, decline or try again, checked here again.
  await app.register(notificationActionRoutes, {
    act: createNotificationActions({ db: deps.db, tasks, plans, audit }),
  });
  const reviews = createReviewService({
    db: deps.db,
    audit,
    ai,
    usage,
    agents,
    git,
    log: app.log,
  });
  app.addHook('onClose', (_instance, done) => {
    agents.shutdown();
    plans.shutdown();
    reviews.shutdown();
    done();
  });
  // Plans that were running when the server stopped move on from where their runs are now.
  // A database that is down must not keep the server from starting (health reports it).
  app.addHook('onReady', async () => {
    await plans.resumeAll().catch((err: unknown) => {
      app.log.error({ err }, 'could not resume running plans');
    });
    // Tasks follow what the restart did to their plans and runs (M54).
    await tasks.recover().catch((err: unknown) => {
      app.log.error({ err }, 'could not bring tasks up to date');
    });
    // Background work (M56): schedules, time limits and the queue.
    if (taskWorkerMs > 0) tasks.startWorker(taskWorkerMs);
  });
  await app.register(agentRoutes, { agents, plans, reviews });
  // Plugins (M41): bundles of agents, integration addresses and workflows.
  const plugins = createPluginService({ db: deps.db, audit, agents, integrations, workflows });
  await app.register(pluginRoutes, { plugins });
  // Result workspace (M45): replies, runs, research and files kept with versions.
  const results = createResultService({ db: deps.db, audit, devices, research });
  await app.register(resultRoutes, { results });
  // Briefing and agent monitoring (M59): counted from the stored history only.
  const briefing = createBriefingService({ db: deps.db });
  // The daily briefing (M64): at the owner's time, a notification, and spoken when voice runs.
  const daily = createDailyBriefingService({
    db: deps.db,
    briefing,
    notify: notifications.notify,
    audit,
    log: app.log,
    language: async (ownerId) => (await settings.get(ownerId)).language,
    quietHours: notifications.quietHours,
    announce: (ownerId, text, language) => voiceRef.hub?.announce(ownerId, text, language) ?? 0,
  });
  deps.onDailyBriefing?.(daily);
  await app.register(briefingRoutes, { briefing, daily });
  const dailyMs = deps.dailyBriefingMs ?? DAILY_BRIEFING_MS;
  let dailyTimer: NodeJS.Timeout | undefined;
  if (dailyMs > 0) {
    app.addHook('onReady', () => {
      dailyTimer = setInterval(() => {
        daily.runDue().catch((err: unknown) => app.log.error({ err }, 'daily briefing failed'));
      }, dailyMs);
      dailyTimer.unref();
    });
  }
  app.addHook('onClose', (_instance, done) => {
    clearInterval(dailyTimer);
    done();
  });
  const replies = createReplyStore(deps.db);
  const responder = createResponder({
    ai,
    replies,
    audit,
    usage,
    knowledge,
    decisions,
    // The assistant's personality (M49), in chat and voice alike.
    persona: async (ownerId) => personaPrompt(await settings.get(ownerId)),
    memory: memoryFor,
    briefing: (ownerId, question) => briefing.block(ownerId, question),
    // Web answers (M46) use the search service chosen for research.
    web: {
      available: (ownerId) => research.webAvailable(ownerId),
      lookup: (ownerId, query, signal) => research.webLookup(ownerId, query, signal),
    },
  });
  await app.register(chatRoutes, { responder });

  // Voice satellites (TDR 0030): spoken requests answered through the same pipeline.
  const commands = createVoiceCommands({
    db: deps.db,
    audit,
    ai,
    usage,
    projects,
    agents,
    plans,
    workflows,
    log: app.log,
  });
  const voice = createVoiceService({
    db: deps.db,
    audit,
    conversations,
    responder,
    replies,
    commands,
    pc,
  });
  const liveVoiceHub = createVoiceHub({
    authenticate: (token) => devices.authenticate(token, 'voice'),
    touch: (deviceId) => devices.touch(deviceId),
    voice,
    log: app.log,
  });
  voiceRef.hub = liveVoiceHub;
  app.addHook('onClose', (_instance, done) => {
    liveVoiceHub.closeAll();
    done();
  });
  await app.register(voiceRoutes, { hub: liveVoiceHub });

  if (config.WEB_DIST) await registerWebApp(app, config.WEB_DIST);

  return app;
}
