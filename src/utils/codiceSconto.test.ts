import { describe, it, expect } from 'vitest'
import { codiceSconto } from './codiceSconto'

describe('codiceSconto', () => {
  it('ha il formato dei Codici Sconto', () => {
    for (let i = 0; i < 200; i++) expect(codiceSconto()).toMatch(/^DR7-[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}$/)
  })
  it('ripiego a tre blocchi', () => {
    expect(codiceSconto(3)).toMatch(/^DR7-[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}$/)
  })
})
