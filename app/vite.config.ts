import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// Version shown in Profile → About: the commit Render (or Netlify) built, else local.
const version = (process.env.RENDER_GIT_COMMIT ?? process.env.COMMIT_REF ?? 'local').slice(0, 7);
const built = new Date().toISOString().slice(0, 16).replace('T', ' ') + ' UTC';

export default defineConfig({
  plugins: [react()],
  define: { 'import.meta.env.VITE_APP_VERSION': JSON.stringify(version), 'import.meta.env.VITE_BUILD_TIME': JSON.stringify(built) },
  server: { port: 5173, proxy: { '/api': 'http://localhost:8787' } },
  test: { environment: 'jsdom', setupFiles: ['./src/test-setup.ts'] },
} as never);
