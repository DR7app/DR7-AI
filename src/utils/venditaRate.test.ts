import { describe, expect, it } from 'vitest'
import { calcolaPianoAGruppi } from './pianoRate'
import { erroreVendita, serieRate, venditaNonPossibile, type DatiVendita } from './venditaRate'

const piano = (o: Partial<Parameters<typeof calcolaPianoAGruppi>[0]>) => calcolaPianoAGruppi({
  gruppi: [{ n: 4, importoCents: 50000 }], restoCents: 200000, frequenza: 'mensile', giorno: 7, inizio: '2027-01-01', ...o })

describe('serie della Scheda economica', () => {
  it('mensile = una serie; gruppi = una serie ciascuno', () => {
    expect(serieRate(piano({}), [7])).toEqual([{ n: 4, importoCents: 50000, giorno: 7, dal: '2027-01-07', al: '2027-04-07' }])
    expect(serieRate(piano({ gruppi: [{ n: 5, importoCents: 50000 }, { n: 4, importoCents: 28000 }] }), [7])?.map(s => [s.n, s.importoCents, s.dal, s.al]))
      .toEqual([[5, 50000, '2027-01-07', '2027-05-07'], [4, 28000, '2027-06-07', '2027-09-07']])
  })
  it('il 31: i mesi corti restano nella stessa serie', () => {
    expect(serieRate(piano({ giorno: 31 }), [31])).toEqual([{ n: 4, importoCents: 50000, giorno: 31, dal: '2027-01-31', al: '2027-04-30' }])
    expect(serieRate(piano({ giorno: 30, inizio: '2027-02-01' }), [30])).toMatchObject([{ n: 4, giorno: 30 }])
  })
  it('due volte al mese = due serie; settimanale non ci sta', () => {
    const due = piano({ gruppi: [{ n: 6, importoCents: 50000 }], frequenza: 'due_volte_mese', giorno: 1, giorno2: 15 })
    expect(serieRate(due, [1, 15])?.map(s => [s.n, s.giorno])).toEqual([[3, 1], [3, 15]])
    const sett = piano({ gruppi: [{ n: 12, importoCents: 10000 }], frequenza: 'settimanale', giorno: 1 })
    expect(serieRate(sett)).toBeNull()
    expect(venditaNonPossibile({ conIban: false, rate: sett, giorni: [] })).toContain('mensili')
    expect(venditaNonPossibile({ conIban: true, rate: due, giorni: [1, 15] })).toContain('IBAN')
    expect(venditaNonPossibile({ conIban: false, rate: due, giorni: [1, 15] })).toBeNull()
  })
})

describe('dati da completare prima del Salva', () => {
  const d: DatiVendita = { telaio: 'WAUZZZ8V5KA123456', immatricolazione: '2022-03-15', km: '45000', anticipoCents: 100000, anticipoData: '2026-12-15', riscattoCents: 300000, riscattoData: '2027-05-07' }
  it('completa = nessun errore; anticipo + rate + riscatto = totale', () => {
    expect(erroreVendita(d, piano({}), 500000)).toBeNull()
    expect(erroreVendita(d, piano({}), 500001)).toContain('totale')
  })
  it('telaio, km, date', () => {
    expect(erroreVendita({ ...d, telaio: 'X' }, piano({}), 500000)).toContain('telaio')
    expect(erroreVendita({ ...d, km: '' }, piano({}), 500000)).toContain('km')
    expect(erroreVendita({ ...d, immatricolazione: '' }, piano({}), 500000)).toContain('immatricolazione')
    expect(erroreVendita({ ...d, riscattoData: '2027-04-07' }, piano({}), 500000)).toContain('dopo')
    expect(erroreVendita({ ...d, riscattoCents: 0, riscattoData: '' }, piano({}), 200000)).toBeNull()
  })
})
