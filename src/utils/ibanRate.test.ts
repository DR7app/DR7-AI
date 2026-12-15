import { describe, it, expect } from 'vitest'
import { colonneIban, erroreIban, pianiSuConto, IBAN_VUOTO } from './ibanRate'

const OK = { ...IBAN_VUOTO, iban: 'it60 x054 2811 1010 0000 0123 456' }
const db = (r: unknown) => ({ from: () => ({ select: () => ({ in: async () => r }) }) }) as never

describe('IBAN delle rate', () => {
  it('controlla IBAN, BIC e titolare', () => {
    expect(erroreIban(OK)).toBeNull()
    expect(erroreIban(IBAN_VUOTO)).toBe('IBAN mancante')
    expect(erroreIban({ ...OK, iban: 'IT61X0542811101000000123456' })).toMatch(/non valido/)
    expect(erroreIban({ ...OK, bic: 'ABC' })).toMatch(/BIC/)
    expect(erroreIban({ ...OK, bic: 'bpmoit22xxx' })).toBeNull()
    expect(erroreIban({ ...OK, titolareCf: 'RSSMRA80A01B354X' })).toMatch(/titolare/)
  })
  it('salva senza spazi e vuoto = null', () => {
    expect(colonneIban(OK)).toEqual({ iban: 'IT60X0542811101000000123456', iban_bic: null, iban_titolare: null, iban_titolare_cf: null })
  })
  it('colonna assente = nessuno; altri errori si lanciano', async () => {
    expect((await pianiSuConto(db({ data: null, error: { code: '42703' } }), ['a'])).size).toBe(0)
    await expect(pianiSuConto(db({ data: null, error: { code: '500' } }), ['a'])).rejects.toBeTruthy()
    expect([...(await pianiSuConto(db({ data: [{ id: 'a', iban: 'IT1' }, { id: 'b', iban: null }], error: null }), ['a', 'b', null])).keys()]).toEqual(['a'])
  })
})
