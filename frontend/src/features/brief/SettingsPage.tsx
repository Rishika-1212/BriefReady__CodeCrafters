import { useSyncExternalStore } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { Database, LogOut, RefreshCw, UserRound } from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import { API_BASE_URL, getApiMode, subscribeApiMode } from '../../lib/api';
import { resetMockData } from '../../lib/mockFallback';
import { ROLE_HOME, canAccessPath } from '../../lib/roleConfig';
import { isSupabaseConfigured } from '../../lib/supabase';
import { Avatar, Button, Card, Pill, Segmented } from '../../components/ui/primitives';
import { useToast } from '../../components/ui/Toast';

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-3 border-b border-line py-3 last:border-0">
      <span className="text-sm text-muted">{label}</span>
      <span className="text-sm font-medium text-ink">{children}</span>
    </div>
  );
}

export default function SettingsPage() {
  const { user, viewRole, setViewRole, signOut } = useAuth();
  const mode = useSyncExternalStore(subscribeApiMode, getApiMode, getApiMode);
  const navigate = useNavigate();
  const location = useLocation();
  const toast = useToast();

  return (
    <div className="mx-auto max-w-[820px] px-5 pb-20 pt-8 sm:px-8">
      <h1 className="font-display text-[40px] font-semibold leading-tight text-forest">Settings</h1>

      <Card className="mt-8 p-6">
        <h2 className="flex items-center gap-2 font-sans text-lg font-bold">
          <UserRound className="h-5 w-5 text-muted" /> Profile
        </h2>
        <div className="mt-4 flex items-center gap-4">
          <Avatar name={user?.name ?? 'Guest'} size={56} className="!bg-forest" />
          <div>
            <p className="text-base font-semibold">{user?.name}</p>
            <p className="text-sm text-muted">{user?.email ?? (user?.isGuest ? 'Guest session, no email' : 'No email')}</p>
          </div>
          {user?.isGuest && <Pill tone="amber" className="ml-auto">Guest</Pill>}
        </div>
        <div className="mt-4">
          <Row label="Signed up as">{user?.role === 'admin' ? 'Admin' : user?.role === 'client' ? 'Client' : 'Freelancer'}</Row>
          <Row label="Currently viewing as">
            <Segmented
              size="sm"
              value={viewRole}
              onChange={(r) => {
                setViewRole(r);
                toast.info(`Now viewing as ${r}.`);
                if (r === 'admin' || !canAccessPath(r, location.pathname)) {
                  navigate(ROLE_HOME[r], { replace: true });
                }
              }}
              options={[
                { value: 'client', label: 'Client' },
                { value: 'freelancer', label: 'Freelancer' },
                { value: 'admin', label: 'Admin' },
              ]}
            />
          </Row>
          <Row label="Session">{user?.isLocal ? 'Local demo session' : 'Supabase'}</Row>
        </div>
      </Card>

      <Card className="mt-5 p-6">
        <h2 className="flex items-center gap-2 font-sans text-lg font-bold">
          <Database className="h-5 w-5 text-muted" /> Connections
        </h2>
        <div className="mt-2">
          <Row label="Backend API">
            <span className="mr-2 text-xs text-muted">{API_BASE_URL}</span>
            <Pill tone={mode === 'live' ? 'green' : mode === 'demo' ? 'amber' : 'neutral'}>{mode === 'live' ? 'Live' : mode === 'demo' ? 'Demo data' : 'Not checked yet'}</Pill>
          </Row>
          <Row label="Supabase (auth, realtime, storage)">
            <Pill tone={isSupabaseConfigured ? 'green' : 'amber'}>{isSupabaseConfigured ? 'Connected' : 'Not configured'}</Pill>
          </Row>
          <Row label="AI Engine">
            <Pill tone="green">Gemini 3.5 Flash Lite</Pill>
          </Row>
        </div>
        <p className="mt-3 text-xs text-muted-soft">Set these in <code>.env</code>. Without a reachable backend the app serves demo data stored in this browser.</p>
      </Card>

      <Card className="mt-5 flex flex-wrap items-center justify-between gap-4 p-6">
        <div>
          <h2 className="font-sans text-lg font-bold">Demo data</h2>
          <p className="text-sm text-muted">Restore the sample projects, tickets, servers and freelancers. Briefs you created in demo mode are removed.</p>
        </div>
        <Button
          variant="secondary"
          icon={<RefreshCw className="h-4 w-4" />}
          onClick={() => {
            resetMockData();
            toast.success('Demo data restored.');
            navigate(ROLE_HOME[viewRole]);
          }}
        >
          Reset demo data
        </Button>
      </Card>

      <div className="mt-6">
        <Button variant="secondary" icon={<LogOut className="h-4 w-4" />} onClick={() => void signOut()}>
          Sign out
        </Button>
      </div>
    </div>
  );
}
