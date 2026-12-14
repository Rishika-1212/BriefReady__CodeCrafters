import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ResolvedConfig } from 'vite';

vi.mock('vite', () => ({
  defineConfig: (config: unknown) => config,
  loadEnv: () => ({}),
}));

vi.mock('@vitejs/plugin-react', () => ({
  default: () => ({ name: 'mock-react' }),
}));

import { assertApiModeAllowed } from '../src/lib/api';
import { validateProductionEnvPlugin } from '../vite.config';

describe('assertApiModeAllowed', () => {
  it('allows mock mode in development when API URL is missing', () => {
    expect(() => assertApiModeAllowed({ PROD: false })).not.toThrow();
  });

  it('allows live mode in development when API URL is configured', () => {
    expect(() => assertApiModeAllowed({ PROD: false, VITE_API_URL: 'http://localhost:8000' })).not.toThrow();
  });

  it('rejects mock mode in production when API URL is missing', () => {
    expect(() => assertApiModeAllowed({ PROD: true })).toThrow(/VITE_API_URL must be configured/);
  });

  it('allows demo mode in production only when VITE_ALLOW_DEMO=true', () => {
    expect(() => assertApiModeAllowed({ PROD: true, VITE_ALLOW_DEMO: 'true' })).not.toThrow();
  });

  it('rejects mock mode in production when Supabase config is missing', () => {
    expect(() =>
      assertApiModeAllowed({ PROD: true, VITE_API_URL: 'https://api.briefready.example' }),
    ).toThrow(/VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY must be configured/);
  });

  it('allows live mode in production when API URL and Supabase config are configured', () => {
    expect(() =>
      assertApiModeAllowed({
        PROD: true,
        VITE_API_URL: 'https://api.briefready.example',
        VITE_SUPABASE_URL: 'https://proj.supabase.co',
        VITE_SUPABASE_ANON_KEY: 'anon-key',
      }),
    ).not.toThrow();
  });
});

describe('validateProductionEnvPlugin', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  function runConfigResolved(command: 'build' | 'serve', mode = 'production') {
    const plugin = validateProductionEnvPlugin(mode);
    const hook = plugin.configResolved as (config: ResolvedConfig) => void;
    hook({ command, envDir: '/non-existent-env-dir' } as ResolvedConfig);
  }

  it('fails production build when API URL is missing', () => {
    vi.stubEnv('VITE_API_URL', '');
    vi.stubEnv('VITE_API_BASE_URL', '');
    vi.stubEnv('VITE_ALLOW_DEMO', '');
    expect(() => runConfigResolved('build')).toThrow(/VITE_API_URL must be configured/);
  });

  it('fails production build when Supabase config is missing', () => {
    vi.stubEnv('VITE_API_URL', 'https://api.briefready.example');
    vi.stubEnv('VITE_SUPABASE_URL', '');
    vi.stubEnv('VITE_SUPABASE_ANON_KEY', '');
    vi.stubEnv('VITE_ALLOW_DEMO', '');
    expect(() => runConfigResolved('build')).toThrow(/VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY must be configured/);
  });

  it('succeeds production build when API URL and Supabase config are configured', () => {
    vi.stubEnv('VITE_API_URL', 'https://api.briefready.example');
    vi.stubEnv('VITE_SUPABASE_URL', 'https://proj.supabase.co');
    vi.stubEnv('VITE_SUPABASE_ANON_KEY', 'anon-key');
    expect(() => runConfigResolved('build')).not.toThrow();
  });

  it('succeeds production build when VITE_ALLOW_DEMO=true', () => {
    vi.stubEnv('VITE_API_URL', '');
    vi.stubEnv('VITE_ALLOW_DEMO', 'true');
    expect(() => runConfigResolved('build')).not.toThrow();
  });

  it('permits development server when API URL is missing', () => {
    vi.stubEnv('VITE_API_URL', '');
    vi.stubEnv('VITE_API_BASE_URL', '');
    vi.stubEnv('VITE_ALLOW_DEMO', '');
    expect(() => runConfigResolved('serve', 'development')).not.toThrow();
  });
});
