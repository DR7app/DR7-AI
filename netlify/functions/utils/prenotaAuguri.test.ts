import { describe, it, expect } from 'vitest'
import type { SupabaseClient } from '@supabase/supabase-js'
import { prenotaAuguri, liberaAuguri, chiavePersona } from './prenotaAuguri'

type Riga = { id: string; customer_id: string; year: number }
function dbFinto(conIndice: boolean, rotto = false) {
  const righe: Riga[] = []
  const attesa = () => new Promise(r => setTimeout(r, 1))
  const db = {
    from: () => ({
      insert: (r: Omit<Riga, 'id'>) => ({ select: () => ({ single: async () => {
        await attesa()
        if (rotto) return { data: null, error: { code: '42501', message: 'negato' } }
        if (conIndice && righe.some(x => x.customer_id === r.customer_id && x.year === r.year)) return { data: null, error: { code: '23505', message: 'dup' } }
        const id = String(righe.length + 1)
        righe.push({ ...r, id })
        return { data: { id }, error: null }
      } }) }),
      select: () => {
        const f: Record<string, unknown> = {}
        const q = {
          eq: (k: string, v: unknown) => { f[k] = v; return q },
          order: () => q,
          then: (ok: (v: unknown) => void) => attesa().then(() => ok({ data: righe.filter(r => r.customer_id === f.customer_id && r.year === f.year), error: null })),
        }
        return q
      },
      delete: () => ({ eq: async (_: string, id: string) => { righe.splice(righe.findIndex(r => r.id === id), 1); return { error: null } } }),
    }),
  }
  return { db: db as unknown as SupabaseClient, righe }
}

describe('prenotaAuguri', () => {
  for (const indice of [true, false]) {
    it(`due giri insieme: uno solo spedisce (indice unico: ${indice})`, async () => {
      const { db, righe } = dbFinto(indice)
      const esiti = await Promise.all([prenotaAuguri(db, 'a', 2026), prenotaAuguri(db, 'a', 2026)])
      expect(esiti.map(e => e.esito).sort()).toEqual(['gia_inviato', 'presa'])
      expect(righe).toHaveLength(1)
    })
  }
  it('se la riga non si scrive, non si spedisce', async () => {
    expect((await prenotaAuguri(dbFinto(true, true).db, 'a', 2026)).esito).toBe('errore')
  })
  it('liberata, si puo\' riprendere', async () => {
    const { db } = dbFinto(true)
    const p = await prenotaAuguri(db, 'a', 2026)
    if (p.esito === 'presa') await liberaAuguri(db, p.id)
    expect((await prenotaAuguri(db, 'a', 2026)).esito).toBe('presa')
  })
  it('doppia scheda riconosciuta, telefono condiviso no', () => {
    const d = new Date(1990, 11, 16)
    const a = chiavePersona({ nome: 'Mario', cognome: 'Rossi', telefono: '+39 333 1112222' }, d)
    expect(chiavePersona({ nome: 'ROSSI', cognome: 'Mario ', telefono: '3331112222' }, d)).toBe(a)
    expect(chiavePersona({ nome: 'Luca', cognome: 'Rossi', telefono: '3331112222' }, d)).not.toBe(a)
  })
})
