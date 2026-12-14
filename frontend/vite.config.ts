import { defineConfig, loadEnv, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import { assertApiModeAllowed } from './src/lib/apiModeGuard';

declare const process: {
  env: Record<string, string | undefined>;
  cwd(): string;
};

export function validateProductionEnvPlugin(mode: string): Plugin {
  return {
    name: 'validate-production-env',
    configResolved(config) {
      if (config.command !== 'build') return;
      const fileEnv = loadEnv(mode, config.envDir || process.cwd(), 'VITE_');
      assertApiModeAllowed({
        PROD: true,
        VITE_API_URL: process.env.VITE_API_URL ?? fileEnv.VITE_API_URL,
        VITE_API_BASE_URL: process.env.VITE_API_BASE_URL ?? fileEnv.VITE_API_BASE_URL,
        VITE_SUPABASE_URL: process.env.VITE_SUPABASE_URL ?? fileEnv.VITE_SUPABASE_URL,
        VITE_SUPABASE_ANON_KEY: process.env.VITE_SUPABASE_ANON_KEY ?? fileEnv.VITE_SUPABASE_ANON_KEY,
        VITE_ALLOW_DEMO: process.env.VITE_ALLOW_DEMO ?? fileEnv.VITE_ALLOW_DEMO,
      });
    },
  };
}

export default defineConfig(({ mode }) => ({
  plugins: [react(), validateProductionEnvPlugin(mode)],
  server: { port: 5173 },
  build: {
    rollupOptions: {
      output: {
        manualChunks: {
          react: ['react', 'react-dom', 'react-router-dom'],
          supabase: ['@supabase/supabase-js'],
        },
      },
    },
  },
}));
