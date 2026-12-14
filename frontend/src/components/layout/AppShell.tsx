import { useEffect, useState, useSyncExternalStore } from 'react';
import { Navigate, Outlet, useLocation, useNavigate } from 'react-router-dom';
import { Menu, Sparkles, UserCheck, X } from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import { api, getApiMode, subscribeApiMode } from '../../lib/api';
import { isDemoDataOn, setDemoDataOn } from '../../lib/mockFallback';
import { ROLE_HOME, canAccessPath } from '../../lib/roleConfig';
import { ErrorBoundary } from '../ErrorBoundary';
import { LeafLogo } from '../Illustrations';
import { Button, Spinner, Switch } from '../ui/primitives';
import { Sidebar } from './Sidebar';

export function RequireAuth() {
  const { user, loading } = useAuth();
  const location = useLocation();
  if (loading) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-canvas">
        <Spinner className="h-7 w-7" />
      </div>
    );
  }
  if (!user) return <Navigate to="/login" replace state={{ from: location.pathname }} />;
  return <AppShell />;
}

function AppShell() {
  const [open, setOpen] = useState(false);
  const location = useLocation();
  const navigate = useNavigate();
  const { user, viewRole, signOut } = useAuth();
  const mode = useSyncExternalStore(subscribeApiMode, getApiMode, getApiMode);
  const isGuest = Boolean(user?.isGuest || user?.is_anonymous);

  useEffect(() => setOpen(false), [location.pathname]);

  // A freelancer finishes their profile before using the app. Guests skip it so the demo opens straight away.
  useEffect(() => {
    if (viewRole !== 'freelancer' || isGuest) return;
    let alive = true;
    api.profile.get().then((p) => {
      if (alive && !p.onboarded) navigate('/onboarding', { replace: true });
    }).catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [viewRole, isGuest, navigate]);

  useEffect(() => {
    if (!canAccessPath(viewRole, location.pathname)) {
      navigate(ROLE_HOME[viewRole], { replace: true });
    }
  }, [viewRole, location.pathname, navigate]);

  const demoOn = isDemoDataOn();
  const toggleDemo = (on: boolean) => {
    setDemoDataOn(on);
    window.location.reload(); // every screen re-reads its data from the other dataset
  };

  const handleUpgradeGuest = async () => {
    await signOut();
    navigate('/login');
  };

  return (
    <div className="min-h-screen bg-canvas">
      <aside className="fixed inset-y-0 left-0 z-40 hidden w-[240px] border-r border-line lg:block">
        <Sidebar />
      </aside>

      <header className="sticky top-0 z-30 flex h-12 items-center justify-between gap-3 border-b border-line bg-canvas/95 px-4 backdrop-blur lg:pl-[256px] lg:pr-6">
        <div className="flex items-center gap-2 lg:hidden">
          <button onClick={() => setOpen(true)} aria-label="Open menu" className="rounded-lg p-1.5 text-ink hover:bg-black/5">
            <Menu className="h-5 w-5" />
          </button>
          <LeafLogo className="h-5 w-5" />
          <span className="text-sm font-bold text-ink">BriefReady</span>
        </div>

        <div className="hidden items-center gap-2 text-xs text-muted lg:flex">
          <Sparkles className="h-3.5 w-3.5 text-forest" />
          <span className="font-medium">{mode === 'demo' ? 'Not connected to the backend: accounts and data stay in this browser only' : 'Connected to your account'}</span>
        </div>

        <div className="ml-auto flex items-center gap-2.5">
          {mode === 'demo' && (
            <span className="inline-flex items-center gap-2 text-xs font-semibold text-ink">
              Demo data
              <Switch checked={demoOn} onChange={toggleDemo} label="Demo data" />
            </span>
          )}
          {isGuest && (
            <Button
              size="sm"
              variant="secondary"
              className="!h-7 !px-2.5 !text-xs"
              icon={<UserCheck className="h-3.5 w-3.5 text-forest" />}
              onClick={() => void handleUpgradeGuest()}
            >
              End guest demo
            </Button>
          )}
        </div>
      </header>

      {open && (
        <div className="fixed inset-0 z-50 lg:hidden">
          <div className="absolute inset-0 bg-ink/40" onClick={() => setOpen(false)} />
          <div className="absolute inset-y-0 left-0 w-[280px] animate-slideIn border-r border-line shadow-lift">
            <button onClick={() => setOpen(false)} aria-label="Close menu" className="absolute right-3 top-4 z-10 rounded-lg p-2 text-muted hover:bg-black/5">
              <X className="h-5 w-5" />
            </button>
            <Sidebar onNavigate={() => setOpen(false)} />
          </div>
        </div>
      )}

      <main className="lg:pl-[240px]">
        <ErrorBoundary resetKey={`${location.pathname}:${viewRole}`}>
          <Outlet key={viewRole} />
        </ErrorBoundary>
      </main>
    </div>
  );
}
