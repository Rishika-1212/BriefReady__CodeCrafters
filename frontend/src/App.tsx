import { lazy, Suspense } from 'react';
import { Navigate, Route, Routes } from 'react-router-dom';
import { ErrorBoundary } from './components/ErrorBoundary';
import { RoleGuard } from './components/RoleGuard';
import { RequireAuth } from './components/layout/AppShell';
import { LoadingBlock } from './components/ui/primitives';
import { useAuth } from './context/AuthContext';
// Heavier screens are split out so the first paint stays fast.
const AuthPage = lazy(() => import('./features/auth/AuthPage'));
const BriefHome = lazy(() => import('./features/brief/BriefHome'));
const AnalysisResult = lazy(() => import('./features/brief/AnalysisResult'));
const ProjectsPage = lazy(() => import('./features/brief/ProjectsPage'));
const TemplatesPage = lazy(() => import('./features/brief/TemplatesPage'));
const SettingsPage = lazy(() => import('./features/brief/SettingsPage'));
const AdminDisputesPage = lazy(() => import('./features/admin/AdminDisputesPage'));
const WarningsPage = lazy(() => import('./features/warnings/WarningsPage'));
const AdminWarningsPage = lazy(() => import('./features/admin/AdminWarningsPage'));
const AdminClientsPage = lazy(() => import('./features/admin/AdminClientsPage'));
const AdminClientDetailsPage = lazy(() => import('./features/admin/AdminClientDetailsPage'));
const AdminFreelancersPage = lazy(() => import('./features/admin/AdminFreelancersPage'));
const AdminFreelancerDetailsPage = lazy(() => import('./features/admin/AdminFreelancerDetailsPage'));
const TicketsPage = lazy(() => import('./features/tickets/TicketsPage'));
const FreelancerSearch = lazy(() => import('./features/search/FreelancerSearch'));
const FreelancerWorkspace = lazy(() => import('./features/freelancers/FreelancerWorkspace'));
const FindWorkPage = lazy(() => import('./features/freelancers/FindWorkPage'));
const WorkspacePage = lazy(() => import('./features/freelancers/WorkspacePage'));
const ProfileWizard = lazy(() => import('./features/profile/ProfileWizard'));
const ServersPage = lazy(() => import('./features/servers/ServersPage'));
const ReportDisputePage = lazy(() => import('./features/disputes/ReportDisputePage'));

function HomeSwitch() {
  const { viewRole } = useAuth();
  if (viewRole === 'freelancer') return <FreelancerWorkspace />;
  if (viewRole === 'admin') return <Navigate to="/admin/disputes" replace />;
  return <BriefHome />;
}

export default function App() {
  return (
    <ErrorBoundary>
      <Suspense fallback={<LoadingBlock />}>
        <Routes>
          <Route path="/login" element={<AuthPage />} />
          <Route path="/onboarding" element={<ProfileWizard />} />
          <Route element={<RequireAuth />}>
            <Route index element={<HomeSwitch />} />
            <Route path="brief/:id" element={<RoleGuard allow={['client']}><AnalysisResult /></RoleGuard>} />
            <Route path="projects" element={<RoleGuard allow={['client']}><ProjectsPage /></RoleGuard>} />
            <Route path="templates" element={<RoleGuard allow={['client']}><TemplatesPage /></RoleGuard>} />
            <Route path="search" element={<RoleGuard allow={['client']}><FreelancerSearch /></RoleGuard>} />
            <Route path="tickets" element={<RoleGuard allow={['client', 'freelancer']}><TicketsPage /></RoleGuard>} />
            <Route path="find-work" element={<RoleGuard allow={['freelancer']}><FindWorkPage /></RoleGuard>} />
            <Route path="workspace" element={<RoleGuard allow={['freelancer']}><WorkspacePage /></RoleGuard>} />
            <Route path="servers" element={<RoleGuard allow={['client', 'freelancer']}><ServersPage /></RoleGuard>} />
            <Route path="servers/:serverId" element={<RoleGuard allow={['client', 'freelancer']}><ServersPage /></RoleGuard>} />
            <Route path="servers/:serverId/:channelId" element={<RoleGuard allow={['client', 'freelancer']}><ServersPage /></RoleGuard>} />
            <Route path="report-dispute" element={<RoleGuard allow={['client', 'freelancer']}><ReportDisputePage /></RoleGuard>} />
            <Route path="settings" element={<SettingsPage />} />
            <Route path="admin/disputes" element={<RoleGuard allow={['admin']}><AdminDisputesPage /></RoleGuard>} />
            <Route path="warnings" element={<RoleGuard allow={['client', 'freelancer']}><WarningsPage /></RoleGuard>} />
            <Route path="admin/warnings" element={<RoleGuard allow={['admin']}><AdminWarningsPage /></RoleGuard>} />
            <Route path="admin/clients" element={<RoleGuard allow={['admin']}><AdminClientsPage /></RoleGuard>} />
            <Route path="admin/clients/:clientId" element={<RoleGuard allow={['admin']}><AdminClientDetailsPage /></RoleGuard>} />
            <Route path="admin/freelancers" element={<RoleGuard allow={['admin']}><AdminFreelancersPage /></RoleGuard>} />
            <Route path="admin/freelancers/:freelancerId" element={<RoleGuard allow={['admin']}><AdminFreelancerDetailsPage /></RoleGuard>} />
          </Route>
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
      </Suspense>
    </ErrorBoundary>
  );
}
