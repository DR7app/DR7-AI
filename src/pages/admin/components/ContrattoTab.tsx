import { useState, useEffect, useRef } from 'react'
import { useStatoTab, statoPronto } from '../../../utils/statoTab'
import { ScheletroBarra, ScheletroPagina } from '../../../components/Scheletro'
import toast from 'react-hot-toast'
import { supabase } from '../../../supabaseClient'
import { authFetch } from '../../../utils/authFetch'
import DateRangeFilter from '../../../components/DateRangeFilter'
import BarraRicerca from '../../../components/admin/BarraRicerca'
import { cifreTelefono } from '../../../utils/ricerca'
import Paginazione from './Paginazione'
import AddressAutocomplete from './AddressAutocomplete'
import EuropeanDateInput from '../../../components/EuropeanDateInput'
import MoneyInput from '../../../components/MoneyInput'
import TelefonoConPrefisso from '../../../components/TelefonoConPrefisso'
import MissingFieldsModal from '../../../components/MissingFieldsModal'
import { useSelezioneMultipla } from '../../../utils/selezioneMultipla'
import { BarraSelezioneMultipla, CasellaSelezione } from '../../../components/SelezioneMultipla'
import { romeIsoFromParts } from '../../../utils/timezoneUtils'
import { scaricaAuditTrailPdf } from '../../../utils/scaricaAuditTrailPdf'
import { apriAuditFirma } from '../../../utils/apriAuditFirma'
import PulsanteSicurezzaFirma from './SicurezzaFirma'
import { percorsoStorage } from '../../../utils/percorsoStorage'

interface Contract {
  id: string
  contract_number: string
  contract_date: string
  customer_name: string
  customer_email: string
  customer_phone: string
  customer_address: string
  customer_tax_code: string
  customer_license_number?: string
  vehicle_name: string
  rental_start_date: string
  rental_end_date: string
  daily_rate: number
  total_days: number
  total_amount: number
  deposit_amount?: number
  status: 'active' | 'completed' | 'cancelled'
  notes?: string
  created_at: string
  pdf_url?: string
  booking_id: string
  signed_pdf_url?: string
  signers?: SignerStatus[]
}

// Un firmatario del contratto: la persona (dal booking_details) + lo stato di
// firma sovrapposto dalle signature_requests. status può anche essere
// 'not_sent' quando la persona è sul contratto ma non ha ancora ricevuto la
// richiesta di firma.
interface SignerStatus {
  signer_name: string
  signer_phone?: string
  role: string
  status: string // signed | otp_verified | otp_sent | pending | expired | cancelled | not_sent
  signed_at?: string | null
}

// NB: la tabella signature_requests NON ha una colonna 'role'. Abbiniamo
// quindi ogni persona del contratto alla sua firma per NOME (e telefono come
// fallback). 'superseded' = vecchia richiesta sostituita da un "Rinvia
// contratto"; conta meno di 'signed'/'pending'.
const SIGNER_STATUS_RANK: Record<string, number> = {
  signed: 0, otp_verified: 1, otp_sent: 2, pending: 3, superseded: 4, expired: 5, cancelled: 6,
}
const SIGNER_ROLE_ORDER = ['1_guidatore', '2_guidatore', 'garante', 'fideiussore_1', 'fideiussore_2', 'fideiussore_3']

function signerRoleLabel(role: string): string {
  switch (role) {
    case '1_guidatore': return '1° guidatore'
    case '2_guidatore': return '2° guidatore'
    case 'garante': return 'Garante'
    case 'fideiussore_1': return 'Fideiussore 1'
    case 'fideiussore_2': return 'Fideiussore 2'
    case 'fideiussore_3': return 'Fideiussore 3'
    default: return role || 'Firmatario'
  }
}

function normName(s: string | null | undefined): string {
  return (s || '').toLowerCase().replace(/\s+/g, ' ').trim()
}
// Ultime 9 cifre del telefono (ignora prefissi/formattazioni diverse).
function normPhone(s: string | null | undefined): string {
  return (s || '').replace(/\D/g, '').slice(-9)
}

// Miglior stato firma per una persona, abbinando le signature_requests per
// NOME (o telefono). Ritorna 'not_sent' se non c'è nessuna richiesta per lei.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function statusForPerson(name: string, phone: string | undefined, rows: any[]): { status: string; signed_at?: string | null } {
  const nn = normName(name)
  const np = normPhone(phone)
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let best: any = null
  for (const r of rows) {
    const matchName = !!nn && normName(r.signer_name) === nn
    const matchPhone = np.length >= 6 && normPhone(r.signer_phone) === np
    if (!matchName && !matchPhone) continue
    if (!best) { best = r; continue }
    const rRank = SIGNER_STATUS_RANK[r.status] ?? 9
    const pRank = SIGNER_STATUS_RANK[best.status] ?? 9
    const rT = r.signed_at || r.created_at || ''
    const pT = best.signed_at || best.created_at || ''
    if (rRank < pRank || (rRank === pRank && rT > pT)) best = r
  }
  return best ? { status: best.status, signed_at: best.signed_at || null } : { status: 'not_sent', signed_at: null }
}

// Lista COMPLETA dei firmatari dal booking_details (1°/2° guidatore, garante,
// fideiussori) con lo stato firma sovrapposto (abbinato per nome/telefono).
// Compaiono sempre, anche prima dell'invio ('not_sent').
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function buildContractSigners(c: any, sigRows: any[]): SignerStatus[] {
  const bd = c?.bookings?.booking_details || {}
  const out: SignerStatus[] = []
  const add = (role: string, name: string, phone?: string) => {
    const n = (name || '').trim()
    if (!n) return
    const st = statusForPerson(n, phone, sigRows)
    out.push({ role, signer_name: n, signer_phone: phone || '', status: st.status, signed_at: st.signed_at })
  }

  add('1_guidatore', c.customer_name || bd?.customer?.fullName || c?.bookings?.customer_name || '', c.customer_phone || bd?.customer?.phone)

  const sd = bd?.second_driver
  if (sd) {
    const sdName = (sd.name && sd.surname) ? `${sd.name} ${sd.surname}`
      : (sd.fullName || sd.full_name || [sd.nome, sd.cognome].filter(Boolean).join(' '))
    add('2_guidatore', sdName, sd.phone || sd.telefono)
  }

  const g = bd?.garante_veicolo
  if (g && g.tipo !== 'guidatore') {
    add('garante', `${g.nome || ''} ${g.cognome || ''}`.trim(), g.telefono || g.phone)
  }

  const fids = Array.isArray(bd?.guarantors) ? bd.guarantors : []
  for (let n = 1; n <= 3; n++) {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const row = fids.find((r: any) => Number(r?.index) === n)
    if (!row) continue
    add(`fideiussore_${n}`, String(row[`garante_${n}_nome_cognome`] || ''), String(row[`garante_${n}_telefono`] || ''))
  }

  const rank = (role: string) => {
    const i = SIGNER_ROLE_ORDER.indexOf(role)
    return i === -1 ? 999 : i
  }
  return out.sort((a, b) => rank(a.role) - rank(b.role))
}

/**
 * Nome del file modello nel bucket `templates`, per business.
 * Deve restare allineato a `modelloDelBusiness` in generate-contract.ts:
 * la funzione cerca questi nomi esatti.
 */
function fileModello(serviceType?: string): string {
  switch (String(serviceType || '').toLowerCase()) {
    case 'boat_rental': return 'contract_mare.pdf'
    case 'heli_rental': return 'contract_aria.pdf'
    case 'stay_rental': return 'contract_soggiorni.pdf'
    default: return 'master_contract.pdf'
  }
}

/**
 * 2026-08-14 — `serviceType` rende questa tab utilizzabile da Mare, Aria e
 * Soggiorni: ognuno carica il PROPRIO modello di contratto, esattamente come
 * fa il Noleggio Terra col master. Omesso = Terra, comportamento invariato.
 */
export default function ContrattoTab({ serviceType }: { serviceType?: string } = {}) {
  // 26/09/2026 — percorso passato da percorsoStorage: un nome con accenti o spazi
  // faceva rifiutare il file allo storage (incidente firma "Huracán").
  const NOME_MODELLO = percorsoStorage(fileModello(serviceType))
  const [contracts, setContracts] = useStatoTab<Contract[]>(`contratti:${serviceType || 'rental'}`, [])
  const [loading, setLoading] = useState(() => !statoPronto(`contratti:${serviceType || 'rental'}`))
  const [showForm, setShowForm] = useState(false)
  // Scheda cliente incompleta: il server rifiuta di stampare e dice cosa
  // manca, qui si apre il popup per completarla e si riprova.
  const [datiMancanti, setDatiMancanti] = useState<{ bookingId: string; campi: string[]; cliente: Record<string, unknown> } | null>(null)

  /** Apre il popup dei campi mancanti sulla scheda del cliente. */
  async function apriDatiMancanti(bookingId: string, campi: string[], customerId?: string | null) {
    let cliente: Record<string, unknown> = customerId ? { id: customerId } : {}
    if (customerId) {
      try {
        const resp = await authFetch(`/.netlify/functions/get-customer?id=${customerId}`)
        if (resp.ok) cliente = (await resp.json()).customer || cliente
      } catch { /* si apre lo stesso con il solo id */ }
    }
    setDatiMancanti({ bookingId, campi, cliente })
  }

  /** Rigenera dopo aver completato la scheda (o forzando, se si e' scelto). */
  async function rigeneraContratto(bookingId: string, ignoraDatiMancanti = false) {
    try {
      toast.loading('Rigenerazione contratto...', { id: 'regen' })
      const res = await authFetch('/.netlify/functions/generate-contract', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ bookingId, ...(ignoraDatiMancanti ? {} : { verificaDati: true }) }),
      })
      const data = await res.json().catch(() => ({}))
      if (res.status === 422 && Array.isArray(data.datiMancanti)) {
        toast.dismiss('regen')
        await apriDatiMancanti(bookingId, data.datiMancanti, data.customerId)
        return
      }
      if (!res.ok) throw new Error(data.error || data.message || res.statusText)
      toast.success('Contratto rigenerato!', { id: 'regen' })
      if (data.url) window.open(data.url, '_blank', 'noopener,noreferrer')
      loadContracts()
    } catch (err: unknown) {
      toast.error('Errore: ' + (err instanceof Error ? err.message : String(err)), { id: 'regen' })
    }
  }
  const [editingId, setEditingId] = useState<string | null>(null)
  const [searchQuery, setSearchQuery] = useState('')
  // 2026-06-01: filtro periodo Da/A — su created_at del contratto.
  const [dateRange, setDateRange] = useState<{ from: string; to: string }>({ from: '', to: '' })

  /**
   * Elenco a pagine, chiesto al server (02/09/2026).
   *
   * Prima si scaricavano TUTTI i contratti con dentro il `booking_details`
   * della prenotazione (3,2 KB a riga: 2,9 MB per 900 contratti) e si
   * filtrava nel browser. Oltre all'attesa c'era un buco vero: PostgREST
   * manda al massimo 1000 righe, quindi con 5.856 contratti i piu' vecchi
   * non comparivano affatto.
   *
   * Ora business, ricerca e periodo li applica il server e arrivano 25 righe
   * per volta; il `booking_details`, che serve per l'elenco dei firmatari,
   * si chiede solo per le righe che finiscono a schermo. Le regole di
   * selezione sono le stesse di prima, spostate dentro la query.
   */
  const CONTRATTI_PER_PAGINA = 25
  // Contratti scritti a mano, senza prenotazione collegata: si leggono a
  // parte e si mescolano per data. Sono una manciata; il tetto e' solo per
  // non trasformare un caso raro in una lettura pesante a ogni pagina.
  const MAX_SENZA_PRENOTAZIONE = 200
  const [contrattiPagina, setContrattiPagina] = useState(1)
  const [totaleContratti, setTotaleContratti] = useState(0)
  // La ricerca aspetta che si smetta di digitare: una query per parola cercata,
  // non una per tasto premuto.
  const [ricerca, setRicerca] = useState('')
  useEffect(() => {
    const attesa = setTimeout(() => setRicerca(searchQuery.trim()), 300)
    return () => clearTimeout(attesa)
  }, [searchQuery])
  // Cambiare ricerca o periodo riporta alla prima pagina.
  useEffect(() => { setContrattiPagina(1) }, [ricerca, dateRange.from, dateRange.to])

  // Master contract template — Supabase Storage bucket 'templates' /
  // file 'master_contract.pdf'. Generate-contract.ts lo scarica con
  // cache-busting (?t=Date.now()) ad ogni generazione, quindi un nuovo
  // upload e\' subito attivo senza redeploy.
  const [tmplInfo, setTmplInfo] = useState<{ size: number; updated_at: string | null } | null>(null)
  const [tmplLoading, setTmplLoading] = useState(true)
  const [tmplUploading, setTmplUploading] = useState(false)

  async function loadMasterTemplateInfo() {
    setTmplLoading(true)
    try {
      const { data, error } = await supabase.storage.from('templates').list('', { limit: 100 })
      if (error) throw error
      const f = (data || []).find(x => x.name === NOME_MODELLO)
      setTmplInfo(f ? {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        size: (f.metadata as any)?.size || 0,
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        updated_at: (f as any).updated_at || (f.metadata as any)?.lastModified || null,
      } : null)
    } catch (e) {
      console.error('master template info load failed', e)
      setTmplInfo(null)
    } finally {
      setTmplLoading(false)
    }
  }

  useEffect(() => { loadMasterTemplateInfo() }, [])

  async function handleUploadMasterTemplate(file: File) {
    if (!file) return
    if (file.type !== 'application/pdf' && !file.name.toLowerCase().endsWith('.pdf')) {
      toast.error('Carica un file PDF (.pdf)')
      return
    }
    if (file.size > 20 * 1024 * 1024) {
      toast.error('File troppo grande (max 20 MB)')
      return
    }
    const ok = window.confirm(
      `Sostituire il master contract attuale con "${file.name}" (${(file.size / 1024).toFixed(0)} KB)?\n\n` +
      'Tutti i nuovi contratti generati useranno subito questa versione. ' +
      'Il file precedente non sara\' recuperabile.'
    )
    if (!ok) return
    setTmplUploading(true)
    try {
      const { error } = await supabase.storage
        .from('templates')
        .upload(NOME_MODELLO, file, {
          contentType: 'application/pdf',
          upsert: true,
          cacheControl: '0',
        })
      if (error) throw error
      toast.success('Master contract aggiornato')
      await loadMasterTemplateInfo()
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e)
      toast.error('Upload fallito: ' + msg)
    } finally {
      setTmplUploading(false)
    }
  }

  function fmtSize(bytes: number): string {
    if (!bytes) return '—'
    if (bytes < 1024) return `${bytes} B`
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
    return `${(bytes / 1024 / 1024).toFixed(2)} MB`
  }

  const [formData, setFormData] = useState({
    contract_number: '',
    contract_date: new Date().toISOString().split('T')[0],
    customer_name: '',
    customer_email: '',
    customer_phone: '',
    customer_address: '',
    customer_tax_code: '',
    customer_license_number: '',
    vehicle_name: '',
    rental_start_date: new Date().toISOString().split('T')[0],
    rental_end_date: new Date().toISOString().split('T')[0],
    daily_rate: 0,
    deposit_amount: 0,
    status: 'active' as 'active' | 'completed' | 'cancelled',
    notes: ''
  })

  useEffect(() => {
    loadContracts()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [serviceType, contrattiPagina, ricerca, dateRange.from, dateRange.to])

  // Ogni caricamento ha un numero: se nel frattempo si e' cambiata pagina o
  // ricerca, la risposta vecchia che arriva dopo viene buttata.
  const richiestaRef = useRef(0)

  // Dopo un'eliminazione il totale in fondo non e' piu' quello: la lettura
  // successiva lo richiede, anche se non siamo sulla prima pagina.
  const ricontaRef = useRef(false)

  // Estremi UTC della giornata Europe/Rome: il filtro periodo e' su created_at,
  // che e' salvato in UTC. `romeIsoFromParts` tiene conto dell'ora legale.
  function inizioGiornoRoma(giorno: string): string {
    return romeIsoFromParts(giorno, '00:00')
  }
  function inizioGiornoDopoRoma(giorno: string): string {
    const d = new Date(`${giorno}T12:00:00Z`)
    d.setUTCDate(d.getUTCDate() + 1)
    return romeIsoFromParts(d.toISOString().slice(0, 10), '00:00')
  }

  async function loadContracts() {
    const richiesta = ++richiestaRef.current
    setLoading(true)
    try {
      // Ricerca e periodo: identici a quelli che prima giravano nel browser,
      // solo chiesti al server. La ricerca guarda nome, numero contratto ed
      // email, il periodo il created_at del contratto.
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const filtriComuni = (q: any) => {
        if (ricerca) {
          // Virgole e parentesi separano le condizioni di PostgREST: vanno
          // tolte, altrimenti la query fallisce e l'elenco resta vuoto.
          const testo = ricerca.replace(/[(),%*\\]/g, ' ').trim()
          // 02/10/2026: ogni parola deve comparire in uno dei campi (un .or()
          // per parola, PostgREST li mette in AND): "rossi mario" trova Mario
          // Rossi. Campi: nome, numero contratto, email, telefono, codice
          // fiscale, veicolo. Il telefono si cerca anche per sole cifre (+39 tolto).
          const parole = testo ? testo.split(/\s+/).slice(0, 5) : []
          for (const p of parole) {
            const condizioni = ['customer_name', 'contract_number', 'customer_email', 'customer_phone', 'customer_tax_code', 'vehicle_name']
              .map(c => `${c}.ilike.%${p}%`)
            const cifre = cifreTelefono(p)
            if (cifre.length >= 3 && cifre !== p) condizioni.push(`customer_phone.ilike.%${cifre}%`)
            q = q.or(condizioni.join(','))
          }
        }
        if (dateRange.from) q = q.gte('created_at', inizioGiornoRoma(dateRange.from))
        if (dateRange.to) q = q.lt('created_at', inizioGiornoDopoRoma(dateRange.to))
        return q.order('updated_at', { ascending: false })
      }

      // 2026-08-14: la tab e' condivisa fra Terra/Mare/Aria/Soggiorni. Senza
      // questo filtro OGNI business vedeva TUTTI i contratti, quindi i
      // contratti auto comparivano dentro Mare e Aria. Si filtra sul
      // service_type della prenotazione collegata (il contratto non ha una
      // colonna propria), con dentro booking_details come riserva quando la
      // colonna e' vuota: e' lo stesso ordine di priorita' di prima.
      // Terra = tutto cio' che non e' un altro business.
      const ALTRI_BUSINESS = 'boat_rental,heli_rental,stay_rental'
      const businessCorrente = String(serviceType || '').toLowerCase()
      const filtroBusiness = businessCorrente
        ? `service_type.eq.${businessCorrente},and(service_type.is.null,booking_details->>service_type.eq.${businessCorrente})`
        : `service_type.not.in.(${ALTRI_BUSINESS}),and(service_type.is.null,or(booking_details->>service_type.is.null,booking_details->>service_type.not.in.(${ALTRI_BUSINESS})))`

      // Del `booking_details` (3,2 KB a riga) servono SOLO i quattro rami da
      // cui si ricavano i firmatari. Chiedendo quelli invece dell'oggetto
      // intero la pagina scende da 99,6 KB a 34,2 KB: stessi 25 contratti,
      // stesse informazioni a schermo.
      // `!inner`: il filtro per business deve tagliare i CONTRATTI, non solo
      // svuotare la prenotazione agganciata. Senza, Mare e Aria mostravano di
      // nuovo tutti i contratti auto.
      const COLONNE_ELENCO = '*, bookings!inner(customer_name, customer_email, customer_phone, service_type,'
        + ' bd_cliente:booking_details->customer,'
        + ' bd_secondo:booking_details->second_driver,'
        + ' bd_garante:booking_details->garante_veicolo,'
        + ' bd_fideiussori:booking_details->guarantors)'

      const da = (contrattiPagina - 1) * CONTRATTI_PER_PAGINA
      const a = da + CONTRATTI_PER_PAGINA - 1

      // Il totale si conta solo quando serve: cambiare pagina non cambia
      // quante righe ci sono, e ogni filtro riporta alla prima pagina.
      const conteggio = (contrattiPagina === 1 || ricontaRef.current) ? { count: 'exact' as const } : undefined
      ricontaRef.current = false

      // Una lettura sola, gia' tagliata dal server e con dentro le righe
      // intere. Prima erano due giri in fila (prima gli id, poi le righe) e il
      // primo si portava dietro tutte le pagine precedenti: alla pagina 40
      // scaricava mille righe per mostrarne 25.
      //
      // I contratti scritti a mano da questa tab non hanno prenotazione
      // collegata e il join `!inner` li lascerebbe fuori: si contano a parte.
      // Sono una manciata, quindi la strada normale e' quella dove non ce ne
      // sono e questa lettura basta da sola.
      const [conPrenotazione, senzaPrenotazione] = await Promise.all([
        filtriComuni(supabase
          .from('contracts')
          .select(COLONNE_ELENCO, conteggio)
          .or(filtroBusiness, { referencedTable: 'bookings' })
        ).range(da, a),
        businessCorrente ? null : filtriComuni(supabase
          .from('contracts')
          .select('id, updated_at', { count: 'exact' })
          .is('booking_id', null)
        ).range(0, MAX_SENZA_PRENOTAZIONE - 1),
      ])
      if (conPrenotazione.error) throw conPrenotazione.error
      if (senzaPrenotazione?.error) throw senzaPrenotazione.error

      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const senza = (senzaPrenotazione?.data || []) as any[]
      const totale = conteggio
        ? (conPrenotazione.count || 0) + (senzaPrenotazione?.count || 0)
        : totaleContratti

      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      let rows: any[] = (conPrenotazione.data || []) as any[]
      if (senza.length > 0) {
        // Caso raro: ci sono contratti senza prenotazione e vanno mescolati
        // per data con gli altri. Ognuno di loro puo' spingere in avanti di un
        // posto le righe che seguono, quindi si riapre la finestra allargata
        // di altrettanti posti: la pagina esce esatta senza dover scaricare
        // tutto quello che viene prima.
        const inizio = Math.max(0, da - senza.length)
        const [finestra, righeSenza] = await Promise.all([
          filtriComuni(supabase
            .from('contracts')
            .select(COLONNE_ELENCO)
            .or(filtroBusiness, { referencedTable: 'bookings' })
          ).range(inizio, a),
          filtriComuni(supabase
            .from('contracts')
            .select('*')
            .is('booking_id', null)
          ).range(0, MAX_SENZA_PRENOTAZIONE - 1),
        ])
        if (finestra.error) throw finestra.error
        if (righeSenza.error) throw righeSenza.error
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const unite = [...(finestra.data || []), ...(righeSenza.data || [])] as any[]
        unite.sort((x, y) => String(y.updated_at || '').localeCompare(String(x.updated_at || '')))
        rows = unite.slice(da - inizio, da - inizio + CONTRATTI_PER_PAGINA)
      }

      // I quattro rami arrivano come colonne a se': si rimettono dentro un
      // `booking_details`, cosi' `buildContractSigners` e il resto della tab
      // leggono quello che hanno sempre letto.
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      for (const c of rows as any[]) {
        const b = c?.bookings
        if (!b) continue
        b.booking_details = {
          customer: b.bd_cliente ?? undefined,
          second_driver: b.bd_secondo ?? undefined,
          garante_veicolo: b.bd_garante ?? undefined,
          guarantors: b.bd_fideiussori ?? undefined,
        }
      }

      // Stato firma: matchiamo per BOOKING_ID (oltre che per contract_id).
      // Con righe contratto duplicate per una prenotazione, le firme possono
      // puntare a una riga diversa o solo al booking → matchando solo per
      // contract_id risultavano "non firmate" anche se qualcuno aveva firmato.
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const contractIds = rows.map((c: any) => c.id).filter(Boolean)
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const bookingIds = rows.map((c: any) => c.booking_id).filter(Boolean)
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const sigById = new Map<string, any>()
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const collect = (rows: any[] | null) => { for (const s of rows || []) if (s?.id) sigById.set(s.id, s) }
      // NB: NIENTE colonna 'role' (non esiste su signature_requests: includerla
      // faceva fallire l'intera query → tutti "Non inviato").
      const SIG_COLS = 'id, contract_id, booking_id, signer_name, signer_phone, status, signed_at, created_at'
      // Batch dell'IN: con molte righe la lista di id supererebbe la lunghezza
      // max dell'URL e la query fallirebbe (di nuovo tutti "Non inviato").
      // 02/09/2026: i blocchi partono INSIEME.
      //
      // Prima si aspettava un blocco alla volta, prima tutti quelli per
      // booking_id e poi tutti quelli per contract_id: con mille contratti
      // erano ventiquattro viaggi in fila, uno dietro l'altro. Stesse righe,
      // stesso raggruppamento: cambia solo che partono in parallelo.
      const fetchByColumn = (column: string, ids: string[]) => {
        const blocchi: string[][] = []
        for (let i = 0; i < ids.length; i += 80) blocchi.push(ids.slice(i, i + 80))
        return Promise.all(blocchi.map(chunk => supabase
          .from('signature_requests').select(SIG_COLS).in(column, chunk)
          .then(r => collect(r.data))))
      }
      await Promise.all([
        bookingIds.length > 0 ? fetchByColumn('booking_id', bookingIds) : null,
        contractIds.length > 0 ? fetchByColumn('contract_id', contractIds) : null,
      ])
      const allSigs = Array.from(sigById.values())
      // Indice per contratto e per prenotazione: prima ogni contratto
      // ripercorreva TUTTE le firme (mille contratti per mille firme = un
      // milione di confronti a ogni caricamento).
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const perContratto = new Map<string, any[]>()
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const perPrenotazione = new Map<string, any[]>()
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      for (const s of allSigs as any[]) {
        if (s.contract_id) {
          const l = perContratto.get(s.contract_id) || []; l.push(s); perContratto.set(s.contract_id, l)
        }
        if (s.booking_id) {
          const l = perPrenotazione.get(s.booking_id) || []; l.push(s); perPrenotazione.set(s.booking_id, l)
        }
      }
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const sigsForContract = (c: any) => {
        const perId = c.id ? (perContratto.get(c.id) || []) : []
        const perBk = c.booking_id ? (perPrenotazione.get(c.booking_id) || []) : []
        if (perBk.length === 0) return perId
        if (perId.length === 0) return perBk
        // Una firma puo' essere raggiunta da entrambe le strade: si tiene una
        // volta sola, come faceva il filtro con l'OR.
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const viste = new Set(perId.map((s: any) => s.id))
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        return [...perId, ...perBk.filter((s: any) => !viste.has(s.id))]
      }

      // Resolve customer_name from booking if contract's customer_name is empty
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const resolved = rows.map((c: any) => {
        const b = c.bookings
        if (!c.customer_name && b) {
          c.customer_name = b.customer_name || b.booking_details?.customer?.fullName || ''
        }
        if (!c.customer_email && b) {
          c.customer_email = b.customer_email || b.booking_details?.customer?.email || ''
        }
        if (!c.customer_phone && b) {
          c.customer_phone = b.customer_phone || b.booking_details?.customer?.phone || ''
        }
        c.signers = buildContractSigners(c, sigsForContract(c))
        return c
      })
      // Se nel frattempo e' partito un altro caricamento (pagina o ricerca
      // cambiata), questa risposta e' vecchia e non deve toccare lo schermo.
      if (richiesta !== richiestaRef.current) return
      setContracts(resolved)
      setTotaleContratti(totale)
    } catch (error) {
      console.error('Failed to load contracts:', error)
    } finally {
      if (richiesta === richiestaRef.current) setLoading(false)
    }
  }

  function calculateTotalDays(): number {
    const start = new Date(formData.rental_start_date)
    const end = new Date(formData.rental_end_date)
    const diffTime = Math.abs(end.getTime() - start.getTime())
    const diffDays = Math.ceil(diffTime / (1000 * 60 * 60 * 24))
    return diffDays || 1
  }

  function calculateTotalAmount(): number {
    return calculateTotalDays() * formData.daily_rate
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault()
    try {
      const totalDays = calculateTotalDays()
      const totalAmount = calculateTotalAmount()

      const contractData = {
        ...formData,
        total_days: totalDays,
        total_amount: totalAmount
      }

      if (editingId) {
        const { error } = await supabase
          .from('contracts')
          .update(contractData)
          .eq('id', editingId)

        if (error) throw error
      } else {
        const { error } = await supabase
          .from('contracts')
          .insert([contractData])

        if (error) throw error
      }

      setShowForm(false)
      setEditingId(null)
      resetForm()
      loadContracts()
    } catch (error) {
      console.error('Failed to save contract:', error)
      alert('Impossibile salvare il contratto. Assicurati che la tabella "contracts" esista nel database.')
    }
  }

  function resetForm() {
    setFormData({
      contract_number: '',
      contract_date: new Date().toISOString().split('T')[0],
      customer_name: '',
      customer_email: '',
      customer_phone: '',
      customer_address: '',
      customer_tax_code: '',
      customer_license_number: '',
      vehicle_name: '',
      rental_start_date: new Date().toISOString().split('T')[0],
      rental_end_date: new Date().toISOString().split('T')[0],
      daily_rate: 0,
      deposit_amount: 0,
      status: 'active',
      notes: ''
    })
  }

  function handleEdit(contract: Contract) {
    setFormData({
      contract_number: contract.contract_number,
      contract_date: contract.contract_date,
      customer_name: contract.customer_name,
      customer_email: contract.customer_email,
      customer_phone: contract.customer_phone,
      customer_address: contract.customer_address,
      customer_tax_code: contract.customer_tax_code,
      customer_license_number: contract.customer_license_number || '',
      vehicle_name: contract.vehicle_name,
      rental_start_date: contract.rental_start_date,
      rental_end_date: contract.rental_end_date,
      daily_rate: contract.daily_rate,
      deposit_amount: contract.deposit_amount || 0,
      status: contract.status,
      notes: contract.notes || ''
    })
    setEditingId(contract.id)
    setShowForm(true)
  }

  async function handleDelete(id: string) {
    try {
      const { error } = await supabase
        .from('contracts')
        .delete()
        .eq('id', id)

      if (error) throw error
      ricontaRef.current = true
      loadContracts()
    } catch (error) {
      console.error('Failed to delete contract:', error)
      alert('Impossibile eliminare il contratto')
    }
  }

  /**
   * Selezione multipla (02/09/2026): prima i contratti si cancellavano uno
   * per uno, con un giro sul server per ognuno. Il comportamento delle
   * caselle sta in `SelezioneMultipla.tsx` ed e' lo stesso di ogni altra tab.
   */
  const selezione = useSelezioneMultipla()
  const [eliminandoSelezione, setEliminandoSelezione] = useState(false)

  async function eliminaSelezionati() {
    const ids = selezione.selezionati
    if (ids.length === 0) return
    const ok = window.confirm(
      `Eliminare ${ids.length} contratt${ids.length === 1 ? 'o' : 'i'}?\n\n` +
      'L\'operazione non si puo\' annullare.'
    )
    if (!ok) return
    setEliminandoSelezione(true)
    try {
      // A blocchi: la lista di id finisce nell'indirizzo della richiesta e
      // sopra un certo numero non ci starebbe.
      for (let i = 0; i < ids.length; i += 80) {
        const { error } = await supabase.from('contracts').delete().in('id', ids.slice(i, i + 80))
        if (error) throw error
      }
      toast.success(`${ids.length} contratt${ids.length === 1 ? 'o eliminato' : 'i eliminati'}`)
      selezione.azzera()
      ricontaRef.current = true
      loadContracts()
    } catch (error) {
      console.error('Eliminazione multipla contratti fallita:', error)
      toast.error('Impossibile eliminare i contratti selezionati')
    } finally {
      setEliminandoSelezione(false)
    }
  }


  const [sendingSignature, setSendingSignature] = useState<string | null>(null)

  async function handleSendSignatureEmail(contract: Contract) {
    if (!contract.pdf_url) {
      toast.error('Il contratto non ha un PDF generato.')
      return
    }
    // BUG FIX 2026-05-21: il bottone si chiama "Firma via WhatsApp" e il
    // backend (signature-init) invia il link via WhatsApp usando il
    // telefono. L'email serve solo come fallback se il telefono manca.
    // Prima qui bloccavamo su email mancante anche con telefono presente
    // → "EMAIL MANCANTE" pure su clienti con telefono valido.
    // 2026-05-30: NON blocchiamo più sul contatto del SOLO 1° guidatore.
    // Una prenotazione con garante deve poter inviare il contratto al garante
    // anche se il 1° guidatore è volutamente senza telefono/email (caso
    // sorpresa). È signature-init a decidere: invia a chi è raggiungibile
    // (garante / 2° guidatore / fideiussori) e rifiuta solo se NESSUN
    // firmatario lo è, restituendo un errore che mostriamo qui sotto.
    setSendingSignature(contract.id)
    try {
      // 25/09/2026: "Reinvia Contratto" qui rimandava il PDF GIA' GENERATO,
      // senza rifarlo. Prenotazioni invece lo rigenera prima. Caso DR72093:
      // dopo la correzione della cauzione, da qui e' ripartito il PDF vecchio
      // (cauzione vuota) e il garante, che quel PDF l'aveva gia' firmato, e'
      // stato saltato; da Prenotazioni e' ripartito il PDF nuovo a tutti.
      // Ora i due bottoni fanno la stessa cosa: si rigenera (riconducendo se
      // e' gia' firmato da tutti) e poi si manda il link a chi deve firmare.
      if (contract.booking_id) {
        const rcRes = await authFetch('/.netlify/functions/generate-contract', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ bookingId: contract.booking_id, reconduct: true })
        })
        const rcData = await rcRes.json().catch(() => ({} as { reconducted?: boolean; error?: string }))
        if (rcRes.ok && rcData?.reconducted) {
          toast.success('Contratto ricondotto (gia\' firmato, nuove date) — nessuna nuova firma richiesta')
          loadContracts()
          return
        }
        if (!rcRes.ok) {
          toast.error('Contratto non rigenerato: ' + (rcData?.error || `HTTP ${rcRes.status}`), { duration: 12000 })
          return
        }
      }
      const res = await fetch('/.netlify/functions/signature-init', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ contractId: contract.id, bookingId: contract.booking_id, immediato: true })
      })
      const data = await res.json()
      if (res.ok) {
        toast.success(data.message || `Link di firma inviato via WhatsApp a ${contract.customer_phone || contract.customer_name}`)
        loadContracts()
      } else {
        toast.error(data.error || 'Errore nell\'invio')
      }
    } catch (error: unknown) {
      console.error('Signature init error:', error)
      toast.error('Errore nell\'invio della richiesta di firma')
    } finally {
      setSendingSignature(null)
    }
  }

  // Scarica Contratto: salva il file sul computer (non lo apre in una scheda).
  // Se il contratto e' firmato scarica la versione firmata.
  async function handleScaricaPdf(contract: Contract) {
    const url = contract.signed_pdf_url || contract.pdf_url
    if (!url) return
    const nome = `${contract.contract_number}${contract.signed_pdf_url ? '_firmato' : ''}.pdf`
    try {
      const res = await fetch(url)
      if (!res.ok) throw new Error(res.statusText)
      const blob = await res.blob()
      const href = URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = href
      a.download = nome
      document.body.appendChild(a)
      a.click()
      a.remove()
      setTimeout(() => URL.revokeObjectURL(href), 1000)
    } catch {
      // Download bloccato (CORS o rete): si apre il PDF, da salvare a mano.
      window.open(url, '_blank', 'noopener,noreferrer')
    }
  }

  async function handleScaricaAuditTrail(contract: Contract) {
    try {
      toast.loading('Preparazione audit trail...', { id: 'audit-pdf' })
      await scaricaAuditTrailPdf({ contractId: contract.id }, `${contract.contract_number}_audit_trail.pdf`)
      toast.dismiss('audit-pdf')
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : String(err), { id: 'audit-pdf' })
    }
  }

  function handleViewAuditTrail(contract: Contract) {
    apriAuditFirma({ contractId: contract.id })
      .catch((err: unknown) => toast.error(err instanceof Error ? err.message : String(err)))
  }


  // Lo spinner a tutta pagina solo al primo caricamento: cambiando pagina o
  // scrivendo nella ricerca l'elenco resta a schermo.
  if (loading && contracts.length === 0) {
    return (
      <ScheletroPagina righe={8} colonne={6} />
    )
  }

  if (showForm) {
    return (
      <div className="bg-theme-bg-secondary rounded-lg p-6">
        <div className="flex justify-between items-center mb-6">
          <h2 className="text-2xl font-bold text-theme-text-primary">
            {editingId ? 'Modifica Contratto' : 'Nuovo Contratto'}
          </h2>
          <button
            onClick={() => {
              setShowForm(false)
              setEditingId(null)
              resetForm()
            }}
            className="text-theme-text-muted hover:text-theme-text-primary"
          >
            ✕ Chiudi
          </button>
        </div>

        <form onSubmit={handleSubmit} className="space-y-6">
          {/* Contract Info */}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div>
              <label className="block text-sm font-medium text-theme-text-secondary mb-2">Numero Contratto *</label>
              <input
                type="text"
                value={formData.contract_number}
                onChange={(e) => setFormData({ ...formData, contract_number: e.target.value })}
                className="w-full bg-theme-bg-tertiary border border-theme-border rounded px-3 py-2 text-theme-text-primary"
                required
              />
            </div>
            <div>
              <label className="block text-sm font-medium text-theme-text-secondary mb-2">Data Contratto *</label>
              <EuropeanDateInput
                value={formData.contract_date}
                onChange={(__v: string) => setFormData({ ...formData, contract_date: __v })}
                className="w-full bg-theme-bg-tertiary border border-theme-border rounded px-3 py-2 text-theme-text-primary"
                required
              />
            </div>
          </div>

          {/* Customer Info */}
          <div className="border-t border-theme-border pt-4">
            <h3 className="text-lg font-bold text-theme-text-primary mb-4">Informazioni Cliente</h3>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div>
                <label className="block text-sm font-medium text-theme-text-secondary mb-2">Nome Cliente *</label>
                <input
                  type="text"
                  value={formData.customer_name}
                  onChange={(e) => setFormData({ ...formData, customer_name: e.target.value })}
                  className="w-full bg-theme-bg-tertiary border border-theme-border rounded px-3 py-2 text-theme-text-primary"
                  required
                />
              </div>
              <div>
                <label className="block text-sm font-medium text-theme-text-secondary mb-2">Email</label>
                <input
                  type="email"
                  value={formData.customer_email}
                  onChange={(e) => setFormData({ ...formData, customer_email: e.target.value })}
                  className="w-full bg-theme-bg-tertiary border border-theme-border rounded px-3 py-2 text-theme-text-primary"
                />
              </div>
              <div>
                <label className="block text-sm font-medium text-theme-text-secondary mb-2">Telefono</label>
                <TelefonoConPrefisso
                  value={formData.customer_phone}
                  onChange={(v) => setFormData({ ...formData, customer_phone: v })}
                  className="flex-1 min-w-0 bg-theme-bg-tertiary border border-theme-border rounded px-3 py-2 text-theme-text-primary"
                  selectClassName="w-[104px] shrink-0 bg-theme-bg-tertiary border border-theme-border rounded px-2 py-2 text-theme-text-primary"
                  mostraAnteprima={false}
                />
              </div>
              <div>
                <label className="block text-sm font-medium text-theme-text-secondary mb-2">Codice Fiscale</label>
                <input
                  type="text"
                  value={formData.customer_tax_code}
                  onChange={(e) => setFormData({ ...formData, customer_tax_code: e.target.value })}
                  className="w-full bg-theme-bg-tertiary border border-theme-border rounded px-3 py-2 text-theme-text-primary"
                />
              </div>
              <div className="md:col-span-2">
                <label className="block text-sm font-medium text-theme-text-secondary mb-2">Indirizzo</label>
                <AddressAutocomplete
                  value={formData.customer_address}
                  onChange={(v) => setFormData({ ...formData, customer_address: v })}
                  className="w-full bg-theme-bg-tertiary border border-theme-border rounded px-3 py-2 text-theme-text-primary"
                />
              </div>
              <div>
                <label className="block text-sm font-medium text-theme-text-secondary mb-2">Patente N.</label>
                <input
                  type="text"
                  value={formData.customer_license_number}
                  onChange={(e) => setFormData({ ...formData, customer_license_number: e.target.value })}
                  className="w-full bg-theme-bg-tertiary border border-theme-border rounded px-3 py-2 text-theme-text-primary"
                />
              </div>
            </div>
          </div>

          {/* Rental Info */}
          <div className="border-t border-theme-border pt-4">
            <h3 className="text-lg font-bold text-theme-text-primary mb-4">Dettagli Noleggio</h3>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div className="md:col-span-2">
                <label className="block text-sm font-medium text-theme-text-secondary mb-2">Veicolo *</label>
                <input
                  type="text"
                  value={formData.vehicle_name}
                  onChange={(e) => setFormData({ ...formData, vehicle_name: e.target.value })}
                  className="w-full bg-theme-bg-tertiary border border-theme-border rounded px-3 py-2 text-theme-text-primary"
                  required
                />
              </div>
              <div>
                <label className="block text-sm font-medium text-theme-text-secondary mb-2">Data Inizio *</label>
                <EuropeanDateInput
                  value={formData.rental_start_date}
                  onChange={(__v: string) => setFormData({ ...formData, rental_start_date: __v })}
                  className="w-full bg-theme-bg-tertiary border border-theme-border rounded px-3 py-2 text-theme-text-primary"
                  required
                />
              </div>
              <div>
                <label className="block text-sm font-medium text-theme-text-secondary mb-2">Data Fine *</label>
                <EuropeanDateInput
                  value={formData.rental_end_date}
                  onChange={(__v: string) => setFormData({ ...formData, rental_end_date: __v })}
                  className="w-full bg-theme-bg-tertiary border border-theme-border rounded px-3 py-2 text-theme-text-primary"
                  required
                />
              </div>
              <div>
                <label className="block text-sm font-medium text-theme-text-secondary mb-2">Tariffa Giornaliera (€) *</label>
                <MoneyInput
                  value={formData.daily_rate}
                  onChange={(__v: string) => setFormData({ ...formData, daily_rate: parseFloat(__v) })}
                  className="w-full bg-theme-bg-tertiary border border-theme-border rounded px-3 py-2 text-theme-text-primary"
                  required
                />
              </div>
              <div>
                <label className="block text-sm font-medium text-theme-text-secondary mb-2">Cauzione (€)</label>
                <MoneyInput
                  value={formData.deposit_amount}
                  onChange={(__v: string) => setFormData({ ...formData, deposit_amount: parseFloat(__v) })}
                  className="w-full bg-theme-bg-tertiary border border-theme-border rounded px-3 py-2 text-theme-text-primary"
                />
              </div>
              <div>
                <label className="block text-sm font-medium text-theme-text-secondary mb-2">Stato</label>
                <select
                  value={formData.status}
                  onChange={(e) => setFormData({ ...formData, status: e.target.value as typeof formData.status })}
                  className="w-full bg-theme-bg-tertiary border border-theme-border rounded px-3 py-2 text-theme-text-primary"
                >
                  <option value="active">Attivo</option>
                  <option value="completed">Completato</option>
                  <option value="cancelled">Cancellato</option>
                </select>
              </div>
            </div>

            {/* Calculated Totals */}
            <div className="mt-4 p-4 bg-theme-bg-tertiary rounded">
              <div className="flex justify-between text-theme-text-primary mb-2">
                <span>Giorni Totali:</span>
                <span className="font-bold">{calculateTotalDays()}</span>
              </div>
              <div className="flex justify-between text-theme-text-primary text-lg">
                <span>Totale:</span>
                <span className="font-bold text-dr7-gold">€{calculateTotalAmount().toFixed(2)}</span>
              </div>
            </div>
          </div>

          {/* Notes */}
          <div>
            <label className="block text-sm font-medium text-theme-text-secondary mb-2">Note</label>
            <textarea
              value={formData.notes}
              onChange={(e) => setFormData({ ...formData, notes: e.target.value })}
              rows={3}
              className="w-full bg-theme-bg-tertiary border border-theme-border rounded px-3 py-2 text-theme-text-primary"
            />
          </div>

          {/* Actions */}
          <div className="flex gap-3">
            <button
              type="submit"
              className="flex-1 bg-dr7-gold hover:bg-[#0A8FA3] text-white font-bold py-3 px-4 rounded-full transition-colors"
            >
              {editingId ? 'Aggiorna Contratto' : 'Crea Contratto'}
            </button>
            <button
              type="button"
              onClick={() => {
                setShowForm(false)
                setEditingId(null)
                resetForm()
              }}
              className="px-6 bg-theme-bg-tertiary hover:bg-theme-bg-hover text-theme-text-primary font-bold py-3 rounded-full transition-colors"
            >
              Annulla
            </button>
          </div>
        </form>
      </div>
    )
  }

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex justify-between items-center">
        <h2 className="text-2xl font-bold text-theme-text-primary">📄 Contratti</h2>
        <button
          onClick={() => setShowForm(true)}
          className="bg-dr7-gold hover:bg-[#0A8FA3] text-white font-bold py-2 px-4 rounded-full transition-colors"
        >
          + Nuovo Contratto
        </button>
      </div>

      {/* Master Contract Template — bucket templates/master_contract.pdf.
          L'upload sostituisce il file (upsert) e tutti i contratti generati
          dopo il caricamento usano subito la nuova versione (cache-bust). */}
      <div className="bg-theme-bg-secondary rounded-lg p-4 border border-theme-border">
        <div className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-3">
          <div className="flex-1 min-w-0">
            <h3 className="text-sm font-semibold text-theme-text-primary">Master Contract (modello PDF)</h3>
            <p className="text-xs text-theme-text-muted mt-1">
              Modello base usato da tutti i contratti generati. Carica un nuovo PDF per aggiornarlo: la nuova versione e\' attiva immediatamente, senza redeploy.
            </p>
            <div className="text-[11px] text-theme-text-muted mt-2 flex flex-wrap gap-x-4 gap-y-1">
              <span>Bucket: <span className="font-mono text-theme-text-secondary">templates/{NOME_MODELLO}</span></span>
              {tmplLoading ? (
                <ScheletroBarra className="h-3 w-24" />
              ) : tmplInfo ? (
                <>
                  <span>Dimensione: <span className="text-theme-text-secondary">{fmtSize(tmplInfo.size)}</span></span>
                  {tmplInfo.updated_at && (
                    <span>Ultimo aggiornamento: <span className="text-theme-text-secondary">{new Date(tmplInfo.updated_at).toLocaleString('it-IT', { timeZone: 'Europe/Rome' })}</span></span>
                  )}
                </>
              ) : (
                <span className="text-red-400">File mancante nel bucket.</span>
              )}
            </div>
          </div>
          <div className="flex flex-col sm:items-end gap-2 flex-shrink-0">
            <label className={`inline-flex items-center justify-center gap-2 px-4 py-2 rounded-full text-sm font-medium cursor-pointer whitespace-nowrap ${tmplUploading ? 'bg-theme-bg-tertiary text-theme-text-muted cursor-not-allowed' : 'bg-dr7-gold text-black hover:opacity-90'}`}>
              <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={2}>
                <path strokeLinecap="round" strokeLinejoin="round" d="M4 16v2a2 2 0 002 2h12a2 2 0 002-2v-2M7 10l5-5m0 0l5 5m-5-5v12"/>
              </svg>
              {tmplUploading ? 'Invio…' : 'Carica nuova versione'}
              <input
                type="file"
                accept="application/pdf,.pdf"
                disabled={tmplUploading}
                className="hidden"
                onChange={(e) => {
                  const f = e.target.files?.[0]
                  if (f) handleUploadMasterTemplate(f)
                  e.target.value = '' // reset cosi\' selezionare lo stesso file rifa l'upload
                }}
              />
            </label>
            {tmplInfo && (
              <a
                href={`${supabase.storage.from('templates').getPublicUrl(NOME_MODELLO).data.publicUrl}?t=${Date.now()}`}
                target="_blank"
                rel="noopener noreferrer"
                className="text-[11px] text-theme-text-secondary hover:text-theme-text-primary underline"
              >
                Apri versione attuale
              </a>
            )}
          </div>
        </div>
      </div>

      {/* Legenda campi PDF — elenco esatto dei nomi accettati da
          generate-contract.ts/dataMap. Quando rinomini un AcroForm nel PDF
          master, usa uno di questi nomi (o un alias italiano) per essere
          riconosciuto automaticamente. Senza match il campo resta vuoto. */}
      <details className="bg-theme-bg-secondary rounded-lg border border-theme-border">
        <summary className="cursor-pointer px-4 py-3 text-sm font-semibold text-theme-text-primary select-none">
          Legenda campi PDF — nomi accettati dal generatore
        </summary>
        <div className="px-4 pb-4 pt-1 text-xs text-theme-text-secondary space-y-4">
          <p className="text-theme-text-muted">
            Ogni campo del PDF (AcroForm) viene riempito se il suo nome
            coincide con uno dei seguenti. Le coppie EN/IT sono sinonimi:
            puoi usarne uno qualsiasi. Campi non presenti in elenco vengono
            ignorati silenziosamente.
          </p>

          {([
            {
              title: 'Contratto',
              rows: [
                ['Numero contratto', 'ContractNumber', 'NumeroContratto'],
                ['Data', 'Date', 'Data'],
                ['Luogo stipula', 'PlaceOfIssue', 'LuogoStipula'],
                ['Orario stipula', 'TimeOfIssue', 'OrarioStipula'],
              ],
            },
            {
              title: 'Cliente — anagrafica',
              rows: [
                ['Nome e cognome', 'CustomerName', 'NomeCognome'],
                ['Codice fiscale / P.IVA', 'CustomerVAT / CodiceFiscale', 'PartitaIVA'],
                ['Telefono', 'CustomerPhone', 'Telefono'],
                ['Email', 'CustomerEmail', 'Email'],
                ['Indirizzo residenza', 'CustomerAddress', 'Indirizzo'],
                ['Città residenza', 'CustomerCity', 'Citta'],
                ['Provincia residenza', 'CustomerProvince', 'Provincia'],
                ['CAP', 'CustomerZipCode / DriverZipCode', 'CAP'],
                ['Data di nascita', 'CustomerBirthDate', 'DataNascita'],
                ['Luogo di nascita', 'CustomerBirthPlace', 'LuogoNascita / CittaNascita'],
                ['Provincia di nascita', 'CustomerBirthProvince', 'ProvinciaNascita'],
                ['Sesso', 'CustomerSex / DriverSex', 'Sesso'],
              ],
            },
            {
              title: 'Patente guidatore',
              rows: [
                ['Numero patente', 'DriverLicense', 'NumeroPatente'],
                ['Tipo patente', 'DriverLicenseType', 'TipoPatente'],
                ['Emessa da', 'DriverLicenseIssuedBy', 'PatenteEmessaDa / EmessaDa'],
                ['Data rilascio', 'DriverLicenseIssueDate', 'DataRilascioPatente / DataRilascio'],
                ['Data scadenza', 'DriverLicenseExpiryDate', 'DataScadenzaPatente / ScadenzaPatente / Scadenza'],
              ],
            },
            {
              title: 'Veicolo',
              rows: [
                ['Marca', 'VehicleBrand', 'Marca'],
                ['Modello', 'VehicleModel', 'Modello'],
                ['Targa', 'VehiclePlate', 'Targa'],
                ['Colore', 'VehicleColor', 'Colore'],
                ['Alimentazione', 'VehicleFuel', 'Alimentazione'],
                ['Posti', 'VehicleSeats', 'Posti'],
                ['Km alla consegna', 'KmConsegna', '—'],
                ['Carburante alla riconsegna', 'CarburanteRiconsegna', '—'],
                ['Territorio consentito', 'TerritorioConsentito', '—'],
                ['Livello carburante', 'VehicleFuelLevel', 'LivelloCarburante'],
                ['Range KM', 'VehicleKMRange', 'KMRange'],
                ['Sforo per KM', 'KMOverageFee', 'SforoPerKM'],
              ],
            },
            {
              title: 'Noleggio — periodo e luoghi',
              rows: [
                ['Sede ritiro', 'PickupLocation', 'SedeRitiro'],
                ['Sede riconsegna', 'DropoffLocation', 'SedeRiconsegna'],
                ['Data inizio', 'PickupDate', 'DataInizio'],
                ['Ora inizio', 'PickupTime', 'OraInizio'],
                ['Data fine', 'DropoffDate', 'DataFine'],
                ['Ora fine', 'DropoffTime', 'OraFine'],
                ['Giorni totali', 'TotalDays', 'Giorni'],
                ['Ore totali', 'TotalHours', 'Ore'],
              ],
            },
            {
              title: 'Importi e clausole',
              rows: [
                ['Assicurazione', 'Insurance', 'Assicurazione'],
                ['Cauzione', 'Deposit', 'Cauzione'],
                ['KM inclusi nel noleggio', 'TotalKM', 'KMTotaliNoleggio'],
                ['Clausola penale (auto-generata)', 'PenaltyClause', '—'],
                ['Termini aggiuntivi (auto-generati)', 'AdditionalTerms', '—'],
              ],
            },
            {
              title: 'Solo modello 2026 (10 pagine)',
              rows: [
                ['Km, carburante, territorio', 'KmAtPickup / FuelAtPickup / AllowedTerritory', '—'],
                ['Valore del veicolo (dalla scheda in Veicoli)', 'VehicleValue', '—'],
                ['Consumatore / Cliente Professionale', 'CustomerTypeConsumer / CustomerTypeBusiness', '—'],
                ['Corrispettivo e modalità di pagamento', 'RentalPrice / PaymentMethod', '—'],
                ['Note della prenotazione', 'EconomicNotes', '—'],
                ['Allegato C, solo se le rate sono su IBAN', 'SepaMandateRef / SepaDebtorName / SepaIBAN ...', '—'],
                ['Allegato D, solo se cauzione con veicolo', 'PledgeOwnerName / PledgeVehicle / PledgeVIN ...', '—'],
              ],
            },
            {
              title: 'Secondo guidatore (opzionale)',
              rows: [
                ['Nome e cognome', 'SecondDriverName', 'SecondoGuidatore'],
                ['Codice fiscale', 'SecondDriverTaxCode / SecondDriverStatsCode / SecondDriverVAT', 'CodiceFiscaleSecondoGuidatore'],
                ['Indirizzo', 'SecondDriverAddress', 'IndirizzoSecondoGuidatore'],
                ['Città', 'SecondDriverCity', 'CittaSecondoGuidatore'],
                ['Provincia', 'SecondDriverProvince', 'ProvinciaSecondoGuidatore'],
                ['CAP', 'SecondDriverZipCode', 'CapSecondoGuidatore'],
                ['Data nascita', 'SecondDriverBirthDate', 'DataNascitaSecondoGuidatore'],
                ['Luogo nascita', 'SecondDriverBirthPlace / SecondDriverPlaceOfBirth', 'LuogoNascitaSecondoGuidatore'],
                ['Provincia nascita', 'SecondDriverBirthProvince', '—'],
                ['Sesso', 'SecondDriverSex / SecondDriverGender', 'SessoSecondoGuidatore'],
                ['Numero patente', 'SecondDriverLicenseNumber', 'PatenteSecondoGuidatore'],
                ['Tipo patente', 'SecondDriverLicenseType', '—'],
                ['Emessa da', 'SecondDriverLicenseIssuedBy', '—'],
                ['Data rilascio patente', 'SecondDriverLicenseIssueDate', '—'],
                ['Data scadenza patente', 'SecondDriverLicenseExpiryDate', 'ScadenzaPatenteSecondoGuidatore'],
                ['Telefono', 'SecondDriverPhone', 'TelefonoSecondoGuidatore'],
                ['Email', 'SecondDriverEmail', 'EmailSecondoGuidatore'],
              ],
            },
            {
              title: 'Cliente azienda (solo se P.IVA)',
              rows: [
                ['Ragione sociale', 'CompanyName', 'Denominazione / RagioneSociale'],
                ['Email azienda', 'CompanyEmail', 'EmailAzienda'],
                ['Telefono azienda', 'CompanyPhone', 'TelefonoAzienda'],
                ['Sede legale', 'CompanyAddress', 'IndirizzoAzienda / SedeLegale'],
                ['Città azienda', 'CompanyCity', 'CittaAzienda'],
                ['Provincia azienda', 'CompanyProvince', 'ProvinciaAzienda'],
                ['CAP azienda', 'CompanyZipCode', 'CAPAzienda'],
                ['Partita IVA azienda', 'CompanyVAT', 'PartitaIVAAzienda'],
                ['Codice fiscale azienda', 'CompanyFiscalCode', 'CodiceFiscaleAzienda'],
                ['PEC', 'CompanyPEC', 'PECAzienda'],
                ['Codice SDI', 'CompanySDI', 'CodiceSDI'],
                ['Rappresentante legale (nome)', 'CompanyRepresentativeName', 'RappresentanteLegale'],
                ['Documento rappresentante (tipo)', 'CompanyRepresentativeID', 'TipoDocumentoRappresentante'],
                ['Documento rappresentante (numero)', 'CompanyRepresentativeIDNumber', 'NumeroDocumentoRappresentante'],
                ['Documento rappresentante (data rilascio)', 'CompanyRepresentativeIDIssueDate', 'DataRilascioDocumentoRappresentante'],
                ['Documento rappresentante (luogo rilascio)', 'CompanyRepresentativeIDIssuePlace', 'LuogoRilascioDocumentoRappresentante'],
                ['Documento rappresentante (data scadenza)', 'CompanyRepresentativeIDExpiryDate', 'DataScadenzaDocumentoRappresentante'],
                ['Documento rappresentante (combo)', 'CompanyRepresentativeDocCombined', 'DocumentoRappresentante'],
                ['Rilascio documento (combo)', 'CompanyRepresentativeIssueCombined', 'RilascioDocumentoRappresentante'],
              ],
            },
            {
              title: 'Garante / proprietario veicolo cauzione (solo se cauzione su altra auto)',
              rows: [
                ['Nome e cognome', '—', 'GaranteNomeCognome'],
                ['Codice fiscale', '—', 'GaranteCodiceFiscale'],
                ['Sesso', '—', 'GaranteSesso'],
                ['Indirizzo', '—', 'GaranteIndirizzo'],
                ['Città', '—', 'GaranteCitta'],
                ['Provincia', '—', 'GaranteProvincia'],
                ['CAP', '—', 'GaranteCAP'],
                ['Data nascita', '—', 'GaranteDataNascita'],
                ['Luogo nascita', '—', 'GaranteLuogoNascita'],
                ['Provincia nascita', '—', 'GaranteProvinciaNascita'],
                ['Telefono', '—', 'GaranteTelefono'],
                ['Email', '—', 'GaranteEmail'],
                ['Veicolo cauzione (combo)', '—', 'CauzioneVeicolo'],
                ['Targa cauzione', '—', 'TargaCauzione'],
              ],
            },
          ] as { title: string; rows: [string, string, string][] }[]).map(section => (
            <div key={section.title}>
              <h4 className="text-[11px] uppercase tracking-wider font-bold text-theme-text-primary mb-1.5">{section.title}</h4>
              <div className="overflow-x-auto rounded border border-theme-border">
                <table className="w-full text-[11px]">
                  <thead className="bg-theme-bg-tertiary">
                    <tr>
                      <th className="text-left px-2 py-1.5 font-semibold text-theme-text-secondary">Descrizione</th>
                      <th className="text-left px-2 py-1.5 font-semibold text-theme-text-secondary">Nome inglese</th>
                      <th className="text-left px-2 py-1.5 font-semibold text-theme-text-secondary">Alias italiano</th>
                    </tr>
                  </thead>
                  <tbody>
                    {section.rows.map((r, i) => (
                      <tr key={i} className="border-t border-theme-border">
                        <td className="px-2 py-1 text-theme-text-secondary">{r[0]}</td>
                        <td className="px-2 py-1 font-mono text-theme-text-primary">{r[1]}</td>
                        <td className="px-2 py-1 font-mono text-theme-text-primary">{r[2]}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          ))}
        </div>
      </details>

      {/* Search Bar + Period Filter */}
      <div className="bg-theme-bg-secondary rounded-lg p-4 border border-theme-border space-y-3">
        <BarraRicerca
          placeholder="Cerca per nome, telefono, email, n. contratto, CF o veicolo..."
          value={searchQuery}
          onChange={setSearchQuery}
        />
        {/* 2026-06-01: filtro periodo su created_at del contratto */}
        <DateRangeFilter value={dateRange} onChange={setDateRange} />
        <BarraSelezioneMultipla
          selezione={selezione}
          idsPagina={contracts.map(c => c.id)}
          onAzione={eliminaSelezionati}
          inCorso={eliminandoSelezione}
          nomeElemento="contratti"
        />
      </div>

      {/* Contracts List */}
      {contracts.length === 0 ? (
        <div className="bg-theme-bg-secondary rounded-lg p-12 text-center">
          <p className="text-theme-text-muted text-lg mb-4">Nessun contratto trovato</p>
          <button
            onClick={() => setShowForm(true)}
            className="bg-dr7-gold hover:bg-[#0A8FA3] text-white font-bold py-2 px-6 rounded-full transition-colors"
          >
            Crea il primo contratto
          </button>
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-4">
          {contracts.map((contract) => (
            <div
              key={contract.id}
              className={`bg-theme-bg-secondary rounded-lg p-4 border transition-colors ${
                selezione.attiva && selezione.scelto(contract.id)
                  ? 'border-dr7-gold'
                  : 'border-theme-border'}`}
            >
              <div className="flex justify-between items-start">
                {selezione.attiva && (
                  <CasellaSelezione
                    scelto={selezione.scelto(contract.id)}
                    onChange={() => selezione.alterna(contract.id)}
                    etichetta={`Seleziona il contratto ${contract.contract_number}`}
                  />
                )}
                <div className="flex-1">
                  <div className="flex items-center gap-3 mb-2">
                    <h3 className="text-lg font-bold text-theme-text-primary">{contract.contract_number}</h3>
                    <span className={`px-2 py-1 rounded text-xs font-bold ${contract.status === 'active' ? 'bg-green-600 text-theme-text-primary' :
                      contract.status === 'completed' ? 'bg-blue-600 text-theme-text-primary' :
                        'bg-red-600 text-theme-text-primary'
                      }`}>
                      {contract.status === 'active' ? 'Attivo' :
                        contract.status === 'completed' ? 'Completato' : 'Cancellato'}
                    </span>
                    {contract.signers && contract.signers.length > 0 && (() => {
                      const signedCount = contract.signers.filter(s => s.status === 'signed').length
                      const total = contract.signers.length
                      const allSigned = signedCount === total
                      return (
                        <span className={`px-2 py-1 rounded text-xs font-bold border ${
                          allSigned
                            ? 'bg-green-500/15 text-green-700 dark:text-green-400 border-green-500/30'
                            : signedCount > 0
                              ? 'bg-amber-500/15 text-amber-700 dark:text-amber-400 border-amber-500/30'
                              : 'bg-theme-bg-tertiary text-theme-text-secondary border-theme-border'
                        }`}>
                          {allSigned ? '✓ ' : ''}{signedCount}/{total} firmato
                        </span>
                      )
                    })()}
                  </div>
                  <div className="grid grid-cols-1 md:grid-cols-4 gap-3 text-sm">
                    <div>
                      <span className="text-theme-text-muted">Cliente:</span>
                      <p className="text-theme-text-primary font-semibold">{contract.customer_name}</p>
                    </div>
                    <div>
                      <span className="text-theme-text-muted">Veicolo:</span>
                      <p className="text-theme-text-primary font-semibold">{contract.vehicle_name}</p>
                    </div>
                    <div>
                      <span className="text-theme-text-muted">Periodo:</span>
                      <p className="text-theme-text-primary font-semibold">
                        {new Date(contract.rental_start_date).toLocaleDateString('it-IT')} - {new Date(contract.rental_end_date).toLocaleDateString('it-IT')}
                      </p>
                    </div>
                    <div>
                      <span className="text-theme-text-muted">Totale:</span>
                      <p className="text-dr7-gold font-bold">€{contract.total_amount.toFixed(2)}</p>
                    </div>
                  </div>

                  {/* Persone sul contratto (1°/2° guidatore, garante,
                      fideiussori) + stato firma di ciascuno. */}
                  {contract.signers && contract.signers.length > 0 && (
                    <div className="mt-3 pt-3 border-t border-theme-border">
                      <span className="text-theme-text-muted text-sm">Firmatari:</span>
                      <div className="flex flex-wrap gap-2 mt-1.5">
                        {contract.signers.map((s, i) => {
                          const label = s.status === 'signed' ? '✓ Firmato'
                            : s.status === 'expired' ? 'Scaduto'
                            : s.status === 'cancelled' ? 'Annullato'
                            : s.status === 'not_sent' ? 'Non inviato'
                            : 'In attesa'
                          const cls = s.status === 'signed' ? 'text-green-700 dark:text-green-400'
                            : s.status === 'expired' ? 'text-red-600 dark:text-red-400'
                            : (s.status === 'cancelled' || s.status === 'not_sent') ? 'text-theme-text-muted'
                            : 'text-amber-700 dark:text-amber-400'
                          return (
                            <span
                              key={i}
                              className="inline-flex items-center gap-2 px-2.5 py-1 rounded-full text-xs bg-theme-bg-tertiary border border-theme-border"
                              title={s.status === 'signed' && s.signed_at ? `Firmato il ${new Date(s.signed_at).toLocaleString('it-IT')}` : (s.signer_phone || undefined)}
                            >
                              <span className="text-theme-text-primary font-semibold">{s.signer_name}</span>
                              <span className="text-theme-text-muted">{signerRoleLabel(s.role)}</span>
                              <span className={`font-bold ${cls}`}>{label}</span>
                            </span>
                          )
                        })}
                      </div>
                    </div>
                  )}
                </div>
                <div className="flex flex-col gap-2 ml-4">
                  {contract.pdf_url && (
                    <div className="flex gap-2 w-full">
                      <a
                        href={`mailto:${contract.customer_email}?subject=Contratto Noleggio ${contract.contract_number}&body=Gentile Cliente,%0D%0A%0D%0AEcco il link al tuo contratto di noleggio:%0D%0A${encodeURIComponent(contract.pdf_url)}%0D%0A%0D%0AGrazie per aver scelto DR7.`}
                        className="bg-blue-600 hover:bg-blue-700 text-theme-text-primary px-3 py-1 rounded-full text-sm transition-colors text-center flex-1 flex items-center justify-center gap-1"
                      >
                        <span>✉️</span> Email
                      </a>
                    </div>
                  )}
                  {(contract.signed_pdf_url || contract.pdf_url) && (
                    <button
                      onClick={() => handleScaricaPdf(contract)}
                      className="w-full bg-theme-bg-tertiary hover:bg-theme-bg-hover text-theme-text-primary px-3 py-1 rounded-full text-sm transition-colors flex items-center justify-center gap-1"
                    >
                      Scarica Contratto
                    </button>
                  )}
                  {(contract.signed_pdf_url || (contract.signers && contract.signers.length > 0)) && (
                    <button
                      onClick={() => handleScaricaAuditTrail(contract)}
                      className="w-full bg-theme-bg-tertiary hover:bg-theme-bg-hover text-theme-text-primary px-3 py-1 rounded-full text-sm transition-colors flex items-center justify-center gap-1"
                    >
                      Scarica Audit Trail
                    </button>
                  )}
                  {(contract.signed_pdf_url || (contract.signers && contract.signers.length > 0)) && (
                    <PulsanteSicurezzaFirma
                      contractId={contract.id}
                      titolo={`Contratto ${contract.contract_number}`}
                      onGeneraNuovoLink={() => handleSendSignatureEmail(contract)}
                    />
                  )}
                  {contract.signed_pdf_url ? (
                    <>
                      <button
                        onClick={() => window.open(contract.signed_pdf_url, '_blank')}
                        className="w-full bg-purple-600 hover:bg-purple-700 text-theme-text-primary px-3 py-1 rounded-full text-sm transition-colors flex items-center justify-center gap-1"
                      >
                        Contratto Firmato
                      </button>
                      <button
                        onClick={() => handleSendSignatureEmail(contract)}
                        disabled={sendingSignature === contract.id}
                        className="w-full bg-dr7-gold hover:bg-[#0A8FA3] text-white px-3 py-1 rounded-full text-sm transition-colors flex items-center justify-center gap-1 font-bold disabled:opacity-50"
                      >
                        {sendingSignature === contract.id ? 'Invio...' : 'Reinvia Contratto'}
                      </button>
                      <button
                        onClick={() => handleViewAuditTrail(contract)}
                        className="w-full bg-gray-600 hover:bg-gray-700 text-theme-text-primary px-3 py-1 rounded-full text-sm transition-colors flex items-center justify-center gap-1"
                      >
                        Audit Trail
                      </button>
                    </>
                  ) : contract.pdf_url ? (
                    <button
                      onClick={() => handleSendSignatureEmail(contract)}
                      disabled={sendingSignature === contract.id}
                      className="w-full bg-dr7-gold hover:bg-[#0A8FA3] text-white px-3 py-1 rounded-full text-sm transition-colors flex items-center justify-center gap-1 font-bold disabled:opacity-50"
                    >
                      {sendingSignature === contract.id ? 'Invio...' : 'Firma via WhatsApp'}
                    </button>
                  ) : null}
                  {contract.booking_id && (
                    <button
                      onClick={async () => {
                        try {
                          toast.loading('Rigenerazione contratto...', { id: 'regen' })
                          const res = await authFetch('/.netlify/functions/generate-contract', {
                            method: 'POST',
                            headers: { 'Content-Type': 'application/json' },
                            // Il server non stampa un contratto con le caselle
                            // vuote: risponde 422 con l'elenco di cosa manca.
                            body: JSON.stringify({ bookingId: contract.booking_id, verificaDati: true })
                          })
                          const data = await res.json().catch(() => ({}))
                          if (res.status === 422 && Array.isArray(data.datiMancanti)) {
                            toast.dismiss('regen')
                            await apriDatiMancanti(contract.booking_id, data.datiMancanti, data.customerId)
                            return
                          }
                          if (!res.ok) {
                            throw new Error(data.error || data.message || res.statusText)
                          }
                          toast.success('Contratto rigenerato!', { id: 'regen' })
                          if (data.url) {
                            window.open(data.url, '_blank', 'noopener,noreferrer')
                          }
                          loadContracts()
                        } catch (err: unknown) {
                          const _errMsg = err instanceof Error ? err.message : String(err)
                          toast.error('Errore: ' + _errMsg, { id: 'regen' })
                        }
                      }}
                      className="w-full bg-orange-600/30 hover:bg-orange-600/50 text-theme-text-primary px-3 py-1 rounded-full text-sm transition-colors flex items-center justify-center gap-1"
                    >
                      Rigenera Contratto
                    </button>
                  )}
                  <div className="flex gap-2 w-full">
                    <button
                      onClick={() => handleEdit(contract)}
                      className="bg-theme-bg-tertiary hover:bg-theme-bg-hover text-theme-text-primary px-3 py-1 rounded-full text-sm transition-colors flex-1"
                    >
                      Modifica
                    </button>
                    <button
                      onClick={() => handleDelete(contract.id)}
                      className="bg-red-600 hover:bg-red-700 text-theme-text-primary px-3 py-1 rounded-full text-sm transition-colors flex-1"
                    >
                      ×
                    </button>
                  </div>
                </div>
              </div>
            </div>
          ))}
          <Paginazione
            pagina={contrattiPagina}
            totale={totaleContratti}
            perPagina={CONTRATTI_PER_PAGINA}
            onChange={(p) => { setContrattiPagina(p); window.scrollTo({ top: 0, behavior: 'smooth' }) }}
            etichetta="contratti"
          />
        </div>
      )}

      {/* Scheda cliente incompleta: si completa qui e il contratto riparte. */}
      {datiMancanti && (datiMancanti.cliente.id as string | undefined) && (
        <MissingFieldsModal
          isOpen
          customerId={datiMancanti.cliente.id as string}
          customerData={datiMancanti.cliente}
          missingFields={datiMancanti.campi}
          contesto="contratto"
          onClose={() => setDatiMancanti(null)}
          onProsegui={() => {
            const b = datiMancanti.bookingId
            setDatiMancanti(null)
            rigeneraContratto(b, true)
          }}
          onSave={() => {
            const b = datiMancanti.bookingId
            setDatiMancanti(null)
            rigeneraContratto(b)
          }}
        />
      )}
    </div>
  )
}
