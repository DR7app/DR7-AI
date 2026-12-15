/**
 * Modelli PDF caricabili da Centralina Pro (15/12/2026, direzione).
 *
 * Stanno nel bucket `templates`. Vendita e autorizzazione all'addebito hanno
 * anche un modello di base dentro il gestionale: si usa finche' non se ne
 * carica uno. Il controllo qui sotto vale al caricamento e di nuovo quando si
 * genera: il testo si scrive in punti fissi e un PDF impaginato in un altro
 * modo uscirebbe con i dati nel posto sbagliato.
 */
import type { PDFDocument } from 'pdf-lib'

export type ModelloRate = 'vendita' | 'autorizzazione'

interface Regola {
  file: string
  pagine: number
  campi: string[]
  /** Angolo in basso a sinistra del campo (punti PDF). */
  posti: Record<string, [number, number]>
}

const SERIE = [1, 2, 3].flatMap(n => ['numero', 'importo', 'giorno', 'dal', 'al'].map(c => `rate${n}_${c}`))

export const MODELLI_RATE: Record<ModelloRate, Regola> = {
  vendita: {
    file: 'contract_vendita_rate.pdf',
    pagine: 6,
    campi: ['contratto_numero', 'contratto_data', 'cliente_nome', 'veicolo_marca_modello', 'veicolo_targa', 'veicolo_telaio',
      'veicolo_immatricolazione', 'veicolo_km', 'prezzo_totale', 'anticipo_importo', 'anticipo_data', ...SERIE,
      'riscatto_importo', 'riscatto_data', 'garante_nome', 'firma_luogo_data'],
    posti: { firma_luogo_data: [109.1, 621.7] },
  },
  autorizzazione: {
    file: 'contract_autorizzazione_addebito.pdf',
    pagine: 5,
    campi: ['contratto_numero', 'debitore_nome', 'rate_totale', 'firma_luogo_data', 'piano_totale', 'rata_01_data'],
    posti: {
      contratto_numero: [198.1, 709.5], debitore_nome: [391.9, 666.5], rate_totale: [456.4, 178.9],
      firma_luogo_data: [49.7, 109.5], piano_totale: [451.6, 691], rata_01_data: [67.7, 637.3],
    },
  },
}

/** Contratto di noleggio: file del business, allineato a `modelloDelBusiness` in generate-contract.ts. */
export function fileContrattoNoleggio(business: string | undefined): string {
  switch (String(business || '').toLowerCase()) {
    case 'boat_rental': case 'mare': return 'contract_mare.pdf'
    case 'heli_rental': case 'aria': return 'contract_aria.pdf'
    case 'stay_rental': case 'soggiorni': return 'contract_soggiorni.pdf'
    default: return 'master_contract.pdf'
  }
}

/** null = modello valido, altrimenti cosa non va. */
export function erroreModelloRate(tipo: ModelloRate, doc: PDFDocument): string | null {
  const r = MODELLI_RATE[tipo]
  if (doc.getPageCount() !== r.pagine) return `deve avere ${r.pagine} pagine, questo ne ha ${doc.getPageCount()}`
  const campi = new Map(doc.getForm().getFields().map(c => [c.getName(), c]))
  const assenti = r.campi.filter(c => !campi.has(c))
  if (assenti.length) return `mancano i campi: ${assenti.slice(0, 6).join(', ')}${assenti.length > 6 ? ` e altri ${assenti.length - 6}` : ''}`
  for (const [nome, [x, y]] of Object.entries(r.posti)) {
    const q = campi.get(nome)!.acroField.getWidgets()[0]?.getRectangle()
    if (!q || Math.abs(q.x - x) > 6 || Math.abs(q.y - y) > 6) return `il campo "${nome}" e' stato spostato: i dati uscirebbero nel posto sbagliato`
  }
  return null
}

/** Contratto di noleggio: i campi li compila il nome, basta che ci siano. */
export function erroreModelloNoleggio(doc: PDFDocument): string | null {
  return doc.getForm().getFields().length >= 10 ? null : 'non ha i campi da compilare: il contratto uscirebbe vuoto'
}
