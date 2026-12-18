import { useState, useEffect, useRef } from 'react'
import BarraRicerca from '../../../components/admin/BarraRicerca'
import { corrispondeRicerca } from '../../../utils/ricerca'
import { ScheletroPagina } from '../../../components/Scheletro'
import toast from 'react-hot-toast'
import { supabase } from '../../../supabaseClient'
import { logAdminAction } from '../../../utils/logAdminAction'
import NumeroTelefono from '../../../components/NumeroTelefono'
import TelefonoConPrefisso from '../../../components/TelefonoConPrefisso'
import TrusteraExportPdf from './TrusteraExportPdf'
import { authFetch } from '../../../utils/authFetch'
import MissingFieldsModal from '../../../components/MissingFieldsModal'
import { scaricaAuditTrailPdf } from '../../../utils/scaricaAuditTrailPdf'
import { apriAuditFirma } from '../../../utils/apriAuditFirma'
import PulsanteSicurezzaFirma from './SicurezzaFirma'
import PosizionaFirme, { type PosizioneFirma } from './PosizionaFirme'
import MioTimbro, { caricaMioTimbro } from './MioTimbro'
import { PDFDocument } from 'pdf-lib'

// 11/12/2026 (direzione): timbro DR7 (logo, sede, P.IVA) che lo staff posiziona
// come una firma. Proporzioni dell'immagine public/timbro-dr7.png (505 x 315).
const TIMBRO_DR7 = { url: '/timbro-dr7.png', w: 100, h: 62.4 }

interface Timbro { url: string; w: number; h: number }

/** Stampa i timbri (DR7 e personale) nei punti scelti e ricarica il PDF: ritorna il nuovo URL. */
async function pdfConTimbri(urlPdf: string, timbri: { timbro: Timbro; posizioni: PosizioneFirma[] }[], nomeFile: string): Promise<string> {
  const usati = timbri.filter(t => t.posizioni.length)
  const [pdfBytes, ...immagini] = await Promise.all([
    fetch(urlPdf).then(r => { if (!r.ok) throw new Error('PDF non leggibile'); return r.arrayBuffer() }),
    ...usati.map(({ timbro }) => fetch(timbro.url).then(r => { if (!r.ok) throw new Error('timbro non trovato'); return r.arrayBuffer() })),
  ])
  const doc = await PDFDocument.load(pdfBytes)
  const pagine = doc.getPages()
  for (const [i, { timbro, posizioni }] of usati.entries()) {
    const img = await doc.embedPng(immagini[i])
    for (const pos of posizioni) {
      const pg = pagine[pos.pagina - 1]
      if (!pg) continue
      const { width, height } = pg.getSize()
      const scala = pos.scala || 1
      const w = timbro.w * scala, h = timbro.h * scala
      pg.drawImage(img, { x: pos.x * width, y: height - pos.y * height - h, width: w, height: h })
    }
  }
  const out = await doc.save()
  let bin = ''
  for (let i = 0; i < out.length; i += 0x8000) bin += String.fromCharCode(...out.subarray(i, i + 0x8000))
  const res = await fetch('/.netlify/functions/upload-document', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ fileBase64: btoa(bin), fileName: nomeFile.replace(/\.pdf$/i, '') + '_timbro.pdf', contentType: 'application/pdf' }),
  })
  const data = await res.json().catch(() => ({}))
  if (!res.ok || !data.url) throw new Error(data.error || 'caricamento del PDF col timbro non riuscito')
  return data.url
}

type SubTab = 'documenti' | 'marketing'

/** Contratto generato e mai inviato in firma (cartella Bozza, 18/12/2026). */
interface ContrattoBozza {
  id: string
  contract_number: string | null
  customer_name: string | null
  customer_phone: string | null
  customer_tax_code: string | null
  vehicle_name: string | null
  created_at: string
  pdf_url: string | null
  booking_id: string | null
}

interface SignatureRequest {
  id: string
  contract_id: string | null
  booking_id: string | null
  signer_name: string
  signer_email: string
  signer_phone: string | null
  status: string
  document_name: string | null
  document_url: string | null
  signed_pdf_url: string | null
  signed_at: string | null
  created_at: string
  token_expires_at: string
  posizione_firma?: PosizioneFirma[] | PosizioneFirma | null
  gruppo_firma?: string | null
  sent_by_name?: string | null
  sent_by_email?: string | null
  contract?: {
    contract_number: string
    customer_name: string
  }
}

interface CustomerConsent {
  id: string
  nome: string | null
  cognome: string | null
  denominazione: string | null
  email: string
  telefono: string | null
  marketing_consent: boolean | null
  marketing_consent_date: string | null
}

export default function TrusteraTab() {
  const [subTab, setSubTab] = useState<SubTab>('documenti')

  return (
    <div className="space-y-6">
      {/* Sub-tabs */}
      <div className="flex gap-2 border-b border-theme-border pb-2">
        <button
          onClick={() => setSubTab('documenti')}
          className={`px-4 py-2 rounded-t-lg font-bold text-sm transition-colors ${subTab === 'documenti' ? 'bg-dr7-gold text-white' : 'bg-theme-bg-secondary text-theme-text-muted hover:text-theme-text-primary'}`}
        >
          Documenti
        </button>
        <button
          onClick={() => setSubTab('marketing')}
          className={`px-4 py-2 rounded-t-lg font-bold text-sm transition-colors ${subTab === 'marketing' ? 'bg-dr7-gold text-white' : 'bg-theme-bg-secondary text-theme-text-muted hover:text-theme-text-primary'}`}
        >
          Marketing Consent
        </button>
      </div>

      {subTab === 'documenti' ? <DocumentiSubTab /> : <MarketingConsentSubTab />}
    </div>
  )
}

// ==================== DOCUMENTI SUB-TAB ====================
function DocumentiSubTab() {
  const [requests, setRequests] = useState<SignatureRequest[]>([])
  const [loading, setLoading] = useState(true)
  const [showUpload, setShowUpload] = useState(false)
  const [uploading, setUploading] = useState(false)
  const [sending, setSending] = useState(false)
  const fileInputRef = useRef<HTMLInputElement>(null)

  // 2026-05-25: supporto multi-firmatari. Lista di {name, email, phone}.
  // Il backend document-sign-init accetta un firmatario per chiamata,
  // quindi handleSend cicla l'array. Almeno un firmatario richiesto.
  // 14/10/2026: posizioni = dove DR7 Trust stampa le firme (PosizionaFirme).
  interface Signer { name: string; email: string; phone: string; posizioni?: PosizioneFirma[] }
  const [formData, setFormData] = useState<{
    documentName: string
    signers: Signer[]
  }>({
    documentName: '',
    signers: [{ name: '', email: '', phone: '' }],
  })
  const [uploadedUrl, setUploadedUrl] = useState<string | null>(null)
  const [uploadedFileName, setUploadedFileName] = useState<string | null>(null)
  const [showPosiziona, setShowPosiziona] = useState(false)
  // 14/10/2026: il pulsante grande e' "Posiziona firma"; diventa "Invia per
  // Firma" solo dopo "Salva posizioni".
  const [posizioniSalvate, setPosizioniSalvate] = useState(false)
  const [timbroPosizioni, setTimbroPosizioni] = useState<PosizioneFirma[]>([])
  // 17/12/2026 (direzione): oltre al timbro DR7, ognuno puo' mettere il proprio.
  const [mioTimbro, setMioTimbro] = useState<Timbro | null>(null)
  const [mioTimbroPosizioni, setMioTimbroPosizioni] = useState<PosizioneFirma[]>([])
  const [mostraMioTimbro, setMostraMioTimbro] = useState(false)
  const usaMioTimbro = (t: { dataUrl: string; w: number; h: number } | null) => {
    // Sul foglio sta in 100 x 80 punti, con le sue proporzioni.
    const k = t ? Math.min(100 / t.w, 80 / t.h) : 1
    setMioTimbro(t && { url: t.dataUrl, w: t.w * k, h: t.h * k })
  }
  useEffect(() => {
    caricaMioTimbro().then(t => usaMioTimbro(t?.pronto || null)).catch(e => console.warn('[Trustera] timbro personale non caricato:', e))
  }, [])

  // Customer search
  const [customerSearch, setCustomerSearch] = useState('')
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const [customerResults, setCustomerResults] = useState<any[]>([])
  const [showCustomerDropdown, setShowCustomerDropdown] = useState(false)
  // 25/09/2026: la tendina "Cerca Cliente" restava aperta anche quando
  // l'admin passava a compilare i firmatari a mano. Ora si chiude da sola
  // al click fuori, con Esc, e i risultati che arrivano dopo che si e'
  // lasciato il campo non la riaprono.
  const customerSearchBoxRef = useRef<HTMLDivElement>(null)
  const customerSearchInputRef = useRef<HTMLInputElement>(null)
  const ultimaRicercaClienteRef = useRef('')

  useEffect(() => {
    if (!showCustomerDropdown) return
    function chiudiSeFuori(e: MouseEvent | TouchEvent) {
      if (customerSearchBoxRef.current && !customerSearchBoxRef.current.contains(e.target as Node)) {
        setShowCustomerDropdown(false)
      }
    }
    function chiudiConEsc(e: KeyboardEvent) {
      if (e.key === 'Escape') setShowCustomerDropdown(false)
    }
    document.addEventListener('mousedown', chiudiSeFuori)
    document.addEventListener('touchstart', chiudiSeFuori)
    document.addEventListener('keydown', chiudiConEsc)
    return () => {
      document.removeEventListener('mousedown', chiudiSeFuori)
      document.removeEventListener('touchstart', chiudiSeFuori)
      document.removeEventListener('keydown', chiudiConEsc)
    }
  }, [showCustomerDropdown])

  // 02/10/2026: barra di ricerca come nelle altre tab. La lista mostra solo
  // le ultime 100 richieste; quando si cerca si leggono TUTTE (sono poco piu'
  // di mille) e si filtrano con la regola comune di utils/ricerca: nome in
  // qualunque ordine, email, telefono con o senza +39 e spazi, nome documento,
  // numero contratto, veicolo e targa della prenotazione collegata.
  const [ricerca, setRicerca] = useState('')
  const ricercaRef = useRef('')
  const primoCaricamentoRef = useRef(true)
  // 17/12/2026 (direzione): "Non firmati" e "Firmati" cercano su TUTTE le
  // richieste e non solo sulle ultime 100.
  // 18/12/2026 (direzione): cartelle come su dr7trust.com. Bozza, Inviati,
  // Firmati da me e Cestino servono la migrazione 20261218_cartelle_firme:
  // finche' non c'e' restano Tutti / Non firmati / Firmati e l'eliminazione
  // e' quella di prima.
  type FiltroFirma = 'tutti' | 'non_firmati' | 'firmati' | 'bozza' | 'inviati' | 'firmati_da_me' | 'cestino'
  const [cartelleAttive, setCartelleAttive] = useState(false)
  const cartelleAttiveRef = useRef(false)
  const mioEmailRef = useRef('')
  const [bozze, setBozze] = useState<ContrattoBozza[]>([])
  const [filtroFirma, setFiltroFirma] = useState<FiltroFirma>('tutti')
  const [totaleFiltro, setTotaleFiltro] = useState(0)
  const filtroFirmaRef = useRef<FiltroFirma>('tutti')
  const caricamentoRef = useRef(0)

  useEffect(() => {
    void (async () => {
      const [richieste, cartella, utente] = await Promise.all([
        supabase.from('signature_requests').select('cestino_at, inviato_da_email').limit(1),
        supabase.from('contratti_cartella').select('contract_id').limit(1),
        supabase.auth.getUser(),
      ])
      mioEmailRef.current = (utente.data?.user?.email || '').trim().toLowerCase()
      const attive = !richieste.error && !cartella.error
      cartelleAttiveRef.current = attive
      setCartelleAttive(attive)
      loadRequests()
    })()
  }, [])

  function cambiaFiltro(filtro: FiltroFirma) {
    if (filtro === filtroFirmaRef.current) return
    filtroFirmaRef.current = filtro
    setFiltroFirma(filtro)
    setTotaleFiltro(0)
    loadRequests({ silenzioso: true })
  }

  useEffect(() => {
    ricercaRef.current = ricerca
    if (primoCaricamentoRef.current) { primoCaricamentoRef.current = false; return }
    const t = setTimeout(() => loadRequests({ silenzioso: true }), 300)
    return () => clearTimeout(t)
  }, [ricerca])

  const COLONNE_RICHIESTE = 'id, contract_id, booking_id, signer_name, signer_email, signer_phone, status, document_name, document_url, signed_pdf_url, signed_at, created_at, token_expires_at, posizione_firma, gruppo_firma'

  async function cercaRichieste(testo: string, filtro: FiltroFirma): Promise<{ data: SignatureRequest[] | null; error: unknown }> {
    const nonFirmati = filtro === 'non_firmati'
    // PostgREST restituisce al massimo 1000 righe per volta: si legge a pagine.
    const trovate: SignatureRequest[] = []
    for (let da = 0; ; da += 1000) {
      let q = supabase
        .from('signature_requests')
        .select(`${COLONNE_RICHIESTE}, ricerca_contratto:contracts(contract_number, customer_name, customer_phone, customer_tax_code, vehicle_name), ricerca_prenotazione:bookings(status, vehicle_plate, vehicle_name, customer_name, customer_phone)`)
      // Superate e annullate non aspettano nessuna firma: restano fuori.
      if (nonFirmati) q = q.in('status', ['pending', 'otp_sent', 'otp_verified', 'expired'])
      if (filtro === 'firmati') q = q.eq('status', 'signed')
      if (cartelleAttiveRef.current) {
        q = filtro === 'cestino' ? q.not('cestino_at', 'is', null) : q.is('cestino_at', null)
        if (filtro === 'inviati') q = q.eq('inviato_da_email', mioEmailRef.current || '-')
        if (filtro === 'firmati_da_me') q = q.ilike('signer_email', (mioEmailRef.current || '-').replace(/[%_\\]/g, '\\$&')).eq('status', 'signed')
      }
      const { data, error } = await q
        .order('created_at', { ascending: false })
        .range(da, da + 999)
      if (error) return { data: null, error }
      const righe = (data || []) as unknown as Array<SignatureRequest & {
        ricerca_contratto: Record<string, string | null> | null
        ricerca_prenotazione: Record<string, string | null> | null
      }>
      for (const { ricerca_contratto: c, ricerca_prenotazione: b, ...r } of righe) {
        if (nonFirmati && ['cancelled', 'annullata'].includes(String(b?.status || '').toLowerCase())) continue
        const campi = [
          r.signer_name, r.signer_email, r.signer_phone, r.document_name,
          c?.contract_number, c?.customer_name, c?.customer_phone, c?.customer_tax_code, c?.vehicle_name,
          b?.vehicle_plate, b?.vehicle_name, b?.customer_name, b?.customer_phone,
        ]
        if (testo.length < 2 || corrispondeRicerca(testo, campi)) trovate.push(r as SignatureRequest)
      }
      if (righe.length < 1000) break
    }
    if (filtro !== 'tutti' && filtro === filtroFirmaRef.current) setTotaleFiltro(trovate.length)
    return { data: nonFirmati ? trovate : trovate.slice(0, 100), error: null }
  }

  /** Bozza: contratti generati e mai inviati in firma (prenotazioni annullate escluse). */
  async function caricaBozze(testo: string): Promise<ContrattoBozza[]> {
    const { data, error } = await supabase
      .from('contracts')
      .select('id, contract_number, customer_name, customer_phone, customer_tax_code, vehicle_name, created_at, pdf_url, booking_id, cartella:contratti_cartella!inner(stato_firma, cestino_at), prenotazione:bookings(status, vehicle_plate)')
      .eq('cartella.stato_firma', 'bozza')
      .is('cartella.cestino_at', null)
      .order('created_at', { ascending: false })
      .limit(1000)
    if (error) throw error
    const righe = (data || []) as unknown as Array<ContrattoBozza & { prenotazione: { status: string | null; vehicle_plate: string | null } | null }>
    const trovate = righe.filter(c =>
      !['cancelled', 'annullata'].includes(String(c.prenotazione?.status || '').toLowerCase())
      && (testo.length < 2 || corrispondeRicerca(testo, [c.contract_number, c.customer_name, c.customer_phone, c.customer_tax_code, c.vehicle_name, c.prenotazione?.vehicle_plate])))
    if (filtroFirmaRef.current === 'bozza') setTotaleFiltro(trovate.length)
    return trovate.slice(0, 100)
  }

  async function inviaBozza(c: ContrattoBozza) {
    setSendingId(c.id)
    try {
      const res = await fetch('/.netlify/functions/signature-init', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ contractId: c.id, bookingId: c.booking_id, immediato: true }),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(data.error || 'Errore nell\'invio')
      toast.success(data.message || `Contratto ${c.contract_number} inviato in firma`)
      loadRequests({ silenzioso: true })
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : String(err))
    } finally {
      setSendingId(null)
    }
  }

  async function loadRequests(opzioni: { silenzioso?: boolean } = {}) {
    // Senza silenzioso la pagina torna allo scheletro e il campo di ricerca
    // perderebbe il focus a ogni lettera.
    if (!opzioni.silenzioso) setLoading(true)
    const questo = ++caricamentoRef.current
    try {
      const testo = ricercaRef.current.trim()
      const filtro = filtroFirmaRef.current
      if (filtro === 'bozza') {
        const trovate = await caricaBozze(testo)
        if (questo !== caricamentoRef.current) return
        setBozze(trovate)
        setRequests([])
        return
      }
      let ultime = supabase
        .from('signature_requests')
        .select(COLONNE_RICHIESTE)
      if (cartelleAttiveRef.current) ultime = ultime.is('cestino_at', null)
      const { data, error } = testo.length >= 2 || filtro !== 'tutti'
        ? await cercaRichieste(testo, filtro)
        : await ultime
          .order('created_at', { ascending: false })
          .limit(100)

      if (error) throw error
      const reqs = (data || []) as SignatureRequest[]

      // Look up sender (admin) for each request via admin_activity_log
      if (reqs.length > 0) {
        const ids = reqs.map(r => r.id)
        const senderMap = new Map<string, { name: string | null; email: string | null }>()
        // A blocchi di 100: con tutti i non firmati l'indirizzo sarebbe troppo lungo.
        for (let i = 0; i < ids.length; i += 100) {
          const { data: logs } = await supabase
            .from('admin_activity_log')
            .select('entity_id, admin_name, admin_email')
            .eq('action', 'send_trustera_document')
            .in('entity_id', ids.slice(i, i + 100))
          logs?.forEach(l => {
            senderMap.set(l.entity_id, { name: l.admin_name, email: l.admin_email })
          })
        }
        for (const r of reqs) {
          const sender = senderMap.get(r.id)
          if (sender) {
            r.sent_by_name = sender.name
            r.sent_by_email = sender.email
          }
        }
      }

      // Superato da un caricamento piu' recente (altra ricerca o altro filtro).
      if (questo !== caricamentoRef.current) return
      setRequests(reqs)
    } catch (err: unknown) {
      console.error('Failed to load signature requests:', err)
      toast.error('Errore caricamento richieste')
    } finally {
      setLoading(false)
    }
  }

  async function searchCustomers(query: string) {
    setCustomerSearch(query)
    ultimaRicercaClienteRef.current = query
    if (query.length < 2) {
      setCustomerResults([])
      setShowCustomerDropdown(false)
      return
    }

    // 14/10/2026: "valerio saja" non trovava nessuno (nome e cognome sono
    // due colonne): stessa ricerca a parole del campo Nome dei firmatari.
    const data = await cercaClientiFirmatario(query)

    // Risposta superata da una ricerca piu' recente: ignorala.
    if (ultimaRicercaClienteRef.current !== query) return
    setCustomerResults(data || [])
    // 25/09/2026: la tendina si apre sempre quando arrivano i risultati
    // (anche "Nessun cliente trovato"). Il controllo "solo se il campo ha
    // ancora il focus" la teneva chiusa: la ricerca sembrava rotta. Si chiude
    // col click fuori, con Esc o scegliendo un cliente.
    setShowCustomerDropdown(true)
  }

  // ── Per-signer customer picker (2026-05-27) ───────────────────────────
  // Picker dedicato per OGNI firmatario: l'admin clicca l'icona 👤 dentro
  // l'input Nome del firmatario X, cerca, e il cliente scelto va in QUELLO
  // specifico slot (non rimpiazza il primo vuoto come fa selectCustomer
  // della search generica in alto).
  const [pickerOpenIdx, setPickerOpenIdx] = useState<number | null>(null)
  const [pickerSearch, setPickerSearch] = useState('')
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const [pickerResults, setPickerResults] = useState<any[]>([])

  // 14/10/2026: ricerca clienti per un firmatario. "Mario Rossi" non
  // trovava nessuno (nome e cognome sono due colonne): il database filtra
  // sulla parola piu' lunga, poi tutte le parole devono corrispondere.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  async function cercaClientiFirmatario(query: string): Promise<any[]> {
    const parole = query.trim().split(/\s+/).filter(Boolean)
    const chiave = [...parole].sort((a, b) => b.length - a.length)[0]?.replace(/[%,()]/g, '') || ''
    if (chiave.length < 2) return []
    const { data } = await supabase
      .from('customers_extended')
      .select('id, nome, cognome, email, telefono, denominazione')
      .or(`nome.ilike.%${chiave}%,cognome.ilike.%${chiave}%,denominazione.ilike.%${chiave}%,email.ilike.%${chiave}%,telefono.ilike.%${chiave}%`)
      .limit(50)
    return (data || [])
      .filter(c => corrispondeRicerca(query, [c.nome, c.cognome, c.denominazione, c.email, c.telefono]))
      .slice(0, 10)
  }

  async function searchForPicker(query: string) {
    setPickerSearch(query)
    if (query.length < 2) { setPickerResults([]); return }
    setPickerResults(await cercaClientiFirmatario(query))
  }

  // 14/10/2026: si cerca tra i clienti direttamente scrivendo nel campo Nome
  // del firmatario; la tendina propone i clienti, il click riempie la riga.
  const [suggerisciIdx, setSuggerisciIdx] = useState<number | null>(null)
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const [suggerimenti, setSuggerimenti] = useState<any[]>([])
  const ultimaRicercaNomeRef = useRef('')
  async function cercaDaNome(idx: number, testo: string) {
    ultimaRicercaNomeRef.current = testo
    if (testo.trim().length < 2) { setSuggerimenti([]); setSuggerisciIdx(null); return }
    const trovati = await cercaClientiFirmatario(testo)
    if (ultimaRicercaNomeRef.current !== testo) return
    setSuggerimenti(trovati)
    setSuggerisciIdx(trovati.length ? idx : null)
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  function pickCustomerForSigner(idx: number, customer: any) {
    const name = customer.denominazione || [customer.nome, customer.cognome].filter(Boolean).join(' ')
    setFormData(prev => ({
      ...prev,
      signers: prev.signers.map((s, i) => i === idx
        ? { ...s, name, email: customer.email || '', phone: customer.telefono || '' }
        : s),
    }))
    setPickerOpenIdx(null)
    setPickerSearch('')
    setPickerResults([])
  }
  // 2026-05-27: picker pronto ma JSX consumer non ancora collegato.
  // Void refs per evitare TS6133 finche' non viene wired.
  void pickerOpenIdx; void pickerSearch; void pickerResults
  void searchForPicker; void pickCustomerForSigner

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  function selectCustomer(customer: any) {
    const name = customer.denominazione || [customer.nome, customer.cognome].filter(Boolean).join(' ')
    const newSigner: Signer = { name, email: customer.email || '', phone: customer.telefono || '' }
    setFormData(prev => {
      // Se il primo firmatario e' vuoto lo riempi, altrimenti aggiungi in coda.
      // Cosi' il primo click su un cliente popola lo slot 1, click successivi
      // aggiungono firmatari 2, 3, ecc.
      const first = prev.signers[0]
      const firstEmpty = !first || (!first.name && !first.email && !first.phone)
      const nextSigners = firstEmpty
        ? [newSigner, ...prev.signers.slice(1)]
        : [...prev.signers, newSigner]
      return { ...prev, signers: nextSigners }
    })
    setCustomerSearch('')
    setShowCustomerDropdown(false)
  }

  function updateSigner(idx: number, patch: Partial<Signer>) {
    setFormData(prev => ({
      ...prev,
      signers: prev.signers.map((s, i) => i === idx ? { ...s, ...patch } : s),
    }))
  }
  function addSigner() {
    setFormData(prev => ({ ...prev, signers: [...prev.signers, { name: '', email: '', phone: '' }] }))
    setPosizioniSalvate(false)
  }
  function removeSigner(idx: number) {
    setFormData(prev => ({
      ...prev,
      signers: prev.signers.length <= 1 ? prev.signers : prev.signers.filter((_, i) => i !== idx),
    }))
    setPosizioniSalvate(false)
  }

  async function handleFileUpload(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0]
    if (!file) return

    if (file.type !== 'application/pdf') {
      toast.error('Solo file PDF sono accettati')
      return
    }

    if (file.size > 10 * 1024 * 1024) {
      toast.error('File troppo grande (max 10MB)')
      return
    }

    setUploading(true)
    try {
      // Convert file to base64 and upload via Netlify function (service role)
      const reader = new FileReader()
      const base64 = await new Promise<string>((resolve, reject) => {
        reader.onload = () => {
          const result = reader.result as string
          resolve(result.split(',')[1]) // Remove data:...;base64, prefix
        }
        reader.onerror = reject
        reader.readAsDataURL(file)
      })

      const res = await fetch('/.netlify/functions/upload-document', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          fileBase64: base64,
          fileName: file.name,
          contentType: 'application/pdf'
        })
      })

      const data = await res.json()
      if (!res.ok) throw new Error(data.error || 'Upload fallito')

      setUploadedUrl(data.url)
      setUploadedFileName(file.name)
      // PDF nuovo: le posizioni della firma valevano per quello vecchio.
      setFormData(prev => ({ ...prev, signers: prev.signers.map(sg => ({ ...sg, posizioni: [] })) }))
      setTimbroPosizioni([])
      setMioTimbroPosizioni([])
      setPosizioniSalvate(false)

      if (!formData.documentName) {
        setFormData(prev => ({ ...prev, documentName: file.name.replace('.pdf', '') }))
      }

      toast.success('Documento caricato')
    } catch (err: unknown) {
      const _errMsg = err instanceof Error ? err.message : String(err)
      console.error('Upload error:', err)
      toast.error('Errore caricamento: ' + _errMsg)
    } finally {
      setUploading(false)
    }
  }

  async function handleSend() {
    const firmatari = formData.signers
    if (!uploadedUrl) {
      toast.error('Carica un documento PDF prima')
      return
    }
    // 25/09/2026: un firmatario e' valido con il nome e UN contatto,
    // telefono (WhatsApp) oppure email. Non servono entrambi.
    const validSigners = firmatari.filter(s => s.name.trim() && (s.email.trim() || s.phone.trim()))
    if (validSigners.length === 0) {
      toast.error('Compila almeno un firmatario: nome e telefono (WhatsApp) oppure email')
      return
    }
    if (validSigners.length < firmatari.length) {
      const incomplete = firmatari.length - validSigners.length
      const ok = confirm(`${incomplete} firmatari incompleti verranno ignorati. Procedere con ${validSigners.length}?`)
      if (!ok) return
    }

    setSending(true)
    // Timbri: si stampano sul PDF prima dell'invio, cosi' tutti i firmatari li vedono.
    let urlDaFirmare = uploadedUrl
    if (timbroPosizioni.length || (mioTimbro && mioTimbroPosizioni.length)) {
      try {
        urlDaFirmare = await pdfConTimbri(uploadedUrl, [
          { timbro: TIMBRO_DR7, posizioni: timbroPosizioni },
          ...(mioTimbro ? [{ timbro: mioTimbro, posizioni: mioTimbroPosizioni }] : []),
        ], uploadedFileName || formData.documentName || 'documento')
      } catch (e) {
        setSending(false)
        toast.error('Timbro non applicato: ' + ((e as Error).message || '') + '. Documento NON inviato.')
        return
      }
    }
    let successCount = 0
    let viaEmail = 0
    let failCount = 0
    const errors: string[] = []
    // 14/10/2026: piu' firmatari = UN documento (DR7 Trust accumula le firme
    // e invia la copia firmata a tutti solo quando hanno firmato tutti).
    const gruppoFirma = validSigners.length > 1 ? crypto.randomUUID() : null
    try {
      // Cicla un firmatario alla volta — il backend gestisce 1 per chiamata.
      for (let i = 0; i < validSigners.length; i++) {
        const s = validSigners[i]
        try {
          const res = await fetch('/.netlify/functions/document-sign-init', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              documentUrl: urlDaFirmare,
              documentName: formData.documentName || 'Documento',
              signerName: s.name,
              signerEmail: s.email,
              signerPhone: s.phone,
              posizioniFirma: s.posizioni || [],
              gruppoFirma,
            })
          })
          const data = await res.json()
          if (res.ok) {
            successCount++
            if (data.sentVia === 'email') viaEmail++
            logAdminAction('send_trustera_document', 'signature', data.requestId, {
              document: formData.documentName,
              signer: s.name,
              email: s.email,
              phone: s.phone,
              of_total: validSigners.length,
            }).catch(() => { /* non-blocking */ })
          } else {
            failCount++
            errors.push(`${s.name}: ${data.error || 'errore sconosciuto'}`)
          }
        } catch (err) {
          failCount++
          errors.push(`${s.name}: ${err instanceof Error ? err.message : String(err)}`)
        }
      }

      if (successCount > 0 && failCount === 0) {
        const canali = viaEmail === 0 ? 'via WhatsApp'
          : viaEmail === successCount ? 'via email'
          : `(${successCount - viaEmail} WhatsApp, ${viaEmail} email)`
        toast.success(`${successCount} link di firma inviati ${canali}`)
        setShowUpload(false)
        resetForm()
        loadRequests()
      } else if (successCount > 0 && failCount > 0) {
        toast.error(`${successCount} inviati, ${failCount} falliti:\n${errors.join('\n')}`, { duration: 12000 })
        loadRequests()
      } else {
        toast.error(`Invio fallito:\n${errors.join('\n')}`, { duration: 12000 })
      }
    } catch (err: unknown) {
      const _errMsg = err instanceof Error ? err.message : String(err)
      console.error('Send error:', err)
      toast.error('Errore: ' + _errMsg)
    } finally {
      setSending(false)
    }
  }

  function resetForm() {
    setFormData({ documentName: '', signers: [{ name: '', email: '', phone: '' }] })
    setUploadedUrl(null)
    setUploadedFileName(null)
    setPosizioniSalvate(false)
    setCustomerSearch('')
    setCustomerResults([])
    if (fileInputRef.current) fileInputRef.current.value = ''
  }

  async function handleDelete(id: string) {
    if (!confirm('Eliminare definitivamente questa richiesta di firma?\n\nNon si potrà recuperare.')) return
    try {
      // Delete audit trail first (FK constraint)
      await supabase.from('signature_audit_trail').delete().eq('signature_request_id', id)
      const { error } = await supabase.from('signature_requests').delete().eq('id', id)
      if (error) throw error
      toast.success('Richiesta eliminata')
      {
        const req = requests.find(r => r.id === id)
        logAdminAction('delete_trustera_document', 'signature', id, {
          document: req?.document_name,
          signer: req?.signer_name,
          status: req?.status,
        })
      }
      loadRequests()
    } catch (err: unknown) {
      const _errMsg = err instanceof Error ? err.message : String(err)
      toast.error('Errore eliminazione: ' + _errMsg)
    }
  }

  /**
   * 18/12/2026: con le cartelle attive "×" sposta nel Cestino. Una richiesta
   * non ancora firmata passa a 'cancelled' (link revocato, niente promemoria);
   * Ripristina rimette lo stato di prima.
   */
  async function spostaNelCestino(req: SignatureRequest) {
    if (!confirm('Spostare questa richiesta di firma nel Cestino?' + (req.status !== 'signed' ? '\n\nIl link di firma smette di funzionare finché non la ripristini.' : ''))) return
    const inAttesa = ['pending', 'otp_sent', 'otp_verified', 'expired'].includes(req.status)
    const { error } = await supabase.from('signature_requests').update({
      cestino_at: new Date().toISOString(),
      cestino_stato_prima: req.status,
      ...(inAttesa ? { status: 'cancelled' } : {}),
    }).eq('id', req.id)
    if (error) { toast.error('Errore: ' + error.message); return }
    logAdminAction('cestino_trustera_document', 'signature', req.id, { document: req.document_name, signer: req.signer_name, status: req.status }).catch(() => { /* non bloccante */ })
    toast.success('Spostata nel Cestino')
    loadRequests({ silenzioso: true })
  }

  async function ripristina(req: SignatureRequest) {
    const { data: riga, error: erroreLettura } = await supabase.from('signature_requests').select('status, cestino_stato_prima').eq('id', req.id).maybeSingle()
    if (erroreLettura || !riga) { toast.error('Richiesta non trovata'); return }
    const { error } = await supabase.from('signature_requests').update({
      cestino_at: null,
      cestino_stato_prima: null,
      status: riga.cestino_stato_prima || riga.status,
    }).eq('id', req.id)
    if (error) { toast.error('Errore: ' + error.message); return }
    logAdminAction('ripristina_trustera_document', 'signature', req.id, { document: req.document_name, signer: req.signer_name }).catch(() => { /* non bloccante */ })
    toast.success('Richiesta ripristinata')
    loadRequests({ silenzioso: true })
  }

  // 25/09/2026: stessi pulsanti della tab Contratti (PDF, Email, Firmato,
  // Reinvia, Audit Trail, Rigenera, Modifica, Elimina) su ogni riga.
  const [sendingId, setSendingId] = useState<string | null>(null)

  /**
   * Reinvio del link di firma. Contratto: stessa chiamata del pulsante della
   * tab Contratti (signature-init). Documento libero: nuova richiesta con lo
   * stesso PDF e lo stesso firmatario (document-sign-init).
   */
  async function handleResend(req: SignatureRequest) {
    setSendingId(req.id)
    try {
      if (req.contract_id || req.booking_id) {
        const res = await fetch('/.netlify/functions/signature-init', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ contractId: req.contract_id, bookingId: req.booking_id, immediato: true }),
        })
        const data = await res.json().catch(() => ({}))
        if (!res.ok) throw new Error(data.error || 'Errore nell\'invio')
        toast.success(data.message || `Link di firma inviato via WhatsApp a ${req.signer_phone || req.signer_name}`)
      } else {
        if (!req.document_url) throw new Error('Il documento non ha un PDF')
        if (!req.signer_phone) throw new Error('Telefono del firmatario mancante: usa Modifica')
        const res = await fetch('/.netlify/functions/document-sign-init', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            documentUrl: req.document_url,
            documentName: req.document_name || 'Documento',
            signerName: req.signer_name,
            signerEmail: req.signer_email,
            signerPhone: req.signer_phone,
            posizioniFirma: Array.isArray(req.posizione_firma) ? req.posizione_firma : req.posizione_firma ? [req.posizione_firma] : [],
            gruppoFirma: req.gruppo_firma || null,
          }),
        })
        const data = await res.json().catch(() => ({}))
        if (!res.ok) throw new Error(data.error || 'Errore nell\'invio')
        logAdminAction('send_trustera_document', 'signature', data.requestId, {
          document: req.document_name,
          signer: req.signer_name,
          email: req.signer_email,
          phone: req.signer_phone,
          resend_of: req.id,
        }).catch(() => { /* non-blocking */ })
        toast.success(`Link di firma inviato via WhatsApp a ${req.signer_phone}`)
      }
      loadRequests()
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : String(err))
    } finally {
      setSendingId(null)
    }
  }

  // Scarica Contratto: salva il file sul computer (non lo apre in una scheda).
  // Se il documento e' firmato scarica la versione firmata.
  async function handleScaricaPdf(req: SignatureRequest) {
    const url = req.signed_pdf_url || req.document_url
    if (!url) return
    const base = (req.contract?.contract_number || req.document_name || 'documento').replace(/\.pdf$/i, '').replace(/[\\/:*?"<>|]/g, '_')
    const nome = `${base}${req.signed_pdf_url ? '_firmato' : ''}.pdf`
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

  async function handleScaricaAuditTrail(req: SignatureRequest) {
    const base = (req.contract?.contract_number || req.document_name || 'documento').replace(/\.pdf$/i, '').replace(/[\\/:*?"<>|]/g, '_')
    try {
      toast.loading('Preparazione audit trail...', { id: 'audit-pdf' })
      await scaricaAuditTrailPdf({ requestId: req.id }, `${base}_audit_trail.pdf`)
      toast.dismiss('audit-pdf')
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : String(err), { id: 'audit-pdf' })
    }
  }

  function handleViewAuditTrail(req: SignatureRequest) {
    apriAuditFirma(req.contract_id ? { contractId: req.contract_id } : { requestId: req.id })
      .catch((err: unknown) => toast.error(err instanceof Error ? err.message : String(err)))
  }

  // Scheda cliente incompleta: stesso popup della tab Contratti.
  const [datiMancanti, setDatiMancanti] = useState<{ bookingId: string; campi: string[]; cliente: Record<string, unknown> } | null>(null)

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
      loadRequests()
    } catch (err: unknown) {
      toast.error('Errore: ' + (err instanceof Error ? err.message : String(err)), { id: 'regen' })
    }
  }

  // Modifica: nome documento e dati del firmatario della richiesta.
  const [editing, setEditing] = useState<{ id: string; documentName: string; name: string; email: string; phone: string } | null>(null)
  const [savingEdit, setSavingEdit] = useState(false)

  async function handleSaveEdit() {
    if (!editing) return
    if (!editing.name.trim()) { toast.error('Il nome del firmatario e\' obbligatorio'); return }
    setSavingEdit(true)
    try {
      const { error } = await supabase
        .from('signature_requests')
        .update({
          document_name: editing.documentName.trim() || null,
          signer_name: editing.name.trim(),
          signer_email: editing.email.trim(),
          signer_phone: editing.phone.trim() || null,
        })
        .eq('id', editing.id)
      if (error) throw error
      toast.success('Richiesta aggiornata')
      setEditing(null)
      loadRequests()
    } catch (err: unknown) {
      toast.error('Errore salvataggio: ' + (err instanceof Error ? err.message : String(err)))
    } finally {
      setSavingEdit(false)
    }
  }

  function getStatusBadge(status: string) {
    switch (status) {
      case 'signed': return { label: 'Firmato', color: 'bg-green-600 text-white' }
      case 'pending': return { label: 'In attesa', color: 'bg-yellow-600 text-white' }
      case 'otp_sent': return { label: 'OTP inviato', color: 'bg-blue-600 text-white' }
      case 'otp_verified': return { label: 'OTP verificato', color: 'bg-blue-400 text-white' }
      case 'expired': return { label: 'Scaduto', color: 'bg-red-600 text-white' }
      case 'cancelled': return { label: 'Annullato', color: 'bg-gray-600 text-white' }
      default: return { label: status, color: 'bg-gray-600 text-white' }
    }
  }

  if (loading) {
    return (
      <ScheletroPagina righe={6} colonne={5} />
    )
  }

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex justify-between items-center">
        <h2 className="text-2xl font-bold text-theme-text-primary">DR7 Trust - Firma Documenti</h2>
        <button
          onClick={() => { setShowUpload(!showUpload); if (showUpload) resetForm() }}
          className="bg-dr7-gold hover:bg-[#0A8FA3] text-white font-bold py-2 px-4 rounded-full transition-colors"
        >
          {showUpload ? 'Annulla' : '+ Invia Documento'}
        </button>
      </div>

      {/* 22/09/2026: PDF di tutte le righe, stesso formato dei Report. */}
      <TrusteraExportPdf />

      {/* Upload & Send Form */}
      {showUpload && (
        <div className="bg-theme-bg-secondary rounded-lg p-6 border border-theme-border space-y-4">
          <h3 className="text-lg font-bold text-theme-text-primary">Carica documento da firmare</h3>

          {/* File Upload */}
          <div>
            <label className="block text-sm font-medium text-theme-text-secondary mb-2">Documento PDF *</label>
            <input
              ref={fileInputRef}
              type="file"
              accept="application/pdf"
              onChange={handleFileUpload}
              className="w-full bg-theme-bg-tertiary border border-theme-border rounded px-3 py-2 text-theme-text-primary file:mr-4 file:py-1 file:px-3 file:rounded-full file:border-0 file:text-sm file:bg-dr7-gold file:text-white file:font-bold file:cursor-pointer"
            />
            {uploading && <p className="text-sm text-theme-text-muted mt-1">Invio in corso…</p>}
            {uploadedFileName && !uploading && (
              <p className="text-sm text-green-400 mt-1">Caricato: {uploadedFileName}</p>
            )}
          </div>

          {/* Document Name */}
          <div>
            <label className="block text-sm font-medium text-theme-text-secondary mb-2">Nome Documento</label>
            <input
              type="text"
              value={formData.documentName}
              onChange={(e) => setFormData({ ...formData, documentName: e.target.value })}
              placeholder="es. Accordo, Delega, Procura..."
              className="w-full bg-theme-bg-tertiary border border-theme-border rounded px-3 py-2 text-theme-text-primary"
            />
          </div>

          {/* Customer Search */}
          <div className="relative" ref={customerSearchBoxRef}>
            <label className="block text-sm font-medium text-theme-text-secondary mb-2">Cerca Cliente</label>
            <input
              ref={customerSearchInputRef}
              type="text"
              value={customerSearch}
              onChange={(e) => searchCustomers(e.target.value)}
              onFocus={() => customerSearch.length >= 2 && setShowCustomerDropdown(true)}
              placeholder="Cerca per nome, cognome, email, telefono..."
              className="w-full bg-theme-bg-tertiary border border-theme-border rounded px-3 py-2 text-theme-text-primary"
            />
            {showCustomerDropdown && customerSearch.length >= 2 && (
              <div className="absolute z-30 w-full mt-1 bg-theme-bg-tertiary border border-theme-border rounded shadow-lg max-h-48 overflow-y-auto">
                {customerResults.length === 0 && (
                  <div className="px-3 py-2 text-sm text-theme-text-muted">Nessun cliente trovato.</div>
                )}
                {customerResults.map((c) => (
                  <button
                    key={c.id}
                    type="button"
                    onClick={() => selectCustomer(c)}
                    className="w-full text-left px-3 py-2 hover:bg-theme-bg-hover text-theme-text-primary text-sm border-b border-theme-border/30 last:border-0"
                  >
                    <span className="font-semibold">{c.denominazione || [c.nome, c.cognome].filter(Boolean).join(' ')}</span>
                    {c.email && <span className="text-theme-text-muted ml-2">({c.email})</span>}
                  </button>
                ))}
              </div>
            )}
          </div>

          {/* Signers — 2026-05-25: lista dinamica multi-firmatari.
              Mobile-friendly: card compatta, label inline col counter,
              bottone "+ Aggiungi" piccolo per non distrarre dal CTA. */}
          <div className="space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <label className="text-sm font-medium text-theme-text-secondary">
                Firmatari <span className="text-theme-text-muted text-xs">({formData.signers.length})</span>
              </label>
              <button
                type="button"
                onClick={addSigner}
                title="Aggiungi un altro firmatario"
                className="text-[11px] px-2 py-1 rounded-md border border-theme-border text-theme-text-secondary hover:border-dr7-gold hover:text-dr7-gold transition-colors inline-flex items-center gap-1"
              >
                <span className="text-sm leading-none">+</span> Aggiungi
              </button>
            </div>
            {formData.signers.map((s, idx) => (
              <div key={idx} className="bg-theme-bg-tertiary/30 border border-theme-border rounded-lg p-3 sm:p-2.5">
                {formData.signers.length > 1 && (
                  <div className="flex items-center justify-between mb-2">
                    <span className="text-[10px] uppercase tracking-wider text-theme-text-muted">Firmatario {idx + 1}</span>
                    <button
                      type="button"
                      onClick={() => removeSigner(idx)}
                      title="Rimuovi firmatario"
                      aria-label="Rimuovi firmatario"
                      className="w-5 h-5 rounded-full bg-red-500/20 hover:bg-red-500/40 text-red-300 text-xs leading-none flex items-center justify-center"
                    >
                      ×
                    </button>
                  </div>
                )}
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                  {/* Nome field con picker cliente per-signer (icona 👤 a destra) */}
                  <div className="relative">
                    <input
                      type="text"
                      value={s.name}
                      onChange={(e) => { updateSigner(idx, { name: e.target.value }); cercaDaNome(idx, e.target.value) }}
                      onBlur={() => setTimeout(() => setSuggerisciIdx(cur => cur === idx ? null : cur), 150)}
                      onKeyDown={(e) => { if (e.key === 'Escape') setSuggerisciIdx(null) }}
                      autoComplete="off"
                      placeholder="Nome o cerca cliente *"
                      className="w-full bg-theme-bg-tertiary border border-theme-border rounded px-3 py-2 pr-9 text-theme-text-primary text-sm"
                    />
                    {suggerisciIdx === idx && suggerimenti.length > 0 && (
                      <div className="absolute z-30 left-0 right-0 mt-1 bg-theme-bg-secondary border border-theme-border rounded-lg shadow-lg max-h-56 overflow-y-auto">
                        {suggerimenti.map(c => (
                          <button
                            key={c.id}
                            type="button"
                            onMouseDown={(e) => e.preventDefault()}
                            onClick={() => { pickCustomerForSigner(idx, c); setSuggerisciIdx(null); setSuggerimenti([]) }}
                            className="w-full text-left px-3 py-2 hover:bg-theme-bg-hover text-theme-text-primary text-sm border-b border-theme-border/30 last:border-0"
                          >
                            <div className="font-semibold">{c.denominazione || [c.nome, c.cognome].filter(Boolean).join(' ') || c.email}</div>
                            <div className="text-[11px] text-theme-text-muted">
                              {c.email || '—'}{c.telefono ? ` · ${c.telefono}` : ''}
                            </div>
                          </button>
                        ))}
                      </div>
                    )}
                    <button
                      type="button"
                      onClick={() => {
                        setPickerOpenIdx(pickerOpenIdx === idx ? null : idx)
                        setPickerSearch('')
                        setPickerResults([])
                      }}
                      title="Seleziona da clienti esistenti"
                      aria-label="Seleziona da clienti esistenti"
                      className="absolute inset-y-0 right-1.5 my-auto h-7 w-7 flex items-center justify-center rounded text-theme-text-muted hover:text-dr7-gold hover:bg-theme-bg-hover transition-colors"
                    >
                      <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                        <path strokeLinecap="round" strokeLinejoin="round" d="M16 7a4 4 0 11-8 0 4 4 0 018 0zM12 14a7 7 0 00-7 7h14a7 7 0 00-7-7z" />
                      </svg>
                      <svg className="w-3 h-3 -ml-0.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                        <path strokeLinecap="round" strokeLinejoin="round" d="M19 9l-7 7-7-7" />
                      </svg>
                    </button>
                    {pickerOpenIdx === idx && (
                      <>
                        <div className="fixed inset-0 z-20" onClick={() => { setPickerOpenIdx(null); setPickerSearch(''); setPickerResults([]) }} />
                        <div className="absolute z-30 left-0 right-0 mt-1 bg-theme-bg-secondary border border-theme-border rounded-lg shadow-lg overflow-hidden">
                          <input
                            type="text"
                            autoFocus
                            value={pickerSearch}
                            onChange={(e) => searchForPicker(e.target.value)}
                            placeholder="Cerca cliente..."
                            className="w-full px-3 py-2 bg-theme-bg-tertiary border-b border-theme-border text-theme-text-primary text-sm focus:outline-none"
                          />
                          <div className="max-h-56 overflow-y-auto">
                            {pickerSearch.length < 2 ? (
                              <div className="px-3 py-3 text-xs text-theme-text-muted">Digita almeno 2 caratteri…</div>
                            ) : pickerResults.length === 0 ? (
                              <div className="px-3 py-3 text-xs text-theme-text-muted">Nessun cliente trovato.</div>
                            ) : (
                              pickerResults.map(c => (
                                <button
                                  key={c.id}
                                  type="button"
                                  onClick={() => pickCustomerForSigner(idx, c)}
                                  className="w-full text-left px-3 py-2 hover:bg-theme-bg-hover text-theme-text-primary text-sm border-b border-theme-border/30 last:border-0"
                                >
                                  <div className="font-semibold">{c.denominazione || [c.nome, c.cognome].filter(Boolean).join(' ') || c.email}</div>
                                  <div className="text-[11px] text-theme-text-muted">
                                    {c.email || '—'}{c.telefono ? ` · ${c.telefono}` : ''}
                                  </div>
                                </button>
                              ))
                            )}
                          </div>
                        </div>
                      </>
                    )}
                  </div>
                  <input
                    type="email"
                    value={s.email}
                    onChange={(e) => updateSigner(idx, { email: e.target.value })}
                    placeholder="Email"
                    className="w-full bg-theme-bg-tertiary border border-theme-border rounded px-3 py-2 text-theme-text-primary text-sm"
                  />
                  <TelefonoConPrefisso
                    value={s.phone}
                    onChange={(v) => updateSigner(idx, { phone: v })}
                    className="flex-1 min-w-0 bg-theme-bg-tertiary border border-theme-border rounded px-3 py-2 text-theme-text-primary text-sm"
                    selectClassName="w-[104px] shrink-0 bg-theme-bg-tertiary border border-theme-border rounded px-2 py-2 text-theme-text-primary text-sm"
                    mostraAnteprima={false}
                  />
                </div>
              </div>
            ))}
          </div>

          {/* 14/10/2026: prima "Posiziona firma" (pulsante grande), poi, dopo
              "Salva posizioni", lo stesso pulsante diventa "Invia per Firma". */}
          <div className="flex flex-wrap items-center gap-3 text-sm">
            <button type="button" onClick={() => setMostraMioTimbro(true)} className="px-4 py-2 rounded-full border border-theme-border font-semibold text-theme-text-primary hover:bg-theme-bg-hover">
              {mioTimbro ? 'Il mio timbro' : '+ Aggiungi il mio timbro'}
            </button>
            {mioTimbro && <span className="text-theme-text-muted">Pronto: si mette sul documento da "Posiziona firma".</span>}
          </div>
          {mostraMioTimbro && (
            <MioTimbro
              onChiudi={() => setMostraMioTimbro(false)}
              onSalvato={t => {
                usaMioTimbro(t)
                // Timbro diverso = misure diverse: le posizioni di prima non valgono piu'.
                setMioTimbroPosizioni([])
                setMostraMioTimbro(false)
                toast.success(t ? 'Timbro salvato' : 'Timbro tolto')
              }}
            />
          )}

          {showPosiziona && uploadedUrl && (
            <PosizionaFirme
              url={uploadedUrl}
              firmatari={[
                ...formData.signers.map(sg => ({ nome: sg.name, posizioni: sg.posizioni || [] })),
                { nome: 'Timbro DR7', posizioni: timbroPosizioni, dim: { w: TIMBRO_DR7.w, h: TIMBRO_DR7.h }, immagine: TIMBRO_DR7.url },
                ...(mioTimbro ? [{ nome: 'Il mio timbro', posizioni: mioTimbroPosizioni, dim: { w: mioTimbro.w, h: mioTimbro.h }, immagine: mioTimbro.url }] : []),
              ]}
              onChiudi={() => setShowPosiziona(false)}
              onSalva={posizioni => {
                setTimbroPosizioni(posizioni[formData.signers.length] || [])
                setMioTimbroPosizioni(posizioni[formData.signers.length + 1] || [])
                setFormData(prev => ({ ...prev, signers: prev.signers.map((sg, i) => ({ ...sg, posizioni: posizioni[i] || [] })) }))
                setPosizioniSalvate(true)
                setShowPosiziona(false)
              }}
            />
          )}

          {posizioniSalvate && (
            <div className="flex flex-wrap items-center justify-between gap-2 text-sm text-theme-text-secondary">
              <span>
                Firme posizionate: {formData.signers.map((sg, i) => `${sg.name || `Firmatario ${i + 1}`} (${sg.posizioni?.length || 0})`).join(' · ')}
                {timbroPosizioni.length > 0 && ` · Timbro DR7 (${timbroPosizioni.length})`}
                {mioTimbroPosizioni.length > 0 && ` · Il mio timbro (${mioTimbroPosizioni.length})`}
              </span>
              <button type="button" onClick={() => setShowPosiziona(true)} className="text-dr7-gold hover:underline">
                Modifica posizioni
              </button>
            </div>
          )}

          {/* Send Button */}
          <button
            onClick={() => {
              if (posizioniSalvate) { handleSend(); return }
              if (!formData.signers.some(sg => sg.name.trim() && (sg.email.trim() || sg.phone.trim()))) {
                toast.error('Compila almeno un firmatario: nome e telefono (WhatsApp) oppure email')
                return
              }
              setShowPosiziona(true)
            }}
            disabled={sending || !uploadedUrl}
            className="w-full bg-dr7-gold hover:bg-[#0A8FA3] text-white font-bold py-3 px-4 rounded-full transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
          >
            {sending ? 'Invio in corso...' : posizioniSalvate ? 'Invia per Firma' : 'Posiziona firma'}
          </button>
        </div>
      )}

      {/* Ricerca */}
      <BarraRicerca
        value={ricerca}
        onChange={setRicerca}
        placeholder="Cerca per nome, telefono, email, documento, n. contratto o targa..."
      />

      <div className="flex flex-wrap gap-2">
        {(cartelleAttive
          ? [['tutti', 'Tutti'], ['non_firmati', 'Non firmati'], ['firmati', 'Firmati'], ['bozza', 'Bozza'], ['inviati', 'Inviati'], ['firmati_da_me', 'Firmati da me'], ['cestino', 'Cestino']] as const
          : [['tutti', 'Tutti'], ['non_firmati', 'Non firmati'], ['firmati', 'Firmati']] as const
        ).map(([filtro, etichetta]) => (
          <button
            key={filtro}
            type="button"
            onClick={() => cambiaFiltro(filtro)}
            aria-pressed={filtroFirma === filtro}
            className={`px-4 py-2 rounded-full border text-sm font-semibold transition-colors ${filtroFirma === filtro
              ? 'bg-dr7-gold border-dr7-gold text-white'
              : 'bg-theme-bg-tertiary border-theme-border text-theme-text-secondary hover:text-theme-text-primary'}`}
          >
            {etichetta}{filtroFirma === filtro && totaleFiltro > 0 ? ` (${totaleFiltro})` : ''}
          </button>
        ))}
      </div>
      {filtroFirma !== 'tutti' && filtroFirma !== 'non_firmati' && totaleFiltro > 100 && (
        <p className="text-xs text-theme-text-muted">Si vedono gli ultimi 100: per trovarne uno più vecchio usa la ricerca.</p>
      )}

      {/* Bozza: contratti mai inviati in firma */}
      {filtroFirma === 'bozza' && (
        <div className="space-y-3">
          {bozze.length === 0 ? (
            <div className="bg-theme-bg-secondary rounded-lg p-12 text-center">
              <p className="text-theme-text-muted text-lg">{ricerca.trim().length >= 2 ? 'Nessun risultato per questa ricerca' : 'Nessun contratto da inviare'}</p>
            </div>
          ) : bozze.map(c => (
            <div key={c.id} className="bg-theme-bg-secondary rounded-lg p-4 border border-theme-border flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="min-w-0">
                <div className="flex items-center gap-2 mb-1">
                  <span className="px-2 py-0.5 rounded text-xs font-bold bg-gray-200 text-gray-700 dark:bg-gray-700 dark:text-gray-200">Bozza</span>
                  <span className="text-sm font-semibold text-theme-text-primary">{c.contract_number || 'Contratto'}</span>
                </div>
                <p className="text-sm text-theme-text-primary truncate">{c.customer_name || '—'}{c.vehicle_name ? ` · ${c.vehicle_name}` : ''}</p>
                <p className="text-xs text-theme-text-muted">Creato il {new Date(c.created_at).toLocaleString('it-IT', { timeZone: 'Europe/Rome', day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' })} · mai inviato in firma</p>
              </div>
              <div className="flex gap-2 shrink-0">
                {c.pdf_url && (
                  <a href={c.pdf_url} target="_blank" rel="noopener noreferrer" className="bg-theme-bg-tertiary hover:bg-theme-bg-hover text-theme-text-primary px-3 py-1 rounded-full text-sm transition-colors">PDF</a>
                )}
                <button
                  onClick={() => inviaBozza(c)}
                  disabled={sendingId === c.id}
                  className="bg-dr7-gold hover:bg-[#0A8FA3] text-white px-3 py-1 rounded-full text-sm transition-colors disabled:opacity-50"
                >
                  {sendingId === c.id ? 'Invio...' : 'Invia per firma'}
                </button>
              </div>
            </div>
          ))}
        </div>
      )}

      {/* Requests List */}
      {filtroFirma !== 'bozza' && (
      <div className="space-y-3">
        {requests.length === 0 ? (
          <div className="bg-theme-bg-secondary rounded-lg p-12 text-center">
            <p className="text-theme-text-muted text-lg">
              {ricerca.trim().length >= 2 ? 'Nessun risultato per questa ricerca'
                : filtroFirma === 'non_firmati' ? 'Nessun documento da firmare'
                : filtroFirma === 'firmati' ? 'Nessun documento firmato'
                : filtroFirma === 'inviati' ? 'Nessun documento inviato da te'
                : filtroFirma === 'firmati_da_me' ? 'Nessun documento firmato da te'
                : filtroFirma === 'cestino' ? 'Il Cestino è vuoto'
                : 'Nessuna richiesta di firma'}
            </p>
          </div>
        ) : (
          requests.map((req) => {
            const badge = getStatusBadge(req.status)
            const isDocument = !req.contract_id && req.document_name
            const isExpired = new Date(req.token_expires_at) < new Date() && req.status !== 'signed'
            return (
              <div key={req.id} className="bg-theme-bg-secondary rounded-lg p-4 border border-theme-border">
                <div className="flex justify-between items-start">
                  <div className="flex-1">
                    <div className="flex items-center gap-3 mb-2">
                      <h3 className="text-base font-bold text-theme-text-primary">
                        {isDocument ? req.document_name : (req.contract_id ? 'Contratto' : 'Documento')}
                      </h3>
                      <span className={`px-2 py-0.5 rounded text-xs font-bold ${isExpired && req.status !== 'signed' ? 'bg-red-600 text-white' : badge.color}`}>
                        {isExpired && req.status !== 'signed' ? 'Scaduto' : badge.label}
                      </span>
                      {isDocument && (
                        <span className="px-2 py-0.5 rounded text-xs font-medium bg-purple-600/30 text-purple-300">
                          Documento
                        </span>
                      )}
                    </div>
                    <div className="grid grid-cols-1 md:grid-cols-4 gap-2 text-sm">
                      <div>
                        <span className="text-theme-text-muted">Firmatario:</span>
                        <p className="text-theme-text-primary font-semibold">{req.signer_name}</p>
                      </div>
                      <div>
                        <span className="text-theme-text-muted">Email:</span>
                        <p className="text-theme-text-primary">{req.signer_email || '—'}</p>
                      </div>
                      {req.signer_phone && (
                        <div>
                          <span className="text-theme-text-muted">Telefono:</span>
                          <p className="text-theme-text-primary"><NumeroTelefono valore={req.signer_phone} /></p>
                        </div>
                      )}
                      <div>
                        <span className="text-theme-text-muted">Inviato da:</span>
                        <p className="text-theme-text-primary">
                          {req.sent_by_name || req.sent_by_email || <span className="text-theme-text-muted italic">—</span>}
                        </p>
                      </div>
                      <div>
                        <span className="text-theme-text-muted">Inviato:</span>
                        <p className="text-theme-text-primary">
                          {new Date(req.created_at).toLocaleString('it-IT', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Rome' })}
                        </p>
                      </div>
                      {req.signed_at && (
                        <div>
                          <span className="text-theme-text-muted">Firmato:</span>
                          <p className="text-green-400 font-semibold">
                            {new Date(req.signed_at).toLocaleString('it-IT', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Rome' })}
                          </p>
                        </div>
                      )}
                    </div>
                  </div>
                  <div className="flex flex-col gap-2 ml-4">
                    {req.document_url && (
                      <div className="flex gap-2 w-full">
                        <a
                          href={`mailto:${req.signer_email}?subject=${encodeURIComponent(req.document_name || 'Contratto')}&body=Gentile Cliente,%0D%0A%0D%0AEcco il link al tuo documento:%0D%0A${encodeURIComponent(req.signed_pdf_url || req.document_url)}%0D%0A%0D%0AGrazie per aver scelto DR7.`}
                          className="bg-blue-600 hover:bg-blue-700 text-theme-text-primary px-3 py-1 rounded-full text-sm transition-colors text-center flex-1 flex items-center justify-center gap-1"
                        >
                          <span>✉️</span> Email
                        </a>
                      </div>
                    )}
                    {(req.signed_pdf_url || req.document_url) && (
                      <button
                        onClick={() => handleScaricaPdf(req)}
                        className="w-full bg-theme-bg-tertiary hover:bg-theme-bg-hover text-theme-text-primary px-3 py-1 rounded-full text-sm transition-colors flex items-center justify-center gap-1"
                      >
                        {isDocument ? 'Scarica Documento' : 'Scarica Contratto'}
                      </button>
                    )}
                    <button
                      onClick={() => handleScaricaAuditTrail(req)}
                      className="w-full bg-theme-bg-tertiary hover:bg-theme-bg-hover text-theme-text-primary px-3 py-1 rounded-full text-sm transition-colors flex items-center justify-center gap-1"
                    >
                      Scarica Audit Trail
                    </button>
                    <PulsanteSicurezzaFirma
                      contractId={req.contract_id}
                      requestId={req.contract_id ? null : req.id}
                      titolo={req.document_name || req.signer_name}
                      onGeneraNuovoLink={() => handleResend(req)}
                    />
                    {req.signed_pdf_url ? (
                      <>
                        <button
                          onClick={() => window.open(req.signed_pdf_url!, '_blank')}
                          className="w-full bg-purple-600 hover:bg-purple-700 text-theme-text-primary px-3 py-1 rounded-full text-sm transition-colors flex items-center justify-center gap-1"
                        >
                          {isDocument ? 'Documento Firmato' : 'Contratto Firmato'}
                        </button>
                        <button
                          onClick={() => handleResend(req)}
                          disabled={sendingId === req.id}
                          className="w-full bg-dr7-gold hover:bg-[#0A8FA3] text-white px-3 py-1 rounded-full text-sm transition-colors flex items-center justify-center gap-1 font-bold disabled:opacity-50"
                        >
                          {sendingId === req.id ? 'Invio...' : (isDocument ? 'Reinvia Documento' : 'Reinvia Contratto')}
                        </button>
                        <button
                          onClick={() => handleViewAuditTrail(req)}
                          className="w-full bg-gray-600 hover:bg-gray-700 text-theme-text-primary px-3 py-1 rounded-full text-sm transition-colors flex items-center justify-center gap-1"
                        >
                          Audit Trail
                        </button>
                      </>
                    ) : req.document_url ? (
                      <button
                        onClick={() => handleResend(req)}
                        disabled={sendingId === req.id}
                        className="w-full bg-dr7-gold hover:bg-[#0A8FA3] text-white px-3 py-1 rounded-full text-sm transition-colors flex items-center justify-center gap-1 font-bold disabled:opacity-50"
                      >
                        {sendingId === req.id ? 'Invio...' : 'Firma via WhatsApp'}
                      </button>
                    ) : null}
                    {req.booking_id && (
                      <button
                        onClick={() => rigeneraContratto(req.booking_id!)}
                        className="w-full bg-orange-600/30 hover:bg-orange-600/50 text-theme-text-primary px-3 py-1 rounded-full text-sm transition-colors flex items-center justify-center gap-1"
                      >
                        Rigenera Contratto
                      </button>
                    )}
                    {filtroFirma === 'cestino' ? (
                    <div className="flex gap-2 w-full">
                      <button
                        onClick={() => ripristina(req)}
                        className="bg-theme-bg-tertiary hover:bg-theme-bg-hover text-theme-text-primary px-3 py-1 rounded-full text-sm transition-colors flex-1"
                      >
                        Ripristina
                      </button>
                      <button
                        onClick={() => handleDelete(req.id)}
                        className="bg-red-600 hover:bg-red-700 text-white px-3 py-1 rounded-full text-sm transition-colors flex-1"
                      >
                        Elimina definitivamente
                      </button>
                    </div>
                    ) : (
                    <div className="flex gap-2 w-full">
                      <button
                        onClick={() => setEditing({
                          id: req.id,
                          documentName: req.document_name || '',
                          name: req.signer_name || '',
                          email: req.signer_email || '',
                          phone: req.signer_phone || '',
                        })}
                        className="bg-theme-bg-tertiary hover:bg-theme-bg-hover text-theme-text-primary px-3 py-1 rounded-full text-sm transition-colors flex-1"
                      >
                        Modifica
                      </button>
                      <button
                        onClick={() => cartelleAttive ? spostaNelCestino(req) : handleDelete(req.id)}
                        title={cartelleAttive ? 'Sposta nel Cestino' : 'Elimina'}
                        className="bg-red-600 hover:bg-red-700 text-theme-text-primary px-3 py-1 rounded-full text-sm transition-colors flex-1"
                      >
                        ×
                      </button>
                    </div>
                    )}
                  </div>
                </div>
              </div>
            )
          })
        )}
      </div>
      )}

      {/* Modifica richiesta di firma */}
      {editing && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4" onClick={() => !savingEdit && setEditing(null)}>
          <div className="w-full max-w-lg bg-theme-bg-secondary rounded-lg border border-theme-border p-6 space-y-4" onClick={(e) => e.stopPropagation()}>
            <div className="flex justify-between items-center">
              <h3 className="text-lg font-bold text-theme-text-primary">Modifica Richiesta di Firma</h3>
              <button onClick={() => setEditing(null)} className="text-theme-text-muted hover:text-theme-text-primary">✕ Chiudi</button>
            </div>
            <div>
              <label className="block text-sm font-medium text-theme-text-secondary mb-2">Nome Documento</label>
              <input
                type="text"
                value={editing.documentName}
                onChange={(e) => setEditing({ ...editing, documentName: e.target.value })}
                className="w-full bg-theme-bg-tertiary border border-theme-border rounded px-3 py-2 text-theme-text-primary"
              />
            </div>
            <div>
              <label className="block text-sm font-medium text-theme-text-secondary mb-2">Firmatario *</label>
              <input
                type="text"
                value={editing.name}
                onChange={(e) => setEditing({ ...editing, name: e.target.value })}
                className="w-full bg-theme-bg-tertiary border border-theme-border rounded px-3 py-2 text-theme-text-primary"
              />
            </div>
            <div>
              <label className="block text-sm font-medium text-theme-text-secondary mb-2">Email</label>
              <input
                type="email"
                value={editing.email}
                onChange={(e) => setEditing({ ...editing, email: e.target.value })}
                className="w-full bg-theme-bg-tertiary border border-theme-border rounded px-3 py-2 text-theme-text-primary"
              />
            </div>
            <div>
              <label className="block text-sm font-medium text-theme-text-secondary mb-2">Telefono</label>
              <TelefonoConPrefisso
                value={editing.phone}
                onChange={(v) => setEditing({ ...editing, phone: v })}
                className="flex-1 min-w-0 bg-theme-bg-tertiary border border-theme-border rounded px-3 py-2 text-theme-text-primary"
                selectClassName="w-[104px] shrink-0 bg-theme-bg-tertiary border border-theme-border rounded px-2 py-2 text-theme-text-primary"
                mostraAnteprima={false}
              />
            </div>
            <div className="flex gap-3">
              <button
                onClick={handleSaveEdit}
                disabled={savingEdit}
                className="flex-1 bg-dr7-gold hover:bg-[#0A8FA3] text-white font-bold py-3 px-4 rounded-full transition-colors disabled:opacity-50"
              >
                {savingEdit ? 'Salvataggio...' : 'Salva'}
              </button>
              <button
                onClick={() => setEditing(null)}
                className="px-6 bg-theme-bg-tertiary hover:bg-theme-bg-hover text-theme-text-primary font-bold py-3 rounded-full transition-colors"
              >
                Annulla
              </button>
            </div>
          </div>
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

// ==================== MARKETING CONSENT SUB-TAB ====================
function MarketingConsentSubTab() {
  const [customers, setCustomers] = useState<CustomerConsent[]>([])
  const [loading, setLoading] = useState(true)
  const [filter, setFilter] = useState<'all' | 'yes' | 'no' | 'unknown'>('all')
  const [search, setSearch] = useState('')

  useEffect(() => {
    loadCustomers()
  }, [])

  async function loadCustomers() {
    setLoading(true)
    try {
      const { data, error } = await supabase
        .from('customers_extended')
        .select('id, nome, cognome, denominazione, email, telefono, marketing_consent, marketing_consent_date')
        .not('email', 'is', null)
        .neq('email', '')
        .order('marketing_consent_date', { ascending: false, nullsFirst: false })

      if (error) throw error

      // Deduplicate by email (case-insensitive) — keep the one with consent data, or the most recent
      const emailMap = new Map<string, CustomerConsent>()
      for (const c of (data || [])) {
        const key = c.email.toLowerCase().trim()
        const existing = emailMap.get(key)
        if (!existing) {
          emailMap.set(key, c)
        } else {
          // Prefer the one with consent answered, or the one with a name
          const existingHasConsent = existing.marketing_consent !== null
          const newHasConsent = c.marketing_consent !== null
          const existingHasName = !!(existing.denominazione || existing.nome || existing.cognome)
          const newHasName = !!(c.denominazione || c.nome || c.cognome)

          if ((!existingHasConsent && newHasConsent) || (!existingHasName && newHasName)) {
            emailMap.set(key, c)
          }
        }
      }

      setCustomers(Array.from(emailMap.values()))
    } catch (err: unknown) {
      console.error('Failed to load customers:', err)
      toast.error('Errore caricamento clienti')
    } finally {
      setLoading(false)
    }
  }

  const filtered = customers.filter(c => {
    // Filter by consent status
    if (filter === 'yes' && c.marketing_consent !== true) return false
    if (filter === 'no' && c.marketing_consent !== false) return false
    if (filter === 'unknown' && c.marketing_consent !== null) return false

    // Search
    if (search.trim().length >= 2 && !corrispondeRicerca(search, [c.denominazione, c.nome, c.cognome, c.email, c.telefono])) return false

    return true
  })

  const counts = {
    all: customers.length,
    yes: customers.filter(c => c.marketing_consent === true).length,
    no: customers.filter(c => c.marketing_consent === false).length,
    unknown: customers.filter(c => c.marketing_consent === null).length,
  }

  if (loading) {
    return (
      <ScheletroPagina righe={6} colonne={5} />
    )
  }

  return (
    <div className="space-y-6">
      <h2 className="text-2xl font-bold text-theme-text-primary">Marketing Consent</h2>

      {/* Stats */}
      <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
        <button onClick={() => setFilter('all')} className={`rounded-lg p-4 border text-center transition-colors ${filter === 'all' ? 'bg-dr7-gold/20 border-dr7-gold' : 'bg-theme-bg-secondary border-theme-border hover:border-theme-text-muted'}`}>
          <p className="text-2xl font-bold text-theme-text-primary">{counts.all}</p>
          <p className="text-sm text-theme-text-muted">Totale</p>
        </button>
        <button onClick={() => setFilter('yes')} className={`rounded-lg p-4 border text-center transition-colors ${filter === 'yes' ? 'bg-dr7-gold/20 border-dr7-gold' : 'bg-theme-bg-secondary border-theme-border hover:border-theme-text-muted'}`}>
          <p className="text-2xl font-bold text-theme-text-primary">{counts.yes}</p>
          <p className="text-sm text-theme-text-muted">Consenso</p>
        </button>
        <button onClick={() => setFilter('no')} className={`rounded-lg p-4 border text-center transition-colors ${filter === 'no' ? 'bg-dr7-gold/20 border-dr7-gold' : 'bg-theme-bg-secondary border-theme-border hover:border-theme-text-muted'}`}>
          <p className="text-2xl font-bold text-theme-text-primary">{counts.no}</p>
          <p className="text-sm text-theme-text-muted">Rifiutato</p>
        </button>
        <button onClick={() => setFilter('unknown')} className={`rounded-lg p-4 border text-center transition-colors ${filter === 'unknown' ? 'bg-dr7-gold/20 border-dr7-gold' : 'bg-theme-bg-secondary border-theme-border hover:border-theme-text-muted'}`}>
          <p className="text-2xl font-bold text-theme-text-primary">{counts.unknown}</p>
          <p className="text-sm text-theme-text-muted">Non risposto</p>
        </button>
      </div>

      {/* Search */}
      <BarraRicerca
        value={search}
        onChange={setSearch}
        placeholder="Cerca per nome, email o telefono..."
      />

      {/* Table */}
      <div className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead>
            <tr className="border-b border-theme-border text-theme-text-muted text-left">
              <th className="py-3 px-4">Cliente</th>
              <th className="py-3 px-4">Email</th>
              <th className="py-3 px-4">Telefono</th>
              <th className="py-3 px-4 text-center">Consenso</th>
              <th className="py-3 px-4">Data</th>
            </tr>
          </thead>
          <tbody>
            {filtered.length === 0 ? (
              <tr>
                <td colSpan={5} className="py-8 text-center text-theme-text-muted">Nessun cliente trovato</td>
              </tr>
            ) : (
              filtered.map((c) => {
                const name = c.denominazione || [c.nome, c.cognome].filter(Boolean).join(' ') || 'N/A'
                return (
                  <tr key={c.id} className="border-b border-theme-border/30 hover:bg-theme-bg-hover/50">
                    <td className="py-3 px-4 font-semibold text-theme-text-primary">{name}</td>
                    <td className="py-3 px-4 text-theme-text-secondary">{c.email || '-'}</td>
                    <td className="py-3 px-4 text-theme-text-secondary"><NumeroTelefono valore={c.telefono} vuoto="-" /></td>
                    <td className="py-3 px-4 text-center">
                      {c.marketing_consent === true && (
                        <span className="inline-block px-3 py-1 rounded-full text-xs font-bold bg-dr7-gold/20 text-dr7-gold">Si</span>
                      )}
                      {c.marketing_consent === false && (
                        <span className="inline-block px-3 py-1 rounded-full text-xs font-bold bg-theme-bg-tertiary text-theme-text-muted">No</span>
                      )}
                      {c.marketing_consent === null && (
                        <span className="inline-block px-3 py-1 rounded-full text-xs font-bold bg-theme-bg-tertiary text-theme-text-muted">-</span>
                      )}
                    </td>
                    <td className="py-3 px-4 text-theme-text-muted">
                      {c.marketing_consent_date
                        ? new Date(c.marketing_consent_date).toLocaleString('it-IT', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Rome' })
                        : '-'}
                    </td>
                  </tr>
                )
              })
            )}
          </tbody>
        </table>
      </div>

      <p className="text-sm text-theme-text-muted">
        Mostrando {filtered.length} di {customers.length} clienti
      </p>
    </div>
  )
}
