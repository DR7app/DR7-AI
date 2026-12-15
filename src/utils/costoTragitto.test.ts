import { describe, expect, it } from 'vitest'
import { costoTragitto, eCostoCalcolato, ricalcolaCosto, tariffaSalvata } from './costoTragitto'

describe('costo consegna/ritiro', () => {
  it('km × tariffa', () => {
    expect(costoTragitto(10, 3)).toBe(30)
    expect(costoTragitto(10, null)).toBe(0)
    expect(costoTragitto(0, 3)).toBe(0)
  })
  it('da Exotic (6) a Supercar (3): 60 diventa 30', () => {
    expect(ricalcolaCosto('60', 10, 6, 3)).toBe('30.00')
    expect(ricalcolaCosto('60.00', 10, 6, 3)).toBe('30.00')
  })
  it('non tocca un prezzo scritto a mano', () => {
    expect(ricalcolaCosto('50', 10, 6, 3)).toBeNull()
    expect(ricalcolaCosto('0', 10, 6, 3)).toBeNull()
    expect(ricalcolaCosto('60', 10, null, 3)).toBeNull()
  })
  it('senza tariffa nuova o con la stessa non cambia', () => {
    expect(ricalcolaCosto('60', 10, 6, null)).toBeNull()
    expect(ricalcolaCosto('60', 10, 6, 6)).toBeNull()
  })
  it('preventivi vecchi: la tariffa si ricava solo se e\' della Centralina', () => {
    const t = { supercars: 6, aziendali: 3, urban: 4.5 }
    expect(tariffaSalvata(undefined, 60, 10, t)).toBe(6)
    expect(tariffaSalvata(undefined, 50, 10, t)).toBeNull()
    expect(tariffaSalvata(4, 50, 10, t)).toBe(4)
    expect(eCostoCalcolato('', 0, 3)).toBe(false)
  })
})
