import type { Role } from '../types';

/** Demo-mode account book (no backend): lets sign-in tell a new email from a known one. */
const KEY = 'briefready.localAccounts';

export interface LocalAccount {
  email: string;
  name: string;
  role: Role;
}

function read(): LocalAccount[] {
  try {
    return JSON.parse(localStorage.getItem(KEY) ?? '[]') as LocalAccount[];
  } catch {
    return [];
  }
}

export function findLocalAccount(email: string): LocalAccount | null {
  const e = email.trim().toLowerCase();
  return read().find((a) => a.email === e) ?? null;
}

export function saveLocalAccount(a: LocalAccount): void {
  const e = a.email.trim().toLowerCase();
  const rest = read().filter((x) => x.email !== e);
  localStorage.setItem(KEY, JSON.stringify([...rest, { ...a, email: e }]));
}
