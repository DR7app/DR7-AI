import { describe, expect, it } from 'vitest'
import { PDFDocument, StandardFonts } from 'pdf-lib'
import { aCapo, campi2026, eModello2026, leggiPostiFirma, noteContratto, postiFirma, ruoloFirmatario, ruoloProprietario, scriviNote, segnaPostiFirma, socioVandalici } from './contratto2026'

const base = { azienda: false, prezzoCents: 125000, metodo: 'Contanti', nRate: 0, valoreVeicolo: 75000, numeroContratto: 'DR71000', luogoData: 'Cagliari, 15/12/2026', locatore: 'DR7 S.p.A.', cliente: { nome: 'Mario Rossi', codiceFiscale: 'CF', indirizzo: 'Via 1' }, sepa: null, pegno: null }

describe('modello di contratto 2026', () => {
  it('si riconosce dalle caselle e dalle 10 pagine', () => {
    expect(eModello2026(new Set(['EconomicNotes', 'SepaMandateRef']), 10)).toBe(true)
    expect(eModello2026(new Set(['Testo4', 'KMTotaliNoleggio']), 6)).toBe(false)
  })
  it('le note scritte quando erano "interne" non si stampano', () => {
    expect(noteContratto({ notes: 'cliente difficile' })).toBe('')
    expect(noteContratto({ notes: ' Seggiolino ', note_su_contratto: true })).toBe('Seggiolino')
  })
  it('allegati vuoti se non servono, importi in formato italiano', () => {
    const { testi, spunte } = campi2026(base)
    expect(testi).toMatchObject({ RentalPrice: '1.250,00', VehicleValue: '75.000,00', PaymentMethod: 'Contanti', SepaIBAN: '', PledgePlate: '', PledgeMaxAmount: '' })
    expect(spunte).toEqual(['CustomerTypeConsumer'])
  })
  it('conto di un altro titolare: i dati del cliente non finiscono sul mandato', () => {
    const { testi } = campi2026({ ...base, nRate: 6, sepa: { riferimento: 'R1', iban: 'IT60', bic: '', titolare: 'Anna Bianchi', titolareCf: 'BNC' } })
    expect(testi).toMatchObject({ PaymentMethod: 'A rate (6) - addebito su conto', SepaDebtorName: 'Anna Bianchi', SepaDebtorTaxCode: 'BNC', SepaDebtorAddress: '' })
  })
  it('franchigia unica sociopolitici e vandalici', () => {
    expect(socioVandalici('5000', '5000')).toBe('5000')
    expect(socioVandalici('5000', '3000')).toBe('5000 / vand. 3000')
  })
  it('il proprietario del veicolo firma come concedente', () => {
    const bd = { cauzione_auto: true, garante_veicolo: { tipo: 'diverso', nome: 'Luca', cognome: 'Verdi' }, guarantors: [{ index: 2, garante_2_nome_cognome: 'Verdi Luca' }] }
    expect(ruoloProprietario(bd)).toBe('fideiussore_2')
    expect(ruoloProprietario({ cauzione_auto: true, garante_veicolo: { tipo: 'guidatore' } })).toBe('1_guidatore')
    expect(ruoloProprietario({})).toBeNull()
    expect(ruoloFirmatario('Luca Verdi', '', bd, 'Mario Rossi')).toBe('fideiussore_2')
    expect(ruoloFirmatario('Mario Rossi', '', bd, 'Mario Rossi')).toBe('1_guidatore')
  })
  it('posti firma: allegati solo se usati, e sopravvivono al salvataggio del PDF', async () => {
    const senza = postiFirma({ sepa: false, sepaCliente: false, proprietario: null })
    expect(Object.values(senza).flat().every(q => q.p === 8)).toBe(true)
    const tutti = postiFirma({ sepa: true, sepaCliente: false, proprietario: 'fideiussore_1' })
    expect(tutti['1_guidatore'].filter(q => q.p === 10)).toHaveLength(1)
    expect(tutti.locatore).toHaveLength(3)
    const d = await PDFDocument.create(); d.addPage(); segnaPostiFirma(d, tutti)
    const riletto = await PDFDocument.load(await (await PDFDocument.load(await d.save())).save())
    expect(leggiPostiFirma(riletto)).toEqual(tutti)
    expect(leggiPostiFirma(await PDFDocument.create())).toBeNull()
  })
  it('note: a capo senza perdere testo, e le piu\' lunghe non fanno fallire il contratto', async () => {
    const d = await PDFDocument.create(); for (let i = 0; i < 10; i++) d.addPage()
    const f = await d.embedFont(StandardFonts.Helvetica)
    const t = `parola ${'x'.repeat(300)} fine`
    expect(aCapo([t], f, 7, 200).join('').replace(/ /g, '')).toBe(t.replace(/ /g, ''))
    expect(() => scriviNote(d, { pagina: 1, x: 187, y: 738, w: 373, h: 19 }, [t.repeat(60)], f, f)).not.toThrow()
  })
})
