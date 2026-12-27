import { useCallback } from 'react'
import { useSynced } from './synced'
import type { Redline } from './types'

/** Live, shared redlines for one print. */
export function useRedlines(printId: string, me: { id: string; name: string }) {
  const { rows, save, remove, pending } = useSynced<Redline>('redlines', 'print_id', printId)

  const add = useCallback((r: Omit<Redline, 'id' | 'print_id' | 'author' | 'author_name'>) => {
    const row: Redline = { ...r, id: crypto.randomUUID(), print_id: printId, author: me.id, author_name: me.name }
    save(row)
    return row
  }, [printId, me.id, me.name, save])

  return { redlines: rows, add, remove, pending }
}
