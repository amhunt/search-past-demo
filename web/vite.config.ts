import { defineConfig, loadEnv } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

// Resolved without node: imports so this file typechecks with only "vite/client" types.
const webDir = decodeURIComponent(new URL('.', import.meta.url).pathname);
const sharedDir = decodeURIComponent(new URL('../shared', import.meta.url).pathname);

export default defineConfig(({ mode }) => {
  // loadEnv merges VITE_* variables from process.env with any .env files in webDir.
  const env = loadEnv(mode, webDir, 'VITE_');
  const apiProxy = env.VITE_API_PROXY ?? 'http://127.0.0.1:4817';

  return {
    root: webDir,
    plugins: [react(), tailwindcss()],
    resolve: {
      alias: { '@shared': sharedDir },
    },
    server: {
      host: '127.0.0.1',
      port: 4818,
      strictPort: true,
      proxy: { '/api': apiProxy },
    },
    build: {
      outDir: 'dist',
      emptyOutDir: true,
    },
  };
});
