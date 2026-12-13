import type { Role } from '../types';

/** Default landing route for each active UI role. */
export const ROLE_HOME: Record<Role, string> = {
  client: '/',
  freelancer: '/',
  admin: '/admin/disputes',
};

/** Route path prefixes restricted to specific roles. */
const CLIENT_ONLY_PREFIXES = ['/templates', '/projects', '/search', '/brief'];
const ADMIN_ONLY_PREFIXES = ['/admin'];
const FREELANCER_ONLY_PREFIXES = ['/find-work', '/workspace'];

function matchesPrefix(pathname: string, prefix: string): boolean {
  return pathname === prefix || pathname.startsWith(`${prefix}/`);
}

/** True when `role` is permitted to render `pathname`. */
export function canAccessPath(role: Role, pathname: string): boolean {
  if (CLIENT_ONLY_PREFIXES.some((p) => matchesPrefix(pathname, p))) {
    return role === 'client';
  }
  if (FREELANCER_ONLY_PREFIXES.some((p) => matchesPrefix(pathname, p))) {
    return role === 'freelancer';
  }
  if (ADMIN_ONLY_PREFIXES.some((p) => matchesPrefix(pathname, p))) {
    return role === 'admin';
  }
  if (matchesPrefix(pathname, '/tickets') || matchesPrefix(pathname, '/servers')) {
    return role === 'client' || role === 'freelancer';
  }
  return true;
}

export function roleLabel(role: Role): string {
  if (role === 'admin') return 'Admin';
  if (role === 'freelancer') return 'Freelancer';
  return 'Client';
}
