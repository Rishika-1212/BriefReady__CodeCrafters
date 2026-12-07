import type { ReactNode } from 'react';
import { Navigate, useLocation } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import { ROLE_HOME } from '../lib/roleConfig';
import type { Role } from '../types';

/** Route-level guard enforcing strict access for Client, Freelancer, and Admin views. */
export function RoleGuard({ allow, children }: { allow: Role[]; children: ReactNode }) {
  const { viewRole } = useAuth();
  const location = useLocation();

  if (!allow.includes(viewRole)) {
    return <Navigate to={ROLE_HOME[viewRole]} replace state={{ deniedFrom: location.pathname }} />;
  }

  return <>{children}</>;
}
