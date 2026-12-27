import { useSyncExternalStore } from 'react'

/**
 * Moves an open app to the newest version without losing work. After a deploy the new version downloads in the
 * background and waits, so the open one keeps all its files and keeps working. It switches by itself when nothing
 * is open that could lose work; otherwise a bar offers the update.
 */
let ready = false        // a newer version is here
let applying = false
let reg: ServiceWorkerRegistration | undefined
const listeners = new Set<() => void>()
const LAST = 'last-auto-update'

function found() {
  if (!ready) { ready = true; listeners.forEach((l) => l()) }
  tryNow()
}

/** Nothing on screen that a reload would lose: no print, no open box, no upload, nothing typed. */
const idle = () => !document.querySelector('.viewer, .modal, [data-busy]')
  && ![...document.querySelectorAll('input, textarea')].some((i) => (i as HTMLInputElement).value)

function tryNow() {
  if (!ready || applying || !idle()) return
  // Once a minute at most, so a switch that doesn't take can't turn into a reload loop.
  if (Date.now() - Number(sessionStorage.getItem(LAST) ?? 0) < 60_000) return
  sessionStorage.setItem(LAST, String(Date.now()))
  applyUpdate()
}

export function applyUpdate() {
  if (applying) return
  applying = true
  if (!reg?.waiting) return location.reload()
  reg.waiting.postMessage({ type: 'SKIP_WAITING' })   // then controllerchange reloads
  setTimeout(() => location.reload(), 4000)
}

export function watchForUpdates() {
  if (!import.meta.env.PROD || !('serviceWorker' in navigator)) return
  const sw = navigator.serviceWorker
  if ('caches' in window) caches.open('update-aware').catch(() => {})   // read by sw-takeover.js
  // Another tab switched versions: this tab's files are gone, so it needs to reload too, when that is safe.
  sw.addEventListener('controllerchange', () => (applying ? location.reload() : found()))
  sw.register(`${import.meta.env.BASE_URL}sw.js`, { scope: import.meta.env.BASE_URL }).then((r) => {
    reg = r
    const check = () => { if (r.waiting && sw.controller) found() }
    const follow = () => r.installing?.addEventListener('statechange', check)
    check()
    follow()
    r.addEventListener('updatefound', follow)
    const look = () => { if (document.visibilityState === 'visible') r.update().catch(() => {}) }
    document.addEventListener('visibilitychange', look)
    setInterval(look, 15 * 60_000)
  }).catch(() => {})
  setInterval(tryNow, 5000)
}

/** Load a part of the app that comes in on first use. If a deploy has removed it, offer the update instead of failing cryptically. */
export async function loadPart<T>(load: () => Promise<T>): Promise<T> {
  try { return await load() } catch {
    if (!navigator.onLine) throw new Error("Couldn't load this part of the app. Check your signal and try again.")
    found()
    throw new Error('The app was updated since you opened it. Save anything you are typing, tap Update now, then try again.')
  }
}

export const useUpdateReady = () => useSyncExternalStore((l) => { listeners.add(l); return () => { listeners.delete(l) } }, () => ready)
