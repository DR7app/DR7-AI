import { describe, it, expect } from 'vitest'
import { dataRata, calendarioRate, testoAccontoRicorrente } from './accontiRicorrenti'

describe('acconti ricorrenti: calendario', () => {
  it('mensile dal 31: fine mese, poi torna al 31', () => {
    expect(calendarioRate('2027-01-31', 'mensile', 4)).toEqual(['2027-01-31', '2027-02-28', '2027-03-31', '2027-04-30'])
  })
  it('mensile attraversa l\'anno', () => {
    expect(dataRata('2026-11-15', 'mensile', 3)).toBe('2027-01-15')
  })
  it('settimanale e ogni 2 settimane', () => {
    expect(calendarioRate('2026-12-28', 'settimanale', 3)).toEqual(['2026-12-28', '2027-01-04', '2027-01-11'])
    expect(dataRata('2026-12-28', 'bisettimanale', 2)).toBe('2027-01-11')
  })
  it('annuale dal 29 febbraio', () => {
    expect(dataRata('2028-02-29', 'annuale', 2)).toBe('2029-02-28')
  })
  it('messaggio con le variabili', () => {
    expect(testoAccontoRicorrente('{nome}: rata {rata}/{totale_rate} di {causale}, {importo} euro, restano {restano}', {
      nome: 'Rebecca', importoCents: 10050, rata: 3, totaleRate: 12, causale: 'Telefono',
    })).toBe('Rebecca: rata 3/12 di Telefono, 100,50 euro, restano 9')
  })
})
