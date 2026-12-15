import { describe, it, expect } from 'vitest'
import { intestatarioEIlCliente, normalizzaLibretto, postoGarante, proprietarioNelGarante, senzaGarante } from './libretto'

describe('libretto del veicolo in cauzione', () => {
  it('ripulisce targa, anno, CF; il resto illeggibile resta vuoto', () => {
    const d = normalizzaLibretto({ targa: 'ab 123-cd', marca: 'AUDI', modello: ' A3  Sportback ', prima_immatricolazione: '2022-03-15', codice_fiscale: 'rssmra80a01b354x', cap: '091', data_nascita: '01/01/1980', provincia: 'ca' })
    expect(d).toMatchObject({ targa: 'AB123CD', marca: 'AUDI', modello: 'A3 Sportback', anno: '2022' })
    expect(d.intestatario).toMatchObject({ codiceFiscale: 'RSSMRA80A01B354X', cap: '', dataNascita: '', provincia: 'CA', nome: '' })
    expect(normalizzaLibretto(null).targa).toBe('')
    expect(normalizzaLibretto({ telaio: 'wauzzz8v5 ka123456' }).telaio).toBe('WAUZZZ8V5KA123456')
    expect(normalizzaLibretto({ telaio: 'WAU123' }).telaio).toBe('')
  })
  it('intestatario = cliente: prima il CF, poi il nome in qualunque ordine', () => {
    const i = normalizzaLibretto({ nome: 'MARIO', cognome: 'ROSSI', codice_fiscale: 'RSSMRA80A01B354X' }).intestatario
    expect(intestatarioEIlCliente(i, { full_name: 'Rossi Mario' })).toBe(true)
    expect(intestatarioEIlCliente(i, { full_name: 'Mario Rossi', codice_fiscale: 'RSSMRA90A01B354X' })).toBe(false)
    expect(intestatarioEIlCliente(i, { full_name: 'Anna Bianchi' })).toBe(false)
    expect(intestatarioEIlCliente(i, null)).toBeNull()
    expect(intestatarioEIlCliente(normalizzaLibretto({}).intestatario, { full_name: 'Mario Rossi' })).toBeNull()
  })
})

describe('proprietario del veicolo = garante del contratto', () => {
  const base = { garante_count: 1, garante_nome: 'Anna', garante_cognome: 'Bianchi', garante_phone: '333' }
  it('persona nuova: riscrive tutto, niente dati di un altro', () => {
    const p = proprietarioNelGarante({ ...base, garante_1_nome_cognome: 'Luca Verdi', garante_1_codice_fiscale: 'VRD' }, 1)
    expect(p).toEqual({ garante_1_nome_cognome: 'Anna Bianchi', garante_1_codice_fiscale: '', garante_1_telefono: '333' })
  })
  it('stessa persona: i vuoti non cancellano; niente differenze = null', () => {
    const f = { ...base, garante_1_nome_cognome: 'Bianchi Anna', garante_1_codice_fiscale: 'BNC' }
    expect(proprietarioNelGarante(f, 1)).toEqual({ garante_1_telefono: '333' })
    expect(proprietarioNelGarante({ ...f, garante_1_telefono: '333' }, 1)).toBeNull()
    expect(postoGarante(f, 'ANNA BIANCHI')).toBe(1)
    expect(postoGarante(f, 'Luca Verdi')).toBeNull()
  })
  it('togliere il primo fa scalare gli altri', () => {
    expect(senzaGarante({ garante_count: 2, garante_1_nome_cognome: 'A', garante_2_nome_cognome: 'B', garante_3_nome_cognome: '' }, 1))
      .toMatchObject({ garante_count: 1, garante_1_nome_cognome: 'B', garante_2_nome_cognome: '' })
  })
})
