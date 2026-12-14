import { useEffect, useState, useSyncExternalStore } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';

import { Database, LifeBuoy, LogOut, Mail, RefreshCw, UserRound } from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import { API_BASE_URL, api, getApiMode, subscribeApiMode } from '../../lib/api';
import { isDemoDataOn, resetMockData, setDemoDataOn } from '../../lib/mockFallback';
import { ROLE_HOME, canAccessPath, roleSwitchOptions } from '../../lib/roleConfig';
import { isSupabaseConfigured } from '../../lib/supabase';
import { Avatar, Button, Card, Field, Pill, Segmented, Switch } from '../../components/ui/primitives';
import { useToast } from '../../components/ui/Toast';
import { ProfileDetails } from '../profile/FreelancerProfileModal';
import type { PublicFreelancerProfile } from '../../types';

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-3 border-b border-line py-3 last:border-0">
      <span className="text-sm text-muted">{label}</span>
      <span className="text-sm font-medium text-ink">{children}</span>
    </div>
  );
}

/** Where help-centre tickets are sent. Set VITE_SUPPORT_EMAIL in the frontend .env. */
export const SUPPORT_EMAIL = import.meta.env.VITE_SUPPORT_EMAIL?.trim() || 'support@briefready.app';

const TICKET_TOPICS = ['Account and login', 'Proposals and projects', 'Plans and pricing', 'Payments and invoices', 'Bug report', 'Something else'];

/** Help Center: composes a ticket as an email to the support address, in the user's own mail app. */
/** The freelancer sees everything they entered, and edits it in the same wizard used at sign-up. */
function FreelancerProfileCard() {
  const navigate = useNavigate();
  const { user } = useAuth();
  const [p, setP] = useState<PublicFreelancerProfile | null>(null);
  useEffect(() => {
    let alive = true;
    api.profile.get().then((d) => alive && setP({ ...d, id: user?.id ?? '', name: d.display_name || user?.name || 'You' })).catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [user]);
  return (
    <Card className="mt-5 p-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 className="font-sans text-lg font-bold">Your freelancer profile</h2>
          <p className="text-sm text-muted">This is exactly what clients see when they open your name.</p>
        </div>
        <Button variant="secondary" onClick={() => navigate('/onboarding?edit=1')}>Edit profile</Button>
      </div>
      <div className="mt-2 border-t border-line pt-2">
        {p ? <ProfileDetails p={p} /> : <p className="mt-3 text-sm text-muted">Loading your profile…</p>}
      </div>
    </Card>
  );
}

function HelpCenter() {
  const { user, viewRole } = useAuth();
  const toast = useToast();
  const [topic, setTopic] = useState(TICKET_TOPICS[0]);
  const [subject, setSubject] = useState('');
  const [message, setMessage] = useState('');
  const [error, setError] = useState<string | null>(null);

  const send = () => {
    if (subject.trim().length < 3 || message.trim().length < 10) {
      setError('Add a short subject and describe the problem in at least 10 characters.');
      return;
    }
    setError(null);
    const body = [message.trim(), '', '---', `From: ${user?.name ?? 'Guest'}${user?.email ? ` <${user.email}>` : ''}`, `Role: ${viewRole}`, `Topic: ${topic}`].join('\n');
    const url = `mailto:${SUPPORT_EMAIL}?subject=${encodeURIComponent(`[${topic}] ${subject.trim()}`)}&body=${encodeURIComponent(body)}`;
    window.location.href = url;
    toast.success('Opening your email app with the ticket filled in.');
  };

  return (
    <Card className="mt-5 p-6">
      <h2 className="flex items-center gap-2 font-sans text-lg font-bold">
        <LifeBuoy className="h-5 w-5 text-muted" /> Help Center
      </h2>
      <p className="mt-1 text-sm text-muted">Raise a ticket and we will reply by email at {user?.email ?? 'the address you send it from'}.</p>
      <div className="mt-4 grid gap-4 sm:grid-cols-2">
        <Field label="Topic">
          <select className="field" value={topic} onChange={(e) => setTopic(e.target.value)}>
            {TICKET_TOPICS.map((t) => <option key={t}>{t}</option>)}
          </select>
        </Field>
        <Field label="Subject">
          <input className="field" value={subject} maxLength={120} onChange={(e) => setSubject(e.target.value)} placeholder="What do you need help with?" />
        </Field>
      </div>
      <div className="mt-4">
        <Field label="Describe the problem" error={error}>
          <textarea className="field min-h-[120px]" value={message} onChange={(e) => setMessage(e.target.value)} placeholder="What happened, and what did you expect?" />
        </Field>
      </div>
      <Button className="mt-4" icon={<Mail className="h-4 w-4" />} onClick={send}>Email support</Button>
      <p className="mt-2 text-xs text-muted-soft">Goes to {SUPPORT_EMAIL}</p>
    </Card>
  );
}

export default function SettingsPage() {
  const { user, viewRole, isAdmin, canPreviewAdmin, setViewRole, signOut } = useAuth();
  const mode = useSyncExternalStore(subscribeApiMode, getApiMode, getApiMode);
  const toast = useToast();
  const navigate = useNavigate();
  const location = useLocation();
  // Signed-in Supabase accounts are locked to their real role; only guest and local demo sessions may switch views.
  const canSwitchRole = !isAdmin && Boolean(user?.isGuest || user?.isLocal);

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
            {isAdmin ? 'Admin' : canSwitchRole ? (
              <Segmented
                size="sm"
                label="Currently viewing as"
                value={viewRole}
                onChange={(r) => {
                  setViewRole(r);
                  toast.info(`Now viewing as ${r}.`);
                  if (r === 'admin' || !canAccessPath(r, location.pathname)) {
                    navigate(ROLE_HOME[r], { replace: true });
                  }
                }}
                options={roleSwitchOptions(canPreviewAdmin)}
              />
            ) : viewRole === 'client' ? 'Client' : 'Freelancer'}
          </Row>
          <Row label="Session">{user?.isLocal ? 'Local demo session' : 'Supabase'}</Row>
        </div>
      </Card>

      {viewRole !== 'freelancer' && (
      <>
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
      </>
      )}

      {mode === 'demo' && (
        <Card className="mt-5 p-6">
          <div className="flex flex-wrap items-center justify-between gap-4">
            <div>
              <h2 className="font-sans text-lg font-bold">Demo data</h2>
              <p className="text-sm text-muted">
                On: sample projects, a job board and freelancer projects are loaded so you can try every feature. Off: the app starts empty.
              </p>
            </div>
            <Switch checked={isDemoDataOn()} onChange={(on) => { setDemoDataOn(on); window.location.reload(); }} label="Demo data" />
          </div>
          <Button
            className="mt-4"
            variant="secondary"
            icon={<RefreshCw className="h-4 w-4" />}
            onClick={() => {
              resetMockData();
              toast.success('Demo data reset.');
              window.location.reload();
            }}
          >
            Reset everything in demo mode
          </Button>
        </Card>
      )}

      {viewRole === 'freelancer' && <FreelancerProfileCard />}

      <HelpCenter />

      <div className="mt-6">
        <Button variant="secondary" icon={<LogOut className="h-4 w-4" />} onClick={() => void signOut()}>
          Sign out
        </Button>
      </div>
    </div>
  );
}
