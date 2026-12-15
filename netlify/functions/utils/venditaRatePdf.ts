/**
 * INTEGRAZIONE AL CONTRATTO DI NOLEGGIO — Vendita del veicolo con anticipo,
 * rate e riscatto finale (modello della direzione, 15/12/2026).
 *
 * Il modello (assets/vendita-rate/modello-vendita.pdf) ha i campi col nome: si
 * scrive al loro posto e si tolgono, cosi' il PDF firmato non e' modificabile.
 * Ritorna i posti firma per DR7 Trust: cliente su ogni pagina (Sigla), firma e
 * approvazione specifica; garanti nei loro riquadri a pagina 6.
 */
import { PDFDocument, PDFName, type PDFImage } from 'pdf-lib'
import fontkit from '@pdf-lib/fontkit'
import type { SerieRate } from '../../../src/utils/venditaRate'
import { caricaAsset, scrivi, sigilloCreditore, type PosizioneFirmaPdf } from './mandatoRatePdf'

export interface DatiVenditaPdf {
  contrattoN: string
  contrattoData: string
  cliente: string
  veicolo: { marcaModello: string; targa: string; telaio: string; immatricolazione: string; km: string }
  prezzo: string
  anticipo: { importo: string; data: string }
  /** 1-3 serie; importi e date gia' scritti. */
  serie: (Omit<SerieRate, 'importoCents'> & { importo: string })[]
  riscatto: { importo: string; data: string } | null
  garanti: string[]
  luogoData: string
  firmaSocieta: { nome: string; data: string }
}

const W = 595.276
const H = 841.89
const pos = (pagina: number, x: number, top: number, scala: number): PosizioneFirmaPdf =>
  ({ pagina, x: +(x / W).toFixed(4), y: +(top / H).toFixed(4), scala })

export async function creaVenditaRatePdf(d: DatiVenditaPdf, modello?: Uint8Array): Promise<{ bytes: Uint8Array; firmaCliente: PosizioneFirmaPdf[]; firmeGaranti: PosizioneFirmaPdf[][] }> {
  const doc = await PDFDocument.load(modello || caricaAsset('modello-vendita.pdf', 'vendita-rate'))
  doc.registerFontkit(fontkit)
  const n = await doc.embedFont(caricaAsset('Inter-Regular.ttf'), { subset: true })
  const b = await doc.embedFont(caricaAsset('Inter-SemiBold.ttf'), { subset: true })
  let timbro: PDFImage | null = null
  try { timbro = await doc.embedPng(caricaAsset('timbro-dr7.png')) } catch { timbro = null }

  const valori: Record<string, string> = {
    contratto_numero: d.contrattoN, contratto_data: d.contrattoData, cliente_nome: d.cliente,
    veicolo_marca_modello: d.veicolo.marcaModello, veicolo_targa: d.veicolo.targa, veicolo_telaio: d.veicolo.telaio,
    veicolo_immatricolazione: d.veicolo.immatricolazione, veicolo_km: d.veicolo.km,
    prezzo_totale: d.prezzo, anticipo_importo: d.anticipo.importo, anticipo_data: d.anticipo.data,
    riscatto_importo: d.riscatto?.importo || 'Non previsto', riscatto_data: d.riscatto?.data || '—',
    garante_nome: d.garanti.join(' · ') || 'Non previsto', firma_luogo_data: d.luogoData,
  }
  d.serie.slice(0, 3).forEach((s, i) => Object.assign(valori, {
    [`rate${i + 1}_numero`]: String(s.n), [`rate${i + 1}_importo`]: s.importo, [`rate${i + 1}_giorno`]: String(s.giorno),
    [`rate${i + 1}_dal`]: s.dal, [`rate${i + 1}_al`]: s.al,
  }))

  const pagine = doc.getPages()
  const campi = doc.getForm().getFields()
  const trovati = new Set(campi.map(c => c.getName()))
  const assenti = Object.keys(valori).filter(k => !trovati.has(k))
  if (assenti.length) throw new Error(`Modello di vendita senza i campi: ${assenti.join(', ')}`)
  for (const c of campi) {
    const nome = c.getName()
    const r = c.acroField.getWidgets()[0].getRectangle()
    const pg = pagine[nome === 'firma_luogo_data' ? pagine.length - 1 : 0]
    const y = Math.min(r.y, r.y + r.height)
    scrivi(pg, /importo|prezzo|cliente|targa/.test(nome) ? b : n, valori[nome] || '', r.x + 2, H - y - 3.6, Math.abs(r.width) - 3, 8.5)
  }
  for (const p of pagine) p.node.delete(PDFName.of('Annots'))
  doc.catalog.delete(PDFName.of('AcroForm'))

  const ultima = pagine.length
  sigilloCreditore(pagine[ultima - 1], { n, b, timbro }, 90, 266, d.firmaSocieta, 'Per la Società')

  const firmaCliente = [
    ...pagine.map((_, i) => pos(i + 1, 328, 782.5, 0.5)),
    pos(ultima, 223, 265, 0.7),
    pos(ultima, 74, 466.5, 0.55),
  ]
  // Uno solo: firma grande. Due o tre: affiancate nello stesso riquadro.
  const firmeGaranti = d.garanti.length <= 1
    ? d.garanti.map(() => [pos(ultima, 386, 265, 0.7), pos(ultima, 304, 466.5, 0.55)])
    : d.garanti.map((_, i) => [
        i < 2 ? pos(ultima, 379 + i * 69, 272, 0.5) : pos(ultima, 448, 299, 0.5),
        pos(ultima, 298 + i * 70, 468, 0.5),
      ])
  return { bytes: await doc.save(), firmaCliente, firmeGaranti }
}
