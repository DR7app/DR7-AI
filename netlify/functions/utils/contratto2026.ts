import { PDFName, PDFString, rgb, type PDFDocument, type PDFImage, type PDFFont, type PDFForm } from 'pdf-lib'

/**
 * MODELLO DI CONTRATTO 2026 (15/12/2026, direzione): "Contratto di noleggio di
 * veicolo senza conducente", ed. 12/2026, 10 pagine.
 *
 * Qui stanno solo le cose che il modello precedente non aveva: corrispettivo,
 * modalita' di pagamento, note, Consumatore/Cliente Professionale, Allegato C
 * (mandato SEPA) e Allegato D (garanzia su veicolo), e i riquadri delle firme.
 */

/** Il modello caricato e' quello del 2026? Si riconosce dalle sue caselle. */
export const eModello2026 = (campi: Set<string>, pagine: number) => campi.has('EconomicNotes') && campi.has('SepaMandateRef') && pagine === 10

const testo = (v: unknown) => (v == null ? '' : String(v).trim())

export const importoIt = (v: number) => v.toLocaleString('it-IT', { minimumFractionDigits: 2, maximumFractionDigits: 2, useGrouping: true })

/** Franchigia unica "Eventi sociopolitici e atti vandalici": se i due valori sono diversi si scrivono entrambi. */
export function socioVandalici(socio: string, vandalici: string): string {
  if (!vandalici || socio === vandalici) return socio
  return socio ? `${socio} / vand. ${vandalici}` : `vand. ${vandalici}`
}

/**
 * Note della prenotazione per il contratto. Fino al 15/12/2026 il campo si
 * chiamava "Note interne": quelle scritte allora non si mostrano al cliente
 * finche' la prenotazione non viene salvata col campo nuovo, che lo dice.
 */
export function noteContratto(bd: Record<string, unknown> | null | undefined): string {
  return bd?.note_su_contratto === true ? testo(bd?.notes) : ''
}

export interface Persona { nome: string; codiceFiscale: string; indirizzo: string }

export interface Dati2026 {
  azienda: boolean
  prezzoCents: number | null
  metodo: string
  nRate: number
  valoreVeicolo: unknown
  numeroContratto: string
  luogoData: string
  locatore: string
  cliente: Persona
  /** Piano di rate su conto corrente; null = Allegato C vuoto. */
  sepa: { riferimento: string; iban: string; bic: string; titolare: string; titolareCf: string } | null
  /** Veicolo lasciato in cauzione; null = Allegato D vuoto. */
  pegno: { proprietario: Persona; veicolo: string; targa: string; telaio: string } | null
}

export function campi2026(d: Dati2026): { testi: Record<string, string>; spunte: string[] } {
  const valore = Number(String(d.valoreVeicolo ?? '').replace(',', '.'))
  const altroTitolare = !!d.sepa?.titolare
  const testi: Record<string, string> = {
    VehicleValue: valore > 0 ? importoIt(valore) : '',
    RentalPrice: d.prezzoCents != null && Number.isFinite(d.prezzoCents) ? importoIt(d.prezzoCents / 100) : '',
    PaymentMethod: [d.nRate > 0 ? `A rate (${d.nRate})` : '', d.sepa ? 'addebito su conto' : d.nRate > 0 && /^a rate$/i.test(d.metodo.trim()) ? 'addebito su carta' : d.metodo].filter(Boolean).join(' - '),
    SepaMandateRef: d.sepa?.riferimento || '',
    SepaCreditorName: d.sepa ? d.locatore : '',
    SepaDebtorName: d.sepa ? (altroTitolare ? d.sepa.titolare : d.cliente.nome) : '',
    SepaDebtorTaxCode: d.sepa ? (altroTitolare ? d.sepa.titolareCf : d.cliente.codiceFiscale) : '',
    // L'indirizzo di un titolare diverso non si chiede: resta da scrivere.
    SepaDebtorAddress: d.sepa && !altroTitolare ? d.cliente.indirizzo : '',
    SepaIBAN: d.sepa?.iban || '',
    SepaBIC: d.sepa?.bic || '',
    SepaPlaceDate: d.sepa ? d.luogoData : '',
    PledgeOwnerName: d.pegno?.proprietario.nome || '',
    PledgeOwnerTaxCode: d.pegno?.proprietario.codiceFiscale || '',
    PledgeOwnerAddress: d.pegno?.proprietario.indirizzo || '',
    PledgeVehicle: d.pegno?.veicolo || '',
    PledgePlate: d.pegno?.targa || '',
    PledgeVIN: d.pegno?.telaio || '',
    PledgeSecuredCredit: d.pegno ? `Contratto di noleggio n. ${d.numeroContratto}` : '',
    PledgePlaceDate: d.pegno ? d.luogoData : '',
    // Nel modello c'e' gia' scritto "Quotazione Eurotax": resta solo se l'allegato si usa.
    ...(d.pegno ? {} : { PledgeMaxAmount: '' }),
  }
  const spunte = [d.azienda ? 'CustomerTypeBusiness' : 'CustomerTypeConsumer', ...(d.sepa ? ['SepaRecurring'] : [])]
  return { testi, spunte }
}

/** Una X nelle caselle indicate. I nomi assenti si saltano. */
export function spunta(form: PDFForm, nomi: string[]): void {
  for (const n of nomi) {
    try { form.getCheckBox(n).check() } catch (e) { console.warn(`[contratto-2026] casella '${n}' non spuntata:`, (e as Error).message) }
  }
}

// ─── Note ─────────────────────────────────────────────────────────────────

/** Manda a capo sulle parole; una parola piu' lunga della riga si spezza. */
export function aCapo(righe: string[], font: PDFFont, corpo: number, larghezza: number): string[] {
  const out: string[] = []
  for (const r of righe) {
    let riga = ''
    for (let parola of r.split(' ').filter(Boolean)) {
      const prova = riga ? `${riga} ${parola}` : parola
      if (font.widthOfTextAtSize(prova, corpo) <= larghezza) { riga = prova; continue }
      if (riga) out.push(riga)
      while (font.widthOfTextAtSize(parola, corpo) > larghezza) {
        let n = parola.length - 1
        while (n > 1 && font.widthOfTextAtSize(parola.slice(0, n), corpo) > larghezza) n--
        out.push(parola.slice(0, n))
        parola = parola.slice(n)
      }
      riga = parola
    }
    if (riga) out.push(riga)
  }
  return out
}

interface Rettangolo { pagina: number; x: number; y: number; w: number; h: number }

/** Area libera di pagina 8, sotto le firme. */
const NOTE_LUNGHE = { pagina: 7, x: 31.2, w: 532.9, cima: 238, fondo: 42 }

/**
 * Scrive le note nel riquadro di pagina 2. Se non ci stanno leggibili, il
 * riquadro rimanda a pagina 8 e li' si scrive il testo intero: mai tagliato
 * senza dirlo.
 */
export function scriviNote(doc: PDFDocument, rq: Rettangolo, righe: string[], normale: PDFFont, grassetto: PDFFont): void {
  const pagine = doc.getPages()
  const disegna = (pag: number, testi: string[], x: number, cima: number, corpo: number, passo: number) =>
    testi.forEach((t, i) => pagine[pag].drawText(t, { x, y: cima - 1 - corpo * 0.9 - i * passo, size: corpo, font: normale, color: rgb(0, 0, 0) }))

  for (let corpo = 7; corpo >= 5.5; corpo -= 0.5) {
    const t = aCapo(righe, normale, corpo, rq.w - 2)
    const passo = corpo * 1.12
    if (t.length * passo <= rq.h + 0.5) { disegna(rq.pagina, t, rq.x + 1, rq.y + rq.h, corpo, passo); return }
  }
  disegna(rq.pagina, ['Vedere "Note" a pagina 8, parte integrante del presente riquadro.'], rq.x + 1, rq.y + rq.h, 7, 8)
  const { pagina, x, w, cima, fondo } = NOTE_LUNGHE
  pagine[pagina].drawRectangle({ x, y: cima - 13.7, width: w, height: 13.7, color: rgb(0.067, 0.067, 0.067) })
  pagine[pagina].drawText('NOTE (riquadro H, pagina 2)', { x: x + 6, y: cima - 9.4, size: 7, font: grassetto, color: rgb(1, 1, 1) })
  const spazio = cima - 20 - fondo
  for (let corpo = 8; corpo >= 4; corpo -= 0.5) {
    const passo = corpo * 1.3
    const t = aCapo(righe, normale, corpo, w - 12)
    if (t.length * passo > spazio && corpo > 4) continue
    const max = Math.floor(spazio / passo)
    if (t.length > max) t.splice(max - 1, t.length, '[...] Il testo completo delle note e\' conservato nella prenotazione.')
    disegna(pagina, t, x + 6, cima - 20, corpo, passo)
    return
  }
}

// ─── Firme ────────────────────────────────────────────────────────────────

/** Angolo in basso a sinistra del sigillo (130 x 42 pt per la scala), pagina da 1. */
export interface PostoFirma { p: number; x: number; y: number; s: number }
export type RuoloFirma = 'locatore' | '1_guidatore' | '2_guidatore' | 'fideiussore_1' | 'fideiussore_2' | 'fideiussore_3' | 'garante'

const COL3 = [31.2, 210.8, 390.5] // riquadri larghi 173,6
const COL5 = [31.2, 139.0, 246.7, 354.5, 462.3] // riquadri larghi 101,8
// 17/12/2026: il sigillo non ha piu' lo sfondo bianco, quindi poggia SOPRA la riga
// puntinata del riquadro (prima la copriva).
const contratto = (i: number): PostoFirma => ({ p: 8, x: COL3[i % 3] + 21.8, y: i < 3 ? 665 : 595, s: 1 })
/** Le tre sottoscrizioni di pagina 8: contratto, clausole (artt. 1341-1342), informative. */
const firmatario = (riquadro: number, colonna: number): PostoFirma[] => [
  contratto(riquadro),
  { p: 8, x: COL5[colonna] + 2.8, y: 346.6, s: 0.74 },
  { p: 8, x: COL5[colonna] + 18.4, y: 259.5, s: 0.5 },
]
const allegatoD = (i: number): PostoFirma => ({ p: 10, x: COL3[i] + 41.3, y: 166, s: 0.7 })
const allegatoC = (i: number): PostoFirma => ({ p: 10, x: [31.2, 300.6][i] + 76.5, y: 430.5, s: 0.85 })

/**
 * Dove firma ciascuno. `proprietario` = chi firma come Concedente nell'Allegato
 * D (null = allegato non usato); `sepaCliente` = il conto e' del cliente.
 */
export function postiFirma(o: { sepa: boolean; sepaCliente: boolean; proprietario: RuoloFirma | null }): Record<RuoloFirma, PostoFirma[]> {
  const posti: Record<RuoloFirma, PostoFirma[]> = {
    // Il Locatore ha anche il timbro a destra (timbraLocatore): sigillo stretto a sinistra.
    locatore: [{ p: 8, x: 35, y: 665, s: 0.78 }],
    '1_guidatore': firmatario(1, 0),
    '2_guidatore': firmatario(2, 1),
    fideiussore_1: firmatario(3, 2),
    fideiussore_2: firmatario(4, 3),
    fideiussore_3: firmatario(5, 4),
    garante: firmatario(3, 2),
  }
  if (o.sepa) {
    posti.locatore.push({ ...allegatoC(1), x: 366 })
    if (o.sepaCliente) posti['1_guidatore'].push(allegatoC(0))
  }
  if (o.proprietario) {
    posti.locatore.push({ ...allegatoD(2), x: 394.5 })
    posti[o.proprietario].push(allegatoD(0))
    if (o.proprietario !== '1_guidatore') posti['1_guidatore'].push(allegatoD(1))
  }
  return posti
}

/**
 * 17/12/2026 (direzione): timbro DR7 (logo, sede, P.IVA), senza sfondo, su
 * TUTTI i contratti, in ogni riquadro dove firma DR7: "Il Locatore", creditore
 * dell'Allegato C e locatore dell'Allegato D (solo se gli allegati si usano).
 */
export function timbraLocatore(doc: PDFDocument, timbro: PDFImage, posti: Record<RuoloFirma, PostoFirma[]>): void {
  const pagine = doc.getPages()
  for (const q of posti.locatore) {
    const w = q.p === 8 ? 60 : 56
    pagine[q.p - 1].drawImage(timbro, { x: q.x + 130 * q.s + 4, y: q.y + 2, width: w, height: w * (timbro.height / timbro.width) })
  }
}

/**
 * I posti viaggiano DENTRO il PDF (parole chiave del documento): DR7 Trust li
 * legge da li' e non deve sapere quale modello e' stato usato. Un contratto
 * senza questa riga si firma come prima, sull'ultima pagina.
 */
const ETICHETTA = 'dr7-firme='
export function segnaPostiFirma(doc: PDFDocument, posti: Record<RuoloFirma, PostoFirma[]>): void {
  doc.setKeywords([ETICHETTA + JSON.stringify(posti)])
}
export function leggiPostiFirma(doc: PDFDocument): Partial<Record<RuoloFirma, PostoFirma[]>> | null {
  try {
    const k = doc.getKeywords() || ''
    const i = k.indexOf(ETICHETTA)
    return i < 0 ? null : JSON.parse(k.slice(i + ETICHETTA.length))
  } catch { return null }
}

const nomeNorm = (s: unknown) => testo(s).toLowerCase().split(/\s+/).filter(Boolean).sort().join(' ')

/** Chi dei firmatari e' il proprietario del veicolo in cauzione. */
export function ruoloProprietario(bd: Record<string, any> | null | undefined): RuoloFirma | null {
  if (!bd?.cauzione_auto) return null
  const g = bd.garante_veicolo
  if (g?.tipo !== 'diverso') return '1_guidatore'
  const nome = nomeNorm(`${g.nome || ''} ${g.cognome || ''}`)
  const righe: any[] = Array.isArray(bd.guarantors) ? bd.guarantors : []
  const riga = righe.find(r => nome && nomeNorm(r?.[`garante_${r?.index}_nome_cognome`]) === nome)
  return riga ? `fideiussore_${Number(riga.index)}` as RuoloFirma : 'garante'
}

/** Ruolo di un firmatario (riconduzione): stessa regola di DR7 Trust, garanti per primi e mai per email. */
export function ruoloFirmatario(nome: string, telefono: string, bd: Record<string, any> | null | undefined, cliente: string): RuoloFirma {
  const n = nomeNorm(nome)
  const tel = testo(telefono).replace(/\D/g, '').slice(-10)
  const uguale = (nm: unknown, t: unknown) => (!!n && nomeNorm(nm) === n) || (n !== nomeNorm(cliente) && tel.length >= 8 && testo(t).replace(/\D/g, '').slice(-10) === tel)
  for (const r of (Array.isArray(bd?.guarantors) ? bd!.guarantors : []) as any[]) {
    const i = Number(r?.index)
    if (i >= 1 && i <= 3 && uguale(r[`garante_${i}_nome_cognome`], r[`garante_${i}_telefono`])) return `fideiussore_${i}` as RuoloFirma
  }
  const sd = bd?.second_driver
  if (sd?.name && uguale(`${sd.name} ${sd.surname || ''}`, sd.phone)) return '2_guidatore'
  const g = bd?.garante_veicolo
  if (g?.tipo === 'diverso' && uguale(`${g.nome || ''} ${g.cognome || ''}`, g.phone)) return 'garante'
  return '1_guidatore'
}

/** Corpo del testo che entra nella casella, da 7 in giu': niente valori tagliati. */
export function adattaCorpo(form: PDFForm, font: PDFFont): void {
  for (const f of form.getFields()) {
    const campo = f as any
    if (typeof campo.getText !== 'function' || campo.isMultiline()) continue
    const t = campo.getText()
    if (!t) continue
    const w = campo.acroField.getWidgets()[0]?.getRectangle()?.width || 0
    let corpo = 7
    while (corpo > 4 && font.widthOfTextAtSize(t, corpo) > w - 4) corpo -= 0.25
    for (const wi of campo.acroField.getWidgets()) wi.dict.set(PDFName.of('DA'), PDFString.of(`/Helvetica ${corpo} Tf 0 g`))
    campo.setFontSize(corpo)
  }
}
