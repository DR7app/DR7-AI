/**
 * AUTORIZZAZIONE ALL'ADDEBITO AUTOMATICO — Mod. SDD-01 rev. 4 (11/12/2026, direzione).
 *
 * Il modello e' il PDF definitivo della direzione
 * (assets/mandato-rate/modello-sdd01-rev4.pdf): qui si scrivono SOPRA i dati
 * della pratica, senza toccare il testo. Si spunta "B · Carta di pagamento"
 * oppure, con `conto` (15/12/2026), "A · Conto corrente" con IBAN e titolare.
 *
 * Pagine: 1-2 sempre, 3 = rate 1-124; 4 e 5 solo se le rate sono piu' di 124 / 248.
 * Coordinate in punti PDF, origine in ALTO a sinistra (come le misure prese sul
 * modello); `Y()` le gira per pdf-lib.
 *
 * Ritorna anche dove firma il cliente (DR7 Trust, posizione_firma: angolo in
 * alto a sinistra del sigillo in frazione della pagina, scala 1 = 130 x 42 pt).
 * Il "Timbro e firma" del Creditore lo disegna questa funzione (Ilenia
 * Campagnola per DR7 S.p.A., come il LOCATORE del contratto di noleggio).
 */
import fs from 'fs'
import path from 'path'
import { PDFDocument, rgb, type PDFFont, type PDFImage, type PDFPage } from 'pdf-lib'
import fontkit from '@pdf-lib/fontkit'

export interface RataPdf { numero: number; data: string; importo: string }

export interface DatiMandatoPdf {
  riferimento: string
  contrattoN: string
  praticaN: string
  dataContratto: string
  tipoContratto: string
  debitore: { nome: string; indirizzo: string; cfPiva: string; email: string; telefono: string }
  veicolo: { marcaModello: string; targa: string; telaio: string }
  /** Titolare della carta, solo se diverso dal Debitore. */
  titolareCarta?: string
  /** Addebito su conto (parte A). Assente = carta (parte B). */
  conto?: { iban: string; bic: string; titolare: string; titolareCf: string } | null
  cadenza: string
  giorni: string
  nRate: string
  importoRata: string
  primaRata: string
  ultimaRata: string
  totale: string
  note?: string
  luogoData: string
  rate: RataPdf[]
  /** Chi firma per DR7 (sigillo del Creditore). */
  firmaCreditore: { nome: string; data: string }
}

export interface PosizioneFirmaPdf { pagina: number; x: number; y: number; scala: number }

const W = 595.2756
const H = 841.8898
const Y = (top: number) => H - top
const INCHIOSTRO = rgb(0.07, 0.07, 0.07)
const GRIGIO = rgb(0.45, 0.45, 0.45)
const ORO = rgb(0.56, 0.45, 0.21)
/** Alto della X nel riquadro "A · Conto corrente". */
const TOP_CONTO = 355

export function caricaAsset(nome: string, cartella = 'mandato-rate'): Uint8Array {
  const rel = path.join('netlify', 'functions', 'assets', cartella, nome)
  const basi = [process.env.LAMBDA_TASK_ROOT, process.cwd(), typeof __dirname !== 'undefined' ? path.join(__dirname, '..', '..', '..') : undefined]
  for (const base of basi) {
    if (!base) continue
    try { return new Uint8Array(fs.readFileSync(path.join(base, rel))) } catch { /* prossimo */ }
  }
  throw new Error(`asset mancante: ${rel}`)
}

/** Scrive `testo` a (x, baseline top), rimpicciolendo il carattere finche' entra in `largMax`. */
export function scrivi(pg: PDFPage, font: PDFFont, testo: string, x: number, top: number, largMax: number, size = 7.6, colore = INCHIOSTRO) {
  const t = String(testo || '').replace(/\s+/g, ' ').trim()
  if (!t) return
  let s = size
  while (s > 4.6 && font.widthOfTextAtSize(t, s) > largMax) s -= 0.2
  let out = t
  while (font.widthOfTextAtSize(out, s) > largMax && out.length > 3) out = out.slice(0, -2) + '…'
  pg.drawText(out, { x, y: Y(top), size: s, font, color: colore })
}

function scriviDestra(pg: PDFPage, font: PDFFont, testo: string, xFine: number, top: number, size: number) {
  const w = font.widthOfTextAtSize(testo, size)
  pg.drawText(testo, { x: xFine - w, y: Y(top), size, font, color: INCHIOSTRO })
}

export function sigilloCreditore(pg: PDFPage, f: { n: PDFFont; b: PDFFont; timbro?: PDFImage | null }, x0: number, top: number, firma: { nome: string; data: string }, ruolo = 'Per il Creditore') {
  // 11/12/2026 (direzione): timbro DR7 (logo, sede, P.IVA) accanto alla firma del creditore.
  const conTimbro = !!f.timbro
  let x = x0
  const w = conTimbro ? 120 : 92, h = 28
  // Piu' largo col timbro: si allarga verso sinistra, il bordo destro resta dentro il riquadro del modello.
  if (conTimbro) x -= 28
  pg.drawRectangle({ x, y: Y(top + h), width: w, height: h, borderColor: rgb(0.8, 0.8, 0.8), borderWidth: 0.6, color: rgb(1, 1, 1) })
  let tx = x + 4
  if (f.timbro) {
    const ih = h - 4
    const iw = ih * (f.timbro.width / f.timbro.height)
    pg.drawImage(f.timbro, { x: x + 2, y: Y(top + 2 + ih), width: iw, height: ih })
    tx = x + 4 + iw + 2
  }
  pg.drawText('DR7 S.p.A.', { x: tx, y: Y(top + 8), size: 5.6, font: f.b, color: ORO })
  pg.drawText(firma.nome, { x: tx, y: Y(top + 16), size: 6.2, font: f.b, color: INCHIOSTRO })
  pg.drawText(`${ruolo} · ${firma.data}`, { x: tx, y: Y(top + 23.5), size: 4.6, font: f.n, color: GRIGIO })
}

/** Le quattro colonne del piano: x della colonna "N." */
const COLONNE_N = [53.4, 180.1, 306.8, 433.6]
const RATE_PER_PAGINA = 124
const RIGHE_PER_COLONNA = 31
const PASSO_RIGA = 14.1

export async function creaMandatoRatePdf(d: DatiMandatoPdf, modello?: Uint8Array): Promise<{ bytes: Uint8Array; posizioniFirma: PosizioneFirmaPdf[]; pagine: number }> {
  const doc = await PDFDocument.load(modello || caricaAsset('modello-sdd01-rev4.pdf'))
  doc.registerFontkit(fontkit)
  const n = await doc.embedFont(caricaAsset('Inter-Regular.ttf'), { subset: true })
  const b = await doc.embedFont(caricaAsset('Inter-SemiBold.ttf'), { subset: true })
  // Timbro DR7: se il file manca, il sigillo resta quello di solo testo.
  let timbro: PDFImage | null = null
  try { timbro = await doc.embedPng(caricaAsset('timbro-dr7.png')) } catch { timbro = null }
  const f = { n, b, timbro }

  // Pagine del piano che servono: 3 sempre, 4 e 5 solo se servono.
  const pagineRate = Math.max(1, Math.ceil(d.rate.length / RATE_PER_PAGINA))
  for (let i = 4; i >= 2 + pagineRate; i--) doc.removePage(i)
  const pg = doc.getPages()
  const debitoreCorto = d.debitore.nome
  const veicoloTarga = [d.veicolo.marcaModello, d.veicolo.targa].filter(Boolean).join(' · ')

  // ── Pagina 1 ────────────────────────────────────────────────────────────
  const p1 = pg[0]
  scrivi(p1, b, d.riferimento, 59, 141.5, 130)
  scrivi(p1, n, d.contrattoN, 197, 141.5, 72)
  scrivi(p1, n, d.praticaN, 276.5, 141.5, 66)
  scrivi(p1, n, d.dataContratto, 351, 141.5, 92)
  scrivi(p1, n, d.tipoContratto, 450.5, 141.5, 90)

  scrivi(p1, b, d.debitore.nome, 392, 184, 149)
  scrivi(p1, n, d.debitore.indirizzo, 392, 202.3, 149)
  scrivi(p1, n, d.debitore.cfPiva, 392, 217.8, 149)
  scrivi(p1, n, d.debitore.email, 392, 233.3, 149)
  scrivi(p1, n, d.debitore.telefono, 392, 248.8, 149)

  scrivi(p1, n, d.veicolo.marcaModello, 57, 302, 205)
  scrivi(p1, b, d.veicolo.targa, 276, 302, 100)
  scrivi(p1, n, d.veicolo.telaio, 386, 302, 155)

  // Strumento: A · Conto corrente (riquadro da 353) oppure B · Carta (398.3-410.3).
  const xTop = d.conto ? TOP_CONTO : 400.5
  p1.drawLine({ start: { x: 58.4, y: Y(xTop) }, end: { x: 67, y: Y(xTop + 7.6) }, thickness: 1.3, color: INCHIOSTRO })
  p1.drawLine({ start: { x: 67, y: Y(xTop) }, end: { x: 58.4, y: Y(xTop + 7.6) }, thickness: 1.3, color: INCHIOSTRO })
  if (d.conto) {
    scrivi(p1, b, d.conto.iban, 167, 352.5, 152)
    scrivi(p1, n, d.conto.bic, 336, 352.5, 205)
    scrivi(p1, n, d.conto.titolareCf, 167, 381, 152)
    scrivi(p1, n, d.conto.titolare, 336, 381, 205)
  } else if (d.titolareCarta) scrivi(p1, n, d.titolareCarta, 336, 411, 205)

  scrivi(p1, n, d.conto ? 'A · Conto corrente' : 'B · Carta di pagamento', 57, 643, 140)
  scrivi(p1, n, d.cadenza, 206, 643, 92)
  scrivi(p1, n, d.giorni, 306, 643, 172)
  scrivi(p1, b, d.nRate, 485, 643, 56)
  scrivi(p1, b, d.importoRata, 57, 672, 170)
  scrivi(p1, n, d.primaRata, 236, 672, 102)
  scrivi(p1, n, d.ultimaRata, 346, 672, 102)
  scrivi(p1, b, d.totale, 455, 672, 86)
  scrivi(p1, n, d.luogoData, 49, 743, 105)

  // ── Pagina 2 ────────────────────────────────────────────────────────────
  const p2 = pg[1]
  scrivi(p2, b, d.riferimento, 59, 131.5, 140)
  scrivi(p2, n, d.contrattoN, 207, 131.5, 100)
  scrivi(p2, n, debitoreCorto, 316, 131.5, 225)
  scrivi(p2, n, d.luogoData, 49, 689, 125)
  sigilloCreditore(p2, f, 445, 682, d.firmaCreditore)

  // ── Pagine 3-5: piano ───────────────────────────────────────────────────
  for (let k = 0; k < pagineRate; k++) {
    const p = pg[2 + k]
    scrivi(p, b, d.riferimento, 59, 131.5, 125)
    scrivi(p, n, d.contrattoN, 192, 131.5, 62)
    scrivi(p, n, d.praticaN, 261.5, 131.5, 52)
    scrivi(p, n, debitoreCorto, 321, 131.5, 125)
    scrivi(p, n, veicoloTarga, 455, 131.5, 88)
    if (k === 0) {
      scrivi(p, n, d.conto ? 'Conto corrente' : 'Carta', 59, 160, 84)
      scrivi(p, n, d.cadenza, 152, 160, 82)
      scrivi(p, n, d.giorni, 241.5, 160, 160)
      scrivi(p, b, d.nRate, 410.5, 160, 36)
      scrivi(p, b, d.totale, 450.5, 160, 56)
      if (d.note) scrivi(p, n, d.note, 510, 160, 38)
    }
    const primaRiga = k === 0 ? 212.4 : 183.8
    const blocco = d.rate.slice(k * RATE_PER_PAGINA, (k + 1) * RATE_PER_PAGINA)
    blocco.forEach((r, i) => {
      const col = Math.floor(i / RIGHE_PER_COLONNA)
      const riga = i % RIGHE_PER_COLONNA
      const xN = COLONNE_N[col]
      const top = primaRiga + riga * PASSO_RIGA
      p.drawText(r.data, { x: xN + 13, y: Y(top), size: 6.8, font: n, color: INCHIOSTRO })
      scriviDestra(p, n, r.importo, xN + 112.5, top, 6.8)
    })
    const luogoTop = k === 0 ? 710 : 681
    scrivi(p, n, d.luogoData, 49, luogoTop, 125)
    sigilloCreditore(p, f, 445, k === 0 ? 704 : 675.5, d.firmaCreditore)
  }

  // ── Dove firma il cliente (DR7 Trust) ───────────────────────────────────
  const pos = (pagina: number, x: number, top: number, scala: number): PosizioneFirmaPdf =>
    ({ pagina, x: +(x / W).toFixed(4), y: +(top / H).toFixed(4), scala })
  const posizioniFirma: PosizioneFirmaPdf[] = [
    pos(1, 200, 735, 0.65),   // Il Debitore, pagina 1
    pos(2, 262, 682, 0.7),    // Il Debitore, condizioni
    pos(2, 455, 746, 0.65),   // Approvazione specifica (artt. 1341-1342 c.c.)
  ]
  for (let k = 0; k < pagineRate; k++) posizioniFirma.push(pos(3 + k, 262, k === 0 ? 704 : 675.5, 0.65))

  const bytes = await doc.save()
  return { bytes, posizioniFirma, pagine: doc.getPageCount() }
}
