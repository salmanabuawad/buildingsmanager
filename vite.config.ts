import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';

// Unique id per build. Baked into the bundle (__APP_BUILD_ID__) and written to
// dist/version.json so open tabs can detect a newer deploy (see lib/versionCheck.ts).
const BUILD_ID = String(Date.now());

function versionFile(): Plugin {
  return {
    name: 'app-version-file',
    apply: 'build',
    generateBundle() {
      this.emitFile({ type: 'asset', fileName: 'version.json', source: JSON.stringify({ buildId: BUILD_ID }) });
    },
  };
}

// https://vitejs.dev/config/
export default defineConfig(({ command }) => ({
  plugins: [react(), versionFile()],
  base: '/', // App is deployed at root
  define: {
    __APP_BUILD_ID__: JSON.stringify(command === 'build' ? BUILD_ID : 'dev'),
  },
  optimizeDeps: {
    exclude: ['lucide-react'],
    include: ['xlsx'],
  },
}));
