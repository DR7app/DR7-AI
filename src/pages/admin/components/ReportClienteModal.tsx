/**
 * Report Cliente — Full customer profile modal
 * Shows KPIs, booking history, wallet, documents, risk score, economic chart
 */
import { IconaCarta } from '../../../components/CartaBadge'
import { cartaDaMetadata } from '../../../utils/carteClienti'
import { useState, useEffect, useMemo, Suspense } from 'react'
import { ScheletroTesto } from '../../../components/Scheletro'
import { authFetch } from '../../../utils/authFetch'
import { supabase } from '../../../supabaseClient'
import toast from 'react-hot-toast'
import { penaliDanniPerPrenotazione, sommaAddebiti, type Addebiti, type RigaFatturaAddebito } from '../../../utils/addebitiCliente'
import { statusColorClasses } from './ClientStatusConfigSection'
import {
  avvisoClasses,
  clientStatusColor,
  loadClientStatusConfig,
  normalizeClientStatus,
  type ClientStatusDef,
} from '../../../utils/clientStatusConfig'
import { computeAnnualSpend, type TierSpendRettifica } from '../../../utils/dr7ClubTierSpend'
import LimitationOverrideModal from '../../../components/LimitationOverrideModal'
import { loadClubTiers, pickClubTier, DEFAULT_CLUB_TIERS, type ClubTierDef } from '../../../utils/dr7ClubTiers'
import { listCardsFromMetadata } from '../../../utils/nexiCards'
import CustomerAddebitoButton from './CustomerAddebitoButton'
import CardDeleteButton from './CardDeleteButton'
import lazyWithRetry from '../../../utils/lazyWithRetry'
const RateClienteSezione = lazyWithRetry(() => import('./RateClienteSezione'))
const PrevenditeClienteSezione = lazyWithRetry(() => import('./PrevenditeClienteSezione'))
import NumeroTelefono from '../../../components/NumeroTelefono'
import DateRangeFilter from '../../../components/DateRangeFilter'
import { percorsoStorage } from '../../../utils/percorsoStorage'
import { logger } from '../../../utils/logger'
import { caricaFidelityLavaggio, euroFidelity, FIDELITY_LAVAGGIO_DEFAULT, type FidelityLavaggioConfig } from '../../../utils/fidelityLavaggio'

interface ReportClienteProps {
  customerId: string
  onClose: () => void
}

interface CustomerData {
  id: string
  tipo_cliente: string
  nome?: string
  cognome?: string
  denominazione?: string
  email?: string
  telefono?: string
  codice_fiscale?: string
  partita_iva?: string
  indirizzo?: string
  numero_civico?: string
  citta_residenza?: string
  provincia_residenza?: string
  codice_postale?: string
  nazione?: string
  data_nascita?: string
  sesso?: string
  status_cliente?: string
  foto_url?: string
  source?: string
  created_at: string
  user_id?: string
  // Fidelity Card lavaggio: le scrive SOLO il database
  // (dr7_punti_lavaggio_ricalcola), le legge anche il sito.
  fidelity_points?: number | null
  fidelity_lifetime_points?: number | null
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  metadata?: any
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
interface BookingRecord { id: string; vehicle_name: string; vehicle_plate?: string; pickup_date: string; dropoff_date: string; status: string; payment_status: string; payment_method?: string; price_total: number; service_type?: string; booking_details?: any; created_at: string; booked_at?: string; appointment_date?: string }

interface WalletTx { id: string; amount: number; type?: string; transaction_type?: string; description: string; created_at: string; balance_after?: number }

interface WalletRecharge { id: string; recharge_amount: number | string; payment_status: string; created_at: string; excluded_from_tier?: boolean | null }

// 08/10/2026 (direzione): lo score della scheda e' quello di EMTN, non un
// calcolo locale. Lo calcola emtn-search, lo stesso che usa la tab EMTN.
interface ScoreEMTN {
  score: number
  livello: 'Very Low' | 'Low' | 'Moderate' | 'High' | 'Critical'
  band: 'green' | 'yellow' | 'red'
}
const LIVELLI_EMTN: Record<ScoreEMTN['livello'], string> = {
  'Very Low': 'Rischio molto basso',
  Low: 'Rischio basso',
  Moderate: 'Rischio moderato',
  High: 'Rischio alto',
  Critical: 'Rischio critico',
}
const COLORE_BANDA: Record<ScoreEMTN['band'], string> = { green: '#10b981', yellow: '#f59e0b', red: '#ef4444' }

// Corpo per emtn-search: codice fiscale, oppure documento per lo straniero.
// null = non c'e' abbastanza per identificarlo su EMTN.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function richiestaEMTN(c: any): Record<string, unknown> | null {
  const cf = String(c?.codice_fiscale || '').replace(/\s+/g, '').toUpperCase()
  if (/^[A-Z0-9]{16}$/.test(cf)) return { codiceFiscale: cf }
  const tipo = String(c?.documento_tipo || '').toLowerCase()
  const documentoTipo = tipo.includes('passap') ? 'passaporto' : (tipo.includes('identit') || tipo.includes('carta')) ? 'carta_identita' : ''
  const nazionalita = String(c?.nazionalita || c?.nazione || '').trim()
  if (!documentoTipo || !c?.documento_numero || !c?.nome || !c?.cognome || !c?.data_nascita || !nazionalita) return null
  return {
    estero: true, nome: c.nome, cognome: c.cognome, dataNascita: String(c.data_nascita).slice(0, 10),
    nazionalita, documentoTipo, documentoNumero: c.documento_numero,
  }
}

function AnelloScoreEMTN({ score, stato }: { score: ScoreEMTN | null; stato: 'caricamento' | 'ok' | 'non_identificato' | 'errore' }) {
  if (!score) {
    const testo = stato === 'caricamento' ? 'Calcolo…' : stato === 'non_identificato' ? 'Manca il codice fiscale' : 'EMTN non raggiungibile'
    return <div className="text-xs text-theme-text-muted mt-2 leading-tight">{testo}</div>
  }
  const colore = COLORE_BANDA[score.band]
  return (
    <div className="flex items-center gap-2 mt-1">
      <div className="relative w-11 h-11 shrink-0">
        <svg className="w-11 h-11 -rotate-90" viewBox="0 0 36 36">
          <circle cx="18" cy="18" r="15.91549" fill="none" stroke="currentColor" strokeWidth="3" className="text-theme-bg-tertiary" />
          <circle cx="18" cy="18" r="15.91549" fill="none" strokeWidth="3" strokeLinecap="round" stroke={colore} strokeDasharray={`${score.score}, 100`} />
        </svg>
        <div className="absolute inset-0 flex items-center justify-center text-sm font-bold tabular-nums" style={{ color: colore }}>{score.score}</div>
      </div>
      <div className="text-xs font-semibold leading-tight" style={{ color: colore }}>{LIVELLI_EMTN[score.livello] || score.livello}</div>
    </div>
  )
}

interface DocRecord { id: string; document_type: string; status: string; uploaded_at: string }

type TabId = 'stato' | 'anagrafica' | 'storico' | 'economica'

export default function ReportClienteModal({ customerId, onClose }: ReportClienteProps) {
  const [customer, setCustomer] = useState<CustomerData | null>(null)
  // 11/12/2026: pacchetto membership attivo (era solo in Dettagli Completi, ora tolti).
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const [membership, setMembership] = useState<any>(null)
  const [scoreEmtn, setScoreEmtn] = useState<ScoreEMTN | null>(null)
  const [scoreEmtnStato, setScoreEmtnStato] = useState<'caricamento' | 'ok' | 'non_identificato' | 'errore'>('caricamento')
  const [uploadingFoto, setUploadingFoto] = useState(false)
  // Status clienti personalizzabili: nome/descrizione/colore/avvertenza da
  // Centralina Pro > Status Clienti (utils/clientStatusConfig).
  const [statusDefs, setStatusDefs] = useState<ClientStatusDef[]>(() => normalizeClientStatus([]))
  useEffect(() => {
    let alive = true
    loadClientStatusConfig().then(defs => { if (alive) setStatusDefs(defs) })
    return () => { alive = false }
  }, [])
  const statusCfg = useMemo(() => {
    const m: Record<string, ClientStatusDef> = {}
    for (const d of statusDefs) m[d.key] = d
    return m
  }, [statusDefs])
  const [deletedCardIds, setDeletedCardIds] = useState<Set<string>>(new Set())

  // 06/11/2026: regole della Fidelity Card da Centralina Pro > Fidelity
  // Lavaggio (lettura fallita = valori di sempre, la scheda resta in piedi).
  const [regoleFidelity, setRegoleFidelity] = useState<FidelityLavaggioConfig>(FIDELITY_LAVAGGIO_DEFAULT)
  useEffect(() => {
    let vivo = true
    caricaFidelityLavaggio().then(r => { if (vivo) setRegoleFidelity(r.config) })
    return () => { vivo = false }
  }, [])

  // 04/11/2026: premi Fidelity Card lavaggio della persona (soglia e importo da Centralina Pro).
  // Con la migrazione 20261104 ogni premio ha il suo `titolare` (account o
  // scheda); prima della migrazione la colonna non c'e' e si legge per scheda.
  const [premiFidelity, setPremiFidelity] = useState<{ id: string; created_at: string; importo: number; voucher_code: string | null; lotto_id?: string | null }[]>([])
  useEffect(() => {
    if (!customer?.id) { setPremiFidelity([]); return }
    let annullato = false
    const ids = [customer.id, customer.user_id].filter(Boolean) as string[]
    ;(async () => {
      let { data, error } = await supabase.from('fidelity_buoni').select('*')
        .or(`customer_extended_id.eq.${customer.id},titolare.in.(${ids.join(',')})`)
        .order('created_at', { ascending: false }).limit(20)
      if (error) {
        ;({ data, error } = await supabase.from('fidelity_buoni').select('*')
          .eq('customer_extended_id', customer.id)
          .order('created_at', { ascending: false }).limit(20))
      }
      if (annullato) return
      if (error) logger.warn('[Scheda cliente] premi fidelity:', error)
      setPremiFidelity(error ? [] : (data || []))
    })()
    return () => { annullato = true }
  }, [customer?.id, customer?.user_id])

  // 13/11/2026 (direzione): si ritirano le vecchie carte di cartone e i punti
  // gia' maturati vanno azzerati, UNA volta sola per cliente ("altrimenti si
  // possono fare danni"). Lo fa il database (dr7_fidelity_lavaggio_azzera,
  // migrazione 20261113): qui si legge se e' gia' stato fatto. Tabella non
  // ancora creata = pulsante nascosto, il resto della scheda non cambia.
  const [azzeramentoFidelity, setAzzeramentoFidelity] = useState<
    { stato: 'caricamento' | 'non_disponibile' | 'possibile' } |
    { stato: 'fatto'; azzerato_at: string; punti_azzerati: number; azzerato_da_email: string | null }
  >({ stato: 'caricamento' })
  const [azzeraInCorso, setAzzeraInCorso] = useState(false)
  useEffect(() => {
    if (!customer?.id) { setAzzeramentoFidelity({ stato: 'caricamento' }); return }
    let annullato = false
    const ids = [customer.id, customer.user_id].filter(Boolean) as string[]
    ;(async () => {
      const { data, error } = await supabase.from('fidelity_lavaggio_azzeramenti')
        .select('azzerato_at, punti_azzerati, azzerato_da_email')
        .in('titolare', ids)
        .order('azzerato_at', { ascending: true }).limit(1)
      if (annullato) return
      if (error) {
        logger.warn('[Scheda cliente] azzeramento fidelity non leggibile:', error)
        setAzzeramentoFidelity({ stato: 'non_disponibile' })
        return
      }
      const r = (data || [])[0]
      setAzzeramentoFidelity(r
        ? { stato: 'fatto', azzerato_at: r.azzerato_at, punti_azzerati: Number(r.punti_azzerati) || 0, azzerato_da_email: r.azzerato_da_email || null }
        : { stato: 'possibile' })
    })()
    return () => { annullato = true }
  }, [customer?.id, customer?.user_id])

  async function azzeraPuntiFidelity() {
    if (!customer?.id || azzeraInCorso) return
    const punti = Math.max(0, Number(customer.fidelity_points || 0))
    if (!window.confirm(
      `Azzerare i ${punti} punti della Fidelity Card lavaggio di questo cliente?\n\n`
      + 'Si puo fare UNA sola volta per cliente e non si puo annullare. '
      + 'Il totale storico e i premi gia emessi restano.'
    )) return
    setAzzeraInCorso(true)
    try {
      const { data, error } = await supabase.rpc('dr7_fidelity_lavaggio_azzera', { p_scheda: customer.id })
      if (error) throw error
      const esito = (data || {}) as { ok?: boolean; motivo?: string; azzerato_at?: string; punti_azzerati?: number; azzerato_da_email?: string | null }
      if (esito.ok) {
        setCustomer(prev => prev ? { ...prev, fidelity_points: 0 } : prev)
        setAzzeramentoFidelity({ stato: 'fatto', azzerato_at: new Date().toISOString(), punti_azzerati: Number(esito.punti_azzerati) || 0, azzerato_da_email: null })
        toast.success('Punti Fidelity azzerati')
      } else if (esito.motivo === 'gia_azzerata') {
        setAzzeramentoFidelity({ stato: 'fatto', azzerato_at: esito.azzerato_at || '', punti_azzerati: Number(esito.punti_azzerati) || 0, azzerato_da_email: esito.azzerato_da_email || null })
        toast.error('Questo cliente e gia stato azzerato una volta')
      } else {
        throw new Error('Risposta non valida')
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String((err as { message?: string })?.message || err)
      toast.error('Azzeramento non riuscito: ' + msg)
    } finally {
      setAzzeraInCorso(false)
    }
  }

  // Foto cliente (roadmap 21): upload diretto dalla scheda + salva su DB.
  async function uploadFoto(file: File) {
    if (!file.type.startsWith('image/')) { toast.error('Solo file immagine'); return }
    if (!customer?.id) return
    setUploadingFoto(true)
    try {
      const ext = file.name.split('.').pop() || 'jpg'
      // 26/09/2026 — percorso passato da percorsoStorage: un nome con accenti o spazi
      // faceva rifiutare il file allo storage (incidente firma "Huracán").
      const path = percorsoStorage(`customer-photos/${Date.now()}.${ext}`)
      const { error: upErr } = await supabase.storage.from('catalog-images').upload(path, file, { cacheControl: '31536000', upsert: true })
      if (upErr) throw upErr
      const { data } = supabase.storage.from('catalog-images').getPublicUrl(path)
      const url = data?.publicUrl || ''
      const { error: dbErr } = await supabase.from('customers_extended').update({ foto_url: url }).eq('id', customer.id)
      if (dbErr) throw dbErr
      setCustomer(prev => prev ? { ...prev, foto_url: url } : prev)
      toast.success('Foto cliente aggiornata')
    } catch (e) { toast.error('Errore upload: ' + (e as Error).message) } finally { setUploadingFoto(false) }
  }
  async function removeFoto() {
    if (!customer?.id) return
    if (!window.confirm('Rimuovere la foto del cliente?')) return
    setUploadingFoto(true)
    try {
      const { error } = await supabase.from('customers_extended').update({ foto_url: null }).eq('id', customer.id)
      if (error) throw error
      setCustomer(prev => prev ? { ...prev, foto_url: undefined } : prev)
      toast.success('Foto rimossa')
    } catch (e) { toast.error('Errore: ' + (e as Error).message) } finally { setUploadingFoto(false) }
  }
  const [bookings, setBookings] = useState<BookingRecord[]>([])
  // Le fatture penale/danno della prenotazione: senza di queste la scheda
  // vedeva solo booking_details e la Spesa totale restava indietro rispetto
  // al Report Clienti (04/09/2026).
  const [fatture, setFatture] = useState<RigaFatturaAddebito[]>([])
  const [walletBalance, setWalletBalance] = useState(0)
  const [walletTxs, setWalletTxs] = useState<WalletTx[]>([])
  // Interessi wallet, veicoli utilizzati e storico prenotazioni: chiusi su 3
  // righe, la freccia apre tutto e richiude.
  const [interessiAperti, setInteressiAperti] = useState(false)
  const [storicoAperto, setStoricoAperto] = useState(false)
  const [veicoliAperti, setVeicoliAperti] = useState(false)
  const [interestAccruals, setInterestAccruals] = useState<{ accrual_date: string; principal_eur: number; accrual_eur: number; paid_out_at: string | null }[]>([])
  const [walletRecharges, setWalletRecharges] = useState<WalletRecharge[]>([])
  // 28/10/2026 (direzione): rettifica manuale della spesa DR7 Club, con OTP.
  const [rettificheSpesa, setRettificheSpesa] = useState<Array<TierSpendRettifica & { id: string; nota: string | null; creato_da: string | null }>>([])
  const [rettificaForm, setRettificaForm] = useState<{ importo: string; nota: string } | null>(null)
  const [rettificaOtp, setRettificaOtp] = useState<{ azione: 'crea' | 'elimina'; id?: string; messaggio: string } | null>(null)
  const [rettificaSessione] = useState(() => crypto.randomUUID())
  // Account sito a cui e' legata la spesa (lo stesso del wallet).
  const [rettificaUid, setRettificaUid] = useState<string | null>(null)
  const caricaRettifiche = async (uid: string) => {
    setRettificaUid(uid)
    // Tabella nuova: prima della migrazione la lettura fallisce e la spesa
    // resta quella calcolata, senza bloccare la scheda.
    const { data, error } = await supabase
      .from('dr7_club_rettifiche_spesa')
      .select('id, importo, nota, creato_da, created_at')
      .eq('user_id', uid)
      .order('created_at', { ascending: false })
    setRettificheSpesa(error ? [] : (data || []))
  }
  const eseguiRettifica = async (overrideId: string) => {
    const richiesta = rettificaOtp
    setRettificaOtp(null)
    const uid = rettificaUid
    if (!richiesta || !uid) return
    const corpo = richiesta.azione === 'crea'
      ? {
          action: 'crea',
          user_id: uid,
          importo: parseFloat((rettificaForm?.importo || '').replace(/\s/g, '').replace(',', '.')),
          nota: rettificaForm?.nota || '',
          overrideId,
        }
      : { action: 'elimina', id: richiesta.id, overrideId }
    try {
      const res = await authFetch('/.netlify/functions/dr7-club-rettifica-spesa', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(corpo),
      })
      const d = await res.json().catch(() => ({}))
      if (!res.ok || d.error) throw new Error(d.error || `HTTP ${res.status}`)
      toast.success(richiesta.azione === 'crea' ? 'Rettifica applicata' : 'Rettifica eliminata')
      if (richiesta.azione === 'crea') setRettificaForm({ importo: '', nota: '' })
      await caricaRettifiche(uid)
    } catch (err) {
      toast.error('Rettifica non salvata: ' + (err instanceof Error ? err.message : String(err)))
    }
  }
  // Livelli DR7 Club come configurati in Centralina Pro (non piu' i tre
  // Access/Black/Signature scritti nel codice: l'operatore ne puo' avere 30).
  const [clubTiers, setClubTiers] = useState<ClubTierDef[]>(DEFAULT_CLUB_TIERS)
  useEffect(() => {
    let alive = true
    loadClubTiers().then(t => { if (alive) setClubTiers(t) })
    return () => { alive = false }
  }, [])
  const [documents, setDocuments] = useState<DocRecord[]>([])
  const [loading, setLoading] = useState(true)
  const [activeTab, setActiveTab] = useState<TabId>('stato')
  const [isDR7Club, setIsDR7Club] = useState(false)
  // Sezione Economica: periodo 3/6/12 mesi oppure intervallo personalizzato.
  // 25/09/2026: periodo della sezione economica = barra Periodo comune.
  // Parte dagli ultimi 6 mesi (dal primo del mese di 5 mesi fa a oggi);
  // "Tutto" = date vuote = tutto lo storico.
  const [econDal, setEconDal] = useState(() => {
    const d = new Date()
    const inizio = new Date(d.getFullYear(), d.getMonth() - 5, 1)
    return `${inizio.getFullYear()}-${String(inizio.getMonth() + 1).padStart(2, '0')}-01`
  })
  const [econAl, setEconAl] = useState(() => {
    const d = new Date()
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
  })

  useEffect(() => {
    loadAll()
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [customerId])

  useEffect(() => {
    if (!customer) return
    const corpo = richiestaEMTN(customer)
    if (!corpo) { setScoreEmtn(null); setScoreEmtnStato('non_identificato'); return }
    let annullato = false
    setScoreEmtnStato('caricamento')
    authFetch('/.netlify/functions/emtn-search', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(corpo),
    })
      .then(async res => {
        const body = await res.json()
        if (!res.ok || !body?.score) throw new Error(body?.error || 'EMTN non disponibile')
        if (annullato) return
        setScoreEmtn({ score: body.score.score, livello: body.score.livello, band: body.score.band })
        setScoreEmtnStato('ok')
      })
      .catch(err => {
        if (annullato) return
        logger.warn('[Scheda cliente] score EMTN:', err)
        setScoreEmtn(null)
        setScoreEmtnStato('errore')
      })
    return () => { annullato = true }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [customer?.id])

  async function loadAll() {
    setLoading(true)
    try {
      // Customer data
      const { data: cust } = await supabase.from('customers_extended').select('*').eq('id', customerId).single()
      setCustomer(cust)
      supabase.from('customer_memberships').select('*').eq('client_id', customerId).eq('status', 'active')
        .order('start_date', { ascending: false }).limit(1)
        .then(({ data }) => setMembership(data?.[0] || null), () => setMembership(null))

      // Bookings — UNION across all three linkage paths (user_id, email,
      // booking_details.customer.customerId) and name fallback. Previously
      // the code used sequential fallback which silently dropped bookings
      // linked via email when the customer had a user_id set. For customers
      // with activity across multiple channels (website + admin-created),
      // that meant the Totale Speso / Noleggi / tier all under-reported.
      const userId = cust?.user_id
      const email = cust?.email
      const name = cust?.denominazione || (cust?.nome && cust?.cognome ? `${cust.nome} ${cust.cognome}` : null)

      const bookingQueries: Promise<{ data: BookingRecord[] | null }>[] = []
      if (userId) {
        bookingQueries.push(
          supabase.from('bookings').select('*').eq('user_id', userId).order('created_at', { ascending: false }) as unknown as Promise<{ data: BookingRecord[] | null }>
        )
        bookingQueries.push(
          supabase.from('bookings').select('*').eq('booking_details->customer->>customerId', userId).order('created_at', { ascending: false }) as unknown as Promise<{ data: BookingRecord[] | null }>
        )
      }
      if (email) {
        bookingQueries.push(
          supabase.from('bookings').select('*').ilike('customer_email', email).order('created_at', { ascending: false }) as unknown as Promise<{ data: BookingRecord[] | null }>
        )
      }
      // Only fall back to name match when we have no other identifier — name
      // matching is noisy and can pick up unrelated bookings with the same
      // customer_name string.
      if (!userId && !email && name) {
        bookingQueries.push(
          supabase.from('bookings').select('*').eq('customer_name', name).order('created_at', { ascending: false }) as unknown as Promise<{ data: BookingRecord[] | null }>
        )
      }

      const results = await Promise.all(bookingQueries)
      const seen = new Set<string>()
      const allBookings: BookingRecord[] = []
      for (const { data } of results) {
        for (const b of (data || [])) {
          if (!b.id || seen.has(b.id)) continue
          seen.add(b.id)
          allBookings.push(b)
        }
      }
      allBookings.sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime())
      setBookings(allBookings)

      // Fatture penale/danno delle prenotazioni del cliente. Servono
      // tipo_fattura/stato/related_invoice_id per scartare le note di credito
      // e la fattura che annullano: contarle in positivo raddoppiava la
      // pratica (caso Luca Pilloni: 5.000 EUR mostrati come 15.171,90).
      const bookingIds = allBookings.map(b => b.id).filter(Boolean)
      const righeFattura: RigaFatturaAddebito[] = []
      const COLONNE_FATTURA = 'id, booking_id, importo_totale, items, tipo_fattura, stato, related_invoice_id'
      for (let i = 0; i < bookingIds.length; i += 100) {
        const { data: chunk } = await supabase
          .from('fatture')
          .select(COLONNE_FATTURA)
          .in('booking_id', bookingIds.slice(i, i + 100))
        if (chunk) righeFattura.push(...(chunk as RigaFatturaAddebito[]))
      }
      setFatture(righeFattura)

      // Wallet — check by user_id first, fallback to email lookup
      let walletUserId = userId
      if (!walletUserId && email) {
        // Try to find auth user by email to get their wallet
        const { data: authUser } = await supabase.from('user_credit_balance').select('user_id, balance').limit(100)
        if (authUser) {
          // Check auth.users via customers_extended user_id
          const { data: custWithUser } = await supabase.from('customers_extended').select('user_id').eq('email', email).not('user_id', 'is', null).maybeSingle()
          if (custWithUser?.user_id) walletUserId = custWithUser.user_id
        }
      }
      if (walletUserId) {
        const { data: bal } = await supabase.from('user_credit_balance').select('balance').eq('user_id', walletUserId).single()
        setWalletBalance(bal?.balance || 0)
        // 13/10/2026: tutti i movimenti, non solo gli ultimi 50 (Runchina ne
        // ha 78: i piu' vecchi sparivano dallo storico). Pagine da 1000.
        const txs: WalletTx[] = []
        for (let da = 0; ; da += 1000) {
          const { data: pagina } = await supabase.from('credit_transactions').select('*').eq('user_id', walletUserId)
            .order('created_at', { ascending: false }).range(da, da + 999)
          if (pagina) txs.push(...(pagina as WalletTx[]))
          if (!pagina || pagina.length < 1000) break
        }
        setWalletTxs(txs)

        // DR7 Club daily interest accruals (last 90 days). The cron
        // accrue-club-wallet-interest writes a row per day with 0.1% of
        // the card-paid principal; payout-club-wallet-interest stamps
        // paid_out_at on the 1st of each month.
        const ninetyDaysAgo = new Date(Date.now() - 90 * 24 * 60 * 60 * 1000)
          .toISOString().split('T')[0]
        const { data: accruals } = await supabase
          .from('wallet_interest_accruals')
          .select('accrual_date, principal_eur, accrual_eur, paid_out_at')
          .eq('user_id', walletUserId)
          .gte('accrual_date', ninetyDaysAgo)
          .order('accrual_date', { ascending: false })
        setInterestAccruals(accruals || [])

        // Wallet recharges (card-paid wallet top-ups). These — NOT the
        // booking payments made FROM the wallet — are what counts toward
        // DR7 Club tier, otherwise reward-funded bookings would compound
        // the tier.
        // Column is recharge_amount (euros, numeric), NOT amount — that was
        // the bug making the admin tier display show €0 recharges.
        // `excluded_from_tier` (migrazione 20260808000000) marca le ricariche
        // registrate in doppio: senza questa colonna la spesa mostrata qui
        // sarebbe piu' alta di quella che il cliente vede nel suo account. Se
        // la colonna non c'e' ancora si rilegge senza, e i doppioni noti
        // restano esclusi dalla lista statica in dr7ClubTierSpend.ts.
        const conFlag = await supabase
          .from('credit_wallet_purchases')
          .select('id, recharge_amount, payment_status, created_at, excluded_from_tier')
          .eq('user_id', walletUserId)
          .order('created_at', { ascending: false })
          .limit(200)
        let purchases: WalletRecharge[] | null = conFlag.data
        if (conFlag.error) {
          const senzaFlag = await supabase
            .from('credit_wallet_purchases')
            .select('id, recharge_amount, payment_status, created_at')
            .eq('user_id', walletUserId)
            .order('created_at', { ascending: false })
            .limit(200)
          purchases = senzaFlag.data
        }
        setWalletRecharges(purchases || [])
        await caricaRettifiche(walletUserId)
      }

      // DR7 CLUB PRIVILEGE membership check — try the function first, then
      // fall back to a direct dr7_club_subscriptions query so the gate
      // resolves even when the list function is unreachable / RLS-blocked.
      let resolvedIsClub = false
      try {
        const clubRes = await authFetch('/.netlify/functions/list-club-members')
        if (clubRes.ok) {
          const clubData = await clubRes.json()
          const members = clubData.members || []
          resolvedIsClub = members.some((m: { user_id?: string; email?: string }) =>
            (walletUserId && m.user_id === walletUserId) ||
            (email && m.email?.toLowerCase() === email.toLowerCase())
          )
        }
      } catch { /* function unreachable — fall through to direct query */ }
      if (!resolvedIsClub && walletUserId) {
        const { data: directSub } = await supabase
          .from('dr7_club_subscriptions')
          .select('id, status')
          .eq('user_id', walletUserId)
          .eq('status', 'active')
          .maybeSingle()
        if (directSub?.id) resolvedIsClub = true
      }
      setIsDR7Club(resolvedIsClub)

      // Documents — la fonte REALE dei documenti verificati e' `user_documents`
      // (la tab "Verifica Documenti" scrive lì status='verified'). Prima la
      // scheda leggeva la vecchia `customer_documents` -> spesso vuota, quindi
      // l'alert "Nessun documento verificato" anche con i documenti approvati.
      // user_documents.user_id puo' essere l'auth user_id O l'id riga
      // customers_extended (upload admin legacy): match su entrambi.
      // Inoltre user_documents usa document_type camelCase (cartaIdentitaFront,
      // patenteFront, ...): lo normalizziamo verso gli slot snake_case della
      // scheda (identity_document_front, drivers_license_front, ...).
      const DOC_TYPE_MAP: Record<string, string> = {
        cartaIdentitaFront: 'identity_document_front',
        cartaIdentitaBack: 'identity_document_back',
        patenteFront: 'drivers_license_front',
        patenteBack: 'drivers_license_back',
        codiceFiscaleFront: 'codice_fiscale_front',
        codiceFiscaleBack: 'codice_fiscale_back',
      }
      const idCandidates = Array.from(new Set([userId, customerId].filter(Boolean))) as string[]
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const normDoc = (d: any): DocRecord => ({
        id: d.id,
        document_type: DOC_TYPE_MAP[d.document_type] || d.document_type,
        status: d.status,
        uploaded_at: d.uploaded_at || d.upload_date || d.verified_at || d.created_at || '',
      })
      const [udRes, cdRes] = await Promise.all([
        idCandidates.length
          ? supabase.from('user_documents').select('*').in('user_id', idCandidates)
          : Promise.resolve({ data: [] as unknown[] }),
        supabase.from('customer_documents').select('*').eq('customer_id', customerId),
      ])
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const merged: DocRecord[] = [
        ...(((udRes.data as any[]) || []).map(normDoc)),
        ...(((cdRes.data as any[]) || []).map(normDoc)),
      ]
      // Dedup per document_type, preferendo lo stato 'verified'.
      const byType = new Map<string, DocRecord>()
      for (const d of merged) {
        const prev = byType.get(d.document_type)
        if (!prev || (d.status === 'verified' && prev.status !== 'verified')) byType.set(d.document_type, d)
      }
      setDocuments(Array.from(byType.values()))
    } catch (err) {
      console.error('ReportCliente load error:', err)
    } finally {
      setLoading(false)
    }
  }

  // Penali e danni per prenotazione: booking_details e fatture messi insieme
  // una volta sola. La stessa penale sta in tutte e due le fonti, le note di
  // credito ripetono l'importo in positivo e una fattura mista contiene sia
  // penali sia danni: sommare le righe cosi' come stanno gonfiava il totale.
  // Regola unica in utils/addebitiCliente.ts, gemella del Report Clienti.
  const addebitiPerPrenotazione = useMemo(
    () => penaliDanniPerPrenotazione(bookings.map(b => ({ id: b.id, booking_details: b.booking_details })), fatture),
    [bookings, fatture],
  )

  // KPIs
  const kpis = useMemo(() => {
    const noleggi = bookings.filter(b => b.service_type !== 'car_wash' && b.service_type !== 'mechanical_service' && b.service_type !== 'mechanical')
    const lavaggi = bookings.filter(b => b.service_type === 'car_wash')
    const meccanica = bookings.filter(b => b.service_type === 'mechanical_service' || b.service_type === 'mechanical')

    const cancelled = bookings.filter(b => b.status === 'cancelled' || b.status === 'annullata').length

    // Danni & Penali: da booking_details E dalle fatture, senza doppioni.
    const addebiti = sommaAddebiti(addebitiPerPrenotazione.values())
    const totalPenali = addebiti.penali
    const totalDanni = addebiti.danni
    const penaliCount = addebiti.eventiPenali
    const danniCount = addebiti.eventiDanni

    // Spesa totale = TUTTO quello che il cliente ha speso con DR7: noleggi,
    // lavaggi, meccanica, penali e danni. Prima erano solo le prenotazioni
    // pagate, quindi la scheda diceva una cifra e il Report Clienti un'altra.
    // Le prenotazioni annullate non contano; il resto si', a prescindere dal
    // fatto che sia gia' incassato (la parte non incassata resta in "Debiti in
    // Sospeso").
    const serviziSpesa = bookings
      .filter(b => b.status !== 'cancelled' && b.status !== 'annullata')
      .reduce((s, b) => s + (b.price_total || 0), 0) / 100
    const totalSpent = Math.round((serviziSpesa + totalPenali + totalDanni) * 100) / 100

    // Unpaid
    // 13/10/2026: un link Nexi mai pagato su una prenotazione ANNULLATA non e'
    // un debito (Runchina: 1.432,91 EUR mostrati per due link annullati).
    const unpaid = bookings.filter(b => b.status !== 'cancelled' && b.status !== 'annullata')
      .filter(b => b.payment_status === 'pending' || b.payment_status === 'unpaid' || b.payment_status === 'partial')
    const unpaidTotal = unpaid.reduce((s, b) => s + (b.price_total || 0), 0) / 100

    // Last activity
    const lastBooking = bookings[0]
    const lastDate = lastBooking ? new Date(lastBooking.created_at) : null

    // Payment punctuality (% paid on time — simplified: paid bookings / total non-cancelled)
    const completedBookings = bookings.filter(b => b.status !== 'cancelled' && b.status !== 'annullata')
    const paidBookings = completedBookings.filter(b => b.payment_status === 'paid' || b.payment_status === 'succeeded' || b.payment_status === 'completed')
    const punctuality = completedBookings.length > 0 ? Math.round((paidBookings.length / completedBookings.length) * 100) : 100

    return {
      noleggiCount: noleggi.length, lavaggiCount: lavaggi.length, meccanicaCount: meccanica.length,
      totalSpent, serviziSpesa, cancelled, totalDanni, totalPenali, danniCount, penaliCount,
      unpaidTotal, lastDate, punctuality
    }
  }, [bookings, addebitiPerPrenotazione])

  // DR7 Club tier — stesse soglie del sito (Sito/utils/dr7club.ts).
  // Conta il denaro NUOVO incassato negli ultimi 12 mesi: prenotazioni pagate
  // con qualsiasi metodo che non sia wallet/gift + ricariche wallet pagate
  // (doppioni esclusi). Le prenotazioni pagate DAL wallet non contano, senno'
  // la ricarica che le ha finanziate conterebbe due volte.
  const clubTier = useMemo(() => {
    // 01/09/2026 — La spesa mostrata qui restava CONGELATA mentre il cliente,
    // nel suo account sul sito, vedeva la cifra vera salire: l'override
    // grandfathered era una sostituzione secca, si contavano solo i pagamenti
    // a carta (fuori bonifici e contanti) e si sommavano anche le ricariche
    // doppie. Adesso il calcolo e' quello canonico, condiviso con il motore
    // del cashback e con il sito: dr7ClubTierSpend.ts.
    const { annualSpend, bookingSpend: cardBookingSpend, rechargeSpend, rechargeCount, rettifica } =
      computeAnnualSpend(bookings, walletRecharges, customer?.user_id, new Date(), rettificheSpesa)

    // 04/09/2026 — I livelli arrivano da Centralina Pro > DR7 Club. Prima
    // erano tre soglie scritte qui dentro: aggiungerne di nuovi in Centralina
    // non cambiava nulla ne' qui ne' sul sito, mentre il cashback (che i
    // livelli li legge davvero) pagava gia' con le percentuali nuove.
    const match = pickClubTier(annualSpend, clubTiers)
    const isTop = match.next === null && match.tier !== 'none'
    const badge = match.tier === 'none'
      ? 'bg-gray-500/15 text-gray-700 dark:text-gray-300 border-gray-400/50'
      : isTop
        ? 'bg-amber-500/20 text-amber-400 border-amber-500/50'
        : 'bg-dr7-gold/15 text-dr7-gold border-dr7-gold/40'
    return {
      tier: match.tier,
      label: match.label,
      reward: match.rewardPercent,
      annualSpend, cardBookingSpend, rechargeSpend, rechargeCount, rettifica,
      currentThreshold: match.min,
      nextThreshold: match.next ? match.next.min : null,
      nextLabel: match.next ? match.next.label : null,
      isTop,
      badge,
    }
  }, [bookings, walletRecharges, customer?.user_id, clubTiers, rettificheSpesa])


  // Insight
  const insight = useMemo(() => {
    const status = customer?.status_cliente
    // Nome/descrizione/colore come personalizzati in Centralina Pro.
    if (status && statusCfg[status]) {
      const c = statusCfg[status]
      const cls = statusColorClasses(c.colore)
      return { label: c.descrizione ? `${c.label} — ${c.descrizione}` : c.label, color: cls.text, bg: cls.bg }
    }
    if (scoreEmtn?.band === 'green' && kpis.totalSpent > 1000) return { label: 'Cliente affidabile con alto valore', color: 'text-green-400', bg: 'bg-green-500/10 border-green-500/30' }
    if (scoreEmtn?.band === 'red') return { label: 'Attenzione: rischio elevato', color: 'text-red-400', bg: 'bg-red-500/10 border-red-500/30' }
    return { label: 'Cliente standard', color: 'text-theme-text-muted', bg: 'bg-theme-bg-tertiary border-theme-border' }
  }, [customer, scoreEmtn, kpis, statusCfg])

  // Sezione Economica — intervallo attivo. I preset 3/6/12 mesi partono dal
  // primo giorno del mese piu' vecchio della finestra (mese corrente incluso);
  // il personalizzato usa le due date scelte, estremi compresi.
  const econRange = useMemo(() => {
    const end = new Date()
    end.setHours(23, 59, 59, 999)
    const start = econDal ? new Date(`${econDal}T00:00:00`) : null
    const customEnd = econAl ? new Date(`${econAl}T23:59:59.999`) : end
    return { start, end: customEnd }
  }, [econDal, econAl])

  const econRangeLabel = useMemo(() => {
    const fmt = (d: Date) => d.toLocaleDateString('it-IT', { day: '2-digit', month: '2-digit', year: 'numeric' })
    if (!econRange.start && !econAl) return 'Tutto lo storico'
    return `${econRange.start ? fmt(econRange.start) : 'Inizio'} — ${fmt(econRange.end)}`
  }, [econAl, econRange])

  const inEconRange = useMemo(() => {
    const startMs = econRange.start ? econRange.start.getTime() : -Infinity
    const endMs = econRange.end.getTime()
    return (iso?: string) => {
      if (!iso) return false
      const t = new Date(iso).getTime()
      return Number.isFinite(t) && t >= startMs && t <= endMs
    }
  }, [econRange])

  const econBookings = useMemo(() => bookings.filter(b => inEconRange(b.created_at)), [bookings, inEconRange])
  const econWalletTxs = useMemo(() => walletTxs.filter(t => inEconRange(t.created_at)), [walletTxs, inEconRange])

  // Riepilogo economico limitato al periodo scelto (stesse regole dei KPI
  // globali: pagato = paid/succeeded/completed, penali/danni al prezzo finale).
  const econKpis = useMemo(() => {
    const unpaidTotal = econBookings
      .filter(b => b.status !== 'cancelled' && b.status !== 'annullata')
      .filter(b => b.payment_status === 'pending' || b.payment_status === 'unpaid' || b.payment_status === 'partial')
      .reduce((s, b) => s + (b.price_total || 0), 0) / 100
    // Stessa regola dei KPI globali: penali e danni presi una volta sola dalle
    // due fonti, e la spesa del periodo li comprende.
    const nelPeriodo: Addebiti[] = []
    for (const b of econBookings) {
      const voci = addebitiPerPrenotazione.get(b.id)
      if (voci) nelPeriodo.push(voci)
    }
    const addebiti = sommaAddebiti(nelPeriodo)
    const serviziSpesa = econBookings
      .filter(b => b.status !== 'cancelled' && b.status !== 'annullata')
      .reduce((s, b) => s + (b.price_total || 0), 0) / 100
    const totalSpent = Math.round((serviziSpesa + addebiti.penali + addebiti.danni) * 100) / 100
    return { totalSpent, serviziSpesa, unpaidTotal, totalDanni: addebiti.danni, totalPenali: addebiti.penali, count: econBookings.length }
  }, [econBookings, addebitiPerPrenotazione])

  // Fatturato per mese sull'intervallo attivo.
  const monthlyData = useMemo(() => {
    const first = econRange.start
      ? new Date(econRange.start.getFullYear(), econRange.start.getMonth(), 1)
      : (() => {
          const dates = econBookings.map(b => new Date(b.created_at).getTime()).filter(t => Number.isFinite(t))
          const oldest = dates.length ? new Date(Math.min(...dates)) : econRange.end
          return new Date(oldest.getFullYear(), oldest.getMonth(), 1)
        })()
    const last = new Date(econRange.end.getFullYear(), econRange.end.getMonth(), 1)
    const totals = new Map<string, number>()
    econBookings.forEach(b => {
      if (!(b.payment_status === 'paid' || b.payment_status === 'succeeded' || b.payment_status === 'completed')) return
      const bd = new Date(b.created_at)
      const key = `${bd.getFullYear()}-${String(bd.getMonth() + 1).padStart(2, '0')}`
      totals.set(key, (totals.get(key) || 0) + (b.price_total || 0) / 100)
    })
    const months: { label: string; total: number }[] = []
    const cursor = new Date(first)
    // Tetto di sicurezza: intervalli lunghissimi non devono generare centinaia
    // di barre illeggibili.
    while (cursor <= last && months.length < 36) {
      const key = `${cursor.getFullYear()}-${String(cursor.getMonth() + 1).padStart(2, '0')}`
      months.push({
        label: cursor.toLocaleDateString('it-IT', { month: 'short', year: '2-digit' }),
        total: totals.get(key) || 0,
      })
      cursor.setMonth(cursor.getMonth() + 1)
    }
    return months
  }, [econBookings, econRange])

  const chartMax = Math.max(...monthlyData.map(m => m.total), 1)


  // Veicoli utilizzati — deduplicati da bookings (per plate quando presente,
  // altrimenti per nome). Conta utilizzi e tiene l'ultima data.
  const uniqueVehicles = useMemo(() => {
    const map = new Map<string, { name: string; plate: string | null; uses: number; lastUsed: string }>()
    for (const b of bookings) {
      if (!b.vehicle_name) continue
      const key = (b.vehicle_plate || b.vehicle_name).toLowerCase().trim()
      const existing = map.get(key)
      if (existing) {
        existing.uses++
        if (b.created_at > existing.lastUsed) existing.lastUsed = b.created_at
      } else {
        map.set(key, { name: b.vehicle_name, plate: b.vehicle_plate || null, uses: 1, lastUsed: b.created_at })
      }
    }
    return Array.from(map.values()).sort((a, b) => b.uses - a.uses)
  }, [bookings])

  // Distribuzione spesa per servizio (per donut). Solo bookings pagati.
  const serviceBreakdown = useMemo(() => {
    let noleggio = 0, lavaggio = 0, meccanica = 0
    for (const b of bookings) {
      if (b.payment_status !== 'paid' && b.payment_status !== 'succeeded' && b.payment_status !== 'completed') continue
      // 13/10/2026: le annullate (rimborsate sul wallet) non sono servizi
      // goduti; contarle faceva dire alla torta piu' della Spesa totale.
      if (b.status === 'cancelled' || b.status === 'annullata') continue
      const amt = (b.price_total || 0) / 100
      if (b.service_type === 'car_wash') lavaggio += amt
      else if (b.service_type === 'mechanical_service' || b.service_type === 'mechanical') meccanica += amt
      else noleggio += amt
    }
    const total = noleggio + lavaggio + meccanica
    const pct = (v: number) => total > 0 ? Math.round((v / total) * 100) : 0
    return {
      total,
      slices: [
        { label: 'Noleggio', value: noleggio, pct: pct(noleggio), color: '#3B82F6' },
        { label: 'Lavaggio', value: lavaggio, pct: pct(lavaggio), color: '#06B6D4' },
        { label: 'Meccanica', value: meccanica, pct: pct(meccanica), color: '#A855F7' },
      ].filter(s => s.value > 0),
    }
  }, [bookings])

  // Alert & Notifiche derivati dai dati: documenti mancanti/scaduti, debiti,
  // periodo di inattivita', tokenizzazione assente. Niente mock.
  const alerts = useMemo(() => {
    const out: { level: 'info' | 'warn' | 'crit'; title: string; detail?: string }[] = []
    const eur = (v: number) => `€${v.toLocaleString('it-IT', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
    if (kpis.unpaidTotal > 0) {
      out.push({ level: 'warn', title: 'Pagamenti pendenti', detail: `Da incassare ${eur(kpis.unpaidTotal)}` })
    }
    const docVerified = documents.some(d => d.status === 'verified')
    if (!docVerified) {
      out.push({ level: 'crit', title: 'Documenti non verificati', detail: 'Nessun documento verificato in archivio' })
    }
    if (kpis.lastDate) {
      const days = Math.floor((Date.now() - kpis.lastDate.getTime()) / 86400000)
      if (days > 180) out.push({ level: 'info', title: 'Cliente inattivo', detail: `Ultima attività ${days} giorni fa` })
    }
    if (!cartaDaMetadata(customer?.metadata)) {
      out.push({ level: 'info', title: 'Carta non tokenizzata', detail: 'Nessun addebito automatico disponibile' })
    }
    if (kpis.danniCount > 0) {
      out.push({ level: 'warn', title: `${kpis.danniCount} ${kpis.danniCount === 1 ? 'danno' : 'danni'} registrati`, detail: eur(kpis.totalDanni) })
    }
    return out
  }, [kpis, documents, customer])

  const customerName = customer ? (customer.denominazione || `${customer.nome || ''} ${customer.cognome || ''}`.trim() || customer.email || 'N/A') : ''

  // Badge con nome e colore configurati in Centralina Pro > Status Clienti.
  const statusBadge = (s?: string) => {
    const def = statusCfg[s || 'standard'] || statusCfg.standard
    if (!def) return null
    return (
      <span
        className={`px-2 py-1 rounded-full text-xs font-bold border ${clientStatusColor(def.colore).badge}`}
        title={def.avviso || def.descrizione || undefined}
      >
        {def.label}
      </span>
    )
  }

  // Avvertenza dello status, se configurata: e' il motivo per cui la direzione
  // voleva gli status personalizzabili (es. blacklist -> non procedere).
  const statusAvviso = (() => {
    const def = statusCfg[customer?.status_cliente || 'standard']
    return def && def.avviso.trim() ? def : null
  })()

  const fmtEur = (v: number) => `€${v.toLocaleString('it-IT', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
  const fmtDate = (d: string) => new Date(d).toLocaleDateString('it-IT')
  const daysSince = (d: Date) => Math.floor((Date.now() - d.getTime()) / (1000 * 60 * 60 * 24))

  // Alias dei document_type. I camelCase del sito sono gia' normalizzati in
  // fase di caricamento; qui restano le forme legacy (riga singola senza
  // fronte/retro) e quelle scritte dal wizard di prenotazione ('id',
  // 'license'), altrimenti un documento presente risultava mancante.
  const DOC_ALIASES: Record<string, string[]> = {
    identity_document_front: ['identity_document_front', 'identity_document', 'id', 'passaporto', 'passport'],
    identity_document_back: ['identity_document_back'],
    drivers_license_front: ['drivers_license_front', 'drivers_license', 'license'],
    drivers_license_back: ['drivers_license_back'],
    codice_fiscale_front: ['codice_fiscale_front', 'codice_fiscale'],
    codice_fiscale_back: ['codice_fiscale_back'],
    libretto_front: ['libretto_front', 'libretto'],
    libretto_back: ['libretto_back'],
  }
  const aliasesOf = (type: string, legacy?: string) => {
    const list = DOC_ALIASES[type] || [type]
    return legacy && !list.includes(legacy) ? [...list, legacy] : list
  }

  // customer_documents (caricamenti admin) non porta sempre uno stato di
  // verifica: un documento presente senza stato e' "Caricato", mai "Rifiutato".
  const statusLabel = (status?: string) => {
    if (status === 'verified') return { label: 'Verificato', color: 'text-green-400' }
    if (status === 'pending_verification') return { label: 'In attesa', color: 'text-yellow-400' }
    if (status === 'rejected') return { label: 'Rifiutato', color: 'text-red-400' }
    return { label: 'Caricato', color: 'text-blue-400' }
  }

  // Il libretto serve solo se il cliente lascia un veicolo in garanzia: se
  // manca non e' un documento carente, quindi niente rosso.
  const docStatus = (type: string, legacy?: string, optional?: boolean) => {
    const accepted = aliasesOf(type, legacy)
    const matches = documents.filter(d => accepted.includes(d.document_type))
    const doc = matches.find(d => d.status === 'verified')
      || matches.find(d => d.status === 'pending_verification')
      || matches[0]
    if (!doc) return optional
      ? { label: 'Non richiesto', color: 'text-theme-text-muted' }
      : { label: 'Mancante', color: 'text-red-400' }
    return statusLabel(doc.status)
  }

  // Riepilogo per documento (fronte + retro insieme).
  const docGroupStatus = (types: string[], optional?: boolean) => {
    const accepted = types.flatMap(t => aliasesOf(t))
    const found = documents.filter(d => accepted.includes(d.document_type))
    if (found.length === 0) return optional
      ? { label: 'Non richiesto', color: 'text-theme-text-muted' }
      : { label: 'Mancante', color: 'text-red-400' }
    if (found.some(d => d.status === 'verified')) return statusLabel('verified')
    if (found.some(d => d.status === 'pending_verification')) return statusLabel('pending_verification')
    if (found.every(d => d.status === 'rejected')) return statusLabel('rejected')
    return statusLabel(undefined)
  }

  if (loading) {
    return (
      <div className="fixed inset-0 z-[200] bg-black/80 backdrop-blur-sm flex items-center justify-center">
        <div className="bg-theme-bg-primary rounded-2xl p-6 w-[min(90vw,520px)]">
          <ScheletroTesto righe={7} />
        </div>
      </div>
    )
  }

  if (!customer) {
    return (
      <div className="fixed inset-0 z-[200] bg-black/80 backdrop-blur-sm flex items-center justify-center">
        <div className="bg-theme-bg-primary rounded-2xl p-8 text-center">
          <p className="text-red-400">Cliente non trovato</p>
          <button onClick={onClose} className="mt-4 px-4 py-2 bg-theme-bg-tertiary text-theme-text-primary rounded-lg">Chiudi</button>
        </div>
      </div>
    )
  }

  return (
    <div className="fixed inset-0 z-[200] bg-black/80 backdrop-blur-sm flex items-center justify-center p-4" onClick={onClose}>
      <div className="bg-theme-bg-primary border border-theme-border rounded-2xl w-full max-w-7xl max-h-[95vh] overflow-y-auto flex flex-col" onClick={e => e.stopPropagation()}>

        {/* Hero Header — avatar + identita + 4 KPI cards */}
        <div className="relative shrink-0 border-b border-theme-border">
          <div className="absolute -top-12 -right-12 w-56 h-56 bg-dr7-gold/10 rounded-full blur-3xl pointer-events-none"/>
          <div className="absolute -bottom-12 -left-12 w-56 h-56 bg-purple-500/10 rounded-full blur-3xl pointer-events-none"/>
          <div className="relative px-5 py-4 flex flex-col xl:flex-row xl:items-center gap-4">
            {/* Identità cliente */}
            <div className="flex items-start gap-4 flex-1 min-w-0">
              <div className="relative shrink-0">
                <div className="w-20 h-20 rounded-2xl overflow-hidden bg-gradient-to-br from-dr7-gold/30 to-dr7-gold/5 border border-dr7-gold/40 flex items-center justify-center text-3xl font-bold text-dr7-gold">
                  {customer.foto_url ? (
                    <img src={customer.foto_url} alt="Foto cliente" className="w-full h-full object-cover" />
                  ) : (
                    (customer.nome?.[0] || customer.denominazione?.[0] || '?').toUpperCase()
                  )}
                </div>
                {/* Upload foto direttamente dalla scheda (roadmap 21) */}
                <label
                  title={uploadingFoto ? 'Invio…' : 'Carica/cambia foto cliente'}
                  className="absolute -bottom-1.5 -left-1.5 w-7 h-7 rounded-full bg-cyan-600 hover:bg-cyan-700 border-2 border-theme-bg-primary flex items-center justify-center cursor-pointer"
                >
                  {uploadingFoto ? (
                    <svg className="w-3.5 h-3.5 text-white animate-spin" fill="none" viewBox="0 0 24 24"><circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" /><path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z" /></svg>
                  ) : (
                    <svg className="w-3.5 h-3.5 text-white" fill="none" stroke="currentColor" strokeWidth={1.8} viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" d="M3 9a2 2 0 012-2h.93a2 2 0 001.664-.89l.812-1.22A2 2 0 0110.07 4h3.86a2 2 0 011.664.89l.812 1.22A2 2 0 0018.07 7H19a2 2 0 012 2v9a2 2 0 01-2 2H5a2 2 0 01-2-2V9z" /><circle cx="12" cy="13" r="3" /></svg>
                  )}
                  <input type="file" accept="image/*" className="hidden" disabled={uploadingFoto}
                    onChange={(e) => { const f = e.target.files?.[0]; if (f) uploadFoto(f); e.currentTarget.value = '' }} />
                </label>
                {customer.foto_url && !uploadingFoto && (
                  <button
                    onClick={removeFoto}
                    title="Rimuovi foto"
                    aria-label="Rimuovi foto"
                    className="absolute -bottom-1.5 -right-1.5 w-6 h-6 rounded-full bg-red-600 hover:bg-red-700 border-2 border-theme-bg-primary flex items-center justify-center text-white text-xs font-bold"
                  >×</button>
                )}
                {clubTier.isTop && (
                  <div className="absolute -top-1.5 -right-1.5 w-7 h-7 rounded-full bg-amber-400 border-2 border-theme-bg-primary flex items-center justify-center text-theme-bg-primary text-sm" title={clubTier.label}>
                    <svg className="w-3.5 h-3.5" fill="currentColor" viewBox="0 0 20 20"><path d="M9.049 2.927c.3-.921 1.603-.921 1.902 0l1.07 3.292a1 1 0 00.95.69h3.462c.969 0 1.371 1.24.588 1.81l-2.8 2.034a1 1 0 00-.364 1.118l1.07 3.292c.3.921-.755 1.688-1.54 1.118l-2.8-2.034a1 1 0 00-1.176 0l-2.8 2.034c-.784.57-1.838-.197-1.539-1.118l1.07-3.292a1 1 0 00-.364-1.118L2.98 8.72c-.783-.57-.38-1.81.588-1.81h3.461a1 1 0 00.951-.69l1.07-3.292z"/></svg>
                  </div>
                )}
              </div>
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-2 flex-wrap">
                  <h2 className="text-2xl font-bold text-theme-text-primary truncate">{customerName}</h2>
                  {statusBadge(customer.status_cliente)}
                  {cartaDaMetadata(customer.metadata) && <IconaCarta carta={cartaDaMetadata(customer.metadata)!} />}
                  <span className={`px-2 py-0.5 rounded-full text-[10px] font-bold border uppercase tracking-wide ${clubTier.badge}`}>
                    {clubTier.label} · {clubTier.reward}%
                  </span>
                  {isDR7Club && <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-dr7-gold/15 text-dr7-gold border border-dr7-gold/40 uppercase tracking-wide">DR7 Club</span>}
                </div>
                {customer.tipo_cliente === 'azienda' && customer.denominazione && (
                  <div className="text-sm text-theme-text-muted mt-0.5">{customer.denominazione}</div>
                )}
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-x-4 gap-y-0.5 mt-2 text-xs text-theme-text-muted">
                  {customer.email && (
                    <div className="flex items-center gap-1.5 min-w-0">
                      <svg className="w-3.5 h-3.5 shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M3 8l7.89 5.26a2 2 0 002.22 0L21 8M5 19h14a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2 2v10a2 2 0 002 2z"/></svg>
                      <span className="truncate">{customer.email}</span>
                    </div>
                  )}
                  {customer.telefono && (
                    <div className="flex items-center gap-1.5">
                      <svg className="w-3.5 h-3.5 shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M3 5a2 2 0 012-2h3.28a1 1 0 01.948.684l1.498 4.493a1 1 0 01-.502 1.21l-2.257 1.13a11.042 11.042 0 005.516 5.516l1.13-2.257a1 1 0 011.21-.502l4.493 1.498a1 1 0 01.684.949V19a2 2 0 01-2 2h-1C9.716 21 3 14.284 3 6V5z"/></svg>
                      <span><NumeroTelefono valore={customer.telefono} /></span>
                    </div>
                  )}
                  {customer.data_nascita && (
                    <div className="flex items-center gap-1.5">
                      <svg className="w-3.5 h-3.5 shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M8 7V3m8 4V3m-9 8h10M5 21h14a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2 2v12a2 2 0 002 2z"/></svg>
                      <span>Nato il {fmtDate(customer.data_nascita)}</span>
                    </div>
                  )}
                  {customer.codice_fiscale && (
                    <div className="flex items-center gap-1.5 min-w-0">
                      <svg className="w-3.5 h-3.5 shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M10 6H5a2 2 0 00-2 2v9a2 2 0 002 2h14a2 2 0 002-2V8a2 2 0 00-2-2h-5m-4 0V5a2 2 0 114 0v1m-4 0a2 2 0 104 0"/></svg>
                      <span className="truncate font-mono">{customer.codice_fiscale}</span>
                    </div>
                  )}
                  <div className="flex items-center gap-1.5 col-span-2">
                    <svg className="w-3.5 h-3.5 shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 8v4l3 3m6-3a9 9 0 11-18 0 9 9 0 0118 0z"/></svg>
                    <span>Iscritto dal {fmtDate(customer.created_at)} · {daysSince(new Date(customer.created_at))} giorni</span>
                  </div>
                </div>
                {/* Avvertenza dello status, testo e gravita' da Centralina Pro. */}
                {statusAvviso && (
                  <div className={`mt-3 rounded-lg border px-3 py-2 text-[12px] font-medium ${avvisoClasses(statusAvviso.avviso_livello)}`}>
                    {statusAvviso.avviso}
                  </div>
                )}
              </div>
            </div>

            {/* KPI cards a destra */}
            <div className="grid grid-cols-2 lg:grid-cols-4 gap-2.5 xl:w-[640px] xl:shrink-0">
              {/* Score EMTN: lo stesso numero della tab EMTN. */}
              <div className="rounded-xl border border-theme-border bg-theme-bg-secondary p-3">
                <div className="text-[9px] uppercase tracking-wider text-theme-text-muted font-semibold">Score EMTN</div>
                <AnelloScoreEMTN score={scoreEmtn} stato={scoreEmtnStato} />
              </div>

              {/* Spesa Totale */}
              <div className="rounded-xl border border-emerald-500/30 bg-gradient-to-br from-emerald-500/10 to-transparent p-3">
                <div className="text-[9px] uppercase tracking-wider text-emerald-300/80 font-semibold">Spesa totale</div>
                <div className="text-lg font-bold text-emerald-400 mt-1 tabular-nums">{fmtEur(kpis.totalSpent)}</div>
                <div className="text-[10px] text-theme-text-muted mt-0.5">servizi {fmtEur(kpis.serviziSpesa)} + penali/danni {fmtEur(kpis.totalPenali + kpis.totalDanni)}</div>
              </div>

              {/* Prenotazioni */}
              <div className="rounded-xl border border-blue-500/30 bg-gradient-to-br from-blue-500/10 to-transparent p-3">
                <div className="text-[9px] uppercase tracking-wider text-blue-300/80 font-semibold">Prenotazioni</div>
                <div className="text-lg font-bold text-blue-400 mt-1 tabular-nums">{bookings.length}</div>
                <div className="text-[10px] text-theme-text-muted mt-0.5">N {kpis.noleggiCount} · L {kpis.lavaggiCount} · M {kpis.meccanicaCount}</div>
              </div>

              {/* Ultimo Servizio */}
              <div className="rounded-xl border border-purple-500/30 bg-gradient-to-br from-purple-500/10 to-transparent p-3">
                <div className="text-[9px] uppercase tracking-wider text-purple-300/80 font-semibold">Ultimo servizio</div>
                <div className="text-sm font-bold text-purple-300 mt-1">{kpis.lastDate ? fmtDate(kpis.lastDate.toISOString()) : '—'}</div>
                <div className="text-[10px] text-theme-text-muted mt-0.5">{kpis.lastDate ? `${daysSince(kpis.lastDate)} giorni fa` : 'mai'}</div>
              </div>
            </div>

            <button onClick={onClose} className="absolute top-3 right-3 w-8 h-8 rounded-full bg-theme-bg-tertiary hover:bg-theme-bg-hover flex items-center justify-center text-theme-text-muted">
              <svg className="w-4 h-4" fill="none" stroke="currentColor" strokeWidth={2} viewBox="0 0 24 24"><path strokeLinecap="round" d="M6 18L18 6M6 6l12 12" /></svg>
            </button>
          </div>
        </div>

        {/* DR7 Club tier progress — same panel as the customer sees on website */}
        {(() => {
          const nextLabel = clubTier.nextLabel
          const nextThr = clubTier.nextThreshold
          const prevThr = clubTier.currentThreshold
          const span = nextThr !== null ? nextThr - prevThr : 0
          const progress = nextThr !== null && span > 0
            ? Math.min(100, Math.max(0, Math.round(((clubTier.annualSpend - prevThr) / span) * 100)))
            : 100
          const progressColor = clubTier.isTop ? 'bg-amber-400' : 'bg-dr7-gold'
          return (
            <div className="px-5 py-2.5 border-b border-theme-border shrink-0">
              <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
                <div className="flex items-center gap-2 shrink-0">
                  <span className={`px-2 py-0.5 rounded-full text-[11px] font-bold border ${clubTier.badge}`}>{clubTier.label}</span>
                  <span className="text-xs text-theme-text-muted">Reward {clubTier.reward}%</span>
                </div>
                <div className="flex-1 min-w-[200px]">
                  {nextThr ? (
                    <>
                      <div className="h-1.5 rounded-full bg-theme-bg-tertiary overflow-hidden">
                        <div className={`h-full ${progressColor} transition-all`} style={{ width: `${progress}%` }} />
                      </div>
                      <div className="text-[11px] text-theme-text-muted mt-1">
                        Mancano <span className="font-semibold text-theme-text-primary">{fmtEur(Math.max(0, nextThr - clubTier.annualSpend))}</span> per {nextLabel} ({fmtEur(nextThr)})
                      </div>
                    </>
                  ) : (
                    <div className="text-xs text-amber-400 font-medium">Livello massimo raggiunto</div>
                  )}
                </div>
                <div className="text-right shrink-0">
                  <div className="text-sm font-bold text-theme-text-primary tabular-nums">{fmtEur(clubTier.annualSpend)} <span className="text-[10px] font-normal uppercase tracking-wider text-theme-text-muted">carta · 12m</span></div>
                  <div className="text-[11px] text-theme-text-muted tabular-nums">
                    Prenotazioni {fmtEur(clubTier.cardBookingSpend)} · Ricariche {fmtEur(clubTier.rechargeSpend)} ({clubTier.rechargeCount})
                    {clubTier.rettifica !== 0 && <> · Rettifica {fmtEur(clubTier.rettifica)}</>}
                  </div>
                  {rettificaUid && (
                    <button
                      type="button"
                      onClick={() => setRettificaForm(f => f ? null : { importo: '', nota: '' })}
                      className="text-[11px] text-blue-400 hover:text-blue-300 font-medium"
                    >
                      Rettifica spesa
                    </button>
                  )}
                </div>
              </div>
              {/* Rettifica manuale della spesa: importo negativo toglie, positivo
                  aggiunge. Vale 12 mesi. Serve l'OTP della direzione. */}
              {rettificaForm && (
                <div className="mt-2 rounded-lg border border-theme-border bg-theme-bg-tertiary/40 p-3 space-y-2">
                  <div className="flex flex-wrap gap-2">
                    <input
                      type="text"
                      inputMode="decimal"
                      value={rettificaForm.importo}
                      onChange={e => setRettificaForm({ ...rettificaForm, importo: e.target.value })}
                      placeholder="Importo (es. -2528,79)"
                      className="w-44 px-3 py-1.5 text-sm bg-theme-bg-secondary border border-theme-border rounded text-theme-text-primary"
                    />
                    <input
                      type="text"
                      value={rettificaForm.nota}
                      onChange={e => setRettificaForm({ ...rettificaForm, nota: e.target.value })}
                      placeholder="Motivo"
                      className="flex-1 min-w-[160px] px-3 py-1.5 text-sm bg-theme-bg-secondary border border-theme-border rounded text-theme-text-primary"
                    />
                    <button
                      type="button"
                      onClick={() => {
                        const valore = parseFloat(rettificaForm.importo.replace(/\s/g, '').replace(',', '.'))
                        if (!Number.isFinite(valore) || valore === 0) { toast.error('Inserisci un importo (negativo per togliere)'); return }
                        if (!rettificaForm.nota.trim()) { toast.error('Scrivi il motivo della rettifica'); return }
                        setRettificaOtp({
                          azione: 'crea',
                          messaggio: `Rettifica spesa DR7 Club di ${fmtEur(valore)} per ${[customer?.nome, customer?.cognome].filter(Boolean).join(' ') || customer?.denominazione || 'il cliente'}: ${fmtEur(clubTier.annualSpend)} -> ${fmtEur(Math.max(0, clubTier.annualSpend + valore))}. Motivo: ${rettificaForm.nota.trim()}`,
                        })
                      }}
                      className="px-3 py-1.5 text-sm font-semibold rounded bg-dr7-gold text-black"
                    >
                      Applica
                    </button>
                  </div>
                  {rettificaOtp && (
                    <LimitationOverrideModal
                      isOpen
                      limitationCode="dr7club.rettifica_spesa"
                      limitationMessage={rettificaOtp.messaggio}
                      draftSessionId={rettificaSessione}
                      flowType="dr7club_rettifica_spesa"
                      onCancel={() => setRettificaOtp(null)}
                      onClose={() => setRettificaOtp(null)}
                      onOverrideApproved={(overrideId) => { void eseguiRettifica(overrideId) }}
                    />
                  )}
                  {rettificheSpesa.length > 0 && (
                    <div className="space-y-1">
                      {rettificheSpesa.map(r => (
                        <div key={r.id} className="flex items-center justify-between gap-3 text-[11px]">
                          <span className="text-theme-text-secondary">
                            {r.created_at ? new Date(r.created_at).toLocaleDateString('it-IT') : ''} · <span className="font-semibold tabular-nums">{fmtEur(Number(r.importo) || 0)}</span>
                            {r.nota ? ` · ${r.nota}` : ''}{r.creato_da ? ` · ${r.creato_da}` : ''}
                          </span>
                          <button
                            type="button"
                            onClick={() => setRettificaOtp({ azione: 'elimina', id: r.id, messaggio: `Eliminare la rettifica di ${fmtEur(Number(r.importo) || 0)} dalla spesa DR7 Club di ${[customer?.nome, customer?.cognome].filter(Boolean).join(' ') || customer?.denominazione || 'il cliente'}` })}
                            className="text-red-400 hover:text-red-300"
                          >
                            Elimina
                          </button>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}
              {/* Tutti i livelli configurati in Centralina Pro. Possono
                  essere trenta: nel gestionale la lista sta chiusa. */}
              <details className="mt-1.5 group">
                <summary className="cursor-pointer select-none list-none text-[10px] uppercase tracking-wider font-semibold text-theme-text-muted hover:text-theme-text-primary">
                  <span className="group-open:hidden">Mostra</span><span className="hidden group-open:inline">Nascondi</span> tutti i livelli ({clubTiers.length})
                </summary>
                <div className="grid grid-cols-4 sm:grid-cols-6 lg:grid-cols-8 gap-1.5 mt-2">
                  {clubTiers.map((t) => (
                    <div key={t.tier} className={`rounded-md border px-1.5 py-1 text-center ${clubTier.tier === t.tier ? 'border-dr7-gold/60 bg-dr7-gold/10' : 'border-theme-border bg-theme-bg-tertiary/40'}`}
                      title={`${t.label} · ${t.max === Infinity ? `da ${fmtEur(t.min)}` : `${fmtEur(t.min)} – ${fmtEur(t.max)}`} · ${t.rewardPercent}% reward`}>
                      <div className="text-[10px] font-semibold text-theme-text-primary truncate">{t.label}</div>
                      <div className="text-[9px] text-theme-text-muted tabular-nums truncate">{t.max === Infinity ? `da ${fmtEur(t.min)}` : `${fmtEur(t.min)}–${fmtEur(t.max)}`}</div>
                      <div className="text-[9px] text-theme-text-muted">{t.rewardPercent}%</div>
                    </div>
                  ))}
                </div>
              </details>
            </div>
          )
        })()}

        {/* Secondary stats — wallet, debiti, penali, danni, annullate */}
        <div className="grid grid-cols-2 md:grid-cols-5 gap-2 px-5 py-2 border-b border-theme-border shrink-0">
          <div className="flex items-center gap-2 text-xs">
            <span className="text-theme-text-muted">Wallet:</span>
            <span className="font-bold text-dr7-gold tabular-nums">{fmtEur(walletBalance)}</span>
          </div>
          <div className="flex items-center gap-2 text-xs">
            <span className="text-theme-text-muted">Debiti:</span>
            <span className={`font-bold tabular-nums ${kpis.unpaidTotal > 0 ? 'text-red-400' : 'text-emerald-400'}`}>{fmtEur(kpis.unpaidTotal)}</span>
          </div>
          <div className="flex items-center gap-2 text-xs">
            <span className="text-theme-text-muted">Penali:</span>
            <span className="font-bold text-yellow-400 tabular-nums">{fmtEur(kpis.totalPenali)} <span className="text-theme-text-muted font-normal">({kpis.penaliCount})</span></span>
          </div>
          <div className="flex items-center gap-2 text-xs">
            <span className="text-theme-text-muted">Danni:</span>
            <span className="font-bold text-red-400 tabular-nums">{fmtEur(kpis.totalDanni)} <span className="text-theme-text-muted font-normal">({kpis.danniCount})</span></span>
          </div>
          <div className="flex items-center gap-2 text-xs">
            <span className="text-theme-text-muted">Annullate:</span>
            <span className="font-bold text-theme-text-primary tabular-nums">{kpis.cancelled}</span>
          </div>
        </div>

        {/* Tabs */}
        <div className="flex border-b border-theme-border px-5 shrink-0 overflow-x-auto">
          {([['stato', 'Stato Cliente'], ['anagrafica', 'Dati Anagrafici'], ['storico', 'Storico Attivita'], ['economica', 'Sezione Economica']] as [TabId, string][]).map(([id, label]) => (
            <button key={id} onClick={() => setActiveTab(id)}
              className={`px-3 py-2.5 text-sm font-medium whitespace-nowrap border-b-2 transition-colors ${activeTab === id ? 'border-dr7-gold text-dr7-gold' : 'border-transparent text-theme-text-muted hover:text-theme-text-primary'}`}
            >{label}</button>
          ))}
        </div>

        {/* Tab Content + Right Sidebar */}
        {/* Una sola barra di scorrimento: scorre la scheda intera, non le colonne. */}
        <div className="flex flex-col xl:flex-row">
        <div className="flex-1 p-4 min-w-0">

          {/* STATO CLIENTE */}
          {activeTab === 'stato' && (
            <div className="space-y-4">
              {/* Fidelity Card lavaggio: stessi numeri della carta sul sito
                  (customers_extended.fidelity_points, calcolati dal database). */}
              {customer && (() => {
                const SOGLIA = regoleFidelity.soglia_punti
                const attivo = regoleFidelity.attivo
                const punti = Math.max(0, Math.min(Number(customer.fidelity_points || 0), SOGLIA))
                const totale = Math.max(0, Number(customer.fidelity_lifetime_points || 0))
                return (
                  <div className="rounded-2xl border border-theme-border bg-theme-bg-secondary p-4">
                    <div className="flex items-center justify-between mb-3">
                      <h3 className="text-xs font-bold text-theme-text-primary uppercase tracking-wider">Fidelity Card lavaggio</h3>
                      <span className="text-[10px] text-theme-text-muted">
                        {attivo
                          ? `${euroFidelity(regoleFidelity.euro_per_punto)} € di lavaggio pagato = 1 punto · ${SOGLIA} punti = €${euroFidelity(regoleFidelity.importo_premio)}`
                          : 'Programma non attivo (Centralina Pro > Fidelity Lavaggio)'}
                      </span>
                    </div>
                    {attivo && (<>
                    <div className="flex items-baseline gap-2">
                      <span className="text-2xl font-bold text-theme-text-primary tabular-nums">{punti}</span>
                      <span className="text-sm text-theme-text-muted tabular-nums">/ {SOGLIA} punti</span>
                    </div>
                    <div className="mt-2 h-2 w-full bg-theme-bg-tertiary overflow-hidden">
                      <div className="h-full bg-cyan-500" style={{ width: `${(punti / SOGLIA) * 100}%` }} />
                    </div>
                    </>)}
                    <div className="mt-2 flex flex-wrap items-center justify-between gap-2 text-xs text-theme-text-secondary">
                      {attivo
                        ? <span>Mancano <span className="font-bold text-theme-text-primary tabular-nums">{SOGLIA - punti}</span> punti al prossimo premio</span>
                        : <span>Nessun premio nuovo finche il programma resta spento. I premi gia emessi restano validi.</span>}
                      <span>Totale punti: <span className="font-bold text-theme-text-primary tabular-nums">{totale}</span> · Premi: <span className="font-bold text-theme-text-primary tabular-nums">{premiFidelity.length}</span></span>
                    </div>
                    {/* 13/11/2026: azzeramento una sola volta (ritiro della carta vecchia). */}
                    {azzeramentoFidelity.stato === 'possibile' && attivo && (
                      <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-theme-border pt-3">
                        <span className="text-[11px] text-theme-text-muted">Ritiro della carta vecchia: si puo azzerare una sola volta.</span>
                        <button
                          type="button"
                          onClick={azzeraPuntiFidelity}
                          disabled={azzeraInCorso || punti === 0}
                          className="px-3 py-1.5 rounded-lg text-xs font-semibold border border-red-500/40 text-red-600 dark:text-red-400 bg-red-500/10 hover:bg-red-500/20 disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
                        >
                          {azzeraInCorso ? 'Azzeramento...' : 'Azzera punti'}
                        </button>
                      </div>
                    )}
                    {azzeramentoFidelity.stato === 'fatto' && (
                      <div className="mt-3 border-t border-theme-border pt-3 text-[11px] text-theme-text-muted">
                        Punti azzerati {azzeramentoFidelity.azzerato_at ? `il ${fmtDate(azzeramentoFidelity.azzerato_at)}` : ''}
                        {' '}({azzeramentoFidelity.punti_azzerati} punti{azzeramentoFidelity.azzerato_da_email ? `, ${azzeramentoFidelity.azzerato_da_email}` : ''}). Non si puo azzerare di nuovo.
                      </div>
                    )}
                    {premiFidelity.length > 0 && (
                      <div className="mt-3 space-y-1">
                        {premiFidelity.slice(0, 5).map(pr => (
                          <div key={pr.id} className="flex items-center justify-between text-xs">
                            <span className="text-theme-text-secondary">{fmtDate(pr.created_at)}</span>
                            <span className="text-theme-text-primary">
                              €{euroFidelity(Number(pr.importo) || 0)} · {pr.voucher_code ? `buono ${pr.voucher_code}` : 'credito wallet lavaggio'}
                            </span>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                )
              })()}

              {/* Distribuzione Spesa per Servizio + Veicoli Utilizzati */}
              {(serviceBreakdown.total > 0 || uniqueVehicles.length > 0) && (
                <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
                  {/* Donut: Distribuzione Spesa per Servizio */}
                  {serviceBreakdown.total > 0 && (
                    <div className="rounded-2xl border border-theme-border bg-theme-bg-secondary p-4">
                      <div className="flex items-center justify-between mb-3">
                        <h3 className="text-xs font-bold text-theme-text-primary uppercase tracking-wider">Distribuzione spesa per servizio</h3>
                        <span className="text-[10px] text-theme-text-muted">solo pagati</span>
                      </div>
                      <div className="flex items-center gap-4">
                        {(() => {
                          const r = 15.91549
                          let offset = 0
                          return (
                            <div className="relative w-32 h-32 shrink-0">
                              <svg className="w-32 h-32 -rotate-90" viewBox="0 0 36 36">
                                <circle cx="18" cy="18" r={r} fill="none" stroke="currentColor" strokeWidth="4" className="text-theme-bg-tertiary"/>
                                {serviceBreakdown.slices.map((s, i) => {
                                  const dash = `${s.pct}, 100`
                                  const el = (
                                    <circle
                                      key={i}
                                      cx="18" cy="18" r={r}
                                      fill="none" strokeWidth="4"
                                      stroke={s.color}
                                      strokeDasharray={dash}
                                      strokeDashoffset={-offset}
                                    />
                                  )
                                  offset += s.pct
                                  return el
                                })}
                              </svg>
                              <div className="absolute inset-0 flex flex-col items-center justify-center">
                                <div className="text-[10px] text-theme-text-muted">Totale</div>
                                <div className="text-base font-bold text-theme-text-primary tabular-nums">{fmtEur(serviceBreakdown.total)}</div>
                              </div>
                            </div>
                          )
                        })()}
                        <div className="flex-1 space-y-1.5 min-w-0">
                          {serviceBreakdown.slices.map((s, i) => (
                            <div key={i} className="flex items-center gap-2 text-xs">
                              <span className="w-2.5 h-2.5 rounded-sm shrink-0" style={{ backgroundColor: s.color }}/>
                              <span className="text-theme-text-secondary flex-1 truncate">{s.label}</span>
                              <span className="text-theme-text-primary font-bold tabular-nums">{s.pct}%</span>
                              <span className="text-theme-text-muted tabular-nums w-16 text-right">{fmtEur(s.value)}</span>
                            </div>
                          ))}
                        </div>
                      </div>
                    </div>
                  )}

                  {/* Veicoli Utilizzati */}
                  {uniqueVehicles.length > 0 && (
                    <div className="rounded-2xl border border-theme-border bg-theme-bg-secondary p-4">
                      <div className="flex items-center justify-between mb-3">
                        <h3 className="text-xs font-bold text-theme-text-primary uppercase tracking-wider">Veicoli utilizzati</h3>
                        <span className="text-[10px] text-theme-text-muted">{uniqueVehicles.length} {uniqueVehicles.length === 1 ? 'veicolo' : 'veicoli'}</span>
                      </div>
                      <div className="space-y-2">
                        {(veicoliAperti ? uniqueVehicles : uniqueVehicles.slice(0, 3)).map((v, i) => (
                          <div key={i} className="flex items-center gap-3 rounded-xl border border-theme-border bg-theme-bg-primary/50 p-2">
                            <div className="w-12 h-10 rounded-lg bg-gradient-to-br from-dr7-gold/20 to-dr7-gold/5 border border-dr7-gold/20 grid place-items-center shrink-0">
                              <svg className="w-6 h-5 text-dr7-gold" fill="currentColor" viewBox="0 0 24 24">
                                <path d="M3 17v-2.5C3 13.12 4.12 12 5.5 12h13c1.38 0 2.5 1.12 2.5 2.5V17h-2v2a1 1 0 01-1 1h-1a1 1 0 01-1-1v-2H8v2a1 1 0 01-1 1H6a1 1 0 01-1-1v-2H3zm2-3a.75.75 0 100 1.5.75.75 0 000-1.5zm14 0a.75.75 0 100 1.5.75.75 0 000-1.5zM6.5 5h11l1.5 5H5l1.5-5z"/>
                              </svg>
                            </div>
                            <div className="flex-1 min-w-0">
                              <div className="text-sm font-semibold text-theme-text-primary truncate">{v.name}</div>
                              <div className="text-[10px] text-theme-text-muted flex items-center gap-1.5">
                                {v.plate && <span className="font-mono uppercase">{v.plate}</span>}
                                {v.plate && <span>·</span>}
                                <span>{v.uses} {v.uses === 1 ? 'utilizzo' : 'utilizzi'}</span>
                              </div>
                            </div>
                            <div className="text-[10px] text-theme-text-muted whitespace-nowrap text-right">
                              ultimo<br/>{fmtDate(v.lastUsed)}
                            </div>
                          </div>
                        ))}
                      </div>
                      {uniqueVehicles.length > 3 && (
                        <button
                          type="button"
                          onClick={() => setVeicoliAperti(v => !v)}
                          className={`w-full flex items-center justify-center gap-1.5 mt-2 px-3 py-1.5 text-[11px] font-medium text-theme-text-muted hover:text-theme-text-primary ${veicoliAperti ? 'sticky bottom-0 bg-theme-bg-secondary border-t border-theme-border' : ''}`}
                        >
                          {veicoliAperti ? 'Mostra meno' : `Mostra tutti (${uniqueVehicles.length} veicoli)`}
                          <svg className={`w-3.5 h-3.5 transition-transform ${veicoliAperti ? 'rotate-180' : ''}`} fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={2}>
                            <path strokeLinecap="round" strokeLinejoin="round" d="M19 9l-7 7-7-7" />
                          </svg>
                        </button>
                      )}
                    </div>
                  )}
                </div>
              )}

              <div className="space-y-3">
                {/* DR7 Club daily interest accrual — visible at the TOP for
                    every club member so admin sees it without digging into
                    the Storico tab. Shows a placeholder when the cron
                    hasn't fired yet so admin knows the gear is configured. */}
                {isDR7Club && (() => {
                  const today = new Date().toLocaleDateString('en-CA', { timeZone: 'Europe/Rome' })
                  const todayRow = interestAccruals.find(a => a.accrual_date === today)
                  const month = today.slice(0, 7) // YYYY-MM
                  const monthAccruals = interestAccruals.filter(a => a.accrual_date.startsWith(month))
                  const monthUnpaid = monthAccruals.filter(a => !a.paid_out_at).reduce((s, a) => s + Number(a.accrual_eur || 0), 0)
                  const monthTotal = monthAccruals.reduce((s, a) => s + Number(a.accrual_eur || 0), 0)
                  return (
                    <div className="rounded-xl border border-dr7-gold/40 bg-dr7-gold/5 p-4">
                      <div className="flex items-center justify-between mb-3">
                        <h3 className="text-sm font-bold text-dr7-gold uppercase tracking-wider">
                          DR7 CLUB PRIVILEGE — Interesse Wallet (0,1%/giorno)
                        </h3>
                        <span className="text-[10px] uppercase tracking-wider text-theme-text-muted">
                          Pagamento il 1° del mese
                        </span>
                      </div>
                      <div className="grid grid-cols-3 gap-3 mb-3">
                        <div>
                          <div className="text-[10px] text-theme-text-muted uppercase">Maturato OGGI</div>
                          <div className="text-xl font-bold text-dr7-gold">
                            {todayRow ? `+${fmtEur(Number(todayRow.accrual_eur))}` : '—'}
                          </div>
                          <div className="text-[10px] text-theme-text-muted">
                            {todayRow ? `su €${Number(todayRow.principal_eur).toFixed(2)}` : 'cron non ancora eseguito'}
                          </div>
                        </div>
                        <div>
                          <div className="text-[10px] text-theme-text-muted uppercase">Mese in corso (in attesa)</div>
                          <div className="text-xl font-bold text-amber-400">
                            +{fmtEur(Math.round(monthUnpaid * 100) / 100)}
                          </div>
                          <div className="text-[10px] text-theme-text-muted">{monthAccruals.length} giorni</div>
                        </div>
                        <div>
                          <div className="text-[10px] text-theme-text-muted uppercase">Totale mese</div>
                          <div className="text-xl font-bold text-green-400">
                            +{fmtEur(Math.round(monthTotal * 100) / 100)}
                          </div>
                          <div className="text-[10px] text-theme-text-muted">incl. già pagati</div>
                        </div>
                      </div>
                      {interestAccruals.length === 0 ? (
                        <p className="text-xs text-theme-text-muted italic">
                          Nessuna riga di accrediti ancora. Il cron giornaliero scrive la prima riga la notte successiva all'iscrizione al club.
                        </p>
                      ) : (
                        <div className="bg-theme-bg-secondary/50 rounded-lg">
                          <table className="w-full text-xs">
                            <thead>
                              <tr className="border-b border-theme-border/50">
                                <th className="px-3 py-1.5 text-left text-theme-text-muted font-medium">Data</th>
                                <th className="px-3 py-1.5 text-right text-theme-text-muted font-medium">Capitale</th>
                                <th className="px-3 py-1.5 text-right text-theme-text-muted font-medium">Interesse</th>
                                <th className="px-3 py-1.5 text-right text-theme-text-muted font-medium">Stato</th>
                              </tr>
                            </thead>
                            <tbody>
                              {(interessiAperti ? interestAccruals : interestAccruals.slice(0, 3)).map(a => (
                                <tr key={a.accrual_date} className="border-b border-theme-border/30">
                                  <td className="px-3 py-1.5 text-theme-text-muted whitespace-nowrap">{a.accrual_date.slice(0, 10).split('-').reverse().join('/')}</td>
                                  <td className="px-3 py-1.5 text-right text-theme-text-secondary">{fmtEur(Number(a.principal_eur))}</td>
                                  <td className="px-3 py-1.5 text-right font-bold text-dr7-gold">+{fmtEur(Number(a.accrual_eur))}</td>
                                  <td className="px-3 py-1.5 text-right">
                                    {a.paid_out_at
                                      ? <span className="text-green-400">Pagato</span>
                                      : <span className="text-amber-400">In attesa</span>}
                                  </td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                          {interestAccruals.length > 3 && (
                            <button
                              type="button"
                              onClick={() => setInteressiAperti(v => !v)}
                              className={`w-full flex items-center justify-center gap-1.5 px-3 py-1.5 text-[11px] font-medium text-theme-text-muted hover:text-theme-text-primary border-t border-theme-border/30 ${interessiAperti ? 'sticky bottom-0 bg-theme-bg-secondary' : ''}`}
                            >
                              {interessiAperti ? 'Mostra meno' : `Mostra tutti (${interestAccruals.length} giorni)`}
                              <svg className={`w-3.5 h-3.5 transition-transform ${interessiAperti ? 'rotate-180' : ''}`} fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={2}>
                                <path strokeLinecap="round" strokeLinejoin="round" d="M19 9l-7 7-7-7" />
                              </svg>
                            </button>
                          )}
                        </div>
                      )}
                    </div>
                  )
                })()}
                <h3 className="text-sm font-bold text-theme-text-muted uppercase tracking-wider">Storico Prenotazioni</h3>
                <div className="bg-theme-bg-secondary rounded-xl border border-theme-border">
                  <table className="w-full text-sm">
                    <thead>
                      <tr className="border-b border-theme-border">
                        <th className="px-3 py-2 text-left text-theme-text-muted font-medium">Data</th>
                        <th className="px-3 py-2 text-left text-theme-text-muted font-medium">Attivita</th>
                        <th className="px-3 py-2 text-right text-theme-text-muted font-medium">Importo</th>
                        <th className="px-3 py-2 text-center text-theme-text-muted font-medium">Stato</th>
                      </tr>
                    </thead>
                    <tbody>
                      {(storicoAperto ? bookings : bookings.slice(0, 5)).map(b => (
                        <tr key={b.id} className="border-b border-theme-border/50 hover:bg-theme-bg-tertiary/50">
                          <td className="px-3 py-2 text-theme-text-muted whitespace-nowrap">{fmtDate(b.appointment_date || b.pickup_date || b.created_at)}</td>
                          <td className="px-3 py-2 text-theme-text-primary">
                            <div>{b.vehicle_name || b.booking_details?.serviceName || '-'}</div>
                            {b.vehicle_plate && <div className="text-xs text-theme-text-muted">{b.vehicle_plate}</div>}
                          </td>
                          <td className="px-3 py-2 text-right font-medium text-theme-text-primary">{fmtEur((b.price_total || 0) / 100)}</td>
                          <td className="px-3 py-2 text-center">
                            <span className={`px-2 py-0.5 rounded-full text-xs font-medium ${
                              b.payment_status === 'paid' || b.payment_status === 'succeeded' || b.payment_status === 'completed'
                                ? 'bg-green-500/20 text-green-400'
                                : b.status === 'cancelled' || b.status === 'annullata'
                                ? 'bg-red-500/20 text-red-400'
                                : 'bg-yellow-500/20 text-yellow-400'
                            }`}>
                              {b.payment_status === 'paid' || b.payment_status === 'succeeded' || b.payment_status === 'completed' ? 'Pagato'
                                : b.status === 'cancelled' || b.status === 'annullata' ? 'Annullato'
                                : 'In Attesa'}
                            </span>
                          </td>
                        </tr>
                      ))}
                      {bookings.length === 0 && (
                        <tr><td colSpan={4} className="px-3 py-6 text-center text-theme-text-muted">Nessuna prenotazione</td></tr>
                      )}
                    </tbody>
                  </table>
                  {bookings.length > 5 && (
                    <button
                      type="button"
                      onClick={() => setStoricoAperto(v => !v)}
                      className={`w-full flex items-center justify-center gap-1.5 px-3 py-2 text-xs font-medium text-theme-text-muted hover:text-theme-text-primary ${storicoAperto ? 'sticky bottom-0 bg-theme-bg-secondary border-t border-theme-border' : ''}`}
                    >
                      {storicoAperto ? 'Mostra meno' : `Mostra tutte (${bookings.length} prenotazioni)`}
                      <svg className={`w-3.5 h-3.5 transition-transform ${storicoAperto ? 'rotate-180' : ''}`} fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={2}>
                        <path strokeLinecap="round" strokeLinejoin="round" d="M19 9l-7 7-7-7" />
                      </svg>
                    </button>
                  )}
                </div>
              </div>

              {/* 11/12/2026 (direzione): pagamento a rate (pratica, rate, Cambia
                  carta) e prevendite del cliente, qui nella Scheda. */}
              <Suspense fallback={null}>
                <RateClienteSezione customerId={customer.id} userId={customer.user_id} />
                <PrevenditeClienteSezione ids={[customer.id, customer.user_id]} email={customer.email} />
              </Suspense>

            </div>
          )}

          {/* DATI ANAGRAFICI */}
          {activeTab === 'anagrafica' && (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div className="bg-theme-bg-secondary rounded-xl border border-theme-border p-4 space-y-2">
                <h4 className="text-sm font-bold text-theme-text-muted uppercase tracking-wider mb-2">Anagrafica</h4>
                {customer.tipo_cliente === 'persona_fisica' && (
                  <>
                    <Row label="Nome" value={`${customer.nome || ''} ${customer.cognome || ''}`} />
                    <Row label="Data di Nascita" value={customer.data_nascita ? fmtDate(customer.data_nascita) : '-'} />
                    <Row label="Sesso" value={customer.sesso || '-'} />
                    <Row label="Codice Fiscale" value={customer.codice_fiscale || '-'} />
                  </>
                )}
                {customer.tipo_cliente === 'azienda' && (
                  <>
                    <Row label="Denominazione" value={customer.denominazione || '-'} />
                    <Row label="Partita IVA" value={customer.partita_iva || '-'} />
                    <Row label="Codice Fiscale" value={customer.codice_fiscale || '-'} />
                  </>
                )}
                <Row label="Email" value={customer.email || '-'} />
                <Row label="Telefono" value={customer.telefono || '-'} />
                <Row label="Nazione" value={customer.nazione || '-'} />
              </div>
              <div className="bg-theme-bg-secondary rounded-xl border border-theme-border p-4 space-y-3">
                <h4 className="text-sm font-bold text-theme-text-muted uppercase tracking-wider mb-2">Indirizzo</h4>
                <Row label="Via" value={customer.indirizzo || '-'} />
                <Row label="N. Civico" value={customer.numero_civico || '-'} />
                <Row label="Citta" value={customer.citta_residenza || '-'} />
                <Row label="Provincia" value={customer.provincia_residenza || '-'} />
                <Row label="CAP" value={customer.codice_postale || '-'} />
                <h4 className="text-sm font-bold text-theme-text-muted uppercase tracking-wider mt-4 mb-2">Registrazione</h4>
                <Row label="Data iscrizione" value={fmtDate(customer.created_at)} />
                <Row label="Origine" value={customer.source === 'admin' ? 'Admin' : 'Website'} />
                <Row label="Tipo" value={customer.tipo_cliente?.replace('_', ' ') || '-'} />
              </div>
              {/* 11/12/2026 (direzione): tutto quello che era solo in "Dettagli
                  Cliente Completi" (tolti) ora sta qui nella Scheda. */}
              {(() => {
                // eslint-disable-next-line @typescript-eslint/no-explicit-any
                const c = customer as any
                const md = c.metadata || {}
                const v = (...xs: unknown[]) => { for (const x of xs) { if (x !== null && x !== undefined && String(x).trim() !== '') return String(x) } return '-' }
                const dataIt = (x: unknown) => x ? new Date(String(x)).toLocaleDateString('it-IT', { day: '2-digit', month: '2-digit', year: 'numeric', timeZone: 'Europe/Rome' }) : '-'
                const oraIt = (x: unknown) => x ? new Date(String(x)).toLocaleString('it-IT', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false, timeZone: 'Europe/Rome' }) : '-'
                const nautica = c.numero_patente_nautica || md.patente_nautica?.numero
                const rap = md.rappresentante || {}
                const doc = rap.documento || {}
                const box = 'bg-theme-bg-secondary rounded-xl border border-theme-border p-4 space-y-2'
                const titolo = 'text-sm font-bold text-theme-text-muted uppercase tracking-wider mb-2'
                return (
                  <>
                    <div className={box}>
                      <h4 className={titolo}>Pacchetto Membership</h4>
                      {membership ? (
                        <>
                          <Row label="Pacchetto" value={v(membership.package_name)} />
                          <Row label="Stato" value={membership.status === 'active' ? 'Attivo' : v(membership.status)} />
                          <Row label="Data attivazione" value={dataIt(membership.start_date)} />
                          <Row label="Data scadenza" value={membership.end_date ? dataIt(membership.end_date) : 'Illimitato'} />
                          <Row label="Riferimento ordine" value={v(membership.external_order_id)} />
                          <Row label="Fonte" value={v(membership.source, 'dr7empire.com')} />
                        </>
                      ) : <p className="text-sm text-theme-text-muted">Nessun pacchetto attivo</p>}
                    </div>

                    {c.tipo_cliente === 'persona_fisica' && (
                      <div className={box}>
                        <h4 className={titolo}>Patente e nascita</h4>
                        <Row label="Luogo di nascita" value={c.citta_nascita || c.luogo_nascita ? `${c.citta_nascita || c.luogo_nascita} (${v(md.provincia_nascita)})` : '-'} />
                        <Row label="Numero patente" value={v(c.numero_patente, c.patente, c.driver_license_number)} />
                        <Row label="Categoria patente" value={v(c.tipo_patente, md.patente?.tipo)} />
                        <Row label="Ente rilascio" value={v(c.emessa_da, md.patente?.ente)} />
                        <Row label="Data rilascio" value={v(c.data_rilascio_patente, md.patente?.rilascio)} />
                        <Row label="Data scadenza" value={v(c.scadenza_patente, md.patente?.scadenza)} />
                        {nautica && (
                          <>
                            <Row label="Patente nautica" value={String(nautica)} />
                            <Row label="Abilitazione nautica" value={[
                              c.categoria_patente_nautica || md.patente_nautica?.categoria,
                              c.limite_patente_nautica || md.patente_nautica?.limite,
                              c.abilitazione_patente_nautica || md.patente_nautica?.abilitazione,
                            ].filter(Boolean).join(' — ') || '-'} />
                            <Row label="Scadenza nautica" value={v(c.scadenza_patente_nautica, md.patente_nautica?.scadenza)} />
                          </>
                        )}
                        <Row label="PEC" value={v(c.pec)} />
                      </div>
                    )}

                    {c.tipo_cliente === 'azienda' && (
                      <div className={box}>
                        <h4 className={titolo}>Dati azienda</h4>
                        <Row label="Ragione sociale" value={v(c.ragione_sociale, c.denominazione)} />
                        <Row label="Codice destinatario" value={v(c.codice_destinatario)} />
                        <Row label="PEC" value={v(c.pec)} />
                        <Row label="Sede legale" value={v(c.sede_legale, c.indirizzo_azienda, c.indirizzo)} />
                        <Row label="Sede operativa" value={v(md.sede_operativa)} />
                        <Row label="Indirizzo DDT" value={v(c.indirizzo_ddt)} />
                        <Row label="Contatti cliente" value={v(c.contatti_cliente)} />
                        <h4 className={`${titolo} mt-4`}>Rappresentante legale</h4>
                        <Row label="Nome" value={[rap.nome, rap.cognome].filter(Boolean).join(' ') || '-'} />
                        <Row label="Codice fiscale" value={v(rap.cf)} />
                        <Row label="Ruolo" value={v(rap.ruolo)} />
                        <Row label="Documento" value={doc.tipo || doc.numero ? `${v(doc.tipo)} n. ${v(doc.numero)}` : '-'} />
                        <Row label="Rilasciato" value={doc.rilascio || doc.luogo ? `${v(doc.rilascio)} a ${v(doc.luogo)}` : '-'} />
                        <Row label="Scadenza documento" value={v(doc.scadenza)} />
                      </div>
                    )}

                    {c.tipo_cliente === 'pubblica_amministrazione' && (
                      <div className={box}>
                        <h4 className={titolo}>Pubblica Amministrazione</h4>
                        <Row label="Ente o ufficio" value={v(c.ente_ufficio, c.denominazione)} />
                        <Row label="Codice univoco" value={v(c.codice_univoco)} />
                        <Row label="Codice fiscale" value={v(c.codice_fiscale_pa, c.codice_fiscale)} />
                        <Row label="Codice IPA" value={v(c.codice_ipa)} />
                        <Row label="Citta" value={v(c.citta, c.citta_residenza)} />
                      </div>
                    )}

                    <div className={box}>
                      <h4 className={titolo}>Altre informazioni</h4>
                      <Row label="Residenza (zona)" value={c.residency_zone === 'RESIDENTE_CAGLIARI_SUD_SARDEGNA' ? 'Residente Cagliari - Sud Sardegna' : c.residency_zone === 'NON_RESIDENTE' ? 'Non residente' : '-'} />
                      <Row label="Fonte" value={c.source === 'admin' ? 'Pannello Admin' : c.source === 'website' ? 'Sito Web' : '-'} />
                      <Row label="Data creazione" value={oraIt(c.created_at)} />
                      <Row label="Ultimo aggiornamento" value={oraIt(c.updated_at)} />
                    </div>

                    {(c.notes || md.note || c.note) && (
                      <div className={`${box} md:col-span-2`}>
                        <h4 className={titolo}>Note</h4>
                        <p className="text-sm text-theme-text-primary whitespace-pre-wrap">{c.notes || md.note || c.note}</p>
                      </div>
                    )}
                  </>
                )
              })()}

              {/* Dettaglio fronte/retro: il riepilogo sta nella colonna destra. */}
              <div className="bg-theme-bg-secondary rounded-xl border border-theme-border p-4 md:col-span-2">
                <h4 className="text-sm font-bold text-theme-text-muted uppercase tracking-wider mb-2">Documenti ({documents.length} archiviati)</h4>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-x-6 gap-y-1.5">
                  {[
                    { type: 'identity_document_front', label: 'Carta Identita Fronte', legacy: 'identity_document' },
                    { type: 'identity_document_back', label: 'Carta Identita Retro' },
                    { type: 'drivers_license_front', label: 'Patente Fronte', legacy: 'drivers_license' },
                    { type: 'drivers_license_back', label: 'Patente Retro' },
                    { type: 'codice_fiscale_front', label: 'Codice Fiscale Fronte' },
                    { type: 'codice_fiscale_back', label: 'Codice Fiscale Retro' },
                    { type: 'libretto_front', label: 'Libretto Fronte', optional: true },
                    { type: 'libretto_back', label: 'Libretto Retro', optional: true },
                  ].map(({ type, label, legacy, optional }: { type: string; label: string; legacy?: string; optional?: boolean }) => {
                    const st = docStatus(type, legacy, optional)
                    return (
                      <div key={type} className="flex items-center justify-between text-sm">
                        <span className="text-theme-text-primary">{label}</span>
                        <span className={`text-xs font-medium ${st.color}`}>{st.label}</span>
                      </div>
                    )
                  })}
                </div>
              </div>
            </div>
          )}

          {/* STORICO ATTIVITA */}
          {activeTab === 'storico' && (
            <div className="space-y-4">
              {/* DR7 Club — interest accruals (0.1%/giorno) */}
              {isDR7Club && interestAccruals.length > 0 && (() => {
                const totalUnpaid = interestAccruals.filter(a => !a.paid_out_at).reduce((s, a) => s + Number(a.accrual_eur || 0), 0)
                const totalPaid = interestAccruals.filter(a => a.paid_out_at).reduce((s, a) => s + Number(a.accrual_eur || 0), 0)
                return (
                  <div>
                    <h3 className="text-sm font-bold text-dr7-gold uppercase tracking-wider mb-3">
                      DR7 CLUB PRIVILEGE — Interesse Wallet (0,1%/giorno)
                    </h3>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 mb-3">
                      <div className="rounded-lg border border-dr7-gold/40 bg-dr7-gold/5 p-3">
                        <div className="text-xs text-theme-text-muted">Maturato — non ancora pagato</div>
                        <div className="text-2xl font-bold text-dr7-gold">{fmtEur(Math.round(totalUnpaid * 100) / 100)}</div>
                        <div className="text-[10px] text-theme-text-muted mt-1">Pagamento il 1° del mese successivo</div>
                      </div>
                      <div className="rounded-lg border border-theme-border bg-theme-bg-secondary p-3">
                        <div className="text-xs text-theme-text-muted">Totale pagato (ultimi 90gg)</div>
                        <div className="text-2xl font-bold text-green-400">{fmtEur(Math.round(totalPaid * 100) / 100)}</div>
                      </div>
                    </div>
                    <div className="bg-theme-bg-secondary rounded-xl border border-theme-border overflow-hidden">
                      <table className="w-full text-sm">
                        <thead>
                          <tr className="border-b border-theme-border">
                            <th className="px-3 py-2 text-left text-theme-text-muted font-medium">Data</th>
                            <th className="px-3 py-2 text-right text-theme-text-muted font-medium">Capitale (carta)</th>
                            <th className="px-3 py-2 text-right text-theme-text-muted font-medium">Interesse</th>
                            <th className="px-3 py-2 text-right text-theme-text-muted font-medium">Stato</th>
                          </tr>
                        </thead>
                        <tbody>
                          {interestAccruals.slice(0, 31).map(a => (
                            <tr key={a.accrual_date} className="border-b border-theme-border/50">
                              <td className="px-3 py-2 text-theme-text-muted whitespace-nowrap">{a.accrual_date}</td>
                              <td className="px-3 py-2 text-right text-theme-text-secondary">{fmtEur(Number(a.principal_eur))}</td>
                              <td className="px-3 py-2 text-right font-medium text-dr7-gold">+{fmtEur(Number(a.accrual_eur))}</td>
                              <td className="px-3 py-2 text-right text-xs">
                                {a.paid_out_at
                                  ? <span className="text-green-400">Pagato</span>
                                  : <span className="text-amber-400">In attesa</span>}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </div>
                )
              })()}

              {/* Wallet transactions */}
              {walletTxs.length > 0 && (
                <div>
                  <h3 className="text-sm font-bold text-theme-text-muted uppercase tracking-wider mb-3">Movimenti Wallet</h3>
                  <div className="bg-theme-bg-secondary rounded-xl border border-theme-border overflow-hidden">
                    <table className="w-full text-sm">
                      <thead>
                        <tr className="border-b border-theme-border">
                          <th className="px-3 py-2 text-left text-theme-text-muted font-medium">Data</th>
                          <th className="px-3 py-2 text-left text-theme-text-muted font-medium">Descrizione</th>
                          <th className="px-3 py-2 text-right text-theme-text-muted font-medium">Importo</th>
                          <th className="px-3 py-2 text-right text-theme-text-muted font-medium">Saldo</th>
                        </tr>
                      </thead>
                      <tbody>
                        {walletTxs.map(tx => (
                          <tr key={tx.id} className="border-b border-theme-border/50">
                            <td className="px-3 py-2 text-theme-text-muted whitespace-nowrap">{fmtDate(tx.created_at)}</td>
                            <td className="px-3 py-2 text-theme-text-primary">{tx.description}</td>
                            <td className={`px-3 py-2 text-right font-medium ${(tx.type || tx.transaction_type) === 'credit' ? 'text-green-400' : 'text-red-400'}`}>
                              {(tx.type || tx.transaction_type) === 'credit' ? '+' : '-'}{fmtEur(Math.abs(tx.amount))}
                            </td>
                            <td className="px-3 py-2 text-right text-theme-text-muted">{tx.balance_after != null ? fmtEur(tx.balance_after) : '-'}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}

              {/* All bookings (full) */}
              <div>
                <h3 className="text-sm font-bold text-theme-text-muted uppercase tracking-wider mb-3">Tutte le Prenotazioni ({bookings.length})</h3>
                <div className="bg-theme-bg-secondary rounded-xl border border-theme-border overflow-hidden">
                  <table className="w-full text-sm">
                    <thead>
                      <tr className="border-b border-theme-border">
                        <th className="px-3 py-2 text-left text-theme-text-muted font-medium">Data</th>
                        <th className="px-3 py-2 text-left text-theme-text-muted font-medium">Tipo</th>
                        <th className="px-3 py-2 text-left text-theme-text-muted font-medium">Veicolo/Servizio</th>
                        <th className="px-3 py-2 text-right text-theme-text-muted font-medium">Importo</th>
                        <th className="px-3 py-2 text-center text-theme-text-muted font-medium">Pagamento</th>
                        <th className="px-3 py-2 text-center text-theme-text-muted font-medium">Stato</th>
                      </tr>
                    </thead>
                    <tbody>
                      {bookings.map(b => (
                        <tr key={b.id} className="border-b border-theme-border/50 hover:bg-theme-bg-tertiary/50">
                          <td className="px-3 py-2 text-theme-text-muted whitespace-nowrap">{fmtDate(b.appointment_date || b.pickup_date || b.created_at)}</td>
                          <td className="px-3 py-2">
                            <span className={`px-1.5 py-0.5 rounded text-xs font-medium ${
                              b.service_type === 'car_wash' ? 'bg-cyan-500/20 text-cyan-400'
                              : b.service_type === 'mechanical_service' || b.service_type === 'mechanical' ? 'bg-purple-500/20 text-purple-400'
                              : 'bg-blue-500/20 text-blue-400'
                            }`}>{b.service_type === 'car_wash' ? 'Wash' : b.service_type === 'mechanical_service' || b.service_type === 'mechanical' ? 'Mecc' : 'Noleggio'}</span>
                          </td>
                          <td className="px-3 py-2 text-theme-text-primary">{b.vehicle_name || b.booking_details?.serviceName || '-'}</td>
                          <td className="px-3 py-2 text-right font-medium text-theme-text-primary">{fmtEur((b.price_total || 0) / 100)}</td>
                          <td className="px-3 py-2 text-center text-xs text-theme-text-muted">{b.payment_method || '-'}</td>
                          <td className="px-3 py-2 text-center">
                            <span className={`px-2 py-0.5 rounded-full text-xs font-medium ${
                              b.status === 'confirmed' || b.status === 'completed' || b.status === 'completata' ? 'bg-green-500/20 text-green-400'
                              : b.status === 'cancelled' || b.status === 'annullata' ? 'bg-red-500/20 text-red-400'
                              : 'bg-yellow-500/20 text-yellow-400'
                            }`}>{b.status}</span>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            </div>
          )}

          {/* SEZIONE ECONOMICA */}
          {activeTab === 'economica' && (
            <div className="space-y-4">
              {/* 25/09/2026 (direzione): barra Periodo comune (come Report Terra).
                  "Tutto" = tutto lo storico del cliente. */}
              <div className="bg-theme-bg-secondary rounded-xl border border-theme-border p-3 flex flex-wrap items-end gap-3">
                <DateRangeFilter
                  value={{ from: econDal, to: econAl }}
                  onChange={(r) => { setEconDal(r.from); setEconAl(r.to) }}
                />
                <span className="text-xs text-theme-text-muted ml-auto">
                  {econRangeLabel} · {econKpis.count} {econKpis.count === 1 ? 'prenotazione' : 'prenotazioni'}
                </span>
              </div>

              <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
              {/* Chart */}
              <div className="bg-theme-bg-secondary rounded-xl border border-theme-border p-4">
                <h4 className="text-sm font-bold text-theme-text-muted uppercase tracking-wider mb-4">Fatturato — {econRangeLabel}</h4>
                {monthlyData.length === 0 ? (
                  <div className="h-48 flex items-center justify-center text-sm text-theme-text-muted">Nessun dato nel periodo selezionato</div>
                ) : (
                <div className="flex items-end gap-2 h-48 overflow-x-auto">
                  {monthlyData.map((m, i) => (
                    <div key={i} className="flex-1 min-w-[28px] flex flex-col items-center justify-end h-full">
                      <div className="text-xs text-theme-text-muted mb-1">{m.total > 0 ? fmtEur(m.total) : ''}</div>
                      <div className="w-full bg-dr7-gold/80 rounded-t transition-all" style={{ height: `${Math.max(2, (m.total / chartMax) * 100)}%` }} />
                      <div className="text-xs text-theme-text-muted mt-2">{m.label}</div>
                    </div>
                  ))}
                </div>
                )}
              </div>

              {/* Summary */}
              <div className="space-y-4">
                <div className="bg-theme-bg-secondary rounded-xl border border-theme-border p-4">
                  <h4 className="text-sm font-bold text-theme-text-muted uppercase tracking-wider mb-3">Riepilogo Economico — {econRangeLabel}</h4>
                  <div className="space-y-3 text-sm">
                    <div className="flex justify-between"><span className="text-theme-text-muted">Totale Fatturato</span><span className="font-bold text-green-400">{fmtEur(econKpis.totalSpent)}</span></div>
                    <div className="flex justify-between"><span className="text-theme-text-muted">Saldo Wallet</span><span className="font-bold text-dr7-gold">{fmtEur(walletBalance)}</span></div>
                    <div className="flex justify-between"><span className="text-theme-text-muted">Debiti in Sospeso</span><span className={`font-bold ${econKpis.unpaidTotal > 0 ? 'text-red-400' : 'text-green-400'}`}>{fmtEur(econKpis.unpaidTotal)}</span></div>
                    <div className="flex justify-between"><span className="text-theme-text-muted">Penali Totali</span><span className="font-bold text-yellow-400">{fmtEur(econKpis.totalPenali)}</span></div>
                    <div className="flex justify-between"><span className="text-theme-text-muted">Danni Totali</span><span className="font-bold text-red-400">{fmtEur(econKpis.totalDanni)}</span></div>
                  </div>
                  <div className="mt-3 pt-3 border-t border-theme-border space-y-2 text-xs">
                    <div className="flex justify-between"><span className="text-theme-text-muted">Spesa totale (tutto lo storico)</span><span className="font-semibold text-theme-text-primary">{fmtEur(kpis.totalSpent)}</span></div>
                    <div className="flex justify-between"><span className="text-theme-text-muted">Debiti in Sospeso (tutto lo storico)</span><span className="font-semibold text-theme-text-primary">{fmtEur(kpis.unpaidTotal)}</span></div>
                  </div>
                </div>

                {/* Wallet balance card */}
                <div className="bg-dr7-gold/10 rounded-xl border border-dr7-gold/30 p-4">
                  <div className="flex items-center justify-between">
                    <div>
                      <div className="text-xs text-theme-text-muted">Saldo Wallet Attuale</div>
                      <div className="text-2xl font-bold text-dr7-gold">{fmtEur(walletBalance)}</div>
                    </div>
                    <div className="text-right">
                      <div className="text-xs text-theme-text-muted">Transazioni nel periodo</div>
                      <div className="text-lg font-bold text-theme-text-primary">{econWalletTxs.length}<span className="text-xs font-normal text-theme-text-muted"> / {walletTxs.length}</span></div>
                    </div>
                  </div>
                </div>
              </div>
              </div>
            </div>
          )}
        </div>

          {/* Right Sidebar — Azioni / Alert / Insight / Documenti */}
          {/* 08/10/2026: sotto i 1280px la colonna andava in fondo invece di
              sparire (azioni, carte e Addebito erano irraggiungibili e per
              questo erano state copiate nella colonna centrale). */}
          <aside className="flex flex-col w-full xl:w-80 shrink-0 border-t xl:border-t-0 xl:border-l border-theme-border bg-theme-bg-secondary/30">
            <div className="p-4 space-y-3 grid sm:grid-cols-2 sm:gap-3 sm:space-y-0 xl:block xl:space-y-3">
              {/* Azioni Rapide */}
              <div className="rounded-xl border border-theme-border bg-theme-bg-primary p-3">
                <h3 className="text-[10px] font-bold text-theme-text-primary uppercase tracking-wider mb-2.5">Azioni Rapide</h3>
                <div className="grid grid-cols-2 gap-1.5">
                  {customer.telefono && (
                    <a
                      href={`https://wa.me/${customer.telefono.replace(/\D/g, '')}`}
                      target="_blank"
                      rel="noreferrer"
                      className="flex flex-col items-center gap-1 px-2 py-2.5 rounded-lg border border-emerald-500/20 bg-emerald-500/5 hover:bg-emerald-500/15 transition-colors text-center"
                    >
                      <svg className="w-4 h-4 text-emerald-400" fill="currentColor" viewBox="0 0 24 24"><path d="M17.472 14.382c-.297-.149-1.758-.867-2.03-.967-.273-.099-.471-.148-.67.15-.197.297-.767.966-.94 1.164-.173.199-.347.223-.644.075-.297-.15-1.255-.463-2.39-1.475-.883-.788-1.48-1.761-1.653-2.059-.173-.297-.018-.458.13-.606.134-.133.298-.347.446-.52.149-.174.198-.298.298-.497.099-.198.05-.371-.025-.52-.075-.149-.669-1.612-.916-2.207-.242-.579-.487-.5-.669-.51l-.57-.01c-.198 0-.52.074-.792.372-.272.297-1.04 1.016-1.04 2.479 0 1.462 1.065 2.875 1.213 3.074.149.198 2.096 3.2 5.077 4.487.709.306 1.262.489 1.694.625.712.227 1.36.195 1.871.118.571-.085 1.758-.719 2.006-1.413.248-.694.248-1.289.173-1.413-.074-.124-.272-.198-.57-.347m-5.421 7.403h-.004a9.87 9.87 0 01-5.031-1.378l-.361-.214-3.741.982.998-3.648-.235-.374a9.86 9.86 0 01-1.51-5.26c.001-5.45 4.436-9.884 9.888-9.884 2.64 0 5.122 1.03 6.988 2.898a9.825 9.825 0 012.893 6.994c-.003 5.45-4.437 9.884-9.885 9.884m8.413-18.297A11.815 11.815 0 0012.05 0C5.495 0 .16 5.335.157 11.892c0 2.096.547 4.142 1.588 5.945L.057 24l6.305-1.654a11.882 11.882 0 005.683 1.448h.005c6.554 0 11.89-5.335 11.893-11.893a11.821 11.821 0 00-3.48-8.413z"/></svg>
                      <span className="text-[10px] font-medium text-theme-text-primary">WhatsApp</span>
                    </a>
                  )}
                  {customer.email && (
                    <a
                      href={`mailto:${customer.email}`}
                      className="flex flex-col items-center gap-1 px-2 py-2.5 rounded-lg border border-blue-500/20 bg-blue-500/5 hover:bg-blue-500/15 transition-colors text-center"
                    >
                      <svg className="w-4 h-4 text-blue-400" fill="none" stroke="currentColor" strokeWidth={2} viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" d="M3 8l7.89 5.26a2 2 0 002.22 0L21 8M5 19h14a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2 2v10a2 2 0 002 2z"/></svg>
                      <span className="text-[10px] font-medium text-theme-text-primary">Email</span>
                    </a>
                  )}
                  {customer.telefono && (
                    <a
                      href={`tel:${customer.telefono}`}
                      className="flex flex-col items-center gap-1 px-2 py-2.5 rounded-lg border border-purple-500/20 bg-purple-500/5 hover:bg-purple-500/15 transition-colors text-center"
                    >
                      <svg className="w-4 h-4 text-purple-400" fill="none" stroke="currentColor" strokeWidth={2} viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" d="M3 5a2 2 0 012-2h3.28a1 1 0 01.948.684l1.498 4.493a1 1 0 01-.502 1.21l-2.257 1.13a11.042 11.042 0 005.516 5.516l1.13-2.257a1 1 0 011.21-.502l4.493 1.498a1 1 0 01.684.949V19a2 2 0 01-2 2h-1C9.716 21 3 14.284 3 6V5z"/></svg>
                      <span className="text-[10px] font-medium text-theme-text-primary">Chiama</span>
                    </a>
                  )}
                  <button
                    onClick={() => navigator.clipboard?.writeText(customer.email || customer.telefono || '')}
                    className="flex flex-col items-center gap-1 px-2 py-2.5 rounded-lg border border-amber-500/20 bg-amber-500/5 hover:bg-amber-500/15 transition-colors text-center"
                  >
                    <svg className="w-4 h-4 text-amber-400" fill="none" stroke="currentColor" strokeWidth={2} viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" d="M8 5H6a2 2 0 00-2 2v12a2 2 0 002 2h10a2 2 0 002-2v-1M8 5a2 2 0 002 2h2a2 2 0 002-2M8 5a2 2 0 012-2h2a2 2 0 012 2m0 0h2a2 2 0 012 2v3m2 4H10m0 0l3-3m-3 3l3 3"/></svg>
                    <span className="text-[10px] font-medium text-theme-text-primary">Copia contatto</span>
                  </button>
                </div>
              </div>

              {/* Alert & Notifiche */}
              <div className="rounded-xl border border-theme-border bg-theme-bg-primary p-3">
                <div className="flex items-center justify-between mb-2.5">
                  <h3 className="text-[10px] font-bold text-theme-text-primary uppercase tracking-wider">Alert & Notifiche</h3>
                  {alerts.length > 0 && (
                    <span className="text-[10px] px-1.5 py-0.5 rounded-full bg-amber-500/20 text-amber-400 border border-amber-500/40 font-bold">{alerts.length}</span>
                  )}
                </div>
                {alerts.length === 0 ? (
                  <div className="text-xs text-theme-text-muted py-2">Nessuna notifica attiva</div>
                ) : (
                  <div className="space-y-1.5">
                    {alerts.map((a, i) => {
                      const colors = a.level === 'crit'
                        ? 'border-red-500/30 bg-red-500/5 text-red-400'
                        : a.level === 'warn'
                        ? 'border-amber-500/30 bg-amber-500/5 text-amber-400'
                        : 'border-blue-500/30 bg-blue-500/5 text-blue-400'
                      return (
                        <div key={i} className={`rounded-lg border p-2 ${colors}`}>
                          <div className="text-xs font-semibold leading-tight">{a.title}</div>
                          {a.detail && <div className="text-[10px] mt-0.5 text-theme-text-muted">{a.detail}</div>}
                        </div>
                      )
                    })}
                  </div>
                )}
              </div>

              {/* Affidabilita': score EMTN + i fatti che lo spiegano. */}
              <div className="rounded-xl border border-theme-border bg-theme-bg-primary p-3">
                <h3 className="text-[10px] font-bold text-theme-text-primary uppercase tracking-wider mb-1">Affidabilita'</h3>
                <AnelloScoreEMTN score={scoreEmtn} stato={scoreEmtnStato} />
                <div className="mt-2.5 space-y-1 text-xs">
                  <div className="flex justify-between"><span className="text-theme-text-muted">Puntualita' pagamenti</span><span className="font-medium text-theme-text-primary tabular-nums">{kpis.punctuality}%</span></div>
                  <div className="flex justify-between"><span className="text-theme-text-muted">Danni</span><span className="font-medium text-theme-text-primary tabular-nums">{kpis.danniCount}</span></div>
                  <div className="flex justify-between"><span className="text-theme-text-muted">Penali</span><span className="font-medium text-theme-text-primary tabular-nums">{kpis.penaliCount}</span></div>
                  <div className="flex justify-between"><span className="text-theme-text-muted">Annullate</span><span className="font-medium text-theme-text-primary tabular-nums">{kpis.cancelled}</span></div>
                </div>
                <div className={`mt-2.5 rounded-lg border px-2.5 py-1.5 text-xs font-semibold ${insight.bg} ${insight.color}`}>{insight.label}</div>
              </div>

              {/* Documenti */}
              <div className="rounded-xl border border-theme-border bg-theme-bg-primary p-3">
                <div className="flex items-center justify-between mb-2.5">
                  <h3 className="text-[10px] font-bold text-theme-text-primary uppercase tracking-wider">Documenti</h3>
                  <span className="text-[10px] text-theme-text-muted">{documents.length} archiviati</span>
                </div>
                <div className="space-y-1.5">
                  {[
                    { key: 'patente', label: 'Patente', types: ['drivers_license_front', 'drivers_license_back'] },
                    { key: 'carta_identita', label: 'Carta identità', types: ['identity_document_front', 'identity_document_back'] },
                    { key: 'codice_fiscale', label: 'Codice fiscale', types: ['codice_fiscale_front', 'codice_fiscale_back'] },
                    { key: 'libretto', label: 'Libretto', types: ['libretto_front', 'libretto_back'], optional: true },
                  ].map(d => {
                    const status = docGroupStatus(d.types, d.optional)
                    return (
                      <div key={d.key} className="flex items-center justify-between text-xs">
                        <span className="text-theme-text-secondary">{d.label}</span>
                        <span className={`font-semibold ${status.color}`}>{status.label}</span>
                      </div>
                    )
                  })}
                </div>
              </div>

              {/* Carte tokenizzate (multi-carta) — ogni carta ha il bottone
                  Addebita (debito reale, non pre-autorizzazione). */}
              {(() => {
                const cards = listCardsFromMetadata(customer.metadata).filter(c => !deletedCardIds.has(c.contractId))
                // Il pulsante Addebito è SEMPRE presente nella scheda: senza carta
                // tokenizzata resta visibile ma disabilitato (lo gestisce il componente).
                if (cards.length === 0) return (
                  <CustomerAddebitoButton cards={[]} customerEmail={customer.email} customerName={customerName} />
                )
                return (
                  <div className="rounded-xl border border-emerald-500/30 bg-emerald-500/5 p-3 space-y-3">
                    <div className="flex items-center justify-between">
                      <h3 className="text-[10px] font-bold text-emerald-400 uppercase tracking-wider">
                        {cards.length > 1 ? `Carte su file (${cards.length})` : 'Carta su file'}
                      </h3>
                      <span className="text-[9px] px-1.5 py-0.5 rounded-full bg-emerald-500/20 text-emerald-300 border border-emerald-500/40 font-bold uppercase">Tokenizzata</span>
                    </div>
                    {cards.map((card) => (
                      <div key={card.contractId} className="border-t border-emerald-500/15 pt-2 first:border-t-0 first:pt-0">
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0">
                            <div className="font-mono text-sm text-theme-text-primary truncate">
                              {card.maskedPan || '•••• •••• •••• ••••'}
                            </div>
                            <div className="flex items-center gap-1.5 mt-1 text-[10px] text-theme-text-muted">
                              {card.isDefault && <span className="px-1.5 py-0.5 rounded bg-dr7-gold/15 text-dr7-gold border border-dr7-gold/30 uppercase font-bold">Predefinita</span>}
                              {card.circuit && <span className="uppercase">{card.circuit}</span>}
                              {card.cardType && <span className="text-theme-text-muted/70">· {card.cardType}</span>}
                            </div>
                          </div>
                          <CardDeleteButton
                            contractId={card.contractId}
                            cardLabel={card.maskedPan || card.circuit || undefined}
                            onDeleted={(cid) => setDeletedCardIds(s => new Set(s).add(cid))}
                          />
                        </div>
                      </div>
                    ))}
                    <CustomerAddebitoButton
                      cards={cards}
                      customerEmail={customer.email}
                      customerName={customerName}
                    />
                  </div>
                )
              })()}
            </div>
          </aside>
        </div>
      </div>
    </div>
  )
}

function Row({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex justify-between text-sm">
      <span className="text-theme-text-muted">{label}</span>
      <span className="text-theme-text-primary font-medium">{value}</span>
    </div>
  )
}
