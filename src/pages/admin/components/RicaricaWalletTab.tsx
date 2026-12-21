import { useState, useEffect, useMemo } from 'react'
import { supabase } from '../../../supabaseClient'
import { fetchAllRows } from '../../../utils/fetchAllRows'
import { authFetch } from '../../../utils/authFetch'
import { ScheletroTabella } from '../../../components/Scheletro'
import toast from 'react-hot-toast'
import BarraRicerca from '../../../components/admin/BarraRicerca'
import { corrispondeRicerca } from '../../../utils/ricerca'
import { caricaCategorieVeicoli, type CategoriaVeicolo } from '../../../utils/messaggioCodiceSconto'

/**
 * RICARICA WALLET — Marketing > Wallet (16/09/2026)
 *
 * Caricare credito a UNA PERSONA si fa dalla scheda del cliente, in
 * Clienti > Credit Wallet. Qui si fa il resto: la stessa cosa a MOLTE
 * persone in una volta, che e' un'azione di marketing — una promozione, un
 * omaggio a chi non prenota da mesi, un buono lavaggio a tutti.
 *
 * Due modi, e la differenza conta:
 *   - senza scadenza e senza servizi -> e' una ricarica normale, finisce nel
 *     SALDO del cliente, spendibile su tutto e per sempre;
 *   - con una scadenza o dei servizi -> e' credito VINCOLATO: vive in un lotto
 *     suo, si consuma PRIMA del saldo (a partire da quello che scade prima) e
 *     su un servizio che non e' il suo non si spende affatto.
 *
 * Le regole di spesa stanno tutte nel database (dr7_wallet_*): qui si decide
 * solo chi riceve cosa.
 */

interface LottoVincolato {
  id: string
  user_id: string
  importo: number
  residuo: number
  scadenza: string | null
  servizi: string[] | null
  descrizione: string | null
  created_at: string
}

interface ClienteWallet {
  user_id: string
  nome: string
  email: string | null
  telefono?: string | null
  saldo: number
}

const SERVIZI_WALLET: { id: string; label: string }[] = [
  { id: 'rental', label: 'Noleggio Terra' },
  { id: 'boat_rental', label: 'Noleggio Mare' },
  { id: 'heli_rental', label: 'Noleggio Aria' },
  { id: 'stay_rental', label: 'Soggiorni & Ospitalita' },
  { id: 'car_wash', label: 'Lavaggio & Meccanica' },
]

// 25/11/2026 (direzione, vocale di Valerio): gli stessi vincoli del codice
// sconto. Oltre ai servizi, il credito puo' valere solo per certe CATEGORIE di
// veicoli di Centralina Pro (voce 'cat:<id>', es. 'cat:urban' = Hypercar),
// solo sul noleggio Terra. La regola vera sta nel database
// (dr7_wallet_lotto_vale): qui si sceglie e si mostra.
function etichettaVoce(x: string, categorie: CategoriaVeicolo[]): string {
  if (x.startsWith('cat:')) {
    const id = x.slice(4).toLowerCase()
    return categorie.find(c => c.id.toLowerCase() === id)?.label || id
  }
  return SERVIZI_WALLET.find(s => s.id === x)?.label || x
}

// 23/10/2026 (direzione): il WhatsApp al cliente quando riceve il credito.
// Template Pro pro_marketing_wallet_credito: si modifica qui (come il
// messaggio dell'Immondizia) e in Messaggi di Sistema Pro, e' la stessa riga.
// L'invio lo fa customer-wallet-admin con la coda delle campagne marketing.
const CHIAVE_MESSAGGIO = 'pro_marketing_wallet_credito'
const MESSAGGIO_DEFAULT = `Ciao {nome}!

Ti abbiamo regalato *€{importo}* di credito nel tuo DR7 Wallet.

Vale su: {servizi}
Scadenza: {scadenza}

Lo trovi gia' nel tuo account su dr7empire.com e lo usi al momento del pagamento.

A presto,
DR7 Empire`

interface MessaggioWallet {
  id: string | null
  message_body: string
  is_enabled: boolean
}

export default function RicaricaWalletTab() {
  const [clienti, setClienti] = useState<ClienteWallet[]>([])
  const [caricamento, setCaricamento] = useState(true)
  // Quello che e' gia' stato dato: senza questo elenco un credito vincolato
  // non si vedeva da nessuna parte nel gestionale — non entra nel saldo — e
  // sembrava che la ricarica non avesse funzionato.
  const [lotti, setLotti] = useState<LottoVincolato[]>([])

  const [destinatari, setDestinatari] = useState<'selezione' | 'tutti'>('selezione')
  const [selezione, setSelezione] = useState<Set<string>>(new Set())
  const [ricerca, setRicerca] = useState('')
  const [importo, setImporto] = useState('')
  const [scadenza, setScadenza] = useState('')
  const [servizi, setServizi] = useState<Set<string>>(new Set())
  const [categorie, setCategorie] = useState<CategoriaVeicolo[]>([])
  useEffect(() => {
    let vivo = true
    caricaCategorieVeicoli().then(l => { if (vivo) setCategorie(l) }).catch(() => {})
    return () => { vivo = false }
  }, [])
  const [descrizione, setDescrizione] = useState('')
  // 21/12/2026 (direzione): condizioni d'uso come nel Codice Sconto.
  const [condizioni, setCondizioni] = useState('')
  const [natura, setNatura] = useState<'bonus' | 'real'>('bonus')
  const [invio, setInvio] = useState(false)
  const [messaggio, setMessaggio] = useState<MessaggioWallet>({ id: null, message_body: MESSAGGIO_DEFAULT, is_enabled: true })
  const [salvataggioMsg, setSalvataggioMsg] = useState(false)
  const [inviaMessaggio, setInviaMessaggio] = useState(true)

  useEffect(() => { caricaClienti() }, [])
  useEffect(() => { caricaMessaggio() }, [])

  async function caricaMessaggio() {
    const { data } = await supabase
      .from('system_messages')
      .select('id, message_body, is_enabled')
      .eq('message_key', CHIAVE_MESSAGGIO)
      .maybeSingle()
    if (data) setMessaggio({ id: data.id, message_body: data.message_body || '', is_enabled: data.is_enabled !== false })
  }

  // La riga non esiste finche' non si salva la prima volta: la si crea col
  // testo scritto qui, cosi' compare anche in Messaggi di Sistema Pro.
  async function salvaMessaggio(m: MessaggioWallet = messaggio): Promise<boolean> {
    // 24/11/2026: dal 23/10 il testo salvato aveva {50}, {NOLEGGIO} e
    // {26 Novembre} al posto di {importo}, {servizi}, {scadenza}: ogni cliente
    // riceveva "€{50}" qualunque fosse il regalo. Prima di salvare si avvisa.
    const ammessi = new Set(['nome', 'importo', 'servizi', 'scadenza'])
    const estranei = [...new Set((m.message_body.match(/\{[^{}]*\}/g) || []).filter(x => !ammessi.has(x.slice(1, -1).trim())))]
    const mancanti = ['importo', 'servizi', 'scadenza'].filter(k => !m.message_body.includes(`{${k}}`))
    if (estranei.length > 0 || mancanti.length > 0) {
      const righe = [
        estranei.length > 0 ? `Queste parti non verranno sostituite e il cliente le leggera' cosi': ${estranei.join(', ')}` : '',
        mancanti.length > 0 ? `Mancano: ${mancanti.map(k => `{${k}}`).join(', ')} (importo, servizi e scadenza veri di ogni invio)` : '',
        'Salvare comunque?',
      ].filter(Boolean)
      if (!window.confirm(righe.join('\n\n'))) return false
    }
    setSalvataggioMsg(true)
    const campi = { message_body: m.message_body, is_enabled: m.is_enabled }
    const { data, error } = m.id
      ? await supabase.from('system_messages').update(campi).eq('id', m.id).select('id')
      : await supabase.from('system_messages').insert({
          ...campi,
          message_key: CHIAVE_MESSAGGIO,
          label: 'Wallet Marketing: credito regalato',
          description: 'WhatsApp al cliente quando riceve credito da Marketing > Wallet — token: {nome}, {importo}, {servizi}, {scadenza}',
          is_automatic: false,
          include_header: false,
          trigger_event: 'manual',
          trigger_offset_hours: 0,
          send_hour: 9,
          target_category: 'all',
        }).select('id')
    setSalvataggioMsg(false)
    if (error) { toast.error('Errore: ' + error.message); return false }
    if (!data || data.length === 0) { toast.error('Nessuna riga salvata (permessi?)'); return false }
    setMessaggio({ ...m, id: data[0].id })
    return true
  }

  async function caricaClienti() {
    setCaricamento(true)
    try {
      // Chi ha un account sito: e' l'unico che puo' avere un wallet. Si parte
      // dalle schede clienti e si aggiunge chi ha gia' un saldo ma non ha una
      // scheda (iscritti al sito senza profilo compilato).
      // 27/10/2026: tutto a pagine. PostgREST si ferma a 1000 righe senza
      // errore: oltre le prime 1000 schede i clienti non comparivano qui.
      const [{ data: schede }, { data: saldi }] = await Promise.all([
        fetchAllRows((from, to) => supabase.from('customers_extended')
          .select('id, user_id, nome, cognome, email, telefono')
          .not('user_id', 'is', null)
          .order('id', { ascending: true })
          .range(from, to)),
        fetchAllRows((from, to) => supabase.from('user_credit_balance')
          .select('user_id, balance')
          .order('user_id', { ascending: true })
          .range(from, to), { dedupeById: false }),
      ])

      const perUtente = new Map<string, ClienteWallet>()
      for (const s of schede || []) {
        const uid = String((s as { user_id: string }).user_id)
        if (!uid || perUtente.has(uid)) continue
        const nome = [(s as { nome?: string }).nome, (s as { cognome?: string }).cognome]
          .filter(Boolean).join(' ').trim()
        perUtente.set(uid, {
          user_id: uid,
          nome: nome || (s as { email?: string }).email || 'Senza nome',
          email: (s as { email?: string }).email || null,
          telefono: (s as { telefono?: string }).telefono || null,
          saldo: 0,
        })
      }
      for (const b of saldi || []) {
        const uid = String((b as { user_id: string }).user_id)
        const saldo = Number((b as { balance?: number }).balance) || 0
        const esistente = perUtente.get(uid)
        if (esistente) esistente.saldo = saldo
        else perUtente.set(uid, { user_id: uid, nome: 'Iscritto senza scheda', email: null, saldo })
      }

      setClienti([...perUtente.values()].sort((a, b) => b.saldo - a.saldo || a.nome.localeCompare(b.nome)))

      const { data: righeLotti } = await fetchAllRows((from, to) => supabase
        .from('wallet_crediti_vincolati')
        .select('id, user_id, importo, residuo, scadenza, servizi, descrizione, created_at')
        .gt('residuo', 0)
        .order('created_at', { ascending: false })
        .order('id', { ascending: true })
        .range(from, to))
      setLotti((righeLotti || []).map(l => ({
        ...(l as LottoVincolato),
        importo: Number((l as { importo: number }).importo) || 0,
        residuo: Number((l as { residuo: number }).residuo) || 0,
      })))
    } catch (err) {
      toast.error('Errore caricamento clienti: ' + (err instanceof Error ? err.message : String(err)))
    } finally {
      setCaricamento(false)
    }
  }

  // Quanto credito vincolato ha ogni cliente: va scritto sulla riga, non solo
  // in fondo alla pagina. Il saldo resta a zero e senza questo sembra che il
  // credito non sia mai arrivato.
  const vincolatoPerUtente = useMemo(() => {
    const m = new Map<string, number>()
    const oggi = new Date().toISOString().slice(0, 10)
    for (const l of lotti) {
      if (l.scadenza && l.scadenza < oggi) continue
      m.set(l.user_id, (m.get(l.user_id) || 0) + l.residuo)
    }
    return m
  }, [lotti])

  const visibili = useMemo(() => {
    if (!ricerca.trim()) return clienti.slice(0, 300)
    return clienti
      .filter(c => corrispondeRicerca(ricerca, [c.nome, c.email, c.telefono]))
      .slice(0, 300)
  }, [clienti, ricerca])

  const senzaVincoli = !scadenza && servizi.size === 0
  const quanti = destinatari === 'tutti' ? clienti.length : selezione.size

  async function assegna() {
    const valore = parseFloat(String(importo).replace(',', '.'))
    if (!Number.isFinite(valore) || valore <= 0) { toast.error('Inserisci un importo'); return }
    if (destinatari === 'selezione' && selezione.size === 0) { toast.error('Scegli almeno un cliente'); return }

    // Scrittura su molte persone: si dice prima quante sono e quanto costa.
    const dove = servizi.size === 0
      ? 'tutti i servizi'
      : [...servizi].map(x => etichettaVoce(x, categorie)).join(', ')
    const quando = scadenza ? new Date(scadenza).toLocaleDateString('it-IT') : 'nessuna scadenza'
    const conferma = window.confirm(
      `Caricare EUR ${valore.toFixed(2)} a ${quanti} cliente/i?\n\n`
      + (senzaVincoli
          ? 'Nessun vincolo: finisce nel saldo, spendibile su tutto e senza scadenza.\n'
          : `Vale su: ${dove}\nScadenza: ${quando}\n`)
      + `Totale: EUR ${(valore * quanti).toFixed(2)}`
      + (inviaMessaggio && messaggio.is_enabled ? '\n\nOgni cliente ricevera\' anche il messaggio WhatsApp.' : '\n\nNessun messaggio WhatsApp.')
    )
    if (!conferma) return

    const conMessaggio = inviaMessaggio && messaggio.is_enabled && !!messaggio.message_body.trim()
    // Il server legge il testo dal database: si salva prima quello che si
    // vede a schermo, anche se non si e' premuto "Salva messaggio".
    if (conMessaggio && !(await salvaMessaggio())) return

    setInvio(true)
    try {
      const res = await authFetch('/.netlify/functions/customer-wallet-admin', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'credito_vincolato',
          amount: valore,
          scadenza: scadenza || null,
          servizi: [...servizi],
          description: descrizione,
          condizioni: condizioni.trim() || null,
          nature: natura === 'bonus' ? 'bonus' : 'real',
          invia_messaggio: conMessaggio,
          destinatari: {
            tipo: destinatari,
            user_ids: destinatari === 'selezione' ? [...selezione] : [],
          },
        }),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok || data.error) throw new Error(data.error || `HTTP ${res.status}`)
      toast.success(`Credito caricato a ${data.destinatari} clienti (EUR ${Number(data.totale).toFixed(2)} in totale)`)
      if (conMessaggio) {
        if (data.messaggi > 0) toast.success(`WhatsApp in coda per ${data.messaggi} clienti: 50 ogni ora dalle 9 alle 21 (circa ${Math.ceil(data.messaggi / 50)} ore di invio), si segue in Campagna Marketing.`, { duration: 8000 })
        else toast.error(data.messaggi_motivo || 'Nessun WhatsApp inviato.')
      }
      setImporto('')
      setDescrizione('')
      setCondizioni('')
      setSelezione(new Set())
      caricaClienti()
    } catch (err) {
      toast.error('Errore: ' + (err instanceof Error ? err.message : String(err)))
    } finally {
      setInvio(false)
    }
  }

  async function eliminaLotto(l: LottoVincolato) {
    // Solo se non e' stato ancora speso niente: un credito gia' usato non si
    // puo' togliere senza riscrivere una prenotazione.
    if (l.residuo !== l.importo) {
      toast.error('Gia\' in parte speso: non si puo\' togliere')
      return
    }
    if (!window.confirm(`Togliere EUR ${l.importo.toFixed(2)} a questo cliente?`)) return
    const { error } = await supabase.from('wallet_crediti_vincolati').delete().eq('id', l.id)
    if (error) { toast.error('Errore: ' + error.message); return }
    toast.success('Credito tolto')
    caricaClienti()
  }

  if (caricamento) return <ScheletroTabella righe={8} colonne={4} />

  const totaleRegalo = (parseFloat(String(importo).replace(',', '.')) || 0) * quanti
  const tuttiMostratiScelti = visibili.length > 0 && visibili.every(c => selezione.has(c.user_id))

  return (
    <div className="space-y-4">
      {/* Intestazione */}
      <div>
        <h2 className="text-lg font-bold text-theme-text-primary">Ricarica Wallet</h2>
        <p className="text-sm text-theme-text-muted mt-1">
          Credito a piu' clienti in una volta. Senza scadenza e senza servizi va nel saldo ed e'
          spendibile su tutto; con una scadenza o dei servizi diventa credito vincolato, che si
          consuma prima del saldo e solo dove vale. Per un cliente solo: Clienti &gt; Credit Wallet.
        </p>
      </div>

      {/* Riepilogo: quanti scelti, quanto costa */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
        <div className="relative overflow-hidden rounded-2xl border border-emerald-500/20 bg-gradient-to-br from-emerald-500/10 via-emerald-500/5 to-transparent p-4">
          <div className="text-[10px] text-emerald-300/80 uppercase tracking-wider font-semibold">Destinatari</div>
          <div className="text-2xl lg:text-3xl font-bold text-emerald-400 mt-2.5 tabular-nums">{quanti}</div>
          <div className="text-[11px] text-theme-text-muted mt-1">
            {destinatari === 'tutti' ? 'tutti i clienti con account' : 'clienti scelti a mano'}
          </div>
        </div>
        <div className="relative overflow-hidden rounded-2xl border border-amber-500/20 bg-gradient-to-br from-amber-500/10 via-amber-500/5 to-transparent p-4">
          <div className="text-[10px] text-amber-300/80 uppercase tracking-wider font-semibold">Totale</div>
          <div className="text-2xl lg:text-3xl font-bold text-amber-400 mt-2.5 tabular-nums">
            €{totaleRegalo.toLocaleString('it-IT', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
          </div>
          <div className="text-[11px] text-theme-text-muted mt-1">importo per cliente × destinatari</div>
        </div>
        <div className="relative overflow-hidden rounded-2xl border border-purple-500/20 bg-gradient-to-br from-purple-500/10 via-purple-500/5 to-transparent p-4">
          <div className="text-[10px] text-purple-300/80 uppercase tracking-wider font-semibold">Tipo</div>
          <div className="text-lg font-bold text-purple-400 mt-3">{senzaVincoli ? 'Nel saldo' : 'Vincolato'}</div>
          <div className="text-[11px] text-theme-text-muted mt-1">
            {senzaVincoli ? 'spendibile su tutto, non scade' : 'solo dove vale, e fino alla scadenza'}
          </div>
        </div>
      </div>

      {/* A chi */}
      <div className="flex flex-wrap gap-2">
        {([
          ['selezione', `Selezione multipla${selezione.size > 0 ? ` (${selezione.size})` : ''}`],
          ['tutti', `Tutti i clienti (${clienti.length})`],
        ] as const).map(([id, label]) => (
          <button
            key={id}
            onClick={() => setDestinatari(id)}
            className={`px-4 py-2 rounded-xl text-sm border transition-colors ${
              destinatari === id
                ? 'bg-emerald-500/15 border-emerald-500/40 text-emerald-300'
                : 'bg-theme-bg-secondary border-theme-border text-theme-text-secondary hover:bg-theme-bg-hover'
            }`}
          >
            {label}
          </button>
        ))}
      </div>

      {/* Ricerca — stesso formato della tab Credit Wallet */}
      {destinatari === 'selezione' && (
        <>
          <div className="flex items-center gap-2">
            <BarraRicerca
              className="flex-1 min-w-0"
              value={ricerca}
              onChange={setRicerca}
              placeholder="Cerca cliente per nome, email o telefono..."
            />
            <button
              onClick={() => setSelezione(new Set())}
              className="shrink-0 px-3 py-1 rounded-full bg-theme-bg-tertiary border border-theme-border text-[11px] text-theme-text-secondary hover:bg-theme-bg-hover transition-colors"
            >
              Deseleziona tutti
            </button>
          </div>

          {/* Tabella clienti con le caselle */}
          <div className="bg-theme-bg-secondary border border-theme-border rounded-xl overflow-hidden">
            <div className="hidden lg:grid grid-cols-[auto_2fr_2fr_1fr] gap-4 px-5 py-3 border-b border-theme-border text-xs font-semibold text-theme-text-muted uppercase tracking-wider items-center">
              <input
                type="checkbox"
                checked={tuttiMostratiScelti}
                onChange={() => setSelezione(prev => {
                  const next = new Set(prev)
                  for (const c of visibili) { if (tuttiMostratiScelti) next.delete(c.user_id); else next.add(c.user_id) }
                  return next
                })}
                className="w-4 h-4 rounded border-theme-border bg-theme-bg-tertiary"
              />
              <span>Cliente</span>
              <span>Email</span>
              <span>Wallet</span>
            </div>

            <div className="divide-y divide-theme-border/50 max-h-[520px] overflow-y-auto">
              {visibili.map(c => {
                const scelto = selezione.has(c.user_id)
                const palettes = [
                  'bg-rose-500/20 text-rose-300 border-rose-500/40',
                  'bg-amber-500/20 text-amber-300 border-amber-500/40',
                  'bg-blue-500/20 text-blue-300 border-blue-500/40',
                  'bg-emerald-500/20 text-emerald-300 border-emerald-500/40',
                  'bg-purple-500/20 text-purple-300 border-purple-500/40',
                  'bg-cyan-500/20 text-cyan-300 border-cyan-500/40',
                ]
                let hash = 0
                for (let i = 0; i < c.user_id.length; i++) hash = (hash * 31 + c.user_id.charCodeAt(i)) | 0
                const colore = palettes[Math.abs(hash) % palettes.length]
                const iniziali = c.nome.split(/\s+/).filter(Boolean).slice(0, 2).map(x => x[0]?.toUpperCase() || '').join('') || '?'
                return (
                  <label
                    key={c.user_id}
                    className={`grid grid-cols-[auto_1fr] lg:grid-cols-[auto_2fr_2fr_1fr] gap-2 lg:gap-4 px-5 py-3 items-center cursor-pointer transition-colors ${
                      scelto ? 'bg-emerald-500/[0.06]' : 'hover:bg-white/[0.02]'
                    }`}
                  >
                    <input
                      type="checkbox"
                      checked={scelto}
                      onChange={e => setSelezione(prev => {
                        const next = new Set(prev)
                        if (e.target.checked) next.add(c.user_id); else next.delete(c.user_id)
                        return next
                      })}
                      className="w-4 h-4 rounded border-theme-border bg-theme-bg-tertiary"
                    />
                    <div className="flex items-center gap-3 min-w-0">
                      <div className={`w-10 h-10 rounded-full grid place-items-center text-sm font-bold border flex-shrink-0 ${colore}`}>
                        {iniziali}
                      </div>
                      <p className="text-sm font-semibold text-theme-text-primary truncate">{c.nome}</p>
                    </div>
                    <span className="text-sm text-theme-text-secondary truncate hidden lg:block">{c.email || '—'}</span>
                    <span className="text-sm text-theme-text-primary tabular-nums hidden lg:block">
                      €{(c.saldo + (vincolatoPerUtente.get(c.user_id) || 0)).toFixed(2)}
                      {(vincolatoPerUtente.get(c.user_id) || 0) > 0 && (
                        <span className="block text-[11px] font-normal text-teal-400">
                          di cui €{(vincolatoPerUtente.get(c.user_id) || 0).toFixed(2)} vincolato
                        </span>
                      )}
                    </span>
                  </label>
                )
              })}
              {visibili.length === 0 && (
                <div className="text-center py-16 text-theme-text-muted">Nessun cliente trovato</div>
              )}
            </div>
          </div>
        </>
      )}

      {/* Quanto, fino a quando, su cosa */}
      <div className="bg-theme-bg-secondary border border-theme-border rounded-xl p-5 space-y-4">
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div>
            <label className="text-xs text-theme-text-secondary mb-1 block">Importo per cliente (EUR)</label>
            <input
              type="text"
              inputMode="decimal"
              value={importo}
              onChange={e => setImporto(e.target.value)}
              placeholder="50,00"
              className="w-full bg-theme-bg-tertiary border border-theme-border rounded-lg px-3 py-2 text-sm text-theme-text-primary outline-none focus:border-emerald-500/50"
            />
          </div>
          <div>
            <label className="text-xs text-theme-text-secondary mb-1 block">Scadenza (ultimo giorno valido)</label>
            <input
              type="date"
              value={scadenza}
              onChange={e => setScadenza(e.target.value)}
              className="w-full bg-theme-bg-tertiary border border-theme-border rounded-lg px-3 py-2 text-sm text-theme-text-primary outline-none focus:border-emerald-500/50"
            />
            <p className="text-[11px] text-theme-text-muted mt-1">Vuoto = non scade mai.</p>
          </div>
        </div>

        <div>
          <div className="text-xs text-theme-text-secondary mb-2">Vale su</div>
          <div className="flex flex-wrap gap-2">
            {SERVIZI_WALLET.map(s => (
              <button
                key={s.id}
                onClick={() => setServizi(prev => {
                  const next = new Set(prev)
                  if (next.has(s.id)) next.delete(s.id); else next.add(s.id)
                  return next
                })}
                className={`px-3 py-1.5 rounded-lg text-xs border transition-colors ${
                  servizi.has(s.id)
                    ? 'bg-emerald-500/15 border-emerald-500/40 text-emerald-300'
                    : 'bg-theme-bg-tertiary border-theme-border text-theme-text-secondary hover:bg-theme-bg-hover'
                }`}
              >
                {s.label}
              </button>
            ))}
          </div>
          {categorie.length > 0 && (
            <>
              <div className="text-xs text-theme-text-secondary mt-4 mb-2">Oppure solo per queste categorie (Noleggio Terra)</div>
              <div className="flex flex-wrap gap-2">
                {categorie.map(c => {
                  const id = `cat:${c.id}`
                  return (
                    <button
                      key={id}
                      onClick={() => setServizi(prev => {
                        const next = new Set(prev)
                        if (next.has(id)) next.delete(id); else next.add(id)
                        return next
                      })}
                      className={`px-3 py-1.5 rounded-lg text-xs border transition-colors ${
                        servizi.has(id)
                          ? 'bg-emerald-500/15 border-emerald-500/40 text-emerald-600 dark:text-emerald-300'
                          : 'bg-theme-bg-tertiary border-theme-border text-theme-text-secondary hover:bg-theme-bg-hover'
                      }`}
                    >
                      {c.label}
                    </button>
                  )
                })}
              </div>
            </>
          )}
          <p className="text-[11px] text-theme-text-muted mt-2">
            {servizi.size === 0
              ? 'Nessun servizio scelto = vale su tutto.'
              : servizi.has('rental') && [...servizi].some(x => x.startsWith('cat:'))
                ? 'Attenzione: con "Noleggio Terra" vale su tutte le auto, le categorie scelte non restringono nulla.'
                : 'Su qualsiasi altro servizio o categoria questo credito non e spendibile.'}
          </p>
        </div>

        {senzaVincoli && (
          <div>
            <div className="text-xs text-theme-text-secondary mb-2">Natura del credito</div>
            <div className="flex flex-wrap gap-2">
              {([
                ['bonus', 'Omaggio (bonus)'],
                ['real', 'Denaro incassato'],
              ] as const).map(([id, label]) => (
                <button
                  key={id}
                  onClick={() => setNatura(id)}
                  className={`px-3 py-1.5 rounded-lg text-xs border transition-colors ${
                    natura === id
                      ? 'bg-emerald-500/15 border-emerald-500/40 text-emerald-300'
                      : 'bg-theme-bg-tertiary border-theme-border text-theme-text-secondary hover:bg-theme-bg-hover'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
            <p className="text-[11px] text-theme-text-muted mt-2">
              Una promozione e un omaggio: non e' capitale del cliente e non matura gli interessi
              del DR7 Club. "Denaro incassato" solo se quei soldi sono entrati davvero.
            </p>
          </div>
        )}

        <div>
          <label className="text-xs text-theme-text-secondary mb-1 block">Causale (la vede il cliente)</label>
          <input
            type="text"
            value={descrizione}
            onChange={e => setDescrizione(e.target.value)}
            placeholder="es. Promo lavaggio settembre"
            className="w-full bg-theme-bg-tertiary border border-theme-border rounded-lg px-3 py-2 text-sm text-theme-text-primary outline-none focus:border-emerald-500/50"
          />
        </div>
        <div>
          <label className="text-xs text-theme-text-secondary mb-1 block">Condizioni d'uso (opzionale, le vede il cliente)</label>
          <textarea
            value={condizioni}
            onChange={e => setCondizioni(e.target.value)}
            rows={2}
            maxLength={500}
            placeholder="Condizioni e restrizioni opzionali..."
            className="w-full bg-theme-bg-tertiary border border-theme-border rounded-lg px-3 py-2 text-sm text-theme-text-primary outline-none focus:border-emerald-500/50"
          />
          <p className="text-[11px] text-theme-text-muted mt-1">Compaiono nel wallet del cliente dopo la causale e nel messaggio con {'{condizioni}'}.</p>
        </div>

        {/* Messaggio WhatsApp al cliente — stesso schema del messaggio
            dell'Immondizia: testo, acceso/spento, Salva. */}
        <div className="space-y-3 p-3 rounded-lg border border-theme-border bg-theme-bg-tertiary/40">
          <div className="flex items-center justify-between gap-3">
            <div className="min-w-0">
              <div className="text-sm font-semibold text-theme-text-primary">Messaggio WhatsApp al cliente</div>
              <p className="text-xs text-theme-text-muted mt-0.5">Lo stesso messaggio di Messaggi di Sistema Pro: le modifiche fatte qui valgono anche li'.</p>
            </div>
            <button onClick={() => setMessaggio(m => ({ ...m, is_enabled: !m.is_enabled }))} title={messaggio.is_enabled ? 'Invio attivo' : 'Invio spento'}
              className={`w-10 h-5 rounded-full relative transition-colors shrink-0 ${messaggio.is_enabled ? 'bg-green-500' : 'bg-gray-600'}`}>
              <span className={`w-4 h-4 rounded-full bg-white absolute top-0.5 transition-all ${messaggio.is_enabled ? 'left-5' : 'left-0.5'}`} />
            </button>
          </div>
          <textarea
            value={messaggio.message_body}
            onChange={e => setMessaggio(m => ({ ...m, message_body: e.target.value }))}
            rows={9}
            className="w-full bg-theme-bg-tertiary border border-theme-border rounded-lg px-3 py-2 text-sm text-theme-text-primary"
          />
          <p className="text-[11px] text-theme-text-muted">
            Si sostituiscono da soli: <span className="font-mono">{'{nome}'}</span>, <span className="font-mono">{'{importo}'}</span>, <span className="font-mono">{'{servizi}'}</span>, <span className="font-mono">{'{scadenza}'}</span>, <span className="font-mono">{'{condizioni}'}</span>. Parte ai clienti con un numero in scheda, 50 ogni ora, solo dalle 9 alle 21: chi resta fuori lo riceve il giorno dopo.
          </p>
          <div className="flex flex-wrap items-center gap-3">
            <button onClick={() => void salvaMessaggio().then(ok => ok && toast.success('Messaggio salvato'))} disabled={salvataggioMsg}
              className="px-4 py-2 rounded-lg bg-dr7-gold text-black text-sm font-semibold disabled:opacity-50">
              {salvataggioMsg ? 'Salvataggio…' : 'Salva messaggio'}
            </button>
            <button onClick={() => setMessaggio(m => ({ ...m, message_body: MESSAGGIO_DEFAULT }))}
              className="text-xs text-theme-text-muted hover:text-theme-text-primary underline">
              Ripristina testo predefinito
            </button>
          </div>
          <label className="flex items-center gap-2 text-sm text-theme-text-secondary">
            <input type="checkbox" checked={inviaMessaggio} onChange={e => setInviaMessaggio(e.target.checked)} />
            Invia questo messaggio con la ricarica
          </label>
        </div>

        <button
          onClick={assegna}
          disabled={invio || quanti === 0}
          className="w-full sm:w-auto px-5 py-2.5 rounded-xl bg-emerald-500/15 border border-emerald-500/40 text-emerald-300 text-sm font-semibold hover:bg-emerald-500/25 disabled:opacity-50"
        >
          {invio
            ? 'Carico...'
            : senzaVincoli
              ? `Ricarica ${quanti} clienti`
              : `Assegna credito vincolato a ${quanti} clienti`}
        </button>
      </div>

      {/* Quello che e' gia' stato dato. Un credito vincolato non entra nel
          saldo del cliente: se non comparisse qui, nel gestionale non si
          vedrebbe da nessuna parte. */}
      {lotti.length > 0 && (
        <div className="bg-theme-bg-secondary border border-theme-border rounded-xl overflow-hidden">
          <div className="px-5 py-3 border-b border-theme-border flex items-center justify-between gap-3">
            <h3 className="text-sm font-bold text-theme-text-primary">Crediti vincolati attivi</h3>
            <span className="text-xs text-theme-text-muted tabular-nums">
              {lotti.length} · €{lotti.reduce((s2, l) => s2 + l.residuo, 0).toFixed(2)} da spendere
            </span>
          </div>
          <div className="hidden lg:grid grid-cols-[2fr_1fr_1.5fr_1.5fr_auto] gap-4 px-5 py-2 border-b border-theme-border text-xs font-semibold text-theme-text-muted uppercase tracking-wider">
            <span>Cliente</span>
            <span>Residuo</span>
            <span>Vale su</span>
            <span>Scadenza</span>
            <span></span>
          </div>
          <div className="divide-y divide-theme-border/50 max-h-96 overflow-y-auto">
            {lotti.map(l => {
              const cliente = clienti.find(c => c.user_id === l.user_id)
              const dove = !l.servizi || l.servizi.length === 0
                ? 'Tutti i servizi'
                : l.servizi.map(x => etichettaVoce(x, categorie)).join(', ')
              const scaduto = l.scadenza ? new Date(l.scadenza) < new Date(new Date().toDateString()) : false
              return (
                <div key={l.id} className="grid grid-cols-1 lg:grid-cols-[2fr_1fr_1.5fr_1.5fr_auto] gap-2 lg:gap-4 px-5 py-3 items-center text-sm">
                  <div className="min-w-0">
                    <p className="text-theme-text-primary truncate">{cliente?.nome || 'Cliente'}</p>
                    {l.descrizione && <p className="text-[11px] text-theme-text-muted truncate">{l.descrizione}</p>}
                  </div>
                  <span className="text-theme-text-primary tabular-nums">
                    €{l.residuo.toFixed(2)}
                    {l.residuo !== l.importo && (
                      <span className="text-[11px] text-theme-text-muted"> di €{l.importo.toFixed(2)}</span>
                    )}
                  </span>
                  <span className="text-theme-text-secondary text-xs">{dove}</span>
                  <span className={`text-xs ${scaduto ? 'text-red-400' : 'text-theme-text-secondary'}`}>
                    {l.scadenza ? new Date(l.scadenza).toLocaleDateString('it-IT') : 'Nessuna'}
                    {scaduto ? ' · scaduto' : ''}
                  </span>
                  <button
                    onClick={() => eliminaLotto(l)}
                    disabled={l.residuo !== l.importo}
                    title={l.residuo !== l.importo ? 'Gia\' in parte speso' : 'Togli questo credito'}
                    className="px-2 py-1 rounded-lg text-[11px] border border-theme-border bg-theme-bg-tertiary text-theme-text-secondary hover:bg-theme-bg-hover disabled:opacity-40"
                  >
                    Togli
                  </button>
                </div>
              )
            })}
          </div>
        </div>
      )}
    </div>
  )
}
