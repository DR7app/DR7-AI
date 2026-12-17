import { describe, expect, it } from 'vitest'
import { codiceNumerico } from './codiceNumerico'

describe('codiceNumerico', () => {
  it('solo cifre, lunghezza giusta, mai zero davanti', () => {
    for (let i = 0; i < 500; i++) {
      const c = codiceNumerico()
      expect(c).toMatch(/^[1-9]\d{7}$/)
    }
    expect(codiceNumerico(12)).toMatch(/^[1-9]\d{11}$/)
  })
})
