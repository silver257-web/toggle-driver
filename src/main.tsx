import React from 'react'
import ReactDOM from 'react-dom/client'
import App from './App.tsx'
import './styles/index.css'
import './styles/portal.css'
import './styles/admin-mobile-nav.css'
import { checkSupabaseConnection } from './lib/supabase'

// Stage 2: prove the Supabase client initialises in development. This is a
// harmless auth session read — no table data, nothing created. It only
// runs in dev mode and only logs to the console.
if (import.meta.env.DEV) {
  checkSupabaseConnection().then((result) => {
    console.info('[Supabase]', result.message)
  })
}

// With route-level code splitting, a tab left open across a deploy
// can ask for a page chunk that no longer exists. Reload once to
// pick up the fresh index (guarded so a genuinely missing chunk
// cannot loop).
window.addEventListener('vite:preloadError', () => {
  const key = 'toggle-chunk-reload'
  const last = Number(sessionStorage.getItem(key) ?? 0)
  if (Date.now() - last > 60000) {
    sessionStorage.setItem(key, String(Date.now()))
    window.location.reload()
  }
})

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
)
