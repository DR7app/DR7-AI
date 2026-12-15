import { describe, expect, it } from 'vitest'
import { rateNonScadute, residuoDovuto } from './rateNonScadute'

const finto = (risposta: unknown) => {
  const q: any = {}
  for (const m of ['from', 'select', 'in', 'eq', 'gt', 'order']) q[m] = () => q
  q.range = async () => risposta
  return q
}
describe('sollecito e rate', () => {
  it('chiede solo la rata scaduta', async () => {
    const m = await rateNonScadute(finto({ data: [{ booking_id: 'a', importo_cents: 300000 }, { booking_id: 'a', importo_cents: 250000 }], error: null }), ['a'], '2026-12-15')
    expect(residuoDovuto(600000, m.get('a'))).toBe(50000)
  })
  it('senza rate il residuo non cambia', () => expect(residuoDovuto(600000)).toBe(600000))
  it('niente di scaduto = zero', () => expect(residuoDovuto(500, 900)).toBe(0))
  it('lettura fallita = errore, non importo pieno', async () => {
    await expect(rateNonScadute(finto({ data: null, error: { message: 'x' } }), ['a'], '2026-12-15')).rejects.toThrow()
  })
})
