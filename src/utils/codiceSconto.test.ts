import { describe, it, expect } from 'vitest'
import { codiceSconto } from './codiceSconto'

// 21/12/2026 (direzione): tutti i codici solo cifre, niente trattini.
describe('codiceSconto', () => {
  it('8 cifre, la prima mai zero', () => {
    for (let i = 0; i < 200; i++) expect(codiceSconto()).toMatch(/^[1-9]\d{7}$/)
  })
  it('ripiego anti-doppione: 10 cifre', () => {
    expect(codiceSconto(true)).toMatch(/^[1-9]\d{9}$/)
  })
})
