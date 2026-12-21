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

describe('codiciCompleanno come il Codice Sconto (21/12/2026)', () => {
  it('servizi, percentuale, monouso, messaggio e condizioni passano nelle righe', () => {
    const c = codiciCompleannoDaConfig({ compleanno_codici: {
      supercar_importo: 15, supercar_tipo: 'percentage', supercar_scope: ['noleggio', 'cat:exotic'],
      supercar_monouso: false, supercar_condizioni: 'Valido {validita_giorni} giorni, {nome}',
      lavaggio_messaggio: 'Auguri {nome}',
    } })
    const [s, l] = righeCodiciCompleanno(c, '11111111', '22222222', 'Mario', new Date('2026-12-18T10:00:00Z'))
    expect(s.value_type).toBe('percentage')
    expect(s.value_amount).toBe(15)
    expect(s.scope).toEqual(['noleggio', 'cat:exotic'])
    expect(s.single_use).toBe(false)
    expect(s.usage_conditions).toBe('Valido 30 giorni, Mario')
    expect(l.value_type).toBe('fixed')
    expect(l.scope).toEqual(['lavaggi'])
    expect(l.message).toBe('Auguri Mario')
    expect(variabiliImportiCompleanno(c).sconto_supercar).toBe('15%')
    expect(variabiliImportiCompleanno(c).sconto_lavaggio).toBe('10 €')
  })
  it('percentuale oltre 100 si ferma a 100', () => {
    const c = codiciCompleannoDaConfig({ compleanno_codici: { supercar_importo: 150, supercar_tipo: 'percentage' } })
    expect(c.supercar_importo).toBe(100)
  })
})
