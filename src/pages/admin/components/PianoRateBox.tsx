import { useCallback, useEffect, useMemo, useState } from 'react'
import toast from 'react-hot-toast'
import { supabase } from '../../../supabaseClient'
import MoneyInput from '../../../components/MoneyInput'
import EuropeanDateInput from '../../../components/EuropeanDateInput'
import { listCardsFromMetadata } from '../../../utils/nexiCards'
import {
  CONFIG_RATE_DEFAULT, ETICHETTE_FREQUENZA, GIORNI_SETTIMANA, RATE_CONFIG_KEY,
  calcolaPianoAGruppi, normalizzaConfigRate, oggiRoma, type ConfigRate, type Frequenza,
} from '../../../utils/pianoRate'
import { creaPianoRate, inviaContrattoRate, inviaContrattoVendita, type BozzaPianoRate } from '../../../utils/creaPianoRate'
import { erroreIban, IBAN_VUOTO, pianiSuConto, type DatiIban } from '../../../utils/ibanRate'
import { formatIbanGroups } from '../../../utils/ibanValidation'
import { erroreVendita, venditaNonPossibile, type DatiVendita, type VenditaSalvata } from '../../../utils/venditaRate'
import type { DatiLibretto } from '../../../utils/libretto'
import CambiaCartaRate from './CambiaCartaRate'
import CaricaLibretto from './CaricaLibretto'

/**
 * PAGAMENTO A RATE nella prenotazione (11/12/2026, direzione).
 *
 * Acconto = Importo Pagato. Il resto (Totale - Pagato) va in rate di importo
 * fisso: ogni giorno, ogni settimana, ogni 2 settimane, due volte al mese (es.
 * il 1 e il 15) o ogni mese. Il giorno della rata il server addebita la carta
 * tokenizzata del cliente; se non passa parte il link (rate-prelievo-cron).
 * Regole: Centralina Pro > Pagamento a rate.
 *
 * Ogni piano ha il suo contratto, IN PIU' di quello di noleggio:
 * "Autorizzazione all'addebito automatico" (Mod. SDD-01 rev. 4, parte B
 * carta), compilato e mandato in firma con DR7 Trust appena il piano nasce.
 * 15/12/2026 (direzione): per le auto anche il contratto di VENDITA (anticipo,
 * rate, riscatto finale), con i dati del libretto e i km chiesti qui sotto.
 *
 * Due modi:
 *  - prenotazione gia' salvata (bookingId): le rate si creano col pulsante;
 *  - prenotazione nuova (onBozza): il piano si sceglie qui e si crea subito
 *    dopo il Salva della prenotazione (ReservationsTab).
 * Tabella non ancora creata = il riquadro non compare.
 */

interface Rata {
  id: string
  piano_id: string | null
  numero: number
  scadenza: string
  importo_cents: number
  stato: 'da_pagare' | 'in_lavorazione' | 'pagata' | 'annullata'
  contract_id: string | null
  carta_esito: string | null
  link_inviato_at: string | null
  pagata_con: string | null
  pagata_at: string | null
}

interface Piano {
  id: string
  numero_pratica: number
  riferimento_mandato: string
  stato: 'attivo' | 'annullato'
  documento_url: string | null
  firma_request_id: string | null
  firma_inviata_at: string | null
  firma_errore: string | null
  carta_etichetta: string | null
  contract_id: string | null
  iban?: string | null
}

const euro = (cents: number) => `€ ${(cents / 100).toLocaleString('it-IT', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
const dataIt = (iso: string | null) => {
  if (!iso) return '—'
  const d = iso.length === 10 ? new Date(`${iso}T12:00:00Z`) : new Date(iso)
  return d.toLocaleDateString('it-IT', { day: '2-digit', month: '2-digit', year: 'numeric', timeZone: 'Europe/Rome' })
}
// 11/12/2026: "Nuova carta" = link di verifica a 0 euro al cliente dopo il contratto.
const NUOVA_CARTA = '__nuova__'
const centesimi = (v: string) => Math.round((parseFloat(String(v).replace(',', '.')) || 0) * 100)

export default function PianoRateBox({ bookingId, customerId, totaleEur, pagatoEur, onBozza, onAcconto, veicolo, kmConsegna }: {
  bookingId?: string | null
  customerId?: string | null
  totaleEur: number
  pagatoEur: number
  /** Prenotazione nuova: il piano scelto (null = nessun piano) si crea dopo il Salva. */
  onBozza?: (bozza: BozzaPianoRate | null) => void
  /** 11/12/2026: acconto scritto nel riquadro = Importo Pagato e stato pagamento della prenotazione. */
  onAcconto?: (eur: string) => void
  /** Auto della flotta: attiva il contratto di vendita. Assente su Mare, Aria e Soggiorni. */
  veicolo?: { id: string; targa: string } | null
  kmConsegna?: string
}) {
  const modoBozza = !bookingId
  const [disponibile, setDisponibile] = useState<boolean | null>(null)
  const [rate, setRate] = useState<Rata[]>([])
  const [piani, setPiani] = useState<Piano[]>([])
  const [config, setConfig] = useState<ConfigRate>(CONFIG_RATE_DEFAULT)
  const [carte, setCarte] = useState<{ contractId: string; etichetta: string }[]>([])
  // 11/12/2026 (direzione): il riquadro e' gia' aperto, senza cliccare "Imposta rate".
  const [aperto, setAperto] = useState(true)
  const [acconto, setAcconto] = useState(() => String(pagatoEur || 0))
  // 11/12/2026 (direzione): rate a gruppi col "+", es. 5 da 500 e poi 4 da 280.
  // Il primo gruppo e' l'"Importo di ogni rata" di prima. Numero vuoto sull'ultimo = fino al resto.
  const [gruppi, setGruppi] = useState<{ n: string; importo: string }[]>([{ n: '', importo: '' }])
  const importoRata = gruppi[0]?.importo || ''
  // Scadenze cambiate a mano, per posizione nel calendario (0 = prima rata).
  const [dateMano, setDateMano] = useState<Record<number, string>>({})
  const [frequenza, setFrequenza] = useState<Frequenza>('mensile')
  const [giorno, setGiorno] = useState(new Date().getDate())
  const [giorno2, setGiorno2] = useState(15)
  const [inizio, setInizio] = useState(oggiRoma())
  const [carta, setCarta] = useState('')
  // 15/12/2026 (direzione): IBAN da addebitare al posto della carta.
  const [conIban, setConIban] = useState(false)
  const [iban, setIban] = useState<DatiIban>(IBAN_VUOTO)
  // 15/12/2026 (direzione): contratto di vendita, quello che il gestionale non sa gia'.
  const [riscatto, setRiscatto] = useState('')
  const [riscattoData, setRiscattoData] = useState('')
  const [anticipoData, setAnticipoData] = useState(oggiRoma())
  const [telaio, setTelaio] = useState('')
  const [immatricolazione, setImmatricolazione] = useState('')
  const [km, setKm] = useState(() => (kmConsegna || '').replace(/\D/g, ''))
  const [vendita, setVendita] = useState<VenditaSalvata | null>(null)
  const [salvataggio, setSalvataggio] = useState(false)
  const [invioId, setInvioId] = useState<string | null>(null)

  const carica = useCallback(async () => {
    if (!bookingId) {
      // Prenotazione nuova: basta sapere che la tabella esiste.
      const { error } = await supabase.from('booking_rate').select('id').limit(1)
      setDisponibile(!error)
      return
    }
    const { data, error } = await supabase
      .from('booking_rate')
      .select('id, piano_id, numero, scadenza, importo_cents, stato, contract_id, carta_esito, link_inviato_at, pagata_con, pagata_at')
      .eq('booking_id', bookingId)
      .order('numero', { ascending: true })
    if (error) {
      // Migrazione 20261211_booking_rate non ancora eseguita: niente riquadro.
      console.warn('[rate] tabella booking_rate non disponibile:', error.message)
      setDisponibile(false)
      return
    }
    setRate((data || []) as Rata[])
    setDisponibile(true)
    const { data: p, error: eP } = await supabase
      .from('booking_rate_piani')
      .select('id, numero_pratica, riferimento_mandato, stato, documento_url, firma_request_id, firma_inviata_at, firma_errore, carta_etichetta, contract_id')
      .eq('booking_id', bookingId)
      .order('numero_pratica', { ascending: true })
    const lista = eP ? [] : ((p || []) as Piano[])
    const suConto = await pianiSuConto(supabase, lista.map(x => x.id)).catch(() => new Map<string, string>())
    setPiani(lista.map(x => ({ ...x, iban: suConto.get(x.id) || null })))
    const { data: pren } = await supabase.from('bookings').select('booking_details').eq('id', bookingId).maybeSingle()
    setVendita(((pren?.booking_details as Record<string, unknown> | null)?.vendita_rate as VenditaSalvata | undefined) || null)
  }, [bookingId])

  useEffect(() => { void carica() }, [carica])

  useEffect(() => {
    supabase.from('centralina_pro_config').select('config').eq('id', 'main').maybeSingle()
      .then(({ data }) => setConfig(normalizzaConfigRate(((data?.config as Record<string, unknown>) || {})[RATE_CONFIG_KEY])))
  }, [])

  useEffect(() => {
    if (!customerId) { setCarte([]); setCarta(NUOVA_CARTA); return }
    supabase.from('customers_extended').select('metadata').eq('id', customerId).maybeSingle()
      .then(({ data }) => {
        // Solo carte tokenizzate e addebitabili: una carta "non addebitabile"
        // (pagata senza tokenizzazione, 01/09-09/10) farebbe fallire ogni rata.
        const lista = listCardsFromMetadata(data?.metadata).filter(c => !c.nonAddebitabile).map(c => ({
          contractId: c.contractId,
          // Carta senza numero leggibile (Nexi non l'ha mai restituito): niente codice interno a schermo.
          etichetta: [c.maskedPan, c.circuit || c.brand].filter(Boolean).join(' · ') || 'Carta salvata (numero non disponibile)',
          predefinita: c.isDefault,
        }))
        setCarte(lista)
        const pred = lista.find(c => c.predefinita) || lista[0]
        setCarta(pred ? pred.contractId : NUOVA_CARTA)
      })
  }, [customerId])

  const veicoloId = veicolo?.id || null
  useEffect(() => {
    setTelaio(''); setImmatricolazione('')
    if (!veicoloId) return
    let attivo = true
    supabase.from('vehicles').select('chassis_number, metadata').eq('id', veicoloId).maybeSingle().then(({ data }) => {
      if (!attivo || !data) return
      const meta = (data.metadata || {}) as Record<string, string | undefined>
      setTelaio(String(data.chassis_number || meta.chassis_number || meta.telaio || '').toUpperCase().replace(/[^A-Z0-9]/g, ''))
      setImmatricolazione(meta.prima_immatricolazione || '')
    })
    return () => { attivo = false }
  }, [veicoloId])

  function leggiLibretto(d: DatiLibretto) {
    const targa = (veicolo?.targa || '').toUpperCase().replace(/[^A-Z0-9]/g, '')
    if (d.targa && targa && d.targa !== targa) {
      toast.error(`Il libretto e' di un'altra auto: targa ${d.targa}, sulla prenotazione ${targa}`, { duration: 9000 })
      return
    }
    if (d.telaio) setTelaio(d.telaio)
    if (d.immatricolazione) setImmatricolazione(d.immatricolazione)
    const mancano = [!d.telaio && 'telaio', !d.immatricolazione && 'prima immatricolazione'].filter(Boolean)
    if (mancano.length) toast.error(`Non letto dal libretto: ${mancano.join(' e ')}. Controlla e scrivi a mano.`, { duration: 8000 })
    else toast.success('Libretto letto: telaio e prima immatricolazione compilati')
  }

  const riscattoCents = veicoloId ? centesimi(riscatto) : 0
  const restoCents = Math.max(0, Math.round(totaleEur * 100) - Math.round(pagatoEur * 100))
  const anteprima = useMemo(() => {
    const base = calcolaPianoAGruppi({
      gruppi: gruppi.map(g => ({ n: Math.round(Number(g.n)) || null, importoCents: centesimi(g.importo) })),
      restoCents: Math.max(0, restoCents - riscattoCents), frequenza, giorno, giorno2, inizio,
    })
    // Scadenze a mano, poi in ordine di data e rinumerate.
    return base
      .map((r, i) => ({ ...r, posizione: i, scadenza: dateMano[i] || r.scadenza }))
      .sort((a, b) => a.scadenza.localeCompare(b.scadenza) || a.posizione - b.posizione)
      .map((r, i) => ({ ...r, numero: i + 1 }))
  }, [restoCents, riscattoCents, gruppi, frequenza, giorno, giorno2, inizio, dateMano])
  const totalePianoCents = anteprima.reduce((t, r) => t + r.importo_cents, 0) + riscattoCents
  const anticipoCents = Math.round(pagatoEur * 100)
  const datiVendita = useMemo<DatiVendita>(() => ({
    telaio, immatricolazione, km, anticipoCents, anticipoData: anticipoCents > 0 ? anticipoData : '',
    riscattoCents, riscattoData: riscattoCents > 0 ? riscattoData : '',
  }), [telaio, immatricolazione, km, anticipoCents, anticipoData, riscattoCents, riscattoData])
  // Auto: il contratto di vendita c'e' sempre, salvo piani che il modello non prevede.
  const venditaEsclusa = veicoloId
    ? venditaNonPossibile({ conIban, rate: anteprima, giorni: frequenza === 'due_volte_mese' ? [giorno, giorno2] : frequenza === 'mensile' ? [giorno] : [] })
    : null
  const conVendita = !!veicoloId && !venditaEsclusa

  const bozza = useMemo<BozzaPianoRate | null>(() => {
    if (!aperto || !anteprima.length || anteprima.length > config.max_rate) return null
    const rateBase = anteprima.map(({ numero, scadenza, importo_cents }) => ({ numero, scadenza, importo_cents }))
    const problemaRiscatto = riscattoCents > 0 && (!riscattoData || rateBase.some(r => r.scadenza >= riscattoData))
      ? 'il riscatto finale vuole una data dopo l\'ultima rata' : null
    return {
      rataCents: centesimi(importoRata),
      frequenza,
      giorno,
      giorno2: frequenza === 'due_volte_mese' ? giorno2 : null,
      contractId: !conIban && carta && carta !== NUOVA_CARTA ? carta : null,
      cartaEtichetta: conIban ? null : carte.find(c => c.contractId === carta)?.etichetta || null,
      nuovaCarta: !conIban && carta === NUOVA_CARTA,
      iban: conIban ? iban : null,
      // Il riscatto e' l'ultima quota del prezzo: si addebita come le rate.
      rate: riscattoCents > 0 ? [...rateBase, { numero: rateBase.length + 1, scadenza: riscattoData, importo_cents: riscattoCents }] : rateBase,
      vendita: conVendita ? datiVendita : null,
      problema: problemaRiscatto || (conVendita ? erroreVendita(datiVendita, rateBase, restoCents) : null),
    }
  }, [aperto, anteprima, config.max_rate, importoRata, frequenza, giorno, giorno2, carta, carte, conIban, iban, conVendita, datiVendita, restoCents, riscattoCents, riscattoData])

  // Prenotazione nuova: il piano scelto sale a ReservationsTab, che lo crea dopo il Salva.
  // Niente azzeramento allo smontaggio: un passaggio di conferma (OTP, avvisi)
  // che nasconde il modulo prima dell'insert faceva perdere il piano. Lo
  // azzera ReservationsTab quando apre una prenotazione nuova.
  // 11/12/2026: anche in modifica il piano compilato sale al Salva (mai se c'e' gia' un piano in corso).
  const pianoInCorso = rate.some(r => r.stato === 'da_pagare' || r.stato === 'in_lavorazione')
  useEffect(() => { onBozza?.(pianoInCorso ? null : bozza) }, [pianoInCorso, bozza, onBozza])

  const problemaIban = conIban ? erroreIban(iban) : null
  const attive = rate.filter(r => r.stato !== 'annullata')
  // Un piano nuovo si puo' impostare quando non c'e' nessuna rata ancora da pagare.
  const inCorso = rate.some(r => r.stato === 'da_pagare' || r.stato === 'in_lavorazione')
  // I numeri continuano dopo le rate gia' esistenti (pagate o annullate restano nello storico).
  const ultimoNumero = rate.reduce((m, r) => Math.max(m, r.numero), 0)

  async function creaPiano() {
    if (!bookingId) return
    if (restoCents <= 0) return toast.error('Niente da rateizzare: Importo Pagato copre gia\' il Totale')
    if (!anteprima.length) return toast.error('Inserisci numero e importo delle rate')
    if (anteprima.length > config.max_rate) return toast.error(`Troppe rate (${anteprima.length}): il massimo in Centralina Pro e' ${config.max_rate}`)
    if (!bozza) return
    if (problemaIban) return toast.error(problemaIban)
    if (bozza.problema) return toast.error(`Pagamento a rate: ${bozza.problema}`, { duration: 8000 })
    const testo = `Creare ${bozza.rate.length} rate per ${euro(totalePianoCents)}${riscattoCents > 0 ? ' (compreso il riscatto finale)' : ''}?\n\n`
      + `${conIban ? `Ogni rata si addebita sull'IBAN ${formatIbanGroups(iban.iban)}: l'addebito lo dispone la banca, il gestionale non manda link.` : carta !== NUOVA_CARTA ? 'Ogni rata si addebita sulla carta scelta; se non passa, parte il link di pagamento.' : 'Nuova carta: dopo il contratto, al cliente parte il link per registrare la carta (verifica a 0 euro, nessun addebito).'}\n\n`
      + `Al cliente parte subito, in firma con DR7 Trust, l'Autorizzazione all'addebito automatico${conVendita ? ' e il contratto di vendita del veicolo' : ''}.\n\n`
      + 'Totale e Importo Pagato devono essere gia\' salvati sulla prenotazione.'
    if (!window.confirm(testo)) return
    setSalvataggio(true)
    try {
      const esito = await creaPianoRate(bookingId, bozza, ultimoNumero)
      toast.success(`Piano di ${esito.nRate} rate creato${esito.pratica ? ` — pratica n. ${esito.pratica}` : ''}${esito.firmaInviata ? ': contratto inviato in firma' : ''}${esito.linkCartaInviato ? ', link per la carta inviato' : ''}`)
      if (esito.avviso) toast.error(esito.avviso, { duration: 9000 })
      if (esito.vendita) {
        const v = await inviaContrattoVendita(bookingId)
        if (!v.ok) toast.error('Contratto di vendita non inviato: ' + v.errore, { duration: 9000 })
        else if (v.avviso) toast.error(v.avviso, { duration: 9000 })
        else toast.success('Contratto di vendita inviato in firma')
      }
      setAperto(false)
      await carica()
    } catch (e) {
      toast.error('Piano non creato: ' + ((e as Error).message || ''))
    } finally {
      setSalvataggio(false)
    }
  }

  async function annullaPiano() {
    if (!bookingId) return
    if (!window.confirm('Annullare tutte le rate non ancora pagate? Le rate pagate restano.')) return
    const { error } = await supabase.from('booking_rate').update({ stato: 'annullata' }).eq('booking_id', bookingId).eq('stato', 'da_pagare')
    if (error) return toast.error('Annullamento non riuscito: ' + error.message)
    await supabase.from('booking_rate_piani').update({ stato: 'annullato' }).eq('booking_id', bookingId).eq('stato', 'attivo')
    toast.success('Rate non pagate annullate')
    await carica()
  }

  async function contratto(p: Piano, invia: boolean) {
    if (invia && !window.confirm(`Mandare di nuovo in firma l'Autorizzazione all'addebito ${p.riferimento_mandato}?`)) return
    setInvioId(p.id)
    try {
      const esito = await inviaContrattoRate(p.id, invia)
      if (!esito.ok) return toast.error('Contratto non generato: ' + esito.errore)
      if (invia) toast.success('Contratto delle rate inviato in firma')
      else if (esito.documentoUrl) window.open(esito.documentoUrl, '_blank', 'noopener')
      await carica()
    } finally {
      setInvioId(null)
    }
  }

  async function contrattoVendita(invia: boolean) {
    if (!bookingId || !vendita) return
    if (invia && !window.confirm('Mandare in firma il contratto di vendita del veicolo? I link di firma precedenti, non ancora firmati, non valgono piu\'.')) return
    setInvioId('vendita')
    try {
      const esito = await inviaContrattoVendita(bookingId, invia)
      if (!esito.ok) return toast.error('Contratto di vendita non generato: ' + esito.errore, { duration: 8000 })
      if (esito.avviso) toast.error(esito.avviso, { duration: 9000 })
      else if (invia) toast.success('Contratto di vendita inviato in firma')
      else if (esito.documentoUrl) window.open(esito.documentoUrl, '_blank', 'noopener')
    } finally {
      await carica()
      setInvioId(null)
    }
  }

  if (!disponibile) return null

  const stile = 'w-full bg-theme-bg-tertiary border border-theme-border-light rounded-lg px-3 py-2 text-sm text-theme-text-primary focus:outline-none focus:ring-1 focus:ring-dr7-gold'
  const opzioniGiornoMese = Array.from({ length: 31 }, (_, i) => <option key={i + 1} value={i + 1}>{`Il ${i + 1}`}</option>)
  const ibanDi = (r: Rata) => piani.find(p => p.id === r.piano_id)?.iban || null
  const pianiAttivi = piani.filter(p => p.stato === 'attivo')

  return (
    <div className="p-3 rounded-lg border border-theme-border space-y-3">
      <div className="flex items-center justify-between gap-2">
        <p className="text-xs font-bold uppercase tracking-wider text-theme-text-secondary">Pagamento a rate</p>
        {!inCorso && !aperto && (
          <button type="button" onClick={() => setAperto(true)} className="text-xs text-dr7-gold hover:underline">Imposta rate</button>
        )}
        {modoBozza && aperto && (
          <button type="button" onClick={() => setAperto(false)} className="text-xs text-theme-text-secondary hover:underline">Nessuna rata</button>
        )}
      </div>
      {!config.attivo && (
        <p className="text-xs text-amber-700 dark:text-amber-400">Addebiti automatici spenti in Centralina Pro: le rate non partono da sole.</p>
      )}

      {pianiAttivi.map(p => (
        <div key={p.id} className="flex flex-wrap items-center justify-between gap-2 text-xs bg-theme-bg-tertiary rounded-lg px-2 py-1.5">
          <span className="text-theme-text-secondary">
            Pratica n. <span className="text-theme-text-primary font-medium">{p.numero_pratica}</span> · {p.riferimento_mandato}
            {p.iban ? ` · IBAN ${formatIbanGroups(p.iban)}` : p.carta_etichetta ? ` · carta ${p.carta_etichetta}` : ' · carta: quella del primo pagamento con link'}
            {' — '}
            {p.firma_errore
              ? <span className="text-red-600 dark:text-red-400">contratto non partito: {p.firma_errore}</span>
              : p.firma_inviata_at
                ? <span>contratto in firma dal {dataIt(p.firma_inviata_at)}</span>
                : <span>contratto non ancora inviato</span>}
          </span>
          <span className="flex gap-3">
            <button type="button" disabled={invioId === p.id} onClick={() => contratto(p, false)} className="text-dr7-gold hover:underline disabled:opacity-50">Scarica contratto</button>
            <button type="button" disabled={invioId === p.id} onClick={() => contratto(p, true)} className="text-dr7-gold hover:underline disabled:opacity-50">{p.firma_inviata_at ? 'Rinvia in firma' : 'Invia in firma'}</button>
          </span>
          {vendita?.pianoId === p.id && (
            <div className="w-full flex flex-wrap items-center justify-between gap-2">
              <span className="text-theme-text-secondary">
                Contratto di vendita{' — '}
                {vendita.errore
                  ? <span className="text-red-600 dark:text-red-400">{vendita.firma_inviata_at ? '' : 'non partito: '}{vendita.errore}</span>
                  : vendita.firma_inviata_at ? <span>in firma dal {dataIt(vendita.firma_inviata_at)}</span> : <span>non ancora inviato</span>}
              </span>
              <span className="flex gap-3">
                <button type="button" disabled={invioId === 'vendita'} onClick={() => contrattoVendita(false)} className="text-dr7-gold hover:underline disabled:opacity-50">Scarica vendita</button>
                <button type="button" disabled={invioId === 'vendita'} onClick={() => contrattoVendita(true)} className="text-dr7-gold hover:underline disabled:opacity-50">{vendita.firma_inviata_at ? 'Rinvia in firma' : 'Invia in firma'}</button>
              </span>
            </div>
          )}
          {!p.iban && rate.some(r => r.stato === 'da_pagare') && (
            <div className="w-full">
              <CambiaCartaRate pianoId={p.id} customerId={customerId || null} cartaAttuale={p.contract_id} onCambiata={() => { void carica() }} />
            </div>
          )}
        </div>
      ))}

      {attive.length > 0 && (
        <>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs text-theme-text-muted">
              <thead className="text-theme-text-secondary uppercase">
                <tr><th className="py-1 pr-2">Rata</th><th className="py-1 pr-2">Scadenza</th><th className="py-1 pr-2 text-right">Importo</th><th className="py-1">Stato</th></tr>
              </thead>
              <tbody className="divide-y divide-theme-border">
                {attive.map(r => (
                  <tr key={r.id}>
                    <td className="py-1.5 pr-2">{r.numero}</td>
                    <td className="py-1.5 pr-2">{dataIt(r.scadenza)}</td>
                    <td className="py-1.5 pr-2 text-right text-theme-text-primary tabular-nums">{euro(r.importo_cents)}</td>
                    <td className="py-1.5">
                      {r.stato === 'pagata'
                        ? <span className="text-emerald-700 dark:text-emerald-400">Pagata {dataIt(r.pagata_at)}{r.pagata_con ? ` (${r.pagata_con === 'iban' ? 'IBAN' : r.pagata_con})` : ''}</span>
                        : r.stato === 'in_lavorazione'
                          ? <span>Addebito in corso</span>
                          : r.scadenza <= oggiRoma()
                            ? <span className="text-red-600 dark:text-red-400">
                                Da pagare{ibanDi(r) ? ' — addebito su IBAN' : ''}{r.carta_esito ? ` — carta: ${r.carta_esito}` : ''}{r.link_inviato_at ? ` — link inviato ${dataIt(r.link_inviato_at)}` : ''}
                              </span>
                            : <span>In programma{ibanDi(r) ? ' (IBAN)' : r.contract_id ? ' (carta)' : ' (link)'}</span>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="flex justify-between items-center text-xs">
            <span className="text-theme-text-muted">
              Pagate {euro(attive.filter(r => r.stato === 'pagata').reduce((s, r) => s + r.importo_cents, 0))} su {euro(attive.reduce((s, r) => s + r.importo_cents, 0))}
            </span>
            {attive.some(r => r.stato === 'da_pagare') && (
              <button type="button" onClick={annullaPiano} className="text-red-600 dark:text-red-400 hover:underline">Annulla rate non pagate</button>
            )}
          </div>
        </>
      )}

      {!inCorso && aperto && (
        <div className="space-y-3">
          {onAcconto && (
            <div className="sm:w-1/2">
              <label className="block text-xs text-theme-text-secondary mb-1">Acconto incassato (€)</label>
              <MoneyInput
                value={acconto}
                onChange={v => { setAcconto(v); onAcconto(v) }}
                className={stile}
              />
              <p className="text-xs text-theme-text-muted mt-1">0 se il cliente non ha versato acconto. Aggiorna da solo Importo Pagato e Stato Pagamento.</p>
            </div>
          )}
          <p className="text-xs text-theme-text-muted">
            Acconto = Importo Pagato. Da rateizzare: <span className="text-theme-text-primary font-medium">{euro(restoCents)}</span>
          </p>
          {/* 11/12/2026: prenotazione segnata Pagata (Importo Pagato = Totale) = niente
              da rateizzare, il piano non nasce. Prima il riquadro taceva. */}
          {restoCents <= 0 && (
            <p className="text-xs text-red-600 dark:text-red-400">
              Niente da rateizzare: l'Importo Pagato copre gia' il Totale. {onAcconto
                ? 'Scrivi qui sopra solo l\'acconto incassato (0 se non c\'e\').'
                : 'Metti in Importo Pagato solo l\'acconto (0 se non c\'e\'), stato pagamento Parziale o Da Saldare, e salva la prenotazione.'}
            </p>
          )}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div className="sm:col-span-2 space-y-2">
              {gruppi.map((g, i) => (
                <div key={i} className="grid grid-cols-[1fr_1fr_auto] gap-2 items-end">
                  <div>
                    <label className="block text-xs text-theme-text-secondary mb-1">{i === 0 ? 'Numero di rate' : `Poi, numero di rate`}</label>
                    <input
                      type="text" inputMode="numeric" value={g.n}
                      placeholder={i === gruppi.length - 1 ? 'fino al resto' : ''}
                      onChange={e => { const v = e.target.value.replace(/\D/g, ''); setGruppi(prev => prev.map((x, k) => k === i ? { ...x, n: v } : x)); setDateMano({}) }}
                      className={stile}
                    />
                  </div>
                  <div>
                    <label className="block text-xs text-theme-text-secondary mb-1">Importo di ogni rata (€)</label>
                    <MoneyInput value={g.importo} onChange={v => { setGruppi(prev => prev.map((x, k) => k === i ? { ...x, importo: v } : x)); setDateMano({}) }} className={stile} />
                  </div>
                  {gruppi.length > 1 ? (
                    <button type="button" title="Togli" onClick={() => { setGruppi(prev => prev.filter((_, k) => k !== i)); setDateMano({}) }}
                      className="px-2.5 py-2 rounded-lg text-xs border border-theme-border text-theme-text-secondary hover:bg-theme-bg-hover">−</button>
                  ) : <span />}
                </div>
              ))}
              <button type="button" onClick={() => { setGruppi(prev => [...prev, { n: '', importo: '' }]); setDateMano({}) }}
                className="px-3 py-1.5 rounded-lg text-xs border border-theme-border text-theme-text-primary hover:bg-theme-bg-hover">
                + Aggiungi rate con un altro importo
              </button>
              <p className="text-xs text-theme-text-muted">Es. 5 rate da 500 e poi 4 da 280. Numero vuoto sull'ultima riga = rate fino a coprire il resto.</p>
            </div>
            <div>
              <label className="block text-xs text-theme-text-secondary mb-1">Frequenza</label>
              <select
                value={frequenza}
                onChange={e => {
                  const f = e.target.value as Frequenza
                  setFrequenza(f)
                  if (f === 'due_volte_mese') { setGiorno(1); setGiorno2(15) }
                  else setGiorno(f === 'mensile' ? new Date().getDate() : ((new Date().getDay() + 6) % 7) + 1)
                }}
                className={stile}
              >
                {/* 11/12/2026 (direzione): "Ogni 2 settimane" tolto, si usa "Due volte al mese" (es. il 1 e il 15).
                    Resta nel codice per i piani gia' creati. */}
                {(Object.keys(ETICHETTE_FREQUENZA) as Frequenza[]).filter(f => f !== 'bisettimanale' || f === frequenza).map(f => <option key={f} value={f}>{ETICHETTE_FREQUENZA[f]}</option>)}
              </select>
            </div>
            {frequenza === 'due_volte_mese' ? (
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="block text-xs text-theme-text-secondary mb-1">Primo giorno</label>
                  <select value={giorno} onChange={e => setGiorno(Number(e.target.value))} className={stile}>{opzioniGiornoMese}</select>
                </div>
                <div>
                  <label className="block text-xs text-theme-text-secondary mb-1">Secondo giorno</label>
                  <select value={giorno2} onChange={e => setGiorno2(Number(e.target.value))} className={stile}>{opzioniGiornoMese}</select>
                </div>
              </div>
            ) : frequenza !== 'giornaliero' && (
              <div>
                <label className="block text-xs text-theme-text-secondary mb-1">{frequenza === 'mensile' ? 'Giorno del mese' : 'Giorno della settimana'}</label>
                <select value={giorno} onChange={e => setGiorno(Number(e.target.value))} className={stile}>
                  {frequenza === 'mensile'
                    ? opzioniGiornoMese
                    : GIORNI_SETTIMANA.map((g, i) => <option key={g} value={i + 1}>{g}</option>)}
                </select>
              </div>
            )}
            <div>
              <label className="block text-xs text-theme-text-secondary mb-1">Prima rata a partire dal</label>
              <EuropeanDateInput value={inizio} onChange={setInizio} className={stile} />
            </div>
            <div className="sm:col-span-2">
              <label className="block text-xs text-theme-text-secondary mb-1">Carta da addebitare</label>
              <select value={carta} disabled={conIban} onChange={e => setCarta(e.target.value)} className={`${stile} disabled:opacity-50`}>
                {carte.map(c => <option key={c.contractId} value={c.contractId}>{c.etichetta}</option>)}
                <option value={NUOVA_CARTA}>Nuova carta: link al cliente per registrarla (0 €)</option>
              </select>
              {!conIban && carta === NUOVA_CARTA && (
                <p className="text-xs text-theme-text-muted mt-1">
                  Al Salva parte il contratto delle rate e subito dopo il link per la carta (verifica a 0 euro, nessun addebito).
                  Quando il cliente la registra diventa la carta di tutte le rate.
                </p>
              )}
            </div>
            <div className="sm:col-span-2 space-y-2">
              <label className="flex items-center gap-2 text-sm text-theme-text-primary cursor-pointer">
                <input type="checkbox" checked={conIban} onChange={e => setConIban(e.target.checked)} />
                IBAN da addebitare
              </label>
              {conIban && (
                <div className="p-3 rounded-lg border border-theme-border grid grid-cols-1 sm:grid-cols-2 gap-3">
                  {([
                    ['iban', 'IBAN di addebito', 'IT...'],
                    ['bic', 'BIC (facoltativo)', ''],
                    ['titolare', 'Titolare del conto, se diverso dal cliente', ''],
                    ['titolareCf', 'C.F. del titolare, se diverso dal cliente', ''],
                  ] as const).map(([k, etichetta, esempio]) => (
                    <div key={k}>
                      <label className="block text-xs text-theme-text-secondary mb-1">{etichetta}</label>
                      <input
                        type="text" autoComplete="off" value={iban[k]} placeholder={esempio}
                        onChange={e => { const v = e.target.value; setIban(prev => ({ ...prev, [k]: k === 'titolare' ? v : v.toUpperCase() })) }}
                        onBlur={k === 'iban' ? () => setIban(prev => ({ ...prev, iban: formatIbanGroups(prev.iban) })) : undefined}
                        className={stile}
                      />
                    </div>
                  ))}
                  {problemaIban && iban.iban && <p className="sm:col-span-2 text-xs text-red-600 dark:text-red-400">{problemaIban}</p>}
                  <p className="sm:col-span-2 text-xs text-theme-text-muted">
                    L'addebito lo dispone la banca: da qui non partono ne' carta ne' link. Quando l'incasso arriva, segnalo in Amministrazione, Pagamenti a rate.
                    {iban.titolare.trim() && ' Il conto e\' di un altro: sul modulo deve firmare anche il titolare.'}
                  </p>
                </div>
              )}
            </div>
          </div>

          {veicoloId && (
            <div className="p-3 rounded-lg border border-theme-border space-y-3">
              <p className="text-xs font-bold uppercase tracking-wider text-theme-text-secondary">Contratto di vendita</p>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs text-theme-text-secondary mb-1">Riscatto finale (€, vuoto se non c'e')</label>
                  <MoneyInput value={riscatto} onChange={v => { setRiscatto(v); setDateMano({}) }} className={stile} />
                </div>
                {riscattoCents > 0 && (
                  <div>
                    <label className="block text-xs text-theme-text-secondary mb-1">Riscatto da versare entro il</label>
                    <EuropeanDateInput value={riscattoData} onChange={setRiscattoData} className={stile} />
                  </div>
                )}
              </div>
              {venditaEsclusa ? (
                <p className="text-xs text-amber-700 dark:text-amber-400">
                  Con questo piano il contratto di vendita NON parte: {venditaEsclusa}. Noleggio e autorizzazione all'addebito partono comunque.
                </p>
              ) : (
                <>
                  <CaricaLibretto customerId={null} soloLettura onDati={leggiLibretto}
                    nota="Libretto dell'auto venduta, foto o PDF. Compila telaio e prima immatricolazione; oppure scrivili a mano." />
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                      <label className="block text-xs text-theme-text-secondary mb-1">Telaio</label>
                      <input type="text" autoComplete="off" maxLength={17} value={telaio} placeholder="17 caratteri"
                        onChange={e => setTelaio(e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, ''))} className={stile} />
                    </div>
                    <div>
                      <label className="block text-xs text-theme-text-secondary mb-1">Prima immatricolazione</label>
                      <EuropeanDateInput value={immatricolazione} onChange={setImmatricolazione} className={stile} />
                    </div>
                    <div>
                      <label className="block text-xs text-theme-text-secondary mb-1">Km alla consegna</label>
                      <input type="text" inputMode="numeric" autoComplete="off" value={km}
                        onChange={e => setKm(e.target.value.replace(/\D/g, ''))} className={stile} />
                    </div>
                    {anticipoCents > 0 && (
                      <div>
                        <label className="block text-xs text-theme-text-secondary mb-1">Anticipo versato il</label>
                        <EuropeanDateInput value={anticipoData} onChange={setAnticipoData} className={stile} />
                      </div>
                    )}
                  </div>
                  <p className="text-xs text-theme-text-muted">Cliente, auto, prezzo, rate e garante si compilano da soli. Parte in firma insieme al contratto di noleggio.</p>
                </>
              )}
              {bozza?.problema && <p className="text-xs text-red-600 dark:text-red-400">Da completare: {bozza.problema}.</p>}
            </div>
          )}

          {anteprima.length > 0 && (
            <div className="text-xs text-theme-text-muted bg-theme-bg-tertiary rounded-lg p-2 max-h-40 overflow-y-auto">
              {anteprima.map(r => (
                <div key={r.posizione} className="flex items-center justify-between gap-2 py-0.5">
                  <span className="flex items-center gap-2">
                    Rata {r.numero} —
                    <span className="w-32"><EuropeanDateInput value={r.scadenza} onChange={v => setDateMano(prev => ({ ...prev, [r.posizione]: v }))} className={stile} /></span>
                  </span>
                  <span className="text-theme-text-primary tabular-nums">{euro(r.importo_cents)}</span>
                </div>
              ))}
              <div className="flex justify-between pt-1 border-t border-theme-border mt-1">
                <span>{riscattoCents > 0 ? `Totale rate + riscatto ${euro(riscattoCents)}` : 'Totale rate'}</span>
                <span className="text-theme-text-primary tabular-nums">{euro(totalePianoCents)}</span>
              </div>
              {totalePianoCents !== restoCents && (
                <p className="text-amber-600 dark:text-amber-400 pt-1">
                  Le rate fanno {euro(totalePianoCents)}, da rateizzare {euro(restoCents)}: differenza {euro(Math.abs(totalePianoCents - restoCents))}.
                </p>
              )}
              {anteprima.length > config.max_rate && (
                <p className="text-red-600 dark:text-red-400 pt-1">Oltre il massimo di {config.max_rate} rate (Centralina Pro).</p>
              )}
            </div>
          )}

          {modoBozza ? (
            <p className="text-xs text-theme-text-muted">
              {bozza
                ? `${bozza.rate.length} rate: si creano al Salva della prenotazione e partono in firma insieme il contratto di noleggio, ${conVendita ? 'il contratto di vendita e ' : ''}l'Autorizzazione all'addebito automatico.`
                : restoCents <= 0 ? 'Nessuna rata verra\' creata: niente da rateizzare.' : 'Inserisci numero e importo delle rate per vedere il piano.'}
            </p>
          ) : (
            <>
            <p className="text-xs text-theme-text-muted">
              {bozza
                ? `${bozza.rate.length} rate: si creano al Salva della prenotazione (o subito con il tasto qui sotto) e parte in firma l'Autorizzazione all'addebito automatico${conVendita ? ', con il contratto di vendita' : ''}.`
                : restoCents <= 0 ? 'Nessuna rata verra\' creata: niente da rateizzare.' : 'Inserisci numero e importo delle rate per vedere il piano.'}
            </p>
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setAperto(false)} className="px-3 py-1.5 rounded-lg text-xs border border-theme-border text-theme-text-secondary hover:bg-theme-bg-hover">Chiudi</button>
              <button
                type="button"
                onClick={creaPiano}
                disabled={salvataggio || !anteprima.length}
                className="px-3 py-1.5 rounded-lg text-xs font-medium bg-dr7-gold text-white hover:opacity-90 disabled:opacity-50"
              >
                {salvataggio ? 'Creazione...' : `Crea ${anteprima.length || ''} rate`}
              </button>
            </div>
            </>
          )}
        </div>
      )}
    </div>
  )
}
