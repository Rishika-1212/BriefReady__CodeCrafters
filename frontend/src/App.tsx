import { lazy, Suspense } from 'react';
import { Navigate, Route, Routes } from 'react-router-dom';
import { ErrorBoundary } from './components/ErrorBoundary';
import { RequireAuth } from './components/layout/AppShell';
import { LoadingBlock } from './components/ui/primitives';
import AuthPage from './features/auth/AuthPage';
import BriefHome from './features/brief/BriefHome';

// Heavier screens are split out so the first paint stays fast.
const AnalysisResult = lazy(() => import('./features/brief/AnalysisResult'));
const ProjectsPage = lazy(() => import('./features/brief/ProjectsPage'));
const TemplatesPage = lazy(() => import('./features/brief/TemplatesPage'));
const SettingsPage = lazy(() => import('./features/brief/SettingsPage'));
const AdminDisputesPage = lazy(() => import('./features/admin/AdminDisputesPage'));
const TicketsPage = lazy(() => import('./features/tickets/TicketsPage'));
const FreelancerSearch = lazy(() => import('./features/search/FreelancerSearch'));
const ServersPage = lazy(() => import('./features/servers/ServersPage'));

export default function App() {
  return (
    <ErrorBoundary>
      <Suspense fallback={<LoadingBlock />}>
        <Routes>
        <Route path="/login" element={<AuthPage />} />
        <Route element={<RequireAuth />}>
          <Route index element={<BriefHome />} />
          <Route path="brief/:id" element={<AnalysisResult />} />
          <Route path="projects" element={<ProjectsPage />} />
          <Route path="tickets" element={<TicketsPage />} />
          <Route path="search" element={<FreelancerSearch />} />
          <Route path="servers" element={<ServersPage />} />
          <Route path="servers/:serverId" element={<ServersPage />} />
          <Route path="servers/:serverId/:channelId" element={<ServersPage />} />
          <Route path="templates" element={<TemplatesPage />} />
          <Route path="settings" element={<SettingsPage />} />
          <Route path="admin/disputes" element={<AdminDisputesPage />} />
        </Route>
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
      </Suspense>
    </ErrorBoundary>
  );
}
