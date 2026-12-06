import { useSyncExternalStore } from 'react';
import { NavLink, useLocation, useNavigate } from 'react-router-dom';
import { FolderOpen, Gavel, LayoutTemplate, LogOut, MessagesSquare, Plus, Settings, Ticket, Users } from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import { getApiMode, subscribeApiMode } from '../../lib/api';
import { cn } from '../../lib/utils';
import type { Role } from '../../types';
import { Avatar, Segmented } from '../ui/primitives';
import { LeafLogo, SprigArt } from '../Illustrations';

const NAV = [
  { to: '/projects', label: 'My Projects', icon: FolderOpen },
  { to: '/tickets', label: 'Tickets & Marketplace', icon: Ticket },
  { to: '/search', label: 'Find Freelancers', icon: Users },
  { to: '/servers', label: 'Project Servers', icon: MessagesSquare },
  { to: '/templates', label: 'Templates', icon: LayoutTemplate },
  { to: '/settings', label: 'Settings', icon: Settings },
];

export function Sidebar({ onNavigate }: { onNavigate?: () => void }) {
  const { user, viewRole, setViewRole, signOut } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const mode = useSyncExternalStore(subscribeApiMode, getApiMode, getApiMode);

  const roleLabel = viewRole === 'admin' ? 'Admin' : viewRole === 'client' ? 'Client' : 'Freelancer';

  const handleRoleChange = (nextRole: Role) => {
    setViewRole(nextRole);
    if (nextRole === 'admin') {
      navigate('/admin/disputes');
    } else if (location.pathname.startsWith('/admin')) {
      navigate('/');
    }
    onNavigate?.();
  };

  return (
    <div className="flex h-full flex-col bg-canvas">
      <div className="flex items-center gap-2.5 px-6 pb-5 pt-6">
        <LeafLogo />
        <span className="font-sans text-[19px] font-bold tracking-tight text-ink">BriefReady</span>
      </div>

      <div className="px-4">
        <button
          onClick={() => {
            navigate('/', { state: { fresh: Date.now() } });
            onNavigate?.();
          }}
          className="flex h-11 w-full items-center gap-3 rounded-xl bg-forest px-4 text-sm font-semibold text-white shadow-sm transition-colors hover:bg-forest-dark"
        >
          <Plus className="h-4 w-4" strokeWidth={2.4} />
          New Analysis
        </button>
      </div>

      <nav className="mt-6 flex-1 space-y-1 px-4" aria-label="Primary">
        {NAV.map(({ to, label, icon: Icon }) => (
          <NavLink
            key={to}
            to={to}
            onClick={onNavigate}
            className={({ isActive }) =>
              cn(
                'flex h-10 items-center gap-3.5 rounded-xl px-3 text-sm transition-colors',
                isActive ? 'bg-forest-mist font-semibold text-forest' : 'font-medium text-muted hover:bg-black/[.04] hover:text-ink',
              )
            }
          >
            <Icon className="h-[18px] w-[18px]" strokeWidth={1.8} />
            {label}
          </NavLink>
        ))}
        {(user?.role === 'admin' || viewRole === 'admin') && (
          <NavLink
            to="/admin/disputes"
            onClick={onNavigate}
            className={({ isActive }) =>
              cn(
                'flex h-10 items-center gap-3.5 rounded-xl px-3 text-sm transition-colors',
                isActive ? 'bg-forest-mist font-semibold text-forest' : 'font-medium text-muted hover:bg-black/[.04] hover:text-ink',
              )
            }
          >
            <Gavel className="h-[18px] w-[18px]" strokeWidth={1.8} />
            Admin Disputes
          </NavLink>
        )}
      </nav>

      <div className="px-4 pb-4">
        <div className="relative overflow-hidden rounded-2xl bg-gradient-to-br from-[#EEF0E6] to-[#F4EFDF] p-4 pt-14">
          <SprigArt className="absolute right-3 top-3 h-20 w-16 opacity-90" />
          <p className="font-sans text-[13px] font-medium leading-snug text-ink">
            Clarity.
            <br />
            Before commitment.
          </p>
        </div>
      </div>

      <div className="border-t border-line px-4 py-4">
        <div className="mb-3 flex items-center justify-between">
          <Segmented
            size="sm"
            label="Switch view"
            value={viewRole}
            onChange={handleRoleChange}
            options={[
              { value: 'client', label: 'Client' },
              { value: 'freelancer', label: 'Freelancer' },
              { value: 'admin', label: 'Admin' },
            ]}
          />
          <span
            className="inline-flex items-center gap-1.5 text-[10px] font-semibold text-muted"
            title={mode === 'live' ? 'Connected to the FastAPI backend' : 'Backend not reachable: showing demo data stored in this browser'}
          >
            <span className={cn('h-1.5 w-1.5 rounded-full', mode === 'live' ? 'bg-ok' : mode === 'demo' ? 'bg-warn' : 'bg-muted-soft')} />
            {mode === 'live' ? 'Live' : mode === 'demo' ? 'Demo' : '…'}
          </span>
        </div>
        <div className="flex items-center gap-3">
          <Avatar name={user?.name ?? 'Guest'} size={40} className="!bg-forest" />
          <div className="min-w-0 flex-1">
            <p className="truncate text-sm font-semibold text-ink">{user?.name ?? 'Guest'}</p>
            <p className="truncate text-xs text-muted">
              {roleLabel}
              {user?.isGuest ? ' · Guest' : ''}
            </p>
          </div>
          <button
            onClick={() => void signOut()}
            aria-label="Sign out"
            title="Sign out"
            className="rounded-lg p-2 text-muted-soft hover:bg-black/5 hover:text-ink"
          >
            <LogOut className="h-4 w-4" />
          </button>
        </div>
      </div>
    </div>
  );
}
