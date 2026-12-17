import { useState, useEffect, useRef, Suspense } from 'react'
import { useControlloPeriodoReport, periodoDelMese, aspettaReportPronto } from '../../utils/reportPeriodo'
import { listSavedAccounts, saveAccount, removeSavedAccount, type SavedAccount } from '../../utils/savedAccounts'
import toast from 'react-hot-toast'
import { createPortal } from 'react-dom'
import { supabase } from '../../supabaseClient'
import { useNavigate } from 'react-router-dom'
import { useTheme, PALETTES, type Palette } from '../../contexts/ThemeContext'
import { oscuraAttivo, impostaOscura } from '../../utils/oscura'
// Uscite Straordinarie di Mare/Aria/Soggiorni: stesso componente del Noleggio
// Terra in viewMode='uscite', parametrizzato per business. Nessun peso in piu'
// sul bundle: RentalTabs lo importa gia' in modo eager.
import { useVehicleAlarm } from '../../contexts/VehicleAlarmContext'
import { useBirthdayCount } from '../../hooks/useBirthdayCount'
import { useFatturaScartataCount } from '../../hooks/useFatturaScartataCount'
import PlaceholderTab from './components/PlaceholderTab'
import { useAdminRole } from '../../hooks/useAdminRole'
import { avviaRilevazioneErrori } from '../../utils/systemControl'
import { clearAdminCache } from '../../utils/logAdminAction'
import { preparaAvatarJpeg, AvatarError, AVATAR_ACCEPT } from '../../utils/avatarImage'
import { errorePassword, regolePassword, PASSWORD_MIN } from '../../utils/passwordPolicy'
import lazyWithRetry from '../../utils/lazyWithRetry'
import SedePicker from '../../components/SedePicker'
import { risorsa } from '../../utils/basePath'
import { ScheletroPagina } from '../../components/Scheletro'
import { percorsoStorage } from '../../utils/percorsoStorage'

// Lazy-load all tabs with automatic retry on chunk load failure (post-deploy resilience)
// 25/08/2026 - questi erano import statici, quindi finivano nel chunk
// principale e venivano scaricati da CHIUNQUE apra il gestionale, anche da
// chi non tocca mai queste tab. RentalTabs in particolare si tira dietro
// ReservationsTab (12.800 righe) e PreventiviTab (6.300).
const RentalTabs = lazyWithRetry(() => import('./components/RentalTabs'))
const ReservationsTab = lazyWithRetry(() => import('./components/ReservationsTab'))
const ImmondiziaTab = lazyWithRetry(() => import('./components/ImmondiziaTab'))
const TicketTab = lazyWithRetry(() => import('./components/TicketTab'))
const MovimentiAereiTab = lazyWithRetry(() => import('./components/MovimentiAereiTab'))
const MyDayEditorModal = lazyWithRetry(() => import('./components/MyDayEditorModal'))
const CustomersTab = lazyWithRetry(() => import('./components/CustomersTab'))
const CustomerWalletTab = lazyWithRetry(() => import('./components/CustomerWalletTab'))
const SiteUsersTab = lazyWithRetry(() => import('./components/SiteUsersTab'))
const VehiclesTab = lazyWithRetry(() => import('./components/VehiclesTab'))
const TerraCatalogTab = lazyWithRetry(() => import('./components/TerraCatalogTab'))
const FornitoriTab = lazyWithRetry(() => import('./components/FornitoriTab'))
const CalendarTab = lazyWithRetry(() => import('./components/CalendarTab'))
const CarWashBookingsTab = lazyWithRetry(() => import('./components/CarWashBookingsTab'))
const CarWashCalendarTab = lazyWithRetry(() => import('./components/CarWashCalendarTab'))
const UnpaidBookingsTab = lazyWithRetry(() => import('./components/UnpaidBookingsTab'))
const RateTab = lazyWithRetry(() => import('./components/RateTab'))
const MessaggiSistemaProTab = lazyWithRetry(() => import('./components/MessaggiSistemaProTab'))
const CampagnaMarketingTab = lazyWithRetry(() => import('./components/CampagnaMarketingTab'))
const SocialLinksTab = lazyWithRetry(() => import('./components/SocialLinksTab'))
const ReviewManagementTab = lazyWithRetry(() => import('./components/ReviewManagementTab'))
const FatturaTab = lazyWithRetry(() => import('./components/FatturaTab'))
const ContrattoTab = lazyWithRetry(() => import('./components/ContrattoTab'))
const GestioneMulteTab = lazyWithRetry(() => import('./components/GestioneMulteTab'))
const DailyCalendarModal = lazyWithRetry(() => import('./components/DailyCalendarModal'))
const CauzioniTab = lazyWithRetry(() => import('./components/CauzioniTab'))
const NexiTab = lazyWithRetry(() => import('./components/NexiTab'))
const BirthdaysTab = lazyWithRetry(() => import('./components/BirthdaysTab'))
// FleetManagementTab rimosso 2026-05-22: la tab "Gestione Flotta" e'
// stata eliminata perche' duplicato di "Veicoli".
const FleetInventory = lazyWithRetry(() => import('./components/FleetInventory'))
const InventarioMagazzino = lazyWithRetry(() => import('./components/InventarioMagazzino'))
const ScadenzeTab = lazyWithRetry(() => import('./components/ScadenzeTab'))
const ReportsTab = lazyWithRetry(() => import('./components/ReportsTab'))
const ReportLavaggioTab = lazyWithRetry(() => import('./components/ReportLavaggioTab'))
const ReportClientiTab = lazyWithRetry(() => import('./components/ReportClientiTab'))
const ReportAutistiTab = lazyWithRetry(() => import('./components/ReportAutistiTab'))
const ReportTrafficTab = lazyWithRetry(() => import('./components/ReportTrafficTab'))
const ReportGoogleBusinessTab = lazyWithRetry(() => import('./components/ReportGoogleBusinessTab'))
const ReportPenaliDanniTab = lazyWithRetry(() => import('./components/ReportPenaliDanniTab'))
const ReportInvestitoriTab = lazyWithRetry(() => import('./components/ReportInvestitoriTab'))
const ReferralProgramTab = lazyWithRetry(() => import('./components/ReferralProgramTab'))
const CodiciScontoTab = lazyWithRetry(() => import('./components/CodiciScontoTab'))
const PrevenditeTab = lazyWithRetry(() => import('./components/PrevenditeTab'))
const RicaricaWalletTab = lazyWithRetry(() => import('./components/RicaricaWalletTab'))
const GestioneDanniTab = lazyWithRetry(() => import('./components/GestioneDanniTab'))
const CargosTab = lazyWithRetry(() => import('./components/CargosTab'))
const TrusteraTab = lazyWithRetry(() => import('./components/TrusteraTab'))
const CarWashCatalogTab = lazyWithRetry(() => import('./components/CarWashCatalogTab'))
const NoleggioServiceTab = lazyWithRetry(() => import('./components/NoleggioServiceTab'))
const OperatoriTab = lazyWithRetry(() => import('./components/OperatoriTab'))
const RilevazioneOrariTab = lazyWithRetry(() => import('./components/RilevazioneOrariTab'))
const DashboardTab = lazyWithRetry(() => import('./components/DashboardTab'))
// RevenuePricingTab removed — replaced by CentralinaProTab
const ReportPreventiviTab = lazyWithRetry(() => import('./components/ReportPreventiviTab'))
// 2026-08-24: la scheda Preventivi del Noleggio Terra e' anche quella di
// Mare, Aria e Soggiorni — cambia solo il business che riceve.
const PreventiviTab = lazyWithRetry(() => import('./components/PreventiviTab'))
const CentralinaProTab = lazyWithRetry(() => import('./components/CentralinaProTab'))
const InterruttoriTab = lazyWithRetry(() => import('./components/InterruttoriTab'))
const SystemControlTab = lazyWithRetry(() => import('./components/SystemControlTab'))

const InvestitoriTab = lazyWithRetry(() => import('./components/InvestitoriTab'))
const SitoTab = lazyWithRetry(() => import('./components/SitoTab'))
const GestioneOtpTab = lazyWithRetry(() => import('./components/GestioneOtpTab'))
const DocumentsVerificationTab = lazyWithRetry(() => import('./components/DocumentsVerificationTab'))
const EMTNTab = lazyWithRetry(() => import('./components/EMTNTab'))
const GpsKeylessTab = lazyWithRetry(() => import('./components/GpsKeylessTab'))

// Segnaposto mentre il chunk della tab arriva: la forma della pagina, non
// una rotella. Con il precarico al passaggio del mouse quasi non si vede.
const TabLoader = () => <ScheletroPagina card={4} righe={8} />

type TabType = 'reservations' | 'report-preventivi' | 'customers' | 'vehicles' | 'calendar' | 'cauzioni' | 'carwash' | 'carwash-calendar' | 'carwash-catalog' |'fattura' | 'contratto' | 'unpaid' | 'marketing-pro' | 'campagna-marketing' | 'social-links' | 'reviews' | 'magazzino' | 'scanner' | 'nexi' | 'birthdays' | 'scadenze' | 'reports' | 'bulk-import' | 'referral' | 'gestione-danni' | 'gestione-multe' | 'gps-keyless' | 'codice-sconto' | 'prevendite' | 'prevendite-vendute' | 'prevendite-popup' | 'marketing-wallet' | 'report-noleggio' | 'report-lavaggio' | 'report-clienti' | 'report-autisti' | 'report-penali-danni' | 'customer-wallet' | 'cargos' | 'trustera' | 'emtn' | 'operatori' | 'rilevazione-orari' | 'dashboard-kpi' | 'revenue-pricing' | 'site-users' | 'centralina-pro' | 'gestione-otp' | 'verifica-documenti' | 'fornitori' | 'report-traffic' | 'report-gmb' | 'sito' | 'mare-bookings' | 'mare-calendar' | 'mare-catalog' | 'mare-tours' | 'mare-preventivi' | 'aria-bookings' | 'aria-calendar' | 'aria-catalog' | 'aria-tours' | 'aria-preventivi' | 'aria-movimenti' | 'stay-bookings' | 'stay-calendar' | 'stay-catalog' | 'stay-tours' | 'stay-preventivi' | 'mare-contratti' | 'aria-contratti' | 'stay-contratti' | 'mare-uscite' | 'aria-uscite' | 'stay-uscite' | 'lavaggio-uscite' | 'lavaggio-preventivi' | 'report-mare' | 'report-aria' | 'report-stay' | 'terra-tours' | 'immondizia' | 'ticket' | 'terra-catalog' | 'mare-danni' | 'mare-multe' | 'mare-gps' | 'aria-danni' | 'aria-multe' | 'aria-gps' | 'stay-danni' | 'stay-multe' | 'stay-gps' | 'magazzino-generale' | 'magazzino-terra' | 'magazzino-mare' | 'magazzino-aria' | 'magazzino-stay' | 'magazzino-lavaggio' | 'multe-terra' | 'multe-lavaggio' | 'interruttori' | 'acconti' | 'investitori' | 'report-investitori' | 'system-control' | 'rate'

/**
 * Chunk di ogni tab, per poterlo scaricare PRIMA del clic.
 *
 * 02/09/2026 — passando il mouse su una voce di menu il gestionale scarica
 * gia' il codice della tab: al clic la pagina si disegna subito, senza
 * segnaposto di attesa. Se una tab manca da questa mappa non succede niente
 * di male: si comporta come prima.
 */
const CHUNK_TAB: Partial<Record<TabType, { preload: () => void }>> = {
  'reservations': RentalTabs,
  'calendar': CalendarTab,
  'carwash': CarWashBookingsTab,
  'carwash-calendar': CarWashCalendarTab,
  'report-preventivi': ReportPreventiviTab,
  'unpaid': UnpaidBookingsTab,
  'rate': RateTab,
  'customers': CustomersTab,
  'customer-wallet': CustomerWalletTab,
  'site-users': SiteUsersTab,
  'vehicles': VehiclesTab,
  'terra-catalog': TerraCatalogTab,
  'terra-tours': NoleggioServiceTab,
  'carwash-catalog': CarWashCatalogTab,
  'mare-bookings': NoleggioServiceTab,
  'mare-calendar': NoleggioServiceTab,
  'mare-catalog': NoleggioServiceTab,
  'mare-tours': NoleggioServiceTab,
  'mare-preventivi': PreventiviTab,
  'mare-uscite': ReservationsTab,
  'aria-uscite': ReservationsTab,
  'stay-uscite': ReservationsTab,
  'lavaggio-uscite': ReservationsTab,
  'lavaggio-preventivi': NoleggioServiceTab,
  'mare-contratti': ContrattoTab,
  'aria-contratti': ContrattoTab,
  'stay-contratti': ContrattoTab,
  'aria-bookings': NoleggioServiceTab,
  'aria-calendar': NoleggioServiceTab,
  'aria-catalog': NoleggioServiceTab,
  'aria-tours': NoleggioServiceTab,
  'aria-preventivi': PreventiviTab,
  'aria-movimenti': MovimentiAereiTab,
  'stay-bookings': NoleggioServiceTab,
  'stay-calendar': NoleggioServiceTab,
  'stay-catalog': NoleggioServiceTab,
  'stay-tours': NoleggioServiceTab,
  'stay-preventivi': PreventiviTab,
  'fattura': FatturaTab,
  'contratto': ContrattoTab,
  'cauzioni': CauzioniTab,
  'birthdays': BirthdaysTab,
  'reviews': ReviewManagementTab,
  'marketing-pro': MessaggiSistemaProTab,
  'campagna-marketing': CampagnaMarketingTab,
  'social-links': SocialLinksTab,
  'magazzino': FleetInventory,
  'magazzino-generale': InventarioMagazzino,
  'magazzino-terra': InventarioMagazzino,
  'magazzino-mare': InventarioMagazzino,
  'magazzino-aria': InventarioMagazzino,
  'magazzino-stay': InventarioMagazzino,
  'magazzino-lavaggio': InventarioMagazzino,
  'nexi': NexiTab,
  'scadenze': ScadenzeTab,
  'reports': ReportsTab,
  'report-noleggio': ReportsTab,
  'report-mare': ReportsTab,
  'report-aria': ReportsTab,
  'report-stay': ReportsTab,
  'referral': ReferralProgramTab,
  'gestione-danni': GestioneDanniTab,
  'gestione-multe': GestioneMulteTab,
  'multe-terra': GestioneMulteTab,
  'multe-lavaggio': GestioneMulteTab,
  'mare-danni': GestioneDanniTab,
  'mare-multe': GestioneMulteTab,
  'mare-gps': GpsKeylessTab,
  'aria-danni': GestioneDanniTab,
  'aria-multe': GestioneMulteTab,
  'aria-gps': GpsKeylessTab,
  'stay-danni': GestioneDanniTab,
  'stay-multe': GestioneMulteTab,
  'stay-gps': GpsKeylessTab,
  'cargos': CargosTab,
  'trustera': TrusteraTab,
  'emtn': EMTNTab,
  'gps-keyless': GpsKeylessTab,
  'codice-sconto': CodiciScontoTab,
  'prevendite': PrevenditeTab,
  'marketing-wallet': RicaricaWalletTab,
  'prevendite-vendute': PrevenditeTab,
  'prevendite-popup': PrevenditeTab,
  'report-lavaggio': ReportLavaggioTab,
  'report-clienti': ReportClientiTab,
  'report-autisti': ReportAutistiTab,
  'report-traffic': ReportTrafficTab,
  'report-gmb': ReportGoogleBusinessTab,
  'report-penali-danni': ReportPenaliDanniTab,
  'report-investitori': ReportInvestitoriTab,
  'operatori': OperatoriTab,
  'rilevazione-orari': RilevazioneOrariTab,
  'dashboard-kpi': DashboardTab,
  'centralina-pro': CentralinaProTab,
  'interruttori': InterruttoriTab,
  'system-control': SystemControlTab,
  'investitori': InvestitoriTab,
  'sito': SitoTab,
  'gestione-otp': GestioneOtpTab,
  'verifica-documenti': DocumentsVerificationTab,
  'fornitori': FornitoriTab,
  'immondizia': ImmondiziaTab,
  'ticket': TicketTab,
}

let ultimaPrecaricata: string | null = null
const precaricaTab = (tab: TabType) => {
  if (ultimaPrecaricata === tab) return
  ultimaPrecaricata = tab
  CHUNK_TAB[tab]?.preload()
}

// Scarica PDF: su ogni tab Report, riporta nel PDF tutto quello che il report
// mostra (vedi utils/scaricaReportPdf.ts), con le date del periodo in testa.
// "PDF per mese": porta il report su ogni mese scelto e scarica un PDF per
// mese (vedi utils/reportPeriodo.ts).
function mesiFraDue(da: string, a: string): string[] {
  const out: string[] = []
  let [y, m] = da.split('-').map(Number)
  const [y2, m2] = a.split('-').map(Number)
  while (y < y2 || (y === y2 && m <= m2)) {
    out.push(`${y}-${String(m).padStart(2, '0')}`)
    m++
    if (m > 12) { m = 1; y++ }
  }
  return out
}
const NOMI_MESI = ['Gennaio', 'Febbraio', 'Marzo', 'Aprile', 'Maggio', 'Giugno', 'Luglio', 'Agosto', 'Settembre', 'Ottobre', 'Novembre', 'Dicembre']

// 22/09/2026 (direzione): PDF ed Excel su TUTTE le tab, solo per gli
// amministratori. Fuori dai Report il titolo e' il nome della tab.
function ScaricaPdfReport({ contenuto, titolo }: { contenuto: React.RefObject<HTMLDivElement | null>; titolo?: string }) {
  const { ctrl } = useControlloPeriodoReport()
  const [inCorso, setInCorso] = useState<string | null>(null)
  const [pannello, setPannello] = useState(false)
  // 21/09/2026 (direzione): si puo' scaricare il PDF senza i nomi dei clienti.
  // La scelta resta ricordata su questo browser.
  const [conNomi, setConNomi] = useState<boolean>(() => {
    try { return localStorage.getItem('report-pdf-nomi') !== 'no' } catch { return true }
  })
  const cambiaNomi = (v: boolean) => {
    setConNomi(v)
    try { localStorage.setItem('report-pdf-nomi', v ? 'si' : 'no') } catch { /* niente memoria: pazienza */ }
  }
  const oggi = new Date()
  const meseOggi = `${oggi.getFullYear()}-${String(oggi.getMonth() + 1).padStart(2, '0')}`
  const [daMese, setDaMese] = useState(`${oggi.getFullYear()}-01`)
  const [aMese, setAMese] = useState(meseOggi)
  // Ultimi 5 anni, dal piu' recente.
  const opzioniMesi = mesiFraDue(`${oggi.getFullYear() - 4}-01`, meseOggi).reverse()
  const etichettaMese = (ym: string) => { const [y, m] = ym.split('-').map(Number); return `${NOMI_MESI[m - 1]} ${y}` }

  const stampa = async (periodo: { from: string; to: string } | null | undefined) => {
    const { scaricaReportPdf } = await import('../../utils/scaricaReportPdf')
    if (!contenuto.current) throw new Error('report non trovato')
    await scaricaReportPdf(contenuto.current, { periodo, senzaNomi: !conNomi, titolo })
  }

  const scarica = async () => {
    if (!contenuto.current || inCorso) return
    setInCorso('Genero il PDF...')
    try {
      if (ctrl?.preparaPdf) { ctrl.preparaPdf(true); await new Promise(r => setTimeout(r, 400)) }
      await stampa(ctrl ? ctrl.periodo() : undefined)
    } catch (e) {
      console.error('[Report] PDF non generato:', e)
      alert('PDF non generato: ' + (e instanceof Error ? e.message : String(e)))
    } finally {
      ctrl?.preparaPdf?.(false)
      setInCorso(null)
    }
  }

  const scaricaExcel = async () => {
    if (!contenuto.current || inCorso) return
    try {
      const { scaricaTabelleExcel } = await import('../../utils/scaricaReportPdf')
      scaricaTabelleExcel(contenuto.current, { titolo: titolo || 'Report', senzaNomi: !conNomi })
    } catch (e) {
      console.error('[Export] Excel non generato:', e)
      alert('Excel non generato: ' + (e instanceof Error ? e.message : String(e)))
    }
  }

  const scaricaPerMese = async () => {
    if (!ctrl || inCorso) return
    if (daMese > aMese) { alert('Il mese iniziale viene dopo quello finale.'); return }
    const mesi = mesiFraDue(daMese, aMese)
    const prima = ctrl.periodo()
    try {
      ctrl.preparaPdf?.(true)
      for (let i = 0; i < mesi.length; i++) {
        setInCorso(`${etichettaMese(mesi[i])} (${i + 1} di ${mesi.length})...`)
        const p = periodoDelMese(mesi[i])
        ctrl.imposta(p.from, p.to)
        await aspettaReportPronto(ctrl)
        await stampa(p)
        // Il browser scarica meglio se i file non partono tutti insieme.
        await new Promise(r => setTimeout(r, 700))
      }
      setPannello(false)
    } catch (e) {
      console.error('[Report] PDF per mese interrotto:', e)
      alert('PDF per mese interrotto: ' + (e instanceof Error ? e.message : String(e)))
    } finally {
      ctrl.preparaPdf?.(false)
      // Il report torna sul periodo che si stava guardando.
      if (prima) ctrl.imposta(prima.from, prima.to)
      setInCorso(null)
    }
  }

  const btn = 'inline-flex items-center gap-2 px-4 py-2 text-sm font-semibold rounded-full transition-opacity disabled:opacity-50'
  const sel = 'px-2 py-1.5 bg-theme-bg-tertiary border border-theme-border rounded text-theme-text-primary text-sm'
  return (
    <div className="flex flex-col gap-2 mb-3">
      <div className="flex flex-wrap justify-end items-center gap-2">
        <div className="flex flex-wrap justify-end items-center gap-2 ml-auto">
        {inCorso && <span className="text-xs text-theme-text-muted">{inCorso}</span>}
        <label className="inline-flex items-center gap-1.5 text-sm text-theme-text-secondary cursor-pointer select-none mr-1">
          <input type="checkbox" checked={conNomi} onChange={e => cambiaNomi(e.target.checked)} disabled={!!inCorso} className="w-4 h-4" />
          Nomi clienti
        </label>
        {ctrl && (
          <button type="button" onClick={() => setPannello(v => !v)} disabled={!!inCorso}
            className={`${btn} border border-dr7-gold text-dr7-gold hover:opacity-80`}>
            PDF per mese
          </button>
        )}
        <button type="button" onClick={scaricaExcel} disabled={!!inCorso}
          className={`${btn} border border-dr7-gold text-dr7-gold hover:opacity-80`}>
          Scarica Excel
        </button>
        <button type="button" onClick={scarica} disabled={!!inCorso} className={`${btn} bg-dr7-gold text-white hover:opacity-90`}>
          Scarica PDF
        </button>
        </div>
      </div>
      {ctrl && pannello && (
        <div className="flex flex-wrap items-center justify-end gap-2 p-3 rounded-lg border border-theme-border bg-theme-bg-tertiary self-end">
          <span className="text-sm text-theme-text-secondary">Da</span>
          <select value={daMese} onChange={e => setDaMese(e.target.value)} className={sel} disabled={!!inCorso}>
            {opzioniMesi.map(m => <option key={m} value={m}>{etichettaMese(m)}</option>)}
          </select>
          <span className="text-sm text-theme-text-secondary">a</span>
          <select value={aMese} onChange={e => setAMese(e.target.value)} className={sel} disabled={!!inCorso}>
            {opzioniMesi.map(m => <option key={m} value={m}>{etichettaMese(m)}</option>)}
          </select>
          <button type="button" onClick={scaricaPerMese} disabled={!!inCorso} className={`${btn} bg-dr7-gold text-white hover:opacity-90`}>
            Scarica {daMese <= aMese ? mesiFraDue(daMese, aMese).length : 0} PDF
          </button>
        </div>
      )}
    </div>
  )
}

export default function AdminDashboard() {
  // Persist the active tab to sessionStorage so a chunk-load failure
  // (which triggers window.location.reload() in lazyWithRetry) does not
  // dump the user back to 'reservations'. After the reload the saved tab
  // is read here and rendered transparently.
  const ACTIVE_TAB_KEY = 'dr7_admin_active_tab'
  const readSavedTab = (): TabType => {
    // Override via query string: dopo un OAuth callback (?ga_oauth=connected
    // o ?ga_oauth_error=...) forziamo la tab Rendimento Sito altrimenti
    // l'utente atterra sulla tab default e non vede l'esito.
    try {
      const qs = new URLSearchParams(window.location.search)
      if (qs.get('ga_oauth') === 'connected' || qs.get('ga_oauth_error')) {
        return 'report-traffic' as TabType
      }
    } catch { /* ignore */ }
    try {
      const saved = sessionStorage.getItem(ACTIVE_TAB_KEY)
      // 06/10/2026: gli Acconti sono una sotto-tab di Operatori.
      if (saved === 'acconti') return 'operatori'
      if (saved) return saved as TabType
    } catch { /* sessionStorage may be blocked */ }
    return 'reservations'
  }
  const [activeTab, _setActiveTab] = useState<TabType>(readSavedTab)
  // Sotto-tab di Operatori da aprire quando si arriva da un link ad 'acconti'.
  const [operatoriVista, setOperatoriVista] = useState<'acconti' | undefined>(() => {
    try { return sessionStorage.getItem(ACTIVE_TAB_KEY) === 'acconti' ? 'acconti' : undefined } catch { return undefined }
  })
  // Contenuto della tab: il PDF dei Report si costruisce da qui.
  const contenutoTabRef = useRef<HTMLDivElement>(null)
  const [tabHistory, setTabHistory] = useState<TabType[]>([])
  // Pagina interna aperta dentro una tab (es. EMTN: scheda di un cliente
  // aperta con "Apri"). La freccia Indietro chiude prima quella e torna
  // alla lista, invece di saltare alla tab precedente.
  const [sottoPagina, setSottoPagina] = useState(false)
  useEffect(() => {
    function handleSotto(e: Event) {
      setSottoPagina(!!(e as CustomEvent<{ aperta: boolean }>).detail?.aperta)
    }
    window.addEventListener('admin:sotto-pagina', handleSotto)
    return () => window.removeEventListener('admin:sotto-pagina', handleSotto)
  }, [])
  const setActiveTab = (richiesta: TabType) => {
    // 06/10/2026: 'acconti' non e' piu' una voce di menu — vive in Operatori.
    setOperatoriVista(richiesta === 'acconti' ? 'acconti' : undefined)
    const tab: TabType = richiesta === 'acconti' ? 'operatori' : richiesta
    setTabHistory(prev => [...prev.slice(-19), activeTab])
    setSottoPagina(false)
    _setActiveTab(tab)
    try { sessionStorage.setItem(ACTIVE_TAB_KEY, tab) } catch { /* ignore */ }
  }
  const goBack = () => {
    if (sottoPagina) {
      window.dispatchEvent(new CustomEvent('admin:chiudi-sotto-pagina'))
      return
    }
    if (tabHistory.length > 0) {
      const prev = tabHistory[tabHistory.length - 1]
      setTabHistory(h => h.slice(0, -1))
      setSottoPagina(false)
      _setActiveTab(prev)
      try { sessionStorage.setItem(ACTIVE_TAB_KEY, prev) } catch { /* ignore */ }
    }
  }

  // Allow any child (e.g. DashboardTab cards) to switch tab without
  // prop-drilling, via a window CustomEvent.
  useEffect(() => {
    function handleNav(e: Event) {
      const detail = (e as CustomEvent<{ tab: string }>).detail
      if (detail?.tab) setActiveTab(detail.tab as TabType)
    }
    window.addEventListener('admin:navigate-tab', handleNav)
    return () => window.removeEventListener('admin:navigate-tab', handleNav)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  const [sidebarOpen, setSidebarOpen] = useState(false)
  const [isCalendarModalOpen, setIsCalendarModalOpen] = useState(false)
  const [showMyOrari, setShowMyOrari] = useState(false)
  const [showPasswordModal, setShowPasswordModal] = useState(false)
  const [newPassword, setNewPassword] = useState('')
  const [confirmPassword, setConfirmPassword] = useState('')
  const [passwordVisible, setPasswordVisible] = useState(false)
  const [passwordLoading, setPasswordLoading] = useState(false)
  const [passwordMsg, setPasswordMsg] = useState<{ type: 'success' | 'error', text: string } | null>(null)
  // State to pass data from Calendar to Reservations tab
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const [initialReservationData, setInitialReservationData] = useState<{ vehicleId?: string, pickupDate?: Date, bookingId?: string, fromPreventivo?: Record<string, any> } | null>(null)
  // State to pass data from Car Wash Calendar to Car Wash Bookings tab
  const [initialCarWashData, setInitialCarWashData] = useState<{ appointmentDate?: string, appointmentTime?: string } | null>(null)

  const navigate = useNavigate()
  // 2026-08-18: gli allarmi non stanno piu' in fondo alla sidebar ma nel menu
  // utente in alto a destra, accanto alle altre azioni personali.
  const { alarmState, enableAudio, disableAudio } = useVehicleAlarm()
  const birthdayCount = useBirthdayCount()
  const scartataCount = useFatturaScartataCount()
  const { role: adminRole, hasPermission: hasTabPermission, hasRole, adminName, adminEmail, adminAvatar, permissions, loading: roleLoading } = useAdminRole()
  // 2026-05-19: isElevated rimosso (era declared but never read). Quando
  // serve in futuro, riaggiungerlo qui basato su:
  // adminRole === 'superadmin' || hasRole('direzione') || hasRole('developer')
  const [userMenuOpen, setUserMenuOpen] = useState(false)
  // Foto profilo cambiata da qui: `useAdminRole` la legge una volta sola
  // all'avvio, quindi la nuova URL vive qui finche' la pagina non si ricarica.
  const [avatarLocale, setAvatarLocale] = useState<string | null>(null)
  const [avatarSaving, setAvatarSaving] = useState(false)
  const avatarInputRef = useRef<HTMLInputElement>(null)
  const avatarMostrato = avatarLocale || adminAvatar
  const { theme, toggleTheme, palette, setPalette } = useTheme()
  // Oscurare: acceso/spento sta in localStorage e la pagina si ricarica al
  // cambio, quindi qui basta leggerlo una volta per render.
  const oscurato = oscuraAttivo()
  const [paletteMenuOpen, setPaletteMenuOpen] = useState(false)

  // Permission gate: a tab is restricted iff the operator's permissions[]
  // doesn't include it (and isn't '*' / direzione / superadmin).
  // useAdminRole.hasPermission encapsulates that logic and stays optimistic
  // while loading so we don't flash "Accesso non autorizzato" on mount.
  // 06/10/2026: gli Acconti (self-service, di tutti) stanno dentro Operatori,
  // quindi la voce Operatori compare anche a chi ha solo gli Acconti — dentro
  // vede solo quella sotto-tab (OperatoriTab).
  // 06/10/2026: Report > Investitori legge gli stessi dati riservati della tab
  // Investitori: stessa spunta, stessa RLS (dr7_puo_vedere_investitori).
  const hasPermission = (tab: string) => hasTabPermission(tab) || (tab === 'operatori' && hasTabPermission('acconti')) || (tab === 'report-investitori' && hasTabPermission('investitori')) || (tab === 'rate' && hasTabPermission('unpaid'))
  const isTabRestricted = (tab: TabType) => !hasPermission(tab)
  // Scarica PDF / Excel: solo amministratori (superadmin, direzione, developer).
  const puoEsportare = adminRole === 'superadmin' || hasRole('direzione') || hasRole('developer')

  // 2026-05-22: dopo il caricamento di useAdminRole, se l'activeTab
  // (default 'reservations' o quello salvato in sessionStorage) non e'
  // accessibile a questo operatore, redirigi alla PRIMA tab autorizzata.
  // Cosi' un utente con solo carwash + customers non atterra mai sulla
  // pagina Noleggio "vuota".
  // System Control: da qui in poi ogni errore non gestito del pannello viene
  // registrato e raggruppato, invece di finire solo nella console del browser.
  useEffect(() => { avviaRilevazioneErrori() }, [])

  useEffect(() => {
    if (roleLoading) return
    if (hasPermission(activeTab)) return
    // Trova la prima tab nel menu per cui l'operatore ha permesso.
    for (const s of SECTIONS) {
      for (const t of s.tabs) {
        if (t.superadminOnly && adminRole !== 'superadmin') continue
        if (t.soloTecnici && !hasRole('direzione') && !hasRole('developer')) continue
        if (hasPermission(t.permKey || t.tab)) {
          _setActiveTab(t.tab)
          try { sessionStorage.setItem(ACTIVE_TAB_KEY, t.tab) } catch { /* ignore */ }
          return
        }
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [roleLoading])

  // "Collaboratore" = utente esterno che ha SOLO accesso a creare
  // preventivi, NON ha permesso sulle prenotazioni complete.
  const isCollaboratore = hasPermission('reservations-preventivi') && !hasPermission('reservations')

  // Hide-keys espliciti: spuntando un "hide:X" nella modale invito,
  // l'elemento UI corrispondente sparisce per QUELL'operatore. Non
  // toccano gli altri utenti perché si leggono direttamente da
  // permissions[] (no bypass direzione/developer/`*`).
  // 17/12/2026 (direzione): "I miei orari" NON si nasconde piu' cosi'. Serve a
  // timbrare e lo devono vedere tutti gli operatori; `hide:miei-orari` era
  // finito per errore su direzione e interni (wildcard espanso, 20/08) e non
  // c'era piu' una casella per toglierlo. I collaboratori esterni restano
  // esclusi da isCollaboratore.
  const isHidden = (key: 'allarmi' | 'richieste-no-cauzione') =>
    Array.isArray(permissions) && permissions.includes(`hide:${key}`)

  async function handleSignOut() {
    clearAdminCache()
    try { sessionStorage.removeItem(ACTIVE_TAB_KEY) } catch { /* ignore */ }
    // Uscire da un account lo toglie dall'elenco: il signOut revoca il suo
    // token, lasciarlo li' darebbe una voce che al clic non funziona.
    if (adminEmail) removeSavedAccount(adminEmail)
    // Se resta un altro account salvato ci si passa, invece di chiedere di
    // nuovo la password: e' il comportamento che ci si aspetta con piu'
    // account sullo stesso dispositivo.
    const restanti = listSavedAccounts().filter(a => a.email !== (adminEmail || '').toLowerCase())
    await supabase.auth.signOut({ scope: 'local' })
    if (restanti.length > 0) {
      const { data: nuova, error } = await supabase.auth.setSession({
        access_token: restanti[0].accessToken,
        refresh_token: restanti[0].refreshToken,
      })
      if (!error) {
        if (nuova?.session) saveAccount(nuova.session)
        toast.success(`Ora sei su ${restanti[0].email}`)
        window.location.assign('/admin')
        return
      }
      // Anche qui l'account resta salvato: si chiede solo la password.
      navigate(`/login?email=${encodeURIComponent(restanti[0].email)}`)
      return
    }
    navigate('/login')
  }

  /**
   * Aggiungi un altro account: la sessione attuale resta salvata sul
   * dispositivo, si esce SOLO da questo browser (`scope: 'local'`, altrimenti
   * il token salvato verrebbe revocato) e si va al login.
   */
  // La sessione in corso entra nell'elenco anche se l'accesso e' avvenuto
  // prima di questa funzione: senza, chi era gia' dentro non si vedrebbe
  // comparire fra gli account salvati.
  useEffect(() => {
    void (async () => {
      const { data } = await supabase.auth.getSession()
      if (data.session) saveAccount(data.session)
    })()
  }, [])

  /**
   * Cambia la foto profilo dal menu utente (25/08/2026).
   *
   * Prima si poteva fare solo da Operatori / Rilevazione Orari, cioe' da una
   * tab che non tutti aprono e che i collaboratori non vedono nemmeno: la
   * propria foto era in alto a destra ma non si toccava da li'.
   * Stessa destinazione dell'upload gia' esistente (bucket `operator-avatars`
   * + `operatori_persone.avatar_url`), cosi' la foto resta UNA sola ovunque.
   */
  async function handleAvatarFile(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0]
    e.target.value = '' // stesso file due volte di fila: senza reset il change non riparte
    if (!file) return

    // La foto viene ri-codificata in JPEG dal browser: vedi utils/avatarImage.
    // Prima si caricava il file cosi' com'era e le foto iPhone (HEIC, o
    // iCloud non ancora scaricate) fallivano con "no content provided".
    let jpeg: Blob
    try {
      jpeg = await preparaAvatarJpeg(file)
    } catch (err) {
      toast.error(err instanceof AvatarError ? err.message : 'Foto non caricabile: riprova con un JPG.', { duration: 10000 })
      return
    }

    setAvatarSaving(true)
    try {
      const { data: { user } } = await supabase.auth.getUser()
      if (!user) { toast.error('Sessione scaduta: rientra e riprova.'); return }

      // La scheda operatore si trova per user_id; su chi e' stato creato prima
      // del collegamento resta solo l'email.
      let opRow: { id: string } | null = null
      const { data: byUser } = await supabase.from('operatori_persone').select('id').eq('user_id', user.id).maybeSingle()
      opRow = byUser
      if (!opRow && user.email) {
        const { data: byEmail } = await supabase.from('operatori_persone').select('id').eq('email', user.email).maybeSingle()
        opRow = byEmail
      }
      if (!opRow) {
        toast.error('Nessuna scheda operatore collegata a questo account: chiedi in Operatori di crearla.')
        return
      }

      // 26/09/2026 — percorso passato da percorsoStorage: un nome con accenti o spazi
      // faceva rifiutare il file allo storage (incidente firma "Huracán").
      const path = percorsoStorage(`${opRow.id}/${Date.now()}.jpg`)
      const { error: upErr } = await supabase.storage
        .from('operator-avatars')
        .upload(path, jpeg, { upsert: true, contentType: 'image/jpeg' })
      if (upErr) { toast.error('Upload fallito: ' + upErr.message); return }

      const { data: pub } = supabase.storage.from('operator-avatars').getPublicUrl(path)
      const { error: dbErr } = await supabase
        .from('operatori_persone')
        .update({ avatar_url: pub.publicUrl })
        .eq('id', opRow.id)
      if (dbErr) { toast.error('Salvataggio foto fallito: ' + dbErr.message); return }

      setAvatarLocale(pub.publicUrl)
      toast.success('Foto profilo aggiornata')
    } finally {
      setAvatarSaving(false)
    }
  }

  async function handleAddAccount() {
    const { data } = await supabase.auth.getSession()
    if (data.session) saveAccount(data.session)
    clearAdminCache()
    try { sessionStorage.removeItem(ACTIVE_TAB_KEY) } catch { /* ignore */ }
    await supabase.auth.signOut({ scope: 'local' })
    navigate('/login')
  }

  /** Passa a un account gia' salvato, senza ridigitare la password. */
  async function handleSwitchAccount(acc: SavedAccount) {
    const { data } = await supabase.auth.getSession()
    if (data.session) saveAccount(data.session)
    const { data: nuova, error } = await supabase.auth.setSession({
      access_token: acc.accessToken,
      refresh_token: acc.refreshToken,
    })
    if (error) {
      // 25/08: l'account NON si cancella piu' dall'elenco. Un token scaduto e'
      // normale dopo qualche ora: si va al login con l'email gia' scritta e
      // basta la password, invece di perdere l'account salvato.
      toast.error(`${acc.email}: serve di nuovo la password (${error.message})`)
      await supabase.auth.signOut({ scope: 'local' })
      navigate(`/login?email=${encodeURIComponent(acc.email)}`)
      return
    }
    // Il rinnovo ha appena ruotato i token: si riscrive subito l'elenco, senza
    // aspettare il ricaricamento della pagina.
    if (nuova?.session) saveAccount(nuova.session)
    clearAdminCache()
    try { sessionStorage.removeItem(ACTIVE_TAB_KEY) } catch { /* ignore */ }
    // Ricarica piena: ruolo, permessi e dati sono tutti legati all'utente.
    window.location.assign('/admin')
  }

  async function handleChangePassword(e: React.FormEvent) {
    e.preventDefault()
    setPasswordMsg(null)
    // 2026-08-25 (richiesta direzione): maiuscola + numero + simbolo. Stessa
    // regola della pagina di reset e della creazione operatore.
    const mancante = errorePassword(newPassword)
    if (mancante) {
      setPasswordMsg({ type: 'error', text: mancante })
      return
    }
    if (newPassword !== confirmPassword) {
      setPasswordMsg({ type: 'error', text: 'Le password non corrispondono.' })
      return
    }
    setPasswordLoading(true)
    try {
      const { error } = await supabase.auth.updateUser({ password: newPassword })
      if (error) throw error
      setPasswordMsg({ type: 'success', text: 'Password aggiornata con successo!' })
      setNewPassword('')
      setConfirmPassword('')
      setTimeout(() => setShowPasswordModal(false), 1500)
    } catch (err: unknown) {
      setPasswordMsg({ type: 'error', text: (err as Error).message || 'Errore durante l\'aggiornamento.' })
    } finally {
      setPasswordLoading(false)
    }
  }

  function handleCalendarBooking(vehicleId: string, date: Date, bookingId?: string) {
    setInitialReservationData({ vehicleId, pickupDate: date, bookingId })
    setActiveTab('reservations')
  }

  function handleCarWashCalendarBooking(date: string, time: string) {
    setInitialCarWashData({ appointmentDate: date, appointmentTime: time })
    setActiveTab('carwash')
  }

  // Lock body scroll when mobile menu is open
  useEffect(() => {
    if (sidebarOpen) {
      document.body.style.overflow = 'hidden'
    } else {
      document.body.style.overflow = ''
    }
    return () => { document.body.style.overflow = '' }
  }, [sidebarOpen])

  useEffect(() => {
    const handleOpenBookingForm = (event: CustomEvent) => {
      const { vehicleId, date, bookingId } = event.detail
      handleCalendarBooking(vehicleId, date, bookingId)
    }

    window.addEventListener('openBookingForm', handleOpenBookingForm as EventListener)
    return () => {
      window.removeEventListener('openBookingForm', handleOpenBookingForm as EventListener)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])


  // Section structure. Each section's first tab is the default landing page
  // when the user clicks the section in the sidebar. Sub-tabs render as a
  // horizontal pill bar at the top of the content area.
  // `subView` (optional) lets a sub-tab redirect to the same admin tab as
  // another entry but switch an internal sub-view (used to expose
  // RentalTabs' Noleggio / Preventivi as separate section sub-tabs).
  // permKey overrides the default permission check (which uses `tab`).
  // Used when two sub-tabs share the same TabType but need separate access
  // grants — e.g. Preventivi vs Prenotazioni both target tab='reservations'.
  // soloTecnici: visibile solo a direzione/developer (DR7 A.I System Control).
  // Il permesso per tab non basta: e' un'area tecnica, non operativa.
  type SubTab = { tab: TabType; label: string; titleLabel?: string; superadminOnly?: boolean; soloTecnici?: boolean; subView?: 'bookings' | 'preventivi' | 'uscite'; permKey?: string }
  const [rentalSubView, setRentalSubView] = useState<'bookings' | 'preventivi' | 'uscite'>('bookings')
  const SECTIONS: { name: string; tabs: SubTab[] }[] = [
    { name: 'Noleggio Terra', tabs: [
      { tab: 'reservations', label: 'Prenotazioni', subView: 'bookings' },
      { tab: 'reservations', label: 'Preventivi', subView: 'preventivi', permKey: 'reservations-preventivi' },
      { tab: 'reservations', label: 'Uscite Straordinarie', subView: 'uscite' },
      { tab: 'calendar', label: 'Calendario' },
      { tab: 'contratto', label: 'Contratti' },
      { tab: 'gestione-danni', label: 'Danni & Penali' },
      { tab: 'cargos', label: 'Cargos' },
      // 2026-06-10: sezione "Flotta" spostata DENTRO Noleggio.
      { tab: 'vehicles', label: 'Veicoli' },
      // 2026-08-24 (direzione): "Magazzino" tolto da Noleggio Terra — tutto
      // vive in Magazzino > Magazzino Generale. La tab `magazzino` resta
      // registrata: e' ancora nelle barre di Mare/Aria/Soggiorni/Lavaggio.
      { tab: 'gps-keyless', label: 'GPS Flotta' },
      { tab: 'terra-tours', label: 'Tour' },
    ] },
    // 2026-08-14: ordine UNICO per tutti i business, come Noleggio Terra:
    // Prenotazioni, Preventivi, Uscite Straordinarie, Calendario, Contratti,
    // Danni & Penali, Multe, Veicoli (catalogo), Magazzino, GPS Flotta, Tour.
    // Cargos resta SOLO su Terra. Movimenti (solo Aria) chiude la lista.
    { name: 'Noleggio Mare', tabs: [
      { tab: 'mare-bookings', label: 'Prenotazioni' },
      { tab: 'mare-preventivi', label: 'Preventivi' },
      // Come su Terra (dove le uscite viaggiano col permesso 'reservations'),
      // il diritto segue le Prenotazioni del business: chi gestisce il Mare
      // gestisce le sue uscite, senza un permesso nuovo da spuntare.
      { tab: 'mare-uscite', label: 'Uscite Straordinarie', permKey: 'mare-bookings' },
      { tab: 'mare-calendar', label: 'Calendario' },
      { tab: 'mare-contratti', label: 'Contratti' },
      { tab: 'mare-danni', label: 'Danni & Penali', permKey: 'gestione-danni' },
      { tab: 'mare-catalog', label: 'Barche' },
      // 2026-08-24 (direzione): "Magazzino" tolto anche da Noleggio Mare —
      // tutto vive in Magazzino > Magazzino Generale, come gia' fatto su Terra.
      { tab: 'mare-gps', label: 'GPS Flotta', permKey: 'gps-keyless' },
      { tab: 'mare-tours', label: 'Tour' },
    ] },
    { name: 'Noleggio Aria', tabs: [
      { tab: 'aria-bookings', label: 'Prenotazioni' },
      { tab: 'aria-preventivi', label: 'Preventivi' },
      { tab: 'aria-uscite', label: 'Uscite Straordinarie', permKey: 'aria-bookings' },
      { tab: 'aria-calendar', label: 'Calendario' },
      { tab: 'aria-contratti', label: 'Contratti' },
      { tab: 'aria-danni', label: 'Danni & Penali', permKey: 'gestione-danni' },
      { tab: 'aria-catalog', label: 'Elicotteri' },
      { tab: 'aria-gps', label: 'GPS Flotta', permKey: 'gps-keyless' },
      { tab: 'aria-tours', label: 'Tour' },
      { tab: 'aria-movimenti', label: 'Movimenti' },
    ] },
    { name: 'Soggiorni & Ospitalità', tabs: [
      { tab: 'stay-bookings', label: 'Prenotazioni' },
      { tab: 'stay-preventivi', label: 'Preventivi' },
      { tab: 'stay-uscite', label: 'Uscite Straordinarie', permKey: 'stay-bookings' },
      { tab: 'stay-calendar', label: 'Calendario' },
      { tab: 'stay-contratti', label: 'Contratti' },
      { tab: 'stay-danni', label: 'Danni & Penali', permKey: 'gestione-danni' },
      { tab: 'stay-catalog', label: 'Alloggi' },
      { tab: 'stay-gps', label: 'GPS Flotta', permKey: 'gps-keyless' },
      { tab: 'stay-tours', label: 'Tour' },
    ] },
    // 2026-08-14 (richiesta direzione): stesso schema degli altri business.
    // Il Catalogo Prime Wash era gia' implementato ma non raggiungibile dal
    // menu; Magazzino e Uscite Straordinarie completano la sezione.
    { name: 'Lavaggio & Meccanica', tabs: [
      { tab: 'carwash', label: 'Prenotazioni' },
      { tab: 'lavaggio-preventivi', label: 'Preventivi', permKey: 'carwash' },
      // Le uscite del lavaggio viaggiano col permesso delle sue Prenotazioni,
      // come su Terra e sugli altri business.
      { tab: 'lavaggio-uscite', label: 'Uscite Straordinarie', permKey: 'carwash' },
      { tab: 'carwash-calendar', label: 'Calendario' },
      // 28/08/2026 (direzione): i ricambi per singolo veicolo (olio, pastiglie,
      // sensori) stanno DENTRO il Catalogo, come terza scheda accanto a
      // LAVAGGIO e MECCANICA: chi li ordina e li monta e' l'officina e li cerca
      // dove ci sono i suoi servizi. Niente voce doppia in barra laterale — una
      // tab in due posti fa rimbalzare la sidebar (vedi Magazzino/Terra).
      // Scheda diversa dal magazzino a scorte, che resta in "Magazzino Lavaggio
      // e Meccanica".
      { tab: 'carwash-catalog', label: 'Catalogo' },
    ] },
    { name: 'Clienti', tabs: [
      { tab: 'customers', label: 'Lead' },
      { tab: 'customer-wallet', label: 'Credit Wallet' },
      { tab: 'site-users', label: 'Iscritti al Sito' },
    ] },
    { name: 'Marketing', tabs: [
      { tab: 'birthdays', label: 'Compleanni' },
      { tab: 'reviews', label: 'Recensioni' },
      { tab: 'marketing-pro', label: 'Messaggi di Sistema Pro' },
      { tab: 'campagna-marketing', label: 'Campagna Marketing' },
      { tab: 'codice-sconto', label: 'Codice Sconto' },
      // 15/09/2026 (direzione): le prevendite stanno accanto al Codice Sconto,
      // dentro Marketing. Sono la stessa leva commerciale: si vende un
      // vantaggio prima del noleggio. Una voce sola: Catalogo, Vendute e Popup
      // Sito si scambiano dentro la pagina, cosi' il menu non si allunga e la
      // stessa tab non compare in due sezioni.
      { tab: 'prevendite', label: 'Prevendita e Promozioni' },
      // 16/09/2026 (direzione): caricare credito a UNA persona resta nella sua
      // scheda (Clienti > Credit Wallet). Farlo a MOLTE e' marketing: una
      // promozione, un omaggio a chi non prenota da mesi, un buono lavaggio.
      { tab: 'marketing-wallet', label: 'Wallet' },
    ] },
    { name: 'Report', tabs: [
      // Un business per voce, nome corto: la sezione Report elenca i business
      // prima dei report trasversali (Clienti, Autisti, ...).
      { tab: 'report-noleggio', label: 'Terra' },
      { tab: 'report-mare', label: 'Mare' },
      { tab: 'report-aria', label: 'Aria' },
      { tab: 'report-stay', label: 'Soggiorni' },
      { tab: 'report-lavaggio', label: 'Lavaggio' },
      { tab: 'report-clienti', label: 'Clienti' },
      { tab: 'report-autisti', label: 'Autisti' },
      { tab: 'report-penali-danni', label: 'Penali & Danni' },
      { tab: 'report-preventivi', label: 'Preventivi' },
      { tab: 'report-investitori', label: 'Investitori', permKey: 'investitori' },
      { tab: 'report-traffic', label: 'Rendimento Sito' },
      { tab: 'report-gmb', label: 'Rendimento Google My Business' },
      // 2026-05-18: 'rilevazione-orari' rimossa dal menu — adesso e' una
      // sub-view dentro Operatori (Dashboard / Rilevazione / Contratti / Audit).
      { tab: 'dashboard-kpi', label: 'Dashboard' },
      // 2026-07-20: Referral spostato da Marketing a Report, in FONDO alla lista.
      { tab: 'referral', label: 'Referral' },
    ] },
    // 2026-08-24 (direzione): "Magazzino organizzato in categorie". Il modulo
    // resta UNO — stesse categorie articolo, stesse soglie, stesso riordino —
    // ma ogni articolo appartiene a un business (`inv_articoli.business`) e
    // ogni voce qui sotto mostra SOLO il suo. Il Magazzino Generale e' il
    // magazzino dell'azienda e l'unico posto da cui si vede l'insieme.
    // Le voci "Magazzino" che stavano nelle barre dei singoli business sono
    // sparite: aprivano la stessa scheda per tutti, coi ricambi della flotta
    // Terra anche dentro Mare, Aria e Lavaggio.
    { name: 'Magazzino', tabs: [
      { tab: 'magazzino-generale', label: 'Magazzino Generale' },
      { tab: 'magazzino-terra', label: 'Magazzino Terra' },
      { tab: 'magazzino-mare', label: 'Magazzino Mare' },
      { tab: 'magazzino-aria', label: 'Magazzino Aria' },
      { tab: 'magazzino-stay', label: 'Magazzino Soggiorni' },
      { tab: 'magazzino-lavaggio', label: 'Magazzino Lavaggio e Meccanica' },
    ] },
    // 2026-06-02: sezione Comunicazione rimossa — tutti i sub-tab erano
    // PlaceholderTab vuoti. Se mai serviranno (E-mail, PEC, WhatsApp, SMS,
    // Chiamate, Chat GPT, Aruba) si reintroducono qui.
    { name: 'Amministrazione', tabs: [
      { tab: 'unpaid', label: 'In attesa di pagamento' },
      // 15/12/2026 (direzione): tutte le rate di tutti i clienti. Stessa spunta di In attesa di pagamento.
      { tab: 'rate', label: 'Pagamenti a rate' },
      // 24/08 (direzione): le Multe stanno in Amministrazione con UNA voce
      // sola; i business sono sotto-schede dentro la tab, altrimenti cinque
      // righe di menu seppelliscono "In attesa di pagamento".
      { tab: 'gestione-multe', label: 'Multe' },
      { tab: 'cauzioni', label: 'Cauzioni' },
      { tab: 'scadenze', label: 'Scadenze' },
      { tab: 'fattura', label: 'Fattura' },
      { tab: 'operatori', label: 'Operatori' },
      { tab: 'immondizia', label: 'Immondizia' },
      { tab: 'ticket', label: 'Ticket' },
      { tab: 'fornitori', label: 'Fornitori' },
      { tab: 'investitori', label: 'Investitori' },
      { tab: 'nexi', label: 'Nexi' },
      // 05/10/2026 (direzione): Gestione OTP spostata in Centralina Pro > Gestione OTP.
      { tab: 'verifica-documenti', label: 'Verifica Documenti' },
    ] },
    { name: 'Centralina Pro', tabs: [
      { tab: 'centralina-pro', label: 'Centralina Pro' },
      { tab: 'interruttori', label: 'Interruttori ON/OFF' },
      // 25/09/2026 (direzione): la voce "Sito" e' uscita dal menu, i testi del
      // sito si aprono da Centralina Pro > Sito.
      // 28/09/2026: Website Builder tolto, il sito si gestisce tutto da Sito.
    ] },
    // DR7 A.I System Control (31/08/2026): centro tecnico della piattaforma.
    // Non e' una tab operativa: la vedono solo direzione e developer.
    { name: 'System Control', tabs: [
      { tab: 'system-control', label: 'DR7 A.I System Control', soloTecnici: true },
    ] },
    { name: 'DR7 Trust', tabs: [
      { tab: 'trustera', label: 'DR7 Trust' },
    ] },
    { name: 'DR7 Emtn', tabs: [
      { tab: 'emtn', label: 'DR7 Emtn' },
    ] },
  ]
  const sectionForActiveTab = SECTIONS.find(s => s.tabs.some(t => t.tab === activeTab)) || null
  const isSectionActive = (sectionName: string) => sectionForActiveTab?.name === sectionName

  // Sidebar grouping: maps each section to a top-level group (CORE BUSINESS,
  // GESTIONE, SISTEMI) + an icon. Missing entries default to 'sistemi' and
  // render with a generic dot icon.
  const SECTION_META: Record<string, { group: 'core' | 'gestione' | 'sistemi'; icon: React.ReactNode }> = {
    'Noleggio Terra':  { group: 'core', icon: <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.7} d="M3 13l1-3a4 4 0 014-3h8a4 4 0 014 3l1 3v5a1 1 0 01-1 1h-2a1 1 0 01-1-1v-1H7v1a1 1 0 01-1 1H4a1 1 0 01-1-1v-5z"/> },
    'Noleggio Mare':   { group: 'core', icon: <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.7} d="M4 17l1-4h14l1 4M5 13l7-9 7 9M12 4v9"/> },
    'Noleggio Aria':   { group: 'core', icon: <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.7} d="M3 5h18M12 5v3M7 11h8a3 3 0 013 3v2H6a2 2 0 01-2-2v-1a2 2 0 012-2zm9 7l3 3"/> },
    'Soggiorni & Ospitalità': { group: 'core', icon: <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.7} d="M3 11l9-7 9 7M5 9.5V20a1 1 0 001 1h3v-6h6v6h3a1 1 0 001-1V9.5"/> },
    'Lavaggio & Meccanica': { group: 'core', icon: <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.7} d="M12 2v6m0 0l-3-3m3 3l3-3M5 12a7 7 0 1014 0c0-3-2-5-7-10-5 5-7 7-7 10z"/> },
    'Clienti':         { group: 'gestione', icon: <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.7} d="M17 20h5v-2a4 4 0 00-3-3.87M9 20H4v-2a4 4 0 013-3.87m6-5.13a4 4 0 11-8 0 4 4 0 018 0zm6 4a3 3 0 11-6 0 3 3 0 016 0z"/> },
    'Marketing':       { group: 'gestione', icon: <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.7} d="M11 5.882V19.24a1.76 1.76 0 01-3.417.592l-2.147-6.15M18 13a3 3 0 100-6M5.436 13.683A4.001 4.001 0 017 6h1.832c4.1 0 7.625-1.234 9.168-3v14c-1.543-1.766-5.067-3-9.168-3H7a3.988 3.988 0 01-1.564-.317z"/> },
    'Report':          { group: 'gestione', icon: <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.7} d="M9 19v-6a2 2 0 00-2-2H5a2 2 0 00-2 2v6a2 2 0 002 2h2a2 2 0 002-2zm0 0V9a2 2 0 012-2h2a2 2 0 012 2v10m-6 0a2 2 0 002 2h2a2 2 0 002-2m0 0V5a2 2 0 012-2h2a2 2 0 012 2v14a2 2 0 01-2 2h-2a2 2 0 01-2-2z"/> },
    'Magazzino':       { group: 'gestione', icon: <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.7} d="M20 7l-8-4-8 4m16 0l-8 4m8-4v10l-8 4m0-10L4 7m8 4v10M4 7v10l8 4"/> },
    'Amministrazione':{ group: 'sistemi', icon: <><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.7} d="M10.325 4.317c.426-1.756 2.924-1.756 3.35 0a1.724 1.724 0 002.573 1.066c1.543-.94 3.31.826 2.37 2.37a1.724 1.724 0 001.066 2.572c1.756.426 1.756 2.924 0 3.35a1.724 1.724 0 00-1.066 2.573c.94 1.543-.826 3.31-2.37 2.37a1.724 1.724 0 00-2.572 1.065c-.426 1.756-2.924 1.756-3.35 0a1.724 1.724 0 00-2.573-1.066c-1.543.94-3.31-.826-2.37-2.37a1.724 1.724 0 00-1.065-2.572c-1.756-.426-1.756-2.924 0-3.35a1.724 1.724 0 001.066-2.573c-.94-1.543.826-3.31 2.37-2.37.996.608 2.296.07 2.572-1.065z"/><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.7} d="M15 12a3 3 0 11-6 0 3 3 0 016 0z"/></> },
    'Centralina Pro':  { group: 'sistemi', icon: <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.7} d="M13 10V3L4 14h7v7l9-11h-7z"/> },
    'System Control':  { group: 'sistemi', icon: <><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.7} d="M9 3v2m6-2v2M9 19v2m6-2v2M3 9h2m-2 6h2m14-6h2m-2 6h2"/><rect x="7" y="7" width="10" height="10" rx="2" strokeWidth={1.7}/></> },
    'DR7 Trust':       { group: 'sistemi', icon: <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.7} d="M9 12l2 2 4-4m5.618-4.016A11.955 11.955 0 0112 2.944a11.955 11.955 0 01-8.618 3.04A12.02 12.02 0 003 9c0 5.591 3.824 10.29 9 11.622 5.176-1.332 9-6.03 9-11.622 0-1.042-.133-2.052-.382-3.016z"/> },
    'DR7 Emtn':        { group: 'sistemi', icon: <><circle cx="12" cy="12" r="9" strokeWidth={1.7}/><path strokeWidth={1.7} d="M3 12h18M12 3a15 15 0 010 18M12 3a15 15 0 000 18"/></> },
    'Sito':            { group: 'sistemi', icon: <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.7} d="M21 13.255A23.931 23.931 0 0112 15c-3.183 0-6.22-.62-9-1.745M16 6V4a2 2 0 00-2-2h-4a2 2 0 00-2 2v2m4 6h.01M5 20h14a2 2 0 002-2V8a2 2 0 00-2-2H5a2 2 0 00-2 2v10a2 2 0 002 2z"/> },
  }
  const GROUP_LABELS: Record<'core' | 'gestione' | 'sistemi', string> = {
    core: 'CORE BUSINESS',
    gestione: 'GESTIONE',
    sistemi: 'SISTEMI',
  }

  // Per i collaboratori la sidebar non serve: tutte le tab accessibili
  // (potenzialmente sparpagliate fra sezioni — es. Preventivi + Calendario
  // sotto Noleggio + Centralina Pro readonly) le mostriamo come barra
  // piatta in alto. Tutti gli operatori standard mantengono sidebar +
  // sezioni come prima.
  const visibleSectionCount = SECTIONS.filter(s =>
    s.tabs.some(t => hasPermission(t.permKey || t.tab) && (!t.superadminOnly || adminRole === 'superadmin') && (!t.soloTecnici || hasRole('direzione') || hasRole('developer')))
  ).length
  const hideSidebar = visibleSectionCount <= 1 || isCollaboratore
  // Lista piatta di tutte le tab accessibili (per collaboratori). Tiene il
  // primo entry per ogni (tab + permKey) cosi' Preventivi sotto Noleggio
  // e Centralina Pro readonly compaiono nello stesso bar. Label di
  // 'centralina-pro' viene sovrascritta a "Cauzioni" se l'utente ha
  // solo `view-cauzioni-readonly` (e quindi vedra' SOLO Cauzioni dentro
  // Centralina Pro), per evitare confusione nel bar in alto.
  const hasCauzioniReadOnly = permissions.includes('view-cauzioni-readonly')
  const collaboratoreFlatTabs = SECTIONS.flatMap(s => s.tabs)
    .filter(t => hasPermission(t.permKey || t.tab) && (!t.superadminOnly || adminRole === 'superadmin') && (!t.soloTecnici || hasRole('direzione') || hasRole('developer')))
    .map(t => (t.tab === 'centralina-pro' && hasCauzioniReadOnly) ? { ...t, label: 'Cauzioni' } : t)

  // Mobile tab labels
  const tabLabels: Record<string, string> = {
    'reservations': 'Prenotazioni Noleggio',
    'report-preventivi': 'Report Preventivi',
    'calendar': 'Calendario Noleggio',
    'cauzioni': 'Cauzioni',
    'contratto': 'Contratti',
    'gestione-danni': 'Gestione Danni & Penali',
    'gestione-multe': 'Gestione Multe',
    'multe-terra': 'Multe Noleggio Terra',
    'multe-lavaggio': 'Multe Lavaggio e Meccanica',
    'cargos': 'Cargos',
    'trustera': 'DR7 Trust',
    'mare-bookings': 'Prenotazioni Noleggio Mare',
    'mare-calendar': 'Calendario Noleggio Mare',
    'mare-catalog': 'Catalogo Noleggio Mare',
    'mare-tours': 'Tour & Posti Noleggio Mare',
    'mare-preventivi': 'Preventivi Noleggio Mare',
    'mare-contratti': 'Contratti Noleggio Mare',
    'mare-uscite': 'Uscite Straordinarie Noleggio Mare',
    'aria-uscite': 'Uscite Straordinarie Noleggio Aria',
    'stay-uscite': 'Uscite Straordinarie Soggiorni & Ospitalità',
    'lavaggio-uscite': 'Uscite Straordinarie Lavaggio & Meccanica',
    'lavaggio-preventivi': 'Preventivi Lavaggio & Meccanica',
    'aria-contratti': 'Contratti Noleggio Aria',
    'stay-contratti': 'Contratti Soggiorni & Ospitalità',
    'aria-bookings': 'Prenotazioni Noleggio Aria',
    'aria-calendar': 'Calendario Noleggio Aria',
    'aria-catalog': 'Catalogo Noleggio Aria',
    'aria-tours': 'Tour & Posti Noleggio Aria',
    'aria-preventivi': 'Preventivi Noleggio Aria',
    'stay-bookings': 'Prenotazioni Soggiorni & Ospitalità',
    'stay-calendar': 'Calendario Soggiorni & Ospitalità',
    'stay-catalog': 'Catalogo Soggiorni & Ospitalità',
    'stay-tours': 'Tour & Posti Soggiorni & Ospitalità',
    'stay-preventivi': 'Preventivi Soggiorni & Ospitalità',
    'emtn': 'DR7 Emtn',
    'gestione-otp': 'Gestione OTP',
    'interruttori': 'Interruttori ON/OFF',
    'system-control': 'DR7 A.I System Control',
    'acconti': 'Acconti Giornalieri',
    'investitori': 'Investitori',
    'verifica-documenti': 'Verifica Documenti',
    'fornitori': 'Fornitori',
    'carwash': 'Prenotazioni Lavaggio',
    'carwash-calendar': 'Calendario Lavaggio & Meccanica',
    'carwash-catalog': 'Catalogo Lavaggio & Meccanica',
    'vehicles': 'Veicoli',
    'terra-catalog': 'Catalogo Noleggio Terra',
    'terra-tours': 'Tour Noleggio Terra',
    'mare-danni': 'Danni & Penali Noleggio Mare',
    'mare-multe': 'Multe Noleggio Mare',
    'mare-gps': 'GPS Noleggio Mare',
    'aria-danni': 'Danni & Penali Noleggio Aria',
    'aria-multe': 'Multe Noleggio Aria',
    'aria-gps': 'GPS Noleggio Aria',
    'stay-danni': 'Danni & Penali Soggiorni',
    'stay-multe': 'Multe Soggiorni',
    'stay-gps': 'GPS Soggiorni',
    'magazzino-generale': 'Magazzino Generale',
    'magazzino-terra': 'Magazzino Noleggio Terra',
    'magazzino-mare': 'Magazzino Noleggio Mare',
    'magazzino-aria': 'Magazzino Noleggio Aria',
    'magazzino-stay': 'Magazzino Soggiorni & Ospitalità',
    'magazzino-lavaggio': 'Magazzino Lavaggio & Meccanica',
    'magazzino': 'Ricambi per Veicolo',
    'gps-keyless': 'GPS Flotta',
    'unpaid': 'In attesa di pagamento',
    'rate': 'Pagamenti a rate',
    'customers': 'Lead',
    'birthdays': 'Compleanni',
    'reviews': 'Recensioni',
    'marketing-pro': 'Messaggi di Sistema Pro',
    'campagna-marketing': 'Campagna Marketing',
    'social-links': 'Social Links',
    'referral': 'Referral',
    'codice-sconto': 'Codice Sconto',
    'prevendite': 'Prevendita e Promozioni',
    'marketing-wallet': 'Ricarica Wallet',
    'prevendite-vendute': 'Prevendite Vendute',
    'prevendite-popup': 'Popup Prevendite',
    'nexi': 'Nexi',
    'report-noleggio': 'Report Noleggio Terra',
    'report-mare': 'Report Noleggio Mare',
    'report-aria': 'Report Noleggio Aria',
    'report-stay': 'Report Soggiorni & Ospitalità',
    'report-lavaggio': 'Report Lavaggio',
    'report-clienti': 'Report Clienti',
    'report-autisti': 'Report Autisti',
    'report-traffic': 'Rendimento Sito',
    'report-gmb': 'Rendimento Google My Business',
    'report-penali-danni': 'Report Penali & Danni',
    'report-investitori': 'Report Investitori',
    'customer-wallet': 'Credit Wallet',
    'site-users': 'Iscritti al Sito',
    'reports': 'Report',
    'scadenze': 'Scadenze',
    'fattura': 'Fattura',
    'operatori': 'Operatori',
    'rilevazione-orari': 'Rilevazione Orari',
    'dashboard-kpi': 'Dashboard',
    'sito': 'Sito',
  }

  return (
    <div className="min-h-screen flex bg-theme-bg-secondary fondo-marmo">
      {/* Sidebar Overlay */}
      {sidebarOpen && (
        <div className="fixed inset-0 bg-black/40 z-[60]" onClick={() => setSidebarOpen(false)} />
      )}

      {/* Sidebar — width tightened on phone, safe-area-aware top/bottom so
          notch + home indicator don't eat the close button or bottom
          action row. */}
      <aside
        className={`fixed left-3 z-[70] w-[72vw] max-w-[244px] bg-theme-bg-primary menu-marmo flex flex-col rounded-3xl shadow-2xl shadow-black/40 overflow-hidden transition-transform duration-300 ${sidebarOpen ? 'translate-x-0' : '-translate-x-[110%]'}`}
        style={{
          top: 'max(0.75rem, env(safe-area-inset-top))',
          maxHeight: 'calc(100vh - max(1.5rem, env(safe-area-inset-top) + env(safe-area-inset-bottom)))',
        }}
      >
        {/* Logo + Close.
            The logo (2048×632, ratio ≈ 3.24:1) must NEVER be compressed
            horizontally. object-contain + matched max-width/max-height
            lets the browser preserve aspect ratio inside the sidebar's
            narrow ~140px inner panel without flex shrinking it. */}
        {/* Logo trasparente come la pagina di login: il PNG (dr7-logo.png,
            sfondo trasparente) si appoggia direttamente sul tema corrente
            (bg-theme-bg-primary) — nero+glow ciano su tema chiaro, neon
            ciano su tema scuro. Niente piu' rettangolo nero. La X close usa
            colori theme-aware perche' ora sta sopra allo sfondo del tema. */}
        <div className="relative px-3 py-3 flex items-center justify-center">
          <img
            src={risorsa("dr7-logo.png")}
            alt="DR7 A.I."
            className="max-h-10 max-w-[120px] w-auto h-auto object-contain"
          />
          <button
            onClick={() => setSidebarOpen(false)}
            className="absolute right-1 top-1/2 -translate-y-1/2 text-theme-text-muted hover:text-theme-text-primary min-h-[36px] min-w-[36px] flex items-center justify-center rounded-lg"
          >
            <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
            </svg>
          </button>
        </div>

        {/* Navigation — one entry per section. Click switches activeTab to
            the first sub-tab of that section. The in-page horizontal tab
            bar (rendered above the content) lets the user pick a sub-tab.
            Spacing: flex-col + justify-evenly distribuisce le sezioni in
            modo uniforme su tutta l'altezza disponibile, eliminando il
            grosso vuoto sotto l'ultima voce. */}
        <nav className="flex flex-col gap-2.5 py-2.5 px-2 overflow-y-auto scrollbar-thin min-h-0">
          {(['core', 'gestione', 'sistemi'] as const).map(grp => {
            const groupSections = SECTIONS.filter(s => (SECTION_META[s.name]?.group || 'sistemi') === grp)
            const renderable = groupSections
              .map(section => {
                const visibleTabs = section.tabs.filter(t => hasPermission(t.permKey || t.tab) && (!t.superadminOnly || adminRole === 'superadmin') && (!t.soloTecnici || hasRole('direzione') || hasRole('developer')))
                return visibleTabs.length > 0 ? { section, visibleTabs } : null
              })
              .filter((x): x is { section: typeof groupSections[number]; visibleTabs: typeof groupSections[number]['tabs'] } => x !== null)
            if (renderable.length === 0) return null
            return (
              <div key={grp} className="space-y-0.5">
                <div className="px-2.5 pb-1 text-[9px] font-bold uppercase tracking-[0.16em] text-theme-text-muted/70">{GROUP_LABELS[grp]}</div>
                {renderable.map(({ section, visibleTabs }) => {
                  const firstVisible = visibleTabs[0]
                  const firstTab = firstVisible.tab
                  const sectionActive = isSectionActive(section.name)
                  const meta = SECTION_META[section.name]
                  const badge = section.name === 'Marketing' ? birthdayCount
                              : section.name === 'Amministrazione' ? scartataCount : 0
                  return (
                    <button
                      key={section.name}
                      onPointerEnter={() => precaricaTab(firstTab)}
                      onFocus={() => precaricaTab(firstTab)}
                      onClick={() => {
                        if (!sectionActive) {
                          setActiveTab(firstTab)
                          if (firstVisible.subView) setRentalSubView(firstVisible.subView)
                        }
                        setSidebarOpen(false)
                      }}
                      className={`w-full flex items-center gap-2.5 px-2.5 py-2 rounded-lg text-[12.5px] font-semibold transition-all ${
                        sectionActive
                          ? 'bg-cyan-500/10 text-cyan-300 ring-1 ring-cyan-500/40 shadow-[0_0_20px_-8px_rgba(34,211,238,0.4)]'
                          : 'text-theme-text-secondary hover:text-theme-text-primary hover:bg-theme-bg-hover'
                      }`}
                    >
                      {meta?.icon && (
                        <svg className="w-4 h-4 shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">{meta.icon}</svg>
                      )}
                      <span className="flex-1 text-left truncate">{section.name}</span>
                      {badge > 0 && (
                        <span
                          className={`text-[9px] font-bold px-1.5 py-0.5 rounded-full shrink-0 ${
                            section.name === 'Amministrazione' ? 'bg-rose-500/20 text-rose-300' : 'bg-cyan-500/20 text-cyan-300'
                          }`}
                          title={section.name === 'Amministrazione' ? `${scartataCount} fattur${scartataCount === 1 ? 'a scartata' : 'e scartate'} dal SDI` : undefined}
                        >
                          {badge}
                        </span>
                      )}
                    </button>
                  )
                })}
              </div>
            )
          })}
        </nav>

        {/* 2026-08-18 (richiesta direzione): tolto anche il bottone "Attiva
            Allarmi" dal fondo della sidebar. L'audio degli allarmi si abilita
            da Centralina Pro > Allarmi, che ha il suo comando (onEnableAudio):
            qui era solo una scorciatoia in piu' su uno spazio gia' affollato.
            Con la scheda utente rimossa poco fa, la sidebar resta la sola
            navigazione. */}
      </aside>

      {/* Main Content */}
      <div className="flex-1 flex flex-col min-h-screen w-full max-w-full">
        {/* Top Bar — segue il tema (light = white bg + dark text,
            dark = black bg + light text). Le classi text-white/border-white
            erano hardcoded per dark; ora usano i token tema-aware. */}
        {/* 2026-08-25: l'header era z-[60], quindi passava SOPRA i modal del
            gestionale (62 overlay stanno a z-50) e ne tagliava la testata: nel
            profilo operatore spariva il nome, nelle schede piene la prima riga.
            Ora sta a z-40 — sopra il contenuto della pagina, sotto i modal. La
            sidebar (z-[70]) e il suo velo (z-[60]) restano sopra l'header, che
            e' giusto: quando si apre il menu laterale deve coprire anche la
            barra. */}
        <header className="bg-theme-bg-primary border-b border-theme-border px-3 sm:px-8 py-3 sm:py-4 flex flex-wrap justify-between items-center gap-y-2 gap-x-3 sticky top-0 z-40" style={{ paddingTop: 'max(0.75rem, env(safe-area-inset-top))' }}>
          <div className="flex items-center gap-3">
            {!hideSidebar && (
            <button
              onClick={() => setSidebarOpen(true)}
              className="text-theme-text-primary p-2 min-h-[44px] min-w-[44px] flex-shrink-0 flex items-center justify-center hover:bg-theme-bg-hover rounded-lg transition-colors"
              aria-label="Toggle menu"
            >
              <svg className="w-6 h-6" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 6h16M4 12h16M4 18h16" />
              </svg>
            </button>
            )}
            {(tabHistory.length > 0 || sottoPagina) && (
              <button
                onClick={goBack}
                className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-lg hover:bg-theme-bg-hover transition-colors text-theme-text-secondary hover:text-theme-text-primary flex-shrink-0"
                aria-label="Indietro"
              >
                <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 19l-7-7 7-7" />
                </svg>
              </button>
            )}
            <h2 className="text-lg sm:text-xl font-bold text-theme-text-primary truncate">
              {(() => {
                if (!sectionForActiveTab) return tabLabels[activeTab] || activeTab
                // Match by tab AND subView when multiple entries point at the same tab.
                // Filter out sub-tab entries the current user can't access so a
                // limited user (e.g. only reservations-preventivi) never sees
                // "Prenotazioni Noleggio" in the page title when they're
                // actually looking at Preventivi.
                const accessibleSameTab = sectionForActiveTab.tabs
                  .filter(t => t.tab === activeTab)
                  .filter(t => hasPermission(t.permKey || t.tab))
                const subTab = accessibleSameTab.length > 1
                  ? accessibleSameTab.find(t => t.subView === rentalSubView) || accessibleSameTab[0]
                  : accessibleSameTab[0]
                if (subTab) {
                  // Prefer the explicit titleLabel (e.g. Noleggio's bookings
                  // sub-view shows "Noleggio" in the bar but "Prenotazioni"
                  // in the title), then fall back to the bar label. Avoid
                  // "Noleggio Noleggio" / "Gestione Flotta Flotta" by NOT
                  // appending the section name when the title already
                  // contains it (or vice versa).
                  const titleSub = subTab.titleLabel || subTab.label
                  const titleLower = titleSub.toLowerCase()
                  const sectionLower = sectionForActiveTab.name.toLowerCase()
                  if (titleLower === sectionLower
                      || titleLower.includes(sectionLower)
                      || sectionLower.includes(titleLower)) {
                    return titleSub
                  }
                  return `${titleSub} ${sectionForActiveTab.name}`
                }
                return tabLabels[activeTab] || activeTab
              })()}
            </h2>
          </div>
          <div className="flex items-center gap-3">
            <button
              onClick={() => setIsCalendarModalOpen(true)}
              title="Calendario Giornaliero"
              className="flex items-center gap-2 px-3 py-2 rounded-full bg-dr7-gold text-white text-[12px] font-semibold hover:bg-dr7-gold/90 active:scale-95 transition-all"
            >
              <svg className="w-4 h-4 flex-shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M8 7V3m8 4V3m-9 8h10M5 21h14a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2 2v12a2 2 0 002 2z" />
              </svg>
              <span className="hidden sm:inline">Calendario Giornaliero</span>
            </button>
            {!isCollaboratore && (
              <button
                onClick={() => setShowMyOrari(true)}
                title="I miei orari — timbra entrata, pause e uscita"
                className="flex items-center gap-2 px-4 py-2 rounded-full border border-dr7-gold/40 bg-dr7-gold/5 text-dr7-gold text-[13px] font-semibold hover:bg-dr7-gold/10 active:scale-95 transition-all"
              >
                <svg className="w-4 h-4 flex-shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <circle cx="12" cy="12" r="9" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" />
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 7v5l3 2" />
                </svg>
                <span className="hidden sm:inline">I miei orari</span>
              </button>
            )}
            {(adminRole === 'superadmin' || hasRole('direzione') || hasRole('developer')) && (
              <button
                onClick={() => impostaOscura(!oscurato)}
                title="Oscurare"
                aria-label="Oscurare"
                aria-pressed={oscurato}
                className={`flex items-center gap-2 px-4 py-2 rounded-full text-[13px] font-semibold active:scale-95 transition-all ${
                  oscurato
                    ? 'bg-dr7-gold text-white hover:bg-dr7-gold/90'
                    : 'border border-dr7-gold/40 bg-dr7-gold/5 text-dr7-gold hover:bg-dr7-gold/10'
                }`}
              >
                <svg className="w-4 h-4 flex-shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={2}>
                  <path strokeLinecap="round" strokeLinejoin="round" d="M3 3l18 18" />
                  <path strokeLinecap="round" strokeLinejoin="round" d="M10.6 10.6a2 2 0 002.8 2.8" />
                  <path strokeLinecap="round" strokeLinejoin="round" d="M6.5 6.6C4.6 7.9 3.1 9.8 2.5 12c1.6 4 5.3 6.5 9.5 6.5 1.6 0 3.2-.4 4.6-1.1M9.9 5.7A9.9 9.9 0 0112 5.5c4.2 0 7.9 2.5 9.5 6.5-.5 1.3-1.3 2.5-2.3 3.5" />
                </svg>
                <span className="hidden sm:inline">Oscurare</span>
              </button>
            )}
            <button
              onClick={toggleTheme}
              title={theme === 'dark' ? 'Passa al tema chiaro' : 'Passa al tema scuro'}
              aria-label="Cambia tema"
              className="min-h-[40px] min-w-[40px] flex items-center justify-center rounded-full border border-theme-border hover:border-dr7-gold text-theme-text-secondary hover:text-dr7-gold transition-colors"
            >
              {theme === 'dark' ? (
                <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <circle cx="12" cy="12" r="4" strokeWidth={2} />
                  <path strokeLinecap="round" strokeWidth={2} d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M4.93 19.07l1.41-1.41M17.66 6.34l1.41-1.41" />
                </svg>
              ) : (
                <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z" />
                </svg>
              )}
            </button>
            {/* Palette picker — swap brand palette without changing dark/light mode */}
            <div className="relative">
              <button
                onClick={() => setPaletteMenuOpen(v => !v)}
                title="Cambia palette"
                aria-label="Cambia palette"
                className="min-h-[40px] min-w-[40px] flex items-center justify-center rounded-full border border-theme-border hover:border-dr7-gold text-theme-text-secondary hover:text-dr7-gold transition-colors"
              >
                <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={2}>
                  <circle cx="13.5" cy="6.5" r="2.5" />
                  <circle cx="17.5" cy="10.5" r="2.5" />
                  <circle cx="8.5" cy="7.5" r="2.5" />
                  <circle cx="6.5" cy="12.5" r="2.5" />
                  <path d="M12 22a10 10 0 1 1 .01-20 7.5 7.5 0 0 1 5.3 12.79l-1.55 1.55a2 2 0 0 0 0 2.83 2 2 0 0 1-1.41 3.41A10 10 0 0 1 12 22z" strokeLinecap="round" strokeLinejoin="round" />
                </svg>
              </button>
              {paletteMenuOpen && createPortal(
                <>
                  <div className="fixed inset-0 z-[9990] backdrop-blur-[2px]" onClick={() => setPaletteMenuOpen(false)} />
                  <div
                    className="fixed right-4 top-20 w-[340px] max-h-[85vh] overflow-y-auto rounded-2xl border border-theme-border bg-theme-bg-secondary z-[9991]"
                    style={{ boxShadow: '0 24px 60px -12px rgba(0,0,0,0.45), 0 0 0 1px rgba(255,255,255,0.04)' }}
                  >
                    <div className="sticky top-0 z-10 bg-theme-bg-secondary/95 backdrop-blur px-4 pt-4 pb-3 border-b border-theme-border">
                      <p className="text-[10px] uppercase tracking-[0.18em] text-theme-text-muted font-semibold">Theme</p>
                      <p className="text-sm text-theme-text-primary font-semibold mt-0.5">Premium Interface Modes</p>
                      <p className="text-[11px] text-theme-text-muted mt-0.5">Apple-style enterprise platform.</p>
                    </div>
                    <div className="p-3 space-y-2">
                      {PALETTES.map(p => {
                        const selected = palette === p.id
                        return (
                          <button
                            key={p.id}
                            onClick={() => { setPalette(p.id); setPaletteMenuOpen(false) }}
                            className={
                              'group relative w-full flex items-center gap-3 p-3 rounded-xl border text-left transition-all duration-300 ' +
                              (selected
                                ? 'border-dr7-gold/60 bg-theme-bg-hover shadow-[0_0_0_1px_var(--color-dr7-gold)] '
                                : 'border-theme-border hover:border-theme-border-light bg-theme-bg-primary hover:bg-theme-bg-hover')
                            }
                          >
                            <PalettePreview palette={p.id} />
                            <div className="flex-1 min-w-0">
                              <div className="flex items-center gap-2">
                                <span className={'text-sm font-semibold truncate ' + (selected ? 'text-theme-text-primary' : 'text-theme-text-primary')}>
                                  {p.label}
                                </span>
                                {selected && (
                                  <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full bg-dr7-gold/15 border border-dr7-gold/40">
                                    <svg className="w-2.5 h-2.5 text-dr7-gold" fill="none" stroke="currentColor" strokeWidth={3} viewBox="0 0 24 24">
                                      <path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" />
                                    </svg>
                                    <span className="text-[9px] uppercase tracking-wider text-dr7-gold font-semibold">Attivo</span>
                                  </span>
                                )}
                              </div>
                              <p className="text-[11px] text-theme-text-secondary truncate mt-0.5">{p.description}</p>
                              <p className="text-[10px] text-theme-text-muted truncate mt-0.5 italic">{p.inspiration}</p>
                            </div>
                          </button>
                        )
                      })}
                    </div>
                    <div className="sticky bottom-0 px-4 py-2.5 border-t border-theme-border bg-theme-bg-secondary/95 backdrop-blur">
                      <p className="text-[10px] text-theme-text-muted text-center">
                        Dark/Light mode si controlla con il pulsante luna/sole accanto.
                      </p>
                    </div>
                  </div>
                </>,
                document.body
              )}
            </div>
            <span className="text-sm text-theme-text-secondary hidden lg:block">
              {new Date().toLocaleDateString('it-IT', { day: 'numeric', month: 'long', year: 'numeric' })}
            </span>

            {/* Sede picker — visible solo per direzione con piu' sedi.
                Per operatori sede-bound mostra solo il nome sede come badge. */}
            <SedePicker />

            {/* Operator badge — current admin login. On mobile shows only the
                square avatar + chevron; on sm+ also name + role. Click toggles
                a dropdown with email + logout. */}
            <div className="relative">
              <button
                onClick={() => setUserMenuOpen(o => !o)}
                className="flex items-center gap-2 pl-1 pr-2 py-1 rounded-xl bg-theme-bg-tertiary border border-theme-border hover:border-dr7-gold transition-colors min-h-[40px]"
                aria-label="Operatore"
                title={adminEmail || 'Operatore'}
              >
                <div className="w-8 h-8 rounded-full overflow-hidden bg-dr7-gold/20 text-dr7-gold flex items-center justify-center text-xs font-bold border border-dr7-gold/30 shrink-0">
                  {avatarMostrato ? (
                    <img src={avatarMostrato} alt={adminName || 'Operatore'} className="w-full h-full object-cover" />
                  ) : (() => {
                    const src = adminName || adminEmail || ''
                    const parts = src.split(/[\s@.]+/).filter(Boolean)
                    return ((parts[0]?.[0] || '') + (parts[1]?.[0] || '')).toUpperCase() || '?'
                  })()}
                </div>
                <div className="hidden sm:flex flex-col items-start leading-tight pr-1">
                  <span className="text-[12px] font-bold text-theme-text-primary truncate max-w-[140px]">{adminName || (adminEmail || '').split('@')[0] || 'Operatore'}</span>
                  <span className="text-[10px] text-theme-text-muted truncate max-w-[140px]">{adminRole === 'superadmin' ? 'Super Admin' : 'Admin'}</span>
                </div>
                <svg className={`w-3.5 h-3.5 text-theme-text-muted shrink-0 transition-transform ${userMenuOpen ? 'rotate-180' : ''}`} fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={2}>
                  <path strokeLinecap="round" strokeLinejoin="round" d="M19 9l-7 7-7-7" />
                </svg>
              </button>

              {userMenuOpen && (
                <>
                  <div className="fixed inset-0 z-40" onClick={() => setUserMenuOpen(false)} />
                  {/* Dropdown — width capped to viewport so it never clips
                      off-screen on narrow phones. Touch targets >=44px. */}
                  <div className="absolute right-0 top-12 z-50 w-64 max-w-[calc(100vw-1rem)] bg-theme-bg-secondary border border-theme-border rounded-xl shadow-2xl py-2 text-sm overflow-hidden">
                    <div className="px-3 pb-2 border-b border-theme-border flex items-center gap-3">
                      {/* La foto si cambia da qui: un clic apre il file. */}
                      <button
                        type="button"
                        onClick={() => avatarInputRef.current?.click()}
                        disabled={avatarSaving}
                        title="Cambia foto profilo"
                        className="relative group w-11 h-11 rounded-full overflow-hidden bg-dr7-gold/20 text-dr7-gold flex items-center justify-center text-sm font-bold border border-dr7-gold/30 shrink-0 disabled:opacity-60"
                      >
                        {avatarMostrato ? (
                          <img src={avatarMostrato} alt={adminName || 'Operatore'} className="w-full h-full object-cover" />
                        ) : (() => {
                          const src = adminName || adminEmail || ''
                          const parts = src.split(/[\s@.]+/).filter(Boolean)
                          return ((parts[0]?.[0] || '') + (parts[1]?.[0] || '')).toUpperCase() || '?'
                        })()}
                        <span className="absolute inset-0 hidden group-hover:flex items-center justify-center bg-black/50 text-white text-[9px] font-semibold uppercase tracking-wide">
                          {avatarSaving ? '...' : 'Cambia'}
                        </span>
                      </button>
                      <input
                        ref={avatarInputRef}
                        type="file"
                        accept={AVATAR_ACCEPT}
                        className="hidden"
                        onChange={handleAvatarFile}
                      />
                      <div className="min-w-0">
                        <div className="text-xs font-bold text-theme-text-primary truncate">{adminName || 'Operatore'}</div>
                        <div className="text-[11px] text-theme-text-muted truncate">{adminEmail || '—'}</div>
                        <div className="text-[10px] text-theme-text-muted mt-0.5">{adminRole === 'superadmin' ? 'Super Admin' : 'Admin'}</div>
                      </div>
                    </div>
                    {/* I miei orari — apre i pulsanti per timbrare (17/12/2026).
                        Nascosto solo ai collaboratori esterni (heuristic). */}
                    {!isCollaboratore && (
                      <>
                        <button
                          onClick={() => { setUserMenuOpen(false); setShowMyOrari(true) }}
                          className="w-full text-left px-3 py-3 hover:bg-theme-bg-tertiary text-theme-text-primary flex items-center gap-2 min-h-[44px]"
                        >
                          <svg className="w-4 h-4 text-dr7-gold shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={2}>
                            <path strokeLinecap="round" strokeLinejoin="round" d="M12 8v4l3 2m6-2a9 9 0 11-18 0 9 9 0 0118 0z" />
                          </svg>
                          I miei orari
                        </button>
                        <div className="border-t border-theme-border my-1" />
                      </>
                    )}
                    {/* 2026-08-18: "Attiva Allarmi" spostato qui dalla sidebar.
                        L'audio del browser richiede un click dell'utente, quindi
                        serve un comando raggiungibile ovunque, non solo dentro
                        Centralina Pro > Allarmi.
                        01/10/2026: NON piu' nascosto da `hide:allarmi`, che
                        nasconde solo la voce di menu: chi aveva la casella non
                        poteva attivare l'audio e non sentiva nessun allarme.
                        05/10/2026: visibile a TUTTI, collaboratori compresi:
                        ognuno sceglie se sentire il suono. */}
                    {(
                      <>
                        {/* 05/10/2026: ogni collaboratore sceglie se sentire il suono.
                            Spento = gli allarmi restano (finestra al centro), senza audio. */}
                        {alarmState.audioEnabled ? (
                          <>
                            <div className="w-full text-left px-3 py-3 text-green-500 flex items-center gap-2 min-h-[44px]">
                              <svg className="w-4 h-4 shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={2}>
                                <path strokeLinecap="round" strokeLinejoin="round" d="M15 17h5l-1.405-1.405A2.032 2.032 0 0118 14.158V11a6.002 6.002 0 00-4-5.659V5a2 2 0 10-4 0v.341C7.67 6.165 6 8.388 6 11v3.159c0 .538-.214 1.055-.595 1.436L4 17h5m6 0v1a3 3 0 11-6 0v-1m6 0H9" />
                              </svg>
                              Allarmi attivi
                            </div>
                            <button
                              onClick={() => { setUserMenuOpen(false); void disableAudio() }}
                              className="w-full text-left px-3 py-3 hover:bg-theme-bg-tertiary text-theme-text-primary flex items-center gap-2 min-h-[44px]"
                            >
                              <svg className="w-4 h-4 text-theme-text-muted shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={2}>
                                <path strokeLinecap="round" strokeLinejoin="round" d="M5.586 15H4a1 1 0 01-1-1v-4a1 1 0 011-1h1.586l4.707-4.707C10.923 3.663 12 4.109 12 5v14c0 .891-1.077 1.337-1.707.707L5.586 15zM17 14l2-2m0 0l2-2m-2 2l-2-2m2 2l2 2" />
                              </svg>
                              Disattiva suono
                            </button>
                          </>
                        ) : alarmState.suonoSpentoPerScelta ? (
                          <>
                            <div className="w-full text-left px-3 py-3 text-green-500 flex items-center gap-2 min-h-[44px]">
                              <svg className="w-4 h-4 shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={2}>
                                <path strokeLinecap="round" strokeLinejoin="round" d="M15 17h5l-1.405-1.405A2.032 2.032 0 0118 14.158V11a6.002 6.002 0 00-4-5.659V5a2 2 0 10-4 0v.341C7.67 6.165 6 8.388 6 11v3.159c0 .538-.214 1.055-.595 1.436L4 17h5m6 0v1a3 3 0 11-6 0v-1m6 0H9" />
                              </svg>
                              Allarmi attivi, senza suono
                            </div>
                            <button
                              onClick={() => { setUserMenuOpen(false); enableAudio() }}
                              className="w-full text-left px-3 py-3 hover:bg-theme-bg-tertiary text-theme-text-primary flex items-center gap-2 min-h-[44px]"
                            >
                              <svg className="w-4 h-4 text-theme-text-muted shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={2}>
                                <path strokeLinecap="round" strokeLinejoin="round" d="M15.536 8.464a5 5 0 010 7.072M18.364 5.636a9 9 0 010 12.728M5.586 15H4a1 1 0 01-1-1v-4a1 1 0 011-1h1.586l4.707-4.707C10.923 3.663 12 4.109 12 5v14c0 .891-1.077 1.337-1.707.707L5.586 15z" />
                              </svg>
                              Attiva suono
                            </button>
                          </>
                        ) : (
                          <button
                            onClick={() => { setUserMenuOpen(false); enableAudio() }}
                            className="w-full text-left px-3 py-3 hover:bg-theme-bg-tertiary text-theme-text-primary flex items-center gap-2 min-h-[44px]"
                          >
                            <svg className="w-4 h-4 text-theme-text-muted shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={2}>
                              <path strokeLinecap="round" strokeLinejoin="round" d="M15 17h5l-1.405-1.405A2.032 2.032 0 0118 14.158V11a6.002 6.002 0 00-4-5.659V5a2 2 0 10-4 0v.341C7.67 6.165 6 8.388 6 11v3.159c0 .538-.214 1.055-.595 1.436L4 17h5m6 0v1a3 3 0 11-6 0v-1m6 0H9" />
                            </svg>
                            Attiva Allarmi
                          </button>
                        )}
                        <div className="border-t border-theme-border my-1" />
                      </>
                    )}
                    <button
                      onClick={() => avatarInputRef.current?.click()}
                      disabled={avatarSaving}
                      className="w-full text-left px-3 py-3 hover:bg-theme-bg-tertiary text-theme-text-primary flex items-center gap-2 min-h-[44px] disabled:opacity-60"
                    >
                      <svg className="w-4 h-4 text-theme-text-muted shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={2}>
                        <path strokeLinecap="round" strokeLinejoin="round" d="M3 9a2 2 0 012-2h.93a2 2 0 001.664-.89l.812-1.22A2 2 0 0110.07 4h3.86a2 2 0 011.664.89l.812 1.22A2 2 0 0018.07 7H19a2 2 0 012 2v9a2 2 0 01-2 2H5a2 2 0 01-2-2V9z" />
                        <path strokeLinecap="round" strokeLinejoin="round" d="M15 13a3 3 0 11-6 0 3 3 0 016 0z" />
                      </svg>
                      {avatarSaving ? 'Invio foto…' : 'Cambia Foto'}
                    </button>
                    <button
                      onClick={() => { setUserMenuOpen(false); setShowPasswordModal(true); setPasswordMsg(null); setNewPassword(''); setConfirmPassword(''); setPasswordVisible(false); }}
                      className="w-full text-left px-3 py-3 hover:bg-theme-bg-tertiary text-theme-text-primary flex items-center gap-2 min-h-[44px]"
                    >
                      <svg className="w-4 h-4 text-theme-text-muted shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={2}>
                        <path strokeLinecap="round" strokeLinejoin="round" d="M12 15v2m-6 4h12a2 2 0 002-2v-6a2 2 0 00-2-2H6a2 2 0 00-2 2v6a2 2 0 002 2zm10-10V7a4 4 0 00-8 0v4h8z" />
                      </svg>
                      Cambia Password
                    </button>
                    {/* 24/08: da qui si arriva alla creazione di un account.
                        Gli account si creano in Operatori (invito via email con
                        i permessi), non serve un secondo posto che faccia la
                        stessa cosa in modo diverso. Nascosto a chi non puo'
                        gestire gli operatori. */}
                    {/* Altri account gia' salvati su questo dispositivo: un clic
                        e si passa dall'uno all'altro, senza password. */}
                    {listSavedAccounts().filter(a => a.email !== (adminEmail || '').toLowerCase()).map(acc => (
                      <div key={acc.email} className="w-full flex items-center gap-1 px-1">
                        <button
                          onClick={() => { setUserMenuOpen(false); handleSwitchAccount(acc) }}
                          className="flex-1 min-w-0 text-left px-2 py-3 rounded hover:bg-theme-bg-tertiary text-theme-text-primary flex items-center gap-2 min-h-[44px]"
                          title={`Passa a ${acc.email}`}
                        >
                          <span className="w-5 h-5 shrink-0 rounded-full bg-theme-bg-tertiary border border-theme-border text-[10px] font-bold flex items-center justify-center uppercase">
                            {acc.email.slice(0, 1)}
                          </span>
                          <span className="truncate text-[13px]">{acc.email}</span>
                        </button>
                        <button
                          onClick={() => { removeSavedAccount(acc.email); setUserMenuOpen(false) }}
                          title="Togli questo account dal dispositivo"
                          className="shrink-0 w-7 h-7 rounded-full text-theme-text-muted hover:text-red-400 hover:bg-theme-bg-tertiary text-lg leading-none"
                        >&times;</button>
                      </div>
                    ))}
                    <button
                      onClick={() => { setUserMenuOpen(false); handleAddAccount() }}
                      className="w-full text-left px-3 py-3 hover:bg-theme-bg-tertiary text-theme-text-primary flex items-center gap-2 min-h-[44px]"
                      title="Accedi con un altro account: questo resta salvato e ci torni con un clic"
                    >
                      <svg className="w-4 h-4 text-theme-text-muted shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={2}>
                        <path strokeLinecap="round" strokeLinejoin="round" d="M18 9v3m0 0v3m0-3h3m-3 0h-3m-2-5a4 4 0 11-8 0 4 4 0 018 0zM3 20a6 6 0 0112 0v1H3v-1z" />
                      </svg>
                      Aggiungi Account
                    </button>
                    <button
                      onClick={() => { setUserMenuOpen(false); handleSignOut() }}
                      className="w-full text-left px-3 py-3 hover:bg-theme-bg-tertiary text-red-400 flex items-center gap-2 min-h-[44px]"
                    >
                      <svg className="w-4 h-4 shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={2}>
                        <path strokeLinecap="round" strokeLinejoin="round" d="M17 16l4-4m0 0l-4-4m4 4H7m6 4v1a3 3 0 01-3 3H6a3 3 0 01-3-3V7a3 3 0 013-3h4a3 3 0 013 3v1" />
                      </svg>
                      Esci
                    </button>
                  </div>
                </>
              )}
            </div>
          </div>
        </header>

        {/* In-page horizontal sub-tab bar — lists all sub-tabs of the
            active section. Renders only if the section has more than one
            sub-tab so single-tab sections don't get a one-button bar.
            2026-05-20: gate su !roleLoading per evitare flash di subtab
            non autorizzate durante il caricamento iniziale (hasPermission
            è ottimistico → torna true mentre carica → tutti i tab
            apparivano per ~500ms anche a collaboratori ristretti). */}
        {!roleLoading && (isCollaboratore
          ? collaboratoreFlatTabs.length > 1
          : sectionForActiveTab && sectionForActiveTab.tabs.filter(t => hasPermission(t.permKey || t.tab) && (!t.superadminOnly || adminRole === 'superadmin')).length > 1
        ) && (
          <div
            /* 01/09/2026: la barra delle schede e' arredamento del gestionale:
               con Oscurare acceso non si sfoca (src/utils/oscura.ts). Prima
               sparivano le voci il cui nome e' anche la parola di un cliente. */
            data-oscura-chrome=""
            className="bg-theme-bg-primary border-b border-theme-border overflow-x-auto scrollbar-thin sticky top-[60px] z-20">
            <div className="flex items-center gap-1 px-3 sm:px-6 lg:px-8">
              {(isCollaboratore
                ? collaboratoreFlatTabs
                : (sectionForActiveTab?.tabs.filter(t => hasPermission(t.permKey || t.tab) && (!t.superadminOnly || adminRole === 'superadmin')) || [])
              )
                .map((t, idx) => {
                  const tabMatch = activeTab === t.tab
                  const subMatch = t.subView ? rentalSubView === t.subView : (t.tab !== 'reservations' || true)
                  const sourceTabs = isCollaboratore ? collaboratoreFlatTabs : (sectionForActiveTab?.tabs || [])
                  const sameTabEntries = sourceTabs.filter(x => x.tab === t.tab)
                  const isActive = sameTabEntries.length > 1
                    ? (tabMatch && t.subView === rentalSubView)
                    : tabMatch && subMatch
                  return (
                    <button
                      key={`${t.tab}-${t.subView || 'main'}-${idx}`}
                      /* Il codice della tab parte gia' col passaggio del
                         mouse: al clic non c'e' niente da aspettare. */
                      onPointerEnter={() => precaricaTab(t.tab)}
                      onFocus={() => precaricaTab(t.tab)}
                      onClick={() => {
                        setActiveTab(t.tab)
                        if (t.subView) setRentalSubView(t.subView)
                      }}
                      className={`relative px-3 sm:px-4 py-3 text-[13px] font-medium whitespace-nowrap transition-colors ${
                        isActive
                          ? 'text-primary-light'
                          : 'text-theme-text-secondary hover:text-dr7-gold'
                      }`}
                    >
                      {t.label}
                      {t.tab === 'fattura' && scartataCount > 0 && (
                        <span className="ml-2 inline-flex items-center justify-center min-w-[18px] h-[18px] px-1 rounded-full bg-red-500/30 text-red-300 text-[10px] font-bold align-middle">
                          {scartataCount}
                        </span>
                      )}
                      {isActive && (
                        <span className="absolute bottom-0 left-2 right-2 h-[2px] rounded-full bg-gradient-to-r from-primary-dark via-primary to-primary-light" />
                      )}
                    </button>
                  )
                })}
            </div>
          </div>
        )}

        {/* Content */}
        <main className={`flex-1 bg-theme-bg-secondary contenuto-admin ${(activeTab === 'calendar' || activeTab === 'carwash-calendar') ? 'p-0' : 'p-3 sm:p-6 lg:p-8'}`}>
          <Suspense fallback={<TabLoader />}>
          {puoEsportare && !isTabRestricted(activeTab) && (
            <div className={(activeTab === 'calendar' || activeTab === 'carwash-calendar') ? 'px-3 pt-3' : ''}>
              <ScaricaPdfReport
                key={activeTab}
                contenuto={contenutoTabRef}
                titolo={(activeTab === 'reports' || activeTab.startsWith('report-')) ? undefined : (tabLabels[activeTab] || activeTab)}
              />
            </div>
          )}
          <div ref={contenutoTabRef}>
          {activeTab === 'reservations' && (
            <RentalTabs
              initialData={initialReservationData}
              onDataConsumed={() => setInitialReservationData(null)}
              activeSubView={rentalSubView}
              onSubViewChange={setRentalSubView}
            />
          )}
          {activeTab === 'report-preventivi' && <ReportPreventiviTab />}
          {activeTab === 'unpaid' && (isTabRestricted('unpaid') ? <PlaceholderTab title="Accesso non autorizzato" /> : <UnpaidBookingsTab />)}
          {activeTab === 'rate' && (isTabRestricted('rate') ? <PlaceholderTab title="Accesso non autorizzato" /> : <RateTab />)}
          {activeTab === 'customers' && <CustomersTab />}
          {activeTab === 'customer-wallet' && <CustomerWalletTab />}
          {activeTab === 'site-users' && <SiteUsersTab />}
          {activeTab === 'vehicles' && <VehiclesTab />}
          {activeTab === 'terra-catalog' && <TerraCatalogTab />}
          {activeTab === 'terra-tours' && <NoleggioServiceTab serviceType="car_rental" view="tours" labels={{ title: 'Noleggio Terra', asset: 'Veicolo', assetPlural: 'Veicoli' }} />}
          {activeTab === 'calendar' && (
            <CalendarTab
              onNewBooking={handleCalendarBooking}
            />
          )}
          {activeTab === 'carwash' && (
            <CarWashBookingsTab
              initialData={initialCarWashData}
              onDataConsumed={() => setInitialCarWashData(null)}
            />
          )}
          {activeTab === 'carwash-calendar' && (
            <CarWashCalendarTab
              onNewBooking={handleCarWashCalendarBooking}
            />
          )}
          {activeTab === 'carwash-catalog' && <CarWashCatalogTab />}
          {activeTab === 'mare-bookings' && <NoleggioServiceTab serviceType="boat_rental" view="bookings" labels={{ title: 'Noleggio Mare', asset: 'Barca', assetPlural: 'Barche' }} />}
          {activeTab === 'mare-calendar' && <NoleggioServiceTab serviceType="boat_rental" view="calendar" labels={{ title: 'Noleggio Mare', asset: 'Barca', assetPlural: 'Barche' }} />}
          {activeTab === 'mare-catalog' && <NoleggioServiceTab serviceType="boat_rental" view="catalog" labels={{ title: 'Noleggio Mare', asset: 'Barca', assetPlural: 'Barche' }} />}
          {activeTab === 'mare-tours' && <NoleggioServiceTab serviceType="boat_rental" view="tours" labels={{ title: 'Noleggio Mare', asset: 'Barca', assetPlural: 'Barche' }} />}
          {activeTab === 'mare-preventivi' && <PreventiviTab serviceType="boat_rental" />}
          {/* Contratti per business: stessa tab del Noleggio Terra, ognuno col
              proprio modello PDF (contract_mare.pdf, contract_aria.pdf, ...). */}
          {/* Uscite Straordinarie per business: stesso componente del Noleggio
              Terra, filtrato sulle uscite di quel business. */}
          {activeTab === 'mare-uscite' && <ReservationsTab viewMode="uscite" serviceType="boat_rental" />}
          {activeTab === 'aria-uscite' && <ReservationsTab viewMode="uscite" serviceType="heli_rental" />}
          {activeTab === 'stay-uscite' && <ReservationsTab viewMode="uscite" serviceType="stay_rental" />}
          {activeTab === 'lavaggio-uscite' && <ReservationsTab viewMode="uscite" serviceType="car_wash" />}
          {activeTab === 'lavaggio-preventivi' && <NoleggioServiceTab serviceType="car_wash" view="preventivi" labels={{ title: 'Lavaggio & Meccanica', asset: 'Lavaggio', assetPlural: 'Lavaggi' }} />}
          {activeTab === 'mare-contratti' && <ContrattoTab serviceType="boat_rental" />}
          {activeTab === 'aria-contratti' && <ContrattoTab serviceType="heli_rental" />}
          {activeTab === 'stay-contratti' && <ContrattoTab serviceType="stay_rental" />}
          {activeTab === 'aria-bookings' && <NoleggioServiceTab serviceType="heli_rental" view="bookings" labels={{ title: 'Noleggio Aria', asset: 'Elicottero', assetPlural: 'Elicotteri' }} />}
          {activeTab === 'aria-calendar' && <NoleggioServiceTab serviceType="heli_rental" view="calendar" labels={{ title: 'Noleggio Aria', asset: 'Elicottero', assetPlural: 'Elicotteri' }} />}
          {activeTab === 'aria-catalog' && <NoleggioServiceTab serviceType="heli_rental" view="catalog" labels={{ title: 'Noleggio Aria', asset: 'Elicottero', assetPlural: 'Elicotteri' }} />}
          {activeTab === 'aria-tours' && <NoleggioServiceTab serviceType="heli_rental" view="tours" labels={{ title: 'Noleggio Aria', asset: 'Elicottero', assetPlural: 'Elicotteri' }} />}
          {activeTab === 'aria-preventivi' && <PreventiviTab serviceType="heli_rental" />}
          {activeTab === 'aria-movimenti' && <MovimentiAereiTab />}
          {activeTab === 'stay-bookings' && <NoleggioServiceTab serviceType="stay_rental" view="bookings" labels={{ title: 'Soggiorni & Ospitalità', asset: 'Alloggio', assetPlural: 'Alloggi' }} />}
          {activeTab === 'stay-calendar' && <NoleggioServiceTab serviceType="stay_rental" view="calendar" labels={{ title: 'Soggiorni & Ospitalità', asset: 'Alloggio', assetPlural: 'Alloggi' }} />}
          {activeTab === 'stay-catalog' && <NoleggioServiceTab serviceType="stay_rental" view="catalog" labels={{ title: 'Soggiorni & Ospitalità', asset: 'Alloggio', assetPlural: 'Alloggi' }} />}
          {activeTab === 'stay-tours' && <NoleggioServiceTab serviceType="stay_rental" view="tours" labels={{ title: 'Soggiorni & Ospitalità', asset: 'Alloggio', assetPlural: 'Alloggi' }} />}
          {activeTab === 'stay-preventivi' && <PreventiviTab serviceType="stay_rental" />}
          {activeTab === 'fattura' && (isTabRestricted('fattura') ? <PlaceholderTab title="Accesso non autorizzato" /> : <FatturaTab />)}
          {activeTab === 'contratto' && <ContrattoTab />}
          {activeTab === 'cauzioni' && (isTabRestricted('cauzioni') ? <PlaceholderTab title="Accesso non autorizzato" /> : <CauzioniTab />)}
          {activeTab === 'birthdays' && <BirthdaysTab />}
          {activeTab === 'reviews' && <ReviewManagementTab />}
          {activeTab === 'marketing-pro' && <MessaggiSistemaProTab />}
          {activeTab === 'campagna-marketing' && <CampagnaMarketingTab />}
          {activeTab === 'social-links' && <SocialLinksTab />}
          {/* 'fleet' route eliminata 2026-05-22 — vedi nota sulla sidebar. */}
          {activeTab === 'magazzino' && <FleetInventory />}
          {activeTab === 'magazzino-generale' && <InventarioMagazzino />}
          {activeTab === 'magazzino-terra' && <InventarioMagazzino business="rental" />}
          {activeTab === 'magazzino-mare' && <InventarioMagazzino business="boat_rental" />}
          {activeTab === 'magazzino-aria' && <InventarioMagazzino business="heli_rental" />}
          {activeTab === 'magazzino-stay' && <InventarioMagazzino business="stay_rental" />}
          {activeTab === 'magazzino-lavaggio' && <InventarioMagazzino business="car_wash" />}
          {activeTab === 'nexi' && (isTabRestricted('nexi') ? <PlaceholderTab title="Accesso non autorizzato" /> : <NexiTab />)}
          {activeTab === 'scadenze' && <ScadenzeTab />}
          {activeTab === 'reports' && (isTabRestricted('reports') ? <PlaceholderTab title="Accesso non autorizzato" /> : <ReportsTab />)}
          {activeTab === 'report-noleggio' && (isTabRestricted('report-noleggio') ? <PlaceholderTab title="Accesso non autorizzato" /> : <ReportsTab business="rental" businessLabel="Noleggio Terra" />)}
          {activeTab === 'report-mare' && (isTabRestricted('report-mare') ? <PlaceholderTab title="Accesso non autorizzato" /> : <ReportsTab business="boat_rental" businessLabel="Noleggio Mare" />)}
          {activeTab === 'report-aria' && (isTabRestricted('report-aria') ? <PlaceholderTab title="Accesso non autorizzato" /> : <ReportsTab business="heli_rental" businessLabel="Noleggio Aria" />)}
          {activeTab === 'report-stay' && (isTabRestricted('report-stay') ? <PlaceholderTab title="Accesso non autorizzato" /> : <ReportsTab business="stay_rental" businessLabel="Soggiorni & Ospitalità" />)}
          {activeTab === 'referral' && <ReferralProgramTab />}
          {/* Placeholder tabs for new features */}
          {/* 2026-08-24 (direzione): Danni & Penali, Multe e GPS compaiono nel
              menu di OGNI business. Con una sola tab condivisa, aprendo Multe
              dal Mare la sidebar rimbalzava sulla sezione Terra e si leggevano
              le multe delle auto. Ora ogni business ha il suo id di tab e la
              scheda riceve il business di cui deve mostrare i dati. Il permesso
              resta unico (permKey nel menu): chi gestisce le multe le gestisce
              per tutti i business, come prima. */}
          {activeTab === 'gestione-danni' && <GestioneDanniTab />}
          {activeTab === 'gestione-multe' && <GestioneMulteTab />}
          {activeTab === 'multe-terra' && <GestioneMulteTab business="rental" />}
          {activeTab === 'multe-lavaggio' && <GestioneMulteTab business="car_wash" />}
          {activeTab === 'mare-danni' && <GestioneDanniTab business="boat_rental" />}
          {activeTab === 'mare-multe' && <GestioneMulteTab business="boat_rental" />}
          {activeTab === 'mare-gps' && <GpsKeylessTab business="boat_rental" />}
          {activeTab === 'aria-danni' && <GestioneDanniTab business="heli_rental" />}
          {activeTab === 'aria-multe' && <GestioneMulteTab business="heli_rental" />}
          {activeTab === 'aria-gps' && <GpsKeylessTab business="heli_rental" />}
          {activeTab === 'stay-danni' && <GestioneDanniTab business="stay_rental" />}
          {activeTab === 'stay-multe' && <GestioneMulteTab business="stay_rental" />}
          {activeTab === 'stay-gps' && <GpsKeylessTab business="stay_rental" />}
          {activeTab === 'cargos' && <CargosTab />}
          {activeTab === 'trustera' && <TrusteraTab />}
          {activeTab === 'emtn' && <EMTNTab />}
          {activeTab === 'gps-keyless' && <GpsKeylessTab />}
          {activeTab === 'codice-sconto' && <CodiciScontoTab />}
          {activeTab === 'prevendite' && <PrevenditeTab vista="catalogo" />}
          {activeTab === 'marketing-wallet' && <RicaricaWalletTab />}
          {activeTab === 'prevendite-vendute' && <PrevenditeTab vista="venduti" />}
          {activeTab === 'prevendite-popup' && <PrevenditeTab vista="popup" />}
          {activeTab === 'report-lavaggio' && (isTabRestricted('report-lavaggio') ? <PlaceholderTab title="Accesso non autorizzato" /> : <ReportLavaggioTab />)}
          {activeTab === 'report-clienti' && (isTabRestricted('report-clienti') ? <PlaceholderTab title="Accesso non autorizzato" /> : <ReportClientiTab />)}
          {activeTab === 'report-autisti' && (isTabRestricted('report-autisti') ? <PlaceholderTab title="Accesso non autorizzato" /> : <ReportAutistiTab />)}
          {activeTab === 'report-traffic' && (isTabRestricted('report-traffic') ? <PlaceholderTab title="Accesso non autorizzato" /> : <ReportTrafficTab />)}
          {activeTab === 'report-gmb' && (isTabRestricted('report-gmb') ? <PlaceholderTab title="Accesso non autorizzato" /> : <ReportGoogleBusinessTab />)}
          {activeTab === 'report-penali-danni' && <ReportPenaliDanniTab />}
          {activeTab === 'report-investitori' && (isTabRestricted('report-investitori') ? <PlaceholderTab title="Accesso non autorizzato" /> : <ReportInvestitoriTab />)}
          {activeTab === 'operatori' && <OperatoriTab key={operatoriVista || 'operatori'} vistaIniziale={operatoriVista} />}
          {activeTab === 'rilevazione-orari' && <RilevazioneOrariTab />}
          {activeTab === 'dashboard-kpi' && <DashboardTab />}
          {activeTab === 'centralina-pro' && <CentralinaProTab />}
          {activeTab === 'interruttori' && <InterruttoriTab />}
          {activeTab === 'system-control' && <SystemControlTab />}
          {activeTab === 'investitori' && (isTabRestricted('investitori') ? <PlaceholderTab title="Accesso non autorizzato" /> : <InvestitoriTab />)}
          {activeTab === 'sito' && <SitoTab />}
          {activeTab === 'gestione-otp' && <GestioneOtpTab />}
          {activeTab === 'verifica-documenti' && <DocumentsVerificationTab />}
          {activeTab === 'fornitori' && <FornitoriTab />}
          {activeTab === 'immondizia' && <ImmondiziaTab />}
          {activeTab === 'ticket' && <TicketTab />}
          </div>
          </Suspense>
        </main>
      </div>

      {/* Calendario Giornaliero — riagganciato al bottone in alto a destra. */}
      <Suspense fallback={null}>
        <DailyCalendarModal
          isOpen={isCalendarModalOpen}
          onClose={() => setIsCalendarModalOpen(false)}
        />
      </Suspense>

      {/* La Gestione Allarmi e' passata dentro Centralina Pro > Allarmi.
          Qui resta solo il pulsante per attivare l'audio: serve un gesto
          dell'utente e deve restare a portata di click. */}

      {showMyOrari && (
        <MyDayEditorModal onClose={() => setShowMyOrari(false)} />
      )}

      {showPasswordModal && (
        <div className="fixed inset-0 z-[200] flex items-center justify-center p-4">
          <div className="absolute inset-0 bg-black/50 backdrop-blur-sm" onClick={() => setShowPasswordModal(false)} />
          <div className="relative bg-theme-bg-primary border border-theme-border rounded-2xl shadow-2xl w-full max-w-sm p-6">
            <div className="flex items-center justify-between mb-5">
              <h3 className="text-lg font-semibold text-theme-text-primary">Cambia Password</h3>
              <button onClick={() => setShowPasswordModal(false)} className="text-theme-text-muted hover:text-theme-text-primary">
                <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
                </svg>
              </button>
            </div>
            <form onSubmit={handleChangePassword} className="space-y-4" autoComplete="off">
              <div>
                <label className="block text-sm font-medium text-theme-text-secondary mb-1">Nuova password</label>
                <div className="relative">
                  <input
                    type={passwordVisible ? 'text' : 'password'}
                    value={newPassword}
                    onChange={(e) => setNewPassword(e.target.value)}
                    required
                    minLength={PASSWORD_MIN}
                    autoComplete="new-password"
                    data-lpignore="true"
                    data-1p-ignore="true"
                    data-form-type="other"
                    className="w-full px-4 py-3 pr-12 bg-theme-input-bg border border-theme-input-border rounded-full text-theme-text-primary placeholder-theme-text-muted focus:outline-none focus:border-dr7-gold focus:ring-2 focus:ring-dr7-gold/20 transition-all"
                    placeholder="Maiuscola, numero, simbolo"
                  />
                  <button
                    type="button"
                    onClick={() => setPasswordVisible(v => !v)}
                    aria-label={passwordVisible ? 'Nascondi password' : 'Mostra password'}
                    className="absolute right-3 top-1/2 -translate-y-1/2 text-theme-text-muted hover:text-theme-text-primary"
                  >
                    {passwordVisible ? (
                      <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M13.875 18.825A10.05 10.05 0 0112 19c-4.478 0-8.268-2.943-9.543-7a9.97 9.97 0 011.563-3.029m5.858.908a3 3 0 114.243 4.243M9.878 9.878l4.242 4.242M9.88 9.88l-3.29-3.29m7.532 7.532l3.29 3.29M3 3l3.59 3.59m0 0A9.953 9.953 0 0112 5c4.478 0 8.268 2.943 9.543 7a10.025 10.025 0 01-4.132 5.411m0 0L21 21" />
                      </svg>
                    ) : (
                      <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 12a3 3 0 11-6 0 3 3 0 016 0z" />
                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M2.458 12C3.732 7.943 7.523 5 12 5c4.478 0 8.268 2.943 9.542 7-1.274 4.057-5.064 7-9.542 7-4.477 0-8.268-2.943-9.542-7z" />
                      </svg>
                    )}
                  </button>
                </div>
                {/* Checklist viva: si vede cosa manca mentre si scrive. */}
                <ul className="mt-3 space-y-1">
                  {regolePassword(newPassword).map(r => (
                    <li key={r.id} className={`flex items-center gap-2 text-xs ${r.ok ? 'text-emerald-500' : 'text-theme-text-muted'}`}>
                      <span aria-hidden="true" className={`inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-full border text-[10px] leading-none ${r.ok ? 'border-emerald-500 bg-emerald-500/10' : 'border-theme-border'}`}>
                        {r.ok ? '\u2713' : ''}
                      </span>
                      {r.testo}
                    </li>
                  ))}
                </ul>
              </div>
              <div>
                <label className="block text-sm font-medium text-theme-text-secondary mb-1">Conferma password</label>
                <div className="relative">
                  <input
                    type={passwordVisible ? 'text' : 'password'}
                    value={confirmPassword}
                    onChange={(e) => setConfirmPassword(e.target.value)}
                    required
                    minLength={PASSWORD_MIN}
                    autoComplete="new-password"
                    data-lpignore="true"
                    data-1p-ignore="true"
                    data-form-type="other"
                    className="w-full px-4 py-3 pr-12 bg-theme-input-bg border border-theme-input-border rounded-full text-theme-text-primary placeholder-theme-text-muted focus:outline-none focus:border-dr7-gold focus:ring-2 focus:ring-dr7-gold/20 transition-all"
                    placeholder="Ripeti password"
                  />
                  <button
                    type="button"
                    onClick={() => setPasswordVisible(v => !v)}
                    aria-label={passwordVisible ? 'Nascondi password' : 'Mostra password'}
                    className="absolute right-3 top-1/2 -translate-y-1/2 text-theme-text-muted hover:text-theme-text-primary"
                  >
                    {passwordVisible ? (
                      <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M13.875 18.825A10.05 10.05 0 0112 19c-4.478 0-8.268-2.943-9.543-7a9.97 9.97 0 011.563-3.029m5.858.908a3 3 0 114.243 4.243M9.878 9.878l4.242 4.242M9.88 9.88l-3.29-3.29m7.532 7.532l3.29 3.29M3 3l3.59 3.59m0 0A9.953 9.953 0 0112 5c4.478 0 8.268 2.943 9.543 7a10.025 10.025 0 01-4.132 5.411m0 0L21 21" />
                      </svg>
                    ) : (
                      <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 12a3 3 0 11-6 0 3 3 0 016 0z" />
                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M2.458 12C3.732 7.943 7.523 5 12 5c4.478 0 8.268 2.943 9.542 7-1.274 4.057-5.064 7-9.542 7-4.477 0-8.268-2.943-9.542-7z" />
                      </svg>
                    )}
                  </button>
                </div>
              </div>
              {passwordMsg && (
                <div className={`px-4 py-3 rounded-full text-sm ${passwordMsg.type === 'success' ? 'bg-green-500/10 border border-green-500/30 text-green-500' : 'bg-red-500/10 border border-red-500/30 text-red-500'}`}>
                  {passwordMsg.text}
                </div>
              )}
              <button
                type="submit"
                disabled={passwordLoading}
                className="w-full bg-dr7-gold hover:bg-[#0A8FA3] text-white font-medium py-3 rounded-full transition-all disabled:opacity-50 disabled:cursor-not-allowed text-sm uppercase tracking-wide"
              >
                {passwordLoading ? 'Aggiornamento...' : 'Aggiorna Password'}
              </button>
            </form>
          </div>
        </div>
      )}
    </div>
  )
}

/**
 * Small 3-dot swatch showing the palette's primary tones.
 * Used inside the palette picker dropdown so the user previews
 * each option without applying it.
 */
/**
 * Mini dashboard preview per ogni tema. Renderizza un "mockup" in 70x44px:
 *  - sidebar verticale a sinistra con 3 nav item
 *  - top bar
 *  - card principale + 2 stat boxes
 *  - accent dot in alto a destra
 * Tutti i colori sono i token reali del tema (dark variant) cosi\' il
 * preview riflette esattamente l'aspetto effettivo del CRM.
 */
function PalettePreview({ palette }: { palette: Palette }) {
    const swatch: Record<Palette, { bg: string; surface: string; border: string; accent: string; text: string }> = {
        dr7:      { bg: '#050708', surface: '#12171B', border: '#1E262C', accent: '#19C2D6', text: '#F5F7FA' },
        dr7ai:    { bg: '#030405', surface: '#12171B', border: '#2A3236', accent: '#19C2D6', text: '#F5F7FA' },
        marmoverde: { bg: '#062826', surface: '#12171B', border: '#2A3E3C', accent: '#19C2D6', text: '#F5F7FA' },
        marmooro: { bg: '#0A0805', surface: '#15120C', border: '#3A2F1C', accent: '#D6AA56', text: '#F5F0E6' },
        graphite: { bg: '#090909', surface: '#141414', border: '#1F1F1F', accent: '#8BA3B8', text: '#F5F5F5' },
        slate:    { bg: '#0B1220', surface: '#131C2E', border: '#1F2A3F', accent: '#5E7CE2', text: '#E5EAF2' },
        mono:     { bg: '#000000', surface: '#111111', border: '#2A2A2A', accent: '#FFFFFF', text: '#FFFFFF' },
        obsidian: { bg: '#050505', surface: '#101010', border: '#1A1A1B', accent: '#C0C7D1', text: '#E8EAEE' },
        frost:    { bg: '#0A0F18', surface: '#0F1622', border: '#1A2438', accent: '#7DD3FC', text: '#E0E8F2' },
        tesla:    { bg: '#08090B', surface: '#171A1F', border: '#1F232A', accent: '#00BFFF', text: '#F5F7FA' },
    }
    const s = swatch[palette]
    return (
        <div
            className="relative shrink-0 w-[72px] h-11 rounded-md overflow-hidden border"
            style={{ backgroundColor: s.bg, borderColor: s.border }}
        >
            {/* Sidebar */}
            <div
                className="absolute left-0 top-0 bottom-0 w-[14px] flex flex-col items-center justify-around"
                style={{ backgroundColor: s.bg, borderRight: `1px solid ${s.border}` }}
            >
                <span className="w-1 h-1 rounded-full" style={{ backgroundColor: s.accent }}/>
                <span className="w-1 h-1 rounded-full" style={{ backgroundColor: s.text, opacity: 0.4 }}/>
                <span className="w-1 h-1 rounded-full" style={{ backgroundColor: s.text, opacity: 0.4 }}/>
            </div>
            {/* Top bar */}
            <div
                className="absolute left-[14px] right-0 top-0 h-[6px]"
                style={{ backgroundColor: s.surface, borderBottom: `1px solid ${s.border}` }}
            />
            {/* Main card */}
            <div
                className="absolute left-[18px] top-[10px] right-[20px] h-[16px] rounded-sm"
                style={{ backgroundColor: s.surface, border: `1px solid ${s.border}` }}
            >
                <div className="absolute left-1 top-1 w-3 h-0.5 rounded-full" style={{ backgroundColor: s.accent }}/>
                <div className="absolute left-1 top-2.5 w-6 h-0.5 rounded-full" style={{ backgroundColor: s.text, opacity: 0.3 }}/>
            </div>
            {/* Two mini stat boxes */}
            <div
                className="absolute left-[18px] top-[30px] w-[20px] h-[10px] rounded-sm"
                style={{ backgroundColor: s.surface, border: `1px solid ${s.border}` }}
            />
            <div
                className="absolute left-[42px] top-[30px] w-[20px] h-[10px] rounded-sm"
                style={{ backgroundColor: s.surface, border: `1px solid ${s.border}` }}
            >
                <div className="absolute left-0.5 bottom-0.5 right-0.5 h-1 rounded-sm" style={{ backgroundColor: s.accent, opacity: 0.7 }}/>
            </div>
            {/* Accent dot top-right */}
            <span
                className="absolute top-1 right-1 w-1 h-1 rounded-full"
                style={{ backgroundColor: s.accent, boxShadow: `0 0 4px ${s.accent}` }}
            />
        </div>
    )
}
