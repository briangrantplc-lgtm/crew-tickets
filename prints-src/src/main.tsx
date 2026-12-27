import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { createClient } from '@supabase/supabase-js'
import * as pdfjs from 'pdfjs-dist'
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url'
import './index.css'
import App from './App.tsx'
import UpdateBar from './components/UpdateBar.tsx'
import { setSupabase } from './lib/supabase.ts'
import { watchForUpdates } from './lib/update.ts'

pdfjs.GlobalWorkerOptions.workerSrc = workerUrl

// ../config.js, the same settings LineworX uses. Same database and same web address, so the sign-in is shared.
const cfg = (window as unknown as { APP_CONFIG: { SUPABASE_URL: string; SUPABASE_ANON_KEY: string } }).APP_CONFIG
setSupabase(createClient(cfg.SUPABASE_URL, cfg.SUPABASE_ANON_KEY, { auth: { persistSession: true, autoRefreshToken: true } }))

watchForUpdates()

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
    <UpdateBar />
  </StrictMode>,
)
