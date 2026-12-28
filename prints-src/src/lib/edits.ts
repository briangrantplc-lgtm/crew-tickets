import type { Entry } from './types'

/*
 * Editing numbers that are already saved at a pin. A saved number is changed in place, so the work stays on the day
 * and crew that first entered it. A number that wasn't there before becomes a new entry with today's date and crew.
 */

export type NumField = 'reading' | 'reading_out' | 'footage' | 'coil' | 'coil_in' | 'coil_out'
const MARKS: NumField[] = ['reading', 'reading_out', 'footage', 'coil', 'coil_in', 'coil_out']

const stamp = (e: Entry) => e.work_date + (e.created_at ?? '')
export const newestWith = (list: Entry[], has: (e: Entry) => boolean) =>
  list.reduce<Entry | null>((m, e) => (!e.deleted && has(e) && (!m || stamp(e) > stamp(m)) ? e : m), null)

/** Which cable at a pin an entry is for: a named cable, a drawn run, or just a size. */
export const cableGroup = (e: Entry) => e.cable_key ?? (e.run_id ? `run:${e.run_id}` : `size:${e.cable_size}`)
/** Feet typed by hand, with no tic marks. */
export const typedFeet = (e: Entry) => e.footage != null && e.reading == null && e.reading_out == null

/** Gathers the changes made in one box, so an entry touched twice is saved once. */
export class Edits {
  private changed = new Map<string, Entry>()
  now(e: Entry) { return this.changed.get(e.id) ?? e }
  set(e: Entry, patch: Partial<Entry>) { this.changed.set(e.id, { ...this.now(e), ...patch }) }

  /** Change a saved number, or clear it. Clearing goes through the older entries too, or an old number would come back. */
  number(list: Entry[], field: NumField, value: number | null, has: (e: Entry) => boolean = (e) => e[field] != null) {
    if (value !== null) { const e = newestWith(list, has); if (e) this.set(e, { [field]: value }); return }
    for (const e of list.filter(has)) {
      this.set(e, { [field]: null })
      const n = this.now(e)
      // Feet that came from the cleared mark must not be left behind as feet typed by hand.
      if ((field === 'reading' || field === 'reading_out') && n.reading == null && n.reading_out == null) this.set(e, { footage: null })
    }
  }

  /** After a tail's start or end mark changed: its length again, on whichever entry carries it. */
  tail(list: Entry[]) {
    const all = list.map((e) => this.now(e))
    const s = newestWith(all, (e) => e.reading != null), t = newestWith(all, (e) => e.reading_out != null)
    for (const e of [s, t]) if (e?.footage != null) this.set(e, { footage: s && t ? Math.abs(t.reading_out! - s.reading!) : null })
  }

  /** The entries to save, and the ones with nothing left in them to delete. */
  done(keepEmpty: (e: Entry) => boolean = () => false) {
    const all = [...this.changed.values()]
    const empty = (e: Entry) => MARKS.every((f) => e[f] == null) && !e.notes && !keepEmpty(e)
    return { save: all.filter((e) => !empty(e)), remove: all.filter(empty) }
  }
}
