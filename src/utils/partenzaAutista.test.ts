import { describe, expect, it, vi } from 'vitest'

const trovati = vi.hoisted(() => ({ luoghi: [] as unknown[] }))
vi.mock('./luoghiDR7', () => ({
  cercaLuoghi: async () => trovati.luoghi,
  risolviLuogo: async (l: unknown) => l,
}))
vi.mock('./itinerario', () => ({ calcolaTratte: async () => [{ km: 3.1, minuti: 9, stimato: false }] }))

import { minutiDallaSede, oraPartenza, vociConsegnaRitiro } from './partenzaAutista'

describe('minutiDallaSede', () => {
  it('minuti del tragitto, null se l\'indirizzo non si trova', async () => {
    trovati.luoghi = [{ id: 'x', nome: 'Vico Logudoro 1', indirizzo: 'Cagliari', lat: 39.23, lon: 9.11 }]
    expect(await minutiDallaSede('Vico Logudoro 1, Cagliari 09127 CA')).toBe(9)
    trovati.luoghi = []
    expect(await minutiDallaSede('indirizzo inesistente')).toBeNull()
    expect(await minutiDallaSede(', ')).toBeNull()
  })
})

describe('oraPartenza', () => {
  it('toglie tragitto e margine, arrotonda ai 5 minuti', () => {
    expect(oraPartenza('09:00', 6)).toBe('08:40')
    expect(oraPartenza('18:00', 22)).toBe('17:25')
    expect(oraPartenza('00:10', 30)).toBe('23:30 del giorno prima')
    expect(oraPartenza('', 10)).toBeNull()
  })
})

describe('vociConsegnaRitiro', () => {
  const tpl = [
    '• Data partenza: 18/12/2026',
    '• Ora partenza: 09:00',
    '• Luogo partenza: Vico Logudoro 1, Cagliari',
    '• Indirizzo partenza: ',
    '• Data riconsegna o arrivo: 20/12/2026',
    '• Ora riconsegna o arrivo: 18:00',
    '• Luogo riconsegna o arrivo: Via dei Trasvolatori, Elmas',
  ].join('\n')
  it('consegna e ritiro, con la partenza dalla sede', () => {
    expect(vociConsegnaRitiro(tpl, { consegna: '08:40', ritiro: '17:25' })).toBe([
      '• Data consegna: 18/12/2026',
      '• Partenza dalla sede: 08:40',
      '• Ora consegna: 09:00',
      '• Luogo consegna: Vico Logudoro 1, Cagliari',
      '• Indirizzo consegna: ',
      '• Data ritiro: 20/12/2026',
      '• Partenza dalla sede: 17:25',
      '• Ora ritiro: 18:00',
      '• Luogo ritiro: Via dei Trasvolatori, Elmas',
    ].join('\n'))
  })
  it('tratta non assegnata (ora vuota): nessuna partenza', () => {
    const r = vociConsegnaRitiro('- Ora partenza: \n- Ora riconsegna o arrivo: 18:00', { consegna: '08:40', ritiro: null })
    expect(r).toBe('- Ora consegna: \n- Ora ritiro: 18:00')
  })
})
