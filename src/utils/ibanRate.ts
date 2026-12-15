/**
 * PAGAMENTO A RATE su IBAN (15/12/2026, direzione): addebito diretto SEPA sul
 * conto del cliente, parte A del Mod. SDD-01. Il piano con `iban` compilato e'
 * su conto: niente carta Nexi e niente link, l'addebito lo dispone la banca e
 * lo staff segna la rata incassata.
 */
import type { SupabaseClient } from '@supabase/supabase-js'
import { normalizeIban, validateIban } from './ibanValidation'

export interface DatiIban {
  iban: string
  bic: string
  /** Solo se il conto non e' del cliente. */
  titolare: string
  titolareCf: string
}

export const IBAN_VUOTO: DatiIban = { iban: '', bic: '', titolare: '', titolareCf: '' }

/** Motivo per cui i dati non vanno bene; null = a posto. */
export function erroreIban(d: DatiIban): string | null {
  const c = validateIban(d.iban)
  if (!c.valid) return c.error || 'IBAN non valido'
  const bic = normalizeIban(d.bic)
  if (bic && !/^[A-Z]{6}[A-Z0-9]{2}([A-Z0-9]{3})?$/.test(bic)) return 'BIC non valido: 8 o 11 caratteri'
  if (d.titolareCf.trim() && !d.titolare.trim()) return 'Manca il nome del titolare del conto'
  return null
}

export function colonneIban(d: DatiIban) {
  return {
    iban: normalizeIban(d.iban),
    iban_bic: normalizeIban(d.bic) || null,
    iban_titolare: d.titolare.trim() || null,
    iban_titolare_cf: normalizeIban(d.titolareCf) || null,
  }
}

/** Colonna non ancora creata (migrazione 20261215_rate_iban). */
export const colonnaAssente = (e: { code?: string } | null | undefined) => e?.code === '42703' || e?.code === 'PGRST204'

/**
 * Fra i piani indicati, quelli su conto: id -> IBAN. Migrazione non eseguita =
 * nessun piano su conto puo' esistere. Ogni altro errore si lancia: chi
 * addebita non deve mai scambiare un piano su conto per uno su carta.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function pianiSuConto(db: SupabaseClient<any, any, any>, pianiIds: (string | null | undefined)[]): Promise<Map<string, string>> {
  const ids = [...new Set(pianiIds.filter((x): x is string => !!x))]
  const trovati = new Map<string, string>()
  for (let i = 0; i < ids.length; i += 100) {
    const { data, error } = await db.from('booking_rate_piani').select('id, iban').in('id', ids.slice(i, i + 100))
    if (colonnaAssente(error)) return new Map()
    if (error) throw error
    for (const p of data || []) if (p.iban) trovati.set(p.id, p.iban)
  }
  return trovati
}
