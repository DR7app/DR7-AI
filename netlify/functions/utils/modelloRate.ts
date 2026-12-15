import { PDFDocument } from 'pdf-lib'
import { MODELLI_RATE, erroreModelloRate, type ModelloRate } from '../../../src/utils/modelliContratto'
import { caricaAsset } from './mandatoRatePdf'

const BASE: Record<ModelloRate, [string, string]> = {
  vendita: ['modello-vendita.pdf', 'vendita-rate'],
  autorizzazione: ['modello-sdd01-rev4.pdf', 'mandato-rate'],
}

/** Modello caricato in Centralina Pro, oppure quello di base. Un file non valido non blocca l'invio. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function leggiModelloRate(supabase: any, tipo: ModelloRate): Promise<{ bytes: Uint8Array; caricato: boolean }> {
  try {
    const { data } = await supabase.storage.from('templates').download(`${MODELLI_RATE[tipo].file}?t=${Date.now()}`)
    if (data) {
      const bytes = new Uint8Array(await data.arrayBuffer())
      const errore = erroreModelloRate(tipo, await PDFDocument.load(bytes))
      if (!errore) return { bytes, caricato: true }
      console.error(`[modello ${tipo}] quello caricato non e' valido (${errore}): uso quello di base`)
    }
  } catch (e) {
    console.error(`[modello ${tipo}] lettura non riuscita, uso quello di base:`, e instanceof Error ? e.message : e)
  }
  return { bytes: caricaAsset(...BASE[tipo]), caricato: false }
}
