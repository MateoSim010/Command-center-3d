import type { User } from '@acc/contracts';
import { Navigate, Route, Routes } from 'react-router';
import { useAuthStatus } from './api/auth.js';
import { AppShell } from './components/AppShell.js';
import { DustOrb } from './components/DustOrb.js';
import { Button } from './components/ui.js';
import { LoginPage, SetupPage } from './pages/AuthPages.js';
import { ActivityPage } from './pages/ActivityPage.js';
import { AgentPage } from './pages/AgentPage.js';
import { SystemPage } from './pages/SystemPage.js';
import { AuditPage } from './pages/AuditPage.js';
import { RunPage } from './pages/RunPage.js';
import { LivePage } from './pages/LivePage.js';
import { PlanPage } from './pages/PlanPage.js';
import { TaskPage } from './pages/TaskPage.js';
import { WorkflowPage, WorkflowRunPage, WorkflowsPage } from './pages/WorkflowsPage.js';
import { IntegrationsPage } from './pages/IntegrationsPage.js';
import { MarketingPage } from './pages/MarketingPage.js';
import { DecisionPage } from './pages/DecisionPage.js';
import { ResearchDetailPage } from './pages/ResearchDetailPage.js';
import { ResearchPage } from './pages/ResearchPage.js';
import { ResultPage } from './pages/ResultPage.js';
import { ResultsPage } from './pages/ResultsPage.js';
import { MemoryPage } from './pages/MemoryPage.js';
import { NotificationsPage } from './pages/NotificationsPage.js';
import { DevicePage } from './pages/DevicePage.js';
import { KnowledgePage } from './pages/KnowledgePage.js';
import { NotePage } from './pages/NotePage.js';
import { ChatsPage } from './pages/ChatsPage.js';
import { CommandCenterPage } from './pages/CommandCenterPage.js';
import { ConversationPage } from './pages/ConversationPage.js';
import { PlannedPage } from './pages/PlannedPage.js';
import { ProjectPage } from './pages/ProjectPage.js';
import { ProjectsPage } from './pages/ProjectsPage.js';
import { RepositoryPage } from './pages/RepositoryPage.js';
import { SettingsPage } from './pages/SettingsPage.js';
import { useT } from './i18n/index.js';
import { PreferencesSync } from './i18n/PreferencesSync.js';
import { SECTIONS } from './sections.js';

function Splash({ error, onRetry }: { error?: string; onRetry?: () => void }) {
  const t = useT();
  return (
    <div className="flex h-full flex-col items-center justify-center gap-4 p-6 text-center">
      <DustOrb size={150} state={error ? 'error' : 'thinking'} running={0} waiting={0} />
      {error ? (
        <>
          <p className="text-sm text-muted" role="alert">
            {error}
          </p>
          {onRetry && (
            <Button variant="ghost" onClick={onRetry}>
              {t('app.tryAgain')}
            </Button>
          )}
        </>
      ) : (
        <p className="sr-only">{t('app.loading')}</p>
      )}
    </div>
  );
}

function AuthenticatedRoutes({ user }: { user: User }) {
  return (
    <>
      <PreferencesSync />
      <Routes>
        <Route element={<AppShell user={user} />}>
          <Route index element={<CommandCenterPage user={user} />} />
          <Route path="chats" element={<ChatsPage />} />
          <Route path="chats/:id" element={<ConversationPage />} />
          <Route path="projects" element={<ProjectsPage />} />
          <Route path="projects/:id" element={<ProjectPage />} />
          <Route path="projects/:projectId/repos/:id" element={<RepositoryPage />} />
          <Route path="settings" element={<SettingsPage user={user} />} />
          <Route path="settings/audit" element={<AuditPage />} />
          <Route path="settings/system" element={<SystemPage />} />
          <Route path="settings/devices/:id" element={<DevicePage />} />
          <Route path="knowledge" element={<KnowledgePage />} />
          <Route path="knowledge/:resourceId" element={<NotePage />} />
          <Route path="activity" element={<ActivityPage />} />
          <Route path="activity/live" element={<LivePage />} />
          <Route path="activity/runs/:id" element={<RunPage />} />
          <Route path="activity/plans/:id" element={<PlanPage />} />
          <Route path="activity/tasks/:id" element={<TaskPage />} />
          <Route path="activity/agents/:id" element={<AgentPage />} />
          <Route path="workflows" element={<WorkflowsPage />} />
          <Route path="marketing" element={<MarketingPage />} />
          <Route path="integrations" element={<IntegrationsPage />} />
          <Route path="research" element={<ResearchPage />} />
          <Route path="research/:id" element={<ResearchDetailPage />} />
          <Route path="results" element={<ResultsPage />} />
          <Route path="results/:id" element={<ResultPage />} />
          <Route path="memory" element={<MemoryPage />} />
          <Route path="notifications" element={<NotificationsPage />} />
          <Route path="decisions/:id" element={<DecisionPage />} />
          <Route path="workflows/runs/:id" element={<WorkflowRunPage />} />
          <Route path="workflows/:repositoryId/:file" element={<WorkflowPage />} />
          {SECTIONS.filter((s) => s.planned).map((s) => (
            <Route key={s.path} path={s.path.slice(1)} element={<PlannedPage section={s} />} />
          ))}
          <Route path="*" element={<Navigate to="/" replace />} />
        </Route>
      </Routes>
    </>
  );
}

/**
 * Auth gate: first-run setup → login → application. The server enforces all access;
 * this only decides which screen to show.
 */
export function App() {
  const status = useAuthStatus();

  if (status.isPending) return <Splash />;
  if (status.isError) {
    return <Splash error={status.error.message} onRetry={() => void status.refetch()} />;
  }

  const { setupRequired, user } = status.data;
  if (user) return <AuthenticatedRoutes user={user} />;

  return (
    <Routes>
      {setupRequired ? (
        <Route path="/setup" element={<SetupPage />} />
      ) : (
        <Route path="/login" element={<LoginPage />} />
      )}
      <Route path="*" element={<Navigate to={setupRequired ? '/setup' : '/login'} replace />} />
    </Routes>
  );
}
