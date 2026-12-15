import { defineConfig, loadEnv, type Plugin } from 'vite'
import react from '@vitejs/plugin-react'

// Auto-update fix (2026-12-12): every build carries a build id —
// the Vercel commit SHA when deployed, else the build timestamp.
// The same id is emitted as dist/version.json so an already-open
// tab can ask the server "are you newer than me?" and offer a
// refresh instead of running stale code until a manual reload
// (phones keep open/restored SPA tabs alive across deploys).
function versionJsonPlugin(buildId: string): Plugin {
  return {
    name: 'toggle-version-json',
    generateBundle() {
      this.emitFile({
        type: 'asset',
        fileName: 'version.json',
        source: JSON.stringify({ buildId }),
      })
    },
    // Dev server: answer /version.json with this session's id so
    // the update checker never sees a phantom mismatch locally.
    configureServer(server) {
      server.middlewares.use('/version.json', (_req, res) => {
        res.setHeader('Content-Type', 'application/json')
        res.setHeader('Cache-Control', 'no-store')
        res.end(JSON.stringify({ buildId }))
      })
    },
  }
}

export default defineConfig(({ mode }) => {
  // Empty prefix: read every env var, including Vercel's
  // VERCEL_GIT_COMMIT_SHA (not VITE_-prefixed). No @types/node in
  // this project, so loadEnv is how the config reads the env.
  const env = loadEnv(mode, '.', '')
  const buildId = env.VERCEL_GIT_COMMIT_SHA ?? `build-${Date.now().toString(36)}`
  return {
    plugins: [react(), versionJsonPlugin(buildId)],
    define: {
      __BUILD_ID__: JSON.stringify(buildId),
    },
  }
})
