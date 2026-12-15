import { useState, useEffect, useRef, useMemo, useCallback } from 'react'
import { useStatoTab, statoPronto } from '../../../utils/statoTab'
import { ScheletroPagina } from '../../../components/Scheletro'
import Paginazione from './Paginazione'
import { flushSync } from 'react-dom'
import { supabase } from '../../../supabaseClient'
import { romeDateFromParts, romeIsoFromParts } from '../../../utils/timezoneUtils'
import CustomerAutocomplete from './CustomerAutocomplete'
import { LeadPicker } from './LeadPicker'
import NewClientModal from './NewClientModal'
import { usePaymentMethods } from '../../../hooks/usePaymentMethods'
import LimitationOverrideModal from '../../../components/LimitationOverrideModal'
import { useAutorizzazioneWallet } from '../../../hooks/useAutorizzazioneWallet'
import ClientStatusBadge from '../../../components/ClientStatusBadge'
import { idClienteEmtn } from '../../../components/EmtnScoreBadge'
import DateRangeFilter from '../../../components/DateRangeFilter'
import { useLimitationOverride } from '../../../hooks/useLimitationOverride'
import toast from 'react-hot-toast'
import { logAdminAction } from '../../../utils/logAdminAction'
import { inviaGadget, clientiConGadget } from '../../../utils/inviaGadget'
import { gadgetGiaInviatoA } from '../../../utils/gadgetOmaggio'
import { buildCarWashContext } from '../../../utils/adminLogHelpers'
// Conflict utilities are now handled inline
import { validateScheduling } from '../../../utils/schedulingRules'
import { classifyVehicle, classifyVehicleLocally, type VehicleCategory } from '../../../utils/vehicleClassification'
import { logger } from '../../../utils/logger'
import { authFetch } from '../../../utils/authFetch'
import { fetchAllRows } from '../../../utils/fetchAllRows'
// Orari lavaggio dinamici da Centralina Pro > Orari Lavaggio
import { getAllowedTimeRangesForDate, generateAllDayLavaggioSlots, isInLavaggioHours, getSlotBlock, type LavaggioBlock } from '../../../utils/lavaggioHours'
import { isVehicleAvailable, getRentalBufferMinutes, type Vehicle as AvailabilityVehicle, type Booking as AvailabilityBooking } from '../../../utils/vehicleAvailability'
import { confermaSlotOccupato, confermaLavaggioBloccato } from '../../../utils/confermaSlotOccupato'
import { paymentMethodAutoInvoice } from '../../../utils/paymentMethodAutoInvoice'
import { isCartaPunti, isNexiPayByLink, isWalletOrGift, isCreditWallet } from '../../../utils/paymentMethodMatchers'
import { leggiSaldoWallet, leggiMovimentoWallet, importoDovutoWallet, formattaEuro, type SaldoWallet } from '../../../utils/walletCliente'
import GestisciMenu, { type GestisciSection } from './GestisciMenu'
import CarWashBookingDetailModal from './CarWashBookingDetailModal'
import { isTestBooking, isTestVehicle } from '../../../utils/isTestBooking'
import EuropeanDateInput from '../../../components/EuropeanDateInput'
import MoneyInput from '../../../components/MoneyInput'
import NumeroTelefono from '../../../components/NumeroTelefono'
import TelefonoConPrefisso from '../../../components/TelefonoConPrefisso'
import SeatPlanPicker from './SeatPlanPicker'
// Servizi venduti a sedile (PRIME SEAT CLEAN/PROTECT): si scelgono QUALI
// sedili sulla pianta, non quanti col +/-.
import { isSeatPricedService, seatListLabel, normalizeSeats } from '../../../utils/seatPlan'
import { leggiServiziPrenotati } from '../../../utils/serviziPrenotati'
import BarraRicerca from '../../../components/admin/BarraRicerca'
import { corrispondeRicerca } from '../../../utils/ricerca'
import SceltaAutoCortesia, { type SceltaCortesia } from './SceltaAutoCortesia'
import { intervalliOccupati, type PrenotazioneFlotta } from '../../../utils/autoCortesia'
import { caricaPrenotazioniCalendario, perAutoCortesia } from '../../../utils/prenotazioniCalendarioNoleggio'

const ROME_TZ = 'Europe/Rome'

/**
 * Combina YYYY-MM-DD + HH:MM in un ISO timestamp interpretando l'orario
 * come Europe/Rome (CET/CEST), indipendentemente dal fuso del browser.
 *
 * BUG: `new Date(y, m, d, hh, mm)` usa il timezone LOCAL del browser
 * dell'admin. Se l'admin e\' su un dispositivo con TZ diversa da Rome
 * (mobile in viaggio, browser settato UTC, DST boundary), l'ora salvata
 * sul DB e\' sfalsata di N ore. Risultato: la prenotazione delle 10:00
 * compariva alle 12:00 dopo il save.
 *
 * Fix: calcolo l'offset Rome→UTC esattamente per quel istante e
 * applico inverso. Stesso pattern di MyDayEditorModal.hhmmToISO.
 */
function combineRomeDateTimeToISO(dateStr: string, timeStr: string): string | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) return null
  if (!/^\d{1,2}:\d{2}/.test(timeStr)) return null
  const [year, month, day] = dateStr.split('-').map(Number)
  const [h, m] = timeStr.split(':').map(Number)
  // Costruisco un istante UTC con quei numeri.
  const utcGuess = new Date(Date.UTC(year, month - 1, day, h, m, 0))
  // Chiedo a Intl come si "leggerebbe" quell'istante in Europe/Rome.
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-US', {
    timeZone: ROME_TZ,
    year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit',
    hour12: false,
  }).formatToParts(utcGuess).map(p => [p.type, p.value]))
  const romeHour = parts.hour === '24' ? 0 : parseInt(parts.hour, 10)
  const romeAsUTC = Date.UTC(
    parseInt(parts.year, 10),
    parseInt(parts.month, 10) - 1,
    parseInt(parts.day, 10),
    romeHour,
    parseInt(parts.minute, 10),
    parseInt(parts.second, 10),
  )
  const offsetMs = romeAsUTC - utcGuess.getTime()
  return new Date(utcGuess.getTime() - offsetMs).toISOString()
}

interface Customer {
  id: string
  full_name: string
  email: string | null
  phone: string | null
}

interface CarWashBooking {
  id: string
  customer_id: string
  customer_name: string
  customer_email: string
  customer_phone: string
  user_id?: string
  customer_codice_fiscale?: string
  customer_indirizzo?: string
  customer_numero_civico?: string
  customer_citta?: string
  customer_cap?: string
  customer_provincia?: string
  service_name: string
  vehicle_name?: string
  vehicle_plate?: string
  appointment_date: string
  appointment_time: string
  price_total: number
  status: string
  payment_status: string
  payment_method?: string
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  booking_details: any
  created_at: string
}

interface CarWashService {
  id: string
  name: string
  name_en: string
  price: number
  duration: string
  description: string
  description_en: string
  features: string[]
  features_en: string[]
  display_order: number
  is_active: boolean
  category: string
  main_tab: string
  price_unit?: string
  price_options?: { label: string; price: number }[]
  durationMinutes?: number
  allowedTimeRanges?: { start: string; end: string }[]
}

// Helper to parse duration string to minutes
/** Testo del popup rosso per un giorno/orario lavaggio bloccato. Date dd/mm/yyyy. */
function testoBloccoLavaggio(data: string, ora: string, blocco: LavaggioBlock): string {
  const it = (ymd: string) => ymd.split('-').reverse().join('/')
  const quando = blocco.start && blocco.end
    ? `dalle ${blocco.start} alle ${blocco.end}`
    : 'tutto il giorno'
  const periodo = blocco.from === blocco.to ? `il ${it(blocco.from)}` : `dal ${it(blocco.from)} al ${it(blocco.to)}`
  return `Lavaggio del ${it(data)} alle ${ora}: prenotazioni BLOCCATE ${quando} ${periodo}.${blocco.note ? `\nMotivo: ${blocco.note}` : ''}`
}

function parseDurationToMinutes(duration: string): number {
  if (!duration || duration === '-') return 30 // Default 30 min for services without duration
  const match = duration.match(/(\d+)\s*min/i)
  if (match) return parseInt(match[1])
  // Handle "X ore" format
  const hoursMatch = duration.match(/(\d+)\s*or/i)
  if (hoursMatch) return parseInt(hoursMatch[1]) * 60
  return 30 // Default
}


interface CarWashBookingsTabProps {
  initialData?: { appointmentDate?: string, appointmentTime?: string } | null
  onDataConsumed?: () => void
}

export default function CarWashBookingsTab({ initialData, onDataConsumed }: CarWashBookingsTabProps = {}) {
  const paymentMethods = usePaymentMethods()
  const [bookings, setBookings] = useStatoTab<CarWashBooking[]>('lavaggi:righe', [])
  // Scheda di dettaglio aperta dalla lista: teniamo solo l'id, la
  // prenotazione la rileggiamo da `bookings` cosi' dopo una modifica la
  // scheda mostra i dati aggiornati invece di una copia congelata.
  const [dettaglioBookingId, setDettaglioBookingId] = useState<string | null>(null)
  const [customers, setCustomers] = useState<Customer[]>([])
  const [carWashServices, setCarWashServices] = useState<CarWashService[]>([])
  // 2026-05-27: prenotazioni esistenti per la data selezionata. Usate dal
  // slot picker per disabilitare le ore gia' occupate PRIMA del submit (oggi
  // il check girava solo dopo il salvataggio → operatore selezionava uno slot
  // occupato senza saperlo).
  const [busyBookingsOnDate, setBusyBookingsOnDate] = useState<{
    id: string
    customer_name: string | null
    appointment_time: string | null
    service_name: string | null
    duration_minutes: number | null
  }[]>([])
  const [loading, setLoading] = useState(() => !statoPronto('lavaggi:righe'))
  const [submitting, setSubmitting] = useState(false)
  // Synchronous re-entry guard: React state updates are async, so a rapid
  // double-click lands in handleSubmit before submitting flips. The ref is
  // synchronous, so the second call bails immediately and we don't fire
  // duplicate WhatsApp confirmations / duplicate inserts.
  const submitLockRef = useRef(false)
  // Slot gia' accettato nel popup rosso (data|ora): al Salva non si richiede.
  const slotAvvisoAccettatoRef = useRef<string | null>(null)
  // Giorno/orario BLOCCATO gia' accettato nel popup rosso (data|ora).
  const bloccoAccettatoRef = useRef<string | null>(null)
  // Lock dedicato per la chiamata createBooking (insert + WhatsApp).
  // Distinto da submitLockRef cosi' protegge anche i replay OTP / force.
  const createBookingLockRef = useRef(false)
  // Session lock: una volta che l'utente fa partire un Salva con successo
  // (la booking e' stata salvata in DB), questo flag NON viene piu' rilasciato
  // finche' l'utente non apre/riapre la form. Cosi' anche se l'utente clicca
  // dopo molti secondi, il secondo click su Salva non parte. Reset solo
  // quando setShowForm(true) (apertura nuova form pulita).
  const formSubmittedRef = useRef(false)
  const [showForm, setShowForm] = useState(false)
  const [editingBooking, setEditingBooking] = useState<CarWashBooking | null>(null)
  // 2026-08-18 (segnalazione direzione: "ho cliccato 50 volte e mi ha dato 50
  // volte Prenotazione aggiornata"). Il bottone Salva della modifica non aveva
  // alcun blocco: ogni click lanciava l'INTERA catena (update + WhatsApp al
  // cliente + fattura + link di pagamento) e, non dando alcun segnale mentre
  // lavorava, invitava a cliccare ancora. Risultato: messaggi e link duplicati.
  // Lock sincrono su ref (lo stato React arriva troppo tardi per fermare due
  // click ravvicinati) + bottone disabilitato con etichetta di avanzamento.
  const [savingEdit, setSavingEdit] = useState(false)
  const savingEditRef = useRef(false)
  const [editService, setEditService] = useState<CarWashService | null>(null)
  const [editExtras, setEditExtras] = useState<CarWashService[]>([])
  const [editExtraPriceOptions, setEditExtraPriceOptions] = useState<Record<string, { label: string; price: number }>>({})
  const [editExtraQuantities, setEditExtraQuantities] = useState<Record<string, number>>({})
  const [selectedMainTab, setSelectedMainTab] = useState<'lavaggio' | 'meccanica'>('lavaggio')

  // Wizard state
  const [currentStep, setCurrentStep] = useState<0 | 1 | 2 | 3>(0)
  const [selectedService, setSelectedService] = useState<CarWashService | null>(null)
  const [selectedPriceOption, setSelectedPriceOption] = useState<{ label: string; price: number } | null>(null)
  const [selectedExtras, setSelectedExtras] = useState<CarWashService[]>([])
  // Tiene l'id del servizio principale selezionato così il re-sync catalogo
  // (loadData) può rimappare l'opzione di prezzo principale senza closure stale.
  const selectedServiceIdRef = useRef<string | null>(null)
  const [extraPriceOptions, setExtraPriceOptions] = useState<Record<string, { label: string; price: number }>>({})
  const [extraQuantities, setExtraQuantities] = useState<Record<string, number>>({})
  // Sedili scelti sulla pianta, per gli extra venduti a sedile. La quantita'
  // dell'extra e' sempre `seats.length`: si cambia solo dalla pianta, mai a
  // mano, altrimenti il numero e le sigle direbbero cose diverse.
  const [extraSeats, setExtraSeats] = useState<Record<string, string[]>>({})
  const [editExtraSeats, setEditExtraSeats] = useState<Record<string, string[]>>({})
  // Pianta aperta: quale extra e da quale modale (nuova prenotazione o
  // modifica). Una sola pianta per tutte e due: e' lo stesso componente.
  const [seatPicker, setSeatPicker] = useState<{ extra: CarWashService; mode: 'new' | 'edit' } | null>(null)
  const [customPrice, setCustomPrice] = useState('')
  const [showNewClientModal, setShowNewClientModal] = useState(false)
  // Conferma Prenotazione: same UX as ReservationsTab — when payment_status
  // is "Da Saldare", admin can tick this to force-send the WhatsApp confirma
  // template (carwash_new_customer / mechanical_new_customer) anyway. The
  // template's {payment_status} placeholder shows "Da saldare" in that case.
  // Untickato + pending => nessun messaggio (silenzioso finché non si segna pagato).
  const [confirmBooking, setConfirmBooking] = useState(false)

  // Vehicle classification state (Step 0)
  const [vehiclePlate, setVehiclePlate] = useState('')
  const [vehicleMakeModel, setVehicleMakeModel] = useState('')
  const [vehicleCategory, setVehicleCategory] = useState<VehicleCategory | null>(null)
  const [classificationSource, setClassificationSource] = useState<'local' | 'api' | 'manual' | null>(null)
  const [lookingUpTarga, setLookingUpTarga] = useState(false)
  const [showExistingPlatesList, setShowExistingPlatesList] = useState(false)
  const [existingPlatesSearch, setExistingPlatesSearch] = useState('')
  // 2026-06-05: gestione lista targhe suggerite (storico Prime Wash).
  // - Elimina = nascondi dai suggerimenti (reversibile, salvato in app_settings,
  //   condiviso fra admin). Non tocca le prenotazioni.
  // - Modifica = rinomina la targa su TUTTE le prenotazioni carwash che la hanno.
  const [hiddenPlates, setHiddenPlates] = useState<Set<string>>(new Set())
  const [editingPlate, setEditingPlate] = useState<string | null>(null)
  const [editPlateValue, setEditPlateValue] = useState('')
  const [editCustomerValue, setEditCustomerValue] = useState('')
  const [plateActionBusy, setPlateActionBusy] = useState(false)
  const [targaVehicleInfo, setTargaVehicleInfo] = useState<{ brand?: string; model?: string; year?: string; fuel?: string; powerCV?: string } | null>(null)
  const [targaNotFound, setTargaNotFound] = useState(false)
  // OTP override for manual category selection
  const override = useLimitationOverride()

  // ── Credit Wallet del cliente ────────────────────────────────────────
  // 15/09/2026: col metodo "Credit Wallet" l'importo esce davvero dal wallet
  // del cliente al salvataggio (trigger trg_dr7_wallet_sync_prenotazione).
  // Qui si legge il saldo PRIMA, perche' l'operatore veda da dove escono i
  // soldi e quanto resta. Si interroga il database solo quando serve.
  const [saldoWallet, setSaldoWallet] = useState<SaldoWallet | null>(null)
  const [saldoWalletInCaricamento, setSaldoWalletInCaricamento] = useState(false)
  // Popup di blocco: credito wallet insufficiente. Vedi il gate in createBooking.
  const [walletInsufficiente, setWalletInsufficiente] = useState<{ saldo: number; dovuto: number } | null>(null)
  // Foreign plate flow (Targa Estera) — requires OTP per category
  const [showForeignPlateModal, setShowForeignPlateModal] = useState(false)
  const [pendingForeignCategory, setPendingForeignCategory] = useState<'urban' | 'maxi' | null>(null)

  // ─── Supercar Experience: vehicle picker ───────────────────────────
  // When the operator picks the "Supercar Experience" or "Icon Experience"
  // extra (with a price option that encodes a duration like 1h/2h), we
  // show a picker of supercar fleet vehicles filtered by availability for
  // appointment_date + appointment_time + duration. The chosen vehicle is
  // persisted on the carwash booking AND a shadow rental row is inserted
  // in `bookings` so the calendar / availability checks block the supercar.
  interface SupercarFleetVehicle {
    id: string
    display_name: string
    plate: string | null
    daily_rate: number
    category: string | null
    status: string | null
    metadata: Record<string, unknown> | null
  }
  const [supercarFleet, setSupercarFleet] = useState<SupercarFleetVehicle[]>([])
  const [supercarFleetBookings, setSupercarFleetBookings] = useState<AvailabilityBooking[]>([])
  const [experienceVehicle, setExperienceVehicle] = useState<SupercarFleetVehicle | null>(null)
  // 2026-06-03: PRIME COURTESY DRIVE — flotta completa (qualsiasi veicolo
  // disponibile) + veicolo scelto come auto di cortesia. Stessa meccanica del
  // Supercar Experience: il veicolo scelto viene bloccato con una shadow rental
  // row per la finestra della cortesia (appuntamento + durata).
  const [courtesyFleet, setCourtesyFleet] = useState<SupercarFleetVehicle[]>([])
  const [courtesyVehicle, setCourtesyVehicle] = useState<SupercarFleetVehicle | null>(null)
  // 23/11/2026: auto di cortesia scelta tra le AUTO VERE (SceltaAutoCortesia):
  // veicolo, scheda/durata e finestra reale (parte quando l'auto e' libera).
  // Quando c'e', i vecchi percorsi per nome (Prime Courtesy / Supercar
  // Experience) restano spenti.
  const [cortesiaScelta, setCortesiaScelta] = useState<SceltaCortesia | null>(null)

  // Buffer for an edit-click blocked by the paid_wash_modify OTP gate.
  // Resumed by the useEffect below once the override is approved.
  const pendingEditBookingRef = useRef<CarWashBooking | null>(null)
  // Set quando il gate OTP per prenotazione_lavaggio_conferma viene aperto a
  // Salva. Quando l'OTP è approvato il useEffect ripete createBooking(force)
  // così l'operatore non deve premere di nuovo Salva.
  const pendingCreateBookingRef = useRef<{ force: boolean } | null>(null)
  // 2026-06-03: true quando il gate OTP auto-di-cortesia apre il modal, così il
  // resume hook ri-esegue handleSubmit dopo l'approvazione.
  const pendingCortesiaResumeRef = useRef<boolean>(false)
  // Set right before wash.delete OTP fires — so otpDetails can show full
  // booking context (customer, servizio, veicolo, importo, stato) to direzione.
  const pendingDeleteBookingRef = useRef<CarWashBooking | null>(null)

  // Centralized "Modifica" handler — gates paid/confirmed bookings behind OTP
  // (Valerio + Ilenia bypass server-side automatically).
  // Test bookings (vehicle plate starts with TEST / vehicle_name='test')
  // ALWAYS bypass — operatori QA non devono ricevere OTP per i test interni.
  function openEditBooking(booking: CarWashBooking, opts?: { skipOtpGate?: boolean }) {
    if (!opts?.skipOtpGate && !isTestBooking(booking)) {
      const PAID = ['paid', 'completed', 'succeeded']
      const CONFIRMED = ['confirmed', 'confermata', 'active', 'in_corso']
      const isPaid = PAID.includes((booking.payment_status || '').toLowerCase())
      const isConfirmed = CONFIRMED.includes((booking.status || '').toLowerCase())
      if ((isPaid || isConfirmed) && !override.hasOverride('paid_wash_modify')) {
        pendingEditBookingRef.current = booking
        override.requestOverride(
          'paid_wash_modify',
          'Modifica o spostamento di un lavaggio/meccanica pagato o confermato: serve OTP della direzione.',
          `wash_edit_${booking.id}`,
        )
        return
      }
    }
    setEditingBooking(booking)
  }

  // Resume edit once OTP has been approved.
  useEffect(() => {
    const pending = pendingEditBookingRef.current
    if (pending && override.overrideCodes.has('paid_wash_modify')) {
      pendingEditBookingRef.current = null
      openEditBooking(pending, { skipOtpGate: true })
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [override.overrideCodes])

  // Resume create booking once any OTP override is approved.
  // We retry createBooking as soon as the booking-confirmation override
  // (prenotazione_lavaggio_conferma) lands, even if Carta Punti is also
  // required. createBooking re-evaluates the carta_punti_lavaggio gate
  // itself and re-fires requestOverride — opening the SECOND modal so
  // the operator can chain through both OTPs.
  //
  // Previously we required BOTH confirmOk AND cartaPuntiOk in this gate,
  // which deadlocked the flow: after approving conferma, the effect did
  // nothing (cartaPuntiOk=false), the carta_punti gate never ran, and
  // the Salva button stayed stuck on "In attesa OTP…" forever.
  useEffect(() => {
    const pending = pendingCreateBookingRef.current
    if (!pending) return
    // 2026-07-23 BUG FIX: createBooking ha PIU' gate OTP in sequenza
    // (carwash_blocked_slot → prenotazione_lavaggio_conferma → carta_punti_lavaggio).
    // Prima si riprendeva SOLO su 'prenotazione_lavaggio_conferma': approvando
    // il blocco (carwash_blocked_slot) l'effetto non faceva nulla e il tasto
    // restava per sempre su "In attesa OTP…". Riprendiamo su QUALSIASI gate di
    // creazione approvato: createBooking ricontrolla i gate dall'alto, quello
    // appena approvato passa e o avanza al gate successivo (ri-settando pending)
    // o completa. L'effetto scatta solo quando overrideCodes CAMBIA (nuova
    // approvazione), quindi ogni approvazione avanza di un gate senza loop.
    const anyGateApproved =
      override.overrideCodes.has('carwash_blocked_slot') ||
      override.overrideCodes.has('carwash_data_passata') ||
      override.overrideCodes.has('prenotazione_lavaggio_conferma') ||
      override.overrideCodes.has('carta_punti_lavaggio')
    if (anyGateApproved) {
      pendingCreateBookingRef.current = null
      createBooking(pending.force)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [override.overrideCodes])

  // 2026-06-03: resume di handleSubmit quando l'OTP auto-di-cortesia
  // (cortesia_durata_extra) viene approvato. Il gate sta dentro handleSubmit
  // PRIMA della validazione slot, quindi ri-eseguiamo handleSubmit: il check
  // ora trova hasOverride('cortesia_durata_extra')=true e prosegue.
  useEffect(() => {
    if (override.overrideCodes.has('cortesia_durata_extra')
        && pendingCortesiaResumeRef.current) {
      pendingCortesiaResumeRef.current = false
      handleSubmit()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [override.overrideCodes])

  useEffect(() => {
    if (pendingForeignCategory && override.hasOverride('foreign_plate_carwash')) {
      setVehicleCategory(pendingForeignCategory)
      setClassificationSource('manual')
      setTargaVehicleInfo({
        brand: 'Targa Estera',
        model: pendingForeignCategory === 'urban' ? 'Urban' : 'Maxi',
      })
      setTargaNotFound(false)
      setShowForeignPlateModal(false)
      setPendingForeignCategory(null)
    }
  }, [override.overrideCodes, pendingForeignCategory, override])

  const now = new Date()
  const todayStr = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`

  const [primeFlex, setPrimeFlex] = useState(false)
  const PRIME_FLEX_PRICE = 4.90

  const [formData, setFormData] = useState({
    customer_id: '',
    service_name: '',
    appointment_date: todayStr,
    appointment_time: '',
    price_total: 0,
    payment_status: 'pending',
    payment_method: '' as string,
    amount_paid: '0',
    notes: ''
  })

  // Lettura del Credit Wallet: solo quando il metodo scelto e' il wallet e
  // c'e' un cliente selezionato. Lo stato vive accanto all'hook override.
  const metodoEWallet = isCreditWallet(formData.payment_method)

  // 17/09/2026 (direzione): col Credit Wallet il prelievo lo autorizza il
  // cliente con un codice via email. La richiesta parte appena si sceglie il
  // metodo (anche "Da saldare") e di nuovo al salvataggio se manca.
  // Hook condiviso con Prenotazioni: useAutorizzazioneWallet.
  const autWallet = useAutorizzazioneWallet({ onEmailSalvata: () => { loadData() } })
  useEffect(() => {
    let annullato = false
    if (!metodoEWallet || !formData.customer_id) {
      setSaldoWallet(null)
      setSaldoWalletInCaricamento(false)
      return
    }
    setSaldoWalletInCaricamento(true)
    // Lavaggio e meccanica sono lo stesso business: il credito vincolato
    // al lavaggio vale anche qui.
    leggiSaldoWallet(formData.customer_id, 'car_wash').then(r => {
      if (annullato) return
      setSaldoWallet(r)
      setSaldoWalletInCaricamento(false)
    })
    return () => { annullato = true }
  }, [metodoEWallet, formData.customer_id])

  const [bookingSearchQuery, setBookingSearchQuery] = useState('')
  // 2026-06-01: filtro periodo Da/A — filtra per appointment_date.
  const [bookingDateRange, setBookingDateRange] = useState<{ from: string; to: string }>({ from: '', to: '' })
  const bookingPassesDate = (b: { appointment_date?: string | null }): boolean => {
    if (!bookingDateRange.from && !bookingDateRange.to) return true
    const d = String(b.appointment_date || '').slice(0, 10)
    if (!d) return true
    if (bookingDateRange.from && d < bookingDateRange.from) return false
    if (bookingDateRange.to && d > bookingDateRange.to) return false
    return true
  }

  /**
   * Elenco lavaggi filtrato e a pagine (01/09/2026).
   *
   * Lo stesso filtro (periodo + ricerca) era scritto DUE volte dentro il JSX,
   * una per la tabella desktop e una per le card mobile: veniva rifatto su
   * tutte le 1500 prenotazioni a ogni render, anche solo digitando nel form.
   * E soprattutto entrambe le liste finivano nel DOM per intero, perche' le
   * card mobile sono nascoste con `lg:hidden` ma restano disegnate.
   *
   * Qui il filtro si calcola una volta sola e a schermo va una pagina: le
   * regole di selezione sono identiche a prima.
   */
  const lavaggiVisibili = useMemo(() => {
    const cercaAttiva = bookingSearchQuery.trim() !== ''
    return bookings.filter(booking => {
      if (!bookingPassesDate(booking)) return false
      if (!cercaAttiva) return true
      const bd = booking.booking_details || {}
      const cust = bd.customer || {}
      const bookingId = String(booking.id || '')
      const bookingCode = bookingId.substring(0, 8)
      // 02/10/2026: regola unica utils/ricerca. "DR7-2A37CACB" trova ancora
      // "dr72a37cacb" (trattini e spazi non contano), telefono per cifre.
      return corrispondeRicerca(bookingSearchQuery, [
        booking.customer_name, cust.fullName,
        booking.customer_email, cust.email,
        booking.customer_phone, cust.phone,
        booking.vehicle_name, booking.vehicle_plate,
        // la targa del lavaggio sta anche dentro booking_details (vedi elenco targhe)
        bd.vehicle_plate, bd.targa, bd.plate, bd.vehicle?.plate, bd.vehicle?.targa,
        bd.vehicleMakeModel, bd.vehicle?.makeModel,
        bookingId, `dr7${bookingCode}`,
      ])
    })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bookings, bookingSearchQuery, bookingDateRange.from, bookingDateRange.to])

  const LAVAGGI_PER_PAGINA = 25
  const [lavaggiPagina, setLavaggiPagina] = useState(1)
  useEffect(() => { setLavaggiPagina(1) }, [bookingSearchQuery, bookingDateRange.from, bookingDateRange.to])
  const lavaggiPaginati = useMemo(() => {
    const start = (lavaggiPagina - 1) * LAVAGGI_PER_PAGINA
    return lavaggiVisibili.slice(start, start + LAVAGGI_PER_PAGINA)
  }, [lavaggiVisibili, lavaggiPagina])
  useEffect(() => {
    const pagine = Math.max(1, Math.ceil(lavaggiVisibili.length / LAVAGGI_PER_PAGINA))
    if (lavaggiPagina > pagine) setLavaggiPagina(pagine)
  }, [lavaggiVisibili.length, lavaggiPagina])

  // Manual price override
  const [manualPrice, setManualPrice] = useState<string | null>(null)

  // Quick Edit Customer Modal State
  const [editModalOpen, setEditModalOpen] = useState(false)
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const [customerToEdit, setCustomerToEdit] = useState<any>(null)




  // Wizard computed values
  const getTotal = () => {
    let total = 0
    if (selectedService) {
      if (selectedService.price_unit === 'custom') {
        total += parseFloat(customPrice) || 0
      } else {
        total += selectedPriceOption?.price ?? selectedService.price
      }
    }
    for (const extra of selectedExtras) {
      const ep = extraPriceOptions[extra.id]
      const qty = extraQuantities[extra.id] || 1
      total += (ep?.price ?? extra.price) * qty
    }
    if (primeFlex) total += PRIME_FLEX_PRICE
    return total
  }

  const getFinalPrice = () => {
    if (manualPrice !== null && manualPrice !== '') {
      const parsed = parseFloat(manualPrice)
      return isNaN(parsed) ? getTotal() : parsed
    }
    return getTotal()
  }

  const getTotalDuration = () => {
    let duration = 0
    if (selectedService) {
      duration += selectedService.durationMinutes || parseDurationToMinutes(selectedService.duration)
    }
    for (const extra of selectedExtras) {
      const qty = extraQuantities[extra.id] || 1
      duration += (extra.durationMinutes || parseDurationToMinutes(extra.duration)) * qty
    }
    return duration
  }

  // Durata del SOLO lavaggio (servizio + extra "normali"), ESCLUSI gli experience
  // (Prime Courtesy Drive, Supercar/Icon Experience). Richiesta direzione
  // 2026-06-24: l'auto di cortesia E gli experience devono durare ESATTAMENTE
  // quanto il lavaggio scelto (es. lavaggio 45 min -> cortesia/experience 45 min),
  // non arrotondati all'ora ne' con una durata scelta a parte.
  const washServiceMin = (() => {
    let d = 0
    if (selectedService) d += selectedService.durationMinutes || parseDurationToMinutes(selectedService.duration)
    for (const extra of selectedExtras) {
      if (extra.category === 'experience') continue
      const qty = extraQuantities[extra.id] || 1
      d += (extra.durationMinutes || parseDurationToMinutes(extra.duration)) * qty
    }
    return d
  })()

  const buildServiceNames = () => {
    const parts: string[] = []
    if (selectedService) {
      let name = selectedService.name
      if (selectedPriceOption) name += ` (${selectedPriceOption.label})`
      parts.push(name)
    }
    for (const extra of selectedExtras) {
      let name = extra.name
      const ep = extraPriceOptions[extra.id]
      if (ep) name += ` (${ep.label})`
      const qty = extraQuantities[extra.id] || 1
      if (qty > 1) name += ` x${qty}`
      // I sedili scelti finiscono nel nome del servizio: e' il campo che
      // arriva su WhatsApp, in calendario e sulla scheda, dove sapere QUALI
      // sedili trattare conta quanto quanti.
      const seatNames = seatListLabel(extraSeats[extra.id] || [])
      if (seatNames) name += ` [${seatNames}]`
      parts.push(name)
    }
    if (primeFlex) parts.push('DR7 Flex')
    return parts.join(' + ')
  }

  // Edit modal computed values
  const getEditTotalDuration = () => {
    let d = 0
    if (editService) d += editService.durationMinutes || parseDurationToMinutes(editService.duration)
    for (const e of editExtras) {
      const qty = editExtraQuantities[e.id] || 1
      d += (e.durationMinutes || parseDurationToMinutes(e.duration)) * qty
    }
    return d
  }

  const getEditTotal = () => {
    let total = 0
    if (editService) total += editService.price
    for (const e of editExtras) {
      const ep = editExtraPriceOptions[e.id]
      const qty = editExtraQuantities[e.id] || 1
      total += (ep?.price ?? e.price) * qty
    }
    return total
  }

  const buildEditServiceNames = () => {
    const parts: string[] = []
    if (editService) parts.push(editService.name)
    for (const e of editExtras) {
      const ep = editExtraPriceOptions[e.id]
      const qty = editExtraQuantities[e.id] || 1
      let name = e.name
      if (ep) name += ` (${ep.label})`
      if (qty > 1) name += ` x${qty}`
      const seatNames = seatListLabel(editExtraSeats[e.id] || [])
      if (seatNames) name += ` [${seatNames}]`
      parts.push(name)
    }
    return parts.join(' + ')
  }

  const resetWizard = () => {
    setCurrentStep(0)
    setSelectedService(null)
    setSelectedPriceOption(null)
    setSelectedExtras([])
    setExtraPriceOptions({})
    setExtraQuantities({})
    setExtraSeats({})
    setManualPrice(null)
    setCustomPrice('')
    setPrimeFlex(false)
    setVehiclePlate('')
    setVehicleMakeModel('')
    setVehicleCategory(null)
    setExperienceVehicle(null)
    setCortesiaScelta(null)
    setClassificationSource(null)
    setLookingUpTarga(false)
    setTargaVehicleInfo(null)
    setConfirmBooking(false)
    setFormData({
      customer_id: '',
      service_name: '',
      appointment_date: todayStr,
      appointment_time: '',
      price_total: 0,
      payment_status: 'pending',
      payment_method: '',
      amount_paid: '0',
      notes: ''
    })
  }

  // Service filtering
  const categoryLabels: Record<string, string> = {
    urban: 'URBAN CLASS',
    maxi: 'MAXI CLASS',
    extra: 'EXTRA CARE',
    moto: 'MOTO',
    experience: 'EXPERIENCE',
    tech: 'TECH SERVICE'
  }

  // Fixed service numbers matching the flyer/marketing material
  const SERVICE_NUMBER: Record<string, number> = {
    'interior clean': 1, 'exterior clean': 2, 'full clean': 3, 'full clean n2': 4,
    'top shine': 5, 'vip experience': 6, 'luxury detail': 7, 'absolute detail': 8,
    'child care': 9, 'engine clean': 10, 'glass care': 11, 'odor control': 12,
    'pet clean': 13, 'plastic refresh': 14, 'quick shine': 15, 'rim care': 16,
    'seat clean': 17, 'seat protect': 18, 'moto essential': 19, 'courtesy drive': 20,
    'supercar experience': 21, 'icon experience': 22, 'brake service': 23,
    'battery swap': 24, 'wiper service': 25, 'headlight restore': 26,
  }
  const getServiceNum = (name: string) => {
    const lower = name.toLowerCase()
    // Try exact match first, then strip "prime " prefix
    return SERVICE_NUMBER[lower] || SERVICE_NUMBER[lower.replace('prime ', '')] || ''
  }

  // Test vehicles that skip API targa lookup (no credits needed)
  const TEST_VEHICLES: Record<string, { brand: string; model: string; year: string; fuel: string; powerCV: string; makeModel: string; category: VehicleCategory }> = {
    'TEST000': { brand: 'Fiat', model: 'Panda', year: '2023', fuel: 'Benzina', powerCV: '70', makeModel: 'Fiat Panda', category: 'urban' as VehicleCategory },
    'TEST002': { brand: 'BMW', model: 'X5', year: '2024', fuel: 'Diesel', powerCV: '286', makeModel: 'BMW X5', category: 'maxi' as VehicleCategory },
  }

  // Targa lookup handler
  async function handleTargaLookup() {
    if (vehiclePlate.length < 5 || lookingUpTarga) return
    setLookingUpTarga(true)
    setTargaVehicleInfo(null)

    // Check test vehicles first (no API call)
    const upperPlate = vehiclePlate.toUpperCase().trim()
    const testVehicle = TEST_VEHICLES[upperPlate]
    if (testVehicle) {
      setTargaVehicleInfo({ brand: testVehicle.brand, model: testVehicle.model, year: testVehicle.year, fuel: testVehicle.fuel, powerCV: testVehicle.powerCV })
      setVehicleMakeModel(testVehicle.makeModel)
      setVehicleCategory(testVehicle.category)
      setClassificationSource('local')
      setLookingUpTarga(false)
      return
    }

    try {
      const response = await fetch('/.netlify/functions/lookup-targa', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ targa: vehiclePlate }),
      })
      if (!response.ok) {
        const err = await response.json().catch(() => ({}))
        toast.error((err.error || 'Targa non trovata') + ' — richiedi autorizzazione per procedere')
        setTargaNotFound(true)
        setLookingUpTarga(false)
        return
      }
      setTargaNotFound(false)
      const data = await response.json()
      setTargaVehicleInfo({
        brand: data.brand,
        model: data.model,
        year: data.year,
        fuel: data.fuel,
        powerCV: data.powerCV,
      })
      // Auto-fill make/model and classify
      if (data.makeModel) {
        setVehicleMakeModel(data.makeModel)
        // Auto-classify
        const localResult = classifyVehicleLocally(data.makeModel)
        if (localResult) {
          setVehicleCategory(localResult.category)
          setClassificationSource('local')
        } else {
          // Fallback to API classification
          classifyVehicle(data.makeModel).then(result => {
            setVehicleCategory(result.category)
            setClassificationSource(result.source === 'local' ? 'local' : 'api')
          })
        }
      }
    } catch (err) {
      console.error('Targa lookup error:', err)
      toast.error('Errore nella ricerca targa')
    } finally {
      setLookingUpTarga(false)
    }
  }

  const filteredByTab = carWashServices.filter(s => s.main_tab === selectedMainTab)
  // Filter main services by vehicle category if classified
  const mainServices = filteredByTab.filter(s => {
    if (s.category === 'extra' || s.category === 'experience') return false
    // Moto mode: only show moto services
    if (vehicleCategory === 'moto') return s.category === 'moto'
    // 11/11/2026 — Furgone: listino proprio come la moto (categoria `furgone`
    // del Catalogo Lavaggio). Prima un furgone si prenotava come Maxi e
    // pagava il prezzo auto.
    if (vehicleCategory === 'furgone') return s.category === 'furgone'
    // If vehicle is classified (urban/maxi), only show matching services
    if (vehicleCategory && (s.category === 'urban' || s.category === 'maxi')) {
      return s.category === vehicleCategory
    }
    // Hide moto from general view (must be explicitly selected)
    if (s.category === 'moto' || s.category === 'furgone') return false
    return true
  })
  // 2026-06-04: separa gli EXPERIENCE (Prime Courtesy Drive, Supercar, Icon)
  // dagli extra normali. Gli Experience vanno scelti nell'ULTIMO step (dopo
  // data+ora) così la disponibilità del veicolo è reale. Gli extra normali
  // (cera, cerchi, nano, ...) restano nello step Extra.
  const normalExtraServices = filteredByTab.filter(s => s.category === 'extra')
  const experienceServices = filteredByTab.filter(s => s.category === 'experience')
  // 23/11/2026: scelta dell'auto di cortesia = una sola scheda experience nel
  // carrello, con la durata scelta. Il prezzo resta quello del catalogo.
  const scegliCortesia = useCallback((sc: SceltaCortesia | null) => {
    setCortesiaScelta(sc)
    const idsExp = new Set(carWashServices.filter(x => x.category === 'experience').map(x => x.id))
    setSelectedExtras(prev => {
      const senza = prev.filter(x => !idsExp.has(x.id))
      if (!sc) return senza.length === prev.length ? prev : senza
      const scheda = carWashServices.find(x => x.id === sc.scheda.id)
      return scheda ? [...senza, scheda] : senza
    })
    setExtraPriceOptions(prev => {
      const n = { ...prev }
      let cambiato = false
      for (const id of Object.keys(n)) if (idsExp.has(id)) { delete n[id]; cambiato = true }
      if (sc) { n[sc.scheda.id] = sc.opzione; cambiato = true }
      return cambiato ? n : prev
    })
  }, [carWashServices])

  const servicesByCategory = mainServices.reduce<Record<string, CarWashService[]>>((acc, s) => {
    if (!acc[s.category]) acc[s.category] = []
    acc[s.category].push(s)
    return acc
  }, {})

  // ─── Supercar Experience helpers ───────────────────────────────────
  // True when the selected EXTRA includes a "Supercar Experience" or
  // "Icon Experience" entry. Both experiences book a real supercar from
  // the fleet for the chosen duration (price_options: 1h/2h/.../7h).
  const SUPERCAR_EXPERIENCE_RE = /supercar\s*experience|icon\s*experience/i
  const supercarExperienceExtra = cortesiaScelta ? undefined : selectedExtras.find(e => SUPERCAR_EXPERIENCE_RE.test(e.name))
  const supercarExperienceOption = supercarExperienceExtra
    ? extraPriceOptions[supercarExperienceExtra.id] || null
    : null
  // Two experience tiers, each with its own fleet:
  //   - SUPERCAR EXPERIENCE  → vehicles.category = exotic / supercar / supercars
  //   - ICON EXPERIENCE      → hypercars (top-tier; vehicles.category contains
  //                            "hyper" or equals icon/icons)
  // We detect by the extra's name so the picker can load the right pool.
  const experienceTier: 'supercar' | 'hypercar' | null = supercarExperienceExtra
    ? (/icon\s*experience/i.test(supercarExperienceExtra.name) ? 'hypercar' : 'supercar')
    : null
  // Durata Experience = durata del LAVAGGIO scelto (richiesta direzione
  // 2026-06-24): Supercar/Icon Experience durano quanto il lavaggio. Fallback
  // all'opzione prezzo (1h/2h/...) se non c'e' un lavaggio con durata.
  const supercarExperienceDurationMin = (() => {
    if (!supercarExperienceExtra) return 0
    if (washServiceMin > 0) return washServiceMin
    if (!supercarExperienceOption) return 0
    const lbl = supercarExperienceOption.label.toLowerCase().trim()
    const hMatch = lbl.match(/(\d+(?:[.,]\d+)?)\s*h/)
    if (hMatch) return Math.round(parseFloat(hMatch[1].replace(',', '.')) * 60)
    const mMatch = lbl.match(/(\d+)\s*min/)
    if (mMatch) return parseInt(mMatch[1])
    return 60 // safe default 1h
  })()
  // Window the supercar will be blocked for: appointment time + duration.
  const supercarExperienceWindow = (() => {
    if (!supercarExperienceExtra || !supercarExperienceOption) return null
    if (!formData.appointment_date || !formData.appointment_time) return null
    const [y, mo, d] = formData.appointment_date.split('-').map(Number)
    const [h, m] = formData.appointment_time.split(':').map(Number)
    const start = new Date(y, mo - 1, d, h, m, 0)
    if (isNaN(start.getTime())) return null
    const end = new Date(start.getTime() + supercarExperienceDurationMin * 60_000)
    const fmtTime = (dt: Date) => `${String(dt.getHours()).padStart(2, '0')}:${String(dt.getMinutes()).padStart(2, '0')}`
    const fmtDate = (dt: Date) => `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}-${String(dt.getDate()).padStart(2, '0')}`
    return {
      pickupDate: fmtDate(start),
      pickupTime: fmtTime(start),
      returnDate: fmtDate(end),
      returnTime: fmtTime(end),
      durationMin: supercarExperienceDurationMin,
    }
  })()

  // ─── PRIME COURTESY DRIVE (auto di cortesia) ────────────────────────────
  // 2026-06-03: l'auto di cortesia deve durare quanto il LAVAGGIO, arrotondato
  // all'ora superiore (45min→1h, lavaggio<1h→1h, 2h→2h, 2h10→3h). L'admin può
  // alzare la durata oltre quella del lavaggio, ma in quel caso (o in caso di
  // conflitto auto) serve l'OTP direzionale (cortesia_durata_extra /
  // carwash_slot_occupied). L'extra è "Prime Courtesy Drive" con price_options
  // 1h..7h, distinto da Supercar/Icon Experience.
  const PRIME_COURTESY_RE = /prime\s*courtesy|courtesy\s*drive|auto\s*(di\s*)?cortesia/i
  const primeCourtesyExtra = cortesiaScelta ? undefined : selectedExtras.find(e => PRIME_COURTESY_RE.test(e.name))
  const primeCourtesyOption = primeCourtesyExtra
    ? extraPriceOptions[primeCourtesyExtra.id] || null
    : null
  // Minuti scelti per la cortesia (dall'opzione Nh selezionata).
  const courtesyChosenMin = (() => {
    if (!primeCourtesyOption) return 0
    const lbl = primeCourtesyOption.label.toLowerCase().trim()
    const hMatch = lbl.match(/(\d+(?:[.,]\d+)?)\s*h/)
    if (hMatch) return Math.round(parseFloat(hMatch[1].replace(',', '.')) * 60)
    const mMatch = lbl.match(/(\d+)\s*min/)
    if (mMatch) return parseInt(mMatch[1])
    return 60
  })()
  // Durata del SOLO lavaggio (totale meno i minuti della cortesia stessa, così
  // la cortesia non "gonfia" il proprio target).
  const washOnlyMin = (() => {
    const total = getTotalDuration()
    return Math.max(0, total - courtesyChosenMin)
  })()
  // Ore di cortesia AUTO = ceil(lavaggio/60), minimo 1h. ceil solo se SUPERA
  // l'ora intera (60min→1h, 61min→2h) — confermato da direzione.
  const courtesyAutoHours = Math.max(1, Math.ceil(washOnlyMin / 60))
  const courtesyAutoMin = courtesyAutoHours * 60
  // L'admin ha scelto PIÙ ore di cortesia del lavaggio → richiede OTP.
  const courtesyExceedsWash = !!primeCourtesyExtra && courtesyChosenMin > courtesyAutoMin

  // Finestra in cui l'auto di cortesia è impegnata: appuntamento + durata
  // cortesia scelta (o auto). Usata per filtrare la disponibilità e per la
  // shadow rental row di blocco.
  const courtesyWindow = (() => {
    if (!primeCourtesyExtra) return null
    if (!formData.appointment_date || !formData.appointment_time) return null
    // Durata cortesia = durata del LAVAGGIO scelto (es. 45 min lavaggio -> 45
    // min cortesia). Fallback alla durata scelta/auto solo se non c'e' un
    // lavaggio con durata. Richiesta direzione 2026-06-24.
    const durMin = washServiceMin > 0 ? washServiceMin : (courtesyChosenMin > 0 ? courtesyChosenMin : courtesyAutoMin)
    const [y, mo, d] = formData.appointment_date.split('-').map(Number)
    const [h, m] = formData.appointment_time.split(':').map(Number)
    const start = new Date(y, mo - 1, d, h, m, 0)
    if (isNaN(start.getTime())) return null
    const end = new Date(start.getTime() + durMin * 60_000)
    const fmtTime = (dt: Date) => `${String(dt.getHours()).padStart(2, '0')}:${String(dt.getMinutes()).padStart(2, '0')}`
    const fmtDate = (dt: Date) => `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}-${String(dt.getDate()).padStart(2, '0')}`
    return {
      pickupDate: fmtDate(start), pickupTime: fmtTime(start),
      returnDate: fmtDate(end), returnTime: fmtTime(end),
      durationMin: durMin,
    }
  })()

  // Carica TUTTA la flotta quando la cortesia è selezionata (qualsiasi veicolo
  // disponibile può essere auto di cortesia). Esclude i veicoli retired.
  useEffect(() => {
    if (!primeCourtesyExtra) {
      if (courtesyFleet.length > 0) setCourtesyFleet([])
      if (courtesyVehicle) setCourtesyVehicle(null)
      return
    }
    let cancelled = false
    ;(async () => {
      const { data, error } = await supabase
        .from('vehicles')
        .select('id, display_name, plate, daily_rate, category, status, metadata')
        .neq('status', 'retired')
        .order('display_name', { ascending: true })
      if (cancelled) return
      if (error) {
        console.error('[CarWashBookingsTab] failed to load courtesy fleet:', error)
        return
      }
      setCourtesyFleet((data || []) as SupercarFleetVehicle[])
    })()
    return () => { cancelled = true }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [primeCourtesyExtra?.id])

  // Auto-seleziona l'opzione Nh della cortesia = durata lavaggio (ceil ora).
  // Parte quando l'admin aggiunge l'extra cortesia o cambia la durata lavaggio,
  // SOLO se non ha ancora scelto un'opzione (così non sovrascrive un override
  // manuale dell'admin verso l'alto). Cerca l'opzione il cui label = "{Nh}".
  useEffect(() => {
    if (!primeCourtesyExtra) return
    if (extraPriceOptions[primeCourtesyExtra.id]) return // admin ha già scelto
    const opts = primeCourtesyExtra.price_options || []
    if (opts.length === 0) return
    const targetLbl = `${courtesyAutoHours}h`
    const match = opts.find(o => o.label.toLowerCase().replace(/\s/g, '') === targetLbl)
      || opts.find(o => {
        const m = o.label.toLowerCase().match(/(\d+)\s*h/)
        return m && parseInt(m[1]) === courtesyAutoHours
      })
    if (match) {
      setExtraPriceOptions(prev => ({ ...prev, [primeCourtesyExtra.id]: match }))
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [primeCourtesyExtra?.id, courtesyAutoHours])

  // Load fleet for the active experience tier (supercar OR hypercar).
  // Re-runs whenever the tier changes so toggling between Supercar and
  // Icon Experience swaps the underlying fleet correctly. Empty array on
  // tier change so the previous tier's cars don't leak into the picker.
  //
  // Category matching:
  //   - supercar tier  → category ILIKE %supercar% OR equals exotic (any case)
  //   - hypercar tier  → category ILIKE %hyper% OR equals icon/icons (any case)
  //   Both queries are case-insensitive so renamed categories
  //   ("Supercars", "Hypercar", "ICON") still match.
  // 2026-05-27: carica le prenotazioni lavaggio gia' presenti sulla data
  // selezionata cosi' il dropdown puo' disabilitare gli slot occupati prima
  // del submit. Esclude 'Lavaggio Rientro' (interno) e gli stati cancellati.
  useEffect(() => {
    if (!formData.appointment_date) {
      setBusyBookingsOnDate([])
      return
    }
    let cancelled = false
    ;(async () => {
      const { data, error } = await supabase
        .from('bookings')
        .select('id, customer_name, appointment_time, service_name, duration_minutes')
        .eq('service_type', 'car_wash')
        .not('status', 'in', '(cancelled,annullata,expired,completed,completata)')
        .gte('appointment_date', formData.appointment_date)
        .lte('appointment_date', `${formData.appointment_date}T23:59:59`)
        .neq('customer_name', 'Lavaggio Rientro')
      if (cancelled) return
      if (error) {
        console.error('[CarWashBookingsTab] busy-slots fetch error:', error)
        setBusyBookingsOnDate([])
        return
      }
      // In editing mode, exclude the booking being edited (otherwise it
      // would block its own slot).
      const filtered = (data || []).filter(b => !editingBooking || b.id !== editingBooking.id)
      setBusyBookingsOnDate(filtered)
    })()
    return () => { cancelled = true }
  }, [formData.appointment_date, editingBooking])

  useEffect(() => {
    if (!experienceTier) {
      if (supercarFleet.length > 0) setSupercarFleet([])
      return
    }
    let cancelled = false
    ;(async () => {
      const filter = experienceTier === 'hypercar'
        ? 'category.ilike.%hyper%,category.eq.icon,category.eq.Icon,category.eq.ICON,category.eq.icons,category.eq.Icons'
        : 'category.ilike.%supercar%,category.eq.exotic,category.eq.Exotic,category.eq.EXOTIC'
      const { data, error } = await supabase
        .from('vehicles')
        .select('id, display_name, plate, daily_rate, category, status, metadata')
        .or(filter)
        .neq('status', 'retired')
        .order('display_name', { ascending: true })
      if (cancelled) return
      if (error) {
        console.error(`[CarWashBookingsTab] failed to load ${experienceTier} fleet:`, error)
        return
      }
      console.log(`[${experienceTier === 'hypercar' ? 'Icon' : 'Supercar'} Experience] loaded ${data?.length || 0} ${experienceTier}s from fleet`)
      setSupercarFleet((data || []) as SupercarFleetVehicle[])
    })()
    return () => { cancelled = true }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [experienceTier])

  // Load existing bookings overlapping the experience window so we can
  // mark each supercar card as "Disponibile" / "Occupato".
  useEffect(() => {
    if (!supercarExperienceWindow || supercarFleet.length === 0) return
    let cancelled = false
    ;(async () => {
      // Pull a generous window around the experience day so any same-car
      // adjacent booking is included.
      const start = romeDateFromParts(supercarExperienceWindow.pickupDate)
      const end = romeDateFromParts(supercarExperienceWindow.returnDate, '23:59', 59)
      start.setDate(start.getDate() - 1)
      end.setDate(end.getDate() + 1)
      const { data, error } = await supabase
        .from('bookings')
        .select('id,vehicle_id,vehicle_plate,vehicle_name,customer_name,pickup_date,dropoff_date,status,service_type,payment_method,payment_status')
        .lt('pickup_date', end.toISOString())
        .gt('dropoff_date', start.toISOString())
      if (cancelled) return
      if (error) {
        console.error('[CarWashBookingsTab] failed to load bookings for supercar window:', error)
        return
      }
      setSupercarFleetBookings((data || []) as AvailabilityBooking[])
    })()
    return () => { cancelled = true }
  }, [
    supercarExperienceWindow?.pickupDate,
    supercarExperienceWindow?.pickupTime,
    supercarExperienceWindow?.returnDate,
    supercarExperienceWindow?.returnTime,
    supercarFleet.length,
  ])

  // 2026-06-03: prenotazioni nella finestra della cortesia, per filtrare la
  // disponibilità dei veicoli nel picker auto di cortesia.
  const [courtesyFleetBookings, setCourtesyFleetBookings] = useState<AvailabilityBooking[]>([])
  useEffect(() => {
    if (!courtesyWindow || courtesyFleet.length === 0) { setCourtesyFleetBookings([]); return }
    let cancelled = false
    ;(async () => {
      const start = romeDateFromParts(courtesyWindow.pickupDate)
      const end = romeDateFromParts(courtesyWindow.returnDate, '23:59', 59)
      start.setDate(start.getDate() - 1)
      end.setDate(end.getDate() + 1)
      const { data, error } = await supabase
        .from('bookings')
        .select('id,vehicle_id,vehicle_plate,vehicle_name,customer_name,pickup_date,dropoff_date,status,service_type,payment_method,payment_status')
        .lt('pickup_date', end.toISOString())
        .gt('dropoff_date', start.toISOString())
      if (cancelled) return
      if (error) { console.error('[CarWashBookingsTab] courtesy window bookings load failed:', error); return }
      setCourtesyFleetBookings((data || []) as AvailabilityBooking[])
    })()
    return () => { cancelled = true }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [courtesyWindow?.pickupDate, courtesyWindow?.pickupTime, courtesyWindow?.returnDate, courtesyWindow?.returnTime, courtesyFleet.length])

  // 2026-06-05: il conflitto del veicolo di cortesia NON richiede più OTP né
  // blocca il salvataggio. Il blocco è una shadow row con is_courtesy_block +
  // allow_double_booking, quindi può sovrapporsi liberamente. L'OTP resta solo
  // per la regola "durata cortesia > lavaggio" (courtesyExceedsWash). Il picker
  // mostra comunque le auto occupate come "Occupata" ma restano selezionabili.

  // Reset chosen vehicle when the experience extra is removed or the
  // duration option changes (the previously-picked car may now be busy).
  useEffect(() => {
    if (!supercarExperienceExtra || !supercarExperienceOption) {
      if (experienceVehicle) setExperienceVehicle(null)
    }
  }, [supercarExperienceExtra, supercarExperienceOption, experienceVehicle])



  async function openEditCustomer(customerId: string) {
    if (!customerId) return
    try {
      const { data, error } = await supabase
        .from('customers_extended')
        .select('*')
        .eq('id', customerId)
        .single()

      if (error) throw error
      if (data) {
        setCustomerToEdit(data)
        setEditModalOpen(true)
      }
    } catch (error) {
      console.error('Error fetching customer for edit:', error)
      toast.error("Impossibile caricare i dati del cliente per la modifica.")
    }
  }

  useEffect(() => {
    loadData()

    // 2026-10-05: il canale ascolta TUTTA la tabella bookings (anche i
    // noleggi) e ogni evento rileggeva prenotazioni lavaggio + clienti +
    // catalogo (~2,3 MB). Un salvataggio ne genera spesso diversi di fila
    // (riga principale, blocchi cortesia/supercar, fattura): ora gli eventi
    // ravvicinati si raccolgono in UNA sola rilettura dopo 800 ms. Stessi
    // dati a video, solo meno giri ripetuti.
    let ricaricaTimer: ReturnType<typeof setTimeout> | null = null
    const ricaricaRaggruppata = () => {
      if (ricaricaTimer) clearTimeout(ricaricaTimer)
      ricaricaTimer = setTimeout(() => { ricaricaTimer = null; loadData() }, 800)
    }

    // Real-time subscription for new bookings, catalog price changes, AND new customers
    const subscription = supabase
      .channel('carwash-bookings-updates')
      .on('postgres_changes',
        { event: '*', schema: 'public', table: 'bookings' },
        (payload) => {
          logger.log('🔄 CarWashBookingsTab: Real-time update received', payload)
          ricaricaRaggruppata()
        }
      )
      .on('postgres_changes',
        { event: '*', schema: 'public', table: 'car_wash_services' },
        (payload) => {
          logger.log('🔄 CarWashBookingsTab: Catalog price update received', payload)
          ricaricaRaggruppata()
        }
      )
      .on('postgres_changes',
        { event: '*', schema: 'public', table: 'customers_extended' },
        () => ricaricaRaggruppata()
      )
      .subscribe()

    return () => {
      if (ricaricaTimer) clearTimeout(ricaricaTimer)
      subscription.unsubscribe()
    }
  }, [])

  // Handle initial data from calendar
  useEffect(() => {
    if (initialData && initialData.appointmentDate && initialData.appointmentTime) {
      setFormData(prev => ({
        ...prev,
        appointment_date: initialData.appointmentDate!,
        appointment_time: initialData.appointmentTime!
      }))
      formSubmittedRef.current = false
      setShowForm(true)
      if (onDataConsumed) {
        onDataConsumed()
      }
    }
  }, [initialData, onDataConsumed])

  // Populate edit service/extras when editing a booking.
  //
  // BUG-FIX: gate the populate logic on the booking's ID changing — not on
  // the editingBooking object itself. The form fields call
  // `setEditingBooking({...editingBooking, customer_name: e.target.value})`
  // which creates a NEW object reference on every keystroke. Without the ID
  // gate this effect re-ran on every keystroke and re-hydrated
  // editService/editExtras/editExtraPriceOptions/editExtraQuantities from
  // the original cartItems — so any selection change the operator made
  // (added/removed extra, changed quantity, etc.) was overwritten the next
  // time they typed into ANY field. The visible symptom was "modify booking
  // resets everything I just changed".
  //
  // Solution: track the last initialized booking ID in a ref. We only
  // re-run the populate logic when the ID changes (operator opens a
  // different booking) or when the catalog finishes loading for the first
  // time. Subsequent re-renders triggered by typing leave the edit state
  // alone.
  const lastInitializedBookingIdRef = useRef<string | null>(null)
  useEffect(() => {
    if (!editingBooking) {
      lastInitializedBookingIdRef.current = null
      setEditService(null)
      setEditExtras([])
      setEditExtraPriceOptions({})
      setEditExtraQuantities({})
      setEditExtraSeats({})
      return
    }
    if (carWashServices.length === 0) return
    if (lastInitializedBookingIdRef.current === editingBooking.id) return
    lastInitializedBookingIdRef.current = editingBooking.id

    const cartItems = leggiServiziPrenotati(editingBooking.booking_details)
    if (cartItems.length === 0) {
      setEditService(null)
      setEditExtras([])
      setEditExtraPriceOptions({})
      setEditExtraQuantities({})
      setEditExtraSeats({})
      return
    }
    const mainItem = cartItems[0]
    const found = carWashServices.find((s: CarWashService) => s.id === mainItem.serviceId) || null
    setEditService(found)
    const extras: CarWashService[] = []
    const priceOpts: Record<string, { label: string; price: number }> = {}
    const qtys: Record<string, number> = {}
    const seatsByExtra: Record<string, string[]> = {}
    for (let i = 1; i < cartItems.length; i++) {
      const item = cartItems[i]
      const foundExtra = carWashServices.find((s: CarWashService) => s.id === item.serviceId)
      if (foundExtra) {
        extras.push(foundExtra)
        if (item.option && item.price !== foundExtra.price) {
          priceOpts[foundExtra.id] = { label: item.option, price: item.price }
        }
        if (item.quantity && item.quantity > 1) {
          qtys[foundExtra.id] = item.quantity
        }
        // Sedili scelti sulla pianta (dal sito o dal gestionale): senza
        // questo, riaprendo la prenotazione le sigle sparivano al salvataggio.
        const seats = normalizeSeats(item.seats)
        if (seats.length) {
          seatsByExtra[foundExtra.id] = seats
          qtys[foundExtra.id] = seats.length
        }
      }
    }
    setEditExtras(extras)
    setEditExtraPriceOptions(priceOpts)
    setEditExtraQuantities(qtys)
    setEditExtraSeats(seatsByExtra)
  }, [editingBooking, carWashServices])

  // ── Gestione lista targhe suggerite ────────────────────────────────────────
  const normPlate = (p: string) => String(p || '').toUpperCase().replace(/\s+/g, '').trim()

  // Carica le targhe nascoste (condivise via app_settings).
  useEffect(() => {
    (async () => {
      const { data } = await supabase.from('app_settings').select('value').eq('key', 'carwash_hidden_plates').maybeSingle()
      if (data?.value) {
        try {
          const arr = JSON.parse(data.value)
          if (Array.isArray(arr)) setHiddenPlates(new Set(arr.map((p: string) => normPlate(p))))
        } catch { /* valore non valido — ignora */ }
      }
    })()
  }, [])

  async function persistHiddenPlates(next: Set<string>) {
    const { error } = await supabase.from('app_settings').upsert(
      { key: 'carwash_hidden_plates', value: JSON.stringify([...next]), updated_at: new Date().toISOString() },
      { onConflict: 'key' },
    )
    if (error) throw error
  }

  // Elimina dalla lista = nascondi dai suggerimenti (non tocca le prenotazioni).
  async function hidePlateFromList(plate: string) {
    const norm = normPlate(plate)
    const prev = hiddenPlates
    const next = new Set(prev); next.add(norm)
    setHiddenPlates(next)
    try { await persistHiddenPlates(next); toast.success(`Targa ${norm} rimossa dai suggerimenti`) }
    catch { setHiddenPlates(prev); toast.error('Errore: targa non rimossa') }
  }

  // Ripristina tutte le targhe nascoste.
  async function restoreHiddenPlates() {
    const prev = hiddenPlates
    setHiddenPlates(new Set())
    try { await persistHiddenPlates(new Set()); toast.success('Targhe nascoste ripristinate') }
    catch { setHiddenPlates(prev); toast.error('Errore nel ripristino') }
  }

  // Modifica = aggiorna targa E/O nome cliente su TUTTE le prenotazioni carwash
  // che hanno la (vecchia) targa.
  async function renamePlateEverywhere(oldPlate: string, newRaw: string, newCustomerRaw?: string) {
    const oldNorm = normPlate(oldPlate)
    const newNorm = normPlate(newRaw)
    const newCustomer = (newCustomerRaw ?? '').trim()
    if (!newNorm) { toast.error('Targa non valida'); return }
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const matchesPre = (bookings as any[]).filter((b) => {
      const bd = b.booking_details || {}
      const p = normPlate(b.vehicle_plate || bd.vehicle_plate || bd.targa || bd.plate || bd.vehicle?.plate || bd.vehicle?.targa || '')
      return p === oldNorm
    })
    const currentCustomer = (matchesPre[0]?.customer_name || matchesPre[0]?.booking_details?.customer?.fullName || '').trim()
    const plateChanged = newNorm !== oldNorm
    const customerChanged = !!newCustomer && newCustomer !== currentCustomer
    if (!plateChanged && !customerChanged) { setEditingPlate(null); setEditPlateValue(''); setEditCustomerValue(''); return }
    setPlateActionBusy(true)
    try {
      if (matchesPre.length === 0) { toast.error('Nessuna prenotazione con questa targa'); setPlateActionBusy(false); return }
      for (const b of matchesPre) {
        const bd = { ...(b.booking_details || {}) }
        if (plateChanged) {
          if (normPlate(bd.vehicle_plate) === oldNorm) bd.vehicle_plate = newNorm
          if (normPlate(bd.targa) === oldNorm) bd.targa = newNorm
          if (normPlate(bd.plate) === oldNorm) bd.plate = newNorm
          if (bd.vehicle) {
            const v = { ...bd.vehicle }
            if (normPlate(v.plate) === oldNorm) v.plate = newNorm
            if (normPlate(v.targa) === oldNorm) v.targa = newNorm
            bd.vehicle = v
          }
        }
        if (customerChanged) {
          if (bd.customer) bd.customer = { ...bd.customer, fullName: newCustomer }
        }
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const update: any = { booking_details: bd }
        if (plateChanged) update.vehicle_plate = newNorm
        if (customerChanged) update.customer_name = newCustomer
        const { error } = await supabase.from('bookings').update(update).eq('id', b.id)
        if (error) throw error
      }
      const parts = [
        plateChanged ? `targa ${oldNorm} → ${newNorm}` : '',
        customerChanged ? `cliente → ${newCustomer}` : '',
      ].filter(Boolean).join(', ')
      toast.success(`${parts} aggiornato su ${matchesPre.length} prenotazion${matchesPre.length === 1 ? 'e' : 'i'}`)
      setEditingPlate(null); setEditPlateValue(''); setEditCustomerValue('')
      await loadData()
    } catch {
      toast.error('Errore aggiornamento')
    } finally {
      setPlateActionBusy(false)
    }
  }

  async function loadData() {
    setLoading(true)
    try {
      // 02/09/2026 - queste tre letture erano IN FILA, quindi il tempo di
      // apertura del tab era la loro somma. Nessuna dipende dalle altre:
      // partono insieme e si aspetta la piu' lenta. Stesse tre query, stesso
      // ordine di controllo degli errori piu' sotto.
      //
      // `.then(r => r)` fa partire davvero la query: senza, supabase-js la
      // tiene ferma fino all'await e le letture tornerebbero in fila.
      // 2026-10-05: paginata (fetchAllRows). Oggi sono 535 righe, ma senza
      // range() a quota 1000 PostgREST avrebbe tagliato in silenzio i lavaggi
      // piu' vecchi. `id` come secondo ordinamento rende stabili le pagine.
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const bookingsPromise = fetchAllRows<any>((from, to) => supabase
        .from('bookings')
        .select('*')
        .eq('service_type', 'car_wash')
        .neq('customer_name', 'Lavaggio Rientro')
        .order('created_at', { ascending: false })
        .order('id', { ascending: true })
        .range(from, to))

      // Load customers via Netlify function (bypasses RLS, paginates beyond 1000 limit)
      //
      // ?fields=picker: di ogni cliente questo tab tiene id, nome, email e
      // telefono - quattro campi, ricavati da nove colonne. Chiedeva la riga
      // intera: 5,13 MB misurati in produzione su 2059 clienti contro 0,65 MB.
      // Le nove colonne che servono sono TUTTE nell'elenco ridotto, quindi
      // non cambia un solo nome a video: cambia solo quanto pesa la risposta.
      const customersPromise = (async () => {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        let rows: any[] = []
        try {
          const custResponse = await authFetch('/.netlify/functions/list-customers?fields=picker')
          const custResult = await custResponse.json()
          if (custResponse.ok && custResult.customers) {
            rows = custResult.customers
          }
        } catch (custErr) {
          console.error('Failed to load customers via function:', custErr)
        }
        return rows
      })()

      // Load car wash services from database
      const servicesPromise = supabase
        .from('car_wash_services')
        .select('*')
        .eq('is_active', true)
        .order('display_order', { ascending: true })
        .then(r => r)

      const [bookingsRes, customersData, servicesRes] = await Promise.all([
        bookingsPromise, customersPromise, servicesPromise,
      ])

      const { data: bookingsData, error: bookingsError } = bookingsRes
      if (bookingsError) throw bookingsError

      const { data: servicesData, error: servicesError } = servicesRes
      if (servicesError) throw servicesError

      // Map services with computed fields
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const mappedServices: CarWashService[] = (servicesData || []).map((s: any) => ({
        ...s,
        durationMinutes: parseDurationToMinutes(s.duration),
        // Pre-compute weekday-typical ranges for display only (today's date used as a sample;
        // actual booking validation uses getAllowedTimeRangesForDate(appointmentDate, duration))
        allowedTimeRanges: getAllowedTimeRangesForDate(new Date(), parseDurationToMinutes(s.duration))
      }))

      // Map customers_extended to Customer interface
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const mappedCustomers: Customer[] = (customersData || []).map((c: any) => {
        let fullName = 'N/A'
        if (c.tipo_cliente === 'azienda') {
          fullName = c.denominazione || c.ragione_sociale || 'N/A'
        } else if (c.tipo_cliente === 'pubblica_amministrazione') {
          fullName = c.ente_ufficio || 'N/A'
        } else {
          fullName = `${c.nome || ''} ${c.cognome || ''}`.trim() || c.ragione_sociale || 'N/A'
        }
        return {
          id: c.id,
          full_name: fullName,
          email: c.email,
          phone: c.telefono
        }
      })

      // Deduplicate customers: keep the most recently updated record per email (or name if no email)
      const seen = new Map<string, Customer>()
      for (const c of mappedCustomers) {
        const key = (c.email || c.full_name || c.id).toLowerCase().trim()
        if (!seen.has(key)) {
          seen.set(key, c)
        }
      }
      const dedupedCustomers = Array.from(seen.values())

      setBookings(bookingsData || [])
      setCustomers(dedupedCustomers)
      setCarWashServices(mappedServices)

      // 2026-06-02: ri-sincronizza selectedService + selectedExtras col catalogo
      // appena ricaricato. Senza questo blocco, dopo una modifica della durata
      // in Catalogo Prime Wash il booking form continuava a calcolare l'orario
      // di fine usando il vecchio durationMinutes (snapshot preso quando l'admin
      // aveva cliccato il servizio nel dropdown). Adesso ogni reload del
      // catalogo aggiorna il riferimento del servizio gia' scelto allo stesso
      // id, prendendo la NUOVA durata / prezzo / nome.
      setSelectedService(prev => {
        if (!prev) return prev
        selectedServiceIdRef.current = prev.id
        const fresh = mappedServices.find(s => s.id === prev.id)
        return fresh || prev
      })
      setSelectedExtras(prev => {
        if (!prev || prev.length === 0) return prev
        return prev.map(e => mappedServices.find(s => s.id === e.id) || e)
      })

      // 2026-06-04 BUG FIX: ri-sincronizza anche le OPZIONI DI PREZZO scelte
      // (1h/2h/... di Cortesia, Supercar, Icon Experience) col catalogo fresco.
      // Prima il blocco sopra aggiornava il servizio/extra ma NON l'opzione di
      // prezzo già selezionata: cambiando il prezzo di Cortesia/Icon in Catalogo
      // mentre la form era aperta, il booking salvava ancora il PREZZO VECCHIO
      // (snapshot preso al click). Ora rimappiamo ogni opzione scelta sul prezzo
      // aggiornato dell'opzione con lo stesso label nel catalogo nuovo.
      const freshOptionByLabel = (serviceId: string, label: string): { label: string; price: number } | null => {
        const svc = mappedServices.find(s => s.id === serviceId)
        const opt = svc?.price_options?.find(o => o.label === label)
        return opt ? { label: opt.label, price: opt.price } : null
      }
      setSelectedPriceOption(prev => {
        if (!prev || !selectedServiceIdRef.current) return prev
        return freshOptionByLabel(selectedServiceIdRef.current, prev.label) || prev
      })
      setExtraPriceOptions(prev => {
        if (!prev || Object.keys(prev).length === 0) return prev
        const next: Record<string, { label: string; price: number }> = {}
        for (const [extraId, opt] of Object.entries(prev)) {
          next[extraId] = freshOptionByLabel(extraId, opt.label) || opt
        }
        return next
      })
    } catch (error) {
      console.error('Failed to load data:', error)
    } finally {
      setLoading(false)
    }
  }

  // Lightweight refresh that only reloads customers (no loading spinner, no form reset)
  async function refreshCustomers() {
    try {
      const { data: customersData } = await supabase
        .from('customers_extended')
        .select('id, nome, cognome, ragione_sociale, denominazione, ente_ufficio, tipo_cliente, email, telefono')
        .order('cognome')

      const customerMap = new Map<string, Customer>();
      (customersData || []).forEach((c: any) => {
        let fullName = 'N/A'
        if (c.tipo_cliente === 'azienda') {
          fullName = c.denominazione || c.ragione_sociale || 'N/A'
        } else if (c.tipo_cliente === 'pubblica_amministrazione') {
          fullName = c.ente_ufficio || 'N/A'
        } else {
          fullName = `${c.nome || ''} ${c.cognome || ''}`.trim() || c.ragione_sociale || 'N/A'
        }
        customerMap.set(c.id, {
          id: c.id,
          full_name: fullName,
          email: c.email || null,
          phone: c.telefono || null
        })
      })

      // 16/09/2026: niente piu' tabella `customers` legacy. Le sue righe
      // rimettevano nella ricerca clienti gia' eliminati dalla Lead.

      setCustomers(Array.from(customerMap.values()))
    } catch (error) {
      console.error('Failed to refresh customers:', error)
    }
  }

  // Find the shadow rental row for a carwash booking that bundles a
  // Supercar Experience. Looks first at booking_details.supercar_experience.
  // shadow_booking_id, then falls back to a query by parent id (so older
  // bookings created before the back-ref was persisted are still cleaned).
  async function findSupercarShadowBookingId(carwashBookingId: string, parentDetails: Record<string, unknown> | null | undefined): Promise<string | null> {
    const exp = parentDetails && typeof parentDetails === 'object'
      ? (parentDetails as { supercar_experience?: { shadow_booking_id?: string | null } }).supercar_experience
      : undefined
    if (exp?.shadow_booking_id) return exp.shadow_booking_id
    // Fallback: search bookings where booking_details.parent_carwash_booking_id === carwashBookingId
    try {
      const { data } = await supabase
        .from('bookings')
        .select('id')
        .contains('booking_details', { parent_carwash_booking_id: carwashBookingId })
        .limit(1)
      return data && data.length > 0 ? data[0].id : null
    } catch {
      return null
    }
  }

  async function handleDeleteBooking(bookingId: string, customerName: string) {
    // OTP gate (configurabile da Gestione OTP > 'wash.delete'). Se la
    // regola e' disattivata, isOtpRequired ritorna false e
    // requestOverride auto-approva senza popup.
    // Test bookings bypassano sempre l'OTP (vehicle TEST*).
    const bookingToDelete = bookings.find(b => b.id === bookingId)
    if (!isTestBooking(bookingToDelete) && !override.hasOverride('wash.delete')) {
      pendingDeleteBookingRef.current = bookingToDelete || null
      override.requestOverride('wash.delete', `Eliminare il lavaggio di ${customerName}: azione irreversibile.`)
      if (!override.hasOverride('wash.delete')) return
    }
    try {
      // 2026-05-28: notifica WhatsApp al CLIENTE prima della delete.
      // Template: pro_annullamento_cliente (legacy event
      // website_booking_cancelled_customer). Skip se non c'e' phone.
      // Lanciato qui — non in attesa della delete — cosi' una WhatsApp
      // failure non blocca l'eliminazione (best-effort).
      try {
        const bk = bookings.find(b => b.id === bookingId)
        const customerPhone = bk?.customer_phone || bk?.booking_details?.customer?.phone || ''
        if (customerPhone) {
          fetch('/.netlify/functions/send-whatsapp-notification', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              templateKey: 'website_booking_cancelled_customer',
              customPhone: customerPhone,
              isCustomerMessage: true,
              booking: {
                id: bookingId,
                service_type: 'car_wash',
                service_name: bk?.service_name || '',
                customer_name: bk?.customer_name || customerName,
                customer_email: bk?.customer_email || '',
                customer_phone: customerPhone,
                appointment_date: bk?.appointment_date || '',
                appointment_time: bk?.appointment_time || '',
                vehicle_plate: bk?.vehicle_plate || bk?.booking_details?.vehicle?.plate || '',
                price_total: bk?.price_total || 0,
                payment_status: bk?.payment_status || '',
                booking_details: bk?.booking_details || {},
              },
            }),
          }).then(r => {
            logger.log('[CarWash Cancel] WhatsApp notification dispatched, status:', r.status)
          }).catch(waErr => {
            logger.warn('[CarWash Cancel] WhatsApp notification failed (non-blocking):', waErr)
          })
        } else {
          logger.log('[CarWash Cancel] Customer phone missing — WhatsApp notification skipped')
        }
      } catch (notifyErr) {
        logger.warn('[CarWash Cancel] Notification preparation failed:', notifyErr)
      }

      // Try to delete from Google Calendar
      try {
        await fetch('/.netlify/functions/delete-calendar-event', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            bookingId: bookingId,
            customerName: customerName,
            vehicleName: 'Car Wash'
          }),
        })
        logger.log('Google Calendar event deletion requested for booking:', bookingId)
      } catch (calError) {
        logger.warn('Failed to delete from Google Calendar:', calError)
      }

      // Cascade: drop the shadow rental row that blocks the supercar so
      // the car frees up the moment the carwash booking is deleted.
      try {
        const parent = bookings.find(b => b.id === bookingId)
        const shadowId = await findSupercarShadowBookingId(bookingId, parent?.booking_details)
        if (shadowId) {
          await supabase.from('bookings').delete().eq('id', shadowId)
          logger.log('[Supercar Experience] Cascaded delete of shadow rental', shadowId)
        }
      } catch (cascadeErr) {
        console.error('[Supercar Experience] cascade-delete failed:', cascadeErr)
      }

      // 2026-06-04: cascade anche per l'auto di cortesia + catch-all. Qualsiasi
      // riga shadow collegata a questo lavaggio (parent_carwash_booking_id)
      // viene rimossa, così l'auto si libera subito. Copre cortesia e supercar
      // (anche prenotazioni vecchie senza back-ref) ed elimina TUTTE le righe,
      // non solo la prima.
      try {
        await supabase.from('bookings').delete()
          .contains('booking_details', { parent_carwash_booking_id: bookingId })
        logger.log('[Prime Wash] Cascaded delete of all shadow blocks for', bookingId)
      } catch (cascadeErr) {
        console.error('[Prime Wash] courtesy/shadow cascade-delete failed:', cascadeErr)
      }

      // Delete dependent records first (FK constraints)
      await supabase.from('contracts').delete().eq('booking_id', bookingId)
      await supabase.from('fatture').delete().eq('booking_id', bookingId)
      await supabase.from('cauzioni').delete().eq('riferimento_contratto_id', bookingId)

      // Delete from database
      const { error } = await supabase
        .from('bookings')
        .delete()
        .eq('id', bookingId)

      if (error) throw error

      toast.success('Prenotazione eliminata')
      {
        const bk = bookings.find(b => b.id === bookingId)
        logAdminAction('delete_carwash', 'carwash_booking', bookingId, {
          ...buildCarWashContext(bk),
          customer: bk?.customer_name || customerName,
        })
      }
      loadData()
    } catch (error: unknown) {
      const _errMsg = error instanceof Error ? error.message : String(error)
      console.error('Failed to delete booking:', error)
      toast.error(`Errore durante l'eliminazione: ${_errMsg}`)
    }
  }

  async function handleResendPaymentLink(booking: CarWashBooking) {
    const custPhone = booking.customer_phone || booking.booking_details?.customer?.phone
    const custName = booking.customer_name || 'Cliente'
    const custEmail = booking.customer_email || booking.booking_details?.customer?.email || ''
    // 2026-08-17 (segnalazione direzione): si rimanda il RESIDUO, non il totale.
    // Su un lavaggio gia' pagato in parte (acconto, o un primo Pay by Link
    // saldato) il link ripartiva per l'intero importo e il cliente rischiava di
    // pagare due volte la stessa parte.
    const accontoCents = Math.max(0, Number(booking.booking_details?.amountPaid) || 0)
    const residuoCents = Math.max(0, (booking.price_total || 0) - accontoCents)
    const totalEur = (residuoCents / 100).toFixed(2)
    const serviceNames = booking.service_name || 'Lavaggio'

    if (residuoCents <= 0) {
      toast.error('Nessun importo residuo da incassare: link non inviato.')
      return
    }

    const toastId = toast.loading('Generazione nuovo link di pagamento...')

    try {
      // Generate a NEW Nexi payment link (old one may be expired)
      const linkRes = await fetch('/.netlify/functions/nexi-pay-by-link', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          bookingId: booking.id,
          amount: residuoCents / 100,
          customerEmail: custEmail,
          customerName: custName,
          description: `Lavaggio DR7 - ${serviceNames}`,
          expirationHours: 1,
          // Vedi sopra: saldo di un acconto -> il callback somma, non sovrascrive.
          ...(accontoCents > 0 ? { paymentPurpose: 'booking_topup' } : {}),
        })
      })
      const linkData = await linkRes.json()

      if (!linkRes.ok || !linkData.paymentUrl) {
        toast.error('Errore generazione link: ' + (linkData.error || 'Errore'), { id: toastId })
        return
      }

      // Send via WhatsApp if phone available
      if (custPhone) {
        const waResp = await fetch('/.netlify/functions/send-whatsapp-notification', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            customPhone: custPhone,
            // BUG FIX 2026-05-13: era hardcoded 'pro_richiesta_pagamento' →
            // bypassava il routing handled_events e i template Prime Wash
            // custom (es. "Link pagamento lavaggi") venivano ignorati. Adesso
            // usiamo la legacy event key e passiamo il booking così il
            // resolver sceglie via service_type ranking.
            templateKey: 'payment_link_customer',
            booking: { service_type: (booking as unknown as { service_type?: string })?.service_type || 'car_wash' },
            templateVars: (() => {
              const amtStr = String(totalEur)
              const firstName = (custName || '').split(' ')[0] || 'Cliente'
              const bookingRef = (booking.id || '').substring(0, 8).toUpperCase() || 'N/A'
              // Pass firstName as both customer_name AND nome so the alias loop
              // in send-whatsapp-notification doesn't overwrite {nome} with
              // the full name (incident 2026-05-13). Include booking_id so
              // the template's "DR7-{booking_id}" placeholder resolves.
              return {
                '{customer_name}': firstName,
                '{nome}': firstName,
                '{booking_id}': bookingRef,
                '{booking_ref}': bookingRef,
                '{amount}': amtStr,
                '{total}': amtStr,
                '{importo}': amtStr,
                '{link}': linkData.paymentUrl,
                '{payment_link}': linkData.paymentUrl,
                '{expiry}': '1 ora',
              }
            })(),
            skipHeader: true,
          })
        })
        const waResult = await waResp.json().catch(() => ({}))
        if (!waResp.ok || waResult?.skipped) {
          toast.error('Nessun template configurato in Messaggi di Sistema Pro per "Invio link pagamento" (Lavaggio & Meccanica). Apri il tuo template "Link pagamento lavaggi", verifica che sia ATTIVO, abbia un testo, abbia "Quando si invia il link di pagamento al cliente" tra gli eventi gestiti, e Tipo servizio = Lavaggio & Meccanica.', { id: toastId, duration: 12000 })
        } else {
          toast.success('Nuovo link generato e inviato via WhatsApp!', { id: toastId })
        }
      } else {
        // Best-effort clipboard copy; Safari/iOS may deny after the preceding
        // await. Always show the URL in the toast so admin can copy manually.
        try { await navigator.clipboard.writeText(linkData.paymentUrl) } catch { /* clipboard blocked */ }
        toast.success(`Nuovo link generato: ${linkData.paymentUrl}`, { id: toastId, duration: 10000 })
      }
    } catch (err: unknown) {
      const errMsg = err instanceof Error ? err.message : String(err)
      toast.error('Errore: ' + errMsg, { id: toastId })
    }
  }

  // Pronta — one-shot per booking. Persistence: booking_details.auto_pronta_sent_at
  // (JSONB, no schema migration). Optimistic local Set keeps the UI greyed
  // istantaneamente prima del refetch.
  const [autoProntaSentIds, setAutoProntaSentIds] = useState<Set<string>>(new Set())
  const [autoProntaSending, setAutoProntaSending] = useState<Set<string>>(new Set())
  // Synchronous lock — the Set state above updates async, so a fast
  // double-click would slip through and send the WhatsApp twice.
  const autoProntaLockRef = useRef<Set<string>>(new Set())

  const isAutoProntaSent = (booking: CarWashBooking) =>
    autoProntaSentIds.has(booking.id) || !!booking.booking_details?.auto_pronta_sent_at

  // 26/10/2026 (direzione): "Gadget" anche sui lavaggi. Una volta per persona
  // su qualunque servizio: il controllo e l'invio stanno in utils/gadgetOmaggio.
  const [gadgetSending, setGadgetSending] = useState<string | null>(null)
  // 07/11/2026: la tab guardava solo la prenotazione stessa, quindi un gadget
  // gia' mandato dal Noleggio (caso Nicola Talli) qui risultava "da inviare".
  // gadgetClienti = chiavi id/email dei clienti che l'hanno gia' ricevuto da
  // QUALUNQUE servizio, stessa regola di ReservationsTab (utils/gadgetOmaggio).
  const [gadgetClienti, setGadgetClienti] = useState<Set<string>>(new Set())
  useEffect(() => {
    let vivo = true
    clientiConGadget()
      .then(ins => { if (vivo) setGadgetClienti(ins) })
      .catch(e => console.warn('[gadget] caricamento invii fallito:', e?.message))
    return () => { vivo = false }
  }, [])
  const gadgetGiaInviato = (b: CarWashBooking): boolean => gadgetGiaInviatoA(b, gadgetClienti)
  async function handleGadget(booking: CarWashBooking) {
    if (gadgetSending) return
    setGadgetSending(booking.id)
    const toastId = toast.loading('Invio messaggio gadget...')
    try {
      const esito = await inviaGadget(booking)
      if (esito.stato !== 'inviato') {
        if (esito.stato === 'gia_inviato') {
          toast(esito.messaggio, { id: toastId, duration: 8000 })
          clientiConGadget().then(setGadgetClienti).catch(() => {})
        }
        else toast.error(esito.messaggio, { id: toastId, duration: 10000 })
        return
      }
      setBookings(prev => prev.map(b => (b.id === booking.id ? { ...b, booking_details: esito.booking_details } as CarWashBooking : b)))
      setGadgetClienti(prev => new Set([...prev, ...esito.clienti.map(i => 'id:' + i)]))
      if (esito.avviso) toast.error(esito.avviso, { duration: 10000 })
      toast.success('Messaggio gadget inviato al cliente', { id: toastId })
      logAdminAction('gadget_omaggio_inviato', 'carwash_booking', booking.id, { customer_name: booking.customer_name })
    } catch (err: unknown) {
      toast.error('Errore: ' + (err instanceof Error ? err.message : String(err)), { id: toastId })
    } finally {
      setGadgetSending(null)
    }
  }

  async function handleAutoPronta(booking: CarWashBooking) {
    if (!booking.id) return
    if (autoProntaLockRef.current.has(booking.id)) return
    if (isAutoProntaSent(booking)) return
    if (autoProntaSending.has(booking.id)) return
    autoProntaLockRef.current.add(booking.id)

    const custPhone = booking.customer_phone || booking.booking_details?.customer?.phone
    if (!custPhone) {
      toast.error('Numero di telefono cliente mancante — impossibile inviare WhatsApp')
      return
    }

    const custName = booking.customer_name || booking.booking_details?.customer?.fullName || 'Cliente'
    const firstName = custName.split(' ')[0] || 'Cliente'
    const bookingRef = (booking.id || '').substring(0, 8).toUpperCase()
    const svcType = (booking as unknown as { service_type?: string })?.service_type || 'car_wash'

    setAutoProntaSending(prev => { const next = new Set(prev); next.add(booking.id); return next })
    const toastId = toast.loading('Invio notifica Pronta al cliente...')

    try {
      // 1. Persist flag in DB so button stays greyed across reloads /
      //    other admins. Merge into existing booking_details JSONB.
      const newDetails = {
        ...(booking.booking_details || {}),
        auto_pronta_sent_at: new Date().toISOString(),
      }
      const { error: updErr } = await supabase
        .from('bookings')
        .update({ booking_details: newDetails })
        .eq('id', booking.id)
      if (updErr) throw updErr

      // 2. Send WhatsApp via Pro template resolver (service_ready_customer →
      //    pro_auto_pronta, picked per service_type).
      const waResp = await fetch('/.netlify/functions/send-whatsapp-notification', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          customPhone: custPhone,
          templateKey: 'service_ready_customer',
          booking: { service_type: svcType },
          templateVars: {
            customer_name: firstName,
            nome: firstName,
            booking_id: bookingRef,
            booking_ref: bookingRef,
            service_name: booking.service_name || '',
            vehicle_name: booking.vehicle_name || booking.booking_details?.vehicleMakeModel || '',
            vehicle_plate: booking.vehicle_plate || '',
            targa: booking.vehicle_plate || '',
          },
          skipHeader: true,
        }),
      })
      const waResult = await waResp.json().catch(() => ({}))
      if (!waResp.ok || waResult?.skipped) {
        toast.error('Nessun template configurato in Messaggi di Sistema Pro per "Pronta / Servizio finito" (Lavaggio & Meccanica). Verifica il template: ATTIVO, body non vuoto, evento "service_ready_customer" tra gli eventi gestiti, Tipo servizio = Lavaggio & Meccanica.', { id: toastId, duration: 12000 })
      } else {
        toast.success('WhatsApp Pronta inviato al cliente', { id: toastId })
      }

      // 3. Mark as sent locally (the DB flag already persisted above).
      setAutoProntaSentIds(prev => { const next = new Set(prev); next.add(booking.id); return next })
      logAdminAction('auto_pronta_sent', 'carwash_booking', booking.id, {
        ...buildCarWashContext(booking),
        customer: custName,
      })
    } catch (err: unknown) {
      const errMsg = err instanceof Error ? err.message : String(err)
      toast.error('Errore: ' + errMsg, { id: toastId })
    } finally {
      autoProntaLockRef.current.delete(booking.id)
      setAutoProntaSending(prev => { const next = new Set(prev); next.delete(booking.id); return next })
    }
  }

  const [generatingInvoice, setGeneratingInvoice] = useState(false)

  async function handleGenerateInvoice(booking: CarWashBooking) {
    if (!booking.id) {
      toast.error('ID prenotazione mancante')
      return
    }

    // 2026-08-09 (roadmap #43, "avviso sempre, blocco mai"): fatturare un
    // lavaggio non pagato non e' piu' un muro. Si avvisa, si chiede l'OTP alla
    // direzione e si passa l'id dell'autorizzazione al server, che la rilegge
    // dal database (generate-invoice-from-booking + utils/verifyOverride):
    // senza quel passaggio l'operatore avrebbe ottenuto l'OTP e poi comunque
    // un 400.
    const ps = booking.payment_status
    const notPaid = ps !== 'paid' && ps !== 'completed' && ps !== 'succeeded'
    if (notPaid && !override.hasOverride('fattura.booking_non_pagato')) {
      toast.error(`Il lavaggio non risulta pagato (stato: ${ps || 'N/A'}): fatturarlo richiede l'autorizzazione della direzione.`, { duration: 8000 })
      override.requestOverride(
        'fattura.booking_non_pagato',
        `Emettere fattura per il lavaggio di ${booking.customer_name || 'cliente'} NON pagato (stato: ${ps || 'N/A'}).`
      )
      return
    }
    const fatturaOverrideId = notPaid
      ? override.activeOverrides.find(o => o.limitationCode === 'fattura.booking_non_pagato')?.overrideId
      : undefined

    // Never generate fattura for €0 bookings (lavaggio in omaggio, override
    // manuale a 0). Niente importo da fatturare = niente fattura.
    if (!booking.price_total || booking.price_total <= 0) {
      toast(`Lavaggio a €0 — nessuna fattura generata (in omaggio).`, { icon: 'ℹ️' })
      return
    }

    // Don't generate fattura if the chosen payment method has
    // auto_invoice=false in Centralina Pro > Fiscale. Source of truth =
    // centralina_pro_config.fiscale.payment_methods (admin-managed).
    const pm = booking.payment_method || ''
    // Lavaggio e meccanica leggono la riga `business_lavaggio`, non piu'
    // quella di Terra (roadmap #16). Costante e non booking.service_type:
    // entrambi i servizi mappano sulla stessa riga, e il tipo non e' esposto
    // su CarWashBooking.
    if (!(await paymentMethodAutoInvoice(pm, 'car_wash'))) {
      toast.error(`Fattura non prevista per pagamenti con "${pm}" (impostazione Centralina > Fiscale).`)
      return
    }

    if (generatingInvoice) {
      toast.error('Generazione fattura già in corso...')
      return
    }

    // Include IVA (22%) in invoice breakdown
    const includeIVA = true

    setGeneratingInvoice(true)
    toast.loading('Generazione fattura in corso...', { id: 'gen-invoice' })
    try {
      // 2026-05-19: passa customerId esplicito al backend cosi' bypassa
      // il fallback per nome che NON funziona per clienti azienda (nome+
      // cognome sono NULL, il nome e' in denominazione/ragione_sociale).
      // Senza questo, fatture per azienda fallivano con "Indirizzo
      // cliente obbligatorio" anche quando sede_legale era compilata.
      const explicitCustomerId =
        (booking.booking_details as { customer?: { customerId?: string } } | null)?.customer?.customerId
        || (booking as { customer_id?: string; user_id?: string }).customer_id
        || (booking as { user_id?: string }).user_id
        || undefined
      const response = await authFetch('/.netlify/functions/generate-invoice-from-booking', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          bookingId: booking.id,
          includeIVA,
          ...(explicitCustomerId ? { customerId: explicitCustomerId } : {}),
          ...(fatturaOverrideId ? { overrideId: fatturaOverrideId } : {}),
        })
      })

      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      let data: any
      try {
        data = await response.json()
      } catch {
        toast.dismiss('gen-invoice')
        throw new Error(`Server ha risposto con status ${response.status} (risposta non valida)`)
      }

      if (!response.ok) {
        toast.dismiss('gen-invoice')
        if (data.invoiceNumber) {
          toast.error(`Fattura già esistente: ${data.invoiceNumber}. Vai alla tab "Fatture" per visualizzarla.`)
        } else {
          const errorMsg = data.message || data.error || 'Impossibile generare la fattura'
          const errorDetails = data.details ? `\n\nDettagli: ${data.details}` : ''
          const errorHint = data.hint ? `\n\nSuggerimento: ${data.hint}` : ''
          throw new Error(errorMsg + errorDetails + errorHint)
        }
        return
      }

      toast.dismiss('gen-invoice')

      // 2026-05-19: il backend puo' rispondere 200 OK con { skipped:true }
      // (es. Wallet/Gift card, auto-fattura disattivata in Centralina Pro,
      // price_total=0). Prima il frontend assumeva sempre data.invoice.id
      // presente → crash "Cannot read properties of undefined (reading 'id')".
      if (data?.skipped || !data?.invoice) {
        const reason = data?.message || data?.reason || 'motivo non specificato'
        toast(`Fattura non generata: ${reason}`, { duration: 8000, icon: 'ℹ️' })
        return
      }

      // Generate and open the invoice PDF
      const invoiceId = data.invoice.id
      const pdfResponse = await authFetch('/.netlify/functions/generate-invoice-pdf', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ invoiceId })
      })

      if (pdfResponse.ok) {
        const html = await pdfResponse.text()
        const blob = new Blob([html], { type: 'text/html' })
        const url = URL.createObjectURL(blob)
        const printWindow = window.open(url, '_blank')

        if (printWindow) {
          setTimeout(() => URL.revokeObjectURL(url), 3000)
          toast.success(`Fattura generata con successo! Numero: ${data.invoice.numero_fattura}`)
        } else {
          toast.success(`Fattura generata con successo! Numero: ${data.invoice.numero_fattura}. Vai alla tab "Fatture" per visualizzarla.`)
        }
      } else {
        toast.success(`Fattura generata con successo! Numero: ${data.invoice.numero_fattura}. Vai alla tab "Fatture" per visualizzarla.`)
      }

      logAdminAction('generate_carwash_fattura', 'carwash_booking', booking.id, {
        ...buildCarWashContext(booking),
        fattura_number: data?.invoice?.numero_fattura,
      })
      loadData()
    } catch (error: unknown) {
      const _errMsg = error instanceof Error ? error.message : String(error)
      toast.dismiss('gen-invoice')
      console.error('Error generating invoice:', error)
      const errorMessage = _errMsg || ''

      // Check for validation errors (missing address/tax code)
      if (errorMessage.includes('obbligatorio') || errorMessage.includes('incomplete') || errorMessage.includes('required') || errorMessage.includes('missing')) {
        toast.error(`Dati cliente incompleti per la fattura: ${errorMessage}`, { duration: 8000 })
        let custId = booking.customer_id || booking.booking_details?.customer?.customerId || booking.user_id
        // Fallback: find customer by name/email
        if (!custId && booking.customer_name) {
          const match = customers.find(c =>
            (c.email && booking.customer_email && c.email === booking.customer_email) ||
            ((c.full_name || '').toLowerCase() === booking.customer_name.toLowerCase())
          )
          if (match) custId = match.id
        }
        if (custId) {
          openEditCustomer(custId)
        } else {
          toast.error('Cliente non trovato. Completa i dati manualmente dalla tab Clienti.', { duration: 8000 })
        }
        return
      }
      toast.error('Errore nella generazione della fattura: ' + errorMessage)
    } finally {
      setGeneratingInvoice(false)
    }
  }

  async function createBooking(forceBooking: boolean = false) {
    // Re-entry guard dedicato per l'INSERT: handleSubmit ha gia' il suo
    // lock per il flusso form, ma createBooking viene invocata anche dal
    // replay OTP (useEffect) e dal force=true. Senza questo guard, un
    // secondo click su 'Salva' durante l'OTP-pending puo' causare due
    // INSERT + due WhatsApp.
    if (createBookingLockRef.current) {
      logger.log('[createBooking] re-entry blocked: insert gia in corso')
      return
    }
    createBookingLockRef.current = true

    // Get customer details from selected customer. Fallback to a direct
    // Supabase lookup if the local customers[] array is stale (e.g., the
    // customer was just created via NewClientModal and the refresh
    // hasn't propagated yet).
    let customer = customers.find(c => c.id === formData.customer_id)
    if (!customer && formData.customer_id) {
      try {
        const { data: directCust } = await supabase
          .from('customers_extended')
          .select('id, nome, cognome, ragione_sociale, denominazione, tipo_cliente, email, telefono, telefono_secondario')
          .eq('id', formData.customer_id)
          .maybeSingle()
        if (directCust) {
          const fullName = directCust.tipo_cliente === 'azienda'
            ? (directCust.ragione_sociale || directCust.denominazione || 'Cliente')
            : `${directCust.nome || ''} ${directCust.cognome || ''}`.trim() || 'Cliente'
          customer = {
            id: directCust.id,
            full_name: fullName,
            email: directCust.email,
            phone: directCust.telefono || directCust.telefono_secondario,
          } as Customer
        }
      } catch (e) {
        logger.warn('[createBooking] direct customer fetch failed:', e)
      }
    }
    if (!customer) {
      createBookingLockRef.current = false
      toast.error('Cliente non trovato. Ricarica la pagina e riprova.')
      throw new Error('Cliente non trovato')
    }

    // Supercar Experience guard: block save until the operator picks the
    // car. The shadow rental row inserted at the end of this function
    // needs a vehicle_id, so this check has to happen before any side
    // effect (booking insert, fattura, payment link).
    if (supercarExperienceExtra && supercarExperienceOption && !experienceVehicle) {
      toast.error('Seleziona la supercar per il Supercar Experience prima di salvare.')
      createBookingLockRef.current = false
      return
    }

    // 23/11/2026: auto di cortesia scelta tra le auto vere. Il blocco in
    // database (is_courtesy_block) salta il controllo sovrapposizioni del
    // trigger: si ricontrolla QUI, appena prima di salvare, che nessuno
    // l'abbia presa nel frattempo (buffer solo dopo le altre prenotazioni).
    if (cortesiaScelta) {
      try {
        const ini = new Date(cortesiaScelta.inizio).getTime()
        const fin = new Date(cortesiaScelta.fine).getTime()
        const buffer = getRentalBufferMinutes() * 60_000
        // Stessa sorgente del Calendario Noleggio, riletta adesso.
        const righe = (await caricaPrenotazioniCalendario(
          new Date(ini - 24 * 3600_000).toISOString(),
          new Date(fin + 3600_000).toISOString(),
        )).map(perAutoCortesia)
        const conflitto = intervalliOccupati(cortesiaScelta.veicolo, righe as PrenotazioneFlotta[])
          .some(i => i.inizio < fin && i.fine + buffer > ini)
        if (conflitto) {
          toast.error(`${cortesiaScelta.veicolo.display_name} non e' piu' libera in quell'orario: scegli di nuovo l'auto di cortesia.`, { duration: 8000 })
          setCortesiaScelta(null)
          createBookingLockRef.current = false
          return
        }
      } catch (e) {
        toast.error('Verifica auto di cortesia non riuscita: ' + (e instanceof Error ? e.message : 'riprova'))
        createBookingLockRef.current = false
        return
      }
    }

    // Test bookings (vehicle TEST*) bypassano TUTTI gli OTP: l'operatore QA
    // non deve ricevere conferme direzionali per i test interni.
    const currentVehicleIsTest = isTestVehicle(vehicleMakeModel, vehiclePlate)

    // ===== OTP GATE: Orario dentro un BLOCCO/chiusura straordinaria =====
    // Se l'orario scelto cade in un blocco lavaggi (Centralina Pro > Orari
    // Lavaggio > Blocchi/Chiusure), forzarlo richiede OTP (toggle in Gestione
    // OTP: 'carwash_blocked_slot'). Come gli altri gate, se il toggle e' OFF
    // useLimitationOverride bypassa server-side e non blocca nulla.
    if (!currentVehicleIsTest && formData.appointment_date && formData.appointment_time && !override.hasOverride('carwash_blocked_slot')) {
      const [byy, bmm, bdd] = formData.appointment_date.split('-').map(Number)
      const slotBlock = getSlotBlock(new Date(byy, bmm - 1, bdd), formData.appointment_time)
      if (slotBlock) {
        // 05/10/2026: prima il popup rosso, per tutti (l'OTP qui sotto scatta
        // solo se acceso in Gestione OTP). Gia' accettato sull'orario = niente bis.
        const chiave = `${formData.appointment_date}|${formData.appointment_time}`
        if (bloccoAccettatoRef.current !== chiave) {
          if (!(await confermaLavaggioBloccato(testoBloccoLavaggio(formData.appointment_date, formData.appointment_time, slotBlock)))) {
            createBookingLockRef.current = false
            return
          }
          bloccoAccettatoRef.current = chiave
        }
        pendingCreateBookingRef.current = { force: forceBooking }
        createBookingLockRef.current = false
        override.requestOverride('carwash_blocked_slot', `Orario ${formData.appointment_time} del ${formData.appointment_date} bloccato${slotBlock.note ? ` (${slotBlock.note})` : ''}. Forzare richiede autorizzazione direzionale.`)
        return
      }
    }

    // ===== OTP GATE: Conferma Prenotazione Lavaggio (toggle Gestione OTP) =====
    // La prenotazione carwash entra di default in stato 'confirmed'. Se l'OTP
    // per quest'azione e' attivo (system_otp_overrides.is_required=true)
    // chiediamo OTP. useLimitationOverride bypassa server-side se il toggle e'
    // OFF, quindi quando off questa chiamata non blocca nulla.
    if (!currentVehicleIsTest && !override.hasOverride('prenotazione_lavaggio_conferma')) {
      pendingCreateBookingRef.current = { force: forceBooking }
      createBookingLockRef.current = false
      override.requestOverride('prenotazione_lavaggio_conferma', 'Conferma prenotazione lavaggio richiede autorizzazione direzionale')
      return
    }

    // ===== OTP GATE: Pagamento Carta Punti — convalida SEMPRE =====
    // Quando l'operatore segna 'Carta Punti' come metodo di pagamento, ogni
    // singola prenotazione richiede una conferma direzionale tramite OTP.
    // Differenza con `prenotazione_lavaggio_conferma`: qui consumiamo
    // l'override DOPO il salvataggio (più in basso), così la prossima
    // prenotazione Carta Punti chiede di nuovo l'OTP — niente caching
    // di sessione. Test bookings bypassano comunque.
    if (
      !currentVehicleIsTest
      && isCartaPunti(formData.payment_method)
      && !override.hasOverride('carta_punti_lavaggio')
    ) {
      pendingCreateBookingRef.current = { force: forceBooking }
      createBookingLockRef.current = false
      override.requestOverride(
        'carta_punti_lavaggio',
        'Pagamento Carta Punti richiede autorizzazione direzionale per ogni prenotazione'
      )
      return
    }

    // ===== OTP GATE: Credit Wallet con credito insufficiente =====
    // 15/09/2026 (direzione): col metodo "Credit Wallet" l'importo esce davvero
    // dal wallet del cliente quando la prenotazione viene salvata. Il Credit
    // Wallet NON puo' andare in negativo: senza copertura la prenotazione non
    // si salva. Niente OTP di proposito — col toggle spento in Gestione OTP si
    // auto-approva in silenzio, ed e' cosi' che era passata una prenotazione
    // senza credito.
    if (!currentVehicleIsTest && isCreditWallet(formData.payment_method)) {
      const dovutoWallet = importoDovutoWallet({
        metodo: formData.payment_method,
        statoPagamento: formData.payment_status,
        totaleEur: getFinalPrice(),
        acconoEur: parseFloat(formData.amount_paid || '0') || 0,
      })
      if (dovutoWallet > 0) {
        // Il saldo mostrato nel form puo' essere vecchio: si rilegge adesso.
        const saldoAggiornato = await leggiSaldoWallet(formData.customer_id, 'car_wash')
        setSaldoWallet(saldoAggiornato)
        const residuoWallet = Math.round(((saldoAggiornato.saldo ?? 0) - dovutoWallet) * 100) / 100
        // 16/09/2026 (direzione): anche senza account (= nessun wallet,
        // credito zero) si blocca: prima passava come pagata senza prelievo.
        if (!saldoAggiornato.userId || residuoWallet < 0) {
          // 15/09/2026 (direzione): senza copertura la prenotazione NON si
          // salva. Niente OTP di proposito: col toggle spento in Gestione OTP
          // si auto-approva in silenzio, ed e' cosi' che era passata una
          // prenotazione senza credito.
          pendingCreateBookingRef.current = null
          createBookingLockRef.current = false
          setSubmitting(false)
          setWalletInsufficiente({ saldo: saldoAggiornato.saldo ?? 0, dovuto: dovutoWallet })
          return
        }
      }
    }

    // 17/09/2026 (direzione): autorizzazione del cliente al prelievo wallet.
    // Senza codice la prenotazione non si salva.
    let esitoWalletCrea: Awaited<ReturnType<typeof autWallet.chiediSeWallet>> = false
    if (!currentVehicleIsTest && isCreditWallet(formData.payment_method)) {
      const clienteWallet = customers.find(c => c.id === formData.customer_id)
      esitoWalletCrea = await autWallet.chiediSeWallet(formData.payment_method, {
        cliente: { customerId: formData.customer_id || null, email: clienteWallet?.email || null },
        customerName: clienteWallet?.full_name,
        totaleEur: getFinalPrice(),
      })
      if (esitoWalletCrea === null) {
        pendingCreateBookingRef.current = null
        createBookingLockRef.current = false
        setSubmitting(false)
        return
      }
    }

    // 2026-05-19: validazione cliente per tipo (persona_fisica / azienda /
    // pubblica_amministrazione). Indirizzo struttura DIVERSA per ogni tipo:
    //  - persona_fisica → indirizzo + citta_residenza + codice_postale
    //  - azienda        → sede_legale (unica stringa free-text)
    //  - pubblica_amm.  → ente_ufficio + codice_univoco + citta
    // Prima il check assumeva sempre la struttura persona_fisica, quindi
    // ogni booking di cliente azienda mostrava "Indirizzo/Citta/CAP missing"
    // anche se sede_legale era compilata.
    // Non bloccante: solo warning se mancano davvero dati.
    // 2026-08-17 (segnalazione direzione): il controllo serve SOLO se una
    // fattura verra' emessa. Con Credit Wallet / gift card la fattura non
    // esiste per definizione (l'IVA e' gia' stata assolta alla ricarica, vedi
    // il guard in generate-invoice-from-booking), quindi chiedere CF, indirizzo,
    // citta' e CAP era un avviso senza alcun seguito possibile.
    if (isWalletOrGift(formData.payment_method)) {
      logger.log('[CarWash] Pagamento wallet/gift: nessuna fattura prevista, salto il controllo dati fatturazione')
    } else try {
      const custResp = await authFetch(`/.netlify/functions/get-customer?id=${formData.customer_id}`)
      if (custResp.ok) {
        const { customer: custData } = await custResp.json()
        if (custData) {
          const missing: string[] = []
          const tipo = String(custData.tipo_cliente || 'persona_fisica').toLowerCase()
          const hasVal = (v: unknown) => typeof v === 'string' && v.trim().length > 0

          if (tipo === 'azienda') {
            // Azienda: serve denominazione + p.iva (o CF) + sede_legale.
            if (!hasVal(custData.denominazione) && !hasVal(custData.ragione_sociale)) missing.push('Denominazione')
            if (!hasVal(custData.partita_iva) && !hasVal(custData.codice_fiscale)) missing.push('Partita IVA')
            if (!hasVal(custData.sede_legale) && !hasVal(custData.indirizzo)) missing.push('Sede legale')
          } else if (tipo === 'pubblica_amministrazione' || tipo === 'pa') {
            // PA: ente + codice univoco SDI + CF.
            if (!hasVal(custData.denominazione) && !hasVal(custData.ente_ufficio)) missing.push('Ente / Ufficio')
            if (!hasVal(custData.codice_univoco)) missing.push('Codice Univoco SDI')
            if (!hasVal(custData.codice_fiscale)) missing.push('Codice Fiscale Ente')
          } else {
            // Persona fisica: nome/cognome/CF + indirizzo strutturato.
            if (!hasVal(custData.nome)) missing.push('Nome')
            if (!hasVal(custData.cognome)) missing.push('Cognome')
            if (!hasVal(custData.codice_fiscale)) missing.push('Codice Fiscale')
            if (!hasVal(custData.indirizzo)) missing.push('Indirizzo')
            if (!hasVal(custData.citta_residenza) && !hasVal(custData.citta)) missing.push('Citta')
            if (!hasVal(custData.codice_postale)) missing.push('CAP')
          }

          if (missing.length > 0) {
            // Solo warning, non blocca. L'admin puo' completare i dati di
            // fatturazione quando emette la fattura.
            toast(`Avviso: dati cliente incompleti (${missing.join(', ')}). La booking viene creata, completa i dati prima della fattura.`, { duration: 6000, icon: 'ℹ️' })
          }
        }
      }
    } catch (e) {
      logger.warn('Customer validation failed:', e)
    }

    const customerName = customer.full_name
    const customerEmail = customer.email || ''
    const customerPhone = customer.phone || ''

    // Combina date+time in ISO interpretando come Europe/Rome (vedi
    // combineRomeDateTimeToISO sopra). Senza questo, l'ora si sfalsava
    // di N ore quando il browser admin non era in Rome TZ.
    const appointmentDateTime = combineRomeDateTimeToISO(formData.appointment_date, formData.appointment_time)
    if (!appointmentDateTime) {
      toast.error('Data o ora dell\'appuntamento non valide.')
      return
    }
    const appointmentDate = new Date(appointmentDateTime)
    // 2026-08: prenotare nel PASSATO non e' un hard-block (bug: bloccava senza
    // nemmeno chiedere OTP). Come gli altri gate lavaggio, forzarlo richiede
    // autorizzazione direzionale via OTP ('carwash_data_passata'); il save
    // riprende dopo l'approvazione (resume hook). Test/override attivo passano.
    if (!currentVehicleIsTest && appointmentDate < new Date() && !override.hasOverride('carwash_data_passata')) {
      pendingCreateBookingRef.current = { force: forceBooking }
      createBookingLockRef.current = false
      override.requestOverride('carwash_data_passata', `La data e ora scelte (${formData.appointment_date} ${formData.appointment_time}) sono nel passato. Prenotare nel passato richiede autorizzazione direzionale.`)
      return
    }

    // Total price: manual override or wizard selections
    const totalPrice = getFinalPrice()
    const serviceNames = buildServiceNames()

    // Build cart items for booking details (backward compatible format)
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const cartItems: any[] = []
    if (selectedService) {
      const servicePrice = selectedService.price_unit === 'custom'
        ? parseFloat(customPrice)
        : (selectedPriceOption?.price ?? selectedService.price)
      cartItems.push({
        serviceId: selectedService.id,
        serviceName: selectedService.name,
        quantity: 1,
        price: servicePrice,
        option: selectedPriceOption?.label || null,
        subtotal: servicePrice
      })
    }
    for (const extra of selectedExtras) {
      const ep = extraPriceOptions[extra.id]
      const qty = extraQuantities[extra.id] || 1
      const unitPrice = ep?.price ?? extra.price
      const seats = normalizeSeats(extraSeats[extra.id])
      cartItems.push({
        serviceId: extra.id,
        serviceName: extra.name,
        quantity: qty,
        price: unitPrice,
        option: ep?.label || null,
        subtotal: unitPrice * qty,
        // Stessa chiave che scrive il sito: chi legge la prenotazione non
        // deve sapere da dove e' stata creata.
        ...(seats.length ? { seats } : {})
      })
    }

    // 2026-08-17 (segnalazione direzione): l'acconto gia' incassato serve in
    // tre punti (riga prenotazione, link di pagamento, messaggio al cliente),
    // quindi si calcola UNA volta sola. `|| '0'` evita il NaN quando il campo
    // e' vuoto — prima finiva NaN dentro booking_details.amountPaid.
    const accontoCents = Math.max(0, Math.round(parseFloat(formData.amount_paid || '0') * 100)) || 0
    // Quanto resta davvero da incassare, in EUR (totalPrice e' in EUR).
    const daIncassare = Math.max(0, totalPrice - accontoCents / 100)

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const bookingDetails: any = {
      notes: formData.notes,
      forceBooked: forceBooking,
      amountPaid: accontoCents,
      adminOverride: forceBooking,
      createdBy: 'admin_panel',
      ...autWallet.perBookingDetails(esitoWalletCrea),
      cartItems: cartItems,
      totalDuration: getTotalDuration(),
      customer: { customerId: formData.customer_id },
      prime_flex: primeFlex,
      prime_flex_price: primeFlex ? PRIME_FLEX_PRICE : 0,
      // "Conferma Prenotazione" anche se Da Saldare — il calendario / lista
      // lo usano per non mostrare la riga in stato "in attesa pagamento".
      // 2026-05-27: BUG FIX — il cron cancel-unpaid-nexi-bookings legge
      // booking_details.manually_confirmed (allineato a ReservationsTab +
      // CalendarTab). Prima qui scrivevamo "manual_confirmation" che
      // nessuno leggeva, e il cron cancellava lavaggi confermati Nexi
      // pay-by-link dopo 1 ora.
      manually_confirmed: confirmBooking,
      ...(confirmBooking ? { manually_confirmed_at: new Date().toISOString() } : {}),
      ...(vehicleCategory && { vehicleCategory }),
      ...(vehicleMakeModel && { vehicleMakeModel }),
      ...(classificationSource && { classificationSource }),
      // Supercar Experience: chosen vehicle + window stored on the
      // carwash booking; the shadow rental row created below references
      // the carwash booking id back via parent_carwash_booking_id.
      ...(experienceVehicle && supercarExperienceWindow && supercarExperienceExtra && supercarExperienceOption ? {
        supercar_experience: {
          vehicle_id: experienceVehicle.id,
          vehicle_name: experienceVehicle.display_name,
          vehicle_plate: experienceVehicle.plate || null,
          duration_label: supercarExperienceOption.label,
          duration_minutes: supercarExperienceWindow.durationMin,
          window_start: `${supercarExperienceWindow.pickupDate}T${supercarExperienceWindow.pickupTime}:00`,
          window_end: `${supercarExperienceWindow.returnDate}T${supercarExperienceWindow.returnTime}:00`,
          service_id: supercarExperienceExtra.id,
          service_name: supercarExperienceExtra.name,
        },
      } : {}),
    }

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const bookingPayload: any = {
      service_type: 'car_wash',
      // 14/10/2026: senza questo campo vale il default del database,
      // 'website', e i lavaggi creati dal gestionale comparivano "dal sito"
      // (allarme nuove prenotazioni, Report Traffico).
      booking_source: 'admin',
      service_name: serviceNames,
      vehicle_name: vehicleMakeModel || 'Car Wash Service',
      vehicle_plate: vehiclePlate || null,
      customer_name: customerName,
      customer_email: customerEmail || null,
      customer_phone: customerPhone || null,
      guest_name: customerName,
      guest_email: customerEmail || null,
      guest_phone: customerPhone || null,
      appointment_date: appointmentDateTime,
      appointment_time: formData.appointment_time,
      pickup_date: appointmentDateTime,
      dropoff_date: appointmentDateTime,
      pickup_location: 'DR7 - Car Wash',
      dropoff_location: 'DR7 - Car Wash',
      price_total: Math.round(totalPrice * 100),
      currency: 'EUR',
      // Pay by Link: pending status + Nexi method so cron auto-cancels after 1h.
      // 2026-05-27 FIX: se l'admin ha spuntato Conferma Prenotazione vince
      // la conferma — status='confirmed' anche con Nexi pay-by-link (prima
      // restava 'pending' e veniva cancellato dal cron dopo 1h, anche se
      // manually_confirmed era TRUE). payment_status resta 'pending' per
      // far vedere "Da saldare" finche' il cliente non paga il link.
      status: confirmBooking
        ? 'confirmed'
        : ((formData.payment_status === 'pending' && isNexiPayByLink(formData.payment_method)) ? 'pending' : 'confirmed'),
      payment_status: (formData.payment_status === 'pending' && isNexiPayByLink(formData.payment_method)) ? 'pending' : formData.payment_status,
      payment_method: formData.payment_method || null,
      booking_details: bookingDetails
    }

    logger.log('📤 Attempting to insert car wash booking:', JSON.stringify(bookingPayload, null, 2))

    const { data, error } = await supabase
      .from('bookings')
      .insert([bookingPayload])
      .select()
      .single()

    if (error) {
      console.error('❌ Supabase insert error:', error)
      throw error
    }
    // INSERT confermato dal DB: nessun altro Salva su questa form
    // puo' partire fino alla riapertura. Protegge anche da delay di
    // WhatsApp/Calendar che fanno scadere il cooldown 3s.
    formSubmittedRef.current = true

    logger.log('✅ Booking created successfully:', data)

    // ── Credit Wallet: conferma di cosa e' uscito davvero ──────────────
    // L'addebito lo ha gia' fatto il database insieme all'INSERT (trigger
    // trg_dr7_wallet_sync_prenotazione). Qui si rilegge il registro dei
    // movimenti per riferire l'importo reale. Non blocca nulla.
    if (isCreditWallet(formData.payment_method) && data?.id) {
      try {
        const movimento = await leggiMovimentoWallet(data.id)
        if (movimento.addebitato > 0) {
          // 17/09/2026: saldo spendibile (libero + vincolato), non il solo
          // libero del registro, che con credito vincolato diceva € 0,00.
          const saldoDopo = await leggiSaldoWallet(formData.customer_id, 'car_wash')
          toast.success(
            `Credit Wallet: addebitati ${formattaEuro(movimento.addebitato)}. Saldo del cliente: ${formattaEuro(saldoDopo.saldo ?? movimento.saldo ?? 0)}.`,
            { duration: 6000 },
          )
        } else if (['paid', 'succeeded', 'completed', 'partial'].includes((formData.payment_status || '').toLowerCase())) {
          toast('Credit Wallet: nessun addebito registrato. Verifica che il cliente abbia un account sul sito.', { duration: 8000, icon: '!' })
        }
      } catch { /* la lettura del wallet non puo' far fallire il salvataggio */ }
    }
    logAdminAction('create_carwash', 'carwash_booking', data.id, {
      ...buildCarWashContext(data),
      customer: data?.customer_name || customerName,
      service: serviceNames,
      payment_method: formData.payment_method,
      payment_status: formData.payment_status,
      amount: totalPrice,
    })

    // ─── Supercar Experience: shadow rental row ─────────────────────
    // Insert a row in `bookings` for the chosen supercar with
    // service_type='rental' so existing isVehicleAvailable checks (admin
    // calendar + website availability) treat the car as taken during the
    // experience window. The row links back to the parent carwash
    // booking via booking_details.parent_carwash_booking_id so cascade
    // edits / deletes can find it.
    if (experienceVehicle && supercarExperienceWindow && supercarExperienceExtra && supercarExperienceOption) {
      try {
        const startIso = romeIsoFromParts(supercarExperienceWindow.pickupDate, supercarExperienceWindow.pickupTime)
        const endIso = romeIsoFromParts(supercarExperienceWindow.returnDate, supercarExperienceWindow.returnTime)
        const shadowPayload = {
          service_type: 'rental',
          service_name: `${supercarExperienceExtra.name} (${supercarExperienceOption.label})`,
          vehicle_id: experienceVehicle.id,
          vehicle_name: experienceVehicle.display_name,
          vehicle_plate: experienceVehicle.plate || null,
          customer_name: customerName,
          customer_email: customerEmail || null,
          customer_phone: customerPhone || null,
          guest_name: customerName,
          guest_email: customerEmail || null,
          guest_phone: customerPhone || null,
          pickup_date: startIso,
          dropoff_date: endIso,
          pickup_location: 'DR7 - Supercar Experience',
          dropoff_location: 'DR7 - Supercar Experience',
          // Price 0: cost lives on the parent carwash booking; the shadow
          // row is purely for blocking. Status 'confirmed' so isVehicleAvailable
          // counts it (filter excludes cancelled/completed).
          price_total: 0,
          currency: 'EUR',
          status: 'confirmed',
          // 2026-06-04: rispecchia il lavaggio (stato + metodo reale), niente
          // voce fittizia "(Lavaggio & Meccanica)" che inquinava i dropdown pagamento.
          payment_status: ['paid', 'completed', 'succeeded'].includes((formData.payment_status || '').toLowerCase()) ? 'paid' : 'pending',
          payment_method: formData.payment_method || null,
          booking_details: {
            is_supercar_experience_block: true,
            // 2026-06-05: vedi nota gemella sul blocco auto di cortesia — il blocco
            // supercar experience non deve MAI essere rifiutato per conflitto.
            allow_double_booking: true,
            parent_carwash_booking_id: data.id,
            experience_label: supercarExperienceOption.label,
            experience_service_id: supercarExperienceExtra.id,
            experience_service_name: supercarExperienceExtra.name,
            duration_minutes: supercarExperienceWindow.durationMin,
            customer: { customerId: formData.customer_id },
            createdBy: 'admin_panel_supercar_experience',
          },
        }
        const { data: shadowRow, error: shadowErr } = await supabase
          .from('bookings')
          .insert([shadowPayload])
          .select('id')
          .single()
        if (shadowErr) {
          console.error('[CarWashBookingsTab] failed to insert supercar shadow rental:', shadowErr)
          toast.error(`Lavaggio creato ma blocco supercar fallito: ${shadowErr.message}`)
        } else {
          // Persist the shadow id on the parent so cascade edits can find it.
          await supabase.from('bookings').update({
            booking_details: {
              ...(data.booking_details || {}),
              ...((data.booking_details as Record<string, unknown> | null)?.supercar_experience as Record<string, unknown> | undefined ? {
                supercar_experience: {
                  ...((data.booking_details as { supercar_experience?: Record<string, unknown> }).supercar_experience as Record<string, unknown>),
                  shadow_booking_id: shadowRow.id,
                },
              } : {}),
            },
          }).eq('id', data.id)
          toast.success(`Supercar ${experienceVehicle.display_name} bloccata per ${supercarExperienceOption.label}`)
        }
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err)
        console.error('[CarWashBookingsTab] supercar shadow insert exception:', err)
        toast.error(`Errore blocco supercar: ${msg}`)
      }
    }

    // ─── Prime Courtesy Drive: shadow rental row (auto di cortesia) ──────
    // 2026-06-03: blocca il veicolo scelto come auto di cortesia per la finestra
    // (appuntamento + durata). service_type='rental' così la disponibilità
    // (calendario + sito) lo considera occupato. is_courtesy_block=true per lo
    // stile distinto in calendario. Collegato al lavaggio via parent_carwash_booking_id.
    if (courtesyVehicle && courtesyWindow && primeCourtesyExtra) {
      try {
        const startIso = romeIsoFromParts(courtesyWindow.pickupDate, courtesyWindow.pickupTime)
        const endIso = romeIsoFromParts(courtesyWindow.returnDate, courtesyWindow.returnTime)
        // 2026-06-04: il blocco cortesia RISPECCHIA lo stato pagamento del
        // lavaggio. Se il lavaggio è "da saldare", anche la cortesia è pending;
        // quando l'admin segna pagato il lavaggio, la cortesia passa a paid
        // (propagazione nel "segna pagato" più sotto).
        const washIsPaid = ['paid', 'completed', 'succeeded'].includes((formData.payment_status || '').toLowerCase())
        const courtesyShadow = {
          service_type: 'rental',
          service_name: `Auto di Cortesia — ${customerName}`,
          vehicle_name: courtesyVehicle.display_name,
          vehicle_plate: courtesyVehicle.plate || null,
          vehicle_id: courtesyVehicle.id,
          customer_name: customerName,
          customer_email: customerEmail || null,
          customer_phone: customerPhone || null,
          guest_name: customerName,
          guest_email: customerEmail || null,
          guest_phone: customerPhone || null,
          pickup_date: startIso,
          dropoff_date: endIso,
          pickup_location: 'DR7 - Auto di Cortesia',
          dropoff_location: 'DR7 - Auto di Cortesia',
          price_total: 0,
          currency: 'EUR',
          status: 'confirmed',
          payment_status: washIsPaid ? 'paid' : 'pending',
          // Stesso metodo di pagamento del lavaggio (mai una voce fittizia).
          payment_method: formData.payment_method || null,
          booking_details: {
            is_courtesy_block: true,
            // 2026-06-05: belt-and-suspenders. Il trigger prevent_overlapping_bookings
            // gia' bypassa is_courtesy_block, ma allow_double_booking garantisce che
            // il blocco auto di cortesia NON venga MAI rifiutato per conflitto, anche
            // se occupa un veicolo gia' prenotato (l'OTP cortesia_durata_extra ha gia'
            // autorizzato la sovrapposizione a monte).
            allow_double_booking: true,
            parent_carwash_booking_id: data.id,
            courtesy_duration_minutes: courtesyWindow.durationMin,
            customer: { customerId: formData.customer_id },
            createdBy: 'admin_panel_courtesy_drive',
          },
        }
        const { data: courtesyRow, error: courtesyErr } = await supabase
          .from('bookings')
          .insert([courtesyShadow])
          .select('id')
          .single()
        if (courtesyErr) {
          console.error('[CarWashBookingsTab] failed to insert courtesy shadow rental:', courtesyErr)
          toast.error(`Lavaggio creato ma blocco auto di cortesia fallito: ${courtesyErr.message}`)
        } else {
          await supabase.from('bookings').update({
            booking_details: {
              ...(data.booking_details || {}),
              courtesy_drive: {
                vehicle_id: courtesyVehicle.id,
                vehicle_name: courtesyVehicle.display_name,
                vehicle_plate: courtesyVehicle.plate || null,
                duration_minutes: courtesyWindow.durationMin,
                window_start: startIso,
                window_end: endIso,
                shadow_booking_id: courtesyRow.id,
              },
            },
          }).eq('id', data.id)
          toast.success(`Auto di cortesia ${courtesyVehicle.display_name} bloccata`)
        }
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err)
        console.error('[CarWashBookingsTab] courtesy shadow insert exception:', err)
        toast.error(`Errore blocco auto di cortesia: ${msg}`)
      }
    }

    // ─── Auto di cortesia (23/11/2026): noleggio vero sull'auto scelta ──────
    // Finestra reale (parte quando l'auto e' libera), prezzo 0: il costo e'
    // gia' sul lavaggio (niente doppio conteggio in report e fatture). Poi il
    // contratto come per un noleggio: generate-contract e signature-init, che
    // rispetta Centralina Pro > Invio contratto (es. 1 ora prima del ritiro).
    if (cortesiaScelta) {
      const sc = cortesiaScelta
      try {
        const washIsPaid = ['paid', 'completed', 'succeeded'].includes((formData.payment_status || '').toLowerCase())
        const { data: riga, error: errRiga } = await supabase
          .from('bookings')
          .insert([{
            service_type: 'rental',
            service_name: `Auto di Cortesia — ${customerName}`,
            vehicle_name: sc.veicolo.display_name,
            vehicle_plate: sc.veicolo.plate || null,
            vehicle_id: sc.veicolo.id,
            customer_name: customerName,
            customer_email: customerEmail || null,
            customer_phone: customerPhone || null,
            guest_name: customerName,
            guest_email: customerEmail || null,
            guest_phone: customerPhone || null,
            pickup_date: sc.inizio,
            dropoff_date: sc.fine,
            pickup_location: 'DR7 - Auto di Cortesia',
            dropoff_location: 'DR7 - Auto di Cortesia',
            price_total: 0,
            currency: 'EUR',
            status: 'confirmed',
            payment_status: washIsPaid ? 'paid' : 'pending',
            payment_method: formData.payment_method || null,
            booking_details: {
              is_courtesy_block: true,
              parent_carwash_booking_id: data.id,
              courtesy_duration_minutes: sc.ore * 60,
              courtesy_service_id: sc.scheda.id,
              courtesy_service_name: sc.scheda.name,
              courtesy_option: sc.opzione,
              incluso_nel_lavaggio: true,
              customer: { customerId: formData.customer_id },
              createdBy: 'admin_panel_auto_cortesia',
            },
          }])
          .select('id')
          .single()
        if (errRiga) throw errRiga
        await supabase.from('bookings').update({
          booking_details: {
            ...(data.booking_details || {}),
            courtesy_drive: {
              vehicle_id: sc.veicolo.id,
              vehicle_name: sc.veicolo.display_name,
              vehicle_plate: sc.veicolo.plate || null,
              duration_minutes: sc.ore * 60,
              duration_label: sc.opzione.label,
              window_start: sc.inizio,
              window_end: sc.fine,
              service_id: sc.scheda.id,
              service_name: sc.scheda.name,
              shadow_booking_id: riga.id,
            },
          },
        }).eq('id', data.id)
        toast.success(`Auto di cortesia ${sc.veicolo.display_name} bloccata`)

        // Contratto: se la scheda cliente e' incompleta il server dice cosa
        // manca (422) e il contratto si rigenera dal calendario noleggio.
        try {
          const gc = await authFetch('/.netlify/functions/generate-contract', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ bookingId: riga.id, verificaDati: true }),
          })
          const gcData = await gc.json().catch(() => ({} as Record<string, unknown>))
          if (gc.status === 422 && Array.isArray((gcData as { datiMancanti?: unknown }).datiMancanti)) {
            toast.error(`Contratto auto di cortesia non generato: mancano ${(gcData as { datiMancanti: string[] }).datiMancanti.join(', ')}. Completa la scheda cliente e genera il contratto dal Calendario Noleggio.`, { duration: 12000 })
          } else if (!gc.ok || !(gcData as { url?: string }).url) {
            toast.error('Contratto auto di cortesia non generato: ' + String((gcData as { error?: string }).error || (gcData as { reason?: string }).reason || `HTTP ${gc.status}`), { duration: 10000 })
          } else {
            const sig = await fetch('/.netlify/functions/signature-init', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ bookingId: riga.id }),
            })
            const sigData = await sig.json().catch(() => ({} as { programmato?: boolean; message?: string; error?: string }))
            if (!sig.ok) toast.error('Contratto auto di cortesia generato, invio firma non riuscito: ' + (sigData.error || `HTTP ${sig.status}`), { duration: 10000 })
            else toast.success(sigData.programmato ? (sigData.message || 'Invio contratto auto di cortesia programmato') : 'Contratto auto di cortesia inviato per la firma', { duration: 6000 })
          }
        } catch (e) {
          toast.error('Contratto auto di cortesia: ' + (e instanceof Error ? e.message : 'errore'), { duration: 10000 })
        }
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err)
        console.error('[CarWashBookingsTab] auto di cortesia insert failed:', err)
        toast.error(`Lavaggio creato ma auto di cortesia NON bloccata: ${msg}`, { duration: 10000 })
      }
    }

    // Generate fattura ONLY if paid AND if the payment method has
    // auto_invoice=true in Centralina Pro > Fiscale (admin-managed —
    // niente piu' liste hardcoded di metodi). Inoltre niente fattura
    // se il prezzo finale e' 0 (lavaggio in omaggio / override admin).
    // 2026-08: la regola auto-fattura per metodo di pagamento vive SOLO nel server
    // (generate-invoice-from-booking legge Centralina Pro > Fiscale e salta se il
    // metodo ha auto_invoice=false). Niente pre-check client (divergeva su cache/label).
    // Su 'paid' chiamiamo sempre; il server rispetta Centralina per metodo.
    const isPaid = formData.payment_status === 'paid' || formData.payment_status === 'completed' || formData.payment_status === 'succeeded'
    const _priceCents = Number(data?.price_total) || 0
    const isZeroPrice = _priceCents <= 0

    if (isPaid && !isZeroPrice) {
      try {
        const invoiceResponse = await authFetch('/.netlify/functions/generate-invoice-from-booking', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ bookingId: data.id, includeIVA: true })
        })
        if (invoiceResponse.ok) {
          const invoiceData = await invoiceResponse.json()
          logger.log('✅ Fattura created:', invoiceData.invoice?.numero_fattura)
        } else {
          const errData = await invoiceResponse.json().catch(() => ({}))
          const errMsg = errData.message || errData.error || invoiceResponse.statusText
          logger.warn('⚠️ Fattura generation failed:', errMsg)
          // Open customer edit modal if missing data (address/codice fiscale)
          if (errMsg.includes('obbligatorio') || errMsg.includes('incomplete') || errMsg.includes('missing')) {
            toast.error(`Dati cliente incompleti per la fattura. Completa i dati.`, { duration: 8000 })
            openEditCustomer(formData.customer_id)
          } else {
            toast.error(`Fattura non generata: ${errMsg}`, { duration: 8000 })
          }
        }
      } catch (invoiceError) {
        console.error('⚠️ Failed to generate fattura:', invoiceError)
      }
    }

    // Handle Nexi Pay by Link.
    // 2026-05-28: il link parte SEMPRE quando Pay by Link + Da Saldare,
    // anche con Conferma Prenotazione ON. Il cliente riceve DUE messaggi:
    // (1) conferma "Prenotazione confermata — Da saldare" (vedi sotto) e
    // (2) link di pagamento da completare quando vuole. Cosi' il cliente
    // sa che il posto e' bloccato e ha comunque il link a portata di mano
    // se vuole pagare prima di arrivare. La regola precedente (2026-05-27,
    // link saltato con Conferma ON) e' stata revocata su richiesta utente.
    // 2026-08-17 (segnalazione direzione): il link chiedeva sempre il TOTALE.
    // Aggiungendo un servizio a un lavaggio gia' pagato (anche pagato in parte
    // con lo stesso Pay by Link) il cliente si vedeva richiedere di nuovo tutto,
    // acconto compreso. Ora si chiede solo il RESIDUO; se non resta niente da
    // incassare non parte nessun link.
    const isNexiPending = formData.payment_status === 'pending'
      && isNexiPayByLink(formData.payment_method)
    if (isNexiPending && data && daIncassare <= 0) {
      toast('Nessun importo residuo: link di pagamento non inviato.', { icon: 'i' })
    } else if (isNexiPending && data) {
      try {
        const linkRes = await authFetch('/.netlify/functions/nexi-pay-by-link', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            bookingId: data.id,
            amount: daIncassare,
            customerEmail: customerEmail || '',
            customerName: customerName || 'Cliente',
            description: `Lavaggio DR7 - ${serviceNames}`,
            expirationHours: 1,
            // Con un acconto gia' incassato il link e' un SALDO: il callback
            // deve SOMMARE l'importo all'acconto invece di sovrascriverlo, e
            // segnare "pagato" solo se copre il totale (stessa regola del
            // Noleggio). Senza questo flag l'acconto spariva dalla riga.
            ...(accontoCents > 0 ? { paymentPurpose: 'booking_topup' } : {}),
          })
        })
        const linkData = await linkRes.json()
        if (linkRes.ok && linkData.paymentUrl) {
          // Save payment link to booking_details so calendar shows orange
          await supabase.from('bookings').update({
            booking_details: {
              ...data.booking_details,
              nexi_payment_link: linkData.paymentUrl,
              nexi_order_id: linkData.orderId || null,
              payment_link_created_at: new Date().toISOString(),
              payment_link_expires_at: linkData.expiresAt || new Date(Date.now() + 60 * 60 * 1000).toISOString(),
            }
          }).eq('id', data.id)

          if (customerPhone) {
            const amountStr = totalPrice.toFixed(2)
            const bookingRef = (data?.id || '').substring(0, 8).toUpperCase() || 'N/A'
            const firstName = customerName?.split(' ')[0] || 'Cliente'
            // Cerca il service_type del booking appena creato così il
            // resolver può scegliere il template Prime Wash giusto.
            const newBookingSvc = (data as { service_type?: string } | null)?.service_type || 'car_wash'
            const waResp = await fetch('/.netlify/functions/send-whatsapp-notification', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                customPhone: customerPhone,
                // BUG FIX 2026-05-13: era hardcoded 'pro_richiesta_pagamento' →
                // bypassava handled_events. Adesso legacy key + booking
                // service_type così il resolver sceglie il custom Prime
                // Wash via service-type ranking.
                templateKey: 'payment_link_customer',
                booking: { service_type: newBookingSvc },
                // Alias every placeholder the Pro template might use so
                // nothing leaks as raw "{...}" text to the customer.
                templateVars: {
                  // Both customer_name and nome get firstName so the alias
                  // propagation in send-whatsapp doesn't overwrite {nome}
                  // with the full name (incident 2026-05-13).
                  customer_name: firstName,
                  nome: firstName,
                  amount: amountStr,
                  total: amountStr,
                  importo: amountStr,
                  totale: amountStr,
                  link: linkData.paymentUrl,
                  payment_link: linkData.paymentUrl,
                  booking_id: bookingRef,
                  booking_ref: bookingRef,
                  expiry: '1 ora',
                },
                skipHeader: true,
              })
            })
            const waResult = await waResp.json().catch(() => ({}))
            if (!waResp.ok || waResult?.skipped) {
              toast.error('Nessun template configurato in Messaggi di Sistema Pro per "Invio link pagamento" (Lavaggio & Meccanica). Verifica il template "Link pagamento lavaggi": ATTIVO, body non vuoto, evento "Quando si invia il link di pagamento al cliente" spuntato, Tipo servizio = Lavaggio & Meccanica.', { duration: 12000 })
            }
          }
          toast.success('Pay by Link generato e inviato al cliente!')
        } else {
          toast.error('Errore generazione Pay by Link: ' + (linkData.error || 'Errore'))
        }
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      } catch (linkErr: any) {
        toast.error('Errore Pay by Link: ' + linkErr.message)
      }
    }

    // Send WhatsApp notification
    try {
      const paymentStatus = isNexiPending ? 'unpaid' : (formData.payment_status || 'unpaid')
      // 2026-08-17: l'acconto incassato non arrivava mai al messaggio — un
      // lavaggio pagato a meta' veniva annunciato come "pagato 0".
      const amountPaid = paymentStatus === 'paid' ? totalPrice * 100 : accontoCents

      // Send admin notification (detailed internal format)
      await fetch('/.netlify/functions/send-whatsapp-notification', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          // Opt-in: resolves to centralina_pro_config admin_whatsapp_phone
          // server-side. Without this flag the sender skips (no recipient).
          notifyAdmin: true,
          booking: {
            id: data.id || '',
            service_type: 'car_wash',
            service_name: serviceNames,
            customer_name: customerName,
            customer_email: customerEmail,
            customer_phone: customerPhone,
            vehicle_plate: vehiclePlate || null,
            appointment_date: appointmentDateTime,
            price_total: totalPrice * 100,
            payment_status: paymentStatus,
            booking_details: {
              serviceName: serviceNames,
              amountPaid: amountPaid,
              notes: formData.notes || ''
            }
          }
        })
      })

      // Send customer confirmation message.
      // 2026-05-28: rimosso il gate `!isNexiPending` — quando Conferma e'
      // ON con Pay by Link, il cliente deve ricevere SIA il conferma SIA
      // il link (vedi commento sul blocco PbL piu' sopra). Il gate
      // `!isPendingNotConfirmed` salta solo il caso Da Saldare senza
      // Conferma (lo manderemo quando l'admin segna pagato).
      const isPendingNotConfirmed =
        !confirmBooking
        && formData.payment_status !== 'paid'
        && formData.payment_status !== 'completed'
        && formData.payment_status !== 'succeeded'
      if (customerPhone && !isPendingNotConfirmed) {
        const custFirstName = customerName?.split(' ')[0] || 'Cliente'
        const apptDt = new Date(appointmentDateTime)
        // Short date — the Pro "Conferma Lavaggio" body uses "24/04/2026"
        // style, not the long "sabato 24 aprile 2026" form.
        const fmtDateShort = apptDt.toLocaleDateString('it-IT', { day: '2-digit', month: '2-digit', year: 'numeric', timeZone: 'Europe/Rome' })
        const fmtDateLong = apptDt.toLocaleDateString('it-IT', { weekday: 'long', day: '2-digit', month: 'long', year: 'numeric', timeZone: 'Europe/Rome' })
        const fmtTime = apptDt.toLocaleTimeString('it-IT', { hour: '2-digit', minute: '2-digit', hour12: false, timeZone: 'Europe/Rome' })
        const totalEur = totalPrice.toFixed(2)
        // 2026-07-20: mai mostrare il valore grezzo inglese ("unpaid") nel
        // messaggio al cliente. Mappa SEMPRE in italiano.
        const paymentInfoLabel = paymentStatus === 'paid' || paymentStatus === 'succeeded' || paymentStatus === 'completed'
          ? 'Pagato'
          : (paymentStatus === 'pending' || paymentStatus === 'unpaid' || paymentStatus === 'partial' || paymentStatus === 'nexi_pay_by_link')
            ? 'Da saldare'
            : '—'

        // service_type del booking corrente (può essere car_wash o mechanical).
        // Serve al resolver per scegliere il template Prime Wash custom giusto.
        const confSvc = (data as unknown as { service_type?: string })?.service_type || 'car_wash'
        // Conferma Prenotazione spuntata + payment_status ancora pending =>
        // evento dedicato "booking_confirmed_da_saldare" (instrada al
        // template "Prenotazione Da Saldare Confermata", separato dalla
        // conferma lavaggio standard).
        const isPendingPayment = paymentStatus !== 'paid' && paymentStatus !== 'completed' && paymentStatus !== 'succeeded'
        const isMech = confSvc === 'mechanical' || confSvc === 'mechanical_service'
        // Un solo template "Conferma Lavaggio" / "Conferma Meccanica" gestisce
        // sia il caso "pagato" sia "da saldare" tramite il placeholder
        // {payment_info}. Per il caso Nexi PbL + Da Saldare + Conferma ON
        // si vuole che partano DUE messaggi (la conferma + il link), quindi
        // qui mandiamo sempre la conferma e il blocco isNexiPending sotto
        // si occupa del link.
        // Eccezione unica: pending + Conferma OFF -> nessun messaggio
        // (la booking e' ancora bozza, mandare conferma e' fuorviante).
        let eventKey: string | null
        if (isPendingPayment && !confirmBooking) {
          eventKey = null
        } else {
          eventKey = isMech ? 'mechanical_new_customer' : 'carwash_new_customer'
        }
        // Extract templateVars once so the per-method block below can reuse them.
        const waTemplateVars = {
          // Customer
          customer_name: custFirstName,
          nome: custFirstName,
          // Service
          service_name: serviceNames,
          servizio: serviceNames,
          // Date/time (short + long + aliases)
          appointment_date: fmtDateShort,
          appointment_time: fmtTime,
          date: fmtDateShort,
          time: fmtTime,
          data: fmtDateShort,
          ora: fmtTime,
          data_lunga: fmtDateLong,
          // Totals
          total: totalEur,
          totale: totalEur,
          amount: totalEur,
          importo: totalEur,
          // Vehicle
          vehicle_plate: vehiclePlate || '',
          targa: vehiclePlate || '',
          plate: vehiclePlate || '',
          // Payment status label
          payment_info: paymentInfoLabel,
          payment_status: paymentInfoLabel,
          pagamento: paymentInfoLabel,
          // Booking id
          booking_id: (data?.id || '').substring(0, 8).toUpperCase(),
          booking_ref: (data?.id || '').substring(0, 8).toUpperCase(),
          // Notes
          notes: formData.notes || '',
          note: formData.notes || '',
        }
        // eventKey può essere null quando booking pending + Conferma OFF
        // (l'admin non vuole far partire niente fino al pagamento o al
        // tick di Conferma). In quel caso saltiamo SILENZIOSAMENTE il send.
        const waResp = eventKey ? await fetch('/.netlify/functions/send-whatsapp-notification', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            customPhone: customerPhone,
            templateKey: eventKey,
            booking: { service_type: confSvc },
            templateVars: waTemplateVars,
            skipHeader: true,
          })
        }) : null
        const waResult = waResp ? await waResp.json().catch(() => ({})) : null
        if (!eventKey) {
          logger.log('[Save] Carwash/Meccanica pending senza Conferma — nessun WhatsApp inviato')
        } else if (!waResp?.ok || waResult?.skipped) {
          toast.error('Template mancante in Messaggi di Sistema Pro: pro_conferma_lavaggio')
        } else {
          logger.log('✅ WhatsApp customer confirmation sent to', customerPhone)
        }

        // Per-payment-method receipt event — fires IN ADDITION to the
        // conferma above when admin saves a paid lavaggio with Conferma
        // Prenotazione ticked. Admin can have a dedicated template per
        // method by ticking the matching event in handled_events.
        if (confirmBooking && !isPendingPayment) {
          const pm = String(formData.payment_method || '').toLowerCase().trim()
          // Prefisso eventi PER-METODO: carwash_paid_* o mechanical_paid_*
          // invece di booking_paid_* (che sono "globali" e venivano
          // intercettati da "Conferma Noleggio"). Cosi' il template
          // sbagliato non puo' partire piu'.
          const evtPrefix = isMech ? 'mechanical' : 'carwash'
          let methodEvent: string | null = null
          if (pm.includes('contanti') || pm === 'cash' || pm === 'prepagata') methodEvent = `${evtPrefix}_paid_cash`
          else if (pm.includes('carta') || pm.includes('bancomat') || pm === 'pos') methodEvent = `${evtPrefix}_paid_card`
          else if (pm.includes('bonifico') || pm.includes('sepa')) methodEvent = `${evtPrefix}_paid_bank_transfer`
          else if (pm === 'paypal') methodEvent = `${evtPrefix}_paid_paypal`
          else if (pm.includes('wallet') || pm === 'credit wallet') methodEvent = `${evtPrefix}_paid_wallet`

          if (methodEvent) {
            const finalMethodEvent = methodEvent
            fetch('/.netlify/functions/send-whatsapp-notification', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                customPhone: customerPhone,
                templateKey: finalMethodEvent,
                booking: { service_type: confSvc },
                templateVars: waTemplateVars,
                skipHeader: true,
              })
            }).then(() => logger.log(`✅ Per-method WhatsApp sent (${finalMethodEvent}) to`, customerPhone))
              .catch(err => console.error(`⚠️ Per-method WhatsApp (${finalMethodEvent}) failed:`, err))
          }
        }
      }
    } catch (whatsappError) {
      console.error('⚠️ WhatsApp notification failed:', whatsappError)
    }

    // DR7 Privilege — fire-and-forget AFTER the conferma lavaggio so the
    // privilege code lands on WhatsApp after the booking confirmation, not
    // before. Backend is idempotent (dr7_privilege_sent_at).
    if (isPaid && data?.id) {
      authFetch('/.netlify/functions/trigger-dr7-privilege', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ bookingId: data.id, kind: 'lavaggio' }),
      }).catch(() => { /* non-blocking */ })
    }

    // Add to Google Calendar — derivo year/month/day/hours/minutes
    // dall'appointmentDateTime ISO (gia\' in Rome TZ).
    try {
      const durationMinutes = getTotalDuration()
      const _ad = new Date(appointmentDateTime)
      const _y = _ad.getFullYear()
      const _mo = _ad.getMonth() + 1
      const _d = _ad.getDate()
      const _h = _ad.getHours()
      const _mi = _ad.getMinutes()
      const endDate = new Date(_y, _mo - 1, _d, _h, _mi + durationMinutes, 0)
      const endDateStr = `${_y}-${String(_mo).padStart(2, '0')}-${String(_d).padStart(2, '0')}`
      const endTimeStr = `${String(endDate.getHours()).padStart(2, '0')}:${String(endDate.getMinutes()).padStart(2, '0')}`

      await fetch('/.netlify/functions/create-calendar-event', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          vehicleName: `🧼 ${serviceNames}${vehicleMakeModel ? ` - ${vehicleMakeModel}` : ''}${vehiclePlate ? ` [${vehiclePlate}]` : ''}`,
          customerName,
          customerEmail,
          customerPhone,
          pickupDate: formData.appointment_date,
          pickupTime: formData.appointment_time,
          returnDate: endDateStr,
          returnTime: endTimeStr,
          pickupLocation: 'DR7 - Car Wash',
          returnLocation: 'DR7 - Car Wash',
          totalPrice: totalPrice,
          bookingId: data.id
        })
      })
    } catch (calendarError) {
      console.error('⚠️ Failed to create Google Calendar event:', calendarError)
    }

    // Success — UI updates automatically
    setShowForm(false)
    resetWizard()
    loadData()

    // Carta Punti: consuma l'override così la PROSSIMA prenotazione con
    // questo metodo di pagamento richiede un nuovo OTP. Per gli altri
    // metodi non c'è nulla da consumare.
    if (isCartaPunti(formData.payment_method)) {
      try { await override.consumeOverride('carta_punti_lavaggio') } catch (e) {
        logger.warn('[carta_punti] consumeOverride failed:', e)
      }
    }

    // Mantieni il lock attivo per 3 secondi DOPO il successo: copre la
    // finestra tra setShowForm(false) (state async) e il re-render del
    // DOM senza la form. Senza questo delay un click rapido sul pulsante
    // ancora visibile creava una seconda prenotazione.
    setTimeout(() => { createBookingLockRef.current = false }, 3000)
  }

  // Helper function to check if two time ranges overlap
  function checkTimeOverlap(
    start1: string, duration1Minutes: number,
    start2: string, duration2Minutes: number
  ): boolean {
    // Parse time strings (HH:MM format)
    const [h1, m1] = start1.split(':').map(Number)
    const [h2, m2] = start2.split(':').map(Number)

    const start1Minutes = h1 * 60 + m1
    const end1Minutes = start1Minutes + duration1Minutes
    const start2Minutes = h2 * 60 + m2
    const end2Minutes = start2Minutes + duration2Minutes

    // Check if ranges overlap
    return start1Minutes < end2Minutes && end1Minutes > start2Minutes
  }

  async function handleSubmit() {
    // Re-entry guard. Il click handler nel bottone Salva ha gia' preso
    // submitLockRef SINCRONAMENTE prima di chiamarci, quindi qui controlliamo
    // solo `submitting` e `formSubmittedRef` (no submitLockRef check —
    // sarebbe sempre true e bloccherebbe il flusso).
    if (submitting || formSubmittedRef.current) {
      submitLockRef.current = false // libera il lock se rientriamo per errore
      return
    }
    // Assicura che il lock sia preso anche per call site che non passano
    // dal click handler (programmatic invocations, retry interni).
    submitLockRef.current = true
    // flushSync forza React a renderizzare il pulsante come disabled
    // IMMEDIATAMENTE (sync). Senza, React 18 batcha lo state update e
    // lascia il pulsante cliccabile per qualche ms — abbastanza per
    // intercettare un secondo click rapido.
    flushSync(() => setSubmitting(true))

    try {
      if (!selectedService) {
        toast.error('Seleziona almeno un servizio')
        setSubmitting(false)
        submitLockRef.current = false
        return
      }

      if (!formData.customer_id) {
        toast.error('Seleziona un cliente')
        setSubmitting(false)
        submitLockRef.current = false
        return
      }

      if (!formData.appointment_time) {
        toast.error('Seleziona un orario')
        setSubmitting(false)
        submitLockRef.current = false
        return
      }

      const totalDuration = getTotalDuration()
      const serviceNames = buildServiceNames()

      // ===== AUTO DI CORTESIA: OTP SOLO se durata > lavaggio =====
      // 2026-06-03: se l'admin ha scelto un'auto di cortesia (Prime Courtesy
      // Drive) con durata SUPERIORE a quella del lavaggio (arrotondata all'ora),
      // serve l'OTP direzionale prima di salvare. Operatori con bypass passano
      // direttamente; gli altri vedono il modal e il save riprende dopo
      // l'approvazione (resume hook).
      // 2026-06-05: il CONFLITTO veicolo NON richiede più OTP né blocca. Il
      // blocco auto di cortesia è una shadow row con is_courtesy_block +
      // allow_double_booking, quindi può sovrapporsi liberamente a un'altra
      // prenotazione: nessun OTP, nessun blocco "ON CONFLICT". L'OTP resta
      // SOLO per la regola di business "durata cortesia > lavaggio".
      if (courtesyExceedsWash && !override.hasOverride('cortesia_durata_extra')) {
        const reqH = Math.round(courtesyChosenMin / 60 * 10) / 10
        const washH = Math.round(washOnlyMin / 60 * 10) / 10
        const bypassed = override.requestOverride(
          'cortesia_durata_extra',
          `Auto di cortesia: durata ${reqH}h superiore al lavaggio ${washH}h (auto: ${courtesyAutoHours}h). Richiede autorizzazione direzionale.`,
        )
        if (!bypassed) {
          // Modal aperto — il save riprende dopo l'OTP via resume hook.
          pendingCortesiaResumeRef.current = true
          setSubmitting(false)
          submitLockRef.current = false
          return
        }
        // bypassed=true: per-operator bypass attivo, proseguiamo.
      }

      // ===== SCHEDULING RULES VALIDATION =====
      // Enforce non-negotiable scheduling rules for WASH events
      logger.log('🔍 Validating scheduling rules for wash booking...')
      logger.log(`  Services: ${serviceNames}`)
      logger.log(`  Date: ${formData.appointment_date}`)
      logger.log(`  Time: ${formData.appointment_time}`)
      logger.log(`  Total Duration: ${totalDuration} min`)

      // Create wash event datetime
      const [year, month, day] = formData.appointment_date.split('-').map(Number)
      const [hours, minutes] = formData.appointment_time.split(':').map(Number)
      const washDateTime = new Date(year, month - 1, day, hours, minutes, 0)

      const washEvent = {
        type: 'WASH' as const,
        dateTime: washDateTime,
        vehicleName: serviceNames,
        durationMinutes: totalDuration
      }

      const schedulingValidation = await validateScheduling(washEvent)

      if (!schedulingValidation.isValid) {
        console.error('❌ Scheduling validation failed:', schedulingValidation.errors)

        // 2026-05-28: la validazione scheduling (LAVAGGIO+LAVAGGIO simultaneo,
        // gap LAVAGGIO+RICONSEGNA 30min, gap LAVAGGIO+RITIRO 15min) NON deve
        // essere un hard-block. Direzione/operatori con `role:bypass-otp`
        // possono sovrapporre direttamente; gli altri ricevono il modal OTP
        // 'carwash_slot_occupied' e il save riprende dopo l'approvazione
        // (via resume hook). Prima qui partiva un toast.error che impediva
        // anche a Super Admin di forzare uno slot occupato — bug visto
        // in produzione: button Conferma greyed pure con bypass attivo.
        if (override.hasOverride('carwash_slot_occupied')) {
          logger.log('ADMIN OVERRIDE: scheduling validation bypassata via OTP', schedulingValidation.errors)
        } else {
          // Build error message per il modal OTP (la direzione vede esattamente
          // quale regola viene violata e con quale prenotazione).
          let errorMessage = 'CONFLITTO DI PROGRAMMAZIONE\n\n'
          errorMessage += 'La prenotazione lavaggio viola le regole di programmazione:\n\n'
          schedulingValidation.errors.forEach((error, index) => {
            errorMessage += `${index + 1}. ${error.message}\n\n`
          })
          errorMessage += 'Sovrapporre richiede autorizzazione direzionale.'

          // 05/10/2026 (direzione): popup rosso con sirena anche sul lavaggio,
          // per tutti (anche con bypass). Gia' accettato sull'orario = niente bis.
          const chiaveSlot = `${formData.appointment_date}|${formData.appointment_time}`
          if (slotAvvisoAccettatoRef.current !== chiaveSlot) {
            const dettaglioRegole = schedulingValidation.errors.map(e => e.message).join('\n')
            if (!(await confermaSlotOccupato(dettaglioRegole))) {
              setSubmitting(false)
              submitLockRef.current = false
              return
            }
            slotAvvisoAccettatoRef.current = chiaveSlot
          }

          const bypassed = override.requestOverride('carwash_slot_occupied', errorMessage)
          if (!bypassed) {
            // Modal aperto — il save riprende dopo OTP approval via resume hook
            setSubmitting(false)
            submitLockRef.current = false
            return
          }
          // bypassed=true: per-operator bypass attivo, procediamo direttamente
        }
      } else {
        logger.log('✅ Scheduling validation passed')
      }

      // ADMIN PANEL: Always allow bookings, just show warning if there's a conflict
      logger.log('🔧 ADMIN PANEL: Checking for conflicts (informational only)')

      const newBookingDuration = totalDuration

      // Check if there's already a booking that overlaps with this time slot (informational only)
      const { data: existingBookings, error: checkError } = await supabase
        .from('bookings')
        .select('id, customer_name, appointment_date, appointment_time, service_name, booking_details')
        .eq('service_type', 'car_wash')
        .not('status', 'in', '(cancelled,annullata,expired)')
        .gte('appointment_date', formData.appointment_date)
        .lte('appointment_date', `${formData.appointment_date}T23:59:59`)

      if (checkError) {
        console.error('Error checking existing bookings:', checkError)
      }

      // Check if there's a time conflict considering service durations
      let hasConflict = false
      let conflictingBooking = null
      let conflictDetails = ''

      // Filter out "Lavaggio Rientro" — internal return washes don't count as conflicts
      const realBookings = (existingBookings || []).filter(b => b.customer_name !== 'Lavaggio Rientro')
      if (realBookings.length > 0) {
        for (const booking of realBookings) {
          const bookingTime = booking.appointment_time || new Date(booking.appointment_date).toLocaleTimeString('it-IT', { hour: '2-digit', minute: '2-digit', hour12: false })

          // Get the service duration of the existing booking
          const existingService = carWashServices.find(s => s.name === booking.service_name)
          const existingDuration = existingService?.durationMinutes || 60 // Default to 1 hour if not found

          // Check if time ranges overlap
          if (checkTimeOverlap(formData.appointment_time, newBookingDuration, bookingTime, existingDuration as number)) {
            hasConflict = true
            conflictingBooking = booking
            const endTime = bookingTime.split(':').map(Number)
            const endMinutes = endTime[0] * 60 + endTime[1] + existingDuration
            const endHour = Math.floor(endMinutes / 60)
            const endMin = endMinutes % 60
            conflictDetails = `${bookingTime} - ${endHour.toString().padStart(2, '0')}:${endMin.toString().padStart(2, '0')}`
            break
          }
        }
      }

      // Regola di business: NON si possono avere due lavaggi nello
      // stesso slot. Se il check ha trovato un conflitto, blocchiamo
      // con un messaggio chiaro all'operatore. L'admin doveva non poter
      // ignorare il conflitto: prima il codice loggava e proseguiva,
      // creando appuntamenti sovrapposti (caso reale verificato).
      // 2026-05-28: direzione puo' sovrapporre con OTP. Se l'override
      // 'carwash_slot_occupied' e' stato approvato (o per-operator bypass
      // attivo) procediamo. Altrimenti scatta il modal OTP.
      if (hasConflict && conflictingBooking) {
        if (override.hasOverride('carwash_slot_occupied')) {
          logger.log('ADMIN OVERRIDE: slot conflict bypassato via OTP', conflictingBooking.customer_name, conflictDetails)
        } else {
          logger.warn('Conflitto orario lavaggio:', conflictingBooking.customer_name, conflictDetails)
          const chiaveSlot = `${formData.appointment_date}|${formData.appointment_time}`
          if (slotAvvisoAccettatoRef.current !== chiaveSlot) {
            if (!(await confermaSlotOccupato(`Slot ${formData.appointment_time} occupato da ${conflictingBooking.customer_name || 'altro cliente'} (${conflictDetails}).`))) {
              setSubmitting(false)
              submitLockRef.current = false
              return
            }
            slotAvvisoAccettatoRef.current = chiaveSlot
          }
          const bypassed = override.requestOverride(
            'carwash_slot_occupied',
            `Slot ${formData.appointment_time} occupato da ${conflictingBooking.customer_name || 'altro cliente'} (${conflictDetails}). Sovrapporre richiede autorizzazione direzionale.`,
          )
          if (!bypassed) {
            // Modal aperto — il save riprende dopo OTP approval via resume hook
            return
          }
          // bypassed=true: per-operator bypass attivo, procediamo direttamente
        }
      }

      // Nessun conflitto: procediamo con la creazione (force=true per
      // bypassare i check backend visto che li abbiamo gia' validati qui).
      logger.log('ADMIN PANEL: Creating booking with admin override (no conflict)')
      await createBooking(true)
    } catch (error: unknown) {
      const _errMsg = error instanceof Error ? error.message : String(error)
      console.error('Failed to create booking:', error)

      // Handle any remaining errors in Italian
      const errorMessage = _errMsg || ''

      // If it's a conflict error even after admin override, show more details
      if (errorMessage.includes('Car wash slot already booked') ||
        errorMessage.includes('already booked') ||
        errorMessage.includes('Slot già occupato') ||
        errorMessage.includes('duplicate') ||
        errorMessage.includes('constraint')) {
        toast.error(
          `Impossibile creare la prenotazione. Dettaglio tecnico: ${errorMessage}. Possibile causa: Database constraint o trigger che blocca le doppie prenotazioni.`,
          { duration: 6000 }
        )
      } else {
        toast.error(`Errore nella creazione della prenotazione: ${errorMessage}`)
      }
    } finally {
      // Cooldown 3s: copre la finestra tra setShowForm(false) (state
      // async, non immediato) e il re-render senza la form. Un secondo
      // click su un pulsante ancora visibile creava un'altra prenotazione.
      setTimeout(() => {
        setSubmitting(false)
        submitLockRef.current = false
        createBookingLockRef.current = false
      }, 3000)
    }
  }

  // Snapshot inviato alla direzione con la richiesta OTP: la modal mostra
  // direttamente cliente/servizio/veicolo/data/totale così l'operatore vede
  // ESATTAMENTE cosa sta autorizzando senza dover aprire l'email.
  // Returns either a flat legacy dict OR the new structured shape
  // ({ customer, operation, diff, meta }). The modal + email both accept both.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const otpDetails = useMemo<any>(() => {
    const code = override.limitationState.limitationCode
    const fmtDateIt = (d: string) => {
      if (!d) return null
      const [y, mo, da] = d.split('-')
      return y && mo && da ? `${da}/${mo}/${y}` : d
    }
    const fmtEur = (n: number) => `€ ${n.toFixed(2)}`

    // Modifica di una prenotazione gia' esistente (paid/confirmed).
    // Fallback chain: pendingEditBookingRef (set right before requestOverride)
    // → editingBooking (modal open) → null. Senza questo fallback, se il
    // gate ri-fa fire dopo che il ref e' stato pulito (line ~201), la modal
    // OTP mostrava solo "Modifica prenotazione lavaggio" + "Data appuntamento"
    // perche' cadeva sul default formData/cust path con campi vuoti.
    if (code === 'paid_wash_modify') {
      const b = pendingEditBookingRef.current || editingBooking
      if (b) {
        const operatorEmail = typeof window !== 'undefined'
          ? (sessionStorage.getItem('admin-email') || null)
          : null
        const bookingRef = (b.id || '').substring(0, 8).toUpperCase() || null
        const apptDateStr = b.appointment_date
          ? fmtDateIt(String(b.appointment_date).split('T')[0])
          : null
        const totalEur = typeof b.price_total === 'number' ? fmtEur(b.price_total / 100) : null
        const amountPaid = typeof b.booking_details?.amountPaid === 'number'
          ? fmtEur(b.booking_details.amountPaid / 100)
          : null
        return {
          // Structured payload — il template email rende sezioni colorate
          customer: {
            Nome: b.customer_name || null,
            Email: b.customer_email || null,
            Telefono: b.customer_phone || null,
          },
          operation: {
            'Tipo operazione': 'Modifica prenotazione lavaggio (gia\' pagata o confermata)',
            'Riferimento': bookingRef ? `DR7-${bookingRef}` : null,
            Servizio: b.service_name || null,
            Veicolo: b.vehicle_name || null,
            Targa: b.vehicle_plate || null,
            'Data appuntamento': apptDateStr,
            Ora: b.appointment_time || null,
            'Importo totale': totalEur,
            'Acconto incassato': amountPaid,
            'Metodo pagamento': b.payment_method || null,
            'Stato pagamento': b.payment_status || null,
            'Stato prenotazione': b.status || null,
          },
          meta: {
            Operatore: operatorEmail,
            'Data richiesta': new Date().toLocaleString('it-IT', { timeZone: 'Europe/Rome', day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' }),
          },
        } as unknown as Record<string, string | null | undefined>
      }
    }

    // Nuova prenotazione — gate `prenotazione_lavaggio_conferma`. Usiamo lo
    // stato corrente del wizard (cliente selezionato + servizio + veicolo +
    // data/ora + totale).
    const cust = customers.find(c => c.id === formData.customer_id)
    const serviceLabel = buildServiceNames()
    const operatorEmail = typeof window !== 'undefined'
      ? (sessionStorage.getItem('admin-email') || null)
      : null
    const nowIt = new Date().toLocaleString('it-IT', { timeZone: 'Europe/Rome', day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' })

    // ─── wash.delete: contesto completo della prenotazione che si sta
    // eliminando. Letto da pendingDeleteBookingRef, settato proprio prima
    // di requestOverride in handleDeleteBooking.
    if (code === 'wash.delete') {
      const b = pendingDeleteBookingRef.current
      if (b) {
        const bookingRef = (b.id || '').substring(0, 8).toUpperCase() || null
        const totalEur = typeof b.price_total === 'number' ? fmtEur(b.price_total / 100) : null
        return {
          gate: {
            'Motivo OTP': 'Eliminazione prenotazione lavaggio — azione irreversibile.',
          },
          customer: {
            Nome: b.customer_name || null,
            Email: b.customer_email || null,
            Telefono: b.customer_phone || null,
          },
          operation: {
            'Tipo operazione': 'Elimina prenotazione lavaggio',
            'Riferimento': bookingRef ? `DR7-${bookingRef}` : null,
            Servizio: b.service_name || null,
            Veicolo: b.vehicle_name || null,
            Targa: b.vehicle_plate || null,
            'Data appuntamento': fmtDateIt(String(b.appointment_date || '').split('T')[0]),
            Ora: b.appointment_time || null,
            'Importo totale': totalEur,
            'Stato pagamento': b.payment_status || null,
            'Stato prenotazione': b.status || null,
          },
          meta: { Operatore: operatorEmail, 'Data richiesta': nowIt },
        } as unknown as Record<string, string | null | undefined>
      }
    }

    // ─── prenotazione_lavaggio_conferma: nuova prenotazione — snapshot
    // completo del wizard cosi' la direzione vede tutto il contesto
    // prima di approvare la conferma.
    if (code === 'prenotazione_lavaggio_conferma') {
      const duration = getTotalDuration()
      const categoryLabel = vehicleCategory === 'moto' ? 'Moto'
        : vehicleCategory === 'furgone' ? 'Furgone'
        : vehicleCategory === 'urban' ? 'Auto urban'
        : vehicleCategory === 'maxi' ? 'Auto maxi / SUV'
        : vehicleCategory === 'aziendali' ? 'Aziendale'
        : vehicleCategory || null
      return {
        gate: {
          'Motivo OTP': 'Conferma prenotazione lavaggio — la direzione vuole approvare ogni nuova prenotazione.',
        },
        customer: {
          Nome: cust?.full_name || null,
          Email: cust?.email || null,
          Telefono: cust?.phone || null,
        },
        operation: {
          'Tipo operazione': 'Nuova prenotazione lavaggio',
          Servizio: serviceLabel || null,
          'Durata stimata': duration > 0 ? `${duration} min` : null,
          Veicolo: vehicleMakeModel || null,
          Targa: vehiclePlate || null,
          'Tipo veicolo': categoryLabel,
          'Data appuntamento': fmtDateIt(formData.appointment_date),
          Ora: formData.appointment_time || null,
          'Importo totale': getFinalPrice() > 0 ? fmtEur(getFinalPrice()) : null,
          'Metodo pagamento': formData.payment_method || null,
          'Stato pagamento': formData.payment_status || null,
          Note: formData.notes || null,
        },
        meta: { Operatore: operatorEmail, 'Data richiesta': nowIt },
      } as unknown as Record<string, string | null | undefined>
    }

    // ─── manual_category_carwash: la targa non e' nel DB, l'operatore
    // chiede di selezionare categoria manualmente. Direzione vede targa
    // + cliente + appuntamento per autorizzare in sicurezza.
    if (code === 'manual_category_carwash') {
      return {
        gate: {
          'Motivo OTP': `Targa "${vehiclePlate || '(non inserita)'}" non trovata nel database veicoli. L'operatore vuole selezionare la categoria manualmente.`,
        },
        customer: {
          Nome: cust?.full_name || null,
          Email: cust?.email || null,
          Telefono: cust?.phone || null,
        },
        operation: {
          'Tipo operazione': 'Selezione manuale categoria veicolo (targa sconosciuta)',
          Targa: vehiclePlate || null,
          Servizio: serviceLabel || null,
          'Data appuntamento': fmtDateIt(formData.appointment_date),
          Ora: formData.appointment_time || null,
        },
        meta: { Operatore: operatorEmail, 'Data richiesta': nowIt },
      } as unknown as Record<string, string | null | undefined>
    }

    // ─── foreign_plate_carwash: targa estera, operatore chiede di
    // procedere comunque. Categoria viene scelta dall'operatore.
    if (code === 'foreign_plate_carwash') {
      const categoryLabel = pendingForeignCategory === 'urban' ? 'URBAN'
        : pendingForeignCategory === 'maxi' ? 'MAXI'
        : pendingForeignCategory || null
      return {
        gate: {
          'Motivo OTP': `Targa estera "${vehiclePlate || '(non inserita)'}" — il sistema non puo' classificare automaticamente. L'operatore propone categoria ${categoryLabel || '(in scelta)'}.`,
        },
        customer: {
          Nome: cust?.full_name || null,
          Email: cust?.email || null,
          Telefono: cust?.phone || null,
        },
        operation: {
          'Tipo operazione': 'Lavaggio targa estera',
          Targa: vehiclePlate || null,
          'Categoria scelta': categoryLabel,
          Servizio: serviceLabel || null,
          'Data appuntamento': fmtDateIt(formData.appointment_date),
          Ora: formData.appointment_time || null,
        },
        meta: { Operatore: operatorEmail, 'Data richiesta': nowIt },
      } as unknown as Record<string, string | null | undefined>
    }

    // Carta Punti — riusa la stessa snapshot del wizard ma flagga il
    // metodo di pagamento così la direzione capisce subito perché serve
    // l'OTP, e include ogni dettaglio operativo utile per autorizzare.
    if (code === 'carta_punti_lavaggio') {
      const categoryLabel = vehicleCategory === 'moto' ? 'Moto'
        : vehicleCategory === 'furgone' ? 'Furgone'
        : vehicleCategory === 'urban' ? 'Auto urban'
        : vehicleCategory === 'maxi' ? 'Auto maxi / SUV'
        : vehicleCategory === 'aziendali' ? 'Aziendale'
        : vehicleCategory || null
      const duration = getTotalDuration()
      return {
        gate: {
          'Motivo OTP': 'Pagamento con Carta Punti — ogni operazione richiede approvazione direzionale.',
          'Metodo pagamento': 'Carta Punti',
        },
        customer: {
          Nome: cust?.full_name || null,
          Email: cust?.email || null,
          Telefono: cust?.phone || null,
        },
        operation: {
          'Tipo operazione': 'Nuova prenotazione lavaggio (Carta Punti)',
          Servizio: serviceLabel || null,
          'Durata stimata': duration > 0 ? `${duration} min` : null,
          Veicolo: vehicleMakeModel || null,
          Targa: vehiclePlate || null,
          'Tipo veicolo': categoryLabel,
          'Data appuntamento': fmtDateIt(formData.appointment_date),
          'Ora appuntamento': formData.appointment_time || null,
          'Importo totale': getFinalPrice() > 0 ? fmtEur(getFinalPrice()) : null,
          'Stato pagamento': formData.payment_status || null,
          Note: formData.notes || null,
        },
        meta: { Operatore: operatorEmail, 'Data richiesta': nowIt },
      } as unknown as Record<string, string | null | undefined>
    }

    // Fallback — qualsiasi altro codice OTP che non ha un branch dedicato
    // sopra. Stessa filosofia: payload strutturato, l'auto-section nel
    // server lo rendera' sezionato.
    return {
      gate: {
        'Motivo OTP': editingBooking ? 'Modifica prenotazione lavaggio' : 'Nuova prenotazione lavaggio',
      },
      customer: {
        Nome: cust?.full_name || null,
        Email: cust?.email || null,
        Telefono: cust?.phone || null,
      },
      operation: {
        'Tipo operazione': editingBooking ? 'Modifica prenotazione lavaggio' : 'Nuova prenotazione lavaggio',
        Servizio: serviceLabel || null,
        Veicolo: vehicleMakeModel || null,
        Targa: vehiclePlate || null,
        'Data appuntamento': fmtDateIt(formData.appointment_date),
        Ora: formData.appointment_time || null,
        'Importo totale': getFinalPrice() > 0 ? fmtEur(getFinalPrice()) : null,
      },
      meta: { Operatore: operatorEmail, 'Data richiesta': nowIt },
    } as unknown as Record<string, string | null | undefined>
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    override.limitationState.limitationCode,
    customers,
    formData.customer_id,
    formData.appointment_date,
    formData.appointment_time,
    selectedService,
    selectedPriceOption,
    selectedExtras,
    extraPriceOptions,
    extraQuantities,
    primeFlex,
    manualPrice,
    vehicleMakeModel,
    editingBooking,
  ])

  if (loading) {
    return <ScheletroPagina card={4} righe={8} colonne={6} />
  }

  return (
    <div className="space-y-4 lg:space-y-6">
      {/* Hero header */}
      <div className="relative overflow-hidden bg-gradient-to-br from-theme-bg-secondary via-theme-bg-secondary to-theme-bg-tertiary rounded-2xl border border-theme-border p-5 lg:p-6">
        <div className="absolute -top-12 -right-12 w-56 h-56 bg-cyan-500/10 rounded-full blur-3xl pointer-events-none"/>
        <div className="absolute -bottom-12 -left-12 w-56 h-56 bg-blue-500/10 rounded-full blur-3xl pointer-events-none"/>
        <div className="relative flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
          <div className="flex items-start gap-3">
            <div className="w-11 h-11 rounded-xl bg-cyan-500/10 border border-cyan-500/30 grid place-items-center flex-shrink-0">
              <svg className="w-5 h-5 text-cyan-400" fill="none" stroke="currentColor" strokeWidth={1.8} viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" d="M3 16l4-4m0 0l4 4m-4-4v9m11-9V8.5M6.5 8.5h11M3 8.5L4.07 6.36a2 2 0 011.79-1.11h12.28a2 2 0 011.79 1.11L21 8.5"/>
              </svg>
            </div>
            <div className="min-w-0">
              <h2 className="text-xl lg:text-2xl font-bold text-theme-text-primary leading-tight">Prenotazioni Lavaggio</h2>
              <p className="text-xs lg:text-sm text-theme-text-muted mt-0.5">Lavaggio · Meccanica · Detailing · Storico e calendario</p>
            </div>
          </div>
          <div className="flex items-center gap-3">
            <span className="text-xs px-2.5 py-1 rounded-full bg-theme-bg-tertiary border border-theme-border text-theme-text-muted whitespace-nowrap">
              {bookings.length} prenotazion{bookings.length !== 1 ? 'i' : 'e'}
            </span>
            <button
              onClick={() => {
                if (!showForm) {
                  resetWizard()
                  // Apertura fresh: il session lock dev'essere disarmato
                  // altrimenti il nuovo Salva non parte (residuo della
                  // sessione precedente).
                  formSubmittedRef.current = false
                }
                setShowForm(!showForm)
              }}
              className="px-4 py-2 bg-dr7-gold hover:bg-[#0A8FA3] text-white font-semibold rounded-full transition-colors text-sm shadow-lg shadow-dr7-gold/20"
            >
              {showForm ? 'Chiudi' : '+ Nuova Prenotazione'}
            </button>
          </div>
        </div>
      </div>

      {/* 2026-05-22: Sezione titolo "Nuova Prenotazione Lavaggio" RIMOSSA.
          La hero header e' gia' renderizzata DENTRO il wizard (step 0,
          line ~2622) — averla anche fuori produceva un titolo duplicato
          come da feedback. */}

      {/* Search Bar — nascosta durante la creazione di una nuova prenotazione
          (serve solo per cercare nello storico delle prenotazioni esistenti). */}
      {!showForm && (
        <div className="mb-4 space-y-3">
          <BarraRicerca
            value={bookingSearchQuery}
            onChange={setBookingSearchQuery}
            placeholder="Cerca per codice, nome, email, telefono, targa o veicolo..."
          />
          {/* 2026-06-01: filtro periodo per appointment_date */}
          <DateRangeFilter value={bookingDateRange} onChange={setBookingDateRange} />
        </div>
      )}

      {/* Quick Edit Customer Modal */}
      <NewClientModal
        isOpen={editModalOpen}
        onClose={() => setEditModalOpen(false)}
        initialData={customerToEdit}
        onClientCreated={() => {
          refreshCustomers()
        }}
      />

      {/* New Client Modal for Wizard Step 3 */}
      <NewClientModal
        isOpen={showNewClientModal}
        onClose={() => setShowNewClientModal(false)}
        onClientCreated={async (clientId) => {
          setFormData(prev => ({ ...prev, customer_id: clientId }))
          setShowNewClientModal(false)
          // Await the refresh — without await, clicking "Conferma" right
          // after creating the customer made createBooking throw
          // "Cliente non trovato" because the local customers[] hadn't
          // re-populated yet.
          await refreshCustomers()
        }}
      />

      {/* ── Credito Wallet insufficiente: blocco esplicito ──────────────────
          15/09/2026 (direzione): senza copertura la prenotazione non si salva.
          Non e' un OTP: col toggle spento si auto-approverebbe in silenzio. */}
      {walletInsufficiente && (
        <div className="fixed inset-0 bg-theme-overlay backdrop-blur-sm flex items-end sm:items-center justify-center z-[60] p-0 sm:p-4">
          <div className="w-full sm:max-w-md bg-theme-bg-secondary sm:rounded-lg border border-red-500/40 overflow-hidden">
            <div className="p-4 border-b border-theme-border">
              <h3 className="text-lg font-bold text-red-500 dark:text-red-400">Credito Wallet insufficiente</h3>
            </div>
            <div className="p-4 space-y-3 text-sm">
              <p className="text-theme-text-primary">
                Il Credit Wallet non puo&apos; andare in negativo: cambia metodo di pagamento.
              </p>
              <div className="rounded-lg border border-theme-border bg-theme-bg-tertiary p-3 space-y-1">
                <div className="flex items-center justify-between">
                  <span className="text-theme-text-secondary">Credito disponibile</span>
                  <span className="font-semibold text-theme-text-primary">{formattaEuro(walletInsufficiente.saldo)}</span>
                </div>
                <div className="flex items-center justify-between">
                  <span className="text-theme-text-secondary">Importo richiesto</span>
                  <span className="font-semibold text-theme-text-primary">{formattaEuro(walletInsufficiente.dovuto)}</span>
                </div>
                <div className="flex items-center justify-between">
                  <span className="text-theme-text-secondary">Mancano</span>
                  <span className="font-semibold text-red-500 dark:text-red-400">
                    {formattaEuro(Math.round((walletInsufficiente.dovuto - walletInsufficiente.saldo) * 100) / 100)}
                  </span>
                </div>
              </div>
              <p className="text-theme-text-muted">La prenotazione non e&apos; stata salvata.</p>
            </div>
            <div className="p-4 border-t border-theme-border flex justify-end">
              <button
                type="button"
                onClick={() => setWalletInsufficiente(null)}
                className="px-4 py-2 rounded-lg bg-theme-bg-tertiary border border-theme-border text-theme-text-primary hover:bg-theme-bg-hover"
              >
                Ho capito
              </button>
            </div>
          </div>
        </div>
      )}

      {showForm && (
        <div className="bg-theme-bg-secondary rounded-2xl p-6 sm:p-8 border border-theme-border shadow-2xl mb-6">
          {/* Hero header — only visible on step 0 (matches the new design) */}
          {currentStep === 0 && (
            <div className="mb-6 pb-5 border-b border-theme-border">
              <h3 className="text-xl sm:text-2xl font-bold text-theme-text-primary">Nuova Prenotazione Lavaggio</h3>
              <p className="text-sm text-theme-text-muted mt-1">Crea una nuova prenotazione in pochi semplici passaggi.</p>
            </div>
          )}

          {/* Step Indicator — 2026-05-22: ricolorato a cyan come da mockup */}
          <div className="flex items-center justify-center mb-8">
            {[
              { step: 0 as const, label: 'Veicolo', sub: 'Dati del veicolo' },
              { step: 1 as const, label: 'Servizio', sub: 'Scegli il lavaggio' },
              { step: 2 as const, label: 'Extra', sub: 'Servizi aggiuntivi' },
              { step: 3 as const, label: 'Conferma', sub: 'Riepilogo e prenota' }
            ].map(({ step, label, sub }, idx) => (
              <div key={step} className="flex items-center">
                <button
                  type="button"
                  onClick={() => { if (step < currentStep) setCurrentStep(step) }}
                  disabled={step > currentStep}
                  className={`flex flex-col items-center ${step <= currentStep ? 'cursor-pointer' : 'cursor-default'}`}
                >
                  <div className={`relative w-10 h-10 rounded-full flex items-center justify-center text-sm font-bold transition-all ${
                    step === currentStep
                      ? 'bg-cyan-500 text-white ring-4 ring-cyan-500/25 shadow-lg shadow-cyan-500/30'
                      : step < currentStep
                        ? 'bg-cyan-500/80 text-white'
                        : 'bg-theme-bg-tertiary text-theme-text-muted border border-theme-border'
                  }`}>
                    {step < currentStep ? '✓' : step + 1}
                  </div>
                  <span className={`text-[11px] font-semibold mt-2 uppercase tracking-wide ${step <= currentStep ? 'text-theme-text-primary' : 'text-theme-text-muted'}`}>
                    {label}
                  </span>
                  <span className={`text-[10px] mt-0.5 hidden sm:block ${step <= currentStep ? 'text-theme-text-muted' : 'text-theme-text-muted/60'}`}>
                    {sub}
                  </span>
                </button>
                {idx < 3 && (
                  <div className={`w-12 sm:w-20 h-0.5 mx-2 mb-7 ${step < currentStep ? 'bg-cyan-500/60' : 'bg-theme-border'}`} />
                )}
              </div>
            ))}
          </div>

          {/* ===== STEP 0: Vehicle Identification ===== */}
          {currentStep === 0 && (
            <div className="space-y-5">
              {/* Card identificazione veicolo */}
              <div className="bg-theme-bg-tertiary/40 border border-theme-border rounded-2xl p-5 sm:p-6 space-y-5">
                <div className="flex items-start justify-between gap-3 flex-wrap">
                  <div>
                    <h3 className="text-lg font-bold text-theme-text-primary">Identificazione Veicolo</h3>
                    <p className="text-xs text-theme-text-muted mt-0.5">Inserisci la targa per identificare il veicolo.</p>
                  </div>
                  <span className="text-[10px] uppercase tracking-wider text-cyan-400 font-semibold px-2 py-1 rounded-full bg-cyan-500/10 border border-cyan-500/30 inline-flex items-center gap-1.5">
                    <svg className="w-3 h-3" fill="currentColor" viewBox="0 0 20 20"><path fillRule="evenodd" d="M18 10a8 8 0 11-16 0 8 8 0 0116 0zm-7-4a1 1 0 11-2 0 1 1 0 012 0zM9 9a1 1 0 000 2v3a1 1 0 001 1h1a1 1 0 100-2v-3a1 1 0 00-1-1H9z" clipRule="evenodd" /></svg>
                    Riconoscimento automatico attivo
                  </span>
                </div>

                {/* Tipo Targa tabs — Italiana | Estera | Moto | Furgone */}
                <div>
                  <label className="block text-[11px] uppercase tracking-wider font-semibold text-theme-text-muted mb-2">Tipo Targa</label>
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                    {([
                      { key: 'italiana', label: 'Italiana' },
                      { key: 'estera', label: 'Estera' },
                      { key: 'moto', label: 'Moto' },
                      { key: 'furgone', label: 'Furgone' },
                    ] as const).map(t => {
                      const active =
                        (t.key === 'moto' && vehicleCategory === 'moto') ||
                        (t.key === 'furgone' && vehicleCategory === 'furgone') ||
                        (t.key === 'estera' && targaVehicleInfo?.brand === 'Targa Estera') ||
                        (t.key === 'italiana' && vehicleCategory !== 'moto' && vehicleCategory !== 'furgone' && targaVehicleInfo?.brand !== 'Targa Estera')
                      return (
                        <button
                          key={t.key}
                          type="button"
                          onClick={() => {
                            if (t.key === 'moto') {
                              setVehicleCategory(vehicleCategory === 'moto' ? null : 'moto')
                              setTargaVehicleInfo(vehicleCategory === 'moto' ? null : { brand: 'Moto', model: '' })
                            } else if (t.key === 'furgone') {
                              // La targa di un furgone spesso non viene riconosciuta:
                              // si sceglie qui e resta comunque scrivibile a mano.
                              setVehicleCategory(vehicleCategory === 'furgone' ? null : 'furgone')
                              setTargaVehicleInfo(vehicleCategory === 'furgone' ? null : { brand: 'Furgone', model: '' })
                              setClassificationSource('manual')
                            } else if (t.key === 'estera') {
                              setShowForeignPlateModal(true)
                            } else {
                              setVehicleCategory(null)
                              setTargaVehicleInfo(null)
                            }
                          }}
                          className={`px-4 py-3 rounded-xl font-semibold text-sm border transition-all ${
                            active
                              ? 'bg-cyan-500 text-white border-cyan-500 shadow-lg shadow-cyan-500/25'
                              : 'bg-theme-bg-primary text-theme-text-secondary border-theme-border hover:border-cyan-400/60 hover:text-theme-text-primary'
                          }`}
                        >
                          {t.label}
                        </button>
                      )
                    })}
                  </div>
                </div>

                {/* Targa input + Riconosci Veicolo */}
                <div>
                  <label className="block text-[11px] uppercase tracking-wider font-semibold text-theme-text-muted mb-2">Targa</label>
                  <div className="flex flex-col sm:flex-row gap-2">
                    <div className="flex-1 relative">
                      <span className="absolute left-3 top-1/2 -translate-y-1/2 text-theme-text-muted pointer-events-none">
                        <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M3 13l1-3a4 4 0 014-3h8a4 4 0 014 3l1 3v5a1 1 0 01-1 1h-2a1 1 0 01-1-1v-1H7v1a1 1 0 01-1 1H4a1 1 0 01-1-1v-5z" /><circle cx="7" cy="15" r="1" fill="currentColor" /><circle cx="17" cy="15" r="1" fill="currentColor" /></svg>
                      </span>
                      <input
                        type="text"
                        value={vehiclePlate}
                        onChange={(e) => setVehiclePlate(e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, ''))}
                        placeholder="Es. AB123CD"
                        className="w-full pl-11 pr-4 py-3.5 bg-theme-bg-primary border border-theme-border rounded-xl text-theme-text-primary font-mono text-base tracking-widest uppercase placeholder:text-theme-text-muted/60 placeholder:tracking-normal focus:border-cyan-400 focus:outline-none focus:ring-2 focus:ring-cyan-400/20 transition-colors"
                        maxLength={10}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' && vehiclePlate.length >= 5 && !lookingUpTarga) {
                            e.preventDefault()
                            handleTargaLookup()
                          }
                        }}
                      />
                    </div>
                    <button
                      type="button"
                      data-targa-lookup
                      disabled={vehiclePlate.length < 5 || lookingUpTarga}
                      onClick={handleTargaLookup}
                      className={`px-6 py-3.5 rounded-xl font-bold text-sm transition-all whitespace-nowrap ${
                        vehiclePlate.length < 5 || lookingUpTarga
                          ? 'bg-theme-bg-tertiary text-theme-text-muted cursor-not-allowed'
                          : 'bg-cyan-500 hover:bg-cyan-600 text-white shadow-lg shadow-cyan-500/25 active:scale-[0.98]'
                      }`}
                    >
                      {lookingUpTarga ? 'Ricerca...' : '⊛ Riconosci Veicolo'}
                    </button>
                  </div>
                </div>

                {/* "oppure" divider */}
                <div className="flex items-center gap-3 text-xs text-theme-text-muted">
                  <div className="flex-1 h-px bg-theme-border" />
                  <span className="uppercase tracking-wider">oppure</span>
                  <div className="flex-1 h-px bg-theme-border" />
                </div>

                {/* Seleziona dalla lista — mostra dropdown delle targhe gia\'
                    presenti nei bookings di Prime Wash. Auto-fill al click. */}
                <div className="relative">
                  <button
                    type="button"
                    onClick={() => setShowExistingPlatesList(v => !v)}
                    className="w-full px-4 py-3 rounded-xl border border-theme-border bg-theme-bg-primary text-theme-text-secondary font-medium text-sm hover:border-theme-text-secondary hover:text-theme-text-primary transition-colors flex items-center justify-between gap-2"
                  >
                    <span className="flex items-center gap-2">
                      <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 6h16M4 12h16M4 18h7" /></svg>
                      Seleziona veicolo dalla lista
                    </span>
                    <svg className={`w-4 h-4 transition-transform ${showExistingPlatesList ? 'rotate-180' : ''}`} fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 9l-7 7-7-7" /></svg>
                  </button>

                  {showExistingPlatesList && (() => {
                    // Costruisco la lista unica di targhe dai bookings esistenti.
                    // I plates sono salvati in 4+ posti diversi: top-level
                    // vehicle_plate + booking_details.{vehicle_plate, targa,
                    // plate, vehicle.plate}. Controllo tutti per evitare buchi.
                    const seen = new Set<string>()
                    const uniqueByPlate = bookings
                      // eslint-disable-next-line @typescript-eslint/no-explicit-any
                      .map((b: any) => {
                        const bd = b.booking_details || {}
                        const rawPlate = b.vehicle_plate
                            || bd.vehicle_plate
                            || bd.targa
                            || bd.plate
                            || bd.vehicle?.plate
                            || bd.vehicle?.targa
                            || ''
                        const plate = String(rawPlate).toUpperCase().replace(/\s+/g, '').trim()
                        if (!plate || seen.has(plate) || hiddenPlates.has(plate)) return null
                        seen.add(plate)
                        return {
                            plate,
                            customerName: b.customer_name || bd.customer?.fullName || '',
                            makeModel: bd.vehicleMakeModel || bd.vehicle?.makeModel || bd.vehicle?.brand || b.vehicle_name || '',
                            lastDate: b.created_at || b.appointment_date || '',
                        }
                      })
                      .filter(Boolean) as { plate: string; customerName: string; makeModel: string; lastDate: string }[]

                    const q = existingPlatesSearch.trim()
                    const filtered = uniqueByPlate.filter(v =>
                      corrispondeRicerca(existingPlatesSearch, [v.plate, v.customerName, v.makeModel])
                    )

                    return (
                      <div className="absolute left-0 right-0 mt-1 z-20 bg-theme-bg-secondary border border-theme-border rounded-xl shadow-lg max-h-72 overflow-hidden flex flex-col">
                        <div className="p-2 border-b border-theme-border">
                          <input
                            type="text"
                            placeholder="Cerca per targa, cliente, modello..."
                            value={existingPlatesSearch}
                            onChange={(e) => setExistingPlatesSearch(e.target.value)}
                            autoFocus
                            className="w-full px-3 py-2 text-sm bg-theme-bg-tertiary border border-theme-border rounded-lg text-theme-text-primary placeholder:text-theme-text-muted focus:outline-none focus:border-dr7-gold"
                          />
                        </div>
                        <div className="flex-1 overflow-y-auto">
                          {filtered.length === 0 ? (
                            <div className="px-4 py-6 text-center text-xs text-theme-text-muted">
                              {q ? 'Nessuna corrispondenza.' : 'Nessuna targa nello storico Lavaggio & Meccanica.'}
                            </div>
                          ) : (
                            filtered.slice(0, 100).map((v, i) => {
                              const isEditing = editingPlate === v.plate
                              return (
                              <div
                                key={`${v.plate}-${i}`}
                                className="px-3 py-2 hover:bg-theme-bg-tertiary border-b border-theme-border/30 last:border-b-0"
                              >
                                {isEditing ? (
                                  <div className="space-y-1.5">
                                    <input
                                      autoFocus
                                      value={editPlateValue}
                                      onChange={(e) => setEditPlateValue(e.target.value.toUpperCase())}
                                      onKeyDown={(e) => {
                                        if (e.key === 'Enter') renamePlateEverywhere(v.plate, editPlateValue, editCustomerValue)
                                        if (e.key === 'Escape') { setEditingPlate(null); setEditPlateValue(''); setEditCustomerValue('') }
                                      }}
                                      placeholder="Targa"
                                      className="w-full px-2 py-1 text-sm font-mono bg-theme-bg-tertiary border border-dr7-gold rounded text-theme-text-primary focus:outline-none"
                                    />
                                    <input
                                      value={editCustomerValue}
                                      onChange={(e) => setEditCustomerValue(e.target.value)}
                                      onKeyDown={(e) => {
                                        if (e.key === 'Enter') renamePlateEverywhere(v.plate, editPlateValue, editCustomerValue)
                                        if (e.key === 'Escape') { setEditingPlate(null); setEditPlateValue(''); setEditCustomerValue('') }
                                      }}
                                      placeholder="Nome cliente"
                                      className="w-full px-2 py-1 text-sm bg-theme-bg-tertiary border border-theme-border rounded text-theme-text-primary focus:outline-none focus:border-dr7-gold"
                                    />
                                    <div className="flex items-center justify-end gap-2">
                                      <button type="button" onClick={() => { setEditingPlate(null); setEditPlateValue(''); setEditCustomerValue('') }} className="text-xs text-theme-text-muted px-2 py-1">Annulla</button>
                                      <button type="button" disabled={plateActionBusy} onClick={() => renamePlateEverywhere(v.plate, editPlateValue, editCustomerValue)} className="text-xs font-semibold text-emerald-500 px-2 py-1 disabled:opacity-50">Salva</button>
                                    </div>
                                  </div>
                                ) : (
                                  <div className="flex items-center justify-between gap-2">
                                    <button
                                      type="button"
                                      onClick={() => {
                                        setVehiclePlate(v.plate)
                                        if (v.makeModel && !vehicleMakeModel) setVehicleMakeModel(v.makeModel)
                                        setShowExistingPlatesList(false)
                                        setExistingPlatesSearch('')
                                        // Riconoscimento automatico subito dopo selezione
                                        setTimeout(() => {
                                          const btn = document.querySelector<HTMLButtonElement>('button[data-targa-lookup]')
                                          if (btn) btn.click()
                                        }, 50)
                                      }}
                                      className="min-w-0 flex-1 text-left"
                                    >
                                      <div className="flex items-center gap-2">
                                        <span className="font-mono font-bold text-dr7-gold text-sm">{v.plate}</span>
                                        {v.makeModel && (
                                          <span className="text-xs text-theme-text-secondary truncate">{v.makeModel}</span>
                                        )}
                                      </div>
                                      {v.customerName && (
                                        <div className="text-[11px] text-theme-text-muted truncate">{v.customerName}</div>
                                      )}
                                    </button>
                                    <div className="flex items-center gap-1 flex-shrink-0">
                                      <button type="button" title="Modifica targa e nome cliente (aggiorna tutte le prenotazioni)" onClick={() => { setEditingPlate(v.plate); setEditPlateValue(v.plate); setEditCustomerValue(v.customerName || '') }} className="p-1.5 rounded hover:bg-theme-bg-hover text-theme-text-muted hover:text-dr7-gold">
                                        <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M11 5H6a2 2 0 00-2 2v11a2 2 0 002 2h11a2 2 0 002-2v-5m-1.414-9.414a2 2 0 112.828 2.828L11.828 15H9v-2.828l8.586-8.586z" /></svg>
                                      </button>
                                      <button type="button" title="Rimuovi dai suggerimenti" onClick={() => hidePlateFromList(v.plate)} className="p-1.5 rounded hover:bg-red-500/10 text-theme-text-muted hover:text-red-500">
                                        <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16" /></svg>
                                      </button>
                                    </div>
                                  </div>
                                )}
                              </div>
                              )
                            })
                          )}
                        </div>
                        <div className="px-3 py-1.5 text-[10px] text-theme-text-muted border-t border-theme-border flex justify-between items-center gap-2">
                          <span className="truncate">
                            {filtered.length} targh{filtered.length === 1 ? 'a' : 'e'} {q ? 'filtrate' : 'totali'}
                            {hiddenPlates.size > 0 && (
                              <> · <button type="button" onClick={restoreHiddenPlates} className="underline hover:text-theme-text-primary">{hiddenPlates.size} nascoste — ripristina</button></>
                            )}
                          </span>
                          <button type="button" onClick={() => setShowExistingPlatesList(false)} className="hover:text-theme-text-primary flex-shrink-0">Chiudi</button>
                        </div>
                      </div>
                    )
                  })()}
                </div>
              </div>

              {/* Targa lookup result card */}
              {targaVehicleInfo && (
                <div className="p-3 bg-dr7-gold/10 border border-dr7-gold/30 rounded-lg">
                  <div className="flex items-center gap-2 mb-1">
                    <span className="text-dr7-gold text-sm font-bold">Veicolo trovato</span>
                  </div>
                  <div className="grid grid-cols-2 gap-x-4 gap-y-0.5 text-sm">
                    {targaVehicleInfo.brand && (
                      <div><span className="text-theme-text-muted">Marca:</span> <span className="text-theme-text-primary font-medium">{targaVehicleInfo.brand}</span></div>
                    )}
                    {targaVehicleInfo.model && (
                      <div><span className="text-theme-text-muted">Modello:</span> <span className="text-theme-text-primary font-medium">{targaVehicleInfo.model}</span></div>
                    )}
                    {targaVehicleInfo.year && (
                      <div><span className="text-theme-text-muted">Anno:</span> <span className="text-theme-text-primary">{targaVehicleInfo.year}</span></div>
                    )}
                    {targaVehicleInfo.fuel && (
                      <div><span className="text-theme-text-muted">Carburante:</span> <span className="text-theme-text-primary">{targaVehicleInfo.fuel}</span></div>
                    )}
                    {targaVehicleInfo.powerCV && (
                      <div><span className="text-theme-text-muted">Potenza:</span> <span className="text-theme-text-primary">{targaVehicleInfo.powerCV} CV</span></div>
                    )}
                  </div>
                </div>
              )}

              {/* Manual category selection when targa not found — requires OTP */}
              {!vehicleCategory && targaNotFound && !lookingUpTarga && (
                <div className="p-4 rounded-lg border border-amber-500/30 bg-amber-500/10">
                  <p className="text-sm text-amber-300 mb-2 font-medium">Targa non trovata — richiedi autorizzazione per selezionare manualmente:</p>
                  {override.hasOverride('manual_category_carwash') ? (
                    <div>
                      <p className="text-sm text-green-400 mb-2">Autorizzazione concessa. Seleziona la categoria:</p>
                      <div className="flex gap-2">
                        <button type="button" onClick={() => { setVehicleCategory('urban'); setClassificationSource('manual') }}
                          className="px-4 py-2 rounded-lg text-sm font-semibold bg-blue-600/20 text-blue-400 hover:bg-blue-600/30 transition-colors">Urban</button>
                        <button type="button" onClick={() => { setVehicleCategory('maxi'); setClassificationSource('manual') }}
                          className="px-4 py-2 rounded-lg text-sm font-semibold bg-orange-600/20 text-orange-400 hover:bg-orange-600/30 transition-colors">Maxi</button>
                        <button type="button" onClick={() => { setVehicleCategory('moto'); setClassificationSource('manual') }}
                          className="px-4 py-2 rounded-lg text-sm font-semibold bg-purple-600/20 text-purple-400 hover:bg-purple-600/30 transition-colors">Moto</button>
                        <button type="button" onClick={() => { setVehicleCategory('furgone'); setClassificationSource('manual') }}
                          className="px-4 py-2 rounded-lg text-sm font-semibold bg-violet-600/20 text-violet-400 hover:bg-violet-600/30 transition-colors">Furgone</button>
                      </div>
                    </div>
                  ) : (
                    <button type="button"
                      onClick={() => override.requestOverride('manual_category_carwash', `Targa ${vehiclePlate} non trovata nel database. Autorizzazione necessaria per selezionare la categoria manualmente.`)}
                      className="px-4 py-2 rounded-lg text-sm font-semibold bg-dr7-gold text-white hover:bg-[#0A8FA3] transition-colors">
                      Richiedi autorizzazione
                    </button>
                  )}
                </div>
              )}

              {/* Classification Result (auto from targa) */}
              {vehicleCategory && (
                <div className={`p-4 rounded-lg border-2 ${
                  vehicleCategory === 'moto'
                    ? 'bg-purple-500/10 border-purple-500/30'
                    : vehicleCategory === 'urban'
                    ? 'bg-blue-500/10 border-blue-500/30'
                    : 'bg-orange-500/10 border-orange-500/30'
                }`}>
                  <div className="flex items-center gap-3">
                    <span className={`px-3 py-1.5 rounded-full text-sm font-bold ${
                      vehicleCategory === 'moto'
                        ? 'bg-purple-600 text-white'
                        : vehicleCategory === 'urban'
                        ? 'bg-blue-600 text-white'
                        : 'bg-orange-600 text-white'
                    }`}>
                      {vehicleCategory === 'moto' ? 'MOTO' : vehicleCategory === 'furgone' ? 'FURGONE' : vehicleCategory === 'urban' ? 'URBAN' : 'MAXI'}
                    </span>
                    <span className="text-theme-text-primary font-medium">{vehicleCategory === 'moto' ? 'Moto / Scooter' : vehicleCategory === 'furgone' ? (vehicleMakeModel || 'Furgone') : vehicleMakeModel}</span>
                  </div>
                </div>
              )}

              {/* Bug B: override categoria SEMPRE disponibile (no OTP) per
                  correggere una classificazione targa errata. Si imposta quando
                  l'operatore sta scegliendo un veicolo (targa trovata o categoria
                  rilevata). Pilota il filtro servizi (vehicleCategory) e quindi
                  fascia prezzo; vehicleCategory finisce in booking_details al save.
                  Il percorso OTP "targa non trovata" sopra resta invariato. */}
              {(vehicleCategory || targaVehicleInfo) && !lookingUpTarga && (
                <div className="p-4 rounded-lg border border-theme-border bg-theme-bg-tertiary">
                  <p className="text-sm text-theme-text-secondary mb-2 font-medium">Categoria veicolo (correggi manualmente se errata):</p>
                  <div className="flex gap-2 flex-wrap">
                    <button type="button" onClick={() => { setVehicleCategory('urban'); setClassificationSource('manual') }}
                      className={`px-4 py-2 rounded-lg text-sm font-semibold transition-colors border ${vehicleCategory === 'urban' ? 'bg-cyan-500/20 text-cyan-300 border-cyan-500/50' : 'bg-theme-bg-secondary text-theme-text-secondary border-theme-border hover:bg-theme-bg-hover'}`}>Urban</button>
                    <button type="button" onClick={() => { setVehicleCategory('maxi'); setClassificationSource('manual') }}
                      className={`px-4 py-2 rounded-lg text-sm font-semibold transition-colors border ${vehicleCategory === 'maxi' ? 'bg-cyan-500/20 text-cyan-300 border-cyan-500/50' : 'bg-theme-bg-secondary text-theme-text-secondary border-theme-border hover:bg-theme-bg-hover'}`}>Maxi</button>
                    <button type="button" onClick={() => { setVehicleCategory('moto'); setClassificationSource('manual') }}
                      className={`px-4 py-2 rounded-lg text-sm font-semibold transition-colors border ${vehicleCategory === 'moto' ? 'bg-cyan-500/20 text-cyan-300 border-cyan-500/50' : 'bg-theme-bg-secondary text-theme-text-secondary border-theme-border hover:bg-theme-bg-hover'}`}>Moto</button>
                    <button type="button" onClick={() => { setVehicleCategory('furgone'); setClassificationSource('manual') }}
                      className={`px-4 py-2 rounded-lg text-sm font-semibold transition-colors border ${vehicleCategory === 'furgone' ? 'bg-cyan-500/20 text-cyan-300 border-cyan-500/50' : 'bg-theme-bg-secondary text-theme-text-secondary border-theme-border hover:bg-theme-bg-hover'}`}>Furgone</button>
                  </div>
                  {classificationSource === 'manual' && (
                    <p className="text-xs text-cyan-400 mt-2">Categoria impostata manualmente.</p>
                  )}
                </div>
              )}

              {/* Navigation */}
              <div className="flex justify-between items-center pt-5 border-t border-theme-border">
                <button
                  type="button"
                  onClick={() => setShowForm(false)}
                  className="px-4 py-2 text-theme-text-muted hover:text-theme-text-primary transition-colors text-sm"
                >
                  Annulla
                </button>
                <button
                  type="button"
                  /* Si prosegue se la targa e' stata trovata (targaVehicleInfo)
                     OPPURE se l'operatore ha gia' una categoria: classificazione
                     automatica, selezione manuale (targa non trovata, dopo OTP)
                     o Moto. Prima era bloccato a !targaVehicleInfo, quindi con
                     targa non in DB + categoria manuale non si poteva avanzare. */
                  disabled={!targaVehicleInfo && !vehicleCategory}
                  onClick={() => {
                    setSelectedService(null)
                    setSelectedPriceOption(null)
                    setSelectedExtras([])
                    setExtraPriceOptions({})
                    setExtraQuantities({})
                    setCustomPrice('')
                    setCurrentStep(1)
                  }}
                  className={`px-7 py-3 rounded-xl font-bold text-sm transition-all flex items-center gap-2 ${
                    (targaVehicleInfo || vehicleCategory)
                      ? 'bg-cyan-500 hover:bg-cyan-600 text-white shadow-lg shadow-cyan-500/25 active:scale-[0.98]'
                      : 'bg-theme-bg-tertiary text-theme-text-muted cursor-not-allowed'
                  }`}
                >
                  Avanti →
                </button>
              </div>

              {/* Feature trust cards (visibili sullo step 0) — 2026-05-22
                  riarmonizzate con palette cyan/emerald/violet del mockup. */}
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 pt-3">
                <div className="rounded-xl border border-theme-border bg-theme-bg-tertiary/30 p-4">
                  <div className="w-9 h-9 rounded-lg bg-cyan-500/10 border border-cyan-500/30 flex items-center justify-center mb-3">
                    <svg className="w-5 h-5 text-cyan-400" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M13 10V3L4 14h7v7l9-11h-7z" /></svg>
                  </div>
                  <h4 className="text-sm font-bold text-theme-text-primary">Riconoscimento Automatico</h4>
                  <p className="text-xs text-theme-text-muted mt-1">Inserisci la targa e recupereremo tutti i dati del veicolo in automatico.</p>
                </div>
                <div className="rounded-xl border border-theme-border bg-theme-bg-tertiary/30 p-4">
                  <div className="w-9 h-9 rounded-lg bg-emerald-500/10 border border-emerald-500/30 flex items-center justify-center mb-3">
                    <svg className="w-5 h-5 text-emerald-400" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 12l2 2 4-4m5.618-4.016A11.955 11.955 0 0112 2.944a11.955 11.955 0 01-8.618 3.04A12.02 12.02 0 003 9c0 5.591 3.824 10.29 9 11.622 5.176-1.332 9-6.03 9-11.622 0-1.042-.133-2.052-.382-3.016z" /></svg>
                  </div>
                  <h4 className="text-sm font-bold text-theme-text-primary">Sicuro e Veloce</h4>
                  <p className="text-xs text-theme-text-muted mt-1">I tuoi dati e quelli del cliente sono protetti. La prenotazione richiede pochi secondi.</p>
                </div>
                <div className="rounded-xl border border-theme-border bg-theme-bg-tertiary/30 p-4">
                  <div className="w-9 h-9 rounded-lg bg-violet-500/10 border border-violet-500/30 flex items-center justify-center mb-3">
                    <svg className="w-5 h-5 text-violet-400" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 8v4l3 3m6-3a9 9 0 11-18 0 9 9 0 0118 0z" /></svg>
                  </div>
                  <h4 className="text-sm font-bold text-theme-text-primary">Storico Prenotazioni</h4>
                  <p className="text-xs text-theme-text-muted mt-1">Tutte le tue prenotazioni saranno salvate nello storico per consultazioni future.</p>
                </div>
              </div>
            </div>
          )}

          {/* ===== STEP 1: Service Selection ===== */}
          {currentStep === 1 && (
            <div className="space-y-4">
              {/* LAVAGGIO / MECCANICA toggle */}
              <div className="flex gap-2 mb-2">
                <button
                  type="button"
                  onClick={() => {
                    setSelectedMainTab('lavaggio')
                    setSelectedService(null)
                    setSelectedPriceOption(null)
                    setSelectedExtras([])
                    setExtraPriceOptions({})
    setExtraQuantities({})
                    setCustomPrice('')
                  }}
                  className={`px-4 py-2 rounded-full text-sm font-medium transition-colors border ${
                    selectedMainTab === 'lavaggio'
                      ? 'bg-dr7-gold text-white border-dr7-gold'
                      : 'bg-theme-bg-tertiary text-theme-text-secondary border-theme-border hover:border-dr7-gold hover:text-dr7-gold'
                  }`}
                >
                  LAVAGGIO
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setSelectedMainTab('meccanica')
                    setSelectedService(null)
                    setSelectedPriceOption(null)
                    setSelectedExtras([])
                    setExtraPriceOptions({})
    setExtraQuantities({})
                    setCustomPrice('')
                  }}
                  className={`px-4 py-2 rounded-full text-sm font-medium transition-colors border ${
                    selectedMainTab === 'meccanica'
                      ? 'bg-dr7-gold text-white border-dr7-gold'
                      : 'bg-theme-bg-tertiary text-theme-text-secondary border-theme-border hover:border-dr7-gold hover:text-dr7-gold'
                  }`}
                >
                  MECCANICA
                </button>
              </div>

              {/* Service Card Grid — sostituisce la dropdown con cards
                  selezionabili (uniform al wizard cliente sul sito).
                  Raggruppato per categoria, mostra nome / prezzo / durata /
                  features. La card selezionata e' evidenziata in oro. */}
              <div>
                <div className="flex items-end justify-between mb-2 gap-3 flex-wrap">
                  <label className="block text-sm font-medium text-theme-text-secondary">
                    Seleziona il servizio
                    <span className="ml-2 text-[11px] font-normal text-theme-text-muted">
                      (puoi selezionare più di un servizio — il primo è il principale, gli altri vengono aggiunti come extra)
                    </span>
                  </label>
                  {(selectedService || selectedExtras.length > 0) && (
                    <span className="text-[11px] text-theme-text-muted">
                      <span className="font-semibold text-dr7-gold">1</span> principale
                      {selectedExtras.length > 0 && (
                        <> · <span className="font-semibold text-emerald-400">{selectedExtras.length}</span> extra</>
                      )}
                    </span>
                  )}
                </div>
                {/* 2026-05-22: multi-select. Il primo click set selectedService
                    (main, usato per nome/durata/prezzo base). Click successivi
                    aggiungono a selectedExtras. Click su un servizio gia'
                    selezionato lo rimuove. */}
                {Object.entries(servicesByCategory).map(([category, services]) => (
                  <div key={category} className="mb-4">
                    <p className="text-[11px] font-bold uppercase tracking-wider text-theme-text-muted mb-2">
                      {categoryLabels[category] || category.toUpperCase()}
                    </p>
                    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-3">
                      {services.map(service => {
                        const sn = getServiceNum(service.name)
                        const isMain = selectedService?.id === service.id
                        const isExtra = selectedExtras.some(e => e.id === service.id)
                        const isSelected = isMain || isExtra
                        const features = Array.isArray(service.features) ? service.features.slice(0, 5) : []
                        const priceLabel = service.price_unit === 'custom'
                          ? `Da € ${service.price.toFixed(2)}`
                          : `€ ${service.price.toFixed(2)}`
                        return (
                          <button
                            key={service.id}
                            type="button"
                            onClick={() => {
                              if (isMain) {
                                // Rimuovi il main: promuovi il primo extra a main, se esiste
                                if (selectedExtras.length > 0) {
                                  const [promoted, ...rest] = selectedExtras
                                  setSelectedService(promoted)
                                  setSelectedExtras(rest)
                                } else {
                                  setSelectedService(null)
                                }
                                setSelectedPriceOption(null)
                                setCustomPrice('')
                              } else if (isExtra) {
                                // Rimuovi dall'extras
                                setSelectedExtras(prev => prev.filter(e => e.id !== service.id))
                              } else if (!selectedService) {
                                // Primo click: diventa il main
                                setSelectedService(service)
                                setSelectedPriceOption(null)
                                setCustomPrice('')
                              } else {
                                // Click successivo: aggiungi agli extras
                                setSelectedExtras(prev => [...prev, service])
                              }
                            }}
                            className={`relative text-left rounded-xl border p-4 transition-all ${
                              isMain
                                ? 'border-dr7-gold bg-dr7-gold/10 shadow-[0_0_0_1px_var(--dr7-gold)]'
                                : isExtra
                                  ? 'border-emerald-500 bg-emerald-500/10 shadow-[0_0_0_1px_rgb(16,185,129)]'
                                  : 'border-theme-border bg-theme-bg-tertiary/40 hover:border-dr7-gold/60 hover:bg-theme-bg-tertiary/60'
                            }`}
                          >
                            {/* Header: name + checkmark when selected */}
                            <div className="flex items-start justify-between gap-2 mb-2">
                              <h4 className={`text-sm font-bold leading-tight ${isMain ? 'text-dr7-gold' : isExtra ? 'text-emerald-400' : 'text-theme-text-primary'}`}>
                                {sn ? `${sn}. ` : ''}{service.name}
                                {isExtra && <span className="ml-1.5 text-[10px] font-semibold uppercase text-emerald-400/80">+extra</span>}
                              </h4>
                              {isSelected && (
                                <span className={`shrink-0 inline-flex items-center justify-center w-5 h-5 rounded-full text-white text-[12px] leading-none ${isMain ? 'bg-dr7-gold' : 'bg-emerald-500'}`}>
                                  ✓
                                </span>
                              )}
                            </div>

                            {/* Description */}
                            {service.description && (
                              <p className="text-[11px] text-theme-text-muted leading-snug mb-3 line-clamp-2">
                                {service.description}
                              </p>
                            )}

                            {/* Features (top 5) */}
                            {features.length > 0 && (
                              <ul className="space-y-1 mb-3">
                                {features.map((f, i) => (
                                  <li key={i} className="text-[11px] text-theme-text-secondary flex items-start gap-1.5 leading-snug">
                                    <span className="text-emerald-400 shrink-0 mt-0.5">✓</span>
                                    <span className="truncate">{f}</span>
                                  </li>
                                ))}
                              </ul>
                            )}

                            {/* Footer: duration + price */}
                            <div className="flex items-center justify-between pt-2 border-t border-theme-border/40">
                              <span className="text-[11px] text-theme-text-muted inline-flex items-center gap-1">
                                <svg className="w-3 h-3" fill="none" stroke="currentColor" strokeWidth="2" viewBox="0 0 24 24">
                                  <circle cx="12" cy="12" r="10" />
                                  <path d="M12 6v6l4 2" />
                                </svg>
                                {service.duration || '—'}
                              </span>
                              <span className={`text-sm font-bold ${isSelected ? 'text-dr7-gold' : 'text-theme-text-primary'}`}>
                                {priceLabel}
                              </span>
                            </div>
                          </button>
                        )
                      })}
                    </div>
                  </div>
                ))}
                {Object.keys(servicesByCategory).length === 0 && (
                  <p className="text-xs text-theme-text-muted italic">
                    Nessun servizio attivo in questa categoria. Aggiungili da Lavaggio &amp; Meccanica &rarr; Catalogo.
                  </p>
                )}
              </div>

              {/* Price options (if service has variants) */}
              {selectedService?.price_options && selectedService.price_options.length > 0 && (
                <div>
                  <label className="block text-sm font-medium text-theme-text-secondary mb-1">Opzione prezzo</label>
                  <select
                    value={selectedPriceOption?.label || ''}
                    onChange={(e) => {
                      const opt = selectedService.price_options!.find(o => o.label === e.target.value) || null
                      setSelectedPriceOption(opt)
                    }}
                    className="w-full appearance-none bg-theme-bg-tertiary text-theme-text-primary rounded-lg px-4 py-3 pr-10 border border-theme-border focus:border-dr7-gold focus:outline-none bg-[url('data:image/svg+xml;charset=UTF-8,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20width%3D%2212%22%20height%3D%2212%22%20viewBox%3D%220%200%2012%2012%22%3E%3Cpath%20fill%3D%22%239ca3af%22%20d%3D%22M6%208L1%203h10z%22%2F%3E%3C%2Fsvg%3E')] bg-[length:12px] bg-[right_12px_center] bg-no-repeat"
                  >
                    <option value="">Seleziona opzione...</option>
                    {selectedService.price_options.map(opt => (
                      <option key={opt.label} value={opt.label}>
                        {opt.label} - EUR {opt.price.toFixed(2)}
                      </option>
                    ))}
                  </select>
                </div>
              )}

              {/* Custom price input for services with price_unit === 'custom' */}
              {selectedService?.price_unit === 'custom' && (
                <div>
                  <label className="block text-sm font-medium text-theme-text-secondary mb-1">
                    Prezzo (EUR) — Minimo €{selectedService.price.toFixed(2)}
                  </label>
                  <MoneyInput
                    min={selectedService.price}
                    value={customPrice}
                    onChange={(__v: string) => setCustomPrice(__v)}
                    placeholder={`Minimo ${selectedService.price.toFixed(2)}`}
                    className="w-full px-4 py-3 bg-theme-bg-tertiary border border-theme-border rounded-lg text-theme-text-primary focus:border-dr7-gold focus:outline-none"
                  />
                  {customPrice && parseFloat(customPrice) < selectedService.price && (
                    <p className="text-red-400 text-sm mt-1">
                      Il prezzo deve essere almeno €{selectedService.price.toFixed(2)}
                    </p>
                  )}
                </div>
              )}

              {/* Category badge reminder */}
              {vehicleCategory && (
                <div className="flex items-center gap-2 text-sm">
                  <span className="text-theme-text-muted">Categoria:</span>
                  <span className={`px-2 py-0.5 rounded-full text-xs font-bold ${
                    vehicleCategory === 'moto' ? 'bg-purple-500/20 text-purple-400'
                      : vehicleCategory === 'urban' ? 'bg-blue-500/20 text-blue-400'
                      : 'bg-orange-500/20 text-orange-400'
                  }`}>
                    {vehicleCategory === 'moto' ? 'MOTO' : vehicleCategory === 'furgone' ? 'FURGONE' : vehicleCategory === 'urban' ? 'URBAN' : 'MAXI'}
                  </span>
                  {vehicleMakeModel && vehicleCategory !== 'moto' && (
                    <span className="text-theme-text-muted text-xs">({vehicleMakeModel})</span>
                  )}
                </div>
              )}

              {/* Avanti button */}
              <div className="flex justify-between items-center pt-4 border-t border-theme-border">
                <button
                  type="button"
                  onClick={() => setCurrentStep(0)}
                  className="px-4 py-2 text-theme-text-muted hover:text-theme-text-primary transition-colors"
                >
                  Indietro
                </button>
                <button
                  type="button"
                  disabled={
                    !selectedService ||
                    (selectedService.price_options && selectedService.price_options.length > 0 && !selectedPriceOption) ||
                    (selectedService?.price_unit === 'custom' && (!customPrice || parseFloat(customPrice) < selectedService.price))
                  }
                  onClick={() => setCurrentStep(2)}
                  className={`px-6 py-2 rounded-full font-semibold transition-colors ${
                    selectedService &&
                    (!selectedService.price_options?.length || selectedPriceOption) &&
                    !(selectedService.price_unit === 'custom' && (!customPrice || parseFloat(customPrice) < selectedService.price))
                      ? 'bg-dr7-gold hover:bg-[#0A8FA3] text-white'
                      : 'bg-theme-bg-tertiary text-theme-text-muted cursor-not-allowed'
                  }`}
                >
                  Avanti
                </button>
              </div>
            </div>
          )}

          {/* ===== STEP 2: Extras ===== */}
          {currentStep === 2 && (() => {
            // 2026-06-04: solo extra NORMALI qui (Experience spostati allo step 3).
            const availableExtras = normalExtraServices.filter(e => e.id !== selectedService?.id)
            const recommendedExtras = availableExtras.slice(0, 2)
            const bundleSum = availableExtras.reduce((s, e) => {
              const opt = extraPriceOptions[e.id]
              return s + (opt?.price ?? e.price)
            }, 0)
            const bundleDiscounted = bundleSum * 0.85
            // "Aggiungi tutto" guarda solo gli extra che si possono davvero
            // aggiungere in blocco: i servizi a sedile passano dalla pianta,
            // altrimenti il bottone non direbbe mai "Rimuovi tutti".
            const bulkExtras = availableExtras.filter(e => !isSeatPricedService(e.name, e.price_unit))
            const allSelected = bulkExtras.length > 0 && bulkExtras.every(e => selectedExtras.some(x => x.id === e.id))

            // I servizi a sedile restano fuori dagli inserimenti in blocco:
            // senza passare dalla pianta entrerebbero senza sapere QUALI
            // sedili trattare, che e' esattamente il problema da evitare.
            const selectRecommended = () => {
              const toAdd = recommendedExtras.filter(e => !selectedExtras.some(x => x.id === e.id) && !isSeatPricedService(e.name, e.price_unit))
              if (toAdd.length) setSelectedExtras(prev => [...prev, ...toAdd])
            }
            const selectAll = () => {
              if (allSelected) {
                setSelectedExtras([])
                setExtraPriceOptions({})
                setExtraSeats({})
                setExtraQuantities({})
              } else {
                const missing = bulkExtras.filter(e => !selectedExtras.some(x => x.id === e.id))
                setSelectedExtras(prev => [...prev, ...missing])
              }
            }

            // Per-extra icon picker based on name keywords (visual only)
            const iconFor = (name: string): React.ReactNode => {
              const n = name.toLowerCase()
              if (n.includes('cera')) return <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.8} d="M12 3l1.9 5.9 6.1.1-4.9 3.7 1.8 6-4.9-3.5-4.9 3.5 1.8-6L4 9l6.1-.1z"/>
              if (n.includes('cerchi') || n.includes('ruot')) return <><circle cx="12" cy="12" r="9" strokeWidth={1.8}/><circle cx="12" cy="12" r="3" strokeWidth={1.8}/></>
              if (n.includes('nano') || n.includes('tratt')) return <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.8} d="M12 2v6m0 0l-3-3m3 3l3-3M5 12a7 7 0 1014 0c0-3-2-5-7-10-5 5-7 7-7 10z"/>
              if (n.includes('sanific') || n.includes('intern')) return <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.8} d="M9 12l2 2 4-4m5.618-4.016A11.955 11.955 0 0112 2.944a11.955 11.955 0 01-8.618 3.04A12.02 12.02 0 003 9c0 5.591 3.824 10.29 9 11.622 5.176-1.332 9-6.03 9-11.622 0-1.042-.133-2.052-.382-3.016z"/>
              if (n.includes('plastich')) return <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.8} d="M13 10V3L4 14h7v7l9-11h-7z"/>
              if (n.includes('tessut') || n.includes('sedi')) return <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.8} d="M7 21h10a2 2 0 002-2V9.414a1 1 0 00-.293-.707l-5.414-5.414A1 1 0 0012.586 3H7a2 2 0 00-2 2v14a2 2 0 002 2z"/>
              if (n.includes('pet') || n.includes('animal')) return <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.8} d="M4.318 6.318a4.5 4.5 0 016.364 0L12 7.636l1.318-1.318a4.5 4.5 0 116.364 6.364L12 20.364l-7.682-7.682a4.5 4.5 0 010-6.364z"/>
              if (n.includes('profum')) return <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.8} d="M19 14c1.49-1.46 3-3.21 3-5.5A5.5 5.5 0 0016.5 3c-1.76 0-3 .5-4.5 2-1.5-1.5-2.74-2-4.5-2A5.5 5.5 0 002 8.5c0 2.29 1.51 4.04 3 5.5l7 7z"/>
              if (n.includes('supercar') || n.includes('experience')) return <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.8} d="M5 12l4-7h6l4 7v6a1 1 0 01-1 1h-1a1 1 0 01-1-1v-1H8v1a1 1 0 01-1 1H6a1 1 0 01-1-1v-6z"/>
              return <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.8} d="M12 6v6m0 0v6m0-6h6m-6 0H6"/>
            }

            return (
            <div className="space-y-4">
              {/* Step banner */}
              <div className="flex items-center justify-between gap-3 px-4 py-2.5 rounded-xl bg-gradient-to-r from-cyan-500/10 via-cyan-500/5 to-transparent border border-cyan-500/20">
                <div className="flex items-center gap-2.5">
                  <div className="grid w-7 h-7 place-items-center rounded-lg bg-cyan-500/20 text-cyan-300 ring-1 ring-cyan-500/40">
                    <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 6v6m0 0v6m0-6h6m-6 0H6"/></svg>
                  </div>
                  <div>
                    <p className="text-sm font-bold text-theme-text-primary">Servizi Aggiuntivi</p>
                    <p className="text-[11px] text-theme-text-muted">Aggiungi servizi extra opzionali per completare il lavaggio</p>
                  </div>
                </div>
                <span className="text-[10px] font-mono font-bold px-2 py-1 rounded-md bg-cyan-500/15 text-cyan-300 border border-cyan-500/30">PASSO 3 / 4</span>
              </div>

              {/* Two-column layout */}
              <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
                {/* ──── LEFT: Extras grid (2/3 width) ──── */}
                <div className="lg:col-span-2 space-y-3">
                  {/* Consiglio per il cliente banner */}
                  {recommendedExtras.length > 0 && (
                    <div className="flex items-center justify-between gap-3 px-3.5 py-2.5 rounded-xl bg-emerald-500/8 border border-emerald-500/30">
                      <div className="flex items-center gap-2.5 min-w-0">
                        <div className="grid w-7 h-7 place-items-center rounded-lg bg-emerald-500/20 text-emerald-400 ring-1 ring-emerald-500/40 shrink-0">
                          <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 3l1.9 5.9 6.1.1-4.9 3.7 1.8 6-4.9-3.5-4.9 3.5 1.8-6L4 9l6.1-.1z"/></svg>
                        </div>
                        <div className="min-w-0">
                          <p className="text-[12px] font-bold text-emerald-300">Consiglio per il cliente</p>
                          <p className="text-[10px] text-theme-text-muted truncate">Aggiungi un trattamento extra e proteggi la tua auto più a lungo</p>
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={selectRecommended}
                        className="shrink-0 px-3 py-1.5 rounded-lg bg-emerald-500/15 text-emerald-300 border border-emerald-500/40 text-[11px] font-bold hover:bg-emerald-500/25 transition-colors"
                      >
                        Seleziona consigliati
                      </button>
                    </div>
                  )}

                  {/* Extras grid */}
                  <div className="rounded-2xl border border-theme-border bg-theme-bg-tertiary/30 p-4">
                    <div className="flex items-center justify-between mb-3">
                      <h4 className="text-sm font-bold text-theme-text-primary">Servizi Extra (opzionali)</h4>
                      <span className="text-[10px] text-theme-text-muted">
                        {selectedExtras.length} di {availableExtras.length} selezionati
                      </span>
                    </div>

                    {availableExtras.length === 0 ? (
                      <div className="p-4 text-center text-theme-text-muted text-sm">
                        Nessun extra disponibile per {selectedMainTab === 'lavaggio' ? 'Lavaggio' : 'Meccanica'}
                      </div>
                    ) : (
                      <div className="grid grid-cols-2 lg:grid-cols-4 gap-2.5">
                        {availableExtras.map((extra, idx) => {
                          const isToggled = selectedExtras.some(e => e.id === extra.id)
                          const hasPriceOptions = !!(extra.price_options && extra.price_options.length > 0)
                          const currentExtraOption = extraPriceOptions[extra.id]
                          const displayPrice = currentExtraOption?.price ?? extra.price
                          const recommended = idx < 2

                          return (
                            <div key={extra.id} className="space-y-1.5">
                              <button
                                type="button"
                                onClick={() => {
                                  if (isToggled) {
                                    setSelectedExtras(prev => prev.filter(e => e.id !== extra.id))
                                    setExtraPriceOptions(prev => {
                                      const next = { ...prev }
                                      delete next[extra.id]
                                      return next
                                    })
                                    setExtraSeats(prev => {
                                      const next = { ...prev }
                                      delete next[extra.id]
                                      return next
                                    })
                                    setExtraQuantities(prev => {
                                      const next = { ...prev }
                                      delete next[extra.id]
                                      return next
                                    })
                                  } else if (isSeatPricedService(extra.name, extra.price_unit)) {
                                    // Servizio a sedile: prima si sceglie QUALE
                                    // sedile sulla pianta, poi l'extra entra.
                                    setSeatPicker({ extra, mode: 'new' })
                                  } else {
                                    setSelectedExtras(prev => [...prev, extra])
                                  }
                                }}
                                className={`relative w-full text-left p-3 rounded-xl border transition-all overflow-hidden ${
                                  isToggled
                                    ? 'border-emerald-500/60 bg-emerald-500/10 shadow-[0_0_20px_-8px_rgba(16,185,129,0.4)]'
                                    : 'border-theme-border bg-theme-bg-primary hover:border-emerald-400/50 hover:bg-theme-bg-tertiary/40'
                                }`}
                              >
                                {/* Recommended badge */}
                                {recommended && (
                                  <span className="absolute top-1.5 right-1.5 text-[8px] font-bold uppercase tracking-wider px-1.5 py-0.5 rounded-md bg-emerald-500/20 text-emerald-300 border border-emerald-500/40">
                                    Consigliato
                                  </span>
                                )}
                                {/* Checkbox */}
                                <div className="flex items-start justify-between mb-2">
                                  <span className={`grid w-5 h-5 place-items-center rounded border-2 transition-all ${
                                    isToggled
                                      ? 'border-emerald-500 bg-emerald-500 text-white'
                                      : 'border-theme-border bg-theme-bg-secondary'
                                  }`}>
                                    {isToggled && (
                                      <svg className="w-3 h-3" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={3.5} d="M5 13l4 4L19 7"/></svg>
                                    )}
                                  </span>
                                  {/* Icon */}
                                  <div className={`grid w-8 h-8 place-items-center rounded-lg ${
                                    isToggled ? 'bg-emerald-500/20 text-emerald-300' : 'bg-theme-bg-tertiary text-theme-text-muted'
                                  }`}>
                                    <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">{iconFor(extra.name)}</svg>
                                  </div>
                                </div>
                                {/* Name + price */}
                                <p className={`text-[12px] font-semibold leading-tight mb-0.5 ${isToggled ? 'text-emerald-100' : 'text-theme-text-primary'}`}>
                                  {extra.name}
                                </p>
                                {extra.description && (
                                  <p className="text-[10px] text-theme-text-muted leading-snug line-clamp-2 mb-1.5">{extra.description}</p>
                                )}
                                <p className={`text-[13px] font-bold tabular-nums ${isToggled ? 'text-emerald-300' : 'text-theme-text-primary'}`}>
                                  € {displayPrice.toFixed(2)}
                                </p>
                              </button>

                              {/* Price option variants */}
                              {isToggled && hasPriceOptions && (
                                <div className="flex flex-wrap gap-1">
                                  {extra.price_options!.map(opt => (
                                    <button
                                      key={opt.label}
                                      type="button"
                                      onClick={() => setExtraPriceOptions(prev => ({ ...prev, [extra.id]: opt }))}
                                      className={`px-2 py-1 text-[10px] rounded-md border transition-colors ${
                                        currentExtraOption?.label === opt.label
                                          ? 'bg-emerald-500 text-white border-emerald-500 font-bold'
                                          : 'border-theme-border text-theme-text-secondary hover:border-emerald-400'
                                      }`}
                                    >
                                      {opt.label} · €{opt.price}
                                    </button>
                                  ))}
                                </div>
                              )}

                              {/* Servizio a sedile: la quantita' e' il numero
                                  di sedili scelti sulla pianta, non un +/-. */}
                              {isToggled && isSeatPricedService(extra.name, extra.price_unit) ? (
                                <button
                                  type="button"
                                  onClick={() => setSeatPicker({ extra, mode: 'new' })}
                                  className="w-full px-2 py-1.5 rounded-lg border border-emerald-500/40 bg-emerald-500/10 text-emerald-200 text-[10px] font-semibold hover:bg-emerald-500/20 transition-colors"
                                >
                                  {(extraSeats[extra.id]?.length || 0) > 0
                                    ? `${extraSeats[extra.id].length} sedili · ${seatListLabel(extraSeats[extra.id], ' · ')}`
                                    : 'Scegli i sedili'}
                                </button>
                              ) : isToggled && extra.price_unit ? (
                                <div className="flex items-center gap-1.5 justify-center">
                                  <span className="text-[10px] text-theme-text-muted">{extra.price_unit}:</span>
                                  <button
                                    type="button"
                                    onClick={() => setExtraQuantities(prev => ({ ...prev, [extra.id]: Math.max(1, (prev[extra.id] || 1) - 1) }))}
                                    className="w-6 h-6 rounded-md border border-theme-border text-theme-text-primary hover:border-emerald-400 flex items-center justify-center text-xs"
                                  >−</button>
                                  <span className="text-xs font-bold text-theme-text-primary w-5 text-center tabular-nums">{extraQuantities[extra.id] || 1}</span>
                                  <button
                                    type="button"
                                    onClick={() => setExtraQuantities(prev => ({ ...prev, [extra.id]: Math.min(10, (prev[extra.id] || 1) + 1) }))}
                                    className="w-6 h-6 rounded-md border border-theme-border text-theme-text-primary hover:border-emerald-400 flex items-center justify-center text-xs"
                                  >+</button>
                                </div>
                              ) : null}
                            </div>
                          )
                        })}
                      </div>
                    )}
                  </div>

                  {/* Pacchetto Extra Completo CTA */}
                  {availableExtras.length >= 3 && (
                    <div className="rounded-xl border border-cyan-500/30 bg-gradient-to-r from-cyan-500/10 via-cyan-500/5 to-transparent p-3.5 flex items-center justify-between gap-3">
                      <div className="flex items-center gap-2.5 min-w-0">
                        <div className="grid w-8 h-8 place-items-center rounded-lg bg-cyan-500/20 text-cyan-300 ring-1 ring-cyan-500/40 shrink-0">
                          <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.8} d="M20 7l-8-4-8 4m16 0l-8 4m8-4v10l-8 4m0-10L4 7m8 4v10M4 7v10l8 4"/></svg>
                        </div>
                        <div className="min-w-0">
                          <p className="text-[12px] font-bold text-cyan-300">Pacchetto Extra Completo</p>
                          <p className="text-[10px] text-theme-text-muted truncate">{allSelected ? 'Tutti gli extra sono già selezionati' : 'Aggiungi tutti gli extra al lavaggio'}</p>
                        </div>
                      </div>
                      <div className="flex items-center gap-2.5 shrink-0">
                        <div className="text-right">
                          <div className="text-[10px] text-theme-text-muted line-through tabular-nums">€{bundleSum.toFixed(2)}</div>
                          <div className="text-[13px] font-bold text-cyan-300 tabular-nums">€{bundleDiscounted.toFixed(2)} <span className="text-[9px] text-emerald-400 font-mono">−15%</span></div>
                        </div>
                        <button
                          type="button"
                          onClick={selectAll}
                          className="px-3 py-1.5 rounded-lg bg-cyan-500/20 text-cyan-200 border border-cyan-500/40 text-[11px] font-bold hover:bg-cyan-500/30 transition-colors whitespace-nowrap"
                        >
                          {allSelected ? 'Rimuovi tutti' : 'Aggiungi tutto'}
                        </button>
                      </div>
                    </div>
                  )}

                  {/* Prime Flex */}
                  <label className={`flex items-center gap-3 p-3.5 rounded-xl border cursor-pointer transition-colors ${
                    primeFlex ? 'border-emerald-500/50 bg-emerald-500/8' : 'border-theme-border bg-theme-bg-tertiary/30 hover:border-emerald-400/40'
                  }`}>
                    <input
                      type="checkbox"
                      checked={primeFlex}
                      onChange={(e) => setPrimeFlex(e.target.checked)}
                      className="w-5 h-5 rounded border-theme-border accent-emerald-500"
                    />
                    <div className="flex-1 min-w-0">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="text-sm font-bold text-theme-text-primary">DR7 FLEX</span>
                        <span className="text-[11px] font-bold text-emerald-400">+ €{PRIME_FLEX_PRICE.toFixed(2)}</span>
                      </div>
                      <p className="text-[11px] text-theme-text-muted mt-0.5">Cancellazione gratuita — rimborso del 90% come credito DR7 Wallet</p>
                    </div>
                  </label>
                </div>

                {/* ──── RIGHT: Riepilogo Prenotazione ──── */}
                <aside className="lg:col-span-1">
                  <div className="rounded-2xl border border-theme-border bg-theme-bg-tertiary/30 p-4 lg:sticky lg:top-4">
                    <div className="flex items-center gap-2 pb-3 border-b border-theme-border mb-3">
                      <div className="grid w-6 h-6 place-items-center rounded-md bg-emerald-500/15 text-emerald-400">
                        <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 12l2 2 4-4m6 2a9 9 0 11-18 0 9 9 0 0118 0z"/></svg>
                      </div>
                      <h4 className="text-sm font-bold text-theme-text-primary">Riepilogo Prenotazione</h4>
                    </div>

                    {/* Veicolo */}
                    {(vehicleMakeModel || vehiclePlate) && (
                      <div className="pb-3 mb-3 border-b border-theme-border/60">
                        <p className="text-[9px] uppercase tracking-wider text-theme-text-muted font-semibold mb-1.5">Veicolo</p>
                        <p className="text-sm font-bold text-theme-text-primary truncate">{vehicleMakeModel || '—'}</p>
                        <div className="flex items-center gap-2 mt-1 flex-wrap">
                          {vehiclePlate && <span className="font-mono text-[10px] text-cyan-300 bg-cyan-500/10 px-1.5 py-0.5 rounded">{vehiclePlate}</span>}
                          {vehicleCategory && (
                            <span className={`px-1.5 py-0.5 rounded text-[9px] font-bold uppercase ${
                              vehicleCategory === 'moto' ? 'bg-purple-500/20 text-purple-300'
                                : vehicleCategory === 'urban' ? 'bg-blue-500/20 text-blue-300'
                                : 'bg-orange-500/20 text-orange-300'
                            }`}>
                              {vehicleCategory === 'moto' ? 'MOTO' : vehicleCategory === 'furgone' ? 'FURGONE' : vehicleCategory === 'urban' ? 'URBAN' : 'MAXI'}
                            </span>
                          )}
                        </div>
                      </div>
                    )}

                    {/* Servizio selezionato */}
                    {selectedService && (
                      <div className="pb-3 mb-3 border-b border-theme-border/60">
                        <p className="text-[9px] uppercase tracking-wider text-theme-text-muted font-semibold mb-1.5">Servizio selezionato</p>
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0">
                            <p className="text-sm font-bold text-theme-text-primary uppercase">{selectedService.name}</p>
                            {selectedService.description && (
                              <p className="text-[10px] text-theme-text-muted line-clamp-2 mt-0.5">{selectedService.description}</p>
                            )}
                          </div>
                          <span className="text-sm font-bold text-emerald-300 tabular-nums shrink-0">
                            €{selectedService.price_unit === 'custom'
                              ? (parseFloat(customPrice) || 0).toFixed(2)
                              : (selectedPriceOption?.price ?? selectedService?.price ?? 0).toFixed(2)}
                          </span>
                        </div>
                      </div>
                    )}

                    {/* Extra selezionati */}
                    {selectedExtras.length > 0 && (
                      <div className="pb-3 mb-3 border-b border-theme-border/60">
                        <p className="text-[9px] uppercase tracking-wider text-theme-text-muted font-semibold mb-1.5">
                          Extra selezionati ({selectedExtras.length})
                        </p>
                        <div className="space-y-1">
                          {selectedExtras.map(extra => {
                            const ep = extraPriceOptions[extra.id]
                            return (
                              <div key={extra.id} className="flex items-center justify-between gap-2 text-[11px]">
                                <span className="flex items-center gap-1.5 text-theme-text-secondary min-w-0">
                                  <svg className="w-3 h-3 text-emerald-400 shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={3} d="M5 13l4 4L19 7"/></svg>
                                  <span className="truncate">{extra.name}{ep ? ` (${ep.label})` : ''}</span>
                                </span>
                                <span className="font-mono text-emerald-300 tabular-nums shrink-0">€{(ep?.price ?? extra.price).toFixed(2)}</span>
                              </div>
                            )
                          })}
                          {primeFlex && (
                            <div className="flex items-center justify-between gap-2 text-[11px]">
                              <span className="flex items-center gap-1.5 text-theme-text-secondary">
                                <svg className="w-3 h-3 text-emerald-400" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={3} d="M5 13l4 4L19 7"/></svg>
                                DR7 Flex
                              </span>
                              <span className="font-mono text-emerald-300 tabular-nums">€{PRIME_FLEX_PRICE.toFixed(2)}</span>
                            </div>
                          )}
                        </div>
                      </div>
                    )}

                    {/* Durata */}
                    <div className="flex items-center justify-between text-[11px] mb-2">
                      <span className="flex items-center gap-1.5 text-theme-text-muted">
                        <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><circle cx="12" cy="12" r="9" strokeWidth={1.8}/><path strokeWidth={1.8} strokeLinecap="round" d="M12 7v5l3 2"/></svg>
                        Durata stimata
                      </span>
                      <span className="font-mono text-theme-text-primary tabular-nums">~ {getTotalDuration()} min</span>
                    </div>

                    {/* Totale */}
                    <div className="rounded-xl bg-emerald-500/10 border border-emerald-500/30 p-3 mb-3">
                      <div className="flex items-center justify-between">
                        <span className="text-[11px] font-bold text-emerald-300 uppercase tracking-wider">Totale</span>
                        <span className="text-xl font-bold text-emerald-300 tabular-nums">€ {getTotal().toFixed(2)}</span>
                      </div>
                      <p className="text-[9px] text-theme-text-muted mt-0.5">IVA inclusa</p>
                    </div>

                    {/* Garanzia banner */}
                    <div className="flex items-start gap-2 p-2.5 rounded-lg bg-theme-bg-secondary border border-theme-border">
                      <div className="grid w-7 h-7 place-items-center rounded-lg bg-emerald-500/15 text-emerald-400 shrink-0">
                        <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.8} d="M9 12l2 2 4-4m5.618-4.016A11.955 11.955 0 0112 2.944a11.955 11.955 0 01-8.618 3.04A12.02 12.02 0 003 9c0 5.591 3.824 10.29 9 11.622 5.176-1.332 9-6.03 9-11.622 0-1.042-.133-2.052-.382-3.016z"/></svg>
                      </div>
                      <div className="min-w-0">
                        <p className="text-[11px] font-bold text-theme-text-primary">Soddisfatti o Rimborsati</p>
                        <p className="text-[10px] text-theme-text-muted leading-snug">Garanzia Lavaggio &amp; Meccanica su tutti i nostri servizi</p>
                      </div>
                    </div>
                  </div>
                </aside>
              </div>

              {/* Navigation */}
              <div className="flex justify-between items-center pt-4 border-t border-theme-border">
                <button
                  type="button"
                  onClick={() => setCurrentStep(1)}
                  className="flex items-center gap-1.5 px-4 py-2.5 rounded-lg text-sm font-semibold text-theme-text-secondary hover:text-theme-text-primary hover:bg-theme-bg-tertiary transition-colors"
                >
                  <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M10 19l-7-7m0 0l7-7m-7 7h18"/></svg>
                  Indietro
                </button>
                <div className="flex gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      setSelectedExtras([])
                      setExtraPriceOptions({})
                      setExtraQuantities({})
                      setCurrentStep(3)
                    }}
                    className="px-4 py-2.5 text-sm font-semibold text-theme-text-muted hover:text-theme-text-primary border border-theme-border rounded-lg hover:bg-theme-bg-tertiary transition-colors"
                  >
                    Salta Extra
                  </button>
                  <button
                    type="button"
                    onClick={() => setCurrentStep(3)}
                    className="flex items-center gap-1.5 px-6 py-2.5 rounded-lg font-bold text-sm bg-gradient-to-r from-emerald-500 to-emerald-600 hover:from-emerald-600 hover:to-emerald-700 text-white shadow-lg shadow-emerald-500/25 transition-all"
                  >
                    Avanti
                    <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M14 5l7 7m0 0l-7 7m7-7H3"/></svg>
                  </button>
                </div>
              </div>
            </div>
            )
          })()}

          {/* ===== STEP 3: Confirm & Book ===== */}
          {currentStep === 3 && (
            <div className="space-y-4">
              {/* Summary Card */}
              <div className="p-4 bg-theme-bg-tertiary/50 rounded-lg border border-dr7-gold/30">
                <h4 className="text-sm font-semibold text-dr7-gold mb-2">Riepilogo</h4>
                {/* Vehicle info */}
                {(vehicleMakeModel || vehiclePlate) && (
                  <div className="flex items-center gap-2 mb-2 pb-2 border-b border-theme-border text-sm">
                    {vehiclePlate && <span className="font-mono text-dr7-gold font-bold">{vehiclePlate}</span>}
                    {vehicleMakeModel && <span className="text-theme-text-primary">{vehicleMakeModel}</span>}
                    {vehicleCategory && (
                      <span className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${
                        vehicleCategory === 'moto' ? 'bg-purple-500/20 text-purple-400'
                          : vehicleCategory === 'urban' ? 'bg-blue-500/20 text-blue-400'
                          : 'bg-orange-500/20 text-orange-400'
                      }`}>
                        {vehicleCategory === 'moto' ? 'MOTO' : vehicleCategory === 'furgone' ? 'FURGONE' : vehicleCategory === 'urban' ? 'URBAN' : 'MAXI'}
                      </span>
                    )}
                  </div>
                )}
                <div className="space-y-1 text-sm">
                  <div className="flex justify-between">
                    <span className="text-theme-text-primary">
                      {selectedService?.name}
                      {selectedPriceOption && <span className="text-theme-text-muted ml-1">({selectedPriceOption.label})</span>}
                    </span>
                    <span className="text-theme-text-primary font-medium">
                      EUR {selectedService?.price_unit === 'custom'
                        ? (parseFloat(customPrice) || 0).toFixed(2)
                        : (selectedPriceOption?.price ?? selectedService?.price ?? 0).toFixed(2)}
                    </span>
                  </div>
                  {selectedExtras.map(extra => {
                    const ep = extraPriceOptions[extra.id]
                    return (
                      <div key={extra.id} className="flex justify-between text-theme-text-muted">
                        <span>+ {extra.name}{ep ? ` (${ep.label})` : ''}</span>
                        <span>EUR {(ep?.price ?? extra.price).toFixed(2)}</span>
                      </div>
                    )
                  })}
                  {primeFlex && (
                    <div className="flex justify-between text-theme-text-muted">
                      <span>+ DR7 Flex</span>
                      <span>EUR {PRIME_FLEX_PRICE.toFixed(2)}</span>
                    </div>
                  )}
                  <div className="pt-2 mt-2 border-t border-theme-border flex justify-between items-center">
                    <span className="text-theme-text-muted">Durata: ~{getTotalDuration()} min</span>
                    <span className="text-dr7-gold font-bold text-base">EUR {getTotal().toFixed(2)}</span>
                  </div>
                </div>
              </div>

              {/* Manual Price Override */}
              <div>
                <label className="block text-sm font-medium text-theme-text-secondary mb-2">Prezzo manuale (opzionale)</label>
                <div className="flex items-center gap-3">
                  <div className="relative flex-1">
                    <span className="absolute left-3 top-1/2 -translate-y-1/2 text-theme-text-muted text-sm">EUR</span>
                    <MoneyInput
                      min="0"
                      value={manualPrice ?? ''}
                      onChange={(__v: string) => setManualPrice(__v === '' ? null : __v)}
                      placeholder={getTotal().toFixed(2)}
                      className="w-full pl-12 pr-3 py-2 bg-theme-bg-tertiary border border-theme-border-light rounded text-theme-text-primary placeholder-theme-text-muted"
                    />
                  </div>
                  {manualPrice !== null && (
                    <button
                      type="button"
                      onClick={() => setManualPrice(null)}
                      className="px-3 py-2 text-xs text-theme-text-muted hover:text-theme-text-primary border border-theme-border rounded transition-colors"
                    >
                      Reset
                    </button>
                  )}
                </div>
                {manualPrice !== null && manualPrice !== '' && (
                  <p className="text-xs text-dr7-gold mt-1">
                    Prezzo manuale: EUR {parseFloat(manualPrice).toFixed(2)} (invece di EUR {getTotal().toFixed(2)})
                  </p>
                )}
              </div>

              {/* Customer */}
              <div>
                <label className="block text-sm font-medium text-theme-text-secondary mb-2">Cliente *</label>
                {/* Bug A: lead picker (stessa sorgente della tab Clienti) come
                    via principale per agganciare un cliente reale. Selezionando
                    un lead imposta direttamente formData.customer_id, così la
                    booking risulta legata al cliente. L'autocomplete sotto resta
                    disponibile come alternativa. */}
                <div className="mb-2">
                  <LeadPicker
                    label=""
                    placeholder="Cerca un cliente per nome, telefono o email…"
                    onPick={(_name, _phone, id) => { if (id) setFormData(prev => ({ ...prev, customer_id: id })) }}
                  />
                </div>
                <CustomerAutocomplete
                  customers={customers}
                  selectedCustomerId={formData.customer_id}
                  onSelectCustomer={(customerId) => setFormData(prev => ({ ...prev, customer_id: customerId }))}
                  placeholder="Inizia a scrivere nome, email o telefono..."
                  required={true}
                  showCardInfoOnSelect={true}
                />
                <button
                  type="button"
                  onClick={() => setShowNewClientModal(true)}
                  className="mt-2 text-sm text-dr7-gold hover:underline"
                >
                  + Nuovo Cliente
                </button>
                {formData.customer_id && (() => {
                  const sel = customers.find(c => c.id === formData.customer_id)
                  if (!sel) return null
                  return (
                    <div className="mt-2 p-2 bg-dr7-gold/10 border border-dr7-gold/30 rounded-lg text-sm">
                      <span className="text-dr7-gold font-medium">{sel.full_name}</span>
                      {sel.phone && <span className="text-theme-text-muted ml-2">{sel.phone}</span>}
                    </div>
                  )
                })()}
              </div>

              {/* Date + Time side by side */}
              <div className="grid grid-cols-2 gap-4">
                <div>
                  <label className="block text-sm font-medium text-theme-text-secondary mb-2">Data *</label>
                  {/* 2026-08: niente min -> si puo' scegliere una data passata.
                      La prenotazione nel passato non e' bloccata: al salvataggio
                      scatta l'OTP 'carwash_data_passata' (gate direzionale). */}
                  <EuropeanDateInput
                    value={formData.appointment_date}
                    onChange={(__v: string) => setFormData({ ...formData, appointment_date: __v })}
                    className="w-full px-3 py-2 bg-theme-bg-tertiary border border-theme-border-light rounded text-theme-text-primary"
                  />
                  {/* 2026-08: avviso NON bloccante quando la data/ora e' nel passato.
                      La prenotazione resta possibile (OTP al salvataggio), ma la
                      direzione (bypass OTP) deve vedere comunque che e' nel passato. */}
                  {formData.appointment_date && (() => {
                    const iso = formData.appointment_time
                      ? combineRomeDateTimeToISO(formData.appointment_date, formData.appointment_time)
                      : null
                    const todayRome = new Date().toLocaleDateString('en-CA', { timeZone: 'Europe/Rome' })
                    const isPast = iso ? new Date(iso) < new Date() : formData.appointment_date < todayRome
                    return isPast ? (
                      <p className="mt-1 text-xs text-amber-500">Attenzione: la data{formData.appointment_time ? ' e ora' : ''} selezionata e' nel passato. Puoi comunque procedere.</p>
                    ) : null
                  })()}
                </div>
                <div>
                  <label className="block text-sm font-medium text-theme-text-secondary mb-2">Ora *</label>
                  <select
                    value={formData.appointment_time}
                    onChange={async (e) => {
                      // 2026-05-28: slot occupati SELEZIONABILI — direzione
                      // decide se sovrascrivere con OTP. Stessa pattern del
                      // preventivo slot picker. requestOverride rispetta il
                      // per-operator role:bypass-otp (toggle in OperatoriTab).
                      const newTime = e.target.value
                      if (!newTime) { setFormData({ ...formData, appointment_time: '' }); return }
                      // 2026-06-17: come il noleggio — lo slot e' SEMPRE
                      // selezionabile, ma l'OTP (carwash_slot_occupied) scatta
                      // sia per slot OCCUPATO sia per slot FUORI ORARIO lavaggio.
                      const dateForChk = formData.appointment_date ? new Date(formData.appointment_date + 'T12:00:00') : new Date()
                      const bloccoSlot = formData.appointment_date ? getSlotBlock(dateForChk, newTime) : null
                      // Un orario bloccato ha il suo popup qui sotto e il suo
                      // OTP al Salva: non si chiede anche quello "fuori orario".
                      const closed = !bloccoSlot && !isInLavaggioHours(dateForChk, newTime)
                      const newDuration = getTotalDuration() || 60
                      const conflict = busyBookingsOnDate.find(b => {
                        const bookingTime = b.appointment_time
                        if (!bookingTime) return false
                        const existingDuration = b.duration_minutes
                          ?? (carWashServices.find(s => s.name === b.service_name)?.durationMinutes)
                          ?? 60
                        return checkTimeOverlap(newTime, newDuration, bookingTime, existingDuration as number)
                      })
                      setFormData({ ...formData, appointment_time: newTime })
                      // 05/10/2026: giorno/orario bloccato (es. SOLD OUT) -> popup
                      // rosso subito. Annulla = orario tolto.
                      if (bloccoSlot) {
                        const chiave = `${formData.appointment_date}|${newTime}`
                        if (bloccoAccettatoRef.current !== chiave) {
                          if (!(await confermaLavaggioBloccato(testoBloccoLavaggio(formData.appointment_date, newTime, bloccoSlot)))) {
                            setFormData(prev => ({ ...prev, appointment_time: '' }))
                            return
                          }
                          bloccoAccettatoRef.current = chiave
                        }
                      }
                      if (override.hasOverride('carwash_slot_occupied')) return
                      if (conflict) {
                        const who = conflict.customer_name || 'altro cliente'
                        // Stessa distinzione dell'elenco: dire se l'orario e'
                        // occupato davvero o se e' il servizio che sfora.
                        const cStart = (() => { const [h, m] = (conflict.appointment_time || '0:0').split(':').map(Number); return h * 60 + m })()
                        const nStart = (() => { const [h, m] = newTime.split(':').map(Number); return h * 60 + m })()
                        const dentro = nStart >= cStart
                        // 05/10/2026 (direzione): popup rosso con sirena SUBITO,
                        // per tutti. Annulla = orario tolto.
                        const avviso = dentro
                          ? `Slot ${newTime} occupato da ${who} (prenotazione delle ${conflict.appointment_time}${conflict.service_name ? ` - ${conflict.service_name}` : ''}).`
                          : `Alle ${newTime} il posto e' libero, ma il servizio scelto (${newDuration}') finirebbe dentro la prenotazione delle ${conflict.appointment_time} di ${who}.`
                        if (!(await confermaSlotOccupato(avviso))) {
                          setFormData(prev => ({ ...prev, appointment_time: '' }))
                          return
                        }
                        slotAvvisoAccettatoRef.current = `${formData.appointment_date}|${newTime}`
                        override.requestOverride('carwash_slot_occupied', dentro
                          ? `Slot ${newTime} occupato da ${who} — sovrapporre richiede autorizzazione direzionale.`
                          : `Alle ${newTime} il posto e' libero, ma il servizio scelto (${newDuration}') finirebbe dentro la prenotazione delle ${conflict.appointment_time} di ${who}. Sovrapporre richiede autorizzazione direzionale.`)
                      } else if (closed) {
                        override.requestOverride('carwash_slot_occupied', `Orario ${newTime} FUORI ORARIO lavaggio — inserire richiede autorizzazione direzionale.`)
                      }
                    }}
                    className="w-full appearance-none px-4 py-3 pr-10 bg-theme-bg-tertiary border border-theme-border rounded-lg text-theme-text-primary focus:border-dr7-gold focus:outline-none bg-[url('data:image/svg+xml;charset=UTF-8,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20width%3D%2212%22%20height%3D%2212%22%20viewBox%3D%220%200%2012%2012%22%3E%3Cpath%20fill%3D%22%239ca3af%22%20d%3D%22M6%208L1%203h10z%22%2F%3E%3C%2Fsvg%3E')] bg-[length:12px] bg-[right_12px_center] bg-no-repeat"
                  >
                    <option value="">Seleziona orario</option>
                    {(() => {
                      // 2026-06-17: come il NOLEGGIO — mostra TUTTE le ore del
                      // giorno; quelle FUORI ORARIO lavaggio o gia' OCCUPATE sono
                      // marcate con 🔴 ma restano selezionabili (richiedono OTP).
                      const dateForSlots = formData.appointment_date ? new Date(formData.appointment_date + 'T12:00:00') : new Date()
                      const allSlots = generateAllDayLavaggioSlots()

                      // 2026-07-23: NON eliminare mai gli orari passati. Se il
                      // cliente arriva alle 12 e la prenotazione si crea alle
                      // 12:15, l'admin deve poter mettere il lavaggio alle 12 (o
                      // anche prima). Gli orari passati restano selezionabili,
                      // marcati 🔴 come occupato/bloccato/fuori orario.
                      const now = new Date()
                      const todayStr = now.toLocaleDateString('sv-SE', { timeZone: 'Europe/Rome' })
                      const isToday = formData.appointment_date === todayStr
                      const currentMinutes = isToday ? now.getHours() * 60 + now.getMinutes() : 0
                      const slots = allSlots

                      const newDuration = getTotalDuration() || 60
                      // 2026-08-18 (segnalazione direzione: "mi riempie anche
                      // PRIMA dell'orario prenotato, il calendario invece e'
                      // giusto"). Prima ogni slot che si sovrapponeva veniva
                      // marcato "occupato": con un lavaggio alle 11:00 e un
                      // servizio da 60', anche le 10:15 e le 10:30 diventavano
                      // rosse "occupato da Mario" — ma quelle ore sono LIBERE,
                      // e' il servizio nuovo che sfora.
                      // Ora si distinguono due cose diverse:
                      //   OCCUPATO   → l'orario cade dentro una prenotazione
                      //                esistente (come lo mostra il calendario)
                      //   ACCAVALLA  → l'orario e' libero, ma il servizio
                      //                scelto finirebbe dentro la prenotazione
                      //                successiva
                      // Entrambi restano selezionabili e chiedono l'OTP: cambia
                      // che l'operatore capisce QUALE dei due problemi ha.
                      const minuti = (t: string) => { const [h, m] = t.split(':').map(Number); return h * 60 + m }
                      const durataDi = (b: typeof busyBookingsOnDate[number]) => (
                        b.duration_minutes
                        ?? (carWashServices.find(s => s.name === b.service_name)?.durationMinutes)
                        ?? 60
                      ) as number
                      const isSlotBusy = (slotTime: string): { busy: boolean; overflow: boolean; who?: string; fino?: string } => {
                        const inizio = minuti(slotTime)
                        for (const b of busyBookingsOnDate) {
                          if (!b.appointment_time) continue
                          const bStart = minuti(b.appointment_time)
                          const bEnd = bStart + durataDi(b)
                          if (inizio >= bStart && inizio < bEnd) {
                            return { busy: true, overflow: false, who: b.customer_name || 'altro cliente' }
                          }
                        }
                        for (const b of busyBookingsOnDate) {
                          if (!b.appointment_time) continue
                          if (checkTimeOverlap(slotTime, newDuration, b.appointment_time, durataDi(b))) {
                            return { busy: false, overflow: true, who: b.customer_name || 'altro cliente', fino: b.appointment_time }
                          }
                        }
                        return { busy: false, overflow: false }
                      }

                      return slots.map((time) => {
                        const { busy, overflow, who, fino } = isSlotBusy(time)
                        const closed = !isInLavaggioHours(dateForSlots, time)
                        const block = getSlotBlock(dateForSlots, time)
                        const [ph, pm] = time.split(':').map(Number)
                        const past = isToday && (ph * 60 + pm) <= currentMinutes
                        const label = busy
                          ? `🔴 ${time} — occupato (${who})`
                          : overflow
                          ? `🟠 ${time} — libero, ma il servizio finisce dentro le ${fino} (${who})`
                          : block
                            ? `🔴 ${time} — bloccato${block.note ? ` (${block.note})` : ''}`
                            : closed
                              ? `🔴 ${time} — fuori orario`
                              : past
                                ? `🔴 ${time} — orario passato`
                                : time
                        return <option key={time} value={time}>{label}</option>
                      })
                    })()}
                  </select>
                </div>
              </div>

              {/* ─── EXPERIENCE: selezione (Cortesia / Supercar / Icon) ─────
                  2026-06-04: spostata QUI (ultimo step, dopo data+ora) così la
                  disponibilità del veicolo è reale.
                  23/11/2026 (direzione, video Valerio): non si scelgono piu' le
                  categorie ma le AUTO VERE libere all'ora del lavaggio o piu'
                  tardi, ognuna con le ore possibili (1h..7h) e il prezzo della
                  sua scheda. Il noleggio parte quando l'auto e' libera. */}
              {experienceServices.length > 0 && (
                <div className="rounded-xl border border-emerald-500/30 bg-emerald-500/5 p-4 space-y-3">
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <h4 className="text-sm font-semibold text-emerald-500">Auto di cortesia / Experience (facoltativo)</h4>
                      <p className="text-xs text-theme-text-muted mt-0.5">Scegli l'auto e le ore. Viene bloccata in calendario e il contratto parte come per un noleggio.</p>
                    </div>
                    {cortesiaScelta && (
                      <button type="button"
                        onClick={() => scegliCortesia(null)}
                        className="shrink-0 text-xs text-theme-text-muted hover:text-theme-text-primary border border-theme-border rounded-full px-3 py-1">
                        Nessuna auto
                      </button>
                    )}
                  </div>
                  <SceltaAutoCortesia
                    data={formData.appointment_date}
                    ora={formData.appointment_time}
                    schede={experienceServices}
                    scelta={cortesiaScelta}
                    onScelta={scegliCortesia}
                  />
                </div>
              )}

              {/* ─── Supercar Experience: vehicle picker ───────────────────
                  Visible only when a Supercar/Icon Experience extra is
                  selected with a duration option AND date+time are set.
                  Marks each fleet car as Disponibile / Occupato based on
                  conflicting bookings in the experience window. */}
              {supercarExperienceExtra && supercarExperienceOption && supercarExperienceWindow && (
                <div className="rounded-xl border border-dr7-gold/40 bg-dr7-gold/5 p-4 space-y-3">
                  <div className="flex items-start justify-between gap-3 flex-wrap">
                    <div>
                      <h4 className="text-sm font-semibold text-dr7-gold flex items-center gap-2">
                        <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeWidth={2} strokeLinecap="round" d="M5 12l4-7h6l4 7v6a1 1 0 01-1 1h-1a1 1 0 01-1-1v-1H8v1a1 1 0 01-1 1H6a1 1 0 01-1-1v-6z"/><circle cx="9" cy="14" r="1.5"/><circle cx="15" cy="14" r="1.5"/></svg>
                        {supercarExperienceExtra.name} <span className="text-xs text-theme-text-muted font-normal">— flotta {experienceTier === 'hypercar' ? 'hypercar' : 'supercar'}</span>
                      </h4>
                      <p className="text-xs text-theme-text-muted mt-0.5">
                        Durata {supercarExperienceOption.label} · finestra {supercarExperienceWindow.pickupTime}–{supercarExperienceWindow.returnTime}
                        {supercarExperienceWindow.pickupDate !== supercarExperienceWindow.returnDate && ` (${supercarExperienceWindow.returnDate})`}
                      </p>
                    </div>
                    {experienceVehicle && (
                      <button
                        type="button"
                        onClick={() => setExperienceVehicle(null)}
                        className="text-xs text-theme-text-muted hover:text-theme-text-primary border border-theme-border rounded-full px-3 py-1"
                      >
                        Cambia veicolo
                      </button>
                    )}
                  </div>

                  {supercarFleet.length === 0 ? (
                    <p className="text-xs text-theme-text-muted italic">Nessun veicolo nella flotta supercar.</p>
                  ) : (
                    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2">
                      {supercarFleet.map(vehicle => {
                        const availabilityVehicle: AvailabilityVehicle = {
                          id: vehicle.id,
                          display_name: vehicle.display_name,
                          plate: vehicle.plate,
                          status: (vehicle.status === 'available' || vehicle.status === 'rented' || vehicle.status === 'maintenance' || vehicle.status === 'retired') ? vehicle.status : 'available',
                          daily_rate: vehicle.daily_rate,
                          category: (vehicle.category as AvailabilityVehicle['category']) || undefined,
                          metadata: vehicle.metadata as AvailabilityVehicle['metadata'],
                          created_at: '',
                          updated_at: '',
                        }
                        const result = isVehicleAvailable(
                          availabilityVehicle,
                          supercarExperienceWindow.pickupDate,
                          supercarExperienceWindow.returnDate,
                          supercarExperienceWindow.pickupTime,
                          supercarExperienceWindow.returnTime,
                          supercarFleetBookings,
                        )
                        const isAvailable = result.available
                        const isSelected = experienceVehicle?.id === vehicle.id
                        return (
                          <button
                            key={vehicle.id}
                            type="button"
                            disabled={!isAvailable && !isSelected}
                            onClick={() => setExperienceVehicle(vehicle)}
                            className={`text-left rounded-lg border p-3 transition-colors ${
                              isSelected
                                ? 'border-dr7-gold bg-dr7-gold/15'
                                : isAvailable
                                ? 'border-theme-border bg-theme-bg-tertiary hover:border-dr7-gold hover:bg-dr7-gold/5'
                                : 'border-rose-500/30 bg-rose-500/5 opacity-60 cursor-not-allowed'
                            }`}
                          >
                            <div className="flex items-start justify-between gap-2">
                              <div className="min-w-0">
                                <p className="text-sm font-semibold text-theme-text-primary truncate">{vehicle.display_name}</p>
                                {vehicle.plate && <p className="text-[11px] font-mono text-theme-text-muted">{vehicle.plate}</p>}
                              </div>
                              <span className={`shrink-0 text-[10px] font-bold px-2 py-0.5 rounded-full border ${
                                isSelected
                                  ? 'bg-dr7-gold text-black border-dr7-gold'
                                  : isAvailable
                                  ? 'bg-emerald-500/15 text-emerald-400 border-emerald-500/30'
                                  : 'bg-rose-500/15 text-rose-400 border-rose-500/30'
                              }`}>
                                {isSelected ? 'Selezionata' : isAvailable ? 'Disponibile' : 'Occupata'}
                              </span>
                            </div>
                            {!isAvailable && !isSelected && result.reason && (
                              <p className="text-[10px] text-rose-400 mt-1 line-clamp-2">{result.reason}</p>
                            )}
                          </button>
                        )
                      })}
                    </div>
                  )}

                  {!experienceVehicle && (
                    <p className="text-xs text-amber-400">Seleziona un veicolo per completare la prenotazione del Supercar Experience.</p>
                  )}
                </div>
              )}

              {/* ─── Prime Courtesy Drive picker (auto di cortesia) ───
                  2026-06-04: spostato in step 3 (dopo data+ora) così la
                  disponibilità è reale. Scegli QUALSIASI veicolo disponibile come
                  auto di cortesia; il veicolo scelto viene bloccato in calendario
                  per la finestra (appuntamento + durata cortesia). */}
              {primeCourtesyExtra && (
                <div className="rounded-xl border border-sky-400/40 bg-sky-400/5 p-4 space-y-3">
                  <div className="flex items-start justify-between gap-3 flex-wrap">
                    <div>
                      <h4 className="text-sm font-semibold text-sky-400">Scegli l'auto di cortesia</h4>
                      <p className="text-xs text-theme-text-muted mt-0.5">
                        Durata {Math.round((courtesyWindow?.durationMin ?? courtesyAutoMin) / 60 * 10) / 10}h
                        {courtesyWindow
                          ? ` · finestra ${courtesyWindow.pickupTime}–${courtesyWindow.returnTime}`
                          : ' · imposta data e ora per verificare la disponibilità'}
                      </p>
                    </div>
                    {courtesyVehicle && (
                      <button type="button" onClick={() => setCourtesyVehicle(null)}
                        className="text-xs text-theme-text-muted hover:text-theme-text-primary border border-theme-border rounded-full px-3 py-1">
                        Cambia veicolo
                      </button>
                    )}
                  </div>
                  {courtesyFleet.length === 0 ? (
                    <div className="text-xs text-amber-400 bg-amber-500/10 border border-amber-500/30 rounded p-3">
                      Nessun veicolo in flotta. Apri <strong>Veicoli</strong> e aggiungi auto con stato diverso da <code className="bg-theme-bg-tertiary px-1 rounded">retired</code>.
                    </div>
                  ) : (
                    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2">
                      {courtesyFleet.map(vehicle => {
                        const availabilityVehicle: AvailabilityVehicle = {
                          id: vehicle.id,
                          display_name: vehicle.display_name,
                          plate: vehicle.plate,
                          status: (vehicle.status === 'available' || vehicle.status === 'rented' || vehicle.status === 'maintenance' || vehicle.status === 'retired') ? vehicle.status : 'available',
                          daily_rate: vehicle.daily_rate,
                          category: (vehicle.category as AvailabilityVehicle['category']) || undefined,
                          metadata: vehicle.metadata as AvailabilityVehicle['metadata'],
                          created_at: '',
                          updated_at: '',
                        }
                        const result = courtesyWindow
                          ? isVehicleAvailable(availabilityVehicle, courtesyWindow.pickupDate, courtesyWindow.returnDate, courtesyWindow.pickupTime, courtesyWindow.returnTime, courtesyFleetBookings)
                          : { available: true }
                        const isAvailable = result.available
                        const isSelected = courtesyVehicle?.id === vehicle.id
                        // 2026-06-04: l'auto occupata resta SELEZIONABILE.
                        // 2026-06-05: la scelta in conflitto è ammessa SENZA OTP
                        // né blocco — il blocco cortesia si sovrappone liberamente.
                        return (
                          <button key={vehicle.id} type="button"
                            onClick={() => setCourtesyVehicle(vehicle)}
                            className={`text-left rounded-lg border p-3 transition-colors ${
                              isSelected ? 'border-sky-400 bg-sky-400/15'
                              : isAvailable ? 'border-theme-border bg-theme-bg-tertiary hover:border-sky-400 hover:bg-sky-400/5'
                              : 'border-amber-500/40 bg-amber-500/5 hover:border-amber-400 hover:bg-amber-500/10'
                            }`}>
                            <div className="flex items-start justify-between gap-2">
                              <div className="min-w-0">
                                <p className="text-sm font-semibold text-theme-text-primary truncate">{vehicle.display_name}</p>
                                {vehicle.plate && <p className="text-[11px] font-mono text-theme-text-muted">{vehicle.plate}</p>}
                              </div>
                              <span className={`shrink-0 text-[10px] font-bold px-2 py-0.5 rounded-full border ${
                                isSelected ? 'bg-sky-400 text-black border-sky-400'
                                : isAvailable ? 'bg-emerald-500/15 text-emerald-400 border-emerald-500/30'
                                : 'bg-amber-500/15 text-amber-400 border-amber-500/30'
                              }`}>
                                {isSelected ? 'Selezionata' : isAvailable ? (courtesyWindow ? 'Disponibile' : 'Provvisoria') : 'Occupata'}
                              </span>
                            </div>
                            {!isAvailable && (
                              <p className="text-[10px] text-amber-400 mt-1 line-clamp-2">
                                {'reason' in result && result.reason ? result.reason : 'Veicolo occupato nella finestra'} — il blocco cortesia si sovrappone comunque (nessun OTP).
                              </p>
                            )}
                          </button>
                        )
                      })}
                    </div>
                  )}
                  {!courtesyVehicle && (
                    <p className="text-xs text-amber-400">Seleziona l'auto di cortesia (facoltativo: lascia vuoto se non assegni un veicolo).</p>
                  )}
                </div>
              )}

              {/* Payment + Notes */}
              <div className="grid grid-cols-2 gap-4">
                <div>
                  <label className="block text-sm font-medium text-theme-text-secondary mb-2">Stato Pagamento</label>
                  <select
                    value={formData.payment_status}
                    onChange={(e) => {
                      const newStatus = e.target.value
                      const total = getFinalPrice()
                      const newAmountPaid = newStatus === 'paid' ? total.toString() : '0'
                      setFormData({
                        ...formData,
                        payment_status: newStatus,
                        amount_paid: newAmountPaid,
                        payment_method: newStatus === 'unpaid' ? '' : formData.payment_method
                      })
                    }}
                    className="w-full appearance-none px-4 py-3 pr-10 bg-theme-bg-tertiary border border-theme-border rounded-lg text-theme-text-primary focus:border-dr7-gold focus:outline-none bg-[url('data:image/svg+xml;charset=UTF-8,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20width%3D%2212%22%20height%3D%2212%22%20viewBox%3D%220%200%2012%2012%22%3E%3Cpath%20fill%3D%22%239ca3af%22%20d%3D%22M6%208L1%203h10z%22%2F%3E%3C%2Fsvg%3E')] bg-[length:12px] bg-[right_12px_center] bg-no-repeat"
                  >
                    <option value="pending">Da Saldare</option>
                    <option value="paid">Pagato</option>
                    <option value="unpaid">Non Pagato</option>
                  </select>
                </div>
                <div>
                  {formData.payment_status !== 'unpaid' && (
                    <>
                      <label className="block text-sm font-medium text-theme-text-secondary mb-2">Metodo di Pagamento</label>
                      <select
                        value={formData.payment_method}
                        onChange={async (e) => {
                          const method = e.target.value
                          // 27/10/2026: lasciare il Credit Wallet su una prenotazione
                          // gia' addebitata fa restituire l'importo dal database:
                          // un credito manuale in piu' rimborsa due volte.
                          if (editingBooking?.id && isCreditWallet(formData.payment_method) && !isCreditWallet(method)) {
                            const gia = (await leggiMovimentoWallet(editingBooking.id)).addebitato || 0
                            if (gia > 0 && !window.confirm(`Questa prenotazione ha gia' prelevato ${formattaEuro(gia)} dal Credit Wallet.\n\nCambiando metodo di pagamento il sistema li RESTITUISCE DA SOLO al wallet del cliente al salvataggio (riga "Storno prenotazione").\n\nNON fare anche un credito manuale: il cliente riceverebbe i soldi due volte.\n\nContinuare?`)) return
                          }
                          const updates: Record<string, string> = { payment_method: method }
                          // 2026-05-22: auto-reset a pending SOLO se non
                          // gia' selezionato Pagato/Parziale. Cosi' admin
                          // puo' marcare un lavaggio "Pagato" con Nexi Pay
                          // by Link senza che il form forzi il pending.
                          if (isNexiPayByLink(method)
                              && formData.payment_status !== 'paid'
                              && formData.payment_status !== 'partial') {
                            updates.payment_status = 'pending'
                            updates.amount_paid = '0'
                          }
                          setFormData(prev => ({ ...prev, ...updates }))
                          // 17/09/2026 (direzione): Credit Wallet -> richiesta
                          // di autorizzazione al cliente subito, senza aspettare "Pagato".
                          if (isCreditWallet(method) && formData.customer_id) {
                            const clienteWallet = customers.find(c => c.id === formData.customer_id)
                            autWallet.chiediSeWallet(method, {
                              cliente: { customerId: formData.customer_id, email: clienteWallet?.email || null },
                              customerName: clienteWallet?.full_name,
                              totaleEur: getFinalPrice(),
                            })
                          }
                        }}
                        className="w-full appearance-none px-4 py-3 pr-10 bg-theme-bg-tertiary border border-theme-border rounded-lg text-theme-text-primary focus:border-dr7-gold focus:outline-none bg-[url('data:image/svg+xml;charset=UTF-8,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20width%3D%2212%22%20height%3D%2212%22%20viewBox%3D%220%200%2012%2012%22%3E%3Cpath%20fill%3D%22%239ca3af%22%20d%3D%22M6%208L1%203h10z%22%2F%3E%3C%2Fsvg%3E')] bg-[length:12px] bg-[right_12px_center] bg-no-repeat"
                      >
                        <option value="">-- Seleziona metodo --</option>
                        {paymentMethods.map(pm => (
                          <option key={pm.key} value={pm.label}>{pm.label}</option>
                        ))}
                      </select>
                    </>
                  )}
                </div>
                <div>
                  <label className="block text-sm font-medium text-theme-text-secondary mb-2">Note</label>
                  <input
                    type="text"
                    value={formData.notes}
                    onChange={(e) => setFormData({ ...formData, notes: e.target.value })}
                    className="w-full px-3 py-2 bg-theme-bg-tertiary border border-theme-border-light rounded text-theme-text-primary"
                    placeholder="Opzionale..."
                  />
                </div>
              </div>

              {/* ── Credit Wallet: saldo del cliente e importo che verra' prelevato ──
                  L'addebito lo esegue il database al salvataggio. Qui l'operatore
                  vede da quale wallet escono i soldi e quanto resta. Se il credito
                  non basta la prenotazione non si salva: si cambia metodo. */}
              {metodoEWallet && (() => {
                const dovuto = importoDovutoWallet({
                  metodo: formData.payment_method,
                  statoPagamento: formData.payment_status,
                  totaleEur: getFinalPrice(),
                  acconoEur: parseFloat(formData.amount_paid || '0') || 0,
                })
                if (!formData.customer_id) {
                  return (
                    <div className="rounded-lg border border-amber-500/40 bg-amber-500/5 p-3 text-sm text-amber-600 dark:text-amber-400">
                      Seleziona prima il cliente: l&apos;addebito sul Credit Wallet ha bisogno di sapere a chi appartiene il credito.
                    </div>
                  )
                }
                if (saldoWalletInCaricamento) {
                  return (
                    <div className="rounded-lg border border-theme-border bg-theme-bg-tertiary p-3 text-sm text-theme-text-muted">
                      Lettura del Credit Wallet del cliente...
                    </div>
                  )
                }
                if (!saldoWallet?.userId) {
                  return (
                    <div className="rounded-lg border border-red-500/40 bg-red-500/5 p-3 text-sm font-semibold text-red-600 dark:text-red-400">
                      Il cliente non ha un Credit Wallet: cambia metodo di pagamento.
                    </div>
                  )
                }
                const saldo = saldoWallet.saldo ?? 0
                const residuo = Math.round((saldo - dovuto) * 100) / 100
                const insufficiente = dovuto > 0 && residuo < 0
                return (
                  <div className={`rounded-lg border p-3 space-y-1 text-sm ${
                    insufficiente ? 'border-red-500/40 bg-red-500/5' : 'border-theme-border bg-theme-bg-tertiary'
                  }`}>
                    <div className="flex items-center justify-between">
                      <span className="text-theme-text-secondary">Credit Wallet del cliente</span>
                      <span className="font-semibold text-theme-text-primary">{formattaEuro(saldo)}</span>
                    </div>
                    <div className="flex items-center justify-between">
                      <span className="text-theme-text-secondary">
                        {dovuto > 0 ? 'Verrà prelevato ora' : 'Nessun prelievo con questo stato pagamento'}
                      </span>
                      <span className="font-semibold text-theme-text-primary">{formattaEuro(dovuto)}</span>
                    </div>
                    {/* 27/10/2026: con "Da Saldare" il database non preleva nulla (lo
                        decide la direzione, vedi il cambio metodo). Il riquadro lo
                        diceva in piccolo e l'operatore salvava convinto di aver
                        incassato: ora l'avviso e' esplicito, con un tasto. */}
                    {dovuto === 0 && getFinalPrice() > 0 && (
                      <div className="mt-2 rounded border border-amber-500/40 bg-amber-500/10 p-2 text-amber-700 dark:text-amber-300">
                        <p className="font-semibold">Il wallet NON viene toccato con questo stato.</p>
                        <p className="text-xs mt-0.5">Per prelevare {formattaEuro(getFinalPrice())} metti lo stato su Pagato (o Parziale per un acconto).</p>
                        <button
                          type="button"
                          onClick={() => setFormData(prev => ({ ...prev, payment_status: 'paid', amount_paid: getFinalPrice().toString() }))}
                          className="mt-2 px-3 py-1.5 rounded bg-amber-500 text-black text-xs font-semibold hover:bg-amber-400"
                        >
                          Segna Pagato e preleva dal wallet
                        </button>
                      </div>
                    )}
                    {/* 16/09/2026 (direzione): mai mostrare un saldo negativo, il
                        wallet non ci puo' andare. Con credito insufficiente
                        compare solo l'avviso di cambiare metodo di pagamento. */}
                    {insufficiente ? (
                      <p className="pt-1 font-semibold text-red-600 dark:text-red-400">
                        Credito insufficiente: cambia metodo di pagamento.
                      </p>
                    ) : (
                      <div className="flex items-center justify-between">
                        <span className="text-theme-text-secondary">Saldo dopo il salvataggio</span>
                        <span className="font-semibold text-theme-text-primary">{formattaEuro(residuo)}</span>
                      </div>
                    )}
                  </div>
                )
              })()}

              {/* Conferma Prenotazione — quando lo stato e' "Da Saldare",
                  ticca per inviare comunque il template di conferma al cliente
                  (carwash_new_customer / mechanical_new_customer) con
                  {payment_status} = "Da saldare". Untickato + da-saldare =>
                  nessun messaggio finche' non si segna pagato. Stesso UX
                  di ReservationsTab > Conferma Prenotazione. */}
              {formData.payment_status !== 'paid' && formData.payment_status !== 'completed' && formData.payment_status !== 'succeeded' && (
                <div className={`flex items-start gap-2 p-3 rounded-lg border ${confirmBooking ? 'border-red-500 bg-red-900/10' : 'border-theme-border'}`}>
                  <input
                    type="checkbox"
                    id="carwash_confirm_booking"
                    checked={confirmBooking}
                    onChange={(e) => setConfirmBooking(e.target.checked)}
                    className="w-4 h-4 mt-0.5 text-red-600 bg-theme-bg-tertiary border-theme-border-light rounded focus:ring-red-500"
                  />
                  <label htmlFor="carwash_confirm_booking" className="text-sm text-theme-text-secondary cursor-pointer">
                    <span className="font-semibold text-red-400">Conferma Prenotazione</span>
                    <span className="block text-xs text-theme-text-muted mt-0.5">La prenotazione NON scadr&agrave; dopo 1h. In calendario apparir&agrave; in rosso con il nome del cliente invece di &quot;Da Saldare&quot;.</span>
                  </label>
                </div>
              )}

              {/* Navigation + Confirm */}
              <div className="flex justify-between items-center pt-4 border-t border-theme-border">
                <button
                  type="button"
                  onClick={() => setCurrentStep(2)}
                  className="px-4 py-2 text-theme-text-muted hover:text-theme-text-primary transition-colors"
                >
                  Indietro
                </button>
                <button
                  type="button"
                  disabled={
                    submitting
                    || submitLockRef.current
                    || formSubmittedRef.current
                    || !formData.customer_id
                    || !formData.appointment_time
                    // OTP modal currently asking for a code → block Conferma.
                    // Without this, the 3s submit-lock cooldown would
                    // re-enable the button while the OTP modal is still
                    // open, letting a 2nd click fire a parallel handleSubmit.
                    || override.limitationState.isOpen
                    // Carta Punti gate waiting for OTP approval → also block.
                    || pendingCreateBookingRef.current !== null
                  }
                  onClick={(e) => {
                    // Click guard SINCRONO al livello del DOM: anche se
                    // React non ha ancora propagato disabled=true, i ref
                    // bloccano il click prima di chiamare handleSubmit.
                    // Include formSubmittedRef, l'OTP modal aperto, e
                    // un'eventuale createBooking parcheggiata in attesa
                    // di OTP — tutti e tre indicano "già partito un
                    // salvataggio, non rilanciare un secondo flusso".
                    if (
                      submitLockRef.current
                      || submitting
                      || formSubmittedRef.current
                      || override.limitationState.isOpen
                      || pendingCreateBookingRef.current !== null
                    ) {
                      e.preventDefault()
                      e.stopPropagation()
                      return
                    }
                    // Race-condition fix: prendi il lock SINCRONAMENTE qui
                    // nel click handler, PRIMA di chiamare handleSubmit.
                    // Senza, due click rapidi possono entrambi passare il
                    // check sopra perche' handleSubmit setta il ref solo
                    // dopo qualche line di codice — quel gap basta a far
                    // partire DUE save paralleli (doppio messaggio cliente).
                    submitLockRef.current = true
                    handleSubmit()
                  }}
                  className={`px-8 py-3 rounded-full font-bold text-base transition-colors ${
                    submitting
                    || override.limitationState.isOpen
                    || pendingCreateBookingRef.current !== null
                    || !formData.customer_id
                    || !formData.appointment_time
                      ? 'bg-theme-bg-tertiary text-theme-text-muted cursor-not-allowed'
                      : 'bg-dr7-gold hover:bg-[#0A8FA3] text-white'
                  }`}
                >
                  {submitting
                    ? 'Creazione...'
                    : override.limitationState.isOpen
                      ? 'In attesa OTP…'
                      : pendingCreateBookingRef.current !== null
                        ? 'In attesa OTP…'
                        : `Conferma - EUR ${getFinalPrice().toFixed(2)}`}
                </button>
              </div>
            </div>
          )}
        </div>
      )}

      {
        bookings.length === 0 ? (
          <div className=" rounded-lg border border-theme-border p-8 text-center text-theme-text-muted">
            Nessuna prenotazione lavaggio trovata
          </div>
        ) : (
          <div className="rounded-lg overflow-hidden">
            {/* Desktop table — nascosta sotto lg: su mobile mostriamo solo
                le card sotto. Prima era "block overflow-x-auto" senza gate,
                quindi su mobile uscivano ENTRAMBI (tabella + card) e la
                tabella, con min-w-[700px], forzava lo scroll orizzontale. */}
            <div className="hidden lg:block overflow-x-auto">
              <table className="w-full min-w-[700px]">
                <thead>
                  <tr>
                    <th className="px-4 py-3 text-left text-sm font-semibold text-theme-text-secondary">Cliente</th>
                    <th className="px-4 py-3 text-left text-sm font-semibold text-theme-text-secondary">Servizio</th>
                    <th className="px-4 py-3 text-left text-sm font-semibold text-theme-text-secondary">Data & Ora</th>
                    <th className="px-4 py-3 text-left text-sm font-semibold text-theme-text-secondary">Prezzo</th>
                    <th className="px-4 py-3 text-left text-sm font-semibold text-theme-text-secondary">Pagamento</th>
                    <th className="px-4 py-3 text-left text-sm font-semibold text-theme-text-secondary">Azioni</th>
                  </tr>
                </thead>
                <tbody>
                  {lavaggiPaginati.map((booking) => (
                    <tr
                      key={booking.id}
                      onClick={() => setDettaglioBookingId(booking.id)}
                      className="border-t border-theme-border hover:bg-theme-bg-hover/50 cursor-pointer"
                    >
                      <td className="px-4 py-3 text-sm text-theme-text-primary">
                        {booking.customer_name === 'Lavaggio Rientro' ? (
                          <>
                            <div className="font-medium">Lavaggio Rientro</div>
                            {booking.vehicle_name && (
                              <div className="text-xs text-theme-text-primary mt-1">{booking.vehicle_name}</div>
                            )}
                            {booking.vehicle_plate && (
                              <div className="text-xs text-dr7-gold font-mono">{booking.vehicle_plate}</div>
                            )}
                          </>
                        ) : (
                          <>
                            <div className="font-medium flex items-center gap-1.5 flex-wrap">
                              <span>{booking.customer_name || booking.booking_details?.customer?.fullName || 'N/A'}</span>
                              <ClientStatusBadge
                                customerId={booking.customer_id}
                                clienteId={idClienteEmtn(booking)}
                                userId={booking.user_id}
                                email={booking.customer_email || booking.booking_details?.customer?.email}
                              />
                            </div>
                            <div className="text-xs text-dr7-gold font-mono">DR7-{String(booking.id || '').substring(0, 8).toUpperCase()}</div>
                            <div className="text-xs text-theme-text-muted">{booking.customer_email || booking.booking_details?.customer?.email || '-'}</div>
                            <div className="text-xs text-theme-text-muted"><NumeroTelefono valore={booking.customer_phone || booking.booking_details?.customer?.phone} vuoto="-" /></div>
                            {(booking.booking_details?.vehicleMakeModel || (booking.vehicle_name && booking.vehicle_name !== 'Car Wash Service')) && (
                              <div className="flex items-center gap-1.5 mt-1">
                                <span className="text-xs text-theme-text-primary">{booking.booking_details?.vehicleMakeModel || booking.vehicle_name}</span>
                                {booking.booking_details?.vehicleCategory && (
                                  <span className={`px-1.5 py-0.5 rounded text-[10px] font-bold ${
                                    booking.booking_details.vehicleCategory === 'moto' ? 'bg-purple-500/15 text-purple-400'
                                      : booking.booking_details.vehicleCategory === 'urban' ? 'bg-blue-500/15 text-blue-400'
                                      : 'bg-orange-500/15 text-orange-400'
                                  }`}>
                                    {booking.booking_details.vehicleCategory === 'moto' ? 'MO' : booking.booking_details.vehicleCategory === 'furgone' ? 'F' : booking.booking_details.vehicleCategory === 'urban' ? 'U' : 'M'}
                                  </span>
                                )}
                              </div>
                            )}
                            {booking.vehicle_plate && (
                              <div className="text-xs text-dr7-gold font-mono">{booking.vehicle_plate}</div>
                            )}
                          </>
                        )}
                      </td>
                      <td className="px-4 py-3 text-sm text-theme-text-primary max-w-[180px]">
                        <div className="font-medium truncate">{booking.service_name}</div>
                        {booking.booking_details?.additionalService && (
                          <div className="text-xs text-theme-text-muted truncate">+ {booking.booking_details.additionalService}</div>
                        )}
                        {/* 2026-06-04: chip Experience scelti (cortesia / supercar / icon) */}
                        {booking.booking_details?.courtesy_drive && (
                          <span className="inline-block mt-1 text-[10px] font-bold px-1.5 py-0.5 rounded bg-sky-500/15 text-sky-300 border border-sky-500/30">
                            Auto di cortesia{booking.booking_details.courtesy_drive.vehicle_name ? ` · ${booking.booking_details.courtesy_drive.vehicle_name}` : ''}
                          </span>
                        )}
                        {booking.booking_details?.supercar_experience && (
                          <span className="inline-block mt-1 text-[10px] font-bold px-1.5 py-0.5 rounded bg-dr7-gold/15 text-dr7-gold border border-dr7-gold/30">
                            {booking.booking_details.supercar_experience.service_name || 'Experience'}
                          </span>
                        )}
                      </td>
                      <td className="px-4 py-3 text-sm text-theme-text-primary">
                        <div>
                          {booking.appointment_date
                            ? new Date(booking.appointment_date).toLocaleDateString('it-IT', { day: '2-digit', month: '2-digit', year: 'numeric', timeZone: 'Europe/Rome' })
                            : '-'}
                        </div>
                        <div className="text-xs text-theme-text-muted">{booking.appointment_time || '-'}</div>
                      </td>
                      <td className="px-4 py-3 text-sm text-theme-text-primary font-bold">
                        EUR {(booking.price_total / 100).toFixed(2)}
                      </td>
                      <td className="px-4 py-3 text-sm">
                        <span className={`px-2 py-1 rounded-full text-xs font-medium ${
                          booking.payment_status === 'completed' || booking.payment_status === 'paid' || booking.payment_status === 'succeeded'
                            ? 'bg-emerald-500/15 text-emerald-500'
                            : booking.payment_status === 'pending'
                              ? 'bg-orange-500/15 text-orange-500'
                              : 'bg-red-500/15 text-red-500'
                        }`}>
                          {booking.payment_status === 'completed' || booking.payment_status === 'paid' || booking.payment_status === 'succeeded'
                            ? 'Pagato'
                            : booking.payment_status === 'pending'
                              ? 'In Attesa'
                              : 'Non Pagato'}
                        </span>
                        {booking.payment_method && (
                          <div className="text-[10px] text-theme-text-muted mt-1">
                            {booking.payment_method === 'credit_wallet' ? 'Credit Wallet'
                              : isNexiPayByLink(booking.payment_method) ? 'Nexi'
                              : booking.payment_method === 'online' ? 'Online'
                              : booking.payment_method}
                            {(booking as any).booking_source === 'website' || !(booking as any).booking_source ? '' : ` · ${(booking as any).booking_source}`}
                          </div>
                        )}
                        {!booking.payment_method && booking.booking_details?.payment_method && (
                          <div className="text-[10px] text-theme-text-muted mt-1">{booking.booking_details.payment_method}</div>
                        )}
                      </td>
                      <td className="px-4 py-3 text-sm" onClick={(e) => e.stopPropagation()}>
                        {(() => {
                          // 2026-08-14 (roadmap #11): stesso menu Gestisci del
                          // Noleggio Terra, dallo stesso componente. Le azioni
                          // erano gia' tutte qui, ma come grappolo di pastiglie
                          // colorate — cioe' esattamente il cluster che
                          // GestisciMenu era nato per sostituire.
                          // Niente "Estendi": un lavaggio non si estende, e
                          // niente "Contratto": generate-contract salta
                          // car_wash e mechanical di proposito.
                          const sent = isAutoProntaSent(booking)
                          const sending = autoProntaSending.has(booking.id)
                          const pagata = ['paid', 'completed', 'succeeded'].includes(String(booking.payment_status || ''))
                          const sections: GestisciSection[] = [
                            {
                              title: 'Gestione',
                              actions: [
                                { label: 'Modifica', onClick: () => openEditBooking(booking) },
                                { label: 'Elimina', onClick: () => handleDeleteBooking(booking.id, booking.customer_name) },
                              ],
                            },
                            {
                              title: 'Documenti',
                              actions: [
                                {
                                  label: generatingInvoice ? 'Generazione...' : 'Genera Fattura',
                                  onClick: () => handleGenerateInvoice(booking),
                                  disabled: generatingInvoice,
                                },
                              ],
                            },
                            {
                              title: 'Pagamenti',
                              actions: [
                                {
                                  label: 'Rinvia Link Pagamento',
                                  onClick: () => handleResendPaymentLink(booking),
                                  visible: !pagata,
                                },
                              ],
                            },
                            {
                              title: 'Altro',
                              actions: [
                                {
                                  label: sent ? '✓ Pronta inviata' : sending ? 'Invio...' : 'Pronta',
                                  onClick: () => handleAutoPronta(booking),
                                  disabled: sent || sending,
                                  visible: booking.customer_name !== 'Lavaggio Rientro',
                                },
                                {
                                  label: gadgetGiaInviato(booking) ? '✓ Gadget inviato' : gadgetSending === booking.id ? 'Invio...' : 'Gadget',
                                  onClick: () => handleGadget(booking),
                                  disabled: gadgetGiaInviato(booking) || !!gadgetSending,
                                  visible: booking.customer_name !== 'Lavaggio Rientro' && booking.status !== 'cancelled',
                                },
                              ],
                            },
                          ]
                          return <GestisciMenu sections={sections} size="sm" />
                        })()}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            {/* Mobile cards — Apple style */}
            <div className="lg:hidden space-y-3">
              {lavaggiPaginati.map((booking) => {
                const bPaid = booking.payment_status === 'completed' || booking.payment_status === 'paid' || booking.payment_status === 'succeeded'
                const bPending = booking.payment_status === 'pending'
                const isRientro = booking.customer_name === 'Lavaggio Rientro'
                return (
                  <div
                    key={booking.id}
                    onClick={() => setDettaglioBookingId(booking.id)}
                    className="rounded-2xl bg-theme-bg-secondary border border-theme-border/30 shadow-sm overflow-hidden cursor-pointer"
                  >
                    {/* Card header */}
                    <div className="px-4 pt-4 pb-3 flex items-start justify-between">
                      <div className="flex-1 min-w-0">
                        <div className="font-semibold text-theme-text-primary text-[15px] truncate flex items-center gap-1.5 flex-wrap">
                          <span className="truncate">{isRientro ? 'Lavaggio Rientro' : (booking.customer_name || booking.booking_details?.customer?.fullName || 'N/A')}</span>
                          {!isRientro && (
                            <ClientStatusBadge
                              customerId={booking.customer_id}
                              clienteId={idClienteEmtn(booking)}
                              userId={booking.user_id}
                              email={booking.customer_email || booking.booking_details?.customer?.email}
                            />
                          )}
                        </div>
                        {!isRientro && (
                          <>
                            <div className="text-[11px] text-dr7-gold font-mono mt-0.5">
                              DR7-{String(booking.id || '').substring(0, 8).toUpperCase()}
                            </div>
                            <div className="text-xs text-theme-text-muted mt-0.5">
                              <NumeroTelefono valore={booking.customer_phone || booking.booking_details?.customer?.phone} vuoto="-" />
                            </div>
                          </>
                        )}
                      </div>
                      <span className={`px-2.5 py-1 rounded-full text-[11px] font-semibold shrink-0 ml-2 ${
                        bPaid ? 'bg-emerald-500/15 text-emerald-500' : bPending ? 'bg-orange-500/15 text-orange-500' : 'bg-red-500/15 text-red-500'
                      }`}>
                        {bPaid ? 'Pagato' : bPending ? 'In Attesa' : 'Non Pagato'}
                      </span>
                    </div>

                    {/* Card body — grouped rows */}
                    <div className="mx-4 rounded-xl bg-theme-bg-tertiary/60 overflow-hidden mb-3">
                      <div className="px-3.5 py-2.5 flex items-center justify-between border-b border-theme-border/20">
                        <span className="text-theme-text-muted text-xs">Servizio</span>
                        <span className="text-theme-text-primary text-xs font-medium text-right max-w-[60%] truncate">{booking.service_name}</span>
                      </div>
                      {/* 2026-06-04: Experience scelti (cortesia / supercar / icon) */}
                      {(booking.booking_details?.courtesy_drive || booking.booking_details?.supercar_experience) && (
                        <div className="px-3.5 py-2.5 flex items-center justify-end gap-1.5 flex-wrap border-b border-theme-border/20">
                          {booking.booking_details?.courtesy_drive && (
                            <span className="text-[10px] font-bold px-1.5 py-0.5 rounded bg-sky-500/15 text-sky-300 border border-sky-500/30">
                              Auto di cortesia{booking.booking_details.courtesy_drive.vehicle_name ? ` · ${booking.booking_details.courtesy_drive.vehicle_name}` : ''}
                            </span>
                          )}
                          {booking.booking_details?.supercar_experience && (
                            <span className="text-[10px] font-bold px-1.5 py-0.5 rounded bg-dr7-gold/15 text-dr7-gold border border-dr7-gold/30">
                              {booking.booking_details.supercar_experience.service_name || 'Experience'}
                            </span>
                          )}
                        </div>
                      )}
                      <div className="px-3.5 py-2.5 flex items-center justify-between border-b border-theme-border/20">
                        <span className="text-theme-text-muted text-xs">Data</span>
                        <span className="text-theme-text-primary text-xs font-medium">
                          {booking.appointment_date
                            ? new Date(booking.appointment_date).toLocaleDateString('it-IT', { day: '2-digit', month: '2-digit', year: 'numeric', timeZone: 'Europe/Rome' })
                            : '-'} · {booking.appointment_time || '-'}
                        </span>
                      </div>
                      {(booking.vehicle_plate || booking.booking_details?.vehicleMakeModel) && (
                        <div className="px-3.5 py-2.5 flex items-center justify-between border-b border-theme-border/20">
                          <span className="text-theme-text-muted text-xs">Veicolo</span>
                          <div className="flex items-center gap-1.5">
                            {booking.vehicle_plate && (
                              <span className="font-mono font-bold text-dr7-gold text-xs">{booking.vehicle_plate}</span>
                            )}
                            {booking.booking_details?.vehicleCategory && (
                              <span className={`px-1.5 py-0.5 rounded text-[9px] font-bold ${
                                booking.booking_details.vehicleCategory === 'moto' ? 'bg-purple-500/15 text-purple-500'
                                  : booking.booking_details.vehicleCategory === 'urban' ? 'bg-blue-500/15 text-blue-500'
                                  : 'bg-orange-500/15 text-orange-500'
                              }`}>
                                {booking.booking_details.vehicleCategory === 'moto' ? 'MOTO' : booking.booking_details.vehicleCategory === 'furgone' ? 'FURGONE' : booking.booking_details.vehicleCategory === 'urban' ? 'URBAN' : 'MAXI'}
                              </span>
                            )}
                          </div>
                        </div>
                      )}
                      <div className="px-3.5 py-2.5 flex items-center justify-between">
                        <span className="text-theme-text-primary text-sm font-semibold">Totale</span>
                        <span className="text-dr7-gold font-bold text-base">€{(booking.price_total / 100).toFixed(2)}</span>
                      </div>
                    </div>

                    {/* Notes */}
                    {booking.booking_details?.notes && (
                      <div className="mx-4 mb-3 rounded-xl bg-theme-bg-tertiary/60 border border-theme-border/20 px-3.5 py-2.5">
                        <div className="text-theme-text-muted text-[10px] font-semibold uppercase tracking-wider mb-1">Note</div>
                        <p className="text-theme-text-primary text-xs leading-relaxed">{booking.booking_details.notes}</p>
                      </div>
                    )}

                    {/* Azioni — stesso menu Gestisci del desktop e di Terra */}
                    <div className="px-4 pb-4 flex justify-end" onClick={(e) => e.stopPropagation()}>
                      {(() => {
                        const sent = isAutoProntaSent(booking)
                        const sending = autoProntaSending.has(booking.id)
                        const pagata = ['paid', 'completed', 'succeeded'].includes(String(booking.payment_status || ''))
                        const sections: GestisciSection[] = [
                          {
                            title: 'Gestione',
                            actions: [
                              { label: 'Modifica', onClick: () => openEditBooking(booking) },
                              { label: 'Elimina', onClick: () => handleDeleteBooking(booking.id, booking.customer_name) },
                            ],
                          },
                          {
                            title: 'Documenti',
                            actions: [
                              {
                                label: generatingInvoice ? 'Generazione...' : 'Genera Fattura',
                                onClick: () => handleGenerateInvoice(booking),
                                disabled: generatingInvoice,
                              },
                            ],
                          },
                          {
                            title: 'Pagamenti',
                            actions: [
                              { label: 'Rinvia Link Pagamento', onClick: () => handleResendPaymentLink(booking), visible: !pagata },
                            ],
                          },
                          {
                            title: 'Altro',
                            actions: [
                              {
                                label: sent ? '✓ Pronta inviata' : sending ? 'Invio...' : 'Pronta',
                                onClick: () => handleAutoPronta(booking),
                                disabled: sent || sending,
                                visible: !isRientro,
                              },
                              {
                                label: gadgetGiaInviato(booking) ? '✓ Gadget inviato' : gadgetSending === booking.id ? 'Invio...' : 'Gadget',
                                onClick: () => handleGadget(booking),
                                disabled: gadgetGiaInviato(booking) || !!gadgetSending,
                                visible: !isRientro && booking.status !== 'cancelled',
                              },
                            ],
                          },
                        ]
                        return <GestisciMenu sections={sections} size="md" />
                      })()}
                    </div>
                  </div>
                )
              })}
            </div>

            {/* Barra pagine: vale sia per la tabella sia per le card mobile. */}
            <Paginazione
              pagina={lavaggiPagina}
              totale={lavaggiVisibili.length}
              perPagina={LAVAGGI_PER_PAGINA}
              onChange={(p) => { setLavaggiPagina(p); window.scrollTo({ top: 0, behavior: 'smooth' }) }}
              etichetta="prenotazioni"
            />
          </div>
        )
      }

      {/* Edit Booking Modal */}
      {
        editingBooking && (
          <div className="fixed inset-0 bg-theme-overlay backdrop-blur-sm flex items-center justify-center z-50 p-4">
            <div className="bg-theme-bg-secondary rounded-lg max-w-2xl w-full max-h-[90vh] overflow-y-auto border border-theme-border">
              <div className="p-6 border-b border-theme-border">
                <div className="flex justify-between items-start">
                  <h3 className="text-2xl font-bold text-theme-text-primary">Modifica Prenotazione</h3>
                  <button
                    onClick={() => setEditingBooking(null)}
                    className="text-theme-text-muted hover:text-theme-text-primary text-2xl"
                  >
                    ×
                  </button>
                </div>
              </div>

              <div className="p-6 space-y-4">
                <div>
                  <label className="block text-sm font-medium text-theme-text-secondary mb-2">Cliente</label>
                  {/* Bug A: collega la prenotazione a un cliente/lead reale (stessa
                      sorgente della tab Clienti). Selezionando un lead si imposta
                      nome + telefono + customer_id; il campo libero sotto resta
                      come fallback per i walk-in senza scheda cliente. */}
                  <div className="mb-2">
                    <LeadPicker
                      label=""
                      initialQuery={editingBooking.customer_name || ''}
                      placeholder="Cerca un cliente per nome, telefono o email…"
                      onPick={(name, phone, id) => setEditingBooking({
                        ...editingBooking,
                        customer_name: name || editingBooking.customer_name,
                        customer_phone: phone || editingBooking.customer_phone,
                        ...(id ? { customer_id: id } : {}),
                      })}
                    />
                  </div>
                  <input
                    type="text"
                    value={editingBooking.customer_name}
                    onChange={(e) => setEditingBooking({ ...editingBooking, customer_name: e.target.value })}
                    placeholder="Nome cliente (walk-in senza scheda)"
                    className="w-full px-3 py-2 bg-theme-bg-tertiary border border-theme-border-light rounded text-theme-text-primary"
                  />
                </div>

                <div className="grid grid-cols-2 gap-4">
                  <div>
                    <label className="block text-sm font-medium text-theme-text-secondary mb-2">Email</label>
                    <input
                      type="email"
                      value={editingBooking.customer_email || ''}
                      onChange={(e) => setEditingBooking({ ...editingBooking, customer_email: e.target.value })}
                      className="w-full px-3 py-2 bg-theme-bg-tertiary border border-theme-border-light rounded text-theme-text-primary"
                    />
                  </div>
                  <div>
                    <label className="block text-sm font-medium text-theme-text-secondary mb-2">Telefono</label>
                    <TelefonoConPrefisso
                      value={editingBooking.customer_phone || ''}
                      onChange={(v) => setEditingBooking({ ...editingBooking, customer_phone: v })}
                      className="flex-1 min-w-0 px-3 py-2 bg-theme-bg-tertiary border border-theme-border-light rounded text-theme-text-primary"
                      selectClassName="w-[104px] shrink-0 px-2 py-2 bg-theme-bg-tertiary border border-theme-border-light rounded text-theme-text-primary"
                      mostraAnteprima={false}
                    />
                  </div>
                </div>

                {/* Main Service Dropdown */}
                <div>
                  <label className="block text-sm font-medium text-theme-text-secondary mb-2">Servizio</label>
                  <select
                    value={editService?.id || ''}
                    onChange={(e) => {
                      const service = carWashServices.find(s => s.id === e.target.value) || null
                      setEditService(service)
                    }}
                    className="w-full appearance-none bg-theme-bg-tertiary text-theme-text-primary rounded-lg px-4 py-3 pr-10 border border-theme-border focus:border-dr7-gold focus:outline-none bg-[url('data:image/svg+xml;charset=UTF-8,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20width%3D%2212%22%20height%3D%2212%22%20viewBox%3D%220%200%2012%2012%22%3E%3Cpath%20fill%3D%22%239ca3af%22%20d%3D%22M6%208L1%203h10z%22%2F%3E%3C%2Fsvg%3E')] bg-[length:12px] bg-[right_12px_center] bg-no-repeat"
                  >
                    <option value="">Seleziona servizio...</option>
                    {Object.entries(
                      carWashServices
                        .filter(s => s.category !== 'extra' && s.category !== 'experience')
                        .reduce<Record<string, CarWashService[]>>((acc, s) => {
                          if (!acc[s.category]) acc[s.category] = []
                          acc[s.category].push(s)
                          return acc
                        }, {})
                    ).map(([category, services]) => (
                      <optgroup key={category} label={categoryLabels[category] || category.toUpperCase()}>
                        {services.map(service => {
                          const sn = getServiceNum(service.name)
                          return (
                            <option key={service.id} value={service.id}>
                              {sn ? `${sn}. ` : ''}{service.name} - EUR {service.price.toFixed(2)} ({service.duration})
                            </option>
                          )
                        })}
                      </optgroup>
                    ))}
                  </select>
                </div>

                {/* Extras with price options & quantities */}
                <div>
                  <label className="block text-sm font-medium text-theme-text-secondary mb-2">Extra</label>
                  <div className="flex flex-wrap gap-3">
                    {carWashServices
                      .filter(s => (s.category === 'extra' || s.category === 'experience') && s.id !== editService?.id)
                      .map(extra => {
                        const isSelected = editExtras.some(e => e.id === extra.id)
                        const hasPriceOptions = extra.price_options && extra.price_options.length > 0
                        const currentOption = editExtraPriceOptions[extra.id]
                        return (
                          <div key={extra.id} className="flex flex-col gap-1">
                            <button
                              type="button"
                              onClick={() => {
                                if (isSelected) {
                                  setEditExtras(prev => prev.filter(e => e.id !== extra.id))
                                  setEditExtraPriceOptions(prev => { const next = { ...prev }; delete next[extra.id]; return next })
                                  setEditExtraQuantities(prev => { const next = { ...prev }; delete next[extra.id]; return next })
                                  setEditExtraSeats(prev => { const next = { ...prev }; delete next[extra.id]; return next })
                                } else if (isSeatPricedService(extra.name, extra.price_unit)) {
                                  // Servizio a sedile: si sceglie sulla pianta
                                  // QUALE sedile, poi l'extra entra.
                                  setSeatPicker({ extra, mode: 'edit' })
                                } else {
                                  setEditExtras(prev => [...prev, extra])
                                }
                              }}
                              className={`px-3 py-1.5 rounded-full text-xs font-medium transition-colors border flex items-center gap-1.5 ${
                                isSelected
                                  ? 'bg-dr7-gold/20 border-dr7-gold text-dr7-gold'
                                  : 'bg-theme-bg-tertiary border-theme-border text-theme-text-primary hover:border-dr7-gold'
                              }`}
                            >
                              <span className={`w-3.5 h-3.5 rounded border flex items-center justify-center text-[10px] ${
                                isSelected ? 'bg-dr7-gold border-dr7-gold text-white' : 'border-theme-text-muted'
                              }`}>
                                {isSelected && '✓'}
                              </span>
                              {extra.name}
                              {!hasPriceOptions && <span className="opacity-70">EUR {extra.price.toFixed(2)}</span>}
                            </button>
                            {/* Price option variants */}
                            {isSelected && hasPriceOptions && (
                              <div className="flex flex-wrap gap-1 ml-2">
                                {extra.price_options!.map((opt: { label: string; price: number }) => (
                                  <button
                                    key={opt.label}
                                    type="button"
                                    onClick={() => setEditExtraPriceOptions(prev => ({ ...prev, [extra.id]: opt }))}
                                    className={`px-2 py-0.5 text-[10px] rounded-full border transition-colors ${
                                      currentOption?.label === opt.label
                                        ? 'bg-dr7-gold text-white border-dr7-gold font-bold'
                                        : 'border-theme-border text-theme-text-secondary hover:border-dr7-gold'
                                    }`}
                                  >
                                    {opt.label} EUR {opt.price}
                                  </button>
                                ))}
                              </div>
                            )}
                            {/* Servizio a sedile: la quantita' e' il numero di
                                sedili scelti sulla pianta, non un +/-. */}
                            {isSelected && isSeatPricedService(extra.name, extra.price_unit) ? (
                              <button
                                type="button"
                                onClick={() => setSeatPicker({ extra, mode: 'edit' })}
                                className="ml-2 px-2.5 py-1 rounded-full border border-dr7-gold/50 bg-dr7-gold/10 text-dr7-gold text-[10px] font-semibold hover:bg-dr7-gold/20 transition-colors text-left"
                              >
                                {(editExtraSeats[extra.id]?.length || 0) > 0
                                  ? `${editExtraSeats[extra.id].length} sedili · ${seatListLabel(editExtraSeats[extra.id], ' · ')}`
                                  : 'Scegli i sedili'}
                              </button>
                            ) : isSelected && extra.price_unit ? (
                              <div className="flex items-center gap-2 ml-2">
                                <span className="text-[10px] text-theme-text-muted">{extra.price_unit}:</span>
                                <button type="button" onClick={() => setEditExtraQuantities(prev => ({ ...prev, [extra.id]: Math.max(1, (prev[extra.id] || 1) - 1) }))} className="w-6 h-6 rounded-full border border-theme-border text-theme-text-primary hover:border-dr7-gold flex items-center justify-center text-xs">-</button>
                                <span className="text-xs font-bold text-theme-text-primary w-5 text-center">{editExtraQuantities[extra.id] || 1}</span>
                                <button type="button" onClick={() => setEditExtraQuantities(prev => ({ ...prev, [extra.id]: Math.min(10, (prev[extra.id] || 1) + 1) }))} className="w-6 h-6 rounded-full border border-theme-border text-theme-text-primary hover:border-dr7-gold flex items-center justify-center text-xs">+</button>
                              </div>
                            ) : null}
                          </div>
                        )
                      })}
                  </div>
                </div>

                {/* Duration + Price summary */}
                <div className="p-3 bg-theme-bg-tertiary/50 rounded-lg flex justify-between items-center">
                  <span className="text-sm text-theme-text-muted">Durata: ~{getEditTotalDuration()} min</span>
                  <span className="text-lg font-bold text-dr7-gold">Totale: EUR {getEditTotal().toFixed(2)}</span>
                </div>

                {/* Manual price override */}
                <div>
                  <label className="block text-sm font-medium text-theme-text-secondary mb-2">Prezzo manuale (€) — lascia vuoto per usare il totale calcolato</label>
                  <MoneyInput
                    min="0"
                    placeholder={getEditTotal().toFixed(2)}
                    value={editingBooking.price_total !== Math.round(getEditTotal() * 100) ? (editingBooking.price_total / 100).toFixed(2) : ''}
                    onChange={(__v: string) => setEditingBooking({ ...editingBooking, price_total: __v ? Math.round(parseFloat(__v) * 100) : Math.round(getEditTotal() * 100) })}
                    className="w-full px-3 py-2 bg-theme-bg-tertiary border border-theme-border-light rounded text-theme-text-primary"
                  />
                </div>

                <div className="grid grid-cols-2 gap-4">
                  <div>
                    <label className="block text-sm font-medium text-theme-text-secondary mb-2">Data</label>
                    <EuropeanDateInput
                      value={(() => {
                        // Normalizza a YYYY-MM-DD in Rome TZ, così la data visibile
                        // coincide con quella nel messaggio al cliente (UTC midnight
                        // stantio non deve "scivolare" al giorno prima).
                        const raw = editingBooking.appointment_date || ''
                        if (!raw) return ''
                        // Se è già solo YYYY-MM-DD, usa così.
                        if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) return raw
                        try {
                          const d = new Date(raw)
                          if (!isNaN(d.getTime())) {
                            return d.toLocaleDateString('en-CA', { timeZone: 'Europe/Rome' })
                          }
                        } catch { /* blank */ }
                        return raw.slice(0, 10)
                      })()}
                      onChange={(__v: string) => setEditingBooking({ ...editingBooking, appointment_date: __v })}
                      className="w-full px-3 py-2 bg-theme-bg-tertiary border border-theme-border-light rounded text-theme-text-primary"
                    />
                  </div>
                  <div>
                    <label className="block text-sm font-medium text-theme-text-secondary mb-2">Ora</label>
                    <input
                      type="time" lang="it-IT"
                      value={(() => {
                        // Prefer appointment_time (TIME col "HH:MM:SS") sliced to HH:MM.
                        // Fallback: estrai HH:MM dall'appointment_date ISO (formattato in
                        // Europe/Rome, non UTC), così l'ora visibile coincide con quella
                        // che il cliente riceverà nel messaggio.
                        const raw = editingBooking.appointment_time || ''
                        if (raw) return raw.slice(0, 5)
                        if (editingBooking.appointment_date) {
                          try {
                            const d = new Date(editingBooking.appointment_date)
                            if (!isNaN(d.getTime())) {
                              return d.toLocaleTimeString('it-IT', {
                                hour: '2-digit', minute: '2-digit', hour12: false,
                                timeZone: 'Europe/Rome',
                              })
                            }
                          } catch { /* blank */ }
                        }
                        return ''
                      })()}
                      onChange={(e) => setEditingBooking({ ...editingBooking, appointment_time: e.target.value })}
                      className="w-full px-3 py-2 bg-theme-bg-tertiary border border-theme-border-light rounded text-theme-text-primary"
                    />
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-4">
                  <div>
                    <label className="block text-sm font-medium text-theme-text-secondary mb-2">Stato</label>
                    <select
                      value={editingBooking.status}
                      onChange={(e) => setEditingBooking({ ...editingBooking, status: e.target.value })}
                      className="w-full appearance-none px-4 py-3 pr-10 bg-theme-bg-tertiary border border-theme-border rounded-lg text-theme-text-primary focus:border-dr7-gold focus:outline-none bg-[url('data:image/svg+xml;charset=UTF-8,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20width%3D%2212%22%20height%3D%2212%22%20viewBox%3D%220%200%2012%2012%22%3E%3Cpath%20fill%3D%22%239ca3af%22%20d%3D%22M6%208L1%203h10z%22%2F%3E%3C%2Fsvg%3E')] bg-[length:12px] bg-[right_12px_center] bg-no-repeat"
                    >
                      <option value="pending">In Attesa</option>
                      <option value="confirmed">Confermata</option>
                      <option value="cancelled">Annullata</option>
                      <option value="completed">Completata</option>
                    </select>
                  </div>
                  <div>
                    <label className="block text-sm font-medium text-theme-text-secondary mb-2">Pagamento</label>
                    <select
                      value={editingBooking.payment_status}
                      onChange={(e) => setEditingBooking({ ...editingBooking, payment_status: e.target.value })}
                      className="w-full appearance-none px-4 py-3 pr-10 bg-theme-bg-tertiary border border-theme-border rounded-lg text-theme-text-primary focus:border-dr7-gold focus:outline-none bg-[url('data:image/svg+xml;charset=UTF-8,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20width%3D%2212%22%20height%3D%2212%22%20viewBox%3D%220%200%2012%2012%22%3E%3Cpath%20fill%3D%22%239ca3af%22%20d%3D%22M6%208L1%203h10z%22%2F%3E%3C%2Fsvg%3E')] bg-[length:12px] bg-[right_12px_center] bg-no-repeat"
                    >
                      <option value="pending">Da Saldare</option>
                      <option value="partial">Parziale (Da Saldare Resto)</option>
                      <option value="paid">Pagato</option>
                      <option value="completed">Completato</option>
                    </select>
                    {/* Partial payment: amount already paid + method for remainder */}
                    {editingBooking.payment_status === 'partial' && (
                      <div className="mt-2 space-y-2 p-3 bg-theme-bg-tertiary/50 rounded-lg border border-theme-border/30">
                        <div>
                          <label className="block text-xs font-medium text-theme-text-secondary mb-1">Importo già pagato (€)</label>
                          <MoneyInput
                            min="0"
                            value={(editingBooking.booking_details?.amountPaid || 0) / 100}
                            onChange={(__v: string) => setEditingBooking({
                              ...editingBooking,
                              booking_details: { ...(editingBooking.booking_details || {}), amountPaid: Math.round(parseFloat(__v || '0') * 100) }
                            })}
                            placeholder="0.00"
                            className="w-full px-3 py-2 bg-theme-bg-tertiary border border-theme-border-light rounded text-theme-text-primary text-sm"
                          />
                          <p className="text-xs text-dr7-gold mt-1 font-semibold">
                            Rimanente: EUR {(((editingBooking.price_total || 0) - (editingBooking.booking_details?.amountPaid || 0)) / 100).toFixed(2)}
                          </p>
                        </div>
                        {/* 2026-08-17: rimosso "Metodo gia' pagato". In modifica
                            interessa QUANTO e' gia' stato incassato, non con
                            quale mezzo: il dato non veniva letto da nessuna
                            parte (ne' report, ne' fattura, ne' messaggi) ed era
                            solo un campo in piu' da compilare. */}
                        <div>
                          <label className="block text-xs font-medium text-theme-text-secondary mb-1">Metodo per il resto</label>
                          <select
                            value={editingBooking.booking_details?.remainderMethod || ''}
                            onChange={(e) => {
                              setEditingBooking({ ...editingBooking, booking_details: { ...(editingBooking.booking_details || {}), remainderMethod: e.target.value }, payment_method: e.target.value })
                              // 17/09/2026 (direzione): Credit Wallet -> autorizzazione del cliente subito.
                              if (isCreditWallet(e.target.value)) {
                                autWallet.chiediSeWallet(e.target.value, {
                                  cliente: { userId: editingBooking.user_id || null, email: editingBooking.customer_email || null, customerId: editingBooking.booking_details?.customer?.customerId || null },
                                  customerName: editingBooking.customer_name,
                                  totaleEur: (editingBooking.price_total || 0) / 100,
                                  bookingId: editingBooking.id,
                                  bookingDetails: editingBooking.booking_details,
                                })
                              }
                            }}
                            className="w-full appearance-none px-3 py-2 pr-8 bg-theme-bg-tertiary border border-theme-border rounded-lg text-theme-text-primary text-sm focus:border-dr7-gold focus:outline-none bg-[url('data:image/svg+xml;charset=UTF-8,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20width%3D%2212%22%20height%3D%2212%22%20viewBox%3D%220%200%2012%2012%22%3E%3Cpath%20fill%3D%22%239ca3af%22%20d%3D%22M6%208L1%203h10z%22%2F%3E%3C%2Fsvg%3E')] bg-[length:12px] bg-[right_12px_center] bg-no-repeat"
                          >
                            <option value="">-- Seleziona --</option>
                            {paymentMethods.map(pm => (
                              <option key={pm.key} value={pm.label}>{pm.label}</option>
                            ))}
                          </select>
                        </div>
                      </div>
                    )}
                    {/* Payment method selector — always visible */}
                    <div className="mt-2">
                      <label className="block text-xs font-medium text-theme-text-secondary mb-1">Metodo di pagamento</label>
                      <select
                        value={editingBooking.payment_method || ''}
                        onChange={(e) => {
                          setEditingBooking({ ...editingBooking, payment_method: e.target.value })
                              // 17/09/2026 (direzione): Credit Wallet -> autorizzazione del cliente subito.
                              if (isCreditWallet(e.target.value)) {
                                autWallet.chiediSeWallet(e.target.value, {
                                  cliente: { userId: editingBooking.user_id || null, email: editingBooking.customer_email || null, customerId: editingBooking.booking_details?.customer?.customerId || null },
                                  customerName: editingBooking.customer_name,
                                  totaleEur: (editingBooking.price_total || 0) / 100,
                                  bookingId: editingBooking.id,
                                  bookingDetails: editingBooking.booking_details,
                                })
                              }
                        }}
                        className="w-full appearance-none px-3 py-2 pr-8 bg-theme-bg-tertiary border border-theme-border rounded-lg text-theme-text-primary text-sm focus:border-dr7-gold focus:outline-none bg-[url('data:image/svg+xml;charset=UTF-8,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20width%3D%2212%22%20height%3D%2212%22%20viewBox%3D%220%200%2012%2012%22%3E%3Cpath%20fill%3D%22%239ca3af%22%20d%3D%22M6%208L1%203h10z%22%2F%3E%3C%2Fsvg%3E')] bg-[length:12px] bg-[right_12px_center] bg-no-repeat"
                      >
                        <option value="">-- Seleziona metodo --</option>
                        {paymentMethods.map(pm => (
                          <option key={pm.key} value={pm.label}>{pm.label}</option>
                        ))}
                        {editingBooking.payment_method && !paymentMethods.some(pm => pm.label === editingBooking.payment_method) && (
                          <option value={editingBooking.payment_method}>{editingBooking.payment_method}</option>
                        )}
                      </select>
                    </div>
                  </div>
                </div>

                {/* 2026-06-04: Conferma Prenotazione anche in MODIFICA — stessa
                    UX del create form. Quando il lavaggio è "Da Saldare", ticca
                    per confermarlo: NON scade dopo 1h e in calendario appare in
                    rosso col nome cliente invece di "Da Saldare". */}
                {editingBooking.payment_status !== 'paid' && editingBooking.payment_status !== 'completed' && editingBooking.payment_status !== 'succeeded' && (
                  <div className={`flex items-start gap-2 p-3 rounded-lg border ${editingBooking.booking_details?.manually_confirmed ? 'border-red-500 bg-red-900/10' : 'border-theme-border'}`}>
                    <input
                      type="checkbox"
                      id="carwash_edit_confirm_booking"
                      checked={editingBooking.booking_details?.manually_confirmed === true}
                      onChange={(e) => setEditingBooking({
                        ...editingBooking,
                        booking_details: {
                          ...(editingBooking.booking_details || {}),
                          manually_confirmed: e.target.checked,
                          ...(e.target.checked ? { manually_confirmed_at: new Date().toISOString() } : {}),
                        },
                      })}
                      className="w-4 h-4 mt-0.5 text-red-600 bg-theme-bg-tertiary border-theme-border-light rounded focus:ring-red-500"
                    />
                    <label htmlFor="carwash_edit_confirm_booking" className="text-sm text-theme-text-secondary cursor-pointer">
                      <span className="font-semibold text-red-400">Conferma Prenotazione</span>
                      <span className="block text-xs text-theme-text-muted mt-0.5">La prenotazione NON scadr&agrave; dopo 1h. In calendario apparir&agrave; in rosso con il nome del cliente invece di &quot;Da Saldare&quot;.</span>
                    </label>
                  </div>
                )}

                {/* Notes */}
                <div>
                  <label className="block text-sm font-medium text-theme-text-secondary mb-2">Note</label>
                  <textarea
                    value={editingBooking.booking_details?.notes || ''}
                    onChange={(e) => setEditingBooking({
                      ...editingBooking,
                      booking_details: { ...(editingBooking.booking_details || {}), notes: e.target.value }
                    })}
                    rows={3}
                    placeholder="Note aggiuntive (es. TRATTAMENTO AZOTO IN OMAGGIO)"
                    className="w-full px-3 py-2 bg-theme-bg-tertiary border border-theme-border-light rounded text-theme-text-primary text-sm resize-y"
                  />
                </div>
              </div>

              <div className="p-6 border-t border-theme-border flex gap-3">
                <button
                  onClick={async () => {
                    if (savingEditRef.current) return
                    savingEditRef.current = true
                    setSavingEdit(true)
                    try {
                    // OTP gate — modificare un lavaggio/meccanica già paid o
                    // confirmed richiede OTP della direzione (Valerio + Ilenia
                    // bypassano server-side). Se è già stato approvato per la
                    // sessione, hasOverride passa subito.
                    {
                      const PAID = ['paid', 'completed', 'succeeded']
                      const CONFIRMED = ['confirmed', 'confermata', 'active', 'in_corso']
                      const isPaid = PAID.includes((editingBooking?.payment_status || '').toLowerCase())
                      const isConfirmed = CONFIRMED.includes((editingBooking?.status || '').toLowerCase())
                      // Bypass per i veicoli TEST: l'operatore QA non deve
                      // ricevere OTP per modifiche di prenotazioni di test.
                      const isTest = isTestBooking(editingBooking)
                      if (!isTest && (isPaid || isConfirmed) && !override.hasOverride('paid_wash_modify')) {
                        override.requestOverride(
                          'paid_wash_modify',
                          'Modifica o spostamento di un lavaggio/meccanica pagato o confermato: serve OTP della direzione.',
                          `wash_edit_${editingBooking?.id}`,
                        )
                        return
                      }
                    }
                    // 2026-06-03: OTP auto-di-cortesia anche in MODIFICA. Se
                    // l'admin imposta una durata Prime Courtesy Drive superiore
                    // al lavaggio (arrotondato all'ora), serve l'OTP direzionale.
                    {
                      const editCourtesyExtra = editExtras.find(e => PRIME_COURTESY_RE.test(e.name))
                      if (editCourtesyExtra && !isTestBooking(editingBooking)
                          && !override.hasOverride('cortesia_durata_extra')) {
                        const optLbl = (editExtraPriceOptions[editCourtesyExtra.id]?.label || '').toLowerCase()
                        const chosenMin = (() => {
                          const h = optLbl.match(/(\d+(?:[.,]\d+)?)\s*h/)
                          if (h) return Math.round(parseFloat(h[1].replace(',', '.')) * 60)
                          const m = optLbl.match(/(\d+)\s*min/)
                          return m ? parseInt(m[1]) : 60
                        })()
                        const editTotal = getEditTotalDuration()
                        const editWashOnly = Math.max(0, editTotal - chosenMin)
                        const editAutoMin = Math.max(1, Math.ceil(editWashOnly / 60)) * 60
                        if (chosenMin > editAutoMin) {
                          override.requestOverride(
                            'cortesia_durata_extra',
                            `Auto di cortesia di ${Math.round(chosenMin / 60 * 10) / 10}h su un lavaggio di ${Math.round(editWashOnly / 60 * 10) / 10}h. Durata superiore al lavaggio: richiede autorizzazione direzionale.`,
                            `wash_edit_${editingBooking?.id}`,
                          )
                          return
                        }
                      }
                    }
                    try {
                      // Rebuild cart items from edit selections (with price options + quantities)
                      // eslint-disable-next-line @typescript-eslint/no-explicit-any
                      const editCartItems: any[] = []
                      if (editService) {
                        editCartItems.push({
                          serviceId: editService.id,
                          serviceName: editService.name,
                          quantity: 1,
                          price: editService.price,
                          option: null,
                          subtotal: editService.price
                        })
                      }
                      for (const extra of editExtras) {
                        const ep = editExtraPriceOptions[extra.id]
                        const qty = editExtraQuantities[extra.id] || 1
                        const unitPrice = ep?.price ?? extra.price
                        const seats = normalizeSeats(editExtraSeats[extra.id])
                        editCartItems.push({
                          serviceId: extra.id,
                          serviceName: extra.name,
                          quantity: qty,
                          price: unitPrice,
                          option: ep?.label || null,
                          subtotal: unitPrice * qty,
                          ...(seats.length ? { seats } : {})
                        })
                      }

                      const updatedServiceName = editService ? buildEditServiceNames() : editingBooking.service_name
                      // BUG FIX 2026-05-18: rispetta l'override manuale del prezzo
                      // anche quando l'admin ha modificato i servizi. Prima
                      // editService=true riscriveva price_total col calcolato,
                      // buttando via lo 0€ che l'admin aveva appena digitato.
                      // Adesso: se il valore in state differisce dal calcolato
                      // (= override manuale presente), lo manteniamo SEMPRE.
                      const _calculatedPrice = Math.round(getEditTotal() * 100)
                      const _hasManualOverride = editingBooking.price_total !== _calculatedPrice
                      const updatedPrice = _hasManualOverride
                        ? editingBooking.price_total
                        : (editService ? _calculatedPrice : editingBooking.price_total)
                      const updatedDuration = editService ? getEditTotalDuration() : (editingBooking.booking_details?.totalDuration || 0)

                      // 05/11/2026: il cliente scelto col LeadPicker finiva solo nello
                      // stato del modale (bookings non ha customer_id) e la modifica
                      // non lo salvava: la prenotazione restava senza id e i punti
                      // lavaggio non arrivavano. Si scrive in customer.customerId,
                      // stessa chiave del percorso di creazione.
                      const _clienteSceltoId = editingBooking.customer_id || ''
                      const updatedDetails = {
                        ...(editingBooking.booking_details || {}),
                        cartItems: editService ? editCartItems : leggiServiziPrenotati(editingBooking.booking_details),
                        totalDuration: updatedDuration,
                        ...(_clienteSceltoId ? {
                          customer: { ...(editingBooking.booking_details?.customer || {}), customerId: _clienteSceltoId },
                        } : {}),
                      }

                      // If payment method changed away from Nexi Pay by Link, confirm the booking
                      // so the auto-cancel cron doesn't cancel it.
                      // 2026-06-04: anche se l'admin ticca "Conferma Prenotazione"
                      // (manually_confirmed), forziamo lo stato a 'confirmed'.
                      const finalStatus = (editingBooking.booking_details?.manually_confirmed === true
                        || (!isNexiPayByLink(editingBooking.payment_method) && editingBooking.status === 'pending'))
                        ? 'confirmed'
                        : editingBooking.status

                      // Rebuild appointment_date as a FULL ISO timestamp from the edited
                      // date + time (Rome local → UTC). Prima: il date input settava solo
                      // "YYYY-MM-DD" → Supabase lo parsava come mezzanotte UTC → in Rome
                      // mostrava 02:00 (DST). Ora combiniamo date+time correttamente.
                      //
                      // Se l'admin apre il modale e salva senza toccare i campi, la data
                      // può essere YYYY-MM-DD o un ISO completo, e l'ora può essere:
                      //   - "HH:MM" (dal form)
                      //   - "HH:MM:SS" (dalla colonna TIME di PG)
                      //   - vuota/null → fallback: estrai ora dall'ISO appointment_date in Rome
                      let _dateStr = (editingBooking.appointment_date || '').trim()
                      if (/^\d{4}-\d{2}-\d{2}T/.test(_dateStr)) {
                        // Se l'ISO ha un timestamp, normalizza la data a Rome TZ per non
                        // "scivolare" al giorno prima/dopo per via del fuso orario.
                        try {
                          const _tmp = new Date(_dateStr)
                          if (!isNaN(_tmp.getTime())) {
                            _dateStr = _tmp.toLocaleDateString('en-CA', { timeZone: 'Europe/Rome' })
                          } else {
                            _dateStr = _dateStr.slice(0, 10)
                          }
                        } catch { _dateStr = _dateStr.slice(0, 10) }
                      } else {
                        _dateStr = _dateStr.slice(0, 10)
                      }

                      let _timeStr = (editingBooking.appointment_time || '').trim()
                      if (!_timeStr && editingBooking.appointment_date) {
                        try {
                          const _t = new Date(editingBooking.appointment_date)
                          if (!isNaN(_t.getTime())) {
                            _timeStr = _t.toLocaleTimeString('it-IT', {
                              hour: '2-digit', minute: '2-digit', hour12: false,
                              timeZone: 'Europe/Rome',
                            })
                          }
                        } catch { /* leave empty */ }
                      }
                      if (!_timeStr) _timeStr = '00:00'

                      // Stessa correzione del create-path: interpreta date+time
                      // come Europe/Rome esplicitamente. Senza, il save sfalsava
                      // l'ora di N ore quando il browser admin non era in Rome TZ.
                      const _apptIso = _dateStr ? combineRomeDateTimeToISO(_dateStr, _timeStr) : null

                      // 17/09/2026 (direzione): col Credit Wallet serve il codice del
                      // cliente. Annullato il popup, la modifica non si salva.
                      const esitoWalletModifica = isTestBooking(editingBooking) ? false : await autWallet.chiediSeWallet(editingBooking.payment_method, {
                        cliente: { userId: editingBooking.user_id || null, email: editingBooking.customer_email || null, customerId: editingBooking.booking_details?.customer?.customerId || null },
                        customerName: editingBooking.customer_name,
                        totaleEur: (updatedPrice || 0) / 100,
                        bookingId: editingBooking.id,
                        bookingDetails: editingBooking.booking_details,
                      })
                      if (esitoWalletModifica === null) return

                      const { error } = await supabase
                        .from('bookings')
                        .update({
                          customer_name: editingBooking.customer_name,
                          customer_email: editingBooking.customer_email,
                          customer_phone: editingBooking.customer_phone,
                          service_name: updatedServiceName,
                          appointment_date: _apptIso || editingBooking.appointment_date,
                          appointment_time: editingBooking.appointment_time,
                          pickup_date: _apptIso || editingBooking.appointment_date,
                          dropoff_date: _apptIso || editingBooking.appointment_date,
                          price_total: updatedPrice,
                          status: finalStatus,
                          payment_status: editingBooking.payment_status,
                          payment_method: editingBooking.payment_method || null,
                          booking_details: { ...updatedDetails, ...autWallet.perBookingDetails(esitoWalletModifica) },
                        })
                        .eq('id', editingBooking.id)

                      if (error) throw error

                      // ─── Supercar Experience cascade on edit ──────────
                      // If this carwash booking has an associated supercar
                      // shadow rental, sync its window to the new
                      // appointment date/time. Duration stays the one chosen
                      // at create-time (stored in supercar_experience.duration_minutes).
                      try {
                        const exp = (editingBooking.booking_details as { supercar_experience?: { shadow_booking_id?: string | null; duration_minutes?: number; vehicle_id?: string } } | undefined)?.supercar_experience
                        const shadowId = exp?.shadow_booking_id
                          || await findSupercarShadowBookingId(editingBooking.id, editingBooking.booking_details)
                        if (shadowId && _apptIso && exp?.duration_minutes) {
                          const start = new Date(_apptIso)
                          const end = new Date(start.getTime() + exp.duration_minutes * 60_000)
                          await supabase.from('bookings').update({
                            pickup_date: start.toISOString(),
                            dropoff_date: end.toISOString(),
                            customer_name: editingBooking.customer_name,
                            customer_email: editingBooking.customer_email,
                            customer_phone: editingBooking.customer_phone,
                            // Mirror cancelled state from parent so the
                            // supercar frees up if the carwash is annulled.
                            status: editingBooking.status === 'cancelled' || editingBooking.status === 'annullata'
                              ? 'cancelled'
                              : 'confirmed',
                          }).eq('id', shadowId)
                          logger.log('[Supercar Experience] Cascaded edit to shadow', shadowId, start.toISOString(), '→', end.toISOString())
                        }
                      } catch (cascadeErr) {
                        console.error('[Supercar Experience] cascade-edit failed:', cascadeErr)
                      }

                      // ─── Auto di Cortesia cascade on edit ─────────────
                      // 2026-06-04: sincronizza la finestra del blocco cortesia
                      // alla nuova data/ora del lavaggio (durata invariata) e
                      // rispecchia lo stato annullato.
                      try {
                        const cd = (editingBooking.booking_details as { courtesy_drive?: { shadow_booking_id?: string | null; duration_minutes?: number; window_start?: string } } | undefined)?.courtesy_drive
                        const cShadowId = cd?.shadow_booking_id
                        if (cShadowId && _apptIso && cd?.duration_minutes) {
                          // 23/11/2026: l'auto di cortesia puo' partire DOPO il
                          // lavaggio (era ancora fuori). Spostando il lavaggio si
                          // conserva quello scarto invece di riportarla all'ora
                          // del lavaggio, dove l'auto non e' libera.
                          const origAppt = bookings.find(b => b.id === editingBooking.id)?.appointment_date
                          const scarto = cd.window_start && origAppt
                            ? Math.max(0, new Date(cd.window_start).getTime() - new Date(origAppt).getTime())
                            : 0
                          const start = new Date(new Date(_apptIso).getTime() + (Number.isFinite(scarto) ? scarto : 0))
                          const end = new Date(start.getTime() + cd.duration_minutes * 60_000)
                          await supabase.from('bookings').update({
                            pickup_date: start.toISOString(),
                            dropoff_date: end.toISOString(),
                            customer_name: editingBooking.customer_name,
                            customer_email: editingBooking.customer_email,
                            customer_phone: editingBooking.customer_phone,
                            status: editingBooking.status === 'cancelled' || editingBooking.status === 'annullata'
                              ? 'cancelled'
                              : 'confirmed',
                          }).eq('id', cShadowId)
                          logger.log('[Auto Cortesia] Cascaded edit to shadow', cShadowId)
                          // La finestra salvata sul lavaggio segue il blocco:
                          // serve allo scarto della prossima modifica.
                          const { data: pRow } = await supabase.from('bookings').select('booking_details').eq('id', editingBooking.id).maybeSingle()
                          const pDet = (pRow?.booking_details || {}) as Record<string, unknown>
                          const pCd = pDet.courtesy_drive as Record<string, unknown> | undefined
                          if (pCd) {
                            await supabase.from('bookings').update({
                              booking_details: { ...pDet, courtesy_drive: { ...pCd, window_start: start.toISOString(), window_end: end.toISOString() } },
                            }).eq('id', editingBooking.id)
                          }
                        }
                      } catch (cascadeErr) {
                        console.error('[Auto Cortesia] cascade-edit failed:', cascadeErr)
                      }

                      // ─── Pagamento → blocchi shadow (cortesia + supercar) ──
                      // 2026-06-04: quando l'admin segna pagato (o cambia metodo)
                      // il lavaggio, TUTTI i blocchi collegati rispecchiano stato
                      // e metodo reali. Metodo SEMPRE dalla fonte unica (form),
                      // mai voci fittizie. Un'unica update per parent id.
                      try {
                        const editPaid = ['paid', 'completed', 'succeeded'].includes((editingBooking.payment_status || '').toLowerCase())
                        await supabase.from('bookings').update({
                          payment_status: editPaid ? 'paid' : 'pending',
                          payment_method: editingBooking.payment_method || null,
                        }).contains('booking_details', { parent_carwash_booking_id: editingBooking.id })
                      } catch (payErr) {
                        console.error('[Prime Wash] shadow payment cascade failed:', payErr)
                      }

                      // Auto-generate fattura if payment changed to paid.
                      // Skip = method ha auto_invoice=false in Centralina
                      // Pro > Fiscale (admin-managed, niente liste hardcoded).
                      // 2026-08: gate auto-fattura per metodo = solo server (Centralina).
                      if (editingBooking.payment_status === 'paid' || editingBooking.payment_status === 'completed' || editingBooking.payment_status === 'succeeded') {
                        try {
                          // Check if fattura already exists for this booking
                          const { data: existingFattura } = await supabase
                            .from('fatture')
                            .select('id')
                            .eq('booking_id', editingBooking.id)
                            .maybeSingle()

                          if (!existingFattura) {
                            logger.log('[Auto-Gen] Generating fattura for paid car wash:', editingBooking.id)
                            const invoiceRes = await authFetch('/.netlify/functions/generate-invoice-from-booking', {
                              method: 'POST',
                              headers: { 'Content-Type': 'application/json' },
                              body: JSON.stringify({ bookingId: editingBooking.id, includeIVA: true })
                            })
                            if (invoiceRes.ok) {
                              logger.log('[Auto-Gen] ✅ Fattura generated')
                            } else {
                              const errData = await invoiceRes.json()
                              const errMsg = errData.message || errData.error || 'Errore sconosciuto'
                              logger.warn('[Auto-Gen] ⚠️ Fattura failed:', errMsg)
                              // Open customer edit modal if missing data
                              if (errMsg.includes('obbligatorio') || errMsg.includes('incomplete') || errMsg.includes('missing')) {
                                toast.error(`Dati cliente incompleti per la fattura: ${errMsg}`, { duration: 8000 })
                                let custId = editingBooking.customer_id || editingBooking.booking_details?.customer?.customerId || editingBooking.user_id
                                if (!custId && editingBooking.customer_name) {
                                  const match = customers.find(c =>
                                    (c.email && editingBooking.customer_email && c.email === editingBooking.customer_email) ||
                                    ((c.full_name || '').toLowerCase() === editingBooking.customer_name.toLowerCase())
                                  )
                                  if (match) custId = match.id
                                }
                                if (custId) openEditCustomer(custId)
                              } else {
                                toast.error(`Fattura non generata: ${errMsg}`, { duration: 8000 })
                              }
                            }
                          }
                        } catch (invoiceError) {
                          console.error('[Auto-Gen] ⚠️ Failed to generate fattura:', invoiceError)
                        }
                      }

                      // ── Modifica: link di pagamento per quello che resta ──
                      // 2026-08-17 (segnalazione direzione): alzando il prezzo
                      // di un lavaggio in modifica NON partiva alcun link — il
                      // link esisteva solo alla CREAZIONE. Il cliente doveva la
                      // differenza e non riceveva niente.
                      // Gia' incassato = importo digitato in "Importo gia'
                      // pagato"; se assente, il totale ORIGINALE quando la
                      // prenotazione risultava gia' pagata (altrimenti si
                      // richiederebbe di nuovo tutto). Stessa regola del
                      // Noleggio. Il link parte solo con metodo Pay by Link:
                      // su contanti o bonifico il cliente non deve ricevere
                      // nessun link.
                      try {
                        const originale = bookings.find(b => b.id === editingBooking.id)
                        const origStato = (originale?.payment_status || '').toLowerCase()
                        const origEraPagato = ['paid', 'completed', 'succeeded'].includes(origStato)
                        const digitatoCents = Number(updatedDetails.amountPaid) || 0
                        const origBdPaidCents = Number(originale?.booking_details?.amountPaid) || 0
                        const origTotalCents = originale?.price_total || 0
                        const giaIncassatoCents = digitatoCents > 0
                          ? digitatoCents
                          : (origBdPaidCents > 0 ? origBdPaidCents : (origEraPagato ? origTotalCents : 0))
                        const dovutoCents = updatedPrice - giaIncassatoCents

                        if (dovutoCents > 0 && isNexiPayByLink(editingBooking.payment_method)) {
                          logger.log('[Prime Wash][EditDiffLink] dovuto €' + (dovutoCents / 100).toFixed(2), { updatedPrice, giaIncassatoCents })
                          // Riuso di handleResendPaymentLink: calcola il residuo
                          // da price_total - amountPaid, marca il link come
                          // saldo (booking_topup) e manda il WhatsApp col
                          // template corretto. Gli passiamo i valori aggiornati.
                          await handleResendPaymentLink({
                            ...editingBooking,
                            price_total: updatedPrice,
                            booking_details: { ...updatedDetails, ...autWallet.perBookingDetails(esitoWalletModifica), amountPaid: giaIncassatoCents },
                          })
                        } else if (dovutoCents > 0 && editingBooking.payment_method) {
                          toast(`Restano EUR ${(dovutoCents / 100).toFixed(2)} da incassare (metodo: ${editingBooking.payment_method}). Nessun link inviato.`, { duration: 6000, icon: 'i' })
                        }
                      } catch (linkErr) {
                        console.error('[Prime Wash] Link differenza fallito:', linkErr)
                      }

                      // DR7 Privilege — fire on paid (edit-modal path). Gated
                      // STRICTLY on payment_status in paid/completed/succeeded;
                      // a booking that's only "confirmed" but not paid must NOT
                      // receive the discount code. Idempotente via
                      // dr7_privilege_sent_at, niente doppio invio.
                      const editIsPaid = editingBooking.payment_status === 'paid'
                        || editingBooking.payment_status === 'completed'
                        || editingBooking.payment_status === 'succeeded'
                      if (editIsPaid && editingBooking.id) {
                        authFetch('/.netlify/functions/trigger-dr7-privilege', {
                          method: 'POST',
                          headers: { 'Content-Type': 'application/json' },
                          body: JSON.stringify({ bookingId: editingBooking.id, kind: 'lavaggio' }),
                        }).catch(() => { /* non-blocking */ })
                      }

                      // Send WhatsApp modification notification AL CLIENTE (non all'admin).
                      // Senza customPhone il sender cadeva su NOTIFICATION_PHONE env (admin).
                      // Skip se il cliente non ha un telefono registrato.
                      const _customerPhoneForNotify = editingBooking.customer_phone
                        || editingBooking.booking_details?.customer?.phone
                        || ''
                      if (_customerPhoneForNotify) {
                        try {
                          await fetch('/.netlify/functions/send-whatsapp-notification', {
                            method: 'POST',
                            headers: { 'Content-Type': 'application/json' },
                            body: JSON.stringify({
                              customPhone: _customerPhoneForNotify,
                              isCustomerMessage: true,
                              booking: {
                                id: editingBooking.id,
                                service_type: 'car_wash',
                                isEdit: true,
                                service_name: updatedServiceName,
                                customer_name: editingBooking.customer_name,
                                customer_email: editingBooking.customer_email,
                                customer_phone: _customerPhoneForNotify,
                                appointment_date: _apptIso || editingBooking.appointment_date,
                                pickup_date: _apptIso || editingBooking.appointment_date,
                                dropoff_date: _apptIso || editingBooking.appointment_date,
                                vehicle_plate: editingBooking.vehicle_plate || editingBooking.booking_details?.vehicle?.plate || '',
                                price_total: updatedPrice,
                                payment_status: editingBooking.payment_status,
                                booking_details: {
                                  ...(editingBooking.booking_details || {}),
                                  serviceName: updatedServiceName,
                                  amountPaid: updatedDetails.amountPaid || 0,
                                  notes: updatedDetails.notes || ''
                                }
                              }
                            })
                          })
                        } catch (whatsappError) {
                          console.error('WhatsApp notification failed:', whatsappError)
                        }
                      } else {
                        console.warn('[CarWash Edit] Skip invio modifica: cliente senza telefono')
                      }

                      toast.success('Prenotazione aggiornata')
                      setEditingBooking(null)
                      loadData()
                    } catch (error) {
                      console.error('Failed to update booking:', error)
                      toast.error('Errore durante l\'aggiornamento')
                    }
                    } finally {
                      savingEditRef.current = false
                      setSavingEdit(false)
                    }
                  }}
                  disabled={savingEdit}
                  className="flex-1 bg-dr7-gold hover:bg-dr7-gold/90 text-white px-6 py-3 rounded-full font-medium transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
                >
                  {savingEdit ? 'Salvataggio…' : 'Salva Modifiche'}
                </button>
                <button
                  onClick={() => setEditingBooking(null)}
                  className="px-6 py-3 bg-theme-bg-tertiary hover:bg-theme-bg-hover text-theme-text-primary rounded font-medium transition-colors"
                >
                  Annulla
                </button>
              </div>
            </div>
          </div>
        )
      }



      {/* Foreign plate (Targa Estera) — URBAN/MAXI choice with OTP */}
      {showForeignPlateModal && (
        <div className="fixed inset-0 z-40 flex items-center justify-center bg-black/60 px-4">
          <div className="bg-theme-bg-secondary border border-theme-border rounded-xl p-6 max-w-md w-full shadow-xl">
            <h3 className="text-lg font-semibold text-theme-text-primary mb-1">
              Targa Estera
            </h3>
            <p className="text-sm text-theme-text-secondary mb-4">
              Seleziona la categoria del veicolo. Per procedere e' richiesta autorizzazione tramite OTP.
            </p>
            <div className="flex gap-2 mb-4">
              <button
                type="button"
                onClick={() => {
                  setPendingForeignCategory('urban')
                  override.requestOverride(
                    'foreign_plate_carwash',
                    `Targa estera ${vehiclePlate || '(non inserita)'} - categoria URBAN selezionata manualmente. Autorizzazione necessaria per procedere.`,
                  )
                }}
                className="flex-1 px-4 py-3 rounded-lg text-sm font-bold bg-blue-600 text-white hover:bg-blue-700 transition-colors"
              >
                URBAN
              </button>
              <button
                type="button"
                onClick={() => {
                  setPendingForeignCategory('maxi')
                  override.requestOverride(
                    'foreign_plate_carwash',
                    `Targa estera ${vehiclePlate || '(non inserita)'} - categoria MAXI selezionata manualmente. Autorizzazione necessaria per procedere.`,
                  )
                }}
                className="flex-1 px-4 py-3 rounded-lg text-sm font-bold bg-orange-600 text-white hover:bg-orange-700 transition-colors"
              >
                MAXI
              </button>
            </div>
            <div className="flex justify-end">
              <button
                type="button"
                onClick={() => {
                  setShowForeignPlateModal(false)
                  setPendingForeignCategory(null)
                }}
                className="px-4 py-2 text-theme-text-muted hover:text-theme-text-primary transition-colors text-sm"
              >
                Annulla
              </button>
            </div>
          </div>
        </div>
      )}

      {/* OTP Modal for manual category */}
      {autWallet.modale}
      <LimitationOverrideModal
        isOpen={override.limitationState.isOpen}
        limitationCode={override.limitationState.limitationCode}
        limitationMessage={override.limitationState.limitationMessage}
        actionContext={override.limitationState.actionContext}
        details={otpDetails}
        draftSessionId={override.draftSessionId}
        flowType={override.flowType}
        onClose={override.closeLimitation}
        onCancel={() => {
          // X = chiudi popup senza salvare. Pulisci tutti i pending ref
          // così l'operatore può ri-cliccare Salva (o Modifica) e il gate
          // si ri-arma da zero, senza riprodurre azioni dalla sessione
          // cancellata.
          pendingCreateBookingRef.current = null
          pendingEditBookingRef.current = null
          pendingCortesiaResumeRef.current = false
          setPendingForeignCategory(null)
          override.cancelLimitation()
        }}
        onOverrideApproved={override.handleOverrideApproved}
      />

      {/* Pianta dei sedili — servizi Prime Wash venduti a sedile. Una sola
          per tutte e due le modali: cambia solo dove finiscono le sigle. */}
      {seatPicker && (
        <SeatPlanPicker
          serviceName={seatPicker.extra.name}
          unitPrice={
            (seatPicker.mode === 'new' ? extraPriceOptions : editExtraPriceOptions)[seatPicker.extra.id]?.price
            ?? seatPicker.extra.price
          }
          initialSeats={(seatPicker.mode === 'new' ? extraSeats : editExtraSeats)[seatPicker.extra.id] || []}
          onClose={() => setSeatPicker(null)}
          onConfirm={(seats) => {
            const extra = seatPicker.extra
            // La quantita' segue sempre i sedili scelti: totale, durata e
            // riepiloghi leggono ancora extraQuantities e non devono sapere
            // che dietro c'e' una pianta.
            if (seatPicker.mode === 'new') {
              setSelectedExtras(prev => prev.some(e => e.id === extra.id) ? prev : [...prev, extra])
              setExtraSeats(prev => ({ ...prev, [extra.id]: seats }))
              setExtraQuantities(prev => ({ ...prev, [extra.id]: seats.length }))
            } else {
              setEditExtras(prev => prev.some(e => e.id === extra.id) ? prev : [...prev, extra])
              setEditExtraSeats(prev => ({ ...prev, [extra.id]: seats }))
              setEditExtraQuantities(prev => ({ ...prev, [extra.id]: seats.length }))
            }
            setSeatPicker(null)
          }}
        />
      )}

      {/* Scheda di dettaglio della prenotazione — si apre cliccando una riga
          della lista. E' lo stesso componente del Calendario Lavaggio, che
          finora era l'unico punto da cui la si poteva aprire. */}
      {(() => {
        const dettaglio = dettaglioBookingId
          ? bookings.find(b => b.id === dettaglioBookingId)
          : null
        if (!dettaglio) return null
        return (
          <CarWashBookingDetailModal
            booking={dettaglio}
            onClose={() => setDettaglioBookingId(null)}
            onEdit={() => {
              setDettaglioBookingId(null)
              openEditBooking(dettaglio)
            }}
            onPronta={() => handleAutoPronta(dettaglio)}
            prontaGiaInviata={isAutoProntaSent(dettaglio)}
            prontaInCorso={autoProntaSending.has(dettaglio.id)}
            mostraPronta={dettaglio.customer_name !== 'Lavaggio Rientro'}
          />
        )
      })()}
    </div >
  )
}
