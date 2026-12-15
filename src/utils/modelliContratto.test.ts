import { readFileSync } from 'node:fs'
import { PDFDocument } from 'pdf-lib'
import { describe, expect, it } from 'vitest'
import { erroreModelloNoleggio, erroreModelloRate, fileContrattoNoleggio } from './modelliContratto'

const leggi = (f: string) => PDFDocument.load(readFileSync(`netlify/functions/assets/${f}`))
const VENDITA = 'vendita-rate/modello-vendita.pdf'
const AUTORIZZAZIONE = 'mandato-rate/modello-sdd01-rev4.pdf'

describe('modelli caricati da Centralina Pro', () => {
  it('i modelli di base sono validi', async () => {
    expect(erroreModelloRate('vendita', await leggi(VENDITA))).toBeNull()
    expect(erroreModelloRate('autorizzazione', await leggi(AUTORIZZAZIONE))).toBeNull()
    expect(erroreModelloNoleggio(await leggi(VENDITA))).toBeNull()
  })
  it('i due modelli non si possono scambiare', async () => {
    expect(erroreModelloRate('vendita', await leggi(AUTORIZZAZIONE))).toMatch(/pagine/)
    expect(erroreModelloRate('autorizzazione', await leggi(VENDITA))).toMatch(/pagine/)
  })
  it('campi mancanti o spostati: rifiutato', async () => {
    const senza = await leggi(VENDITA)
    senza.getForm().getField('veicolo_targa').acroField.setPartialName('altro_nome')
    expect(erroreModelloRate('vendita', senza)).toMatch(/veicolo_targa/)
    const spostato = await leggi(AUTORIZZAZIONE)
    const w = spostato.getForm().getField('rate_totale').acroField.getWidgets()[0]
    w.setRectangle({ ...w.getRectangle(), y: w.getRectangle().y - 40 })
    expect(erroreModelloRate('autorizzazione', spostato)).toMatch(/rate_totale/)
  })
  it('PDF senza campi: rifiutato', async () => {
    const vuoto = await PDFDocument.create()
    vuoto.addPage()
    expect(erroreModelloNoleggio(vuoto)).toMatch(/campi/)
  })
  it('ogni business ha il suo file', () => {
    expect(['terra', 'mare', 'aria', 'soggiorni'].map(fileContrattoNoleggio))
      .toEqual(['master_contract.pdf', 'contract_mare.pdf', 'contract_aria.pdf', 'contract_soggiorni.pdf'])
  })
})
