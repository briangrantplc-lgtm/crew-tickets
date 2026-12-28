/**
 * Saved copies of a print's rows, for opening it with no signal. They live in IndexedDB because the small storage
 * every page here shares (localStorage) also holds tickets waiting to send, and must not fill up.
 */
const db = new Promise<IDBDatabase>((ok, no) => {
  const r = indexedDB.open('lineworx-prints', 1)
  r.onupgradeneeded = () => r.result.createObjectStore('rows')
  r.onsuccess = () => ok(r.result)
  r.onerror = () => no(r.error)
})
db.catch(() => {})

export async function readCopy<T>(key: string): Promise<T | undefined> {
  try {
    const d = await db
    return await new Promise((ok, no) => { const r = d.transaction('rows').objectStore('rows').get(key); r.onsuccess = () => ok(r.result as T); r.onerror = () => no(r.error) })
  } catch { return undefined }
}
export async function keepCopy(key: string, value: unknown) {
  try { (await db).transaction('rows', 'readwrite').objectStore('rows').put(value, key) } catch { /* no room: it just won't open offline */ }
}
