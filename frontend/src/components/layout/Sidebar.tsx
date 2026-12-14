import { useSyncExternalStore } from 'react';
import { NavLink, useLocation, useNavigate } from 'react-router-dom';
import {
  BellRing,
  Briefcase,
  FolderOpen,
  Gavel,
  LayoutDashboard,
  LayoutTemplate,
  LogOut,
  MessagesSquare,
  Flag,
  Plus,
  Settings,
  ShieldAlert,
  Ticket,
  Users,
  type LucideIcon,
} from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import { getApiMode, subscribeApiMode } from '../../lib/api';
import { ROLE_HOME, canAccessPath, roleLabel, roleSwitchOptions } from '../../lib/roleConfig';
import { cn } from '../../lib/utils';
import type { Role } from '../../types';
import { Avatar, Segmented } from '../ui/primitives';
import { LeafLogo, SprigArt } from '../Illustrations';
import { useUnreadWarnings } from '../../features/warnings/unread';

interface NavItem {
  to: string;
  label: string;
  icon: LucideIcon;
  end?: boolean;
}

const NAV_BY_ROLE: Record<Role, NavItem[]> = {
  client: [
    { to: '/', label: 'Overview', icon: LayoutDashboard, end: true },
    { to: '/projects', label: 'My Projects', icon: FolderOpen },
    { to: '/tickets', label: 'My Tickets', icon: Ticket },
    { to: '/search', label: 'Find Freelancers', icon: Users },
    { to: '/servers', label: 'Project Servers', icon: MessagesSquare },
    { to: '/report-dispute', label: 'Report Dispute', icon: Flag },
    { to: '/warnings', label: 'Warnings', icon: BellRing },
    { to: '/templates', label: 'Templates', icon: LayoutTemplate },
    { to: '/settings', label: 'Settings', icon: Settings },
  ],
  freelancer: [
    { to: '/', label: 'Workspace', icon: Briefcase, end: true },
    { to: '/tickets', label: 'Open Briefs & Jobs', icon: Ticket },
    { to: '/servers', label: 'Active Servers', icon: MessagesSquare },
    { to: '/report-dispute', label: 'Report Dispute', icon: Flag },
    { to: '/warnings', label: 'Warnings', icon: BellRing },
    { to: '/settings', label: 'Settings', icon: Settings },
  ],
  admin: [
    { to: '/admin/disputes', label: 'Dispute Queue', icon: Gavel },
    { to: '/admin/clients', label: 'Clients', icon: Users },
    { to: '/admin/freelancers', label: 'Freelancers', icon: Briefcase },
    { to: '/admin/warnings', label: 'Warning History', icon: ShieldAlert },
    { to: '/settings', label: 'Settings', icon: Settings },
  ],
};

export function Sidebar({ onNavigate }: { onNavigate?: () => void }) {
  const { user, viewRole, isAdmin, canPreviewAdmin, setViewRole, signOut } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const mode = useSyncExternalStore(subscribeApiMode, getApiMode, getApiMode);

  const navItems = NAV_BY_ROLE[viewRole] ?? NAV_BY_ROLE.client;
  const unreadWarnings = useUnreadWarnings(viewRole !== 'admin' && !isAdmin, location.pathname);
  const activeRoleLabel = roleLabel(viewRole);

  const handleRoleChange = (nextRole: Role) => {
    setViewRole(nextRole);
    if (nextRole === 'admin' || !canAccessPath(nextRole, location.pathname)) {
      navigate(ROLE_HOME[nextRole], { replace: true });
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
        {viewRole === 'client' ? (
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
        ) : viewRole === 'freelancer' ? (
          <button
            onClick={() => {
              navigate('/tickets');
              onNavigate?.();
            }}
            className="flex h-11 w-full items-center gap-3 rounded-xl bg-forest px-4 text-sm font-semibold text-white shadow-sm transition-colors hover:bg-forest-dark"
          >
            <Ticket className="h-4 w-4" strokeWidth={2.2} />
            Browse Open Briefs
          </button>
        ) : (
          <button
            onClick={() => {
              navigate('/admin/disputes');
              onNavigate?.();
            }}
            className="flex h-11 w-full items-center gap-3 rounded-xl bg-forest px-4 text-sm font-semibold text-white shadow-sm transition-colors hover:bg-forest-dark"
          >
            <Gavel className="h-4 w-4" strokeWidth={2.2} />
            Dispute Queue
          </button>
        )}
      </div>

      <nav className="mt-6 flex-1 space-y-1 px-4" aria-label="Primary">
        {navItems.map(({ to, label, icon: Icon, end }) => (
          <NavLink
            key={to}
            to={to}
            end={end}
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
            {to === '/warnings' && unreadWarnings > 0 && (
              <span aria-label={`${unreadWarnings} unread warnings`} className="ml-auto rounded-full bg-butter px-2 py-0.5 text-[11px] font-bold leading-none text-warn ring-1 ring-warn/40">
                {unreadWarnings}
              </span>
            )}
          </NavLink>
        ))}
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
          {isAdmin ? (
            <span className="text-xs font-semibold text-forest">Admin account</span>
          ) : (
            <Segmented
              size="sm"
              label="Switch view"
              value={viewRole}
              onChange={handleRoleChange}
              options={roleSwitchOptions(canPreviewAdmin)}
            />
          )}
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
              {activeRoleLabel}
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
