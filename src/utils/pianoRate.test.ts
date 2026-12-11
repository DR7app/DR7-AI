import { describe, it, expect } from 'vitest'
import { calcolaPianoRate, normalizzaConfigRate, giorniTra, oggiRoma } from './pianoRate'

describe('calcolaPianoRate', () => {
  it('7.000 con acconto 1.000: 6.000 in rate da 1.500 il 7 del mese', () => {
    const r = calcolaPianoRate({ restoCents: 600000, rataCents: 150000, frequenza: 'mensile', giorno: 7, inizio: '2026-12-11' })
    expect(r).toEqual([
      { numero: 1, scadenza: '2027-01-07', importo_cents: 150000 },
      { numero: 2, scadenza: '2027-02-07', importo_cents: 150000 },
      { numero: 3, scadenza: '2027-03-07', importo_cents: 150000 },
      { numero: 4, scadenza: '2027-04-07', importo_cents: 150000 },
    ])
  })

  it("l'ultima rata prende il resto", () => {
    const r = calcolaPianoRate({ restoCents: 700000, rataCents: 150000, frequenza: 'mensile', giorno: 7, inizio: '2026-12-07' })
    expect(r).toHaveLength(5)
    expect(r[0].scadenza).toBe('2026-12-07')
    expect(r[4].importo_cents).toBe(100000)
    expect(r.reduce((s, x) => s + x.importo_cents, 0)).toBe(700000)
  })

  it('giorno 31 nei mesi corti = ultimo giorno del mese', () => {
    const r = calcolaPianoRate({ restoCents: 300, rataCents: 100, frequenza: 'mensile', giorno: 31, inizio: '2027-01-15' })
    expect(r.map(x => x.scadenza)).toEqual(['2027-01-31', '2027-02-28', '2027-03-31'])
  })

  it('ogni settimana il lunedi, a partire da un giovedi', () => {
    const r = calcolaPianoRate({ restoCents: 300, rataCents: 100, frequenza: 'settimanale', giorno: 1, inizio: '2026-12-10' })
    expect(r.map(x => x.scadenza)).toEqual(['2026-12-14', '2026-12-21', '2026-12-28'])
  })

  it('ogni 2 settimane, stesso giorno incluso', () => {
    const r = calcolaPianoRate({ restoCents: 200, rataCents: 100, frequenza: 'bisettimanale', giorno: 4, inizio: '2026-12-10' })
    expect(r.map(x => x.scadenza)).toEqual(['2026-12-10', '2026-12-24'])
  })

  it('dicembre -> gennaio cambia anno', () => {
    const r = calcolaPianoRate({ restoCents: 200, rataCents: 100, frequenza: 'mensile', giorno: 20, inizio: '2026-12-25' })
    expect(r.map(x => x.scadenza)).toEqual(['2027-01-20', '2027-02-20'])
  })

  it('due volte al mese: il 1 e il 15, partendo dal giorno dopo', () => {
    const r = calcolaPianoRate({ restoCents: 400, rataCents: 100, frequenza: 'due_volte_mese', giorno: 15, giorno2: 1, inizio: '2026-12-10' })
    expect(r.map(x => x.scadenza)).toEqual(['2026-12-15', '2027-01-01', '2027-01-15', '2027-02-01'])
  })

  it('due volte al mese: 15 e 31 a febbraio = 15 e 28', () => {
    const r = calcolaPianoRate({ restoCents: 200, rataCents: 100, frequenza: 'due_volte_mese', giorno: 15, giorno2: 31, inizio: '2027-02-01' })
    expect(r.map(x => x.scadenza)).toEqual(['2027-02-15', '2027-02-28'])
  })

  it('ogni giorno', () => {
    const r = calcolaPianoRate({ restoCents: 300, rataCents: 100, frequenza: 'giornaliero', giorno: 1, inizio: '2026-12-30' })
    expect(r.map(x => x.scadenza)).toEqual(['2026-12-30', '2026-12-31', '2027-01-01'])
  })

  it('importi non validi = nessuna rata', () => {
    expect(calcolaPianoRate({ restoCents: 0, rataCents: 100, frequenza: 'mensile', giorno: 1, inizio: '2026-12-01' })).toEqual([])
    expect(calcolaPianoRate({ restoCents: 100, rataCents: 0, frequenza: 'mensile', giorno: 1, inizio: '2026-12-01' })).toEqual([])
  })
})

describe('config e date', () => {
  it('config vuota = valori di partenza; valori fuori range scartati', () => {
    expect(normalizzaConfigRate(undefined)).toEqual({ attivo: true, ora_prelievo: 9, giorni_validita_link: 1, giorni_allarme: 3, max_rate: 36 })
    expect(normalizzaConfigRate({ attivo: false, ora_prelievo: 30, giorni_validita_link: 2 })).toMatchObject({ attivo: false, ora_prelievo: 9, giorni_validita_link: 2 })
  })
  it('giorniTra e oggiRoma', () => {
    expect(giorniTra('2026-12-07', '2026-12-11')).toBe(4)
    expect(giorniTra('2026-12-31', '2027-01-01')).toBe(1)
    expect(oggiRoma(new Date('2026-12-10T23:30:00Z'))).toBe('2026-12-11')
  })
})

import { calcolaPianoAGruppi } from './pianoRate'
describe('calcolaPianoAGruppi', () => {
  it('5 da 500 poi 4 da 280, mensile', () => {
    const r = calcolaPianoAGruppi({ gruppi: [{ n: 5, importoCents: 50000 }, { n: 4, importoCents: 28000 }], restoCents: 362000, frequenza: 'mensile', giorno: 1, inizio: '2027-01-01' })
    expect(r).toHaveLength(9)
    expect(r.slice(0, 5).every(x => x.importo_cents === 50000)).toBe(true)
    expect(r.slice(5).every(x => x.importo_cents === 28000)).toBe(true)
    expect(r[5].scadenza).toBe('2027-06-01')
  })
  it('ultimo gruppo senza numero copre il resto', () => {
    const r = calcolaPianoAGruppi({ gruppi: [{ n: 2, importoCents: 50000 }, { n: null, importoCents: 30000 }], restoCents: 170000, frequenza: 'mensile', giorno: 1, inizio: '2027-01-01' })
    expect(r.map(x => x.importo_cents)).toEqual([50000, 50000, 30000, 30000, 10000])
  })
  it('un solo gruppo senza numero = come calcolaPianoRate', () => {
    const a = calcolaPianoAGruppi({ gruppi: [{ n: null, importoCents: 30000 }], restoCents: 100000, frequenza: 'settimanale', giorno: 1, inizio: '2027-01-01' })
    expect(a.map(x => x.importo_cents)).toEqual([30000, 30000, 30000, 10000])
  })
})
