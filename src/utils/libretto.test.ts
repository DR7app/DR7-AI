import { describe, it, expect } from 'vitest'
import { intestatarioEIlCliente, normalizzaLibretto } from './libretto'

describe('libretto del veicolo in cauzione', () => {
  it('ripulisce targa, anno, CF; il resto illeggibile resta vuoto', () => {
    const d = normalizzaLibretto({ targa: 'ab 123-cd', marca: 'AUDI', modello: ' A3  Sportback ', prima_immatricolazione: '2022-03-15', codice_fiscale: 'rssmra80a01b354x', cap: '091', data_nascita: '01/01/1980', provincia: 'ca' })
    expect(d).toMatchObject({ targa: 'AB123CD', marca: 'AUDI', modello: 'A3 Sportback', anno: '2022' })
    expect(d.intestatario).toMatchObject({ codiceFiscale: 'RSSMRA80A01B354X', cap: '', dataNascita: '', provincia: 'CA', nome: '' })
    expect(normalizzaLibretto(null).targa).toBe('')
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
