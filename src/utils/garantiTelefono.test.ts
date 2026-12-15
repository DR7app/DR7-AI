import { describe, expect, it } from 'vitest'
import { garantiSenzaTelefono } from './garantiTelefono'

describe('telefono del garante obbligatorio', () => {
  it('garante dal libretto senza numero: una sola richiesta per tutti e due i campi', () => {
    expect(garantiSenzaTelefono({
      garante_count: 1, garante_1_nome_cognome: 'Mario Rossi', garante_1_telefono: '',
      cauzione_auto: true, cauzione_proprietario_tipo: 'diverso', garante_nome: 'MARIO', garante_cognome: 'ROSSI', garante_phone: '',
    })).toEqual([{ nome: 'Mario Rossi', campi: ['garante_1_telefono', 'garante_phone'] }])
  })
  it('numero presente, nessun garante o garante tolto: niente da chiedere', () => {
    expect(garantiSenzaTelefono({ garante_count: 1, garante_1_nome_cognome: 'Mario Rossi', garante_1_telefono: '+39 333 1234567' })).toEqual([])
    expect(garantiSenzaTelefono({ garante_count: 0, garante_1_nome_cognome: 'Mario Rossi' })).toEqual([])
    expect(garantiSenzaTelefono({ garante_count: 0, cauzione_auto: true, cauzione_proprietario_tipo: 'guidatore', garante_nome: 'X' })).toEqual([])
  })
  it('numero troppo corto non vale', () => {
    expect(garantiSenzaTelefono({ garante_count: 2, garante_1_nome_cognome: 'A B', garante_1_telefono: '3331234567', garante_2_nome_cognome: 'C D', garante_2_telefono: '+39' }))
      .toEqual([{ nome: 'C D', campi: ['garante_2_telefono'] }])
  })
})
