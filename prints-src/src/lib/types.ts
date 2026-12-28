/** A LineworX project. */
export type Job = { id: string; company_id: string; number: string; name: string | null; city: string | null; active: boolean }
export type Print = { id: string; project_id: string; file_name: string; storage_path: string; page_count: number | null; created_at: string }

export type MarkKind = 'pen' | 'line' | 'arrow' | 'cloud' | 'strike' | 'text'
export type Tool = 'pan' | MarkKind | 'pole' | 'terminal' | 'splice' | 'run' | 'teach'
export type Pt = [number, number]

export type RedlineData =
  | { points: Pt[] } // pen
  | { a: Pt; b: Pt } // line, arrow, strike, cloud (b = opposite corner)
  | { at: Pt; text: string; size: number } // text

export type Redline = {
  id: string
  print_id: string
  page: number
  kind: MarkKind
  color: string
  data: RedlineData
  author?: string
  author_name?: string | null
  created_at?: string
  deleted?: boolean
}

export type LocKind = 'pole' | 'terminal' | 'splice' | 'other'

export type Symbol = {
  id: string; company_id: string; name: string; kind: LocKind
  w: number; h: number; scale: number; mask: string; preview: string | null
  deleted?: boolean
}

export type Loc = {
  id: string; print_id: string; page: number; kind: LocKind; label: string | null
  x: number; y: number; source: 'manual' | 'found'; symbol_id: string | null
  callout?: Callout | null
  deleted?: boolean
}

/** Placement of a pin's yellow callout box (offset from the pin) and any hand-typed text. */
export type Offset = { dx: number; dy: number }
export type Callout = Offset & {
  text?: string | null
  coil?: Offset | null    // slack coil IN/OUT box
  tails?: Offset | null   // splice: box listing the terminal tails that end here
  ends_at?: string | null // terminal: the splice pin its tail runs back to
  term_type?: TermType | null // terminal: primary or secondary (different pay rates)
}
export type TermType = 'primary' | 'secondary'
export const TERM_TYPE_NAME: Record<TermType, string> = { primary: 'Primary', secondary: 'Secondary' }

export type RunPoint = { x: number; y: number; loc?: string }
export type Run = {
  id: string; print_id: string; page: number; cable_size: string; label: string | null
  points: RunPoint[]; spans: (number | null)[]; planned_ft: number | null
  deleted?: boolean
}

export type Entry = {
  id: string; print_id: string; location_id: string | null; run_id: string | null; page: number
  work_date: string; crew_name: string | null; cable_size: string | null
  footage: number | null; coil: number | null; notes: string | null
  reading?: number | null; reading_out?: number | null   // sequential marks (splice: P. and T.)
  coil_in?: number | null; coil_out?: number | null       // slack coil IN / OUT marks
  cable_key?: string | null  // which cable at a splice, when several share a size
  author?: string; author_name?: string | null; created_at?: string
  deleted?: boolean
}

export type ChangeType = 'footage' | 'pole' | 'splice' | 'terminal' | 'cable' | 'note' | 'other'
export type Change = {
  id: string; print_id: string; redline_id: string | null; page: number
  change_type: ChangeType; item: string | null; planned: string | null; as_built: string | null; comment: string | null
  author?: string; author_name?: string | null; created_at?: string
  deleted?: boolean
}
