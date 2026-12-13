import type { ReactNode } from 'react';
import { Navigate, useLocation } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import { ROLE_HOME } from '../lib/roleConfig';
import type { Role } from '../types';

/**
 * Route-level guard enforcing strict access for Client, Freelancer, and Admin views.
 * Admin views additionally require a role verified from `public.profiles` (or the mock-only
 * demo preview); the backend `AdminUser` dependency remains the real authority.
 */
export function RoleGuard({ allow, children }: { allow: Role[]; children: ReactNode }) {
  const { viewRole, canPreviewAdmin } = useAuth();
  const location = useLocation();

  const allowed = allow.includes(viewRole) && (viewRole !== 'admin' || canPreviewAdmin);
  if (!allowed) {
    const home = viewRole === 'admin' && !canPreviewAdmin ? ROLE_HOME.client : ROLE_HOME[viewRole];
    return <Navigate to={home} replace state={{ deniedFrom: location.pathname }} />;
  }

  return <>{children}</>;
}
