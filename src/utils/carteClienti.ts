/**
 * Carta tokenizzata dei clienti, per l'icona accanto al nome (15/12/2026).
 *
 * Stesso schema di emtnPunteggiClient: le icone della pagina chiedono insieme,
 * una sola lettura su customers_extended per id scheda o account del sito.
 * Mai per nome, email o telefono.
 */
import { supabase } from '../supabaseClient'
import { listCardsFromMetadata } from './nexiCards'

export interface CartaCliente { addebitabile: boolean; etichetta: string }
type Valore = CartaCliente | null

const MEMORIA_MS = 60_000
const PER_LETTURA = 60
const memoria = new Map<string, { valore: Valore; il: number }>()
const ascoltatori = new Map<string, Set<(v: Valore) => void>>()
const inAttesa = new Set<string>()
let timer: ReturnType<typeof setTimeout> | null = null

/** null = nessuna carta salvata. Una carta senza token su Nexi non si puo' addebitare. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function cartaDaMetadata(meta: any): Valore {
  const carte = listCardsFromMetadata(meta)
  const buona = carte.find(c => !c.nonAddebitabile && c.isDefault) || carte.find(c => !c.nonAddebitabile)
  // Formato vecchio a carta singola: il segno sta nella chiave piatta.
  const soloVecchio = !Array.isArray(meta?.nexi_cards) && meta?.nexi_card_non_addebitabile === true
  const scelta = buona || carte[0]
  if (!scelta) return null
  return {
    addebitabile: !!buona && !soloVecchio,
    etichetta: [scelta.circuit || scelta.brand, scelta.maskedPan?.slice(-4) && `**** ${scelta.maskedPan.slice(-4)}`].filter(Boolean).join(' '),
  }
}

async function leggi() {
  timer = null
  const ids = [...inAttesa].slice(0, PER_LETTURA)
  for (const id of ids) inAttesa.delete(id)
  if (inAttesa.size > 0) pianifica(0)
  if (ids.length === 0) return
  const campi = 'id, user_id, nexi_cards:metadata->nexi_cards, nexi_contract_id:metadata->>nexi_contract_id, nexi_card_masked_pan:metadata->>nexi_card_masked_pan, nexi_card_circuit:metadata->>nexi_card_circuit, nexi_card_non_addebitabile:metadata->nexi_card_non_addebitabile'
  const elenco = ids.join(',')
  const { data, error } = await supabase.from('customers_extended').select(campi).or(`id.in.(${elenco}),user_id.in.(${elenco})`)
  if (error) { console.warn('[carte clienti] lettura non riuscita:', error.message); return }
  for (const id of ids) {
    const righe = (data || []).filter(r => r.id === id || r.user_id === id)
    const carte = righe.map(cartaDaMetadata).filter((c): c is CartaCliente => !!c)
    const valore = carte.find(c => c.addebitabile) || carte[0] || null
    memoria.set(id, { valore, il: Date.now() })
    for (const f of ascoltatori.get(id) || []) f(valore)
  }
}

function pianifica(ms: number) {
  if (!timer) timer = setTimeout(() => { void leggi() }, ms)
}

export function osservaCarta(id: string, cb: (v: Valore) => void): { attuale: Valore; stop: () => void } {
  const set = ascoltatori.get(id) || new Set()
  set.add(cb)
  ascoltatori.set(id, set)
  const m = memoria.get(id)
  if (!m || Date.now() - m.il > MEMORIA_MS) { inAttesa.add(id); pianifica(50) }
  return { attuale: m?.valore ?? null, stop: () => { set.delete(cb) } }
}
