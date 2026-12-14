export interface ApiModeEnv {
  PROD?: boolean;
  VITE_API_URL?: string;
  VITE_API_BASE_URL?: string;
  VITE_SUPABASE_URL?: string;
  VITE_SUPABASE_ANON_KEY?: string;
  VITE_ALLOW_DEMO?: string;
}

export function assertApiModeAllowed(env: ApiModeEnv): void {
  const base = (env.VITE_API_URL ?? env.VITE_API_BASE_URL ?? '')
    .trim()
    .replace(/\/+$/, '')
    .replace(/\/api\/v1$/i, '');
  if (env.PROD && env.VITE_ALLOW_DEMO !== 'true') {
    if (!base) {
      throw new Error(
        'VITE_API_URL must be configured for production builds (set VITE_ALLOW_DEMO=true to explicitly allow demo mode).'
      );
    }
    const sbUrl = (env.VITE_SUPABASE_URL ?? '').trim();
    const sbKey = (env.VITE_SUPABASE_ANON_KEY ?? '').trim();
    if (!sbUrl || !sbKey) {
      throw new Error(
        'VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY must be configured for production builds (set VITE_ALLOW_DEMO=true to explicitly allow demo mode).'
      );
    }
  }
}
