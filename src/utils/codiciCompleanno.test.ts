import { describe, expect, it } from 'vitest'
import { COMPLEANNO_BASE, codiciCompleannoDaConfig, importoTesto, righeCodiciCompleanno, variabiliImportiCompleanno } from './codiciCompleanno'

describe('codiciCompleanno', () => {
  it('senza chiave in Centralina restano i valori di sempre', () => {
    expect(codiciCompleannoDaConfig(null)).toEqual(COMPLEANNO_BASE)
    expect(codiciCompleannoDaConfig({ compleanno_codici: { supercar_importo: 'abc', lavaggio_importo: -5 } })).toEqual(COMPLEANNO_BASE)
  })

  it('legge gli importi decisi in Centralina', () => {
    const c = codiciCompleannoDaConfig({ compleanno_codici: { supercar_importo: 150, supercar_spesa_min: '500', lavaggio_importo: '12,5', lavaggio_spesa_min: 0, validita_giorni: 45 } })
    expect(c).toEqual({ supercar_importo: 150, supercar_spesa_min: 500, lavaggio_importo: 12.5, lavaggio_spesa_min: 0, validita_giorni: 45 })
    expect(variabiliImportiCompleanno(c).importo_lavaggio).toBe('12,50')
    expect(variabiliImportiCompleanno(c).importo_supercar).toBe('150')
    expect(importoTesto(10)).toBe('10')
  })

  it('le righe dei codici usano importi e validita', () => {
    const c = { ...COMPLEANNO_BASE, supercar_importo: 120, validita_giorni: 10 }
    const [s, l] = righeCodiciCompleanno(c, '11111111', '22222222', 'Mario', new Date('2026-12-18T10:00:00Z'))
    expect(s.value_amount).toBe(120)
    expect(s.scope).toEqual(['supercar'])
    expect(l.value_amount).toBe(10)
    expect(l.minimum_spend).toBe(40)
    expect(s.usage_conditions).toContain('10 giorni')
    expect(new Date(s.valid_until).getDate()).toBe(28)
  })
})
