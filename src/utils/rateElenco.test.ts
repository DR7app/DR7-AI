import { describe, expect, it, vi } from 'vitest'
vi.mock('../supabaseClient', () => ({ supabase: {} }))
import { ordinaRate, rataDaIncassare, rataNelFiltro } from './rateElenco'

const oggi = '2026-12-15'
const r = (stato: any, scadenza: string, pagata_at: string | null = null, numero = 1) => ({ stato, scadenza, pagata_at, numero })

describe('rate: elenco', () => {
  it('in ritardo = scaduta prima di oggi e non pagata', () => {
    expect(rataNelFiltro(r('da_pagare', '2026-12-14'), 'ritardo', oggi)).toBe(true)
    expect(rataNelFiltro(r('pagata', '2026-12-14'), 'ritardo', oggi)).toBe(false)
    expect(rataNelFiltro(r('da_pagare', oggi), 'ritardo', oggi)).toBe(false)
  })
  it('oggi tiene anche le rate gia incassate', () => {
    expect(rataNelFiltro(r('pagata', oggi), 'oggi', oggi)).toBe(true)
  })
  it('da incassare: oggi e passate, mai future ne pagate', () => {
    expect(rataDaIncassare(r('da_pagare', oggi), oggi)).toBe(true)
    expect(rataDaIncassare(r('da_pagare', '2026-12-16'), oggi)).toBe(false)
    expect(rataDaIncassare(r('pagata', '2026-12-01'), oggi)).toBe(false)
  })
  it('ordine: da pagare dalla piu vecchia, poi pagate dalla piu recente', () => {
    const out = ordinaRate([
      r('pagata', '2026-11-01', '2026-11-01T09:00:00Z', 1), r('da_pagare', '2027-01-01', null, 4),
      r('pagata', '2026-12-01', '2026-12-01T09:00:00Z', 2), r('da_pagare', '2026-12-10', null, 3),
    ])
    expect(out.map(x => x.numero)).toEqual([3, 4, 2, 1])
  })
})
