import { useState, useEffect, useMemo, useRef, useCallback } from 'react'
import { testoCauzione } from '../../../utils/cauzioneVeicolo'
import { useStatoTab, statoPronto } from '../../../utils/statoTab'
import { ScheletroPagina, ScheletroTesto } from '../../../components/Scheletro'
import toast from 'react-hot-toast'
import { getSpecialPricing, calculateSpecialPrice } from '../../../utils/specialPricing'
import { fetchAllRows } from '../../../utils/fetchAllRows'
import { loadCached } from '../../../utils/dataCache'
import { customerDisplayName } from '../../../utils/customerName'
import { risolviTelefonoCliente } from '../../../utils/telefonoCliente'
import { isWithinOfficeHoursForDate, getOfficeMinuteRangesForDate } from '../../../utils/noleggioHours'
import { supabase } from '../../../supabaseClient'
import { usePaymentMethods } from '../../../hooks/usePaymentMethods'
import { TERRITORIO_BASE, TERRITORIO_CONFIG_KEY, VEDERE_QUADRO, normalizzaTerritorio, quadroContratto, territorioContratto, territorioPrenotazione, testoTerritorio, type Territorio } from '../../../utils/condizioniConsegna'
import TerritorioCampo from './TerritorioCampo'
import { decidiAzioneContratto, richiedeNuovaFirma, type ContrattoAzione } from '../../../utils/contrattoModifiche'
import { businessRowForServiceType } from '../../../utils/businessConfigClient'
import {
  meteoBusinessOfServiceType, loadMeteoConfigClient, saveMeteoConfigClient,
  LIVELLO_LABELS as METEO_LIVELLO_LABELS, METEO_BUSINESS_LABELS,
} from '../../../utils/meteoConfig'
import { mareFormSectionsOff } from './mareFormSections'
import PianoRateBox from './PianoRateBox'
import { creaPianoRate, chiediNuovaCarta, inviaContrattoVendita, type BozzaPianoRate } from '../../../utils/creaPianoRate'
import { erroreIban } from '../../../utils/ibanRate'
import { soloRca } from '../../../utils/clausolaKasko'
import { intestatarioEIlCliente, postoGarante, proprietarioNelGarante, senzaGarante, type DatiLibretto } from '../../../utils/libretto'
import CaricaLibretto from './CaricaLibretto'
import TelefonoGaranteModal from './TelefonoGaranteModal'
import { garantiSenzaTelefono, type GaranteSenzaTelefono } from '../../../utils/garantiTelefono'
import Paginazione from './Paginazione'
import { isNexiPayByLink, isCreditWallet, isContanti, isARate, metodoConRate, METODO_A_RATE } from '../../../utils/paymentMethodMatchers'
import { percentualeContanti, totaleConContanti } from '../../../utils/maggiorazioneContanti'
import { giorniDiAddebito } from '../../../utils/giorniAddebito'
import { leggiSaldoWallet, leggiMovimentoWallet, importoDovutoWallet, formattaEuro, type SaldoWallet } from '../../../utils/walletCliente'
import {
  caricaPrevenditeCliente, caricaPrevendita, prenotazioneGiaScalata, prevenditeSpendibili, valePerVeicolo,
  verificaPrevendita, applicaPrevenditaAlPrezzo, kmConPrevendita, stessaAssicurazione, utilizziResidui,
  type PrevenditaCliente,
} from '../../../utils/prevenditaPrenotazione'
import { isTestBooking, isTestVehicle } from '../../../utils/isTestBooking'
import { romeDateFromParts } from '../../../utils/timezoneUtils'
import {
  prorateRevenueForMonth,
  isReportableRentalBooking,
  getOccupiedDaysInMonth,
  type MonthlyBookingLike,
} from '../../../utils/monthlyBookingMath'

/**
 * Convert EUR string to integer cents using string parsing (no floating point).
 * Handles >2 decimal digits by rounding (e.g. "19.895" → 1990, not 1989).
 * This is the ONLY approved EUR→cents conversion in the reservation flow.
 */
function eurToCents(eur: string | number): number {
  const s = String(eur ?? '0').trim()
  const negative = s.startsWith('-')
  const abs = negative ? s.substring(1) : s
  const dotIdx = abs.indexOf('.')
  let totalCents: number
  if (dotIdx === -1) {
    totalCents = (parseInt(abs, 10) || 0) * 100
  } else {
    const wholePart = parseInt(abs.substring(0, dotIdx), 10) || 0
    const fracStr = abs.substring(dotIdx + 1)
    if (fracStr.length <= 2) {
      // Exact: pad to 2 digits
      const decimalStr = fracStr.padEnd(2, '0')
      totalCents = wholePart * 100 + (parseInt(decimalStr, 10) || 0)
    } else {
      // >2 decimals: use first 3 digits to round properly
      // e.g. "19.895" → first3 = "895" → 895 → Math.round(895/10) = 90 → 1990
      const first3 = fracStr.substring(0, 3).padEnd(3, '0')
      const millis = parseInt(first3, 10) || 0
      totalCents = wholePart * 100 + Math.round(millis / 10)
    }
  }
  return negative ? -totalCents : totalCents
}

/** Convert integer cents to EUR string with exactly 2 decimal places (no floating point) */
function centsToEurStr(cents: number): string {
  const rounded = Math.round(cents)
  const negative = rounded < 0
  const abs = Math.abs(rounded)
  const whole = Math.floor(abs / 100)
  const frac = abs % 100
  return (negative ? '-' : '') + whole + '.' + String(frac).padStart(2, '0')
}
import { useAdminRole } from '../../../hooks/useAdminRole'
// bookingConflictUtils imports removed - admin can select any time
import { validateRentalBooking } from '../../../utils/schedulingRules'
import { logAdminAction } from '../../../utils/logAdminAction'
import { buildBookingContext } from '../../../utils/adminLogHelpers'

import {
  getAvailableVehicles,
  isVehicleAvailable,
  getRentalBufferMinutes,
  getPrePickupCarwashBufferMinutes,
  getCrossVehicleGapMinutes
} from '../../../utils/vehicleAvailability'
import { confermaSlotOccupato, confermaRitiroNelPassato } from '../../../utils/confermaSlotOccupato'
import Input from './Input'
import Select from './Select'
import AddressAutocomplete from './AddressAutocomplete'
import { getProvinciaByCity } from '../../../data/sardegnaProvince'
import Button from './Button'
import CustomerAutocomplete from './CustomerAutocomplete'
import NewClientModal from './NewClientModal'
import ModificaKaskoModal from '../../../components/ModificaKaskoModal'
import { leggiKaskoUnaVolta, modificaAttiva, prezzoKaskoDelGiorno, type KaskoUnaVolta } from '../../../utils/kaskoUnaVolta'
import UscitaStraordinariaModal from './UscitaStraordinariaModal'
import { USCITA_SERVICE_TYPE, USCITA_ASSET_LABELS, uscitaBelongsTo, uscitaUsaFlottaAuto, luogoUscita } from '../../../utils/uscitaStraordinaria'
import NumeroTelefono from '../../../components/NumeroTelefono'
import { numeroLeggibile } from '../../../utils/prefissiPaesi'
import MissingFieldsModal from '../../../components/MissingFieldsModal'
import { useAutorizzazioneWallet, type AutorizzazioneWallet } from '../../../hooks/useAutorizzazioneWallet'
import ClientStatusBadge from '../../../components/ClientStatusBadge'
import { idClienteEmtn } from '../../../components/EmtnScoreBadge'
import PenaltyModal from './PenaltyModal'
import DanniModal from './DanniModal'
import GestisciMenu, { type GestisciSection } from './GestisciMenu'
import DanniPenaliModal from './DanniPenaliModal'
import SegnaRientrataModal from './SegnaRientrataModal'
import LimitationOverrideModal from '../../../components/LimitationOverrideModal'
import { useLimitationOverride } from '../../../hooks/useLimitationOverride'
import { isOtpRequired } from '../../../utils/otpConfigCache'
import { logger } from '../../../utils/logger'
import { authFetch } from '../../../utils/authFetch'
import { scomponiIndirizzo } from '../../../utils/indirizzoFattura'
import { decodificaCodiceFiscale } from '../../../utils/codiceFiscale'
import CalcolaCFButton from '../../../components/CalcolaCFButton'
import DateRangeFilter from '../../../components/DateRangeFilter'
import {
  classifyDriverTier,
  calculateAge,
  calculateLicenseYears,
  EXPERIENCE_SERVICES,
  getExperienceServicesForTier,
  type DriverTier,
  type TierClassification,
} from '../../../utils/tierClassification'
import { useRentalConfig } from '../../../hooks/useRentalConfig'
import { buildConfigOverlay, getVehicleSforoOverride } from '../../../utils/configOverlay'
import { getKmIncluded, getUnlimitedKmPrice as getUnlimitedKmPriceFromConfig, getInsuranceOptions as getInsuranceOptionsFromConfig, getInsuranceNameById, getInsuranceOptionById, isRcaInsurance, getDeliveryPricePerKmForCategory } from '../../../utils/configLookup'
import { ricalcolaCosto } from '../../../utils/costoTragitto'
import { kmFromDR7Office } from '../../../utils/dr7Distance'
import { minutiDallaSede, oraPartenza, vociConsegnaRitiro } from '../../../utils/partenzaAutista'
import { resolvePacchetti } from '../../../utils/pacchettiResolver'
// 2026-08: il gate auto-fattura per metodo di pagamento vive SOLO nel server
// (generate-invoice-from-booking → Centralina Pro > Fiscale). Niente pre-check client.
import EuropeanDateInput from '../../../components/EuropeanDateInput'
import MoneyInput from '../../../components/MoneyInput'
import BarraRicerca from '../../../components/admin/BarraRicerca'
import { corrispondeRicerca } from '../../../utils/ricerca'
import { gadgetGiaInviatoA, type GadgetInviato } from '../../../utils/gadgetOmaggio'
import { clientiConGadget, controllaGadgetCliente } from '../../../utils/inviaGadget'

// --- Kasko Constants & Types ---
// L'id di un'assicurazione e' quello che le da' Centralina Pro (un codice
// generato, es. "xtfcs9w3"). I vecchi nomi fissi RCA / KASKO_BASE /
// KASKO_BLACK / KASKO_SIGNATURE / DR7 restano solo dentro le prenotazioni
// gia' salvate, dove servono a rileggere il nome: non sono piu' un elenco
// di scelte possibili.
type KaskoTier = string;

// Assicurazioni, cauzioni e prezzi: unica fonte Centralina Pro.
// Nessun elenco di riserva scritto nel codice.

// Generate time options for 15-minute intervals
// eslint-disable-next-line react-refresh/only-export-components
export const TIME_OPTIONS = Array.from({ length: 96 }).map((_, i) => {
  const hour = Math.floor(i / 4).toString().padStart(2, '0')
  const minute = ((i % 4) * 15).toString().padStart(2, '0')
  const time = `${hour}:${minute}`
  return { value: time, label: time }
})

// Rental schedule comes from Centralina Pro > Orari Noleggio
// (utils/noleggioHours). Admin can still pick any slot — flagged ones
// just get a loud label + red styling so the choice is deliberate.
function isInRentalHours(dateStr: string | undefined, time: string, kind: 'pickup' | 'return'): boolean {
  if (!dateStr) return true // unknown date → don't flag
  return isWithinOfficeHoursForDate(dateStr, time, kind)
}

// Rental hour ranges for a date as [[startMin, endMin], ...].
// Returns null when the day is CLOSED (Sunday / configured closure) so
// callers can display "Domenica chiusa" without distinguishing
// undefined-vs-empty-array. Wraps getOfficeMinuteRangesForDate.
function rentalHoursFor(dateStr: string | undefined, kind: 'pickup' | 'return'): [number, number][] | null {
  if (!dateStr) return null
  const ranges = getOfficeMinuteRangesForDate(dateStr, kind)
  return ranges.length === 0 ? null : ranges
}

const FLAGGED_TIME_STYLE: React.CSSProperties = { color: 'white', backgroundColor: '#dc2626', fontWeight: 600 }
const NORMAL_TIME_STYLE: React.CSSProperties = { color: 'black', backgroundColor: 'white' }

// eslint-disable-next-line react-refresh/only-export-components
export function buildRentalTimeOptions(dateStr: string | undefined, kind: 'pickup' | 'return', occupato?: (time: string) => boolean) {
  return TIME_OPTIONS.map(o => {
    const ok = isInRentalHours(dateStr, o.value, kind)
    // 23/12/2026 (direzione): come nel lavaggio, l'ora in cui l'auto scelta e'
    // gia' prenotata si vede subito nella tendina, senza aprire il calendario.
    // Resta selezionabile: al salvataggio parte il solito avviso / OTP.
    const preso = !!(dateStr && occupato && occupato(o.value))
    return {
      value: o.value,
      label: preso ? `${o.value}  OCCUPATO (auto gia' prenotata)` : ok ? o.value : `🔴 ${o.value}  FUORI ORARIO`,
      style: ok && !preso ? NORMAL_TIME_STYLE : FLAGGED_TIME_STYLE,
      flagged: !ok || preso,
    }
  })
}

// Vehicle category is now read from DB (exotic/urban/aziendali) — no name-based detection needed

// Sforo defaults — now read from Centralina Pro config via configOverlay.sforoDefaults
// These are kept as fallback only if config is empty
// eslint-disable-next-line react-refresh/only-export-components
// Rimossi SFORO_DEFAULTS e DEFAULT_SFORO: sforo ora SEMPRE da Centralina Pro.
// Se manca in Centralina, campo vuoto (admin compila Centralina).
const DEFAULT_KM_LIMIT = '100'
// LAVAGGIO_FEE now driven by configOverlay.lavaggioFee

/** Calculate total experience services cost */
function calculateExperienceCost(services: Record<string, number>, rentalDays: number): number {
  let total = 0
  for (const [svcId, qty] of Object.entries(services)) {
    if (qty <= 0) continue
    const svc = EXPERIENCE_SERVICES.find(s => s.id === svcId)
    if (!svc) continue
    if (svc.unit === 'per_day') {
      total += svc.price * rentalDays * qty
    } else {
      total += svc.price * qty
    }
  }
  return Math.round(total * 100) / 100
}

// Lookup sforo SOLO da Centralina Pro (rental_config.sforo_km).
// Nessun fallback hardcoded: se Centralina non ha un valore per la
// categoria del veicolo, ritorna '' e l'admin vede il campo vuoto →
// invito a configurare Centralina invece di usare un numero inventato.
// BUG FIX 2026-05-13: alias supercars <-> exotic (la config puo' usare
// una delle due chiavi a seconda di quando e' stata creata). Senza alias
// il lookup falliva e cadeva su _global, mostrando "€0/km" nel form.
// Inoltre i valori 0 / '0' vengono trattati come "non configurato" → ''
// per evitare di pubblicare "Default Centralina: €0/km" quando in realta'
// l'admin non ha settato uno sforo per quella categoria.
function getSforoForCategory(
  vehicle: Vehicle | undefined,
  rentalConfig: import('../../../types/rentalConfig').RentalConfig | null,
): string {
  if (!rentalConfig?.sforo_km) return ''
  const cat = vehicle?.category as string | undefined
  if (cat) {
    const aliases = cat === 'supercars' ? ['supercars', 'exotic']
                  : cat === 'exotic' ? ['exotic', 'supercars']
                  : [cat]
    for (const key of aliases) {
      const catSforo = rentalConfig.sforo_km.category?.[key]
      if (catSforo != null && Number(catSforo) > 0) return String(catSforo)
    }
  }
  const g = rentalConfig.sforo_km._global
  if (g != null && Number(g) > 0) return String(g)
  return ''
}


// Helper function to get insurance options for vehicle + tier
// Reads from Centralina Pro config via configLookup, falls back to overlay
function getInsuranceOptions(vehicle?: Vehicle, tier?: DriverTier, overlay?: ReturnType<typeof buildConfigOverlay>, config?: import('../../../types/rentalConfig').RentalConfig | null) {
  if (!vehicle) {
    const t2 = overlay?.insuranceTier2 || []
    const t1 = overlay?.insuranceTier1 || []
    return tier === 'TIER_2' ? t2 : t1
  }

  const category = vehicle.category || 'exotic'
  // 23/09/2026: conducente BLOCKED sbloccato con OTP (es. patente da 2 anni).
  // La Centralina non ha una lista per BLOCKED: si usano le assicurazioni della
  // Fascia B della categoria DEL VEICOLO. Prima tornava una lista vuota e la
  // prenotazione teneva l'assicurazione di un altro veicolo (Audi RS3 con la
  // Kasko delle Exotic Cars, franchigia 15.000 invece di 5.000).
  const driverTier = (tier && tier !== 'BLOCKED' ? tier : tier === 'BLOCKED' ? 'TIER_1' : 'TIER_2') as import('../../../types/rentalConfig').DriverTier

  // Read from Centralina Pro config
  if (config) {
    const opts = getInsuranceOptionsFromConfig(config, category, driverTier)
    if (opts.length > 0) {
      return opts.map(o => ({ id: o.id, label: o.name, pricePerDay: o.daily_price }))
    }
  }

  // Fallback to overlay (no hardcoded values)
  if (category === 'urban') return overlay?.urbanInsurance || []
  if (category === 'aziendali') return overlay?.utilitaireInsurance || []
  return tier === 'TIER_2' ? (overlay?.insuranceTier2 || []) : (overlay?.insuranceTier1 || [])
}
// Risposta di /.netlify/functions/weather-now (2026-08-22). Stessa lettura
// Open-Meteo usata dal cron automatico: badge e cron non possono divergere.
/** Autista assegnabile a un tratto fuori sede (cliente taggato metadata.role='autista'). */
type AutistaRef = { id: string; full_name: string; phone: string }

interface MeteoSnapshot {
  rain: boolean
  windGustKmh: number
  precipitationMm?: number
  precipitationProbability?: number
  atLocal?: string
}
interface MeteoCitta {
  name: string
  lat: number
  lon: number
  admin1?: string
  label?: string
}
interface MeteoLive {
  available: boolean
  luogo?: string
  location?: MeteoCitta
  label?: string
  labelNow?: string
  now?: MeteoSnapshot
  forecast?: MeteoSnapshot
  /** 31/08/2026: verdetto secondo la configurazione del business (Centralina
   *  Pro > Allerta Meteo). `allerta` resta solo per retrocompatibilita'. */
  valutazione?: {
    livello: 'nessuna' | 'bassa' | 'media' | 'elevata'
    livelloLabel?: string
    supera: boolean
    motivo?: string
    dentroFascia?: boolean
  }
  business?: string
  businessLabel?: string
  allerta?: { terra: boolean; mare: boolean }
  soglie?: { ventoKmh: number; oreAvanti: number }
}

interface Customer {
  id: string
  full_name: string
  email: string | null
  phone: string | null
  driver_license_number: string | null
  notes: string | null
  created_at: string
  updated_at: string
  scadenza_patente?: string | null
  /** true = la riga esiste in Lead (customers_extended). */
  inLead?: boolean
}

interface Vehicle {
  id: string
  display_name: string
  plate: string | null
  targa?: string | null
  status: 'available' | 'rented' | 'maintenance' | 'retired'
  daily_rate: number
  category?: 'exotic' | 'urban' | 'aziendali'
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  metadata: Record<string, any> | null
  created_at: string
  updated_at: string
}

interface Reservation {
  id: string
  customer_id: string
  vehicle_id: string
  start_at: string
  end_at: string
  status: 'pending' | 'confirmed' | 'active' | 'completed' | 'cancelled'
  source: string | null
  total_amount: number
  currency: string
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  addons: Record<string, any> | null
  created_by: string | null
  created_at: string
  updated_at: string
  customers?: Customer
  vehicles?: Vehicle
}

interface Booking {
  id: string
  user_id: string | null
  vehicle_id?: string | null // Vehicle ID for availability filtering
  vehicle_name: string
  vehicle_plate?: string | null
  vehicle_image_url: string | null
  pickup_date: string
  dropoff_date: string
  pickup_location: string
  dropoff_location: string
  price_total: number
  currency: string
  status: string
  payment_status: string
  payment_method: string | null
  customer_name: string | null
  customer_email: string | null
  customer_phone: string | null
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  booking_details: Record<string, any> | null
  booked_at: string
  created_at: string
  updated_at: string
  // Car wash specific fields
  service_type?: string
  service_name?: string
  appointment_date?: string
  appointment_time?: string
  deposit_amount?: number | null
  contract_url?: string
  km_overage_fee?: number
  amount_paid?: number
  // Home delivery & pickup
  delivery_enabled?: boolean
  delivery_address?: { street: string; city: string; zip: string; province: string; notes: string } | null
  delivery_fee?: number
  pickup_enabled?: boolean
  pickup_address?: { street: string; city: string; zip: string; province: string; notes: string } | null
  pickup_fee?: number
  notes?: string | null
  contracts?: {
    signed_pdf_url: string | null
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  } | any
}

// Builds a human-readable diff by comparing the snapshot of formData
// captured when the booking was opened for edit against the live
// formData at Salva time. Snapshot-vs-current diffing avoids false
// positives caused by booking_details key mismatches (camelCase vs
// snake_case, multi-shape deposit fields, etc.) and only surfaces
// fields the operator actually changed.
/**
 * 20/10/2026: "Segna rientrata" ha senso solo con il mezzo FUORI (ritiro gia'
 * passato) e la riconsegna prevista ancora nel futuro. Annullate escluse.
 */
function mezzoFuoriPrimaDelRientro(b: { status: string; pickup_date: string; dropoff_date: string }): boolean {
  if (b.status === 'cancelled' || b.status === 'annullata') return false
  const adesso = Date.now()
  const ritiro = new Date(b.pickup_date).getTime()
  const riconsegna = new Date(b.dropoff_date).getTime()
  return ritiro < adesso && adesso < riconsegna
}

function buildBookingEditDiff(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  before: Record<string, any>,
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  after: Record<string, any>,
  customerName: string,
  bookingId: string,
  vehicles: Vehicle[],
): Array<{ label: string; value: string }> {
  const rows: Array<{ label: string; value: string }> = []

  const fmtFormDateTime = (date: string, time: string) => {
    if (!date) return '—'
    const [y, m, d] = date.split('-')
    if (!y || !m || !d) return `${date} ${time || ''}`
    return `${d}/${m}/${y}, ${time || '00:00'}`
  }

  const eur = (n: unknown) => {
    const num = typeof n === 'number' ? n : parseFloat(String(n ?? 0))
    if (!Number.isFinite(num)) return '—'
    return `€${num.toLocaleString('it-IT', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
  }

  const numEq = (a: unknown, b: unknown) => {
    const na = parseFloat(String(a ?? 0))
    const nb = parseFloat(String(b ?? 0))
    if (!Number.isFinite(na) || !Number.isFinite(nb)) return String(a ?? '') === String(b ?? '')
    return Math.abs(na - nb) < 0.005
  }

  const strEq = (a: unknown, b: unknown) => String(a ?? '') === String(b ?? '')
  const vehName = (id: unknown) => vehicles.find(v => v.id === id)?.display_name || '—'

  rows.push({ label: 'Cliente', value: customerName || '—' })
  rows.push({ label: 'Prenotazione', value: bookingId.slice(0, 8) })

  if (!strEq(before.vehicle_id, after.vehicle_id)) {
    rows.push({ label: 'Veicolo', value: `${vehName(before.vehicle_id)} → ${vehName(after.vehicle_id)}` })
  }

  if (!strEq(before.pickup_date, after.pickup_date) || !strEq(before.pickup_time, after.pickup_time)) {
    rows.push({
      label: 'Ritiro',
      value: `${fmtFormDateTime(before.pickup_date, before.pickup_time)} → ${fmtFormDateTime(after.pickup_date, after.pickup_time)}`,
    })
  }

  if (!strEq(before.return_date, after.return_date) || !strEq(before.return_time, after.return_time)) {
    rows.push({
      label: 'Riconsegna',
      value: `${fmtFormDateTime(before.return_date, before.return_time)} → ${fmtFormDateTime(after.return_date, after.return_time)}`,
    })
  }

  if (!strEq(before.pickup_location, after.pickup_location)) {
    rows.push({ label: 'Luogo ritiro', value: `${before.pickup_location || '—'} → ${after.pickup_location || '—'}` })
  }
  if (!strEq(before.dropoff_location, after.dropoff_location)) {
    rows.push({ label: 'Luogo riconsegna', value: `${before.dropoff_location || '—'} → ${after.dropoff_location || '—'}` })
  }

  if (!numEq(before.total_amount, after.total_amount)) {
    rows.push({ label: 'Importo totale', value: `${eur(before.total_amount)} → ${eur(after.total_amount)}` })
  }
  if (!numEq(before.amount_paid, after.amount_paid)) {
    rows.push({ label: 'Importo pagato', value: `${eur(before.amount_paid)} → ${eur(after.amount_paid)}` })
  }

  if (!strEq(before.status, after.status)) {
    rows.push({ label: 'Stato', value: `${before.status || '—'} → ${after.status || '—'}` })
  }
  if (!strEq(before.payment_status, after.payment_status)) {
    rows.push({ label: 'Pagamento', value: `${before.payment_status || '—'} → ${after.payment_status || '—'}` })
  }
  if (!strEq(before.payment_method, after.payment_method)) {
    rows.push({ label: 'Metodo pagamento', value: `${before.payment_method || '—'} → ${after.payment_method || '—'}` })
  }
  if (!strEq(before.insurance_option, after.insurance_option)) {
    rows.push({ label: 'Assicurazione', value: `${before.insurance_option || '—'} → ${after.insurance_option || '—'}` })
  }
  if (!numEq(before.deposit, after.deposit)) {
    rows.push({ label: 'Cauzione', value: `${eur(before.deposit)} → ${eur(after.deposit)}` })
  }
  if (!strEq(before.deposit_status, after.deposit_status)) {
    rows.push({ label: 'Stato cauzione', value: `${before.deposit_status || '—'} → ${after.deposit_status || '—'}` })
  }

  if (rows.length <= 2) {
    rows.push({ label: 'Modifica', value: 'Nessuna variazione rilevata sui campi principali' })
  }

  return rows
}

// Helper function to calculate car wash end time based on actual service durations
function calculateCarWashEndTime(appointmentDate: string, appointmentTime: string, priceTotal: number): string {
  // Map prices to actual durations (in hours) from the main website
  const priceToDuration: Record<number, number> = {
    2500: 1,  // 25€ 
    4900: 2,  // 49€ 
    7500: 3,     // 75€ VIP = 3 hours
    9900: 4      // 99€ DR7 LUXURY = 4 hours
  };

  const durationHours = priceToDuration[priceTotal] || 1;

  // Parse the time
  const [hours, minutes] = appointmentTime.split(':').map(Number);
  const endDate = new Date(appointmentDate);

  // Add the duration
  const totalMinutes = (durationHours * 60);
  endDate.setHours(hours);
  endDate.setMinutes(minutes + totalMinutes);

  return endDate.toLocaleTimeString('it-IT', { hour: '2-digit', minute: '2-digit', hour12: false });
}

const API_BASE = '/.netlify/functions/admin'
const API_TOKEN = import.meta.env.VITE_ADMIN_UI_TOKEN

// Helper to get next 15 minute interval
function getNext15MinuteTime(): string {
  const now = new Date()
  const minutes = now.getMinutes()
  const nextInterval = Math.ceil(minutes / 15) * 15
  now.setMinutes(nextInterval)
  now.setSeconds(0)

  const h = now.getHours().toString().padStart(2, '0')
  const m = now.getMinutes().toString().padStart(2, '0')
  return `${h}:${m}`
}

// Helper to normalize plate strings (remove spaces, uppercase)
const normalizePlate = (s: string) => s ? s.replace(/\s+/g, '').toUpperCase() : ''

/**
 * 05/10/2026 - colonne della lettura "leggera" di TUTTE le prenotazioni.
 * Servono a: disponibilita' contro lavaggi/meccanica (isBookingForVehicle,
 * isVehicleAvailable, orario piu' vicino) e clienti derivati dalle
 * prenotazioni. Se uno di quei percorsi comincia a leggere un campo nuovo di
 * `carWashBookings`, va aggiunto qui: PostgREST torna solo quello elencato.
 * I rami di booking_details sono rimontati in loadData.
 */
const COLONNE_PRENOTAZIONI_LEGGERE = [
  'id', 'status', 'service_type', 'service_name', 'vehicle_type',
  'pickup_date', 'dropoff_date', 'pickup_time', 'return_time', 'dropoff_time',
  'appointment_date', 'appointment_time', 'duration_minutes',
  'vehicle_id', 'vehicle_plate', 'vehicle_name',
  'customer_name', 'customer_email', 'customer_phone', 'user_id',
  'payment_status', 'price_total', 'booked_at', 'created_at',
  'bd_customer:booking_details->customer',
  'bd_customer_id:booking_details->customer_id',
  'bd_vehicle_id:booking_details->vehicle_id',
  'bd_vehicle_plate:booking_details->vehicle_plate',
].join(',')

// Helper to check if a booking belongs to a vehicle
// CRITICAL: Only matches by vehicle_id or plate - NEVER by name
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const isBookingForVehicle = (booking: any, vehicle: Vehicle) => {
  // First try vehicle_id (most reliable) - check both top-level and booking_details
  const bookingVehicleId = booking.vehicle_id || booking.booking_details?.vehicle_id
  if (bookingVehicleId && bookingVehicleId === vehicle.id) {
    logger.log(`[isBookingForVehicle] MATCH by vehicle_id: ${bookingVehicleId}`)
    return true
  }

  // Try matching by plate - check both top-level and booking_details
  const bookingPlate = booking.vehicle_plate || booking.booking_details?.vehicle_plate
  const vehiclePlate = vehicle.plate || vehicle.targa

  if (bookingPlate && vehiclePlate) {
    if (normalizePlate(bookingPlate) === normalizePlate(vehiclePlate)) {
      logger.log(`[isBookingForVehicle] MATCH by plate: ${normalizePlate(bookingPlate)}`)
      return true
    }
  }

  // NO FALLBACK TO NAME MATCHING - this is forbidden
  // Log warning if we can't match
  if (!bookingVehicleId && !bookingPlate) {
    logger.warn('[Vehicle Matching] Cannot match booking - no vehicle_id or plate:', booking.id)
  }

  return false
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
/**
 * 2026-08-14 (roadmap #11) — `serviceType` rende questa tab utilizzabile anche
 * da Mare, Aria e Soggiorni.
 *
 * La direzione chiede che le prenotazioni degli altri business funzionino
 * ESATTAMENTE come quelle del Noleggio Terra. Averne una copia (MareBookingModal)
 * ha prodotto, una dopo l'altra: prezzo che non arrivava a price_total, stato
 * sempre 'confirmed' anche senza pagamento ne' conferma, doppio salvataggio,
 * sconto con significato opposto. Ogni rustina ne scopriva un'altra, perche' il
 * problema non erano i singoli campi ma il fatto che fossero due codici diversi.
 *
 * OMESSO = Noleggio Terra, comportamento identico a prima. Terra e' il business
 * piu' usato: ogni differenza sta dentro un `if (serviceType !== 'rental')`.
 */
/** Tipi di patente nautica ammessi (stessa lista della scheda cliente). */
const PATENTE_NAUTICA_TIPI = ['Entro 12 miglia', 'Oltre 12 miglia', 'Senza limiti dalla costa']

/** Oggi in Europa/Rome, formato yyyy-mm-dd: confronto scadenze patenti. */
const todayRomeYmd = () => new Date().toLocaleDateString('en-CA', { timeZone: 'Europe/Rome' })

/**
 * Chiave del messaggio di conferma "nuova prenotazione", per business.
 *
 * 25/08/2026: questa tab serve anche Mare, Aria e Soggiorni, ma la conferma
 * partiva sempre con `rental_new_customer` — il testo del Noleggio Terra. Se la
 * direzione limitava quel template a "Solo Noleggio" (target_service_type), il
 * cliente di una barca non riceveva NIENTE: il guard lato server lo scartava
 * come service_type_mismatch, senza errore visibile in interfaccia.
 *
 * Le chiavi boat_/heli_/stay_new_customer esistono gia' nei Messaggi di
 * Sistema Pro: qui si sceglie quella del business, niente di nuovo inventato.
 */
const CONFERMA_NUOVA_BY_SERVICE: Record<string, string> = {
  boat_rental: 'boat_new_customer',
  heli_rental: 'heli_new_customer',
  stay_rental: 'stay_new_customer',
}
function confermaNuovaKey(serviceType?: string | null): string {
  return CONFERMA_NUOVA_BY_SERVICE[String(serviceType || '')] || 'rental_new_customer'
}

/** Autisti assegnati a una riga di uscita straordinaria. Lo snapshot lo scrive
 *  la modale in booking_details.uscita.autisti (id, full_name, phone).
 *  2026-09-03: nell'elenco Uscite non si vedeva chi guidava — le colonne sono
 *  quelle delle prenotazioni e su un'uscita il cliente non esiste. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function autistiDiUscita(booking: any): { full_name: string; phone: string }[] {
  const lista = booking?.booking_details?.uscita?.autisti
  if (!Array.isArray(lista)) return []
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return lista.filter((a: any) => a && (a.full_name || a.phone))
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    .map((a: any) => ({ full_name: String(a.full_name || '').trim(), phone: String(a.phone || '').trim() }))
}

export default function ReservationsTab({ initialData, onDataConsumed, viewMode = 'bookings', serviceType = 'rental' }: { initialData?: { vehicleId?: string; pickupDate?: Date; bookingId?: string; fromPreventivo?: Record<string, any> } | null; onDataConsumed?: () => void; viewMode?: 'bookings' | 'uscite'; serviceType?: string }) {
  // true quando la tab sta servendo Mare / Aria / Soggiorni: quei business
  // hanno un catalogo proprio (`noleggio_catalog`) al posto della flotta.
  // Lavaggio & Meccanica NON e' qui dentro di proposito: lavora sulle stesse
  // auto del Noleggio Terra, quindi legge `vehicles` come Terra. Resta pero'
  // un business distinto per le uscite, separato da `vehicle_type`.
  const isAltroBusiness = !uscitaUsaFlottaAuto(serviceType)
  // 25/08/2026: il form chiamava "Veicolo" anche un alloggio o una barca, e la
  // riga della scelta diceva "Mostra tutti i veicoli" pure su Soggiorni. Qui
  // c'e' il nome giusto per il business servito; dove una parola sola non
  // basta il testo passa a "disponibilita'", che vale per tutti.
  const assetLabels = USCITA_ASSET_LABELS[serviceType as keyof typeof USCITA_ASSET_LABELS] || USCITA_ASSET_LABELS.rental
  const { canViewFinancials } = useAdminRole()
  // 25/08/2026: il dropdown "Metodo di pagamento" leggeva sempre la riga
  // `main`. Su Mare/Aria/Soggiorni l'operatore configurava i metodi stando sul
  // suo business (salvati davvero su `business_mare` & c.) e poi ritrovava
  // quelli di Terra. `serviceType` sceglie la riga giusta, con fallback su
  // `main` per chi non ha configurato nulla.
  const paymentMethods = usePaymentMethods(serviceType)
  const [reservations, setReservations] = useState<Reservation[]>([])
  const chiaveStato = `prenotazioni:${serviceType}:${viewMode}`
  const [bookings, setBookings] = useStatoTab<Booking[]>(`${chiaveStato}:righe`, [])
  const [customers, setCustomers] = useState<Customer[]>([])
  const [vehicles, setVehicles] = useState<Vehicle[]>([])
  const [carWashBookings, setCarWashBookings] = useState<Booking[]>([]) // Car wash & mechanical bookings for availability checking

  const [loading, setLoading] = useState(() => !statoPronto(`prenotazioni:${serviceType}:${viewMode}:righe`))
  const [showForm, setShowForm] = useState(false)
  const [serviziExperienceAperti, setServiziExperienceAperti] = useState(false)
  const [showUscita, setShowUscita] = useState(false)
  // group_id dell'uscita in modifica (null = nuova uscita).
  const [editUscitaGroupId, setEditUscitaGroupId] = useState<string | null>(null)
  const [editingId, setEditingId] = useState<string | null>(null)
  const [editingOriginalPaymentStatus, setEditingOriginalPaymentStatus] = useState<string | null>(null) // Track if payment changed from unpaid → paid
  // Autisti (consegna/ritiro fuori sede): si possono assegnare PIU' autisti per
  // il luogo di RITIRO (consegna al cliente) e PIU' autisti per il luogo di
  // RICONSEGNA (ritiro dal cliente), liste indipendenti. Se ce n'e' almeno uno,
  // la prenotazione si conferma SENZA contratto e OGNI autista assegnato riceve
  // l'avviso. La lista arriva da /autisti (clienti taggati metadata.role='autista').
  //
  // 2026-08-27: prima era UN SOLO autista per tratto (due <select> singoli).
  // Le uscite straordinarie gestivano gia' piu' autisti (uscita.autista_ids[]),
  // il noleggio no: con due persone che portano la vettura fuori sede il secondo
  // non riceveva nessun incarico.
  const [autisti, setAutisti] = useState<AutistaRef[]>([])
  const [autistiLoading, setAutistiLoading] = useState(false)
  const [autistiRitiro, setAutistiRitiro] = useState<AutistaRef[]>([])
  const [autistiRiconsegna, setAutistiRiconsegna] = useState<AutistaRef[]>([])
  const [showAllVehicles, setShowAllVehicles] = useState(false) // Admin override to show all vehicles
  // Mezzi archiviati (status 'retired'). Stanno fuori dall'elenco normale —
  // non si vendono piu' — ma servono per registrare a posteriori un noleggio
  // vecchio: una multa arrivata mesi dopo, un contratto fatto su carta. Si
  // vedono SOLO con "Mostra tutte le disponibilita'" acceso, marcati.
  const [veicoliArchiviati, setVeicoliArchiviati] = useState<Vehicle[]>([])

  // Limitation Override (OTP-based director approval)
  const {
    limitationState,
    requestOverride,
    handleOverrideApproved,
    markCodesApproved,
    closeLimitation,
    cancelLimitation,
    hasOverride,
    consumeOverride,
    consumeAllOverrides,
    activeOverrides,
    overrideCodes,
    draftSessionId,
    flowType,
    newSession,
    getOverrideAuditSnapshot,
  } = useLimitationOverride()

  // Buffer for a Salva click on a paid/confirmed booking that's been
  // blocked by the OTP gate. When direzione approves the OTP, the
  // useEffect below replays processBookingSubmission with the same args,
  // so the operator doesn't have to re-click Salva.
  const pendingSubmitRef = useRef<{ skipValidation: boolean; overrideCustomerId?: string } | null>(null)
  // 2026-07-18: come pendingSubmitRef ma per la CANCELLAZIONE. Se il gate
  // 'booking.delete' apre l'OTP, memorizziamo qui la prenotazione; alla
  // approvazione l'useEffect su overrideCodes ri-lancia handleDeleteBooking
  // senza che l'admin debba ri-cliccare "Cancella".
  const pendingDeleteRef = useRef<{ bookingId: string; bookingType: 'booking' | 'reservation' } | null>(null)
  // Codici di limitation aggiuntivi da marcare come autorizzati con lo stesso
  // overrideId della modal corrente. Usato per il flusso "motivazioni
  // combinate": la modal verifica una sola OTP, poi marchiamo anche gli altri
  // gate scattati così il resume non chiede una seconda autorizzazione.
  const comboExtraCodesRef = useRef<string[]>([])
  const comboMessageRef = useRef<string>('')

  // Snapshot of formData captured when the operator opens an existing
  // booking for edit. Diffed against live formData at Salva time so the
  // OTP email shows only what the operator actually changed.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const editFormSnapshotRef = useRef<Record<string, any> | null>(null)
  // 11/12/2026: piano a rate scelto su una prenotazione NUOVA: si crea dopo l'insert.
  const bozzaRateRef = useRef<BozzaPianoRate | null>(null)
  /** Metodo scelto prima di compilare le rate: e' quello con cui e' entrato l'acconto. */
  const metodoPrimaDelleRateRef = useRef<string>('')
  /** Link di firma in attesa: il contratto non c'e' ancora (dati cliente da completare). */
  const firmaDaInviareRef = useRef<{ bookingId: string; resign: boolean; immediato: boolean } | null>(null)
  /** Prenotazione a rate il cui contratto di vendita aspetta quello di noleggio. */
  const venditaDaInviareRef = useRef<string | null>(null)
  // 11/12/2026 (direzione): "Rinvia tokenizzazione" nel menu Gestisci delle
  // prenotazioni con un piano a rate attivo. booking_id -> id del piano.
  const [pianiRateAttivi, setPianiRateAttivi] = useState<Record<string, string>>({})
  const caricaPianiRate = useCallback(async () => {
    const { data, error } = await supabase.from('booking_rate_piani').select('id, booking_id').eq('stato', 'attivo')
    if (error) return // migrazione assente: niente voce nel menu
    const m: Record<string, string> = {}
    for (const r of (data || []) as { id: string; booking_id: string }[]) if (r.booking_id) m[r.booking_id] = r.id
    setPianiRateAttivi(m)
  }, [])
  useEffect(() => { void caricaPianiRate() }, [caricaPianiRate])
  const rinviaTokenizzazione = useCallback(async (bookingId: string) => {
    const pianoId = pianiRateAttivi[bookingId]
    if (!pianoId) return
    if (!window.confirm('Mandare al cliente il link per registrare la carta delle rate (verifica a 0 euro, nessun addebito)?')) return
    const esito = await chiediNuovaCarta(pianoId)
    if (!esito.ok) toast.error('Link non creato: ' + (esito.errore || ''))
    else if (esito.inviato) toast.success('Link di verifica carta inviato al cliente su WhatsApp')
    else toast('Link creato ma WhatsApp non partito: copialo dalla prenotazione (Cambia carta).', { duration: 9000, icon: '!' })
  }, [pianiRateAttivi])
  // Ogni modulo nuovo = riquadro rate nuovo: senza, il riquadro restava aperto
  // col piano di prima mentre il Salva l'aveva gia' consumato (piano mai creato).
  const [rateBoxSessione, setRateBoxSessione] = useState(0)
  // 11/12/2026 (direzione): scegliere il pagamento a rate spunta da solo
  // "Conferma Prenotazione", cosi' al Salva parte anche il contratto di noleggio
  // (insieme a quello delle rate). Solo quando il piano compare: se l'operatore
  // poi la toglie, resta tolta.
  const impostaBozzaRate = useCallback((b: BozzaPianoRate | null) => {
    if (b && !bozzaRateRef.current) {
      setConfirmBooking(true)
      // 15/12/2026 (direzione): compilate le rate, il metodo diventa da solo
      // "A rate". Prima restava "Nexi - Pay by Link" e partiva il link del totale.
      setFormData(prev => {
        const metodo = metodoConRate(prev.payment_method)
        if (metodo === prev.payment_method) return prev
        metodoPrimaDelleRateRef.current = prev.payment_method
        return { ...prev, payment_method: metodo }
      })
    }
    bozzaRateRef.current = b
  }, [])
  // 17/09/2026: la riga intera della prenotazione aperta in modifica.
  // Il salvataggio riparte da TUTTO il suo booking_details (vedi
  // processBookingSubmission): mai piu' una modifica che cancella i dati
  // che il form non mostra.
  const editingBookingRef = useRef<Booking | null>(null)
  // 17/09/2026: l'operatore ha scritto i km a mano. Da quel momento nessun
  // ricalcolo automatico li tocca (come totalAmountManuallyOverriddenRef).
  const kmLimitManualRef = useRef<boolean>(false)

  // 2026-08-25: il form di prenotazione NON e' un overlay, e' un blocco in cima
  // alla pagina. Cliccando "Modifica" su una riga in fondo alla lista si apriva
  // fuori schermo: bisognava risalire tutta la pagina per compilarlo e ridiscendere
  // per ritrovare la riga. Ora si porta il form sotto gli occhi all'apertura e si
  // torna esattamente al punto di partenza alla chiusura.
  const bookingFormRef = useRef<HTMLFormElement | null>(null)
  const scrollBeforeFormRef = useRef<number | null>(null)
  useEffect(() => {
    if (showForm) {
      // Memorizza la posizione SOLO all'apertura: se il form resta aperto e un
      // re-render ripassa di qui, non deve sovrascrivere il punto di ritorno.
      if (scrollBeforeFormRef.current === null) scrollBeforeFormRef.current = window.scrollY
      // rAF: il form e' appena stato montato, senza attendere il paint
      // scrollIntoView misurerebbe una posizione sbagliata.
      requestAnimationFrame(() => {
        bookingFormRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' })
      })
    } else if (scrollBeforeFormRef.current !== null) {
      const y = scrollBeforeFormRef.current
      scrollBeforeFormRef.current = null
      requestAnimationFrame(() => window.scrollTo({ top: y, behavior: 'smooth' }))
    }
  }, [showForm])

  // 2026-05-18: quando l'admin scrive a mano nel campo "Importo Totale (€)",
  // questo flag diventa true e i recalc effects NON sovrascrivono piu' il
  // total_amount. Cosi' l'admin puo' decidere il prezzo finale a piacere
  // dopo aver aggiunto pacchetti / consegna / ritiro / etc. Si resetta
  // quando: apre nuova booking, cambia veicolo, cambia date, oppure
  // chiude/resetta il form.
  const totalAmountManuallyOverriddenRef = useRef<boolean>(false)
  // Forza re-render quando il flag cambia (per mostrare/nascondere il banner).
  const [, setTotalLockTick] = useState(0)
  const setTotalLock = (v: boolean) => {
    if (totalAmountManuallyOverriddenRef.current !== v) {
      totalAmountManuallyOverriddenRef.current = v
      setTotalLockTick(t => t + 1)
    }
  }

  // Override details state — accetta sia legacy array (compat) sia
  // strutturato { gate, customer, operation, meta } (preferito).
  // Server-side limitation-override-otp.ts gestisce entrambe le forme;
  // il payload strutturato attiva il rendering sezionato e colorato
  // nell'email a direzione.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const [overrideDetails, setOverrideDetails] = useState<any>(undefined)
  // 17/09/2026: la richiesta OTP di "Cancella" (dall'elenco) mostrava i dati del
  // MODULO, che a modulo chiuso sono quelli di partenza: "Contanti", totale 0,
  // nessun cliente. Qui i dati veri della prenotazione da cancellare.
  const [dettagliCancellazione, setDettagliCancellazione] = useState<Record<string, unknown> | null>(null)
  function dettagliDaPrenotazione(b: Booking | undefined, motivo: string): Record<string, unknown> {
    const quando = (iso?: string | null) => {
      if (!iso) return ''
      const d = new Date(iso)
      return isNaN(d.getTime()) ? String(iso) : d.toLocaleString('it-IT', { timeZone: 'Europe/Rome', day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' })
    }
    const riga = (dst: Record<string, string>, k: string, v: unknown) => {
      const t = v === null || v === undefined ? '' : String(v).trim()
      if (t) dst[k] = t
    }
    const gate: Record<string, string> = {}
    const customer: Record<string, string> = {}
    const operation: Record<string, string> = {}
    const meta: Record<string, string> = {}
    riga(gate, 'Motivo richiesta', motivo)
    if (b) {
      riga(customer, 'Nome', b.customer_name)
      riga(customer, 'Email', b.customer_email)
      riga(customer, 'Telefono', b.customer_phone)
      riga(operation, 'Tipo operazione', 'Cancellazione prenotazione')
      riga(operation, 'Riferimento', `DR7-${b.id.slice(0, 8).toUpperCase()}`)
      riga(operation, 'Veicolo', `${b.vehicle_name || ''}${b.vehicle_plate ? ` (${b.vehicle_plate})` : ''}`)
      riga(operation, 'Ritiro', quando(b.pickup_date))
      riga(operation, 'Riconsegna', quando(b.dropoff_date))
      if (Number(b.price_total) > 0) riga(operation, 'Importo totale', `€${centsToEurStr(Number(b.price_total))}`)
      riga(operation, 'Metodo pagamento', b.payment_method)
      riga(operation, 'Stato pagamento', b.payment_status)
      riga(operation, 'Stato prenotazione', b.status)
    }
    const operatorEmail = typeof window !== 'undefined' ? (sessionStorage.getItem('admin-email') || null) : null
    riga(meta, 'Operatore', operatorEmail)
    riga(meta, 'Data richiesta', new Date().toLocaleString('it-IT', { timeZone: 'Europe/Rome', day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' }))
    return { gate, customer, operation, meta }
  }

  // Helper: costruisce il payload "Dettaglio richiesta" che finisce nella
  // mail OTP a direzione, in forma STRUTTURATA (gate/customer/operation/meta).
  // Legge lo stato corrente (formData, customers, vehicles, customerTier,
  // modalita' nuovo cliente) e include solo i campi con valore. Gli `extras`
  // del caller vanno tutti in `gate` (sono motivi/condizioni che hanno
  // attivato l'OTP — meritano la sezione rossa in cima all'email).
  // eslint-disable-next-line react-hooks/exhaustive-deps
  function buildOverrideDetailsBase(extras: Array<{ label: string; value: string }> = []): Record<string, unknown> {
    const gate: Record<string, string> = {}
    const customerSec: Record<string, string> = {}
    const operation: Record<string, string> = {}
    const meta: Record<string, string> = {}

    const set = (dst: Record<string, string>, label: string, value: string | number | null | undefined) => {
      if (value === null || value === undefined) return
      const s = String(value).trim()
      if (!s || s === '—') return
      dst[label] = s
    }
    const eur = (n: unknown) => {
      const num = typeof n === 'number' ? n : parseFloat(String(n ?? 0))
      return Number.isFinite(num) && num > 0
        ? `€${num.toLocaleString('it-IT', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
        : ''
    }
    const fmtDate = (d: string, t: string) => {
      if (!d) return ''
      const [y, mo, da] = d.split('-')
      return y && mo && da ? `${da}/${mo}/${y}${t ? ` ${t}` : ''}` : `${d}${t ? ` ${t}` : ''}`
    }

    // Operazione
    set(operation, 'Tipo operazione', editingId ? 'Modifica prenotazione noleggio' : 'Nuova prenotazione noleggio')
    if (editingId) set(operation, 'Riferimento', `DR7-${editingId.slice(0, 8).toUpperCase()}`)

    // Cliente
    const cust = customers.find(c => c.id === formData.customer_id)
    const newFullName = `${newCustomerData?.nome || ''} ${newCustomerData?.cognome || ''}`.trim()
    const customerName = newCustomerMode
      ? (newFullName || newCustomerData?.denominazione || '')
      : (cust?.full_name || '')
    const customerEmail = newCustomerMode ? (newCustomerData?.email || '') : (cust?.email || '')
    const customerPhone = newCustomerMode ? (newCustomerData?.telefono || '') : (cust?.phone || '')
    set(customerSec, 'Nome', customerName)
    set(customerSec, 'Email', customerEmail)
    set(customerSec, 'Telefono', customerPhone)

    // Fascia cliente (se classificata)
    if (customerTier) {
      const fasciaLabel = customerTier.tier === 'TIER_2' ? 'A'
        : customerTier.tier === 'TIER_1' ? 'B'
        : 'Bloccata'
      const ageLic = customerTier.reason ? ` — ${customerTier.reason}` : ''
      set(customerSec, 'Fascia cliente', `${fasciaLabel}${ageLic}`)
    }
    // Patente (se presente sul cliente selezionato)
    if (cust) {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const c = cust as any
      const patNum = c.patente || c.numero_patente || c.metadata?.patente?.numero
      const patScad = c.scadenza_patente || c.data_scadenza_patente || c.metadata?.patente?.scadenza
      if (patNum) {
        const scadStr = patScad ? ` (scadenza ${new Date(patScad).toLocaleDateString('it-IT')})` : ''
        set(customerSec, 'Patente', `${patNum}${scadStr}`)
      }
    }

    // Veicolo + targa
    const veh = vehicles.find(v => v.id === formData.vehicle_id)
    if (veh) {
      set(operation, 'Veicolo', `${veh.display_name}${veh.plate ? ` (${veh.plate})` : ''}`)
    }
    // Date ritiro/riconsegna + giorni
    set(operation, 'Ritiro', fmtDate(formData.pickup_date, formData.pickup_time))
    set(operation, 'Riconsegna', fmtDate(formData.return_date, formData.return_time))
    if (formData.pickup_date && formData.pickup_time && formData.return_date && formData.return_time) {
      const p = new Date(`${formData.pickup_date}T${formData.pickup_time}:00`)
      const r = new Date(`${formData.return_date}T${formData.return_time}:00`)
      if (!isNaN(p.getTime()) && !isNaN(r.getTime()) && r > p) {
        const diffH = (r.getTime() - p.getTime()) / (1000 * 60 * 60)
        const days = Math.ceil(diffH / 24)
        set(operation, 'Giorni noleggio', String(days))
      }
    }
    // Luogo ritiro
    set(operation, 'Luogo ritiro', formData.pickup_location || '')
    // Importi
    const totEur = eur(formData.total_amount)
    if (totEur) set(operation, 'Importo totale', totEur)
    if (formData.deposit_status === 'no_cauzione') {
      set(operation, 'Cauzione', 'No Cauzione')
    } else {
      const depEur = eur(formData.deposit)
      if (depEur) set(operation, 'Cauzione richiesta', depEur)
    }
    set(operation, 'Metodo pagamento', formData.payment_method || '')
    set(operation, 'Stato pagamento', formData.payment_status || '')
    // Assicurazione: mostra il NOME leggibile (es. "Kasko Base"), non l'id
    // Pro grezzo (es. "kfxsmueq"). getInsuranceNameById cerca l'opzione in
    // TUTTE le categorie/fasce, quindi risolve anche se l'id selezionato
    // appartiene a una fascia diversa da quella di default.
    const rawIns = formData.insurance_option || ''
    const insDisplay = (rentalConfig ? getInsuranceNameById(rentalConfig, rawIns) : null) || ''
    set(operation, 'Assicurazione', insDisplay)

    // Meta — operatore + timestamp
    const operatorEmail = typeof window !== 'undefined' ? (sessionStorage.getItem('admin-email') || null) : null
    if (operatorEmail) set(meta, 'Operatore', operatorEmail)
    set(meta, 'Data richiesta', new Date().toLocaleString('it-IT', { timeZone: 'Europe/Rome', day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' }))

    // Append extras come motivazioni in `gate` (sezione rossa
    // evidenziata — la direzione legge per prima il PERCHE' dell'OTP)
    // Append extras
    for (const e of extras) {
      if (e && e.label && e.value) set(gate, e.label, e.value)
    }
    return { gate, customer: customerSec, operation, meta }
  }

  // 2026-05-18: AUTO-RESUME del save dopo approvazione OTP.
  // Se un gate ha messo pendingSubmitRef e poi e' arrivato l'approve
  // (overrideCodes contiene almeno un nuovo codice), ri-firiamo subito
  // processBookingSubmission — niente piu' "infinity loop" dove l'admin
  // dopo OK alla modale doveva ri-cliccare Salva.
  // I codici extra del combo vengono marchiati in markCodesApproved
  // dentro onOverrideApproved.
  // Safety guards:
  //  - showForm: solo se il form e' aperto (no resume su form chiuso)
  //  - !submitLockRef.current: evita doppio submit se gia' in corso
  //  - overrideCodes.size > 0: deve esserci almeno una approvazione
  useEffect(() => {
    const pending = pendingSubmitRef.current
    if (!pending) return
    if (overrideCodes.size === 0) return
    if (!showForm) return
    if (submitLockRef.current || isSubmitting) return
    pendingSubmitRef.current = null
    processBookingSubmission(pending.skipValidation, pending.overrideCustomerId)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [overrideCodes, showForm])

  // 2026-07-18: AUTO-RESUME della CANCELLAZIONE dopo approvazione OTP.
  // Prima l'admin inseriva l'OTP ma la prenotazione RESTAVA: handleDeleteBooking
  // usciva dopo aver aperto la modal e nessuno la ri-lanciava. Ora, quando arriva
  // l'approvazione (booking.delete in overrideCodes), ripartiamo da soli.
  useEffect(() => {
    const pending = pendingDeleteRef.current
    if (!pending) return
    if (!hasOverride('booking.delete')) return
    pendingDeleteRef.current = null
    handleDeleteBooking(pending.bookingId, pending.bookingType)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [overrideCodes])

  // Missing Data Modal State
  const [showMissingDataModal, setShowMissingDataModal] = useState(false)
  const [missingFields, setMissingFields] = useState<string[]>([])
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const [tempCustomerData, setTempCustomerData] = useState<any>(null)
  const [currentValidationBooking, setCurrentValidationBooking] = useState<Booking | null>(null)
  const [validationContext, setValidationContext] = useState<'contract' | 'invoice' | 'booking'>('contract')
  // La prenotazione su cui si e' fermato il contratto per dati mancanti:
  // serve al bottone "Genera comunque" del popup.
  const [contrattoDaGenerareComunque, setContrattoDaGenerareComunque] = useState<{ booking: Booking; opts?: { reconduct?: boolean; resign?: boolean } } | null>(null)
  const [kaskoDaModificare, setKaskoDaModificare] = useState(false)


  // Delete Confirmation Modal State

  const [selectedBooking, setSelectedBooking] = useState<Booking | null>(null)
  const [generatingContract, setGeneratingContract] = useState(false)
  const [autoProntaSending, setAutoProntaSending] = useState(false)
  const autoProntaLockRef = useRef<Set<string>>(new Set())
  const [fotoInviataSending, setFotoInviataSending] = useState(false)
  const fotoInviataLockRef = useRef<Set<string>>(new Set())
  // 26/10/2026 (direzione): "Gadget" = WhatsApp "gadget DR7 in omaggio", una
  // volta per PERSONA su qualunque servizio (come la recensione). gadgetPersone
  // = chiavi telefono/email di chi l'ha gia' ricevuto, da tutte le prenotazioni.
  const [gadgetSending, setGadgetSending] = useState(false)
  const gadgetLockRef = useRef<Set<string>>(new Set())
  const [gadgetPersone, setGadgetPersone] = useState<Set<string>>(new Set())
  // 07/11/2026: identita' per id cliente (scheda/account), mai per telefono o
  // nome; email esatta solo senza id e se di una sola scheda. Stesso insieme
  // della tab Lavaggi (utils/inviaGadget.clientiConGadget), cosi' un gadget
  // mandato da un servizio risulta inviato anche sull'altro.
  const caricaGadgetPersone = useCallback(async (): Promise<Set<string>> => {
    const chiavi = await clientiConGadget()
    setGadgetPersone(chiavi)
    return chiavi
  }, [])
  useEffect(() => { caricaGadgetPersone().catch(e => console.warn('[gadget] caricamento invii falliti:', e?.message)) }, [caricaGadgetPersone])
  const gadgetGiaInviato = (b: Booking): boolean => gadgetGiaInviatoA(b, gadgetPersone)
  // Pre-auth disabled — Nexi capture not supported via Pay by Link API

  const isInitialEditLoad = useRef(false)
  // Contatore di richieste per la classificazione Fascia: impedisce alle fetch
  // lente di sovrascrivere il tier del cliente attualmente selezionato.
  const customerTierRequestRef = useRef(0)
  const [generatingInvoice, setGeneratingInvoice] = useState(false)
  const [newSecondDriverMode, setNewSecondDriverMode] = useState(false)
  const [newGaranteMode, setNewGaranteMode] = useState(false)
  const [targaLoading, setTargaLoading] = useState(false)

  // Extend Booking Modal State
  const [showExtendModal, setShowExtendModal] = useState(false)
  const [extendingBooking, setExtendingBooking] = useState<Booking | null>(null)
  const [extendData, setExtendData] = useState({
    new_return_date: '',
    new_return_time: '10:00',
    additional_amount: '0',
    extension_payment_status: 'pending' as 'paid' | 'pending' | 'nexi_pay_by_link',
    extension_payment_method: '',
    link_expiration_hours: '1',
    notes: '',
    extension_km_added: '',
    extension_unlimited_km: false,
    // 2026-07-16: come la "Conferma Prenotazione" del noleggio normale. Se
    // spuntata, il contratto RICONDOTTO (gia firmato, nuove date) parte SUBITO
    // anche se l'estensione non e' ancora pagata (il cliente ha gia l'auto).
    conferma: false
  })
  const [isExtending, setIsExtending] = useState(false)

  // Add custom scrollbar styles
  const scrollbarStyle = `
    .custom-scrollbar::-webkit-scrollbar {
      height: 8px;
    }
    .custom-scrollbar::-webkit-scrollbar-track {
      background: var(--color-theme-bg-secondary);
      border-radius: 10px;
    }
    .custom-scrollbar::-webkit-scrollbar-thumb {
      background: var(--color-theme-border);
      border-radius: 10px;
    }
    .custom-scrollbar::-webkit-scrollbar-thumb:hover {
      background: var(--color-theme-text-muted);
    }
  `

  const [formData, setFormData] = useState({
    customer_id: '',
    vehicle_id: '',
    start_at: '',
    end_at: '',
    pickup_date: '',
    pickup_time: getNext15MinuteTime(),
    return_date: '',
    return_time: '10:00',
    pickup_location: 'dr7_office',
    dropoff_location: 'dr7_office',
    status: 'pending',
    source: 'admin',
    total_amount: '0',
    amount_paid: '0',
    payment_status: 'unpaid',
    // 2026-06-03: il default NON deve essere "Nexi Pay by Link". Pre-selezionare
    // il pay-by-link faceva sì che ogni prenotazione non modificata tentasse di
    // inviare un link di pagamento (anche "Da Saldare Contanti" → errore "Totale
    // non valido per generare il link"). Il link parte SOLO se l'admin sceglie
    // esplicitamente un metodo pay-by-link (gate isNexiPayByLink).
    payment_method: 'Contanti',
    currency: 'EUR',
    // 2nd Driver - Required fields for contract generation validation
    has_second_driver: false,
    second_driver_id: '',
    second_driver_name: '',
    second_driver_surname: '',
    second_driver_codice_fiscale: '',
    second_driver_sesso: '',
    second_driver_indirizzo: '',
    second_driver_cap: '',
    second_driver_citta: '',
    second_driver_provincia: '',
    second_driver_birth_date: '',
    second_driver_birth_place: '',
    second_driver_birth_provincia: '',
    second_driver_phone: '',
    second_driver_email: '',
    second_driver_license_type: '',
    second_driver_license_number: '',
    second_driver_license_issued_by: '',
    second_driver_license_issue_date: '',
    second_driver_license_expiry: '',
    // 2026-05-29: Garante / Fideiussore Solidale (max 3).
    // Field names FROZEN per direzione (Adobe Acrobat PDF autofill).
    // DO NOT rename — usati in booking_details.guarantors[].* alla save
    // e mappati 1:1 ai field name del PDF contratto fideiussione.
    garante_count: 0 as 0 | 1 | 2 | 3,
    // Guarantor 1
    garante_1_nome_cognome: '',
    garante_1_codice_fiscale: '',
    garante_1_sesso: '',
    garante_1_indirizzo: '',
    garante_1_cap: '',
    garante_1_citta: '',
    garante_1_provincia: '',
    garante_1_data_nascita: '',
    garante_1_citta_nascita: '',
    garante_1_provincia_nascita: '',
    garante_1_telefono: '',
    garante_1_email: '',
    // Guarantor 2
    garante_2_nome_cognome: '',
    garante_2_codice_fiscale: '',
    garante_2_sesso: '',
    garante_2_indirizzo: '',
    garante_2_cap: '',
    garante_2_citta: '',
    garante_2_provincia: '',
    garante_2_data_nascita: '',
    garante_2_citta_nascita: '',
    garante_2_provincia_nascita: '',
    garante_2_telefono: '',
    garante_2_email: '',
    // Guarantor 3
    garante_3_nome_cognome: '',
    garante_3_codice_fiscale: '',
    garante_3_sesso: '',
    garante_3_indirizzo: '',
    garante_3_cap: '',
    garante_3_citta: '',
    garante_3_provincia: '',
    garante_3_data_nascita: '',
    garante_3_citta_nascita: '',
    garante_3_provincia_nascita: '',
    garante_3_telefono: '',
    garante_3_email: '',
    // Kasko & Deposit
    // Vuota: l'assicurazione la porta la Centralina Pro quando si sceglie il
    // veicolo. Nessun valore di partenza inventato qui.
    insurance_option: '' as KaskoTier,
    // Prezzo e franchigie concordati per QUESTA prenotazione: non toccano il
    // listino di Centralina Pro. Vedi utils/kaskoUnaVolta.ts.
    kasko_una_volta: null as KaskoUnaVolta | null,
    deposit: '0',
    deposit_status: 'da_incassare' as 'da_incassare' | 'incassata' | 'no_cauzione',
    // Canonical id of the Centralina Pro option chosen by the admin. Drives
    // the deposit amount + per-day surcharge that go into the booking total.
    deposit_option_id: '' as string,
    // 2026-05-27: Cauzione Veicoli opt-in (+€20/g default, override da
    // Centralina Pro). Allineato a PreventiviTab.form.include_cauzione_veicoli.
    // Quando attivo, la fee entra nel calcolo coefficiente se
    // automations.coefficient_cauzione_veicoli e' ON, altrimenti passa a
    // listino.
    include_cauzione_veicoli: false,
    // KM Overage Fee
    km_overage_fee: '', // si popola da Centralina quando si seleziona il veicolo
    unlimited_km: false,
    km_limit: DEFAULT_KM_LIMIT, // Default KM limit when not unlimited
    // 15/12/2026: condizioni di consegna stampate sul contratto.
    vedere_quadro_strumenti: true,
    km_consegna: '',
    carburante_riconsegna: '',
    // null = il predefinito di Centralina Pro > Territorio consentito.
    territorio: null as ReturnType<typeof territorioPrenotazione>,
    // 2026-05-16: pacchetto KM extra (legacy single-select, mantenuti per
    // compat con vecchio codice). I nuovi flussi usano km_packages sotto.
    km_package_id: '' as string,
    km_package_qty: 1 as number,
    // 2026-05-16 multi-select cumulativo: Map pkgId → qty. Quando
    // >= 1 entry > 0, i pacchetti si SOMMANO. Esclusivo con unlimited_km.
    km_packages: {} as Record<string, number>,
    // ── Noleggio Mare ──────────────────────────────────────────────────
    // 25/08/2026: skipper, patente nautica e passeggeri esistevano solo nella
    // vecchia MareBookingModal, che dal 14/08 non e' piu' montata: erano spariti
    // dal form senza che nessuno lo dicesse. Ripristinati qui con le STESSE
    // chiavi in booking_details (con_skipper / patente_nautica / passengers),
    // cosi' le prenotazioni salvate dalla vecchia modale si riaprono complete.
    // Visibili solo su boat_rental: un'auto non ha uno skipper.
    con_skipper: true,
    patente_nautica: { tipo: '', numero: '', emessa_da: '', rilascio: '', scadenza: '' } as Record<string, string>,
    passengers: [] as { name: string; phone: string }[],
    // Home Delivery & Pickup
    delivery_enabled: false,
    delivery_street: '',
    delivery_city: '',
    delivery_zip: '',
    delivery_province: '',
    delivery_notes: '',
    delivery_fee: '0',
    pickup_enabled: false,
    pickup_street: '',
    pickup_city: '',
    pickup_zip: '',
    pickup_province: '',
    pickup_notes: '',
    pickup_fee: '0',
    notes: '',
    // Experience Services & DR7 Flex
    experience_services: {} as Record<string, number>,
    dr7_flex: false,
    // Cauzione Auto (Vehicle as Security Deposit)
    cauzione_auto: false,
    cauzione_targa: '',
    cauzione_targa_year: '',
    cauzione_targa_brand: '',
    cauzione_targa_model: '',
    cauzione_telaio: '',
    cauzione_proprietario_tipo: 'guidatore' as 'guidatore' | 'diverso',
    garante_customer_id: '',
    garante_nome: '',
    garante_cognome: '',
    garante_codice_fiscale: '',
    garante_sesso: '',
    garante_indirizzo: '',
    garante_cap: '',
    garante_citta: '',
    garante_provincia: '',
    garante_birth_date: '',
    garante_birth_place: '',
    garante_birth_provincia: '',
    garante_phone: '',
    garante_email: '',
  })

  // Carica la lista autisti quando il luogo di ritiro o riconsegna NON e' la
  // sede DR7 (serve un autista per quel tratto).
  useEffect(() => {
    if ((formData.pickup_location !== 'dr7_office' || formData.dropoff_location !== 'dr7_office') && autisti.length === 0 && !autistiLoading) {
      loadAutisti()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [formData.pickup_location, formData.dropoff_location])

  // Revenue Management — dynamic price suggestion (uses PricingTrace from backend)
  const [revenueSuggestion, setRevenueSuggestion] = useState<{
    finalTotalEur: number; finalDailyRateEur: number; rentalDays: number
    selectedBaseRateEur: number; selectedBaseRateSource: string
    breakdown: { label: string; coeff: number; description: string }[]
    occupancyPct: number; mode: string; enabled: boolean
    minHit: boolean; maxHit: boolean
    minPrice?: number | null; maxPrice?: number | null
    vehicleName: string; category: string
  } | null>(null)
  const [revenueLoading, setRevenueLoading] = useState(false)
  const [revenueExpanded, setRevenueExpanded] = useState(false)

  // --- Driver Tier Classification ---
  const [customerTier, setCustomerTier] = useState<TierClassification | null>(null)

  // ── Credit Wallet del cliente ────────────────────────────────────────
  // 15/09/2026: scegliendo "Credit Wallet" come metodo di pagamento, l'importo
  // esce davvero dal wallet del cliente — lo fa il database al salvataggio
  // (trigger trg_dr7_wallet_sync_prenotazione). Qui si mostra il saldo PRIMA,
  // perche' l'operatore deve sapere cosa sta per prelevare e da chi. Si legge
  // solo quando serve: cliente scelto + metodo wallet.
  const [saldoWallet, setSaldoWallet] = useState<SaldoWallet | null>(null)
  const [saldoWalletInCaricamento, setSaldoWalletInCaricamento] = useState(false)
  // Popup di blocco: credito wallet insufficiente. Vedi il gate in handleSubmit.
  const [walletInsufficiente, setWalletInsufficiente] = useState<{ saldo: number; dovuto: number } | null>(null)
  const metodoEWallet = isCreditWallet(formData.payment_method)

  // 17/09/2026 (direzione): il prelievo dal Credit Wallet va autorizzato dal
  // CLIENTE con un codice ricevuto via email. La richiesta parte appena si
  // sceglie "Credit Wallet", per il totale, anche con stato "Da saldare"
  // (hook condiviso useAutorizzazioneWallet, lo stesso di tutte le schermate).
  // Il ref serve al salvataggio, che legge l'autorizzazione dopo un await.
  const autWallet = useAutorizzazioneWallet({ onEmailSalvata: () => { loadData() } })
  const [autorizzazioneWallet, setAutorizzazioneWallet] = useState<AutorizzazioneWallet | null>(null)
  const autorizzazioneWalletRef = useRef<AutorizzazioneWallet | null>(null)
  const aggiornaAutorizzazioneWallet = (v: AutorizzazioneWallet | null) => {
    autorizzazioneWalletRef.current = v
    setAutorizzazioneWallet(v)
  }
  // In modifica il database preleva solo la differenza: quello gia' addebitato
  // a questa prenotazione non va autorizzato una seconda volta.
  const [giaAddebitatoWallet, setGiaAddebitatoWallet] = useState(0)
  useEffect(() => {
    let annullato = false
    if (!editingId || !metodoEWallet) { setGiaAddebitatoWallet(0); return }
    leggiMovimentoWallet(editingId).then(m => { if (!annullato) setGiaAddebitatoWallet(m.addebitato || 0) })
    return () => { annullato = true }
  }, [editingId, metodoEWallet])
  const chiediAutorizzazioneWallet = async (metodo: string, datiForm: typeof formData = formData) => {
    const cliente = customers.find(c => c.id === datiForm.customer_id)
    const esito = await autWallet.chiediSeWallet(metodo, {
      cliente: { customerId: datiForm.customer_id || null, email: cliente?.email || null },
      customerName: cliente?.full_name,
      totaleEur: parseFloat(datiForm.total_amount || '0') || 0,
      bookingId: editingId,
      bookingDetails: editingBookingRef.current?.booking_details || null,
    })
    if (esito) aggiornaAutorizzazioneWallet(esito)
    return esito
  }

  useEffect(() => {
    let annullato = false
    if (!metodoEWallet || !formData.customer_id) {
      setSaldoWallet(null)
      setSaldoWalletInCaricamento(false)
      return
    }
    setSaldoWalletInCaricamento(true)
    // Il servizio conta: un credito vincolato al Lavaggio non paga un
    // noleggio Terra, e viceversa.
    leggiSaldoWallet(formData.customer_id, serviceType, formData.vehicle_id).then(r => {
      if (annullato) return
      setSaldoWallet(r)
      setSaldoWalletInCaricamento(false)
    })
    return () => { annullato = true }
  }, [metodoEWallet, formData.customer_id, serviceType, formData.vehicle_id])

  // 16/09/2026: la ricerca cliente propone SOLO i clienti presenti in Lead.
  // `customers` contiene anche quelli ricavati dalle prenotazioni passate
  // (servono a riempire nomi e telefoni in tabella): senza questo filtro un
  // cliente eliminato dalla Lead ricompariva in "Cerca Cliente".
  // Restano i clienti gia' scelti nella prenotazione aperta, cosi' in modifica
  // il nome resta visibile. Se l'anagrafica non e' arrivata si usa tutto.
  const customersPerRicerca = useMemo(() => {
    if (!customers.some(c => c.inLead)) return customers
    const selezionati = new Set([formData.customer_id, formData.second_driver_id, formData.garante_customer_id].filter(Boolean))
    return customers.filter(c => c.inLead || selezionati.has(c.id))
  }, [customers, formData.customer_id, formData.second_driver_id, formData.garante_customer_id])

  // ── PREVENDITE (04/11/2026) ─────────────────────────────────────────
  // Il trigger trg_prevendita_scala_da_prenotazione scala l'utilizzo SOLO se
  // booking_details.prevendita_cliente_id e' scritto. Il sito lo scriveva,
  // il gestionale no: le prenotazioni fatte qui per un cliente con una
  // prevendita non scalavano niente (Runchina, "Macan gts Runchina").
  // Qui l'operatore vede le prevendite spendibili del cliente sul veicolo
  // scelto e puo' usarne una: noleggio/lavaggio/assicurazione compresa a zero
  // come sul sito, vincoli decisi dal database (prevendita_verifica).
  // Cliente abbinato per id / user_id / email esatta, MAI per nome.
  const [prevenditeCliente, setPrevenditeCliente] = useState<PrevenditaCliente[]>([])
  const [prevenditaScelta, setPrevenditaScelta] = useState<PrevenditaCliente | null>(null)
  // ok: null = verifica in corso o non fatta; true = il database la accetta.
  const [prevenditaVerifica, setPrevenditaVerifica] = useState<{ ok: boolean | null; errore: string | null; giaScalata: boolean }>({ ok: null, errore: null, giaScalata: false })
  const [prevenditaCopertura, setPrevenditaCopertura] = useState(0)
  // Prevendita gia' scritta sulla prenotazione aperta in modifica.
  const prevenditaOriginaleIdRef = useRef<string | null>(null)
  // In modifica il totale si ricalcola solo se l'operatore ha toccato la
  // prevendita (non quando la si ricarica aprendo la prenotazione).
  const prevenditaToccataRef = useRef(false)
  const ultimaPrevenditaPrezzataRef = useRef<string | null>(null)
  // Valori del form prima di "Usa prevendita": togliendola si rimettono.
  const primaDellaPrevenditaRef = useRef<{ unlimited_km: boolean; km_limit: string; insurance_option: string } | null>(null)
  // La prevendita entra nel prezzo solo quando il database l'ha accettata.
  const prevenditaApplicata = (!isAltroBusiness && prevenditaScelta && prevenditaVerifica.ok === true) ? prevenditaScelta : null
  // Per il calcolo che arriva in ritardo (calculate-dynamic-price): legge il
  // valore di ADESSO, non quello di quando la richiesta e' partita.
  const prevenditaApplicataRef = useRef<PrevenditaCliente | null>(null)
  prevenditaApplicataRef.current = prevenditaApplicata

  // Km dei pacchetti km scelti nel form (id -> quantita').
  const kmDaPacchettiForm = (kmPkgs: Record<string, number> | undefined, categoria?: string) => {
    if (!kmPkgs || Object.keys(kmPkgs).length === 0) return 0
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const pkgsByCat = (rentalConfig as any)?.pacchetti_km as Record<string, Array<{ id: string; km: number }>> | undefined
    let tot = 0
    for (const pkg of resolvePacchetti(categoria, pkgsByCat)) {
      const q = Number(kmPkgs[pkg.id]) || 0
      if (q > 0) tot += Number(pkg.km || 0) * q
    }
    return tot
  }

  // Carica le prevendite del cliente valide per il veicolo scelto.
  useEffect(() => {
    let annullato = false
    if (isAltroBusiness || !formData.customer_id || !formData.vehicle_id) {
      setPrevenditeCliente([])
      if (!formData.customer_id || isAltroBusiness) setPrevenditaScelta(null)
      return
    }
    const veicolo = vehicles.find(v => v.id === formData.vehicle_id)
    const cliente = customers.find(c => c.id === formData.customer_id)
    ;(async () => {
      const { data: scheda } = await supabase
        .from('customers_extended')
        .select('id, user_id, email')
        .eq('id', formData.customer_id)
        .maybeSingle()
      const tutte = await caricaPrevenditeCliente({
        ids: [formData.customer_id, scheda?.user_id],
        email: scheda?.email || cliente?.email || null,
      })
      let spendibili = prevenditeSpendibili(tutte, formData.vehicle_id, veicolo?.display_name)
      // In modifica la prevendita gia' legata resta selezionabile anche se ha
      // finito gli utilizzi: l'ultimo l'ha consumato proprio questa prenotazione.
      const originaleId = prevenditaOriginaleIdRef.current
      if (originaleId && !spendibili.some(p => p.id === originaleId)) {
        const originale = tutte.find(p => p.id === originaleId) || await caricaPrevendita(originaleId)
        if (originale && valePerVeicolo(originale, formData.vehicle_id, veicolo?.display_name)) {
          spendibili = [originale, ...spendibili]
        }
      }
      if (annullato) return
      setPrevenditeCliente(spendibili)
      setPrevenditaScelta(prev => {
        if (prev) return spendibili.find(p => p.id === prev.id) || null
        if (originaleId) return spendibili.find(p => p.id === originaleId) || null
        return null
      })
    })()
    return () => { annullato = true }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [formData.customer_id, formData.vehicle_id, isAltroBusiness, vehicles.length, editingId])

  // Verdetto del database a ogni cambio di prevendita, date o veicolo.
  useEffect(() => {
    let annullato = false
    if (!prevenditaScelta || !formData.pickup_date || !formData.return_date) {
      setPrevenditaVerifica({ ok: null, errore: null, giaScalata: false })
      return
    }
    setPrevenditaVerifica({ ok: null, errore: null, giaScalata: false })
    const veicolo = vehicles.find(v => v.id === formData.vehicle_id)
    ;(async () => {
      // Prenotazione in modifica che ha gia' scalato questo utilizzo: il
      // database non lo riscalera' (prevendita_usa e' idempotente per
      // prenotazione) e la verifica conterebbe due volte lo stesso utilizzo.
      if (editingId && prevenditaScelta.id === prevenditaOriginaleIdRef.current && await prenotazioneGiaScalata(editingId)) {
        if (!annullato) setPrevenditaVerifica({ ok: true, errore: null, giaScalata: true })
        return
      }
      const esito = await verificaPrevendita({
        prevenditaClienteId: prevenditaScelta.id,
        dataInizio: formData.pickup_date,
        dataFine: formData.return_date,
        vehicleId: formData.vehicle_id || null,
        veicoloNome: veicolo?.display_name || null,
      })
      if (annullato) return
      setPrevenditaVerifica({ ok: !!esito.ok, errore: esito.ok ? null : (esito.errore || 'Prevendita non utilizzabile per queste date'), giaScalata: false })
    })()
    return () => { annullato = true }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [prevenditaScelta?.id, formData.pickup_date, formData.return_date, formData.vehicle_id, editingId])

  const usaPrevenditaNelForm = (pc: PrevenditaCliente) => {
    prevenditaToccataRef.current = true
    // Scelta esplicita sul prezzo: il totale scritto a mano non vale piu'.
    setTotalLock(false)
    setPrevenditaScelta(pc)
    const veicolo = vehicles.find(v => v.id === formData.vehicle_id)
    setFormData(prev => {
      if (!primaDellaPrevenditaRef.current) {
        primaDellaPrevenditaRef.current = { unlimited_km: prev.unlimited_km, km_limit: prev.km_limit, insurance_option: prev.insurance_option }
      }
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const updates: any = {}
      const km = kmConPrevendita(pc, kmDaPacchettiForm(prev.km_packages as Record<string, number>, veicolo?.category))
      if (km === 'illimitati') updates.unlimited_km = true
      else if (typeof km === 'number') { updates.unlimited_km = false; updates.km_limit = String(km) }
      // Assicurazione compresa nel pacchetto: si seleziona quella (come il sito).
      if (pc.assicurazione_inclusa && veicolo) {
        const opts = getInsuranceOptions(veicolo, customerTier?.tier, configOverlay, rentalConfig) as Array<{ id: string; label?: string; name?: string }>
        const compresa = opts.find(o => stessaAssicurazione(o.label || o.name, pc.assicurazione_inclusa))
        if (compresa?.id) updates.insurance_option = compresa.id
      }
      return { ...prev, ...updates }
    })
  }

  const togliPrevenditaDalForm = () => {
    prevenditaToccataRef.current = true
    // Scelta esplicita sul prezzo: il totale scritto a mano non vale piu'.
    setTotalLock(false)
    setPrevenditaScelta(null)
    const prima = primaDellaPrevenditaRef.current
    primaDellaPrevenditaRef.current = null
    if (prima) setFormData(prev => ({ ...prev, ...prima }))
  }

  // --- Centralina Config Overlay ---
  // Loads pricing from Supabase config. Falls back to hardcoded defaults.
  const { config: rentalConfig } = useRentalConfig(serviceType)
  const configOverlay = useMemo(() => buildConfigOverlay(rentalConfig), [rentalConfig])

  // ── Centralina Pro live read for No-Cauzione surcharge ────────────────
  // Mirrors the lookup added to PreventiviTab. Reads
  //   centralina_pro_config.deposits[category][fascia][residente|non_residente]
  // matches a "Nessuna cauzione" option by id OR by label, and falls back
  // to configOverlay.noCauzionePerDay if Pro doesn't have it set. Subscribes
  // to realtime updates so a price edit in CentralinaProTab live-updates
  // the booking form without a reload.
  const SARDEGNA_PROVINCES = useMemo(() => new Set(['CA', 'NU', 'OR', 'SS', 'SU', 'OG', 'OT', 'CI', 'VS']), [])

  const [customerProvincia, setCustomerProvincia] = useState<string>('')
  // 17/09/2026 (direzione): la residenza deve arrivare da sola dall'indirizzo.
  // Prima la chiamata partiva con fetch() senza login: get-customer rispondeva
  // 401, la provincia restava vuota e il form diceva SEMPRE "Residente".
  // Ora: provincia dell'anagrafica, altrimenti quella scritta nell'indirizzo,
  // altrimenti il CAP (07/08/09 = Sardegna).
  const provinciaDaAnagrafica = (cust: { provincia_residenza?: string; provincia?: string; indirizzo?: string; codice_postale?: string; cap?: string } | null | undefined): string => {
    const diretta = String(cust?.provincia_residenza || cust?.provincia || '').toUpperCase().trim()
    if (diretta) return diretta
    const parti = scomponiIndirizzo(cust?.indirizzo)
    if (parti?.provincia) return parti.provincia
    const cap = String(cust?.codice_postale || cust?.cap || parti?.cap || '').trim()
    if (/^\d{5}$/.test(cap)) return /^0[789]/.test(cap) ? 'SU' : 'ALTRO'
    return ''
  }

  // 2026-05-30: admin override sulla residenza per la cauzione. La direzione
  // si lamentava che la label "Residente" usciva sempre, anche per clienti
  // chiaramente non residenti (provincia non in customers_extended, o
  // cliente non sardo). Adesso:
  //  - 'auto' (default): deriva dalla provincia del cliente
  //    (vuota → fallback 'residente' come prima, compatibile con PreventiviTab)
  //  - 'residente' / 'non_residente': override esplicito dell'admin
  // Il toggle e' visibile sotto la label cauzione.
  type ResidencyOverride = 'auto' | 'residente' | 'non_residente'
  const [residencyOverride, setResidencyOverride] = useState<ResidencyOverride>('auto')
  // Reset override quando cambia cliente — il nuovo cliente puo' avere
  // residenza diversa, non vogliamo trascinare l'override del precedente.
  useEffect(() => { setResidencyOverride('auto') }, [formData.customer_id])
  const isResidenteSardegnaAuto = customerProvincia ? SARDEGNA_PROVINCES.has(customerProvincia) : true
  const isResidenteSardegna = residencyOverride === 'auto'
    ? isResidenteSardegnaAuto
    : residencyOverride === 'residente'

  const [proDeposits, setProDeposits] = useState<Record<string, unknown> | null>(null)
  // Flags da Centralina Pro > Automazioni > Inclusione Coefficiente.
  // Per ogni extra: ON = entra nel subtotale clamp-eligible (× coefficiente),
  // OFF = venduto a listino e sommato dopo (come experience / location fees).
  // Default: KM Illimitati escluso, tutti gli altri inclusi (storico).
  type ProAutomations = {
    coefficient_unlimited_km?: boolean
    coefficient_insurance?: boolean
    coefficient_lavaggio?: boolean
    coefficient_no_cauzione?: boolean
    coefficient_second_driver?: boolean
    coefficient_dr7_flex?: boolean
    coefficient_cauzione_veicoli?: boolean
    // 2026-05-27: nuovi toggle per voci prima sempre-escluse.
    coefficient_km_packages?: boolean
    coefficient_experience?: boolean
    coefficient_delivery?: boolean
    coefficient_pickup?: boolean
    // 19/09/2026: percentuale della maggiorazione contanti (default 20).
    contanti_surcharge_pct?: number | ''
  }
  type CoeffFlags = {
    unlimited_km: boolean
    insurance: boolean
    lavaggio: boolean
    no_cauzione: boolean
    second_driver: boolean
    dr7_flex: boolean
    cauzione_veicoli: boolean
    km_packages: boolean
    experience: boolean
    delivery: boolean
    pickup: boolean
  }
  const buildCoeffFlags = (a: ProAutomations | undefined): CoeffFlags => ({
    unlimited_km:     !!a?.coefficient_unlimited_km,
    insurance:        a?.coefficient_insurance !== false,
    lavaggio:         a?.coefficient_lavaggio !== false,
    no_cauzione:      a?.coefficient_no_cauzione !== false,
    second_driver:    a?.coefficient_second_driver !== false,
    dr7_flex:         a?.coefficient_dr7_flex !== false,
    cauzione_veicoli: a?.coefficient_cauzione_veicoli !== false,
    km_packages:      !!a?.coefficient_km_packages,
    experience:       !!a?.coefficient_experience,
    delivery:         !!a?.coefficient_delivery,
    pickup:           !!a?.coefficient_pickup,
  })
  const [coeffFlags, setCoeffFlags] = useState<CoeffFlags>(buildCoeffFlags(undefined))
  // 19/09/2026 (direzione): la maggiorazione contanti non e' piu' il 20%
  // scritto in duro qui dentro — si regola da Centralina Pro > Automazioni e
  // vale anche sul preventivo.
  const [pctContanti, setPctContanti] = useState<number>(percentualeContanti(undefined))
  // Regole "modifica su contratto gia' firmato": rifirma o riconduzione, voce
  // per voce. Scritte da Centralina Pro > Contratto & Modifiche. Fino al
  // 2026-08-25 questa config veniva salvata ma NON letta da nessuno: ogni
  // modifica riconduceva, anche il cambio veicolo impostato su "Rifirma".
  //
  // 2026-08-25 (direzione): ogni business ha la SUA configurazione. Questa tab
  // serve Terra ma anche le uscite di Mare/Aria/Soggiorni: leggeva sempre e
  // solo la riga 'main', quindi le regole impostate stando su Noleggio Aria
  // finivano su `business_aria` e non le applicava nessuno. Adesso si legge la
  // riga del business del servizio, con fallback su 'main' voce per voce: chi
  // non ha configurato eredita l'azienda, chi ha configurato viene rispettato.
  const [territorioPredefinito, setTerritorioPredefinito] = useState<Territorio>(TERRITORIO_BASE)
  const [contrattoRegole, setContrattoRegole] = useState<Record<string, ContrattoAzione> | null>(null)
  // 25/08/2026: sezioni del form spente dagli Interruttori ON/OFF di QUESTO
  // business (`booking_form_off` + le sezioni Centralina spente). Fino a oggi
  // quegli interruttori scrivevano in `centralina_pro_config` e nessuno li
  // leggeva: l'operatore spegneva "Servizi Experience" sul Mare e il blocco
  // restava li'. Terra non li usa — il suo form non e' spegnibile a sezioni.
  const [formOff, setFormOff] = useState<Set<string>>(() => new Set())
  const sezioneForm = (id: string) => !formOff.has(id)
  // Blocchi che esistono solo sull'acqua.
  const isMare = serviceType === 'boat_rental'
  // Patente nautica del CLIENTE, presa dall'anagrafica: serve nel caso "senza
  // skipper", dove conduce lui e la patente non si ridigita nella prenotazione.
  const [clienteNautica, setClienteNautica] = useState<{ numero: string; categoria: string; limite: string; abilitazione: string; scadenza: string } | null>(null)
  useEffect(() => {
    if (!isMare || !formData.customer_id) { setClienteNautica(null); return }
    let annullato = false
    ;(async () => {
      const { data } = await supabase
        .from('customers_extended')
        .select('numero_patente_nautica, categoria_patente_nautica, limite_patente_nautica, abilitazione_patente_nautica, scadenza_patente_nautica')
        .eq('id', formData.customer_id)
        .maybeSingle()
      if (annullato) return
      const r = data as Record<string, string | null> | null
      // Senza numero non c'e' patente da mostrare: il resto sarebbe rumore.
      setClienteNautica(r?.numero_patente_nautica ? {
        numero: r.numero_patente_nautica || '',
        categoria: r.categoria_patente_nautica || '',
        limite: r.limite_patente_nautica || '',
        abilitazione: r.abilitazione_patente_nautica || '',
        scadenza: (r.scadenza_patente_nautica || '').slice(0, 10),
      } : null)
    })()
    return () => { annullato = true }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isMare, formData.customer_id])
  const configRowId = businessRowForServiceType(serviceType)
  useEffect(() => {
    let cancelled = false
    type ProCfg = { deposits?: Record<string, unknown>; automations?: ProAutomations; contratto_modifica?: Record<string, ContrattoAzione>; [TERRITORIO_CONFIG_KEY]?: unknown }
    const applica = (business: ProCfg | null, main: ProCfg | null) => {
      const scegli = <T,>(pick: (c: ProCfg) => T | undefined | null): T | null =>
        (business ? pick(business) : null) ?? (main ? pick(main) : null) ?? null
      setProDeposits(scegli<Record<string, unknown>>(c => c.deposits))
      setCoeffFlags(buildCoeffFlags(scegli<ProAutomations>(c => c.automations) || undefined))
      setPctContanti(percentualeContanti(scegli<ProAutomations>(c => c.automations) || undefined))
      setTerritorioPredefinito(normalizzaTerritorio(scegli<unknown>(c => c[TERRITORIO_CONFIG_KEY])))
      setContrattoRegole(scegli<Record<string, ContrattoAzione>>(c => c.contratto_modifica))
      // Gli interruttori del form vivono SOLO sulla riga del business: qui non
      // c'e' fallback su `main`, altrimenti una sezione spenta su Terra
      // sparirebbe anche da Mare e Aria.
      setFormOff(isAltroBusiness
        ? mareFormSectionsOff(business as Record<string, unknown> | null)
        : new Set<string>())
    }
    const leggi = async () => {
      const ids = configRowId === 'main' ? ['main'] : [configRowId, 'main']
      const { data } = await supabase
        .from('centralina_pro_config')
        .select('id, config')
        .in('id', ids)
      if (cancelled) return
      const righe = (data || []) as { id: string; config: ProCfg | null }[]
      const main = righe.find(r => r.id === 'main')?.config || null
      const business = configRowId === 'main' ? main : (righe.find(r => r.id === configRowId)?.config || null)
      applica(business, main)
    }
    leggi()
    // Realtime: il filtro accetta un solo id, e le righe da seguire sono due
    // (business + main). Si ascolta la tabella e si rilegge quando cambia una
    // delle due — la rilettura tiene insieme la precedenza business/main.
    const channel = supabase
      .channel('reservations-deposits')
      .on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'centralina_pro_config' }, (payload) => {
        const id = (payload.new as { id?: string } | undefined)?.id
        if (id === 'main' || id === configRowId) leggi()
      })
      .subscribe()
    return () => { cancelled = true; supabase.removeChannel(channel) }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [configRowId])

  // Full list of cauzione options for the current (vehicle category × fascia × residenza)
  // pulled live from Centralina Pro. Drives the new "Opzione Cauzione" dropdown
  // so the admin sees the exact options Preventivi/Centralina knows about
  // — no more typing the amount blind.
  type ProDepositOption = { id?: string; label?: string; amount?: number | string; surcharge_per_day?: number | string }
  const isNoDepositOpt = (o: ProDepositOption) => {
    if (o.id === 'no_deposit') return true
    const label = String(o.label || '').toLowerCase().trim()
    return /nessuna\s+cauzione|no\s+cauzione|^no_deposit$/i.test(label)
  }

  const depositOptionsForCurrentBooking = useMemo<ProDepositOption[]>(() => {
    if (!proDeposits) return []
    const firstVal = Object.values(proDeposits)[0] as Record<string, unknown> | undefined
    const isOld = !!firstVal && typeof firstVal === 'object'
      && ('residente' in firstVal || 'non_residente' in firstVal)

    const selectedVeh = vehicles.find(v => v.id === formData.vehicle_id)
    const vehCat = String(selectedVeh?.category || '').toLowerCase().trim()

    const fasciaKey = customerTier?.tier === 'TIER_1' ? 'B' : 'A'
    const residencyKey = isResidenteSardegna ? 'residente' : 'non_residente'

    // 2026-05-15: filtra opzioni con is_active === false (toggle ON/OFF
    // Centralina Pro). Default true per backwards compat.
    const filterActive = (opts: ProDepositOption[]): ProDepositOption[] =>
      opts.filter(o => (o as { is_active?: boolean }).is_active !== false)

    if (isOld) {
      const fasciaCfg = (proDeposits[fasciaKey] as { residente?: unknown; non_residente?: unknown } | undefined)
      return filterActive((fasciaCfg?.[residencyKey] as ProDepositOption[]) || [])
    }

    // BUG FIX 2026-05-15: usa la categoria REALE del veicolo (qualunque id
    // l'admin abbia definito in Centralina Pro), con alias storici per
    // 'exotic' ↔ 'supercars'. Prima il codice flatava ogni veicolo in uno
    // dei 3 id legacy ('supercars'/'aziendali'/'urban') — quindi tutte le
    // categorie custom (Suv Luxury, Flotta Aziendale, Hypercar, ecc.)
    // venivano forzate a 'urban' e mostravano le opzioni cauzione sbagliate.
    // 2026-05-30: alias estesi per allinearsi al website (pickDepositOptions
    // in CarBookingWizard). Aggiunti 'supercar' singolare, alias bidirezionali
    // aziendali<->furgone, urban<->utilitaria, e case-insensitive fallback su
    // tutte le keys reali di proDeposits (Centralina Pro accetta nomi categoria
    // con maiuscole/accenti tipo "Hypercar Elitè").
    const aliases: string[] = (vehCat === 'supercars' || vehCat === 'supercar')
      ? ['supercars', 'supercar', 'exotic']
      : vehCat === 'exotic' ? ['exotic', 'supercars', 'supercar']
      : (vehCat === 'aziendali' || vehCat === 'furgone')
        ? ['aziendali', 'furgone']
      : (vehCat === 'urban' || vehCat === 'utilitaria')
        ? ['urban', 'utilitaria']
      : vehCat ? [vehCat] : []
    let catCfg: Record<string, { residente?: unknown; non_residente?: unknown }> | undefined
    for (const key of aliases) {
      const candidate = proDeposits[key] as Record<string, { residente?: unknown; non_residente?: unknown }> | undefined
      if (candidate) { catCfg = candidate; break }
    }
    // Case-insensitive fallback: cerca tra le chiavi reali di proDeposits.
    if (!catCfg && vehCat) {
      const keys = Object.keys(proDeposits)
      const match = keys.find(k => String(k).toLowerCase().trim() === vehCat)
      if (match) catCfg = proDeposits[match] as Record<string, { residente?: unknown; non_residente?: unknown }> | undefined
    }
    const fasciaCfg = catCfg?.[fasciaKey]
    const ownOpts = filterActive(((fasciaCfg?.[residencyKey] as ProDepositOption[]) || []).slice())

    // BUG FIX 2026-05-15: niente piu' auto-borrow di "Nessuna cauzione" da
    // altre categorie. Prima, se questa categoria non aveva no_cauzione, il
    // codice ne prendeva una da un'altra categoria — quindi anche categorie
    // dove l'admin NON voleva mostrare l'opzione no_cauzione finivano per
    // mostrarla con il prezzo di un'altra categoria. Ora ogni categoria
    // mostra SOLO le opzioni che l'admin ha configurato per essa.
    return ownOpts
  }, [proDeposits, vehicles, formData.vehicle_id, customerTier, isResidenteSardegna])

  const noCauzioneResolvedDaily = useMemo(() => {
    const fallback = configOverlay.noCauzionePerDay || 0
    const fromPro = depositOptionsForCurrentBooking.find(isNoDepositOpt)?.surcharge_per_day
    const num = Number(fromPro)
    if (Number.isFinite(num) && num > 0) return num
    return fallback
  }, [depositOptionsForCurrentBooking, configOverlay.noCauzionePerDay])

  // 2026-05-30: Cauzione Veicolo (id canonico 'vehicle_deposit') letto SOLO
  // da Centralina Pro per categoria × fascia × residenza. NIENTE FALLBACK:
  // se l'opzione non e' configurata in Centralina Pro per quella
  // combinazione, il prezzo e' 0 e la checkbox non aggiunge nulla al totale.
  // L'utente vuole che la fonte di verita' sia SEMPRE Centralina Pro, mai
  // €20 di default (che era il motivo dei prezzi sbagliati).
  const isVehicleDepositOpt = (o: ProDepositOption) => {
    if (o.id === 'vehicle_deposit') return true
    const label = String(o.label || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/\s+/g, ' ').trim()
    return /cauzione (con )?(veicolo|auto|macchina)|deposito (con )?(veicolo|auto)|vehicle deposit/.test(label)
  }
  const cauzioneVeicoliResolvedDaily = useMemo(() => {
    const opt = depositOptionsForCurrentBooking.find(isVehicleDepositOpt)
    if (opt) {
      const num = Number(opt.surcharge_per_day)
      // Rispetta il valore configurato (anche 0): se l'opzione esiste e' la
      // sorgente di verita' per quella categoria.
      if (Number.isFinite(num) && num >= 0) return num
    }
    return 0
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [depositOptionsForCurrentBooking])

  // Currently-selected option (from formData.deposit_option_id). Drives the
  // surcharge_per_day applied to the booking total — replaces the previous
  // "only fire when status=no_cauzione" behaviour.
  const selectedDepositOption = useMemo<ProDepositOption | null>(() => {
    const id = formData.deposit_option_id
    if (!id) return null
    return depositOptionsForCurrentBooking.find(o => o.id === id) || null
  }, [depositOptionsForCurrentBooking, formData.deposit_option_id])

  const selectedDepositSurchargePerDay = useMemo(() => {
    // 17/09/2026: la "Cauzione con veicolo" scelta dal menu accende
    // include_cauzione_veicoli, che porta gia' la sua fee giornaliera nel
    // totale (cauzioneVeicoliResolvedDaily). Contarla anche qui la raddoppiava.
    if (selectedDepositOption && isVehicleDepositOpt(selectedDepositOption)) return 0
    const v = Number(selectedDepositOption?.surcharge_per_day)
    return Number.isFinite(v) && v > 0 ? v : 0
  }, [selectedDepositOption])

  // Config-driven price aliases (used throughout the form instead of hardcoded constants)
  const CFG_LAVAGGIO_FEE = configOverlay.lavaggioFee
  // Bound to the live Pro-resolved daily so edits in CentralinaProTab flow through.
  const CFG_NO_CAUZIONE_PER_DAY = noCauzioneResolvedDaily
  const CFG_UNLIMITED_KM = { TIER_1: configOverlay.unlimitedKmTier1, TIER_2: configOverlay.unlimitedKmTier2 }
  // Unlimited KM prices — read from Centralina Pro config by vehicle category.
  // Quando tier è sconosciuto (customer senza data_nascita/patente → classifier
  // non può determinare Fascia), preferisci TIER_1 (Fascia B, prezzo maggiore).
  // Meglio sovra-quotare che sotto-quotare: se poi il cliente risulta Fascia A,
  // customerTier si classifica correttamente e scende a TIER_2.
  function getUnlimitedKmPriceRes(vehicle?: Vehicle, tier?: string): number {
    if (!vehicle) return tier === 'TIER_2' ? CFG_UNLIMITED_KM.TIER_2 : CFG_UNLIMITED_KM.TIER_1
    const category = vehicle.category || 'exotic'
    if (rentalConfig) {
      // Default TIER_1 (Fascia B, 289 per supercar) quando tier sconosciuto,
      // invece di TIER_2 (Fascia A, 189) — sovra-quota invece di sotto-quotare.
      const t = (tier === 'TIER_1' || tier === 'TIER_2') ? tier : 'TIER_1'
      return getUnlimitedKmPriceFromConfig(rentalConfig, category, t as import('../../../types/rentalConfig').DriverTier)
    }
    return tier === 'TIER_2' ? CFG_UNLIMITED_KM.TIER_2 : CFG_UNLIMITED_KM.TIER_1
  }
  const CFG_SECOND_DRIVER = { TIER_1: configOverlay.secondDriverTier1, TIER_2: configOverlay.secondDriverTier2 }
  const CFG_DR7_FLEX_PER_DAY = configOverlay.dr7FlexPerDay

  // Get daily rate from Centralina Pro tariffe — NO vehicle.daily_rate
  function getDailyRateFromConfig(vehicle: Vehicle | undefined, days: number): number {
    if (!vehicle || !rentalConfig) return 0
    const category = vehicle.category || 'exotic'
    const dayRates = rentalConfig.rental_day_rates?.[category]
    if (!dayRates) return 0
    const table = dayRates.flat || dayRates.resident || dayRates.non_resident
    if (!table) return 0
    const directTotal = table[String(days)]
    if (directTotal) return Math.round(directTotal / days * 100) / 100
    const maxDay = Math.max(...Object.keys(table).map(Number).filter(n => !isNaN(n)))
    if (maxDay > 0 && table[String(maxDay)]) {
      const lastTotal = table[String(maxDay)]
      const avgPerDay = lastTotal / maxDay
      const extraDays = days - maxDay
      return Math.round((lastTotal + extraDays * avgPerDay) / days * 100) / 100
    }
    return 0
  }

  useEffect(() => {
    if (!formData.vehicle_id || !formData.pickup_date || !formData.return_date) {
      setRevenueSuggestion(null)
      return
    }
    const pickup = `${formData.pickup_date}T${formData.pickup_time || '10:00'}`
    const dropoff = `${formData.return_date}T${formData.return_time || '10:00'}`

    let cancelled = false
    setRevenueLoading(true)
    fetch('/.netlify/functions/calculate-dynamic-price', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ vehicle_id: formData.vehicle_id, pickup_date: pickup, dropoff_date: dropoff })
    })
      .then(r => r.json())
      .then(data => {
        if (cancelled) return
        if (data.enabled && data.finalTotalEur) {
          setRevenueSuggestion(data)
          // Always auto-fill the total amount on new bookings using the dynamic
          // price pipeline (rental + extras × coefficient, clamp, + experience).
          // Mirrors PreventiviTab.pricing useMemo — base alone is wrong because
          // the coefficient must apply to the whole rental subtotal, not just
          // the per-day base.
          if (!editingId) {
            setFormData(prev => {
              const selectedVehicle = vehicles.find(v => v.id === prev.vehicle_id)
              const activeTier = customerTier?.tier
              const kaskoOptions = selectedVehicle ? getInsuranceOptions(selectedVehicle, activeTier, configOverlay, rentalConfig) : []
              const selectedKasko = kaskoOptions.find(k => k.id === prev.insurance_option)
              // Fallback all-tier: se l'id selezionato non e' nella lista della
              // fascia di default, recuperiamo comunque il prezzo dell'opzione
              // dal config (evita assicurazione = €0 per mismatch di fascia).
              const insurancePerDay = prezzoKaskoDelGiorno(
                selectedKasko?.pricePerDay
                  ?? (rentalConfig ? getInsuranceOptionById(rentalConfig, prev.insurance_option)?.daily_price : undefined)
                  ?? 0,
                prev.insurance_option,
                prev.kasko_una_volta,
              )
              const insuranceTotal = insurancePerDay * data.rentalDays
              // Stesso comportamento di PreventiviTab: il fee tipato
              // dall'admin entra SEMPRE nel totale (niente gate su
              // delivery_enabled / pickup_location). Se vale 0 non
              // influisce; se vale > 0 e' perche' admin l'ha messo,
              // quindi va contato.
              // 2026-05-27: consegna e ritiro vengono tenuti separati cosi'
              // i toggle coefficient_delivery e coefficient_pickup possono
              // funzionare in modo indipendente come in PreventiviTab e
              // CarBookingWizard.
              const deliveryFee = parseFloat(prev.delivery_fee || '0') || 0
              const pickupFee   = parseFloat(prev.pickup_fee   || '0') || 0
              // Surcharge per day comes from the Pro option the admin picked.
              // For backwards compat, when status='no_cauzione' but no specific
              // option was chosen, fall back to the configured no-cauzione daily.
              const surchargePerDay = selectedDepositSurchargePerDay
                || (prev.deposit_status === 'no_cauzione' ? CFG_NO_CAUZIONE_PER_DAY : 0)
              const noCauzioneSurcharge = surchargePerDay * data.rentalDays
              let unlimitedKmSurcharge = 0
              if (prev.unlimited_km) {
                unlimitedKmSurcharge = getUnlimitedKmPriceRes(selectedVehicle, activeTier) * data.rentalDays
              }
              // 2026-05-23: Secondo guidatore — modalita' admin-editabile in
              // Centralina Pro > Servizi (campo second_driver_billing).
              const sdRate = activeTier === 'TIER_2' ? CFG_SECOND_DRIVER.TIER_2 : CFG_SECOND_DRIVER.TIER_1
              // eslint-disable-next-line @typescript-eslint/no-explicit-any
              const sdMode = ((rentalConfig as any)?.servizi?.second_driver_billing as 'flat' | 'per_day' | undefined) || 'flat'
              const secondDriverFee = prev.has_second_driver
                ? (sdMode === 'flat' ? sdRate : sdRate * data.rentalDays)
                : 0
              const experienceCost = calculateExperienceCost(prev.experience_services, data.rentalDays)
              const flexCost = prev.dr7_flex && activeTier === 'TIER_2' ? CFG_DR7_FLEX_PER_DAY * data.rentalDays : 0
              // 2026-05-30: Cauzione Veicoli daily rate ora PER CATEGORIA da
              // Centralina Pro (cauzioneVeicoliResolvedDaily). Allineato a
              // PreventiviTab. Prima usava flat configOverlay.cauzioneVeicoliPerDay.
              const cauzioneVeicoliDaily = prev.include_cauzione_veicoli
                ? cauzioneVeicoliResolvedDaily
                : 0
              const cauzioneVeicoliFee = cauzioneVeicoliDaily * data.rentalDays
              const kmPackagesCost = (() => {
                const kmPkgs = (prev.km_packages || {}) as Record<string, number>
                if (!kmPkgs || Object.keys(kmPkgs).length === 0) return 0
                // eslint-disable-next-line @typescript-eslint/no-explicit-any
                const pkgsByCat = (rentalConfig as any)?.pacchetti_km as Record<string, Array<{ id: string; price: number }>> | undefined
                const catPkgs = resolvePacchetti(selectedVehicle?.category, pkgsByCat)
                if (catPkgs.length === 0) return 0
                let sum = 0
                for (const pkg of catPkgs) {
                  const q = Number(kmPkgs[pkg.id]) || 0
                  if (q > 0) sum += Number(pkg.price || 0) * q
                }
                return Math.round(sum * 100) / 100
              })()
              // List price: base rate (no coefficients) × days + all services.
              // Experience services are EXCLUDED from the clamp — the Max €/g
              // from Centralina applies to rental + standard extras only; any
              // bespoke experience add-on is added on top afterwards.
              const listDailyRate = data.selectedBaseRateEur || getDailyRateFromConfig(selectedVehicle, data.rentalDays)
              const listRentalTotal = listDailyRate * data.rentalDays
              // 04/11/2026: PREVENDITA — stesse voci a zero del sito
              const pvAttiva = prevenditaApplicataRef.current
              // (noleggio, lavaggio, assicurazione compresa, km se illimitati).
              const pvInclusa = pvAttiva?.assicurazione_inclusa
                ? kaskoOptions.find(k => stessaAssicurazione(k.label, pvAttiva.assicurazione_inclusa))
                : undefined
              const pv = applicaPrevenditaAlPrezzo(pvAttiva, {
                noleggio: listRentalTotal, lavaggio: CFG_LAVAGGIO_FEE, assicurazione: insuranceTotal,
                assicurazioneInclusaGiorno: pvInclusa?.pricePerDay || 0, giorni: data.rentalDays,
                kmIllimitati: unlimitedKmSurcharge, pacchettiKm: kmPackagesCost,
              })
              setPrevenditaCopertura(pv.copertura)
              // Location fees (consegna + ritiro) are EXCLUDED from the
              // coefficient — same treatment as Experience. They cover
              // transport/km that doesn't scale with demand.
              // Per ogni extra, Automazioni > Inclusione Coefficiente decide se
              // entra nel subtotale clamp-eligible (× coefficiente) o se viene
              // sommato a listino dopo (come experience / location fees).
              const splitX = (amt: number, on: boolean) => on ? { inC: amt, at: 0 } : { inC: 0, at: amt }
              const sIns = splitX(pv.assicurazione,       coeffFlags.insurance)
              const sLav = splitX(pv.lavaggio,            coeffFlags.lavaggio)
              // 2026-05-26: TUTTI i 7 toggle di Centralina Pro > Automazioni >
              // Inclusione Coefficiente ora rispettati. Prima no_cauzione era
              // hardcoded ad atList ignorando la scelta admin. Allineato a
              // CarBookingWizard (sito) e PreventiviTab (admin preventivi).
              const sNoC = splitX(noCauzioneSurcharge,    coeffFlags.no_cauzione)
              const sKm  = splitX(pv.kmIllimitati,        coeffFlags.unlimited_km)
              const sSec = splitX(secondDriverFee,        coeffFlags.second_driver)
              const sFlx = splitX(flexCost,               coeffFlags.dr7_flex)
              // 2026-05-27: pacchetti KM con toggle proprio (prima condividevano unlimited_km).
              const sPkg = splitX(pv.pacchettiKm,          coeffFlags.km_packages)
              const sExp = splitX(experienceCost,         coeffFlags.experience)
              const sDel = splitX(deliveryFee,            coeffFlags.delivery)
              const sPck = splitX(pickupFee,              coeffFlags.pickup)
              // 2026-05-27: cauzione veicoli opt-in con toggle proprio.
              const sCau = splitX(cauzioneVeicoliFee,     coeffFlags.cauzione_veicoli)
              const extrasInCoeff = sIns.inC + sLav.inC + sNoC.inC + sKm.inC + sSec.inC + sFlx.inC + sPkg.inC + sExp.inC + sDel.inC + sPck.inC + sCau.inC
              const extrasAtList  = sIns.at  + sLav.at  + sNoC.at  + sKm.at  + sSec.at  + sFlx.at  + sPkg.at  + sExp.at  + sDel.at  + sPck.at  + sCau.at
              const listSubtotalNoExp = pv.noleggio + extrasInCoeff
              // Combined coefficient from revenue engine
              const combinedCoeff = (data.breakdown || []).reduce((acc: number, b: { coeff: number }) => acc * b.coeff, 1)
              // Clamp the clamp-eligible portion (rental + standard extras)
              // against the per-vehicle daily min/max from Centralina Pro.
              const minDaily = typeof data.minPrice === 'number' ? data.minPrice : null
              const maxDaily = typeof data.maxPrice === 'number' ? data.maxPrice : null
              const maxTotal = maxDaily != null ? maxDaily * data.rentalDays : null
              const minTotal = minDaily != null ? minDaily * data.rentalDays : null
              let afterRevenueNoExp = listSubtotalNoExp * combinedCoeff
              // 19/09/2026: UNA sola clamp per render, con tolleranza di 0,50 EUR —
              // stessa regola gia' in PreventiviTab e CarBookingWizard. Prima i due
              // `if` giravano in sequenza: il max abbassava sotto il min, poi il min
              // rialzava, e il prezzo finale non era ne' l'uno ne' l'altro.
              // 04/11/2026: con una prevendita il clamp NON si applica (come il sito):
              // il minimo giornaliero rimetterebbe in conto il noleggio gia' pagato.
              if (pv.saltaClamp) { /* nessun clamp */ }
              else if (maxTotal != null && afterRevenueNoExp > maxTotal + 0.5) afterRevenueNoExp = maxTotal
              else if (minTotal != null && afterRevenueNoExp < minTotal - 0.5) afterRevenueNoExp = minTotal
              // 2026-06-01: arrotonda la tariffa coeff-applicata PER GIORNO ai
              // centesimi, come revenuePricingEngine (finalDailyRate). Arrotondare
              // solo il totale faceva perdere 1 cent (es. 624,9975/g → 1249,99
              // invece di 1250,00), poi amplificato dal +20% Contanti → 1499,99.
              {
                const _rd = data.rentalDays || 1
                afterRevenueNoExp = (Math.round((afterRevenueNoExp / _rd) * 100) / 100) * _rd
              }
              // 2026-05-27: experience + deliveryFees ora dentro extrasAtList/inCoeff
              // via sExp/sDel. Non aggiungerli di nuovo qui (double-count bug).
              const subtotal = Math.round((afterRevenueNoExp + extrasAtList) * 100) / 100
              const total = totaleConContanti(subtotal, prev.payment_method, pctContanti)
              // Auto-calculate KM limit from rental days (only if not unlimited)
              // 2026-05-18: salta total_amount se l'admin l'ha gia' modificato a mano.
              const updates: Record<string, string> = {}
              if (!totalAmountManuallyOverriddenRef.current) {
                updates.total_amount = total.toFixed(2)
              }
              // BUG FIX 2026-05-22: in modalita' Modifica NON sovrascriviamo
              // km_limit con il valore calcolato dal config: la booking salvata
              // ha gia' un km_limit deciso al momento della prenotazione e
              // ricalcolarlo dopo (anche solo per re-render dello useEffect)
              // fa "cambiare i km" silenziosamente — bug riportato 2026-05-22.
              // Solo per booking nuove (editingId null) auto-popoliamo da config.
              if (!prev.unlimited_km && !editingId && !kmLimitManualRef.current) {
                const vehCategory = selectedVehicle?.category || ''
                const kmCat = vehCategory === 'urban' ? 'urban' : (vehCategory || '_global')
                const kmIncluded = getKmIncluded(rentalConfig, data.rentalDays, kmCat)
                if (kmIncluded !== 'unlimited' && typeof kmIncluded === 'number' && kmIncluded > 0) {
                  updates.km_limit = String(kmIncluded)
                }
                // 04/11/2026: con una prevendita i km sono quelli del pacchetto
                // (+ pacchetti km comprati adesso), come sul sito.
                const kmPv = kmConPrevendita(pvAttiva, kmDaPacchettiForm(prev.km_packages as Record<string, number>, selectedVehicle?.category))
                if (typeof kmPv === 'number') updates.km_limit = String(kmPv)
              }
              return { ...prev, ...updates }
            })
          }
        } else {
          setRevenueSuggestion(null)
        }
      })
      .catch(() => { if (!cancelled) setRevenueSuggestion(null) })
      .finally(() => { if (!cancelled) setRevenueLoading(false) })

    return () => { cancelled = true }
    // customerTier incluso nei deps: cambiando cliente (Fascia A ↔ B) il totale
    // deve ricalcolarsi perché i prezzi di km-illimitati, secondo guidatore e
    // dr7 flex dipendono dalla fascia.
    // rentalConfig incluso nei deps: quando l'admin modifica Km / Sforo in
    // Centralina Pro la realtime sub di useRentalConfig aggiorna il valore;
    // senza qui dentro, il form continuava a usare il vecchio kmIncluded /
    // sforo finché l'operatore non cambiava manualmente veicolo o data.
  }, [formData.vehicle_id, formData.pickup_date, formData.return_date, formData.pickup_time, formData.return_time, customerTier, noCauzioneResolvedDaily, rentalConfig])

  // Track previous deposit values to detect user-initiated changes in edit mode.
  // Senza questo, il useEffect sotto non saprebbe distinguere "admin ha appena
  // selezionato No Cauzione" (deve ricalcolare il totale) da "form appena
  // caricato dalla prenotazione esistente" (deve preservare il prezzo concordato).
  const prevDepositRef = useRef<{ status: string; option_id: string } | null>(null)

  // Recalculate total when insurance, delivery fees, or payment method change.
  // Runs in any engine mode — the dynamic coefficient + clamp must always
  // apply to the full subtotal (rental + extras), matching Preventivi.
  //
  // In edit mode (editingId set): per default skip — la prenotazione esiste
  // gia' con un prezzo concordato. ECCEZIONE: se admin ha cambiato Opzione
  // Cauzione / Stato Cauzione, ricalcola il totale (la No Cauzione e' un
  // supplemento fisso che DEVE apparire nel totale, vedi richiesta utente
  // 2026-05-18). Date/ora/altri campi rimangono bloccati come prima.
  useEffect(() => {
    if (editingId) {
      const prev = prevDepositRef.current
      const depositChanged = prev !== null
        && (prev.status !== formData.deposit_status || prev.option_id !== formData.deposit_option_id)
      prevDepositRef.current = { status: formData.deposit_status, option_id: formData.deposit_option_id }
      // 04/11/2026: anche usare/togliere una prevendita ricalcola il totale in
      // modifica — ma solo se l'ha toccata l'operatore, non quando la si
      // ricarica aprendo la prenotazione.
      const idPrevenditaPrezzo = prevenditaApplicata?.id || null
      const prevenditaChanged = prevenditaToccataRef.current && idPrevenditaPrezzo !== ultimaPrevenditaPrezzataRef.current
      ultimaPrevenditaPrezzataRef.current = idPrevenditaPrezzo
      if (!depositChanged && !prevenditaChanged) return
    } else {
      prevDepositRef.current = { status: formData.deposit_status, option_id: formData.deposit_option_id }
    }
    if (revenueSuggestion && formData.vehicle_id) {
      const selectedVehicle = vehicles.find(v => v.id === formData.vehicle_id)
      const activeTier = customerTier?.tier || 'TIER_1'
      const kaskoOptions = selectedVehicle ? getInsuranceOptions(selectedVehicle, activeTier, configOverlay, rentalConfig) : []
      const selectedKasko = kaskoOptions.find(k => k.id === formData.insurance_option)
      // Fallback all-tier (vedi nota path auto_apply): evita assicurazione €0
      // quando l'id selezionato non e' nella lista della fascia di default.
      const insurancePerDay = prezzoKaskoDelGiorno(
        selectedKasko?.pricePerDay
          ?? (rentalConfig ? getInsuranceOptionById(rentalConfig, formData.insurance_option)?.daily_price : undefined)
          ?? 0,
        formData.insurance_option,
        formData.kasko_una_volta,
      )
      const insuranceTotal = insurancePerDay * revenueSuggestion.rentalDays
      // Stesso comportamento di PreventiviTab — il fee viene contato
      // ogni volta che ha un valore > 0, senza dipendere da checkbox
      // o dal valore del dropdown pickup_location. Admin ha digitato
      // il fee → admin vuole che sia nel totale.
      // 2026-05-27: consegna e ritiro separati — vedi nota sopra (path
      // auto_apply). Permette ai toggle delivery e pickup di funzionare
      // indipendentemente.
      const deliveryFee = parseFloat(formData.delivery_fee || '0') || 0
      const pickupFee   = parseFloat(formData.pickup_fee   || '0') || 0
      // Surcharge from the Pro option the admin picked, falling back to the
      // legacy no-cauzione daily for older records.
      const surchargePerDay = selectedDepositSurchargePerDay
        || (formData.deposit_status === 'no_cauzione' ? CFG_NO_CAUZIONE_PER_DAY : 0)
      const noCauzioneSurcharge = surchargePerDay * revenueSuggestion.rentalDays
      let unlimitedKmSurcharge = 0
      if (formData.unlimited_km) {
        unlimitedKmSurcharge = getUnlimitedKmPriceRes(selectedVehicle, activeTier) * revenueSuggestion.rentalDays
      }
      // 2026-05-23: Secondo guidatore — modalita' admin-editabile in
      // Centralina Pro > Servizi (campo second_driver_billing).
      // 'flat' = una tantum, 'per_day' = × giorni.
      const sdRate = activeTier === 'TIER_2' ? CFG_SECOND_DRIVER.TIER_2 : CFG_SECOND_DRIVER.TIER_1
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const sdMode = ((rentalConfig as any)?.servizi?.second_driver_billing as 'flat' | 'per_day' | undefined) || 'flat'
      const secondDriverFee = formData.has_second_driver
        ? (sdMode === 'flat' ? sdRate : sdRate * revenueSuggestion.rentalDays)
        : 0
      const experienceCost = calculateExperienceCost(formData.experience_services, revenueSuggestion.rentalDays)
      const flexCost = formData.dr7_flex && activeTier === 'TIER_2' ? CFG_DR7_FLEX_PER_DAY * revenueSuggestion.rentalDays : 0
      // 2026-05-30: Cauzione Veicoli per-categoria (vedi nota nel path auto_apply).
      const cauzioneVeicoliDaily = formData.include_cauzione_veicoli
        ? cauzioneVeicoliResolvedDaily
        : 0
      const cauzioneVeicoliFee = cauzioneVeicoliDaily * revenueSuggestion.rentalDays
      const kmPackagesCost = (() => {
        const kmPkgs = (formData.km_packages || {}) as Record<string, number>
        if (!kmPkgs || Object.keys(kmPkgs).length === 0) return 0
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const pkgsByCat = (rentalConfig as any)?.pacchetti_km as Record<string, Array<{ id: string; price: number }>> | undefined
        const catPkgs = resolvePacchetti(selectedVehicle?.category, pkgsByCat)
        if (catPkgs.length === 0) return 0
        let sum = 0
        for (const pkg of catPkgs) {
          const q = Number(kmPkgs[pkg.id]) || 0
          if (q > 0) sum += Number(pkg.price || 0) * q
        }
        return Math.round(sum * 100) / 100
      })()
      // List price: base rate (no coefficients) × days + all services.
      // Experience excluded from the clamp — same rationale as the
      // auto_apply branch above.
      const listDailyRate = revenueSuggestion.selectedBaseRateEur || getDailyRateFromConfig(selectedVehicle, revenueSuggestion.rentalDays)
      const listRentalTotal = listDailyRate * revenueSuggestion.rentalDays
      // 04/11/2026: PREVENDITA — stesse voci a zero del sito (vedi path auto_apply).
      const pvInclusa = prevenditaApplicata?.assicurazione_inclusa
        ? kaskoOptions.find(k => stessaAssicurazione(k.label, prevenditaApplicata.assicurazione_inclusa))
        : undefined
      const pv = applicaPrevenditaAlPrezzo(prevenditaApplicata, {
        noleggio: listRentalTotal, lavaggio: CFG_LAVAGGIO_FEE, assicurazione: insuranceTotal,
        assicurazioneInclusaGiorno: pvInclusa?.pricePerDay || 0, giorni: revenueSuggestion.rentalDays,
        kmIllimitati: unlimitedKmSurcharge, pacchettiKm: kmPackagesCost,
      })
      setPrevenditaCopertura(pv.copertura)
      // Location fees (consegna + ritiro) excluded from the coefficient —
      // same rationale as Experience.
      const splitX = (amt: number, on: boolean) => on ? { inC: amt, at: 0 } : { inC: 0, at: amt }
      const sIns = splitX(pv.assicurazione,       coeffFlags.insurance)
      const sLav = splitX(pv.lavaggio,            coeffFlags.lavaggio)
      // 2026-05-26: TUTTI i toggle Centralina Pro rispettati anche qui
      // (revenueSuggestion path). Allineato ad auto_apply + sito + Preventivi.
      const sNoC = splitX(noCauzioneSurcharge,    coeffFlags.no_cauzione)
      const sKm  = splitX(pv.kmIllimitati,        coeffFlags.unlimited_km)
      const sSec = splitX(secondDriverFee,        coeffFlags.second_driver)
      const sFlx = splitX(flexCost,               coeffFlags.dr7_flex)
      const sPkg = splitX(pv.pacchettiKm,          coeffFlags.km_packages)
      const sExp = splitX(experienceCost,         coeffFlags.experience)
      const sDel = splitX(deliveryFee,            coeffFlags.delivery)
      const sPck = splitX(pickupFee,              coeffFlags.pickup)
      const sCau = splitX(cauzioneVeicoliFee,     coeffFlags.cauzione_veicoli)
      const extrasInCoeff = sIns.inC + sLav.inC + sNoC.inC + sKm.inC + sSec.inC + sFlx.inC + sPkg.inC + sExp.inC + sDel.inC + sPck.inC + sCau.inC
      const extrasAtList  = sIns.at  + sLav.at  + sNoC.at  + sKm.at  + sSec.at  + sFlx.at  + sPkg.at  + sExp.at  + sDel.at  + sPck.at  + sCau.at
      const listSubtotalNoExp = pv.noleggio + extrasInCoeff
      const combinedCoeff = (revenueSuggestion.breakdown || []).reduce((acc: number, b: { coeff: number }) => acc * b.coeff, 1)
      const minDaily = typeof revenueSuggestion.minPrice === 'number' ? revenueSuggestion.minPrice : null
      const maxDaily = typeof revenueSuggestion.maxPrice === 'number' ? revenueSuggestion.maxPrice : null
      const maxTotal = maxDaily != null ? maxDaily * revenueSuggestion.rentalDays : null
      const minTotal = minDaily != null ? minDaily * revenueSuggestion.rentalDays : null
      let afterRevenueNoExp = listSubtotalNoExp * combinedCoeff
      // 19/09/2026: una sola clamp, tolleranza 0,50 EUR (come PreventiviTab).
      // 04/11/2026: con una prevendita il clamp NON si applica (come il sito).
      if (pv.saltaClamp) { /* nessun clamp */ }
      else if (maxTotal != null && afterRevenueNoExp > maxTotal + 0.5) afterRevenueNoExp = maxTotal
      else if (minTotal != null && afterRevenueNoExp < minTotal - 0.5) afterRevenueNoExp = minTotal
      // 2026-06-01: arrotonda la tariffa coeff-applicata PER GIORNO ai centesimi
      // (vedi nota path auto_apply). Evita la perdita di 1 cent amplificata dal
      // +20% Contanti (1249,99 → 1500,00 invece di 1499,99).
      {
        const _rd = revenueSuggestion.rentalDays || 1
        afterRevenueNoExp = (Math.round((afterRevenueNoExp / _rd) * 100) / 100) * _rd
      }
      // 2026-05-27: experience + deliveryFees ora in extrasAtList/InCoeff via sExp/sDel.
      const subtotal = Math.round((afterRevenueNoExp + extrasAtList) * 100) / 100
      const newTotal = totaleConContanti(subtotal, formData.payment_method, pctContanti)
      // 2026-05-18: salta total_amount se l'admin l'ha gia' modificato a mano.
      const updates: Record<string, string> = {}
      if (!totalAmountManuallyOverriddenRef.current) {
        updates.total_amount = newTotal.toFixed(2)
      }
      // Auto-calculate KM limit = base (da rental days) + km dei pacchetti
      // KM selezionati × quantita'. Admin vuole vedere subito il limite totale
      // gia' sommato, senza doverlo digitare a mano.
      // 17/09/2026: MAI in modifica (i km sono quelli del contratto: una
      // prenotazione da 200 km tornava al valore di tabella appena si
      // toccava la cauzione) e mai sopra un valore scritto a mano.
      if (!formData.unlimited_km && !editingId && !kmLimitManualRef.current) {
        const vehCategory = selectedVehicle?.category || ''
        const kmCat = vehCategory === 'urban' ? 'urban' : (vehCategory || '_global')
        const kmIncluded = getKmIncluded(rentalConfig, revenueSuggestion.rentalDays, kmCat)
        if (kmIncluded !== 'unlimited') {
          // Somma i km dei pacchetti KM extra (id → quantita').
          const kmPkgs = (formData.km_packages || {}) as Record<string, number>
          let kmFromPackages = 0
          if (kmPkgs && Object.keys(kmPkgs).length > 0) {
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            const pkgsByCat = (rentalConfig as any)?.pacchetti_km as Record<string, Array<{ id: string; km: number }>> | undefined
            const catPkgs = resolvePacchetti(selectedVehicle?.category, pkgsByCat)
            for (const pkg of catPkgs) {
              const q = Number(kmPkgs[pkg.id]) || 0
              if (q > 0) kmFromPackages += Number(pkg.km || 0) * q
            }
          }
          const totalKm = Number(kmIncluded) + kmFromPackages
          updates.km_limit = String(totalKm)
        }
        // 04/11/2026: con una prevendita i km sono quelli del pacchetto
        // (+ pacchetti km comprati adesso), come sul sito.
        const kmPv = kmConPrevendita(prevenditaApplicata, kmDaPacchettiForm(formData.km_packages as Record<string, number>, selectedVehicle?.category))
        if (typeof kmPv === 'number') updates.km_limit = String(kmPv)
      }
      if (Object.keys(updates).length > 0) setFormData(prev => ({ ...prev, ...updates }))
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [formData.insurance_option, formData.delivery_fee, formData.pickup_fee, formData.delivery_enabled, formData.pickup_enabled, formData.payment_method, formData.unlimited_km, formData.deposit_status, formData.deposit_option_id, formData.has_second_driver, formData.experience_services, formData.dr7_flex, formData.km_packages, formData.include_cauzione_veicoli, customerTier, noCauzioneResolvedDaily, selectedDepositSurchargePerDay, rentalConfig, prevenditaApplicata?.id])

  // Auto-populate second driver fields when customer is selected
  useEffect(() => {
    if (formData.second_driver_id && !newSecondDriverMode) {
      const selectedCustomer = customers.find(c => c.id === formData.second_driver_id)
      if (selectedCustomer) {
        // Fetch full customer data from customers_extended to get all fields
        const fetchFullCustomerData = async () => {
          const { data: fullCustomer, error } = await supabase
            .from('customers_extended')
            .select('*')
            .eq('id', formData.second_driver_id)
            .single()

          if (error || !fullCustomer) {
            console.error('Error fetching full customer data for second driver:', error)
            // Fallback to basic data from customers table
            const nameParts = selectedCustomer.full_name.trim().split(' ')
            const surname = nameParts.length > 1 ? nameParts[nameParts.length - 1] : ''
            const name = nameParts.slice(0, -1).join(' ') || nameParts[0] || ''

            setFormData(prev => ({
              ...prev,
              second_driver_name: name,
              second_driver_surname: surname,
              second_driver_phone: selectedCustomer.phone || '',
              second_driver_license_number: selectedCustomer.driver_license_number || ''
            }))
            return
          }

          // Full auto-population with all fields from customers_extended
          setFormData(prev => ({
            ...prev,
            second_driver_name: fullCustomer.nome || '',
            second_driver_surname: fullCustomer.cognome || '',
            second_driver_codice_fiscale: fullCustomer.codice_fiscale || '',
            second_driver_sesso: fullCustomer.sesso || '',
            second_driver_indirizzo: fullCustomer.indirizzo || '',
            second_driver_cap: fullCustomer.codice_postale || fullCustomer.cap || '',
            second_driver_citta: fullCustomer.citta_residenza || fullCustomer.citta || '',
            second_driver_provincia: fullCustomer.provincia_residenza || fullCustomer.provincia || '',
            second_driver_birth_date: fullCustomer.data_nascita || '',
            second_driver_birth_place: fullCustomer.luogo_nascita || '',
            second_driver_birth_provincia: fullCustomer.provincia_nascita || '',
            second_driver_phone: fullCustomer.telefono || selectedCustomer.phone || '',
            second_driver_email: fullCustomer.email || selectedCustomer.email || '',
            // 17/09/2026: le colonne vere della scheda sono tipo_patente,
            // emessa_da, data_rilascio_patente, scadenza_patente (spesso solo in
            // metadata.patente). Si leggevano nomi inesistenti: la data di
            // rilascio restava vuota e la fascia del 2° guidatore non usciva.
            second_driver_license_type: fullCustomer.tipo_patente || fullCustomer.categoria_patente || fullCustomer.metadata?.patente?.tipo || '',
            second_driver_license_number: fullCustomer.numero_patente || fullCustomer.metadata?.patente?.numero || selectedCustomer.driver_license_number || '',
            second_driver_license_issued_by: fullCustomer.emessa_da || fullCustomer.patente_rilasciata_da || fullCustomer.metadata?.patente?.emessa_da || fullCustomer.ente_rilascio || '',
            second_driver_license_issue_date: fullCustomer.data_rilascio_patente || fullCustomer.metadata?.patente?.rilascio || fullCustomer.data_rilascio || '',
            second_driver_license_expiry: fullCustomer.scadenza_patente || fullCustomer.metadata?.patente?.scadenza || fullCustomer.data_scadenza || ''
          }))
        }

        fetchFullCustomerData()
      }
    }
  }, [formData.second_driver_id, newSecondDriverMode, customers])

  // Auto-populate garante fields when customer is selected
  useEffect(() => {
    if (formData.garante_customer_id && !newGaranteMode) {
      const fetchGaranteData = async () => {
        const { data: fullCustomer, error } = await supabase
          .from('customers_extended')
          .select('*')
          .eq('id', formData.garante_customer_id)
          .single()

        if (error || !fullCustomer) {
          console.error('Error fetching garante customer data:', error)
          return
        }

        setFormData(prev => ({
          ...prev,
          garante_nome: fullCustomer.nome || '',
          garante_cognome: fullCustomer.cognome || '',
          garante_codice_fiscale: fullCustomer.codice_fiscale || '',
          garante_sesso: fullCustomer.sesso || '',
          garante_indirizzo: fullCustomer.indirizzo || '',
          garante_cap: fullCustomer.codice_postale || fullCustomer.cap || '',
          garante_citta: fullCustomer.citta_residenza || fullCustomer.citta || '',
          garante_provincia: fullCustomer.provincia_residenza || fullCustomer.provincia || '',
          garante_birth_date: fullCustomer.data_nascita || '',
          garante_birth_place: fullCustomer.luogo_nascita || '',
          garante_birth_provincia: fullCustomer.provincia_nascita || '',
          garante_phone: fullCustomer.telefono || '',
          garante_email: fullCustomer.email || '',
        }))
      }
      fetchGaranteData()
    }
  }, [formData.garante_customer_id, newGaranteMode])

  // Telefono del garante mancante al Salva: popup, poi il salvataggio riparte.
  const [garantiDaChiamare, setGarantiDaChiamare] = useState<GaranteSenzaTelefono[] | null>(null)
  const [riprendiSalva, setRiprendiSalva] = useState(false)
  useEffect(() => {
    if (!riprendiSalva || garantiSenzaTelefono(formData).length > 0) return
    setRiprendiSalva(false)
    bookingFormRef.current?.requestSubmit()
  }, [riprendiSalva, formData])

  // 15/12/2026 (direzione): il proprietario del veicolo in cauzione, se non e'
  // il cliente, e' anche un "Garante / Fideiussore Solidale" (la sola parte
  // garanti stampata sul contratto). `n` = posto; `creato` = messo dal
  // libretto: se il veicolo non serve piu' o e' del cliente, si toglie.
  const [garanteVeicolo, setGaranteVeicolo] = useState<{ n: number; creato: boolean } | null>(null)
  useEffect(() => {
    if (!garanteVeicolo) return
    if (!formData.cauzione_auto || formData.cauzione_proprietario_tipo !== 'diverso') {
      if (garanteVeicolo.creato) setFormData(prev => senzaGarante(prev, garanteVeicolo.n))
      setGaranteVeicolo(null)
      return
    }
    const cambi = proprietarioNelGarante(formData, garanteVeicolo.n)
    if (cambi) setFormData(prev => ({ ...prev, ...cambi }))
  }, [garanteVeicolo, formData])

  /** Dati del veicolo in cauzione nel modulo, da targa o da libretto, con il controllo sull'anno. */
  function applicaVeicoloCauzione(data: { brand?: string; model?: string; year?: string | number; telaio?: string }, targa: string) {
    // BUG FIX 2026-05-15: popola SUBITO i dati del veicolo cosi'
    // l'admin vede brand/model/year senza dover cliccare Cerca due
    // volte. La OTP per anno < 2020 viene richiesta dopo, ma il
    // veicolo e' gia' visualizzato.
    //
    // BUG FIX 2026-05-15 (2): estrai l'anno con regex (gestisce
    // "2022", "2022-01-15", "01/2022", ecc. — OpenAPI a volte ritorna
    // formati diversi). Se proprio non c'e' anno, segna 'N/D' invece
    // di stringa vuota cosi' la validation al save NON ti rimanda a
    // Cerca in loop. Il gate OTP gestisce comunque il caso "anno
    // sconosciuto" come pre-2020 (richiede approvazione).
    const yearRaw = String(data.year || '').trim()
    const yearMatch = yearRaw.match(/(19|20)\d{2}/)
    const yearForForm = yearMatch ? yearMatch[0] : (yearRaw || 'N/D')
    // BUG FIX 2026-05-15 (3): se OpenAPI non ritorna brand/model
    // (succede su alcune targhe), usa 'N/D' invece di stringa vuota,
    // altrimenti la validation al save vede brand vuoto → "Clicca
    // Cerca" → loop infinito. La presenza di QUALSIASI valore (anche
    // 'N/D') segnala che la lookup è stata effettuata.
    const brandForForm = (data.brand && String(data.brand).trim()) || 'N/D'
    const modelForForm = (data.model && String(data.model).trim()) || ''
    setFormData(prev => ({
      ...prev,
      cauzione_targa: targa || prev.cauzione_targa,
      cauzione_targa_brand: brandForForm,
      cauzione_targa_model: modelForForm,
      cauzione_telaio: data.telaio ?? prev.cauzione_telaio,
      cauzione_targa_year: yearForForm,
    }))
    toast.success(`${brandForForm} ${modelForForm} (${yearForForm}) trovato`)

    const year = yearMatch ? parseInt(yearMatch[0]) : NaN
    if (isNaN(year) || year < 2020) {
      if (!hasOverride('vehicle_year_too_old')) {
        setOverrideDetails(buildOverrideDetailsBase([
          { label: 'Motivo richiesta', value: 'Veicolo cauzione immatricolato prima del 2020' },
          { label: 'Targa cauzione', value: targa },
          { label: 'Veicolo cauzione', value: `${data.brand || ''} ${data.model || ''}`.trim() || '—' },
          { label: 'Anno immatricolazione', value: String(data.year || '?') },
        ]))
        requestOverride('vehicle_year_too_old', `Veicolo immatricolato nel ${data.year || '?'}: deve essere dal 2020 in poi per la cauzione.`)
      }
    }
  }

  /** 15/12/2026 (direzione): "Carica libretto" compila veicolo e proprietario. */
  function applicaLibretto(d: DatiLibretto) {
    applicaVeicoloCauzione({ brand: d.marca, model: d.modello, year: d.anno, telaio: d.telaio }, d.targa)
    const i = d.intestatario
    const cliente = newCustomerMode
      ? { full_name: `${newCustomerData.nome || ''} ${newCustomerData.cognome || ''}`.trim() || newCustomerData.denominazione, codice_fiscale: newCustomerData.codice_fiscale }
      : customers.find(c => c.id === formData.customer_id)
    const eIlCliente = intestatarioEIlCliente(i, cliente)
    if (eIlCliente) { setFormData(prev => ({ ...prev, cauzione_proprietario_tipo: 'guidatore' })); return }
    if (eIlCliente === null) {
      toast(cliente ? 'Nome del proprietario non letto: controllalo a mano.' : 'Scegli prima il cliente, poi ricarica il libretto: serve per capire se il veicolo e\' suo.', { duration: 8000 })
      return
    }
    // Posto: quello del libretto di prima, del garante con lo stesso nome, del
    // proprietario precedente (veicolo cambiato), oppure il primo libero.
    const gia = postoGarante(formData, `${i.nome} ${i.cognome}`)
      || (formData.cauzione_proprietario_tipo === 'diverso' ? postoGarante(formData, `${formData.garante_nome} ${formData.garante_cognome}`) : null)
    const libero = ([1, 2, 3] as const).find(n => n > formData.garante_count || !formData[`garante_${n}_nome_cognome`].trim())
    const posto = garanteVeicolo || (gia ? { n: gia, creato: false } : libero ? { n: libero, creato: true } : null)
    if (!posto) toast.error('Ci sono gia\' 3 garanti: il proprietario del veicolo non e\' stato aggiunto.', { duration: 8000 })
    setGaranteVeicolo(posto)
    setNewGaranteMode(true)
    setFormData(prev => ({
      ...prev,
      garante_count: Math.max(prev.garante_count, posto?.n || 0) as 0 | 1 | 2 | 3,
      cauzione_proprietario_tipo: 'diverso',
      garante_customer_id: '',
      garante_nome: i.nome, garante_cognome: i.cognome, garante_codice_fiscale: i.codiceFiscale, garante_sesso: '',
      garante_indirizzo: i.indirizzo, garante_cap: i.cap, garante_citta: i.citta, garante_provincia: i.provincia,
      garante_birth_date: i.dataNascita, garante_birth_place: i.luogoNascita, garante_birth_provincia: i.provinciaNascita,
      garante_phone: '', garante_email: '',
    }))
    toast('Il veicolo e\' di un\'altra persona: aggiunta come garante. Completa i suoi dati sotto la cauzione.', { duration: 6000 })
  }

  async function handleLookupCauzioneTarga() {
    if (!formData.cauzione_targa || formData.cauzione_targa.length < 5) {
      toast.error('Inserisci una targa valida')
      return
    }
    setTargaLoading(true)
    try {
      const resp = await fetch('/.netlify/functions/lookup-targa', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ targa: formData.cauzione_targa }),
      })
      const data = await resp.json()
      if (!resp.ok) {
        toast.error(data.error || 'Errore nella ricerca della targa')
        return
      }
      applicaVeicoloCauzione(data, formData.cauzione_targa)
    } catch (err: unknown) {
      const _errMsg = err instanceof Error ? err.message : String(err)
      toast.error('Errore: ' + _errMsg)
    } finally {
      setTargaLoading(false)
    }
  }

  // Handle initial data from Calendar click
  useEffect(() => {
    if (initialData && vehicles.length > 0) {
      const { vehicleId, pickupDate, bookingId } = initialData

      // If bookingId is provided, load that booking in edit mode
      if (bookingId) {
        const booking = bookings.find(b => b.id === bookingId)
        if (booking) {
          logger.log('📝 Opening booking in edit mode:', bookingId)
          void apriModificaPrenotazione(booking)
          // Notify parent to clear data
          if (onDataConsumed) onDataConsumed()
          return
        }
      }

      // Handle fromPreventivo: pre-fill form with quote data
      if (initialData.fromPreventivo) {
        const prev = initialData.fromPreventivo
        const vehicle = vehicles.find(v => v.id === prev.vehicle_id)
        if (vehicle) {
          const pickupStr = prev.pickup_date ? new Date(prev.pickup_date).toISOString().split('T')[0] : ''
          const dropoffStr = prev.dropoff_date ? new Date(prev.dropoff_date).toISOString().split('T')[0] : ''
          const pickupTimeStr = prev.pickup_date ? new Date(prev.pickup_date).toLocaleTimeString('it-IT', { hour: '2-digit', minute: '2-digit', hour12: false, timeZone: 'Europe/Rome' }) : '10:30'
          const returnTimeStr = prev.dropoff_date ? new Date(prev.dropoff_date).toLocaleTimeString('it-IT', { hour: '2-digit', minute: '2-digit', hour12: false, timeZone: 'Europe/Rome' }) : '10:00'

          logger.log('📋 Prefilling from preventivo:', prev.preventivoId)

          setFormData(p => ({
            ...p,
            vehicle_id: vehicle.id,
            pickup_date: pickupStr,
            pickup_time: pickupTimeStr,
            return_date: dropoffStr,
            return_time: returnTimeStr,
            category: vehicle.category,
            insurance_option: prev.insurance_option || p.insurance_option,
            unlimited_km: !!prev.unlimited_km,
            deposit_status: prev.no_cauzione ? 'no_cauzione' : p.deposit_status,
            total_amount: prev.total_amount ? String(prev.total_amount) : p.total_amount,
          }))

          newSession('booking_create')
          setShowForm(true)
          if (onDataConsumed) onDataConsumed()
          return
        }
      }

      // Otherwise, create new booking with prefilled data
      // Find vehicle by ID (not by name — names can collide)
      const vehicle = vehicles.find(v => v.id === vehicleId)

      if (vehicle) {
        // Format date as YYYY-MM-DD
        const dateStr = pickupDate ? pickupDate.toISOString().split('T')[0] : ''
        const smartTime = getNext15MinuteTime()

        logger.log('📅 Prefilling booking form:', { vehicle: vehicle.display_name, date: dateStr })

        setFormData(prev => ({
          ...prev,
          vehicle_id: vehicle.id,
          pickup_date: dateStr,
          pickup_time: smartTime,
          return_date: giornoDopo(dateStr), // giorno dopo, ora = ritiro - 1h30
          return_time: suggestReturnTime(smartTime, dateStr, giornoDopo(dateStr)),
          // Recalculate based on logic if needed, but simple is better for now
          category: vehicle.category,
        }));

        newSession(initialData?.bookingId ? 'booking_edit' : 'booking_create')
        setShowForm(true)

        // Notify parent to clear data
        if (onDataConsumed) onDataConsumed()
      }
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialData, vehicles, bookings])

  const [newCustomerMode, setNewCustomerMode] = useState(false)
  const [newCustomerData, setNewCustomerData] = useState({
    tipo_cliente: 'persona_fisica' as 'persona_fisica' | 'azienda' | 'pubblica_amministrazione',
    // Persona Fisica fields
    nome: '',
    cognome: '',
    codice_fiscale: '',
    data_nascita: '',
    luogo_nascita: '',
    sesso: '' as '' | 'M' | 'F',
    numero_civico: '',
    codice_postale: '',
    citta_residenza: '',
    provincia_residenza: '',
    pec: '',
    // Azienda fields
    denominazione: '',
    partita_iva: '',
    codice_destinatario: '',
    // Pubblica Amministrazione fields
    codice_univoco_pa: '',
    codice_fiscale_pa: '',
    ente_o_ufficio: '',
    citta: '',
    // Common fields (mandatory for all)
    nazione: 'Italia',
    telefono: '',
    email: '',
    indirizzo: '',
    driver_license_number: '',
    patente: ''
  })

  // Residenza automatica (vedi provinciaDaAnagrafica): qui perche' legge anche il form Nuovo Cliente.
  useEffect(() => {
    if (newCustomerMode) {
      setCustomerProvincia(provinciaDaAnagrafica(newCustomerData))
      return
    }
    if (!formData.customer_id) {
      setCustomerProvincia('')
      return
    }
    let cancelled = false
    authFetch(`/.netlify/functions/get-customer?id=${formData.customer_id}`)
      .then(r => (r.ok ? r.json() : null))
      .then(data => {
        if (cancelled) return
        setCustomerProvincia(provinciaDaAnagrafica(data?.customer))
      })
      .catch(() => { if (!cancelled) setCustomerProvincia('') })
    return () => { cancelled = true }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [formData.customer_id, newCustomerMode, newCustomerData.provincia_residenza, newCustomerData.indirizzo, newCustomerData.codice_postale])

  const [bookingSearchQuery, setBookingSearchQuery] = useState('')
  // 2026-06-01: filtro periodo (Da / A) condiviso con tutte le tab admin.
  // Filtra per pickup_date — il campo "quando inizia il noleggio".
  const [bookingDateRange, setBookingDateRange] = useState<{ from: string; to: string }>({ from: '', to: '' })
  // Helper: ritorna true se la prenotazione cade nel range (inclusive).
  // Confronta su pickup_date in formato YYYY-MM-DD (timezone-agnostic).
  /**
   * Le prenotazioni che passano periodo + ricerca (25/08/2026).
   *
   * La stessa selezione era scritta QUATTRO volte dentro il JSX (card mobile,
   * righe tabella e i due controlli di "lista vuota"): veniva quindi rifatta
   * per intero a ogni render, anche solo spuntando una casella nel form di
   * una nuova prenotazione. Finche' PostgREST tagliava la lettura a 1000
   * righe si sentiva poco; da quando arrivano tutte (2500+ e in crescita) il
   * form era diventato lento a rispondere.
   *
   * Stesse regole di prima, identiche: cambia solo che si calcolano una volta
   * sola e si rifanno quando cambiano davvero i dati, il periodo o la ricerca.
   */
  const bookingsVisibili = useMemo(() => {
    const cercaAttiva = bookingSearchQuery.trim() !== ''
    const { from, to } = bookingDateRange
    return bookings.filter(booking => {
      // 2026-06-01: filtro periodo prima della ricerca testuale.
      if (from || to) {
        const pickup = String(booking.pickup_date || '').slice(0, 10) // YYYY-MM-DD
        if (pickup) { // niente data → non filtrare via
          if (from && pickup < from) return false
          if (to && pickup > to) return false
        }
      }
      if (!cercaAttiva) return true
      // Coverage estesa per "campi nome": alcune prenotazioni hanno fullName,
      // altre nome+cognome separati, altre solo first_name/last_name in
      // booking_details.customer. Senza questa lista la ricerca per nome
      // ometteva booking validi (es. Andrea Testa).
      const cust = booking.booking_details?.customer || {}
      const bookingId = String(booking.id || '')
      const bookingCode = bookingId.substring(0, 8)
      // 2026-09-03: sulle Uscite Straordinarie il "cliente" non esiste, quindi
      // la ricerca era cieca sul dato che conta davvero: l'autista.
      const autisti = autistiDiUscita(booking).flatMap(a => [a.full_name, a.phone])
      // 02/10/2026: regola unica utils/ricerca (accenti, parole in qualunque
      // ordine, targa senza spazi, telefono per cifre con/senza +39).
      return corrispondeRicerca(bookingSearchQuery, [
        cust.fullName, cust.full_name, cust.name,
        cust.first_name, cust.last_name,
        cust.firstName, cust.lastName,
        cust.nome, cust.cognome,
        booking.customer_name,
        booking.customer_email, cust.email,
        booking.customer_phone, cust.phone, cust.telefono,
        booking.vehicle_name, booking.vehicle_plate,
        ...autisti,
        bookingId, `dr7${bookingCode}`,
      ])
    })
  }, [bookings, bookingSearchQuery, bookingDateRange])

  /**
   * Elenco a pagine (01/09/2026).
   *
   * `bookingsVisibili` resta l'elenco COMPLETO: statistiche, disponibilita' e
   * conteggi continuano a leggerlo tutto. A schermo pero' finisce solo una
   * pagina: prima si costruivano 2600 righe tabella PIU' 2600 card mobile
   * (nascoste con `lg:hidden`, ma comunque nel DOM) a ogni apertura della tab,
   * ed e' li' che si perdevano i secondi al cambio tab.
   */
  const BOOKINGS_PER_PAGINA = 25
  const [bookingsPagina, setBookingsPagina] = useState(1)
  // Cambiare ricerca o periodo riporta alla prima pagina: restare a pagina 7
  // su un risultato da 3 righe mostrerebbe una lista vuota.
  useEffect(() => { setBookingsPagina(1) }, [bookingSearchQuery, bookingDateRange.from, bookingDateRange.to, viewMode])
  const bookingsPaginati = useMemo(() => {
    const start = (bookingsPagina - 1) * BOOKINGS_PER_PAGINA
    return bookingsVisibili.slice(start, start + BOOKINGS_PER_PAGINA)
  }, [bookingsVisibili, bookingsPagina])
  // Se un salvataggio accorcia la lista la pagina corrente puo' finire oltre
  // la fine: si rientra sull'ultima pagina esistente invece di mostrare vuoto.
  useEffect(() => {
    const pagine = Math.max(1, Math.ceil(bookingsVisibili.length / BOOKINGS_PER_PAGINA))
    if (bookingsPagina > pagine) setBookingsPagina(pagine)
  }, [bookingsVisibili.length, bookingsPagina])

  // Quick Edit Customer Modal State
  const [editModalOpen, setEditModalOpen] = useState(false)
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const [customerToEdit, setCustomerToEdit] = useState<any>(null)

  // Penalty Modal State
  const [penaltyModalOpen, setPenaltyModalOpen] = useState(false)
  const [selectedBookingForPenalty, setSelectedBookingForPenalty] = useState<Booking | null>(null)

  // Danni Modal State
  const [danniModalOpen, setDanniModalOpen] = useState(false)
  const [selectedBookingForDanni, setSelectedBookingForDanni] = useState<Booking | null>(null)

  // Combined Danni & Penali Modal State
  const [danniPenaliModalOpen, setDanniPenaliModalOpen] = useState(false)
  // 20/10/2026: "Segna rientrata" — mezzo riportato prima della riconsegna prevista.
  const [rientroBooking, setRientroBooking] = useState<Booking | null>(null)
  const [selectedBookingForDanniPenali, setSelectedBookingForDanniPenali] = useState<Booking | null>(null)
  const [danniPenaliInitialTab, setDanniPenaliInitialTab] = useState<'danni' | 'penali'>('danni')

  // Confirmation Modal State (commented out - unused, causing build errors)
  // const [confirmationModalOpen, setConfirmationModalOpen] = useState(false)
  // const [confirmationModalConfig, setConfirmationModalConfig] = useState<{
  //   title: string
  //   message: string
  //   isDangerous?: boolean
  //   onConfirm: () => void | Promise<void>
  // } | null>(null)

  async function openEditCustomer(customerId: string) {
    if (!customerId || customerId === 'undefined') {
      alert("ID cliente non valido. Impossibile aprire la scheda cliente.")
      return
    }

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
      } else {
        throw new Error('Customer not found')
      }
    } catch (error: unknown) {
      const _errMsg = error instanceof Error ? error.message : String(error)
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const errCode = typeof error === 'object' && error !== null ? String((error as Record<string, any>).code ?? '') : ''
      console.error('Error fetching customer for edit:', error)

      // More helpful error message
      if (errCode === 'PGRST116' || _errMsg?.includes('not found')) {
        alert("Cliente non trovato nel database.\n\nIl cliente potrebbe essere stato creato sul sito web ma non ha ancora un profilo completo nell'admin panel.\n\nContatta il supporto tecnico per risolvere questo problema.")
      } else {
        alert("Impossibile caricare i dati del cliente per la modifica.\n\nErrore: " + (_errMsg || 'Errore sconosciuto'))
      }
    }
  }

  // Auto-calculate return time (pickup time - 1h30 like main website)
  const calculateReturnTime = (pickupTime: string): string => {
    if (!pickupTime) return ''
    const [hours, minutes] = pickupTime.split(':').map(Number)
    const tempDate = new Date()
    tempDate.setHours(hours, minutes, 0)
    tempDate.setMinutes(tempDate.getMinutes() - 90) // Subtract 1h30
    const returnHours = String(tempDate.getHours()).padStart(2, '0')
    const returnMinutes = String(tempDate.getMinutes()).padStart(2, '0')
    return `${returnHours}:${returnMinutes}`
  }

  // 2026-09-12 (direzione): si puo' noleggiare anche per poche ore nello STESSO
  // giorno — il prezzo resta comunque quello di una giornata intera. Quando la
  // riconsegna cade nello stesso giorno del ritiro, l'orario suggerito
  // "ritiro - 1h30" finirebbe PRIMA del ritiro e la prenotazione verrebbe
  // rifiutata dalla validazione: in quel caso si propone la fine dell'ultima
  // fascia di riconsegna del giorno (es. 17:00) e, se non basta, ritiro + 1h30.
  const minutesToTime = (m: number): string => {
    const c = Math.max(0, Math.min(23 * 60 + 45, m))
    return `${String(Math.floor(c / 60)).padStart(2, '0')}:${String(c % 60).padStart(2, '0')}`
  }
  // 19/09/2026 (direzione): la riconsegna proposta in automatico e' il GIORNO
  // DOPO il ritiro (con l'ora a "ritiro - 1h30"). Resta possibile il noleggio a
  // ore: basta riportare a mano la Data Riconsegna sullo stesso giorno del
  // ritiro, e quella scelta non viene piu' toccata.
  const giornoDopo = (iso: string): string => {
    if (!iso) return ''
    const [y, m, d] = iso.split('-').map(Number)
    if (!y || !m || !d) return ''
    const dt = new Date(Date.UTC(y, m - 1, d))
    dt.setUTCDate(dt.getUTCDate() + 1)
    return dt.toISOString().split('T')[0]
  }

  const suggestReturnTime = (pickupTime: string, pickupDate?: string, returnDate?: string): string => {
    if (!pickupTime) return ''
    const sameDay = !!pickupDate && !!returnDate && pickupDate === returnDate
    if (!sameDay) return calculateReturnTime(pickupTime)
    const [ph, pm] = pickupTime.split(':').map(Number)
    const pickupMin = ph * 60 + pm
    const ranges = rentalHoursFor(returnDate, 'return')
    const lastEnd = ranges && ranges.length > 0 ? ranges[ranges.length - 1][1] : null
    if (lastEnd != null && lastEnd > pickupMin) return minutesToTime(lastEnd)
    return minutesToTime(pickupMin + 90)
  }

  // Get available vehicles based on selected dates and times
  const availableVehicles = useMemo((): Vehicle[] => {
    // If no dates selected, show all vehicles
    if (!formData.pickup_date || !formData.return_date) {
      logger.log('[Vehicle Availability] No dates selected - showing all vehicles:', vehicles.length)
      return vehicles
    }

    // Use the availability engine to filter vehicles
    const pickupTime = formData.pickup_time || '09:00'
    const returnTime = formData.return_time || '18:00'

    // Combine all bookings for availability checking - ONLY non-cancelled bookings
    const allBookingsForCheck = [...bookings, ...carWashBookings].filter(b => b.status !== 'cancelled')

    logger.log('[Vehicle Availability] Checking availability for:', {
      dates: `${formData.pickup_date} ${pickupTime} → ${formData.return_date} ${returnTime}`,
      totalVehicles: vehicles.length,
      totalBookings: allBookingsForCheck.length
    })

    const filteredVehicles = getAvailableVehicles(
      vehicles,
      formData.pickup_date,
      formData.return_date,
      pickupTime,
      returnTime,
      allBookingsForCheck,
      editingId || undefined
    )

    // Log which vehicles were filtered out and WHY (with actual reason from availability check)
    const filteredOut = vehicles.filter(v => !filteredVehicles.includes(v))
    if (filteredOut.length > 0) {
      logger.log('[Vehicle Availability] ===== FILTERED OUT VEHICLES =====')
      filteredOut.forEach(v => {
        // Get the actual reason from isVehicleAvailable
        const result = isVehicleAvailable(v, formData.pickup_date, formData.return_date, pickupTime, returnTime, allBookingsForCheck, editingId || undefined)
        logger.log(`[FILTERED OUT] ${v.display_name} (${v.plate || v.targa || 'no plate'}): ${result.reason || 'Unknown reason'}`)
      })
      logger.log('[Vehicle Availability] ================================')
    }

    logger.log('[Vehicle Availability] Available:', filteredVehicles.length, 'of', vehicles.length)

    return filteredVehicles
  }, [vehicles, formData.pickup_date, formData.return_date, formData.pickup_time, formData.return_time, bookings, carWashBookings, editingId])

  // Base vehicles for dropdown (before adding same-day availability)
  // This will be enhanced later after vehicleEarliestTimes is calculated
  const baseVehiclesForDropdown = useMemo((): Vehicle[] => {
    // Start with available vehicles
    let result = [...availableVehicles]

    // If editing, ensure selected vehicle is included
    if (editingId && formData.vehicle_id) {
      const isSelectedInResult = result.some(v => v.id === formData.vehicle_id)
      if (!isSelectedInResult) {
        const selectedVehicle = vehicles.find(v => v.id === formData.vehicle_id)
        if (selectedVehicle) {
          logger.log('[Vehicle Dropdown] Adding currently selected vehicle to dropdown:', selectedVehicle.display_name)
          result = [selectedVehicle, ...result]
        }
      }
    }

    return result
  }, [availableVehicles, editingId, formData.vehicle_id, vehicles])


  // Calculate earliest available time for each vehicle based on existing bookings and automatic wash
  const vehicleEarliestTimes = useMemo(() => {
    // If no dates selected, return empty map
    if (!formData.pickup_date || !formData.return_date) return new Map<string, Date>()

    const pickupDateTime = new Date(`${formData.pickup_date}T${formData.pickup_time || '00:00'}:00`)
    const returnDateTime = new Date(`${formData.return_date}T${formData.return_time || '23:59'}:00`)

    const times = new Map<string, Date>()

    vehicles.forEach(vehicle => {
      // Find all bookings (rental AND service) for this vehicle
      const allBookings = [...bookings, ...carWashBookings].filter(booking => {
        if (editingId && booking.id === editingId) return false // Skip current booking if editing
        if (!isBookingForVehicle(booking, vehicle)) return false
        if (booking.status === 'cancelled') return false
        return true
      })

      // Find the latest end time that conflicts with our requested pickup
      let latestConflictEnd: Date | null = null

      for (const booking of allBookings) {
        const bookingStart = new Date(booking.pickup_date)
        const bookingEnd = new Date(booking.dropoff_date)

        // Check if this booking conflicts with our requested period
        // This correctly handles:
        // 1. Same-day returns (bookingEnd on pickup date)
        // 2. Multi-day bookings that span the pickup date
        // 3. Bookings that end before pickup date (no overlap = no conflict)
        const hasOverlap = (pickupDateTime < bookingEnd && returnDateTime > bookingStart)

        if (hasOverlap) {
          if (!latestConflictEnd || bookingEnd > latestConflictEnd) {
            latestConflictEnd = bookingEnd
          }
        }
      }

      // If there's a conflict, calculate earliest available time
      if (latestConflictEnd) {
        // Buffer post-noleggio (default 75 = 30min stacco + 45min lavaggio).
        // Letto da Centralina Pro > Automazioni via getRentalBufferMinutes().
        const earliestAvailable = new Date(latestConflictEnd.getTime() + getRentalBufferMinutes() * 60 * 1000)
        times.set(vehicle.id, earliestAvailable)

        logger.log(`[Earliest Time] ${vehicle.display_name}: Conflict ends at ${latestConflictEnd.toLocaleTimeString('it-IT')}, available at ${earliestAvailable.toLocaleTimeString('it-IT')} (after wash)`)
      }
    })

    return times
  }, [vehicles, bookings, carWashBookings, formData.pickup_date, formData.return_date, formData.pickup_time, formData.return_time, editingId])

  // FINAL vehicles for dropdown - trust the availability engine completely
  // The availability engine (vehicleAvailability.ts) handles all conflict detection with proper Rome timezone
  const vehiclesForDropdown = useMemo((): Vehicle[] => {
    // Admin override: show ALL vehicles if checkbox is checked
    if (showAllVehicles) {
      // Con l'override si vede tutto, mezzi archiviati compresi: e' l'unico
      // modo di registrare un noleggio vecchio di un'auto tolta dal listino.
      const idNoti = new Set(vehicles.map(v => v.id))
      const tutti = [...vehicles, ...veicoliArchiviati.filter(v => !idNoti.has(v.id))]
      logger.log('[Vehicle Dropdown] ADMIN OVERRIDE: Showing all vehicles:', tutti.length)
      return tutti
    }

    // Start with the base vehicles (already filtered by availability engine)
    const result = [...baseVehiclesForDropdown]

    // Add vehicles with same-day returns that have an earliest available time
    // These vehicles are NOT in baseVehiclesForDropdown because they have conflicts,
    // but we want to show them with their earliest available time hint
    if (formData.pickup_date) {
      const sameDayVehicleIds = new Set<string>()

      vehicleEarliestTimes.forEach((earliestTime, vehicleId) => {
        // If vehicle has an earliest time AND is not already in result, it's a same-day return
        if (!result.some(v => v.id === vehicleId)) {
          const vehicle = vehicles.find(v => v.id === vehicleId)
          if (vehicle) {
            // Only add if earliest time is within business hours on the pickup date
            const pickupDateStr = formData.pickup_date
            const earliestDateStr = earliestTime.toISOString().split('T')[0]
            const earliestHour = earliestTime.getHours()

            if (earliestDateStr === pickupDateStr && earliestHour < 19) {
              sameDayVehicleIds.add(vehicleId)
              result.push(vehicle)
              logger.log(`[Vehicle Dropdown] Adding same-day return: ${vehicle.display_name} (${vehicle.plate}) - available from ${earliestTime.toLocaleTimeString('it-IT', { hour: '2-digit', minute: '2-digit' })}`)
            }
          }
        }
      })
    }

    logger.log('[Vehicle Dropdown] Final list:', result.length, 'vehicles:', result.map(v => v.display_name))

    return result
  }, [baseVehiclesForDropdown, formData.pickup_date, vehicles, vehicleEarliestTimes, showAllVehicles, veicoliArchiviati])

  // Pickup/dropoff locations: built-ins (office, domicilio) + configurable
  // entries from Centralina Pro (Servizi → Luoghi di Ritiro). Fee is
  // computed as km × delivery.price_per_km in configOverlay.
  // 2026-07-18: rimosse le consegne preimpostate (aeroporti). Restano solo
  // Ufficio DR7 e Consegna a domicilio (indirizzo custom). Il domicilio
  // comunica con la Centralina Pro via delivery.price_per_km (tariffa €/km).
  const LOCATIONS = useMemo(() => [
    { value: 'dr7_office', label: 'Viale Marconi, 229, 09131 Cagliari CA', fee: 0 },
    { value: 'domicilio', label: 'Consegna a domicilio (inserisci indirizzo)', fee: 0 },
  ], [])

  // 2026-05-29: tariffa €/km consegna domicilio per categoria del veicolo
  // selezionato. Mostrata come hint sopra i campi "Costo consegna" /
  // "Costo ritiro" cosi' l'operatore sa quanto fatturare al cliente senza
  // dover aprire Centralina Pro. Null = nessun prezzo configurato per la
  // categoria (banner amber sul form).
  const deliveryRateForSelectedVehicle = useMemo(() => {
    const v = vehicles.find(x => x.id === formData.vehicle_id)
    const cat = String(v?.category || '').toLowerCase().trim() || null
    return getDeliveryPricePerKmForCategory(rentalConfig, cat)
  }, [vehicles, formData.vehicle_id, rentalConfig])

  // 15/12/2026 (direzione): cambiando veicolo dopo aver scelto l'indirizzo, il
  // costo calcolato segue la nuova tariffa (vedi utils/costoTragitto.ts). Vale
  // solo per l'indirizzo scelto in questa schermata: una prenotazione riaperta
  // tiene il suo prezzo.
  const tragittoRef = useRef<Partial<Record<'delivery' | 'pickup', { via: string; km: number; tariffa: number }>>>({})
  useEffect(() => {
    const tariffa = deliveryRateForSelectedVehicle
    if (tariffa == null) return
    const nuovo = (verso: 'delivery' | 'pickup', via: string, costo: string) => {
      const t = tragittoRef.current[verso]
      return t && t.via === via ? ricalcolaCosto(costo, t.km, t.tariffa, tariffa) : null
    }
    const consegna = nuovo('delivery', formData.delivery_street, formData.delivery_fee)
    const ritiro = nuovo('pickup', formData.pickup_street, formData.pickup_fee)
    if (consegna != null) tragittoRef.current.delivery!.tariffa = tariffa
    if (ritiro != null) tragittoRef.current.pickup!.tariffa = tariffa
    if (consegna == null && ritiro == null) return
    setFormData(prev => ({
      ...prev,
      ...(consegna != null ? { delivery_fee: consegna } : {}),
      ...(ritiro != null ? { pickup_fee: ritiro } : {}),
    }))
  // Solo al cambio di tariffa: gli altri campi si leggono com'erano in quel momento.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [deliveryRateForSelectedVehicle])

  const [userEmail, setUserEmail] = useState<string | null>(null)

  useEffect(() => {
    // Apertura tab: se le stesse letture sono state fatte da poco si riusano,
    // cosi' tornare su Noleggio non ricarica mezza tabella. Ogni ricarica
    // dopo un salvataggio passa da `loadData()` senza opzioni e rilegge.
    loadData({ useCache: true })
    // Fetch current user email
    supabase.auth.getUser().then(({ data }) => {
      if (data.user) {
        setUserEmail(data.user.email || null)
      }
    })
  }, [])

  // DISABLED: Auto-calculation of total amount
  // Admins will manually enter the total price
  /*
  useEffect(() => {
    // Only calculate if we have all required fields
    if (!formData.vehicle_id || !formData.pickup_date || !formData.return_date) {
      return
    }
   
    const selectedVehicle = vehicles.find(v => v.id === formData.vehicle_id)
    if (!selectedVehicle) return
   
    // Calculate number of rental days
    const pickupDate = new Date(formData.pickup_date)
    const returnDate = new Date(formData.return_date)
    const diffTime = Math.abs(returnDate.getTime() - pickupDate.getTime())
    const diffDays = Math.ceil(diffTime / (1000 * 60 * 60 * 24))
   
    if (diffDays <= 0) return
   
    // Check for special pricing rule (e.g. Massimo Runchina)
    const customerName = customers.find(c => c.id === formData.customer_id)?.full_name
    const specialRule = getSpecialPricing(customerName)
   
    if (specialRule) {
      logger.log('[ReservationsTab] Applying special pricing for:', customerName)

      // Calculate special total (includes tiered discounts + noCents rounding)
      const specialTotal = calculateSpecialPrice(specialRule, diffDays)

      setFormData(prev => ({
        ...prev,
        total_amount: specialTotal.toFixed(2),
        // Force options to match website config
        unlimited_km: specialRule.includesUnlimitedKm,
        km_limit: specialRule.includesUnlimitedKm ? '0' : prev.km_limit,
        deposit: specialRule.noDeposit ? '0' : prev.deposit,
      }))

      return
    }
   
    // Standard Calculation
    // Get vehicle daily rate (convert from cents to euros)
    const vehicleDailyRate = getDailyRateFromConfig(selectedVehicle, diffDays)
   
    // Get Kasko daily cost
    const kaskoOptions = getInsuranceOptions(selectedVehicle, undefined, configOverlay, rentalConfig)
    const selectedKasko = kaskoOptions.find(k => k.id === formData.insurance_option)
    const kaskoDailyCost = selectedKasko?.pricePerDay || 0
   
    // Calculate total: (vehicle rate + kasko) * days
    const totalAmount = (vehicleDailyRate + kaskoDailyCost) * diffDays
   
    // Update form data with calculated total
    setFormData(prev => ({
      ...prev,
      total_amount: totalAmount.toFixed(2)
    }))
  }, [formData.vehicle_id, formData.pickup_date, formData.return_date, formData.insurance_option, vehicles, formData.customer_id, customers])
  */

  // Auto-apply special pricing for VIP clients (Massimo, Jeanne)
  useEffect(() => {
    // In modifica il prezzo e i km sono gia' concordati: non riscriverli.
    if (editingId) return
    if (!formData.customer_id || !formData.pickup_date || !formData.return_date) return

    const customerName = customers.find(c => c.id === formData.customer_id)?.full_name
    const specialRule = getSpecialPricing(customerName)
    if (!specialRule) return

    const pickupDate = new Date(formData.pickup_date)
    const returnDate = new Date(formData.return_date)
    const diffTime = Math.abs(returnDate.getTime() - pickupDate.getTime())
    const diffDays = Math.ceil(diffTime / (1000 * 60 * 60 * 24))
    if (diffDays <= 0) return

    const specialTotal = calculateSpecialPrice(specialRule, diffDays)

    setFormData(prev => ({
      ...prev,
      total_amount: specialTotal.toFixed(2),
      unlimited_km: specialRule.includesUnlimitedKm,
      km_limit: specialRule.includesUnlimitedKm ? '0' : prev.km_limit,
      deposit: specialRule.noDeposit ? '0' : prev.deposit,
    }))
  }, [formData.customer_id, formData.pickup_date, formData.return_date, customers, editingId])

  // Reset insurance option when vehicle or tier changes
  useEffect(() => {
    // 17/09/2026: in modifica, finche' veicolo e assicurazione sono quelli
    // salvati, l'assicurazione della prenotazione resta la sua (la fascia o la
    // config che arrivano dopo l'apertura non devono sostituirla da sole).
    const snapEdit = editingId ? editFormSnapshotRef.current : null
    if (snapEdit
      && formData.vehicle_id === snapEdit.vehicle_id
      && formData.insurance_option === snapEdit.insurance_option) return
    if (formData.vehicle_id) {
      const selectedVehicle = vehicles.find(v => v.id === formData.vehicle_id)
      if (!selectedVehicle) return;

      const activeTier = customerTier?.tier
      const availableOptions = getInsuranceOptions(selectedVehicle, activeTier, configOverlay, rentalConfig)

      // Check if current insurance option is valid for this vehicle + tier
      const isCurrentOptionValid = availableOptions.some(opt => opt.id === formData.insurance_option)

      // Se l'opzione corrente non e' valida per questo veicolo, NON forzare
      // KASKO_BASE (per Urban/Fiat Panda KASKO_BASE non esiste tra le opzioni
      // Centralina Pro → restava un id invalido e il contratto mostrava
      // "Kasko Base" invece di RCA). Ripieghiamo sulla prima opzione VALIDA
      // della categoria (RCA se presente, è la base per ogni categoria).
      if (!isCurrentOptionValid && availableOptions.length > 0) {
        // Prefer a RCA option (match by id OR by name, since Centralina ids are
        // random hashes), else the first valid option for the category.
        const rca = availableOptions.find(opt => soloRca(opt.label || ''))
        const fallbackId = (rca?.id || availableOptions[0].id) as KaskoTier
        setFormData(prev => ({ ...prev, insurance_option: fallbackId }))
      }
    }
    // rentalConfig + configOverlay MUST be deps: la config Centralina spesso
    // carica DOPO la selezione del veicolo. Senza queste dipendenze l'effetto
    // non si ri-eseguiva al caricamento config, e per categorie non-legacy
    // (scooter/urban/suv_luxury...) restava il fallback overlay (supercars
    // Kasko Base) invece dell'RCA della categoria — il booking salvava
    // l'assicurazione sbagliata in modo intermittente (bug 2026-06-08).
  }, [formData.vehicle_id, vehicles, formData.insurance_option, customerTier, rentalConfig, configOverlay, editingId])

  // Default KM in base alla CATEGORIA del veicolo selezionato:
  //  - categorie configurate come illimitate in Centralina (tabella km vuota →
  //    getKmIncluded === 'unlimited', cioè Urban/scooter e Flotta Aziendale/
  //    supercar_elit) → default km ILLIMITATI;
  //  - tutte le altre → km a tabella (NON illimitati).
  // Si RI-IMPOSTA a ogni cambio veicolo (in entrambe le direzioni): senza il
  // reset a false, una volta scelto un veicolo unlimited restava illimitato per
  // TUTTE le categorie successive (bug 2026-06-10). È solo un DEFAULT: dopo,
  // l'operatore può spuntare/togliere "illimitati" a mano (non viene risovrascritto
  // perché unlimited_km non è tra le dipendenze). Solo su NUOVA prenotazione.
  useEffect(() => {
    if (!formData.vehicle_id || editingId || !rentalConfig) return
    const v = vehicles.find(x => x.id === formData.vehicle_id)
    if (!v) return
    const cat = v.category || '_global'
    const catUnlimited = getKmIncluded(rentalConfig, 1, cat) === 'unlimited'
    setFormData(prev => prev.unlimited_km === catUnlimited
      ? prev
      : (catUnlimited
          ? { ...prev, unlimited_km: true, km_limit: 'Illimitati' }
          : { ...prev, unlimited_km: false }))
  }, [formData.vehicle_id, vehicles, rentalConfig, editingId])

  // Auto-set sforo (km_overage_fee) based on config overrides > vehicle type
  useEffect(() => {
    if (formData.vehicle_id && !editingId) {
      const selectedVehicle = vehicles.find(v => v.id === formData.vehicle_id)
      if (!selectedVehicle) return
      if (!formData.unlimited_km) {
        // Priority: per-vehicle override da Centralina > category da Centralina
        const vehicleOverride = getVehicleSforoOverride(rentalConfig, formData.vehicle_id)
        const newSforo = vehicleOverride || getSforoForCategory(selectedVehicle, rentalConfig)
        setFormData(prev => ({ ...prev, km_overage_fee: newSforo }))
      }
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [formData.vehicle_id, rentalConfig])

  async function loadData(opts: { useCache?: boolean } = {}) {
    setLoading(true)
    // `useCache` e' vero SOLO all'apertura della tab: tornare su Noleggio dopo
    // pochi secondi non deve riscaricare mezza tabella. Tutti i richiami dopo
    // un salvataggio arrivano senza opzioni, quindi rileggono dal database e
    // il numero a video e' quello appena scritto.
    const bypass = !opts.useCache
    try {
      // 25/08/2026 - apertura della tab: da SOMMA a MASSIMO.
      //
      // Le letture qui sotto sono indipendenti fra loro, ma erano sei `await`
      // in fila: il tempo di apertura era la somma dei sei (12 s misurati).
      // Ora partono tutte INSIEME e si aspettano insieme. Stesse tabelle,
      // stesse colonne, stesse righe: non si carica un dato in meno.
      //
      // 2026-07-27 FIX (bug Andrea Testa): PostgREST limita ogni richiesta a
      // 1000 righe, quindi le tabelle grandi vanno paginate o le prenotazioni
      // piu' vecchie spariscono. `fetchAllRows` pagina esattamente come prima,
      // ma chiede le pagine in parallelo invece che una dopo l'altra.
      //
      // NB: i builder di supabase-js partono solo quando qualcuno chiama
      // `then()`, quindi qui va messo `.then(r => r)` - senza, la richiesta
      // resterebbe ferma fino all'await e non ci sarebbe nessun parallelismo.
      //
      // 05/10/2026 - due letture invece di una.
      //
      // Prima si scaricavano TUTTE le prenotazioni con `select('*')` (102
      // colonne): 2.539 righe = 9,2 MB di JSON (13 MB misurati dal browser) a
      // ogni apertura, di cui 1.510 lavaggi che qui non si mostrano mai.
      // Ora:
      //  - `bookingsPromise`: SOLO le righe del business a video, intere. Il
      //    filtro lato server rispecchia quello client (che resta comunque
      //    applicato sotto), quindi l'elenco e' identico.
      //  - `slimPromise`: TUTTE le righe ma con le sole colonne che servono a
      //    disponibilita' (lavaggi/meccanica) e ai clienti derivati dalle
      //    prenotazioni. Stesse righe di prima, nessuna in meno.
      const filtroBusiness = viewMode === 'uscite'
        ? (q: any) => q.eq('service_type', USCITA_SERVICE_TYPE) // eslint-disable-line @typescript-eslint/no-explicit-any
        : isAltroBusiness
          ? (q: any) => q.eq('service_type', serviceType) // eslint-disable-line @typescript-eslint/no-explicit-any
          : (q: any) => q.or(`service_type.is.null,service_type.not.in.(car_wash,mechanical_service,mechanical,heli_rental,boat_rental,stay_rental,${USCITA_SERVICE_TYPE})`) // eslint-disable-line @typescript-eslint/no-explicit-any
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const bookingsPromise = loadCached(`reservations:bookings:${serviceType || 'terra'}:${viewMode}`, () => fetchAllRows<any>((from, to) => filtroBusiness(supabase
        .from('bookings')
        .select('*'))
        .order('created_at', { ascending: false })
        .range(from, to)), { bypass })

      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const slimPromise = loadCached('reservations:bookings-slim', () => fetchAllRows<any>((from, to) => supabase
        .from('bookings')
        .select(COLONNE_PRENOTAZIONI_LEGGERE)
        .order('created_at', { ascending: false })
        .range(from, to)).then(r => ({
          ...r,
          // booking_details ricostruito con i soli rami letti da
          // vehicleAvailability (vehicle_id, vehicle_plate) e dai clienti
          // derivati (customer, customer_id).
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          data: r.data.map(({ bd_customer, bd_customer_id, bd_vehicle_id, bd_vehicle_plate, ...resto }: any) => ({
            ...resto,
            booking_details: {
              customer: bd_customer ?? undefined,
              customer_id: bd_customer_id ?? undefined,
              vehicle_id: bd_vehicle_id ?? undefined,
              vehicle_plate: bd_vehicle_plate ?? undefined,
            },
          })),
        })), { bypass })

      const contractsPromise = loadCached('reservations:contracts', () => fetchAllRows<{ booking_id: string; signed_pdf_url: string | null }>((from, to) => supabase
        .from('contracts')
        .select('booking_id, signed_pdf_url')
        .range(from, to), { dedupeById: false }), { bypass })

      // customers_extended passa dalla Netlify function (bypassa la RLS e
      // pagina oltre le 1000 righe).
      const customersExtendedPromise = loadCached('reservations:customers_extended', async () => {
        try {
          // ?fields=picker: qui i clienti servono solo come anagrafica di
          // scelta (nome, contatti, patente, nascita). Misurato in produzione:
          // la riga intera pesa 5,13 MB su 2059 clienti, questa 0,65 MB.
          // Stessi 2059 clienti, nessuno in meno.
          const custResponse = await authFetch('/.netlify/functions/list-customers?fields=picker')
          const custResult = await custResponse.json()
          if (custResponse.ok && custResult.customers) {
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            return { rows: custResult.customers as any[], error: null as { message: string } | null }
          }
          // 25/08/2026: se `?fields=picker` fallisce si richiede l'anagrafica
          // intera invece di restare senza clienti. Qui dentro c'e' la ricerca
          // cliente della prenotazione: senza queste righe restano solo i
          // clienti gia' visti in una prenotazione passata, e un cliente
          // appena creato non compare MAI.
          console.error('[ReservationsTab] list-customers?fields=picker fallito, riprovo intero:', custResult?.error)
          const fullResponse = await authFetch('/.netlify/functions/list-customers')
          const fullResult = await fullResponse.json()
          if (fullResponse.ok && fullResult.customers) {
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            return { rows: fullResult.customers as any[], error: null as { message: string } | null }
          }
          return { rows: null, error: { message: fullResult?.error || custResult?.error } as { message: string } | null }
        } catch (e: unknown) {
          const errMsg = e instanceof Error ? e.message : String(e)
          return { rows: null, error: { message: errMsg } as { message: string } | null }
        }
      }, { bypass })

      const legacyCustomersPromise = loadCached('reservations:customers_legacy', () => supabase
        .from('customers')
        .select('*')
        .order('created_at', { ascending: false })
        .then(r => r), { bypass })

      // I mezzi selezionabili. Terra li prende dalla flotta (`vehicles`);
      // Mare, Aria e Soggiorni dal catalogo del business.
      const vehiclesPromise = loadCached(`reservations:vehicles:${serviceType || 'terra'}`, () => (isAltroBusiness
        ? supabase
            .from('noleggio_catalog')
            .select('id, name, price_per_day, is_active')
            .eq('service_type', serviceType)
            .order('sort_order', { ascending: true })
            .order('name', { ascending: true })
        : supabase
            .from('vehicles')
            .select('*')
            .or('status.neq.retired,display_name.eq.Test')
            .order('display_name')
      ).then(r => r), { bypass })

      const reservationsPromise = fetch(`${API_BASE}/reservations`, {
        headers: { 'Authorization': `Bearer ${API_TOKEN}` }
      }).then(async r => {
        if (!r.ok) {
          console.error('Reservations API error:', r.status, await r.text())
          return { data: [] }
        }
        return r.json()
      }).catch((apiError) => {
        console.error('API fetch error:', apiError)
        return { data: [] }
      })

      const [bookingsRes, contractsRes, slimRes] = await Promise.all([bookingsPromise, contractsPromise, slimPromise])

      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const businessBookings: any[] = bookingsRes.data
      // Tutte le prenotazioni, colonne leggere: disponibilita' e clienti derivati.
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const allBookings: any[] = slimRes.data
      const bookingsError: unknown = bookingsRes.error || slimRes.error

      // Contratti presi a parte per evitare i problemi di join. Paginati come
      // i bookings cosi' il link "contratto firmato" non sparisce sulle
      // prenotazioni piu' vecchie.
      const contractsMap = new Map()
      const contractsError: unknown = contractsRes.error
      contractsRes.data.forEach(c => contractsMap.set(c.booking_id, c))

      if (contractsError) {
        console.error('Failed to load contracts:', contractsError)
      }

      if (bookingsError) {
        console.error('Failed to load bookings:', bookingsError)
      }

      // Client-side filter: 
      // Keep if service_type is NOT 'car_wash' AND NOT 'mechanical_service'
      // We removed the !b.service_name check because some rental bookings might have it populated now

      // First, extract car wash and mechanical bookings for availability checking
      const carWashAndMechanicalBookings = (allBookings || []).filter(b =>
        b.service_type === 'car_wash' ||
        b.service_type === 'mechanical_service' ||
        b.service_type === 'mechanical'
      )

      logger.log('[ReservationsTab] Car wash/mechanical bookings:', carWashAndMechanicalBookings.length)
      setCarWashBookings(carWashAndMechanicalBookings)

      // Then filter out service bookings from main bookings display.
      // 2026-07-11: le Uscite Straordinarie vivono in un subtab dedicato di
      // Noleggio. In viewMode='uscite' mostriamo SOLO le uscite; in 'bookings'
      // (default) le escludiamo cosi' non si mescolano con le prenotazioni.
      // Su un business dedicato (Mare / Aria / Soggiorni) si mostrano SOLO le
      // sue prenotazioni; su Terra resta il filtro storico.
      const filteredBookings = (businessBookings || []).filter(b => {
        if (b.status === 'deleted') return false
        // 2026-08-14: le Uscite Straordinarie esistono su OGNI business e
        // condividono lo stesso service_type; il business sta su vehicle_type /
        // booking_details.uscita.business (assente = Terra). Va valutato PRIMA
        // del filtro per business, che confronta service_type e le scarterebbe
        // tutte su Mare/Aria/Soggiorni.
        if (viewMode === 'uscite') {
          return b.service_type === USCITA_SERVICE_TYPE && uscitaBelongsTo(b, serviceType)
        }
        if (isAltroBusiness) return b.service_type === serviceType
        return (
          b.service_type !== 'car_wash' &&
          b.service_type !== 'mechanical_service' &&
          b.service_type !== 'mechanical' &&
          // NON sono noleggio auto: i Tour Aria/Mare/Soggiorni hanno le loro tab dedicate.
          b.service_type !== 'heli_rental' &&
          b.service_type !== 'boat_rental' &&
          b.service_type !== 'stay_rental' &&
          // Le uscite hanno la loro vista (gestita sopra): qui restano fuori.
          b.service_type !== USCITA_SERVICE_TYPE
        )
      }).map(b => ({
        ...b,
        contracts: contractsMap.get(b.id) || null
      }))

      logger.log('[ReservationsTab] Bookings fetched (raw):', businessBookings?.length, 'leggere:', allBookings?.length)
      logger.log('[ReservationsTab] Bookings after filter:', filteredBookings.length)

      if (filteredBookings.length > 0) {
        logger.log('[ReservationsTab] First booking sample:', filteredBookings[0])
      }

      setBookings(filteredBookings)

      // 01/09/2026 - primo disegno appena ci sono le prenotazioni.
      //
      // Lo spinner copriva TUTTA la tab fino all'ultima delle sei letture:
      // l'elenco era gia' pronto ma restava nascosto mentre arrivavano
      // anagrafica clienti, flotta e API reservations. Ora l'elenco compare
      // subito; le altre letture proseguono e riempiono form e dropdown
      // qualche decimo di secondo dopo, senza cambiare nulla di cio' che si
      // vede in tabella.
      setLoading(false)

      // I clienti "derivati" dalle prenotazioni. Prima erano una SECONDA
      // lettura completa di `bookings` (stesse righe, sei colonne) e per di
      // piu' senza paginazione, quindi tagliata a 1000 righe: i clienti delle
      // prenotazioni piu' vecchie non arrivavano mai. Ora si riusano le righe
      // gia' in memoria - piu' complete, non meno - riordinate come prima
      // (booked_at decrescente) perche' l'ordine decide quale nome vince
      // quando lo stesso cliente compare su piu' prenotazioni.
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const bookingsForCustomers: any[] = [...allBookings].sort((a, b) => {
        const ta = a.booked_at ? new Date(a.booked_at).getTime() : 0
        const tb = b.booked_at ? new Date(b.booked_at).getTime() : 0
        return tb - ta
      })

      // CRITICAL FIX: Use customer ID as the canonical Map key
      // This ensures no duplicates and all customers from customers_extended are loaded
      const customerMap = new Map<string, Customer>()


      if (bookingsForCustomers) {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        bookingsForCustomers.forEach((booking: any) => {
          const details = booking.booking_details?.customer || {}
          const customerName = booking.customer_name || details.fullName || 'Cliente'
          const customerEmail = booking.customer_email || details.email || null
          const customerPhone = booking.customer_phone || details.phone || null

          // CRITICAL FIX: Extract customer ID from multiple sources
          // 1. booking.user_id (for website bookings)
          // 2. booking.booking_details.customer.customerId (for admin panel bookings)
          // 3. booking.booking_details.customer_id (alternative location)
          const uuidRegex = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

          let customerId = booking.user_id

          // If user_id is null or invalid, check booking_details
          if (!customerId || !uuidRegex.test(customerId)) {
            customerId = details.customerId || booking.booking_details?.customer_id
          }

          // Validate the extracted customer ID
          const hasValidCustomerId = customerId && uuidRegex.test(customerId)

          if (!hasValidCustomerId) {
            // Skip customers without valid UUID - they'll come from customers_extended
            return
          }

          // ✅ FIX: Always use customer ID (UUID) as the Map key
          const existing = customerMap.get(customerId)
          if (existing) {
            // Update existing entry with additional data
            if (!existing.phone && customerPhone) existing.phone = customerPhone
            if (!existing.email && customerEmail) existing.email = customerEmail
            if (existing.full_name === 'Cliente' && customerName) existing.full_name = customerName
          } else {
            // Create new entry with customer ID as key
            customerMap.set(customerId, {
              id: customerId, // Always a valid UUID at this point
              full_name: customerName,
              email: customerEmail,
              phone: customerPhone,
              driver_license_number: null,
              notes: null,
              created_at: booking.booked_at,
              updated_at: booking.booked_at
            })
          }
        })
      }

      logger.log('[ReservationsTab] Customers from bookings:', customerMap.size)

      // customers_extended: la richiesta e' partita a inizio loadData.
      const custOutcome = await customersExtendedPromise
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const customersExtendedData: any[] | null = custOutcome.rows
      const customersExtendedError: { message: string } | null = custOutcome.error

      if (customersExtendedError) {
        // Silenzioso non va bene: senza anagrafica la ricerca cliente sembra
        // funzionare ma mostra solo chi ha gia' prenotato, e l'operatore crede
        // che il cliente non esista.
        console.error('Failed to load customers_extended:', customersExtendedError)
        toast.error('Anagrafica clienti non caricata: la ricerca cliente e\' incompleta. Ricarica la pagina.')
      } else if (customersExtendedData) {
        logger.log('[ReservationsTab] Customers from customers_extended:', customersExtendedData.length)

        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        customersExtendedData.forEach((c: any) => {
          // Map to local Customer interface.
          // 2026-08-25: il nome NON dipende piu' solo da `tipo_cliente`. Le
          // righe con tipo nullo (registrazione sito, invito, import) finivano
          // a "N/A" e il cliente restava introvabile cercandolo per nome, pur
          // essendo in anagrafica. Vedi utils/customerName.ts.
          const fullName = customerDisplayName(c)

          const mappedCustomer: Customer = {
            id: c.id,
            full_name: fullName,
            email: c.email || null,
            phone: c.telefono || null,
            driver_license_number: c.numero_patente || null,
            notes: c.note || null,
            created_at: c.created_at,
            updated_at: c.updated_at || c.created_at,
            scadenza_patente: c.scadenza_patente || c.data_scadenza_patente || c.metadata?.patente?.scadenza || null,
            // Dati necessari per auto-classificare la Fascia (come PreventiviTab).
            // Senza questi, customerTier resta undefined e il prezzo km illimitati
            // cade sul default Fascia A invece della fascia reale del cliente.
            data_nascita: c.data_nascita || null,
            data_rilascio_patente: c.data_rilascio_patente || c.metadata?.patente?.rilascio || c.patente_data_rilascio || null,
            inLead: true,
          } as Customer

          // ✅ FIX: ALWAYS use customer ID as the Map key
          // This is the authoritative source - it will overwrite any booking-derived data
          customerMap.set(c.id, mappedCustomer)
        })
      }

      logger.log('[ReservationsTab] Total unique customers after customers_extended:', customerMap.size)

      // Tabella `customers` legacy (retrocompatibilita'): partita a inizio loadData.
      // 16/09/2026: serve solo se l'anagrafica non e' arrivata. Con Lead
      // caricata, le sue righe rimettevano nella ricerca clienti gia' eliminati.
      const { data: customersTableData, error: customersTableError } = await legacyCustomersPromise

      if (!customersTableError && customersTableData && !customersExtendedData) {
        customersTableData.forEach(c => {
          // Only add if not already in map (customers_extended takes precedence)
          if (!customerMap.has(c.id)) {
            customerMap.set(c.id, c)
          }
        })
      }


      const customersArray = Array.from(customerMap.values())
      logger.log('✅ CUSTOMERS LOADED:', customersArray.length, customersArray)
      logger.log('📊 Customer sources breakdown:', {
        fromBookings: customerMap.size - (customersExtendedData?.length || 0),
        fromCustomersExtended: customersExtendedData?.length || 0,
        fromLegacyCustomers: customersTableData?.length || 0,
        totalUnique: customersArray.length
      })

      // Debug: Check if Riccardo Pilia is in the list
      const riccardoPilia = customersArray.find(c =>
        c.full_name?.toLowerCase().includes('riccardo') &&
        c.full_name?.toLowerCase().includes('pilia')
      )
      logger.log('[DEBUG] Riccardo Pilia in customers array:', riccardoPilia)

      // Debug: Show first 10 customer names
      logger.log('[DEBUG] First 10 customers:', customersArray.slice(0, 10).map(c => ({
        id: c.id,
        name: c.full_name,
        email: c.email,
        phone: c.phone
      })))

      setCustomers(customersArray)

      // Enrich bookings missing customer data from customers_extended
      setBookings(prev => prev.map(b => {
        const custId = b.user_id || b.booking_details?.customer?.customerId || b.booking_details?.customer_id
        const cust = custId ? customerMap.get(custId) : null
        const details = b.booking_details?.customer || {}
        const updates: Partial<Booking> = {}

        if (!b.customer_name || b.customer_name === 'Cliente Sconosciuto') {
          const name = cust?.full_name || details.fullName || details.name
          if (name) updates.customer_name = name
        }
        if (!b.customer_phone) {
          const phone = cust?.phone || details.phone
          if (phone) updates.customer_phone = phone
        }
        if (!b.customer_email) {
          const email = cust?.email || details.email
          if (email) updates.customer_email = email
        }

        return Object.keys(updates).length > 0 ? { ...b, ...updates } : b
      }))

      // I mezzi selezionabili. Terra li prende dalla flotta (`vehicles`);
      // Mare, Aria e Soggiorni dal catalogo del business, normalizzati nella
      // stessa forma cosi' tutto il form a valle non cambia. `daily_rate` in
      // CENTESIMI come sulla flotta: noleggio_catalog salva gia' cosi'.
      let vehiclesData: Vehicle[] | null = null
      let vehiclesError: { message: string } | null = null
      {
        const res = await vehiclesPromise
        vehiclesError = res.error
        if (isAltroBusiness) {
          // Catalogo del business normalizzato nella forma della flotta, cosi'
          // tutto il form a valle non cambia. `daily_rate` in CENTESIMI come
          // sulla flotta: noleggio_catalog salva gia' cosi'.
          vehiclesData = ((res.data || []) as { id: string; name: string; price_per_day: number | null; is_active?: boolean }[])
            .filter(c => c.is_active !== false)
            .map(c => ({
              id: c.id,
              display_name: c.name,
              plate: null,
              status: 'available' as const,
              daily_rate: Number(c.price_per_day) || 0,
              metadata: null,
              created_at: '',
              updated_at: '',
            }))
        } else {
          vehiclesData = res.data as Vehicle[] | null
        }
      }

      if (vehiclesError) {
        console.error('Failed to load vehicles:', vehiclesError)
      } else {
        logger.log('[Vehicle Loading] Total vehicles loaded:', vehiclesData?.length || 0)
        logger.log('[Vehicle Loading] Vehicle details:', vehiclesData?.map(v => ({
          name: v.display_name,
          plate: v.plate || v.targa,
          status: v.status,
          category: v.category,
          id: v.id
        })))
        setVehicles(vehiclesData || [])
        // Gli archiviati a parte: cosi' non entrano ne' nel calendario ne'
        // nel motore delle disponibilita', ma restano raggiungibili.
        supabase
          .from('vehicles')
          .select('*')
          .eq('status', 'retired')
          .order('display_name')
          .then(({ data }) => setVeicoliArchiviati((data || []) as Vehicle[]))
      }

      // Reservations API: la richiesta e' partita a inizio loadData.
      const resData = await reservationsPromise

      setReservations(resData.data || [])

      logger.log('Loaded data:', {
        reservations: resData.data?.length || 0,
        customers: customersArray.length,
        vehicles: vehiclesData?.length || 0
      })
    } catch (error) {
      console.error('Failed to load data:', error)
    } finally {
      setLoading(false)
    }
  }



  // Validate customer data before contract generation
  // Uses save-customer Netlify function to read (bypasses RLS)
  /**
   * I campi che il CONTRATTO stampa per una persona fisica. Non e' la stessa
   * lista della fattura (che vuole solo CF e indirizzo): qui dentro c'e'
   * tutto quello che finisce nelle caselle del PDF, patente e nascita
   * comprese. Se manca qualcosa la casella resta bianca.
   */
  const CAMPI_CONTRATTO_PERSONA = [
    'nome', 'cognome', 'sesso',
    'indirizzo', 'citta_residenza', 'provincia_residenza', 'codice_postale',
    'data_nascita', 'luogo_nascita',
    'telefono',
    'numero_patente', 'emessa_da', 'data_rilascio_patente', 'scadenza_patente',
  ]

  async function validateCustomerData(booking: Booking, forInvoice = false): Promise<string[]> {
    const customerId = booking.user_id ||
      booking.booking_details?.customer?.customerId ||
      booking.booking_details?.customer?.id ||
      booking.booking_details?.customer_id

    let customer = null

    // Fetch customer via Netlify function (bypasses RLS)
    if (customerId) {
      try {
        const resp = await authFetch(`/.netlify/functions/get-customer?id=${customerId}`)
        if (resp.ok) {
          const result = await resp.json()
          if (result.customer) {
            logger.log('[validateCustomerData] ✅ Found customer by ID:', customerId)
            customer = result.customer
          }
        }
      } catch (e) {
        console.error('[validateCustomerData] get-customer fetch error:', e)
      }
    }

    // Fallback: try by email
    const resolvedEmail = booking.customer_email || booking.booking_details?.customer?.email
    const resolvedPhone = booking.customer_phone || booking.booking_details?.customer?.phone

    if (!customer && resolvedEmail) {
      try {
        const resp = await authFetch(`/.netlify/functions/get-customer?email=${encodeURIComponent(resolvedEmail)}`)
        if (resp.ok) {
          const result = await resp.json()
          if (result.customer) {
            logger.log('[validateCustomerData] ✅ Found customer by email:', resolvedEmail)
            customer = result.customer
          }
        }
      } catch (e) {
        console.error('[validateCustomerData] get-customer by email error:', e)
      }
    }

    // Fallback: try by phone
    if (!customer && resolvedPhone) {
      try {
        let normPhone = resolvedPhone.replace(/[\s\-+()]/g, '')
        if (normPhone.startsWith('00')) normPhone = normPhone.substring(2)
        if (normPhone.length === 10) normPhone = '39' + normPhone
        const resp = await authFetch(`/.netlify/functions/get-customer?phone=${encodeURIComponent(normPhone)}`)
        if (resp.ok) {
          const result = await resp.json()
          if (result.customer) {
            logger.log('[validateCustomerData] ✅ Found customer by phone:', resolvedPhone)
            customer = result.customer
          }
        }
      } catch (e) {
        console.error('[validateCustomerData] get-customer by phone error:', e)
      }
    }

    if (!customer) {
      if (resolvedEmail || resolvedPhone) {
        // Prima si tirava dritto ("il backend ha i fallback"): ma senza scheda
        // cliente il backend ha solo nome, email e telefono della
        // prenotazione, e il contratto esce senza codice fiscale, indirizzo,
        // nascita e patente. Meglio dirlo e farla compilare.
        logger.warn('[validateCustomerData] Nessuna scheda cliente collegata: il contratto uscirebbe quasi vuoto')
        return forInvoice
          ? ['codice_fiscale', 'indirizzo', 'citta_residenza', 'provincia_residenza', 'codice_postale']
          : CAMPI_CONTRATTO_PERSONA
      }
      console.error('[validateCustomerData] ❌ No customer found by any method')
      throw new Error('Impossibile recuperare i dati del cliente dal database. Verifica che il cliente esista nella tab Clienti.')
    }

    // Validate customer data completeness
    const missing: string[] = []

    // Indirizzo — dipende dal TIPO di cliente.
    // 2026-08-17 (bug direzione): questi quattro campi erano richiesti a
    // chiunque, azienda compresa. Ma il form cliente (NewClientModal) per
    // un'azienda chiede la SEDE LEGALE e NON chiede mai indirizzo/citta/CAP
    // di residenza: quelli sono i campi della PERSONA FISICA. Risultato: su
    // ogni azienda regolarmente registrata la fattura si fermava chiedendo
    // "indirizzo" — un dato che per l'azienda non esiste e non deve esistere
    // (vedi la regola: la fattura azienda usa SEMPRE la sede legale).
    const tipoCliente = customer.tipo_cliente || 'persona_fisica'
    if (tipoCliente === 'azienda') {
      if (!customer.sede_legale && !customer.sede_operativa) missing.push('sede_legale')
      // Il contratto ha una sezione DATI AZIENDALI intera: senza questi campi
      // resta bianca. Alla fattura invece basta la sede legale.
      if (!forInvoice) {
        if (!customer.denominazione && !customer.ragione_sociale) missing.push('denominazione')
        if (!customer.partita_iva) missing.push('partita_iva')
        if (!customer.telefono) missing.push('telefono')
      }
    } else if (tipoCliente === 'pubblica_amministrazione') {
      // La PA salva l'indirizzo come citta dell'ente (NewClientModal), senza
      // CAP ne' provincia: chiederli bloccherebbe allo stesso modo.
      if (!customer.indirizzo && !customer.citta) missing.push('indirizzo')
    } else {
      if (!customer.indirizzo) missing.push('indirizzo')
      if (!customer.citta_residenza && !customer.citta) missing.push('citta_residenza')
      if (!customer.provincia_residenza) missing.push('provincia_residenza')
      if (!customer.codice_postale) missing.push('codice_postale')
    }

    // Persona Fisica specific
    if (customer.tipo_cliente === 'persona_fisica' || !customer.tipo_cliente) {
      // 01/10/2026: il CF ferma solo la fattura, non il contratto. I clienti
      // stranieri non ce l'hanno e il contratto non partiva (cliente al banco).
      if (forInvoice && !customer.codice_fiscale) missing.push('codice_fiscale')
      if (!customer.nome) missing.push('nome')
      if (!customer.cognome) missing.push('cognome')
      // 2026-07-17 FIX: per la FATTURA servono SOLO CF + anagrafica base +
      // indirizzo. I campi contratto/noleggio (nascita, patente, documento,
      // tier/override) NON servono a fatturare. Prima il flow fattura riusava la
      // validazione contratto COMPLETA e chiedeva in loop infinito dati che la
      // fattura non usa (patente, luogo nascita, ecc.).
      if (!forInvoice) {
      // Telefono ha una casella sua sul contratto.
      // 09/09/2026: l'e-mail non ferma piu' il contratto. Restava vuota su
      // meta' delle schede e il popup "Dati mancanti" usciva sempre per un
      // dato che il contratto stampa vuoto senza conseguenze.
      if (!customer.telefono) missing.push('telefono')
      if (!customer.data_nascita) missing.push('data_nascita')
      if (!customer.luogo_nascita) missing.push('luogo_nascita')
      if (!customer.sesso && !customer.metadata?.sesso) missing.push('sesso')
      if (!customer.patente && !customer.numero_patente && !customer.metadata?.patente?.numero) missing.push('numero_patente')
      if (!customer.emessa_da && !customer.metadata?.patente?.ente) missing.push('emessa_da')
      if (!customer.data_rilascio_patente && !customer.metadata?.patente?.rilascio) missing.push('data_rilascio_patente')
      if (!customer.scadenza_patente && !customer.metadata?.patente?.scadenza) missing.push('scadenza_patente')
      // Check patente scaduta (expired license)
      const scadenzaPatente = customer.scadenza_patente || customer.data_scadenza_patente || customer.metadata?.patente?.scadenza
      if (scadenzaPatente) {
        const expDate = new Date(scadenzaPatente)
        if (expDate < new Date() && !hasOverride('license_expired')) {
          const patNum = customer.patente || customer.numero_patente || customer.metadata?.patente?.numero || '—'
          setOverrideDetails(buildOverrideDetailsBase([
            { label: 'Motivo richiesta', value: 'Patente scaduta' },
            { label: 'Numero patente', value: String(patNum) },
            { label: 'Scadenza patente', value: expDate.toLocaleDateString('it-IT') },
          ]))
          requestOverride('license_expired', `Patente scaduta il ${expDate.toLocaleDateString('it-IT')}. Il cliente non può noleggiare con patente scaduta.`)
          return ['__limitation_override_requested__']
        }
      }

      // Check patente is at least 3 years old
      const patenteDate = customer.data_rilascio_patente || customer.metadata?.patente?.rilascio
      if (patenteDate) {
        const licYears = calculateLicenseYears(patenteDate)
        if (licYears < 3 && !hasOverride('license_too_recent')) {
          const patNum = customer.patente || customer.numero_patente || customer.metadata?.patente?.numero || '—'
          setOverrideDetails(buildOverrideDetailsBase([
            { label: 'Motivo richiesta', value: 'Patente rilasciata da meno di 3 anni' },
            { label: 'Numero patente', value: String(patNum) },
            { label: 'Data rilascio patente', value: new Date(patenteDate).toLocaleDateString('it-IT') },
            { label: 'Anni patente', value: `${licYears} anni` },
          ]))
          requestOverride('license_too_recent', 'Patente rilasciata da meno di 3 anni. Il cliente non può noleggiare.')
          return ['__limitation_override_requested__']
        }
      }

      // Tier-based validation: block no_cauzione for TIER_1
      if (customer.data_nascita && patenteDate) {
        const age = calculateAge(customer.data_nascita)
        const licYears = calculateLicenseYears(patenteDate)
        const tier = classifyDriverTier(age, licYears)
        // Skip driver_blocked when the only reason is the < 3 years license:
        // that case is already covered by the more specific `license_too_recent`
        // OTP just above. Without this skip the admin had to approve TWO
        // overlapping popups for the same license-age condition.
        const blockedOnlyForLicense = licYears < 3 && age >= 21 && age < 70
        if (tier.tier === 'BLOCKED' && !blockedOnlyForLicense && !hasOverride('driver_blocked')) {
          setOverrideDetails(buildOverrideDetailsBase([
            { label: 'Motivo richiesta', value: `Cliente non idoneo al noleggio: ${tier.reason}` },
            { label: 'Eta cliente', value: `${age} anni` },
            { label: 'Anni patente', value: `${licYears} anni` },
          ]))
          requestOverride('driver_blocked', `Cliente non idoneo al noleggio: ${tier.reason}`)
          return ['__limitation_override_requested__']
        }
        if (tier.tier === 'TIER_1' && formData.deposit_status === 'no_cauzione' && !hasOverride('tier1_no_cauzione')) {
          setOverrideDetails(buildOverrideDetailsBase([
            { label: 'Motivo richiesta', value: 'No Cauzione richiesta per cliente Fascia B' },
            { label: 'Eta cliente', value: `${age} anni` },
            { label: 'Anni patente', value: `${licYears} anni` },
          ]))
          requestOverride('tier1_no_cauzione', 'No Cauzione non disponibile per clienti Fascia B (età 21-25 o patente 3-4 anni).')
          return ['__limitation_override_requested__']
        }
        if (formData.deposit_status === 'no_cauzione' && isRcaInsurance(rentalConfig, formData.insurance_option) && !hasOverride('no_cauzione_rca_only')) {
          setOverrideDetails(buildOverrideDetailsBase([
            { label: 'Motivo richiesta', value: 'No Cauzione abbinata a RCA (Kasko mancante)' },
          ]))
          requestOverride('no_cauzione_rca_only', 'No Cauzione richiede una Kasko attiva. Seleziona una Kasko prima di procedere.')
          return ['__limitation_override_requested__']
        }
      }

      // 09/09/2026: numero e tipo del documento d'identita' NON li chiede
      // nessun form del gestionale (NewClientModal ha solo i campi del
      // rappresentante, per le aziende). Erano quindi vuoti su ogni scheda e
      // il popup "Dati mancanti" si apriva su ogni contratto per due caselle
      // che nessuno poteva compilare. Restano nel database, ma non bloccano.
      } // end !forInvoice (campi richiesti solo per il CONTRATTO/noleggio)
    }

    // Azienda: per la FATTURA serve la PARTITA IVA, punto.
    // 2026-08-17: prima bastava un codice fiscale qualsiasi. Ma il CF su un
    // record azienda e' quello del RAPPRESENTANTE (lo chiede NewClientModal
    // come cf_rappresentante), non dell'azienda: accettarlo lasciava passare
    // aziende senza P.IVA, e l'XML per SDI identifica il cessionario azienda
    // con IdFiscaleIVA. Niente P.IVA = fattura azienda non emettibile.
    if (customer.tipo_cliente === 'azienda') {
      if (!customer.partita_iva) missing.push('partita_iva')
    }

    return missing
  }

  async function handleResendPaymentLink(booking: Booking) {
    // 2026-05-22 SAFETY GATE: non generare link di pagamento per metodi
    // non-Nexi (Contanti / Bonifico / Carta fisica). Il bottone era
    // visibile su qualsiasi booking non pagato, e in piu' codepath chiamano
    // questa funzione senza filtrare → cliente Contanti riceveva link.
    // 2026-08-09 (roadmap #43, "avviso sempre, blocco mai"): i due safety gate
    // qui sotto erano muri. Restano avvisi espliciti, ma ora si possono
    // superare con autorizzazione OTP della direzione — un codice non
    // configurato in Gestione OTP richiede l'OTP per default
    // (otpConfigCache.isOtpRequired), quindi la protezione resta.
    if (!isNexiPayByLink(booking.payment_method) && !hasOverride('payment_link_wrong_method')) {
      toast.error(`Metodo di pagamento "${booking.payment_method || '—'}": il link non andrebbe generato. Per procedere serve l'autorizzazione della direzione.`, { duration: 8000 })
      requestOverride('payment_link_wrong_method', `Inviare un link di pagamento Nexi su una prenotazione con metodo "${booking.payment_method || '—'}" (non Pay by Link).`)
      return
    }
    // 2026-06-03 SAFETY GATE: se la prenotazione è già pagata NON si rigenera
    // né si reinvia il link di pagamento (bug Fofana — cliente pagato riceveva
    // di nuovo il link modificando/salvando la prenotazione).
    if (['paid', 'succeeded', 'completed'].includes((booking.payment_status || '').toLowerCase()) && !hasOverride('payment_link_already_paid')) {
      toast.error('Prenotazione già pagata: il link non andrebbe reinviato. Per procedere serve l\'autorizzazione della direzione.', { duration: 8000 })
      requestOverride('payment_link_already_paid', `Reinviare il link di pagamento su una prenotazione GIÀ PAGATA (${booking.customer_name || 'cliente'}, stato ${booking.payment_status}). Il cliente rischia di pagare due volte.`)
      return
    }
    const custPhone = booking.customer_phone || booking.booking_details?.customer?.phone
    const custName = booking.booking_details?.customer?.fullName || booking.customer_name || 'Cliente'
    const custEmail = booking.customer_email || booking.booking_details?.customer?.email || ''
    const bookingRef = booking.id.substring(0, 8).toUpperCase()
    const totalEur = (booking.price_total / 100).toFixed(2)

    try {
      toast.loading('Generazione nuovo link di pagamento...')

      // Always regenerate a fresh link (old one may be expired)
      const linkRes = await authFetch('/.netlify/functions/nexi-pay-by-link', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          bookingId: booking.id,
          amount: booking.price_total / 100,
          customerEmail: custEmail,
          customerName: custName,
          description: `Prenotazione #${bookingRef} - ${booking.vehicle_name || 'Veicolo'}`,
          expirationHours: 1,
          paymentPurpose: 'booking',
        })
      })

      const linkData = await linkRes.json()
      if (!linkRes.ok || !linkData.paymentUrl) {
        toast.dismiss()
        toast.error('Errore generazione link: ' + (linkData.error || 'Riprova'))
        return
      }

      const newPaymentLink = linkData.paymentUrl

      // Update booking with new link + exact expiration timestamps
      await supabase.from('bookings').update({
        booking_details: {
          ...booking.booking_details,
          nexi_payment_link: newPaymentLink,
          nexi_order_id: linkData.orderId,
          nexi_link_id: linkData.nexiLinkId || null,
          // Exact expiration tracking (UTC)
          payment_link_sent_at: linkData.sentAt,
          payment_link_expires_at: linkData.expiresAt,
          payment_provider_expires_at: linkData.providerExpiresAt,
          nexi_link_regenerated_at: new Date().toISOString(),
        },
        payment_status: 'pending',
      }).eq('id', booking.id)

      toast.dismiss()

      if (!custPhone) {
        // Don't call navigator.clipboard.writeText here — Safari/iOS throws
        // NotAllowedError ("The request is not allowed by the user agent…")
        // when the call happens after an async gap (the preceding await
        // broke the user-gesture context). The link is already shown in
        // the toast so the admin can select-copy it manually.
        toast.success(`Link generato: ${newPaymentLink}`, { duration: 10000 })
        return
      }

      // Send via WhatsApp. Verifichiamo la risposta — prima il fetch era
      // fire-and-forget e il toast "inviato!" usciva sempre, anche quando
      // il template Pro era mancante e WA veniva silently skipped.
      const waRes = await fetch('/.netlify/functions/send-whatsapp-notification', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          customPhone: custPhone,
          booking: {
            id: booking.id,
            service_type: booking.service_type || 'car_rental',
          },
          templateKey: 'payment_link_customer',
          templateVars: { '{customer_name}': custName, '{booking_id}': bookingRef, '{total}': totalEur, '{payment_link}': newPaymentLink, '{expiry}': '1 ora' }
        })
      })
      const waJson = await waRes.json().catch(() => ({} as { skipped?: boolean; reason?: string; message?: string }))
      // 2026-06-01: fallback hardcoded se template Pro non configurato.
      // Stesso pattern del blocco PayByLink in save flow. Garantisce che
      // il cliente riceva SEMPRE il link, anche se l'admin non ha ancora
      // popolato pro_richiesta_pagamento in Messaggi di Sistema Pro.
      const skipped = (waJson as { skipped?: boolean; reason?: string }).skipped
        && (waJson as { reason?: string }).reason === 'pro_template_unavailable'
      if (skipped || !waRes.ok) {
        logger.warn('[ResendPayByLink] Template Pro non disponibile — invio fallback hardcoded')
        const firstName = (custName || 'Cliente').split(' ')[0] || 'Cliente'
        const fallbackMsg = `Ciao ${firstName},\n\nLa tua prenotazione DR7 e' confermata. Per completarla, paga ${totalEur} € entro 1 ora a questo link:\n\n${newPaymentLink}\n\nRif. prenotazione: ${bookingRef}\n\nGrazie,\nDR7`
        const fbRes = await fetch('/.netlify/functions/send-whatsapp-notification', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            customPhone: custPhone,
            customMessage: fallbackMsg,
            type: 'Link Pagamento (fallback)',
            prenotazioneId: booking.id,
          })
        })
        if (fbRes.ok) {
          toast.success('Link inviato (fallback — configura "pro_richiesta_pagamento" in Messaggi di Sistema Pro)', { duration: 8000 })
        } else {
          toast.error('Errore invio link via WhatsApp (anche fallback fallito)', { duration: 8000 })
        }
      } else {
        toast.success('Nuovo link di pagamento generato e inviato via WhatsApp!')
      }

      // Refresh bookings list
      await loadData()
    } catch (err: unknown) {
      toast.dismiss()
      const _errMsg = err instanceof Error ? err.message : String(err)
      console.error('Error regenerating payment link:', err)
      toast.error('Errore: ' + _errMsg)
    }
  }

  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  async function loadAutisti() {
    setAutistiLoading(true)
    try {
      const res = await authFetch('/.netlify/functions/autisti', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'list' }),
      })
      const data = await res.json().catch(() => ({}))
      if (res.ok && Array.isArray(data.autisti)) setAutisti(data.autisti)
    } catch { /* non-fatal */ } finally {
      setAutistiLoading(false)
    }
  }

  // opts.reconduct: se la prenotazione ha GIA' una firma valida, generate-contract
  // riconduce il contratto (ristampa la firma sulle nuove date + invio WhatsApp del
  // firmato) invece di invalidarla. Ritorna { reconducted } così il chiamante sa se
  // deve ancora mandare il link di firma. Vedi handleConfirmExtend / handleResendContract.
  /** Link di firma del contratto di noleggio. Ritorna false se non e' partito. */
  async function inviaLinkFirma(contractId: string, bookingId: string, opts: { resign?: boolean; immediato?: boolean }): Promise<{ ok: boolean; programmato?: boolean; message?: string; errore?: string }> {
    const res = await fetch('/.netlify/functions/signature-init', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ contractId, bookingId, ...(opts.resign ? { resign: true } : {}), ...(opts.immediato ? { immediato: true } : {}) }),
    })
    const out = await res.json().catch(() => ({} as { programmato?: boolean; message?: string; error?: string }))
    return res.ok
      ? { ok: true, programmato: !!out.programmato, message: out.message }
      : { ok: false, errore: out.error || `HTTP ${res.status}` }
  }

  /** Il contratto e' nato dopo il Salva (dati completati nel popup): ora parte la firma. */
  async function inviaFirmaInAttesa(bookingId: string, ricondotto: boolean) {
    const attesa = firmaDaInviareRef.current
    if (!attesa || attesa.bookingId !== bookingId) return
    firmaDaInviareRef.current = null
    if (ricondotto) return // gia' firmato e gia' inviato da generate-contract
    try {
      const { data: c } = await supabase.from('contracts').select('id')
        .eq('booking_id', bookingId).order('created_at', { ascending: false }).limit(1).maybeSingle()
      const esito = c?.id
        ? await inviaLinkFirma(c.id, bookingId, attesa)
        : { ok: false, errore: 'contratto non trovato' }
      if (!esito.ok) toast.error(`Link firma non inviato: ${esito.errore}`, { duration: 8000 })
      else toast.success(esito.programmato ? (esito.message || 'Invio del contratto programmato') : 'Contratto di noleggio inviato per firma', { duration: 6000 })
    } catch (e) {
      toast.error('Link firma non inviato: ' + ((e as Error).message || 'errore di rete'), { duration: 8000 })
    }
  }

  /** Contratto di vendita delle prenotazioni a rate: riporta il numero del noleggio, quindi parte dopo. */
  async function inviaVendita(bookingId: string) {
    const esito = await inviaContrattoVendita(bookingId)
    if (!esito.ok) toast.error(`Contratto di vendita non inviato: ${esito.errore}. Rinvialo dal riquadro Pagamento a rate.`, { duration: 10000 })
    else if (esito.avviso) toast.error(esito.avviso, { duration: 10000 })
    else toast.success('Contratto di vendita inviato per firma', { duration: 6000 })
  }

  async function handleGenerateContract(booking: Booking, auto?: boolean, opts?: { reconduct?: boolean; resign?: boolean; ignoraDatiMancanti?: boolean }) {
    logger.log('[ReservationsTab] 🖱️ Generating contract for booking:', booking.id)
    if (!booking.id) {
      console.error('[ReservationsTab] ❌ No booking ID found')
      toast.error('Errore: nessun ID prenotazione')
      return
    }

    // Skip contract for non-rental bookings — visible feedback invece di silent return
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const svcType = booking.service_type || (booking as any).booking_details?.service_type || ''
    if (svcType === 'car_wash' || svcType === 'mechanical_service' || svcType === 'mechanical') {
      logger.log(`[handleGenerateContract] Skipping — service_type=${svcType} is not a rental`)
      toast(`Contratto non richiesto per ${svcType}`, { duration: 6000 })
      return
    }

    // 1. Validate Data
    let missing: string[]
    try {
      missing = await validateCustomerData(booking)
    } catch (error: unknown) {
      const _errMsg = error instanceof Error ? error.message : String(error)
      console.error('[handleGenerateContract] Validation error:', error)
      toast.error('Validazione fallita: ' + _errMsg, { duration: 12000 })
      return
    }

    // Limitation override: una condizione del cliente (patente scaduta,
    // < 3 anni, driver blocked, Fascia B no_cauzione, no_cauzione+RCA) ha
    // aperto il modal OTP. Mostriamo un toast cosi' l'admin sa perche'
    // il bottone "non ha fatto nulla" — il modal e' aperto in un altro
    // punto e richiede approvazione direzione.
    if (missing.includes('__limitation_override_requested__')) {
      toast('Richiesta OTP aperta — controlla il modal di approvazione direzione', { duration: 10000, icon: 'WARN' })
      return { reconducted: false, signed: false, inAttesa: true }
    }

    if (missing.length > 0 && !opts?.ignoraDatiMancanti) {
      logger.warn('Campi mancanti per il contratto:', missing)
      // Prima si andava avanti in silenzio e il PDF usciva con le caselle
      // vuote: nessuno se ne accorgeva finche' il cliente non aveva in mano
      // un contratto a meta'. Ora si dice cosa manca e lo si completa qui,
      // sulla scheda del cliente. Non e' un blocco: "Genera comunque" resta.
      const idCliente = booking.user_id
        || booking.booking_details?.customer?.customerId
        || booking.booking_details?.customer?.id
        || booking.booking_details?.customer_id
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      let datiCliente: any = {}
      if (idCliente) {
        try {
          const resp = await authFetch(`/.netlify/functions/get-customer?id=${idCliente}`)
          const result = resp.ok ? await resp.json() : null
          datiCliente = result?.customer || { id: idCliente }
        } catch (e) {
          console.error('[handleGenerateContract] get-customer error:', e)
          datiCliente = { id: idCliente }
        }
      } else {
        // Nessuna scheda collegata: non c'e' niente da "completare", c'e' da
        // crearla. Si apre la scheda cliente intera, gia' con quel poco che
        // la prenotazione sa; alla creazione la prenotazione si aggancia al
        // cliente nuovo e il contratto riparte da solo.
        const parti = (booking.customer_name || booking.booking_details?.customer?.fullName || '').split(' ')
        setCustomerToEdit({
          nome: parti[0] || '',
          cognome: parti.slice(1).join(' ') || '',
          email: booking.customer_email || '',
          telefono: booking.customer_phone || '',
        })
        setValidationContext('contract')
        setCurrentValidationBooking(booking)
        setEditModalOpen(true)
        toast('Questa prenotazione non ha una scheda cliente: compilala e il contratto riparte', { duration: 8000 })
        return { reconducted: false, signed: false, inAttesa: true }
      }
      setMissingFields(missing)
      setTempCustomerData(datiCliente)
      setCurrentValidationBooking(booking)
      setValidationContext('contract')
      setContrattoDaGenerareComunque({ booking, opts })
      setShowMissingDataModal(true)
      return { reconducted: false, signed: false, inAttesa: true }
    }

    setGeneratingContract(true)
    try {
      // Use the new generic contract generation function
      const response = await authFetch('/.netlify/functions/generate-contract', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          bookingId: booking.id,
          // Il server rifiuta di stampare un contratto con le caselle vuote e
          // dice cosa manca: e' l'ultima rete, sotto al controllo qui sopra.
          ...(opts?.ignoraDatiMancanti ? {} : { verificaDati: true }),
          ...(opts?.reconduct ? { reconduct: true } : {}),
          ...(opts?.resign ? { resign: true } : {}),
        })
      })

      const data = await response.json().catch(() => ({} as Record<string, unknown>))

      // 422 = scheda cliente incompleta. Il server ha gia' l'elenco: si apre
      // il popup invece di lasciare un errore rosso senza spiegazione.
      if (response.status === 422 && Array.isArray((data as { datiMancanti?: unknown }).datiMancanti)) {
        const mancanti = (data as { datiMancanti: string[] }).datiMancanti
        const idCliente = (data as { customerId?: string }).customerId
        let scheda: Record<string, unknown> = { id: idCliente }
        if (idCliente) {
          try {
            const resp = await authFetch(`/.netlify/functions/get-customer?id=${idCliente}`)
            if (resp.ok) scheda = (await resp.json()).customer || scheda
          } catch { /* si apre lo stesso con l'id */ }
        }
        setMissingFields(mancanti)
        setTempCustomerData(scheda)
        setCurrentValidationBooking(booking)
        setValidationContext('contract')
        setContrattoDaGenerareComunque({ booking, opts })
        setShowMissingDataModal(true)
        setGeneratingContract(false)
        return { reconducted: false, signed: false, inAttesa: true }
      }

      if (!response.ok) {
        throw new Error((data.error as string) || (data.message as string) || `HTTP ${response.status}`)
      }

      const wasReconducted = !!data.reconducted

      // Open PDF in new tab — show explicit feedback when there's nothing to open
      // (skipped car_wash, success: false, missing url, etc.) so the button
      // never silently does nothing.
      if (data.url) {
        window.open(data.url as string, '_blank')
        toast.success(wasReconducted
          ? 'Contratto ricondotto (già firmato, nuove date) — inviato al cliente'
          : 'Contratto generato')
      } else if (data.skipped) {
        toast.error('Contratto non generato: ' + ((data.reason as string) || 'Servizio non richiede contratto'), { duration: 10000 })
      } else {
        toast.error(
          'Contratto non generato: backend ha risposto OK ma senza URL. Dettagli: ' + JSON.stringify(data).slice(0, 200),
          { duration: 12000 }
        )
        console.error('[generate-contract] empty url response:', data)
      }

      logAdminAction('generate_contract', 'booking', booking.id, buildBookingContext(booking))

      // Reload data to show the contract link in the UI
      await loadData()
      if (data.url) await inviaFirmaInAttesa(booking.id, wasReconducted)
      if (data.url && venditaDaInviareRef.current === booking.id) {
        venditaDaInviareRef.current = null
        await inviaVendita(booking.id)
      }
      return { reconducted: wasReconducted, signed: !!data.signed, inAttesa: false }
    } catch (error: unknown) {
      const _errMsg = error instanceof Error ? error.message : String(error)
      console.error('Error generating contract:', error)
      // 2026-08-25: modello di contratto non caricato per il business (Mare,
      // Aria, Soggiorni). In auto-generazione — salvataggio o conferma della
      // prenotazione — il toast tornava a ogni salvataggio senza che ci fosse
      // niente da correggere sulla prenotazione: l'admin sa gia' che il modello
      // manca. Lo teniamo SOLO sul click esplicito del bottone Contratto, dove
      // il bottone deve dire perche' non ha prodotto nulla.
      if (auto && /Modello di contratto mancante/i.test(_errMsg)) {
        logger.warn('[handleGenerateContract] modello del business assente — avviso non mostrato in auto-generazione')
        return null
      }
      toast.error('Errore generazione contratto: ' + _errMsg, { duration: 12000 })
      return null
    } finally {
      setGeneratingContract(false)
    }
  }

  // "Pronta": notifica WhatsApp al cliente che il mezzo è pronto al
  // ritiro. Invia il template Pro agganciato all'evento "Pronta" (Noleggio)
  // (legacy key rental_auto_pronta). Stesso pattern di Prime Wash.
  async function handleAutoPronta(booking: Booking) {
    // Synchronous lock keyed by booking — state guards are async and let a
    // fast double-click through, sending the WhatsApp twice.
    if (autoProntaLockRef.current.has(booking.id) || autoProntaSending) return
    if (booking.booking_details?.auto_pronta_sent_at) { toast('Guidatori già notificati (Pronta)'); return }

    // 2026-06-12: il Pronta va a TUTTI i guidatori del noleggio (cliente
    // principale + secondo guidatore), CIASCUNO col proprio nome. Il CORPO del
    // messaggio arriva SEMPRE dal template Pro 'rental_auto_pronta' (Messaggi di
    // Sistema Pro) — nessun testo hardcoded: cambiano solo le variabili (nome).
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const bd: any = booking.booking_details || {}
    const firstNameOf = (full?: string) => (String(full || '').trim().split(/\s+/)[0] || 'Cliente')
    const drivers: { phone: string; firstName: string }[] = []
    // Il lucchetto si chiude PRIMA della lettura in anagrafica: da qui in giu'
    // c'e' un'attesa, e senza lucchetto un doppio clic partirebbe due volte.
    autoProntaLockRef.current.add(booking.id)
    // 2026-09-04: una USCITA STRAORDINARIA non ha cliente (customer_name e'
    // "Uscita: <titolo>", niente user_id ne' telefono): i destinatari sono gli
    // AUTISTI della card, snapshot scritto da UscitaStraordinariaModal in
    // booking_details.uscita.autisti = [{ id, full_name, phone }].
    const isUscita = booking.service_type === USCITA_SERVICE_TYPE
    if (isUscita) {
      const autistiUscita: unknown[] = Array.isArray(bd.uscita?.autisti) ? bd.uscita.autisti : []
      for (const raw of autistiUscita) {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const a: any = raw || {}
        if (!a.phone) continue
        // Il nome dell'autista puo' mancare nello snapshot: {nome} non deve
        // mai diventare "Cliente" su un'uscita.
        const nomeAutista = String(a.full_name || '').trim() ? firstNameOf(a.full_name) : 'Autista'
        drivers.push({ phone: String(a.phone), firstName: nomeAutista })
      }
    } else {
      // 03/09/2026: il numero puo' stare SOLO nella scheda cliente (prenotazione
      // creata scegliendo un cliente gia' in anagrafica, senza ridigitare il
      // telefono). Prima si guardava solo la prenotazione e il bottone diceva
      // "nessun numero" con il numero registrato. Vedi utils/telefonoCliente.ts.
      const mainPhone = await risolviTelefonoCliente(booking).catch(() => null)
      if (mainPhone) drivers.push({ phone: String(mainPhone), firstName: firstNameOf(booking.customer_name || bd.customer?.fullName) })
      const sd = bd.second_driver
      if (sd?.phone) {
        const sdFull = [sd.name, sd.surname].filter(Boolean).join(' ')
        drivers.push({ phone: String(sd.phone), firstName: firstNameOf(sdFull || sd.name) })
      }
    }
    // Dedup per numero (sole cifre): se il 2° guidatore coincide col cliente,
    // si invia una sola volta.
    const seen = new Set<string>()
    const recipients = drivers.filter(d => {
      const key = (d.phone || '').replace(/\D/g, '')
      if (!key || seen.has(key)) return false
      seen.add(key); return true
    })
    if (recipients.length === 0) {
      autoProntaLockRef.current.delete(booking.id)
      toast.error(isUscita
        ? 'Nessun autista con numero di telefono su questa uscita — impossibile inviare WhatsApp. Assegna un autista con telefono modificando l\'uscita straordinaria.'
        : 'Nessun numero guidatore disponibile — impossibile inviare WhatsApp. Aggiungi il telefono nella scheda cliente o nella prenotazione.', { duration: 8000 })
      return
    }

    const bookingRef = String(booking.id || '').substring(0, 8).toUpperCase()
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const svcType = (booking as any).service_type || 'car_rental'

    setAutoProntaSending(true)
    const toastId = toast.loading(`Invio Pronta a ${recipients.length} guidatore/i...`)
    try {
      let sent = 0
      let failed = 0
      let templateMissing = false
      for (const d of recipients) {
        const waResp = await fetch('/.netlify/functions/send-whatsapp-notification', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            customPhone: d.phone,
            templateKey: 'rental_auto_pronta',
            booking: { service_type: svcType },
            templateVars: {
              customer_name: d.firstName, nome: d.firstName,
              booking_id: bookingRef, booking_ref: bookingRef,
              vehicle_name: booking.vehicle_name || '',
              vehicle_plate: booking.vehicle_plate || '', targa: booking.vehicle_plate || '',
            },
            skipHeader: true,
          }),
        }).catch(() => null)
        const waResult = waResp ? await waResp.json().catch(() => ({})) : {}
        // 'skipped' = template Pro mancante/non attivo → problema di config,
        // inutile proseguire con gli altri guidatori.
        if (waResult?.skipped) { templateMissing = true; break }
        if (waResp && waResp.ok) sent++
        else failed++
      }
      if (templateMissing) {
        toast.error('Nessun template "Pronta" (Noleggio) configurato in Messaggi di Sistema Pro. Verifica: template ATTIVO, body non vuoto, evento "Pronta" tra gli eventi gestiti, Tipo servizio = Noleggio.', { id: toastId, duration: 12000 })
        return
      }
      if (sent === 0) {
        toast.error('Invio Pronta fallito per tutti i guidatori', { id: toastId })
        return
      }
      const newDetails = { ...(booking.booking_details || {}), auto_pronta_sent_at: new Date().toISOString() }
      // 01/10/2026: si aggiorna anche la riga in elenco. Prima solo il
      // dettaglio aperto: la riga restava col bottone attivo e un secondo
      // clic rimandava lo stesso WhatsApp al cliente.
      const { error: errSegna } = await supabase.from('bookings').update({ booking_details: newDetails }).eq('id', booking.id)
      setSelectedBooking(prev => (prev && prev.id === booking.id ? { ...prev, booking_details: newDetails } as Booking : prev))
      setBookings(prev => prev.map(b => (b.id === booking.id ? { ...b, booking_details: newDetails } as Booking : b)))
      if (errSegna) toast.error('Messaggio inviato, ma non registrato sulla prenotazione: ' + errSegna.message, { duration: 10000 })
      toast.success(`WhatsApp Pronta inviato a ${sent} guidatore/i${failed ? ` (${failed} falliti)` : ''}`, { id: toastId })
      logAdminAction('auto_pronta_sent', 'booking', booking.id, buildBookingContext(booking))
    } catch (err: unknown) {
      toast.error('Errore: ' + (err instanceof Error ? err.message : String(err)), { id: toastId })
    } finally {
      autoProntaLockRef.current.delete(booking.id)
      setAutoProntaSending(false)
    }
  }

  // "Foto inviata" (01/10/2026): foto e video del mezzo partono dal telefono
  // dell'operatore (troppo pesanti per il gestionale). Il bottone registra che
  // sono stati mandati (booking_details.foto_pre_consegna_inviata_at, letto
  // dall'allarme "Foto pre-consegna mancanti") e manda al cliente il template
  // Pro dell'evento "Foto inviata" (rental_foto_inviata -> pro_checkin_digitale).
  async function handleFotoInviata(booking: Booking) {
    if (fotoInviataLockRef.current.has(booking.id) || fotoInviataSending) return
    if (booking.booking_details?.foto_pre_consegna_inviata_at) { toast('Foto già segnate come inviate'); return }
    fotoInviataLockRef.current.add(booking.id)
    setFotoInviataSending(true)
    const toastId = toast.loading('Invio messaggio check-in digitale...')
    try {
      const phone = await risolviTelefonoCliente(booking).catch(() => null)
      if (!phone) {
        toast.error('Nessun numero cliente — impossibile inviare WhatsApp. Aggiungi il telefono nella scheda cliente o nella prenotazione.', { id: toastId, duration: 8000 })
        return
      }
      const bookingRef = String(booking.id || '').substring(0, 8).toUpperCase()
      // 03/10/2026: il nome anche dalla scheda nella prenotazione, non solo da
      // customer_name (vuoto = il messaggio partiva "Gentile Cliente").
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const custBd = ((booking.booking_details as any)?.customer || {}) as Record<string, string | undefined>
      const nomeCompleto = String(
        booking.customer_name || custBd.fullName || custBd.full_name
        || [custBd.firstName, custBd.lastName].filter(Boolean).join(' ') || '',
      ).trim()
      const nome = nomeCompleto.split(/\s+/)[0] || 'Cliente'
      const waResp = await fetch('/.netlify/functions/send-whatsapp-notification', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          customPhone: String(phone),
          templateKey: 'rental_foto_inviata',
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          booking: { service_type: (booking as any).service_type || 'car_rental' },
          templateVars: {
            customer_name: nome, nome,
            booking_id: bookingRef, booking_ref: bookingRef,
            vehicle_name: booking.vehicle_name || '',
            vehicle_plate: booking.vehicle_plate || '', targa: booking.vehicle_plate || '',
          },
          skipHeader: true,
        }),
      }).catch(() => null)
      const waResult = waResp ? await waResp.json().catch(() => ({})) : {}
      if (waResult?.skipped) {
        toast.error('Messaggio non inviato: template "Check-in Digitale (Foto inviate)" mancante o spento in Messaggi di Sistema Pro > Documenti.', { id: toastId, duration: 12000 })
        return
      }
      if (!waResp || !waResp.ok) {
        toast.error('Invio WhatsApp fallito', { id: toastId })
        return
      }
      const newDetails = { ...(booking.booking_details || {}), foto_pre_consegna_inviata_at: new Date().toISOString() }
      // 01/10/2026: si aggiorna anche la riga in elenco. Prima solo il
      // dettaglio aperto: la riga restava col bottone attivo e un secondo
      // clic rimandava lo stesso WhatsApp al cliente.
      const { error: errSegna } = await supabase.from('bookings').update({ booking_details: newDetails }).eq('id', booking.id)
      setSelectedBooking(prev => (prev && prev.id === booking.id ? { ...prev, booking_details: newDetails } as Booking : prev))
      setBookings(prev => prev.map(b => (b.id === booking.id ? { ...b, booking_details: newDetails } as Booking : b)))
      if (errSegna) toast.error('Messaggio inviato, ma non registrato sulla prenotazione: ' + errSegna.message, { duration: 10000 })
      toast.success('Check-in digitale inviato al cliente', { id: toastId })
      logAdminAction('foto_pre_consegna_inviata', 'booking', booking.id, buildBookingContext(booking))
    } catch (err: unknown) {
      toast.error('Errore: ' + (err instanceof Error ? err.message : String(err)), { id: toastId })
    } finally {
      fotoInviataLockRef.current.delete(booking.id)
      setFotoInviataSending(false)
    }
  }

  // 26/10/2026 (direzione): bottone "Gadget" su ogni servizio. Manda al cliente
  // il template Pro "Gadget in Omaggio" (gadget_omaggio ->
  // pro_marketing_gadget_omaggio) UNA volta per persona: prima di inviare si
  // rilegge chi l'ha gia' ricevuto, anche su altre prenotazioni.
  async function handleGadget(booking: Booking) {
    if (gadgetLockRef.current.has(booking.id) || gadgetSending) return
    gadgetLockRef.current.add(booking.id)
    setGadgetSending(true)
    const toastId = toast.loading('Invio messaggio gadget...')
    try {
      const controllo = await controllaGadgetCliente(booking)
      setGadgetPersone(controllo.insieme)
      if (controllo.gia) {
        toast('Gadget già inviato a questo cliente (anche su un\'altra prenotazione): non si rimanda.', { id: toastId, duration: 8000 })
        return
      }
      const phone = await risolviTelefonoCliente(booking).catch(() => null)
      if (!phone) {
        toast.error('Nessun numero cliente — impossibile inviare WhatsApp. Aggiungi il telefono nella scheda cliente o nella prenotazione.', { id: toastId, duration: 8000 })
        return
      }
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const custBd = ((booking.booking_details as any)?.customer || {}) as Record<string, string | undefined>
      const nomeCompleto = String(
        booking.customer_name || custBd.fullName || custBd.full_name
        || [custBd.firstName, custBd.lastName].filter(Boolean).join(' ') || '',
      ).trim()
      const nome = nomeCompleto.split(/\s+/)[0] || 'Cliente'
      const bookingRef = String(booking.id || '').substring(0, 8).toUpperCase()
      const waResp = await fetch('/.netlify/functions/send-whatsapp-notification', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          customPhone: String(phone),
          templateKey: 'gadget_omaggio',
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          booking: { service_type: (booking as any).service_type || 'car_rental' },
          templateVars: {
            customer_name: nome, nome, name: nome,
            booking_id: bookingRef, booking_ref: bookingRef,
            vehicle_name: booking.vehicle_name || '',
            vehicle_plate: booking.vehicle_plate || '', targa: booking.vehicle_plate || '',
          },
          skipHeader: true,
        }),
      }).catch(() => null)
      const waResult = waResp ? await waResp.json().catch(() => ({})) : {}
      if (waResult?.skipped) {
        toast.error('Messaggio non inviato: template "Gadget in Omaggio" mancante o spento in Messaggi di Sistema Pro > Marketing.', { id: toastId, duration: 12000 })
        return
      }
      if (!waResp || !waResp.ok) {
        toast.error('Invio WhatsApp fallito', { id: toastId })
        return
      }
      const registro: GadgetInviato = {
        inviato_at: new Date().toISOString(), telefono: String(phone), email: booking.customer_email || null,
        clienti: controllo.clienti.length ? controllo.clienti : null,
      }
      const newDetails = { ...(booking.booking_details || {}), gadget_omaggio: registro }
      const { error: errSegna } = await supabase.from('bookings').update({ booking_details: newDetails }).eq('id', booking.id)
      setSelectedBooking(prev => (prev && prev.id === booking.id ? { ...prev, booking_details: newDetails } as Booking : prev))
      setBookings(prev => prev.map(b => (b.id === booking.id ? { ...b, booking_details: newDetails } as Booking : b)))
      setGadgetPersone(prev => new Set([...prev, ...controllo.clienti.map(i => 'id:' + i)]))
      if (errSegna) toast.error('Messaggio inviato, ma non registrato sulla prenotazione: ' + errSegna.message, { duration: 10000 })
      toast.success('Messaggio gadget inviato al cliente', { id: toastId })
      logAdminAction('gadget_omaggio_inviato', 'booking', booking.id, buildBookingContext(booking))
    } catch (err: unknown) {
      toast.error('Errore: ' + (err instanceof Error ? err.message : String(err)), { id: toastId })
    } finally {
      gadgetLockRef.current.delete(booking.id)
      setGadgetSending(false)
    }
  }

  async function handleResendContract(booking: Booking) {
    if (!booking.id) return
    try {
      toast.loading('Rinvio contratto...', { id: 'resend-contract' })

      // 2026-08-02 FIX: se il contratto è GIÀ FIRMATO (es. dopo una MODIFICA di
      // date/veicolo), NON chiedere una nuova firma: riconduci (ristampa la firma
      // sulle nuove date) e invialo "già firmato" via WhatsApp — stessa identica
      // logica dell'ESTENSIONE. generate-contract con reconduct:true riconduce se
      // c'è una firma; se NON c'è, genera il contratto normale e proseguiamo col
      // link di firma qui sotto. Cosi' estensione e modifica sono coerenti.
      const rcRes = await authFetch('/.netlify/functions/generate-contract', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ bookingId: booking.id, reconduct: true })
      })
      const rcData = await rcRes.json().catch(() => ({} as any))
      if (rcRes.ok && rcData?.reconducted) {
        toast.dismiss('resend-contract')
        toast.success('Contratto ricondotto (già firmato, nuove date) — nessuna nuova firma richiesta')
        logAdminAction('resend_contract', 'booking', booking.id, buildBookingContext(booking))
        return
      }

      // Non firmato in precedenza: invia il LINK DI FIRMA (flusso esistente).
      // signature-init can resolve the contract itself by booking_id using
      // service-role — bypasses any frontend RLS read issues. Just call it.
      // If no contract exists yet, it'll return 404 and we'll generate first.
      const sigRes = await fetch('/.netlify/functions/signature-init', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        // immediato: e' l'operatore a chiederlo, si ignora l'anticipo di Centralina Pro.
        body: JSON.stringify({ bookingId: booking.id, immediato: true })
      })
      const sigData = await sigRes.json().catch(() => ({} as any))

      if (sigRes.ok) {
        toast.dismiss('resend-contract')
        toast.success('Link firma contratto inviato via WhatsApp!')
        logAdminAction('resend_contract', 'booking', booking.id, buildBookingContext(booking))
        return
      }

      // 404 means no contract exists yet — try to generate it and retry once.
      if (sigRes.status === 404 || /non trovato/i.test(sigData?.error || '')) {
        toast.loading('Contratto non trovato — lo genero ora...', { id: 'resend-contract' })
        const genRes = await authFetch('/.netlify/functions/generate-contract', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ bookingId: booking.id })
        })
        const genData = await genRes.json().catch(() => ({} as any))
        if (!genRes.ok) {
          toast.dismiss('resend-contract')
          toast.error('Contratto non generato: ' + (genData?.error || `HTTP ${genRes.status}`), { duration: 12000 })
          return
        }

        // Retry signature-init
        const retryRes = await fetch('/.netlify/functions/signature-init', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ bookingId: booking.id, immediato: true })
        })
        const retryData = await retryRes.json().catch(() => ({} as any))
        toast.dismiss('resend-contract')
        if (retryRes.ok) {
          toast.success('Link firma contratto inviato via WhatsApp!')
          logAdminAction('resend_contract', 'booking', booking.id, buildBookingContext(booking))
          return
        }

        // 503 = firma elettronica spenta dal System Control: e' una scelta,
        // non un guasto, quindi niente invio diretto del PDF che la aggira.
        if (retryRes.status === 503) {
          toast.error(retryData?.error || 'Firma elettronica spenta dal System Control.', { duration: 12000 })
          return
        }

        // FINAL FALLBACK: signature-init still broken — send the raw PDF URL
        // via the SAME signature_request_link template the primary path
        // uses. Body lives in Messaggi di Sistema Pro (pro_richiesta_firma);
        // never hardcode the message here so admin edits to the template
        // always take effect.
        console.warn('[handleResendContract] signature-init retry failed, attempting direct WhatsApp fallback', retryData)
        toast.loading('Invio diretto PDF via WhatsApp...', { id: 'resend-contract' })

        const fallbackGenRes = await authFetch('/.netlify/functions/generate-contract', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ bookingId: booking.id })
        })
        const fallbackGenData = await fallbackGenRes.json().catch(() => ({} as any))

        if (!fallbackGenRes.ok || !fallbackGenData?.url) {
          toast.dismiss('resend-contract')
          toast.error(
            'Impossibile inviare il contratto: ' +
              (fallbackGenData?.error || retryData?.error || `HTTP ${retryRes.status}`),
            { duration: 12000 }
          )
          return
        }

        const pdfUrl: string = fallbackGenData.url

        const waRes = await fetch('/.netlify/functions/send-whatsapp-notification', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            customPhone: booking.customer_phone,
            booking: {
              id: booking.id,
              service_type: booking.service_type || 'car_rental',
            },
            templateKey: 'signature_request_link',
            templateVars: {
              signerName: booking.customer_name || 'Cliente',
              contractNumber: fallbackGenData.contract_number || '',
              signingUrl: pdfUrl,
            },
          })
        })

        toast.dismiss('resend-contract')
        if (waRes.ok) {
          toast.success('Contratto inviato direttamente via WhatsApp (senza signature-init)', { duration: 8000 })
          logAdminAction('resend_contract_fallback', 'booking', booking.id, buildBookingContext(booking))
        } else {
          const waData = await waRes.json().catch(() => ({} as any))
          toast.error(
            'WhatsApp fallback fallito: ' + (waData?.error || `HTTP ${waRes.status}`) +
            `\nURL contratto: ${pdfUrl}`,
            { duration: 15000 }
          )
        }
        return
      }

      toast.dismiss('resend-contract')
      toast.error('Errore invio: ' + (sigData?.error || `HTTP ${sigRes.status}`), { duration: 10000 })
    } catch (err: any) {
      toast.dismiss('resend-contract')
      toast.error('Errore: ' + err.message)
    }
  }

  async function handleGenerateInvoice(booking: Booking) {
    if (!booking.id) return

    // 1. Validate Data for Invoice
    let missing: string[]
    try {
      missing = await validateCustomerData(booking, true) // forInvoice: solo CF/PIVA + indirizzo
    } catch (error: unknown) {
      const _errMsg = error instanceof Error ? error.message : String(error)
      console.error('[handleGenerateInvoice] Validation error:', error)
      alert(_errMsg)
      return
    }

    if (missing.includes('__limitation_override_requested__')) return

    if (missing.length > 0) {
      logger.warn('⚠️ Missing fields for invoice:', missing)

      const customerId = booking.user_id || booking.booking_details?.customer?.id || booking.booking_details?.customer_id
      let customerData = {}

      if (customerId) {
        try {
          const resp = await authFetch(`/.netlify/functions/get-customer?id=${customerId}`)
          if (resp.ok) {
            const result = await resp.json()
            customerData = result.customer || { id: customerId }
          } else {
            customerData = { id: customerId }
          }
        } catch (e) {
          console.error('[handleGenerateInvoice] get-customer error:', e)
          customerData = { id: customerId }
        }
      } else {
        // No customer ID, but we might have data from booking
        const nameParts = (booking.customer_name || booking.booking_details?.customer?.fullName || '').split(' ')
        customerData = {
          nome: nameParts[0] || '',
          cognome: nameParts.slice(1).join(' ') || '',
          email: booking.customer_email || '',
          telefono: booking.customer_phone || ''
        }
      }

      setMissingFields(missing)
      setTempCustomerData(customerData)
      setCurrentValidationBooking(booking)
      setValidationContext('invoice')
      // Il "Genera comunque" e' del contratto: qui non deve comparire.
      setContrattoDaGenerareComunque(null)
      setShowMissingDataModal(true)
      return
    }

    // Include IVA (22%) in invoice breakdown
    const includeIVA = true

    setGeneratingInvoice(true)
    try {
      const response = await authFetch('/.netlify/functions/generate-invoice-from-booking', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ bookingId: booking.id, includeIVA })
      })

      const data = await response.json()
      if (!response.ok) {
        if (data.invoiceNumber) {
          // Invoice already exists — backend auto-sends to SDI
          return
        } else {
          // Show detailed error from backend
          const errorMsg = data.message || data.error || 'Impossibile generare la fattura'
          const errorDetails = data.details ? `\n\nDettagli: ${data.details}` : ''
          const errorHint = data.hint ? `\n\nSuggerimento: ${data.hint}` : ''
          throw new Error(errorMsg + errorDetails + errorHint)
        }
      }

      // Success - Invoice Created via Booking
      const invoice = data.invoice

      // Open PDF first as courtesy (non-blocking)
      try {
        const invoiceId = invoice.id
        const pdfResponse = await authFetch('/.netlify/functions/generate-invoice-pdf', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ invoiceId })
        })
        if (pdfResponse.ok) {
          const html = await pdfResponse.text()
          const blob = new Blob([html], { type: 'text/html' })
          const url = URL.createObjectURL(blob)
          window.open(url, '_blank')
        }
      } catch (err) {
        logger.warn('PDF auto-open failed, continuing flow:', err)
      }

      logAdminAction('generate_fattura', 'booking', booking.id, buildBookingContext(booking))

      // SDI send is now handled automatically by the backend
      loadData()
    } catch (error: unknown) {
      const _errMsg = error instanceof Error ? error.message : String(error)
      console.error('Error generating invoice:', error)
      const errorMessage = _errMsg || ''

      // Check for validation errors (missing address/tax code)
      if (errorMessage.includes('obbligatorio') || errorMessage.includes('incomplete') || errorMessage.includes('required') || errorMessage.includes('missing')) {
        // Show full error with debug info so we can diagnose
        alert('Dati cliente incompleti per la fattura:\n\n' + errorMessage)
        if (booking.user_id) {
          openEditCustomer(booking.user_id)
          return
        }
        return
      }

      alert('Errore nella generazione della fattura:\n\n' + errorMessage)
    } finally {
      setGeneratingInvoice(false)
    }
  }

  // Pre-auth function removed — Nexi Pay by Link doesn't support capture via API

  async function handleDeleteBooking(bookingId: string, bookingType: 'booking' | 'reservation') {
    // OTP gate (configurabile da Gestione OTP > action 'booking.delete').
    // Se la regola e' disattivata in Gestione OTP, isOtpRequired ritorna false
    // e requestOverride auto-approva senza popup. Direzione approva
    // l'OTP -> richiamare manualmente Cancella di nuovo per procedere.
    // Test bookings (veicolo TEST*) bypassano sempre l'OTP.
    const bookingToDelete = bookings.find(b => b.id === bookingId)
    if (!isTestBooking(bookingToDelete) && !hasOverride('booking.delete')) {
      setDettagliCancellazione(dettagliDaPrenotazione(bookingToDelete, 'Eliminare una prenotazione richiede autorizzazione direzionale.'))
      const bypassed = requestOverride('booking.delete', 'Eliminare una prenotazione richiede autorizzazione direzionale.')
      if (!bypassed && !hasOverride('booking.delete')) {
        // OTP modal aperto: memorizza la cancellazione così, dopo l'approvazione,
        // l'useEffect su overrideCodes ri-lancia handleDeleteBooking da solo.
        pendingDeleteRef.current = { bookingId, bookingType }
        return
      }
    }
    try {
      // Get booking details before deleting
      let customerName = ''
      let vehicleName = ''

      if (bookingType === 'booking') {
        const booking = bookings.find(b => b.id === bookingId)
        customerName = booking?.customer_name || ''
        vehicleName = booking?.vehicle_name || ''

        // SOFT DELETE via Netlify function (uses service role key to bypass RLS)
        const deleteRes = await authFetch('/.netlify/functions/delete-booking', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ bookingId })
        })

        if (!deleteRes.ok) {
          const errData = await deleteRes.json().catch(() => ({}))
          throw new Error(errData.error || 'Errore durante l\'eliminazione')
        }

        // Notify customer via WhatsApp template "booking_cancelled_whatsapp"
        // (gestito in Messaggi di Sistema Pro). Non-blocking: se manca il
        // template o il telefono, log + continua.
        const cancelledBooking = booking || bookings.find(b => b.id === bookingId)
        const custPhone = cancelledBooking?.customer_phone
          || cancelledBooking?.booking_details?.customer?.phone
        if (custPhone) {
          try {
            await authFetch('/.netlify/functions/send-whatsapp-notification', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                customPhone: custPhone,
                booking: {
                  id: bookingId,
                  service_type: cancelledBooking?.service_type || 'car_rental',
                },
                // EVENTO LEGACY: il resolver server cerca il template che
                // ha ticchettato `booking_cancelled_whatsapp` in Eventi
                // gestiti (Messaggi di Sistema Pro). Cosi' non si confonde
                // con il template del cliente che si auto-cancella dal
                // sito (quello ha `website_booking_cancelled_customer`).
                templateKey: 'booking_cancelled_whatsapp',
                templateVars: {
                  custName: cancelledBooking?.customer_name || 'Cliente',
                  customer_name: cancelledBooking?.customer_name || 'Cliente',
                  bookingRef: `DR7-${bookingId.slice(0, 8).toUpperCase()}`,
                  vehicle_name: cancelledBooking?.vehicle_name || '',
                  pickup_date: cancelledBooking?.pickup_date || '',
                  dropoff_date: cancelledBooking?.dropoff_date || '',
                },
              }),
            })
          } catch (waErr) {
            console.warn('[handleDeleteBooking] WhatsApp cancellation send failed (non-blocking):', waErr)
          }
        }
      } else {
        const reservation = reservations.find(r => r.id === bookingId)
        customerName = reservation?.customers?.full_name || ''
        vehicleName = reservation?.vehicles?.display_name || ''

        // Delete reservation via API
        const res = await fetch(`${API_BASE}/reservations`, {
          method: 'DELETE',
          headers: {
            'Authorization': `Bearer ${API_TOKEN}`,
            'Content-Type': 'application/json'
          },
          body: JSON.stringify({ id: bookingId })
        })

        if (!res.ok) throw new Error('Errore eliminazione prenotazione')
      }

      // Delete Google Calendar event
      try {
        await fetch('/.netlify/functions/delete-calendar-event', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            bookingId,
            customerName,
            vehicleName
          })
        })
        logger.log('✅ Calendar event deleted successfully')
      } catch (calendarError) {
        console.error('⚠️ Failed to delete calendar event:', calendarError)
        // Don't fail the whole deletion if calendar delete fails
      }

      {
        const bookingForLog = bookingType === 'booking' ? bookings.find(b => b.id === bookingId) : null
        logAdminAction('delete_booking', 'booking', bookingId, {
          ...buildBookingContext(bookingForLog),
          customer: bookingForLog?.customer_name || customerName,
          vehicle: bookingForLog?.vehicle_name || vehicleName,
        })
      }
      toast.success('Prenotazione eliminata')
      // Consuma l'override così una eventuale SECONDA cancellazione nella stessa
      // sessione richiede di nuovo l'OTP (ogni cancellazione va autorizzata).
      if (hasOverride('booking.delete')) { consumeOverride('booking.delete', bookingId).catch(() => {}) }
      loadData()
    } catch (error) {
      console.error('Failed to delete booking:', error)
      toast.error('Errore durante l\'eliminazione: ' + (error as Error).message)
    }
  }



  /**
   * Apre una prenotazione in modifica RILEGGENDOLA dal database.
   *
   * 03/09/2026 — perche' esiste questa funzione. Il dettaglio non rileggeva
   * niente: prendeva la riga cosi' com'era arrivata nell'elenco, la copiava
   * in `formData`, e il salvataggio riscriveva da `formData`. Finche'
   * l'elenco chiede tutte le colonne funziona; il giorno in cui l'elenco ne
   * chiede meno — ed e' proprio quello che serve per alleggerire la tab —
   * aprire e salvare una prenotazione AZZEREREBBE su database consegna,
   * ritiro, cauzione, assicurazione e note, semplicemente perche' non erano
   * nella riga copiata.
   *
   * Quindi prima questo, poi (in un altro deploy) le colonne dell'elenco.
   * Mai il contrario.
   *
   * Se la rilettura non riesce si apre con la riga dell'elenco, come prima:
   * un problema di rete non deve impedire di aprire una prenotazione.
   */
  async function apriModificaPrenotazione(booking: Booking) {
    // Le uscite straordinarie e i lavaggi non aprono il form noleggio:
    // quella scelta la fa handleEditBooking, che va chiamata comunque.
    if (booking.service_type === 'uscita_straordinaria' || booking.service_type === 'car_wash') {
      handleEditBooking(booking)
      return
    }
    try {
      const { data, error } = await supabase
        .from('bookings')
        .select('*')
        .eq('id', booking.id)
        .maybeSingle()
      if (error || !data) {
        handleEditBooking(booking)
        return
      }
      handleEditBooking(data as Booking)
    } catch {
      handleEditBooking(booking)
    }
  }

  function handleEditBooking(booking: Booking) {
    // Corse/uscite straordinarie: NON aprire il form noleggio (salvandolo
    // diventerebbero prenotazioni normali). Apri la modale dedicata in MODIFICA.
    if (booking.service_type === 'uscita_straordinaria') {
      const gid = (booking.booking_details as { uscita?: { group_id?: string } } | null)?.uscita?.group_id || null
      setEditUscitaGroupId(gid)
      setShowUscita(true)
      return
    }
    // Only handle car rental bookings - car wash bookings are in CarWashBookingsTab
    if (booking.service_type === 'car_wash') {
      alert('Le prenotazioni lavaggio devono essere modificate nella tab "Prenotazioni Lavaggio"')
      return
    }

    // OTP gate is NOT here anymore — modifying a paid/confirmed booking
    // opens the form immediately. The OTP is requested at save time
    // (processBookingSubmission) so the email to direzione can include
    // the actual diff of what changed.

    // Set flag to suppress initial availability check
    isInitialEditLoad.current = true

    // Set customer data - Match the field path used in validateCustomerData
    let customerId = booking.user_id ||
      booking.booking_details?.customer?.id ||
      booking.booking_details?.customer?.customerId ||
      booking.booking_details?.customer_id ||
      ''

    // Get customer name from booking for fallback matching
    const customerName = booking.customer_name ||
      booking.booking_details?.customer?.fullName ||
      booking.booking_details?.customer?.name ||
      ''
    const customerEmail = booking.customer_email ||
      booking.booking_details?.customer?.email ||
      ''

    logger.log('[handleEditBooking] 👤 CUSTOMER DATA:', {
      extractedId: customerId,
      customerName,
      customerEmail,
      booking_user_id: booking.user_id,
      booking_details_customer: booking.booking_details?.customer
    })

    // Check if customer exists in our customers array
    let matchedCustomer = customers.find(c => c.id === customerId)

    if (!matchedCustomer && customerName) {
      // Try to find by name if ID doesn't match
      matchedCustomer = customers.find(c =>
        c.full_name?.toLowerCase() === customerName.toLowerCase()
      )
      if (matchedCustomer) {
        logger.log('[handleEditBooking] ✅ Found customer by name match:', matchedCustomer.full_name)
        customerId = matchedCustomer.id
      }
    }

    if (!matchedCustomer && customerEmail) {
      // Try to find by email if name doesn't match
      matchedCustomer = customers.find(c =>
        c.email?.toLowerCase() === customerEmail.toLowerCase()
      )
      if (matchedCustomer) {
        logger.log('[handleEditBooking] ✅ Found customer by email match:', matchedCustomer.full_name)
        customerId = matchedCustomer.id
      }
    }

    if (!matchedCustomer) {
      logger.warn('[handleEditBooking] ⚠️ Customer NOT found in customers array!', {
        searchedId: customerId,
        searchedName: customerName,
        searchedEmail: customerEmail,
        totalCustomers: customers.length
      })
    } else {
      logger.log('[handleEditBooking] ✅ Customer found:', matchedCustomer.full_name, matchedCustomer.id)
    }

    // Populate rental data
    const pickupDate = booking.pickup_date ? new Date(typeof booking.pickup_date === 'number' ? booking.pickup_date * 1000 : booking.pickup_date) : null
    const dropoffDate = booking.dropoff_date ? new Date(typeof booking.dropoff_date === 'number' ? booking.dropoff_date * 1000 : booking.dropoff_date) : null

    // COMPREHENSIVE VEHICLE MATCHING LOGIC
    logger.log('[handleEditBooking] 🔍 VEHICLE SEARCH INITIATED')
    logger.log('[handleEditBooking] Booking data:', {
      id: booking.id,
      vehicle_id: booking.vehicle_id,
      vehicle_plate: booking.vehicle_plate,
      vehicle_name: booking.vehicle_name,
      booking_details_vehicle_id: booking.booking_details?.vehicle_id,
      booking_details_vehicle_name: booking.booking_details?.vehicle_name,
      booking_details_vehicle_plate: booking.booking_details?.vehicle_plate
    })
    logger.log('[handleEditBooking] Available vehicles:', vehicles.length)
    logger.log('[handleEditBooking] Vehicles list:', vehicles.map(v => ({
      id: v.id,
      name: v.display_name,
      plate: v.plate || v.targa
    })))

    let vehicle: Vehicle | undefined = undefined
    let matchMethod = 'NONE'

    // Method 1: Match by vehicle_id (top-level)
    if (!vehicle && booking.vehicle_id) {
      vehicle = vehicles.find(v => v.id === booking.vehicle_id)
      if (vehicle) {
        matchMethod = 'vehicle_id (top-level)'
        logger.log('[handleEditBooking] ✅ Found by vehicle_id:', vehicle.display_name)
      }
    }

    // Method 2: Match by booking_details.vehicle_id
    if (!vehicle && booking.booking_details?.vehicle_id) {
      vehicle = vehicles.find(v => v.id === (booking.booking_details?.vehicle_id || ''))
      if (vehicle) {
        matchMethod = 'booking_details.vehicle_id'
        logger.log('[handleEditBooking] ✅ Found by booking_details.vehicle_id:', vehicle.display_name)
      }
    }

    // Method 3: Match by plate (top-level)
    if (!vehicle && booking.vehicle_plate) {
      const bPlate = normalizePlate(booking.vehicle_plate)
      vehicle = vehicles.find(v => {
        const vPlate = normalizePlate(v.plate || v.targa || '')
        return vPlate && bPlate && vPlate === bPlate
      })
      if (vehicle) {
        matchMethod = 'vehicle_plate (top-level)'
        logger.log('[handleEditBooking] ✅ Found by plate:', vehicle.display_name)
      }
    }

    // Method 4: Match by booking_details.vehicle_plate
    if (!vehicle && booking.booking_details?.vehicle_plate) {
      const bPlate = normalizePlate(booking.booking_details.vehicle_plate)
      vehicle = vehicles.find(v => {
        const vPlate = normalizePlate(v.plate || v.targa || '')
        return vPlate && bPlate && vPlate === bPlate
      })
      if (vehicle) {
        matchMethod = 'booking_details.vehicle_plate'
        logger.log('[handleEditBooking] ✅ Found by booking_details.vehicle_plate:', vehicle.display_name)
      }
    }

    // NOTE: Name-based matching (Methods 5-8) intentionally removed.
    // Matching by vehicle name is dangerous when multiple vehicles share the same model name
    // (e.g. "Renault Clio Orange" and "Renault Clio Blue"). Always match by plate or vehicle_id.

    // FINAL RESULT
    if (!vehicle) {
      console.error('[handleEditBooking] ❌ WARNING: VEHICLE NOT FOUND AFTER ALL METHODS!')
      console.error('[handleEditBooking] Booking will open with vehicle_id preserved, but vehicle may not be in dropdown.')
      logger.warn('[handleEditBooking] Vehicle data from booking:', {
        vehicle_id: booking.vehicle_id,
        vehicle_plate: booking.vehicle_plate,
        vehicle_name: booking.vehicle_name,
        booking_details_vehicle_id: booking.booking_details?.vehicle_id
      })

      // Show warning but allow editing
      alert(
        'ATTENZIONE\n\n' +
        'Il veicolo associato a questa prenotazione non è stato trovato nella lista veicoli corrente.\n\n' +
        'Possibili cause:\n' +
        '- Il veicolo è stato ritirato o rimosso\n' +
        '- Problema di sincronizzazione dati\n\n' +
        'Dati veicolo nella prenotazione:\n' +
        `- ID: ${booking.vehicle_id || 'N/A'}\n` +
        `- Targa: ${booking.vehicle_plate || 'N/A'}\n` +
        `- Nome: ${booking.vehicle_name || 'N/A'}\n\n` +
        'Puoi comunque modificare la prenotazione selezionando un nuovo veicolo.'
      )
    } else {
      logger.log(`[handleEditBooking] ✅ VEHICLE MATCHED: ${vehicle.display_name} (via ${matchMethod})`)
    }


    // Extract location codes from booking_details
    const pickupLoc = booking.booking_details?.pickupLocation || 'dr7_office'
    const dropoffLoc = booking.booking_details?.dropoffLocation || 'dr7_office'

    const editSnap = {
      ...formData,
      customer_id: customerId,
      // CRITICAL FIX: Preserve original vehicle_id even if vehicle not found in current vehicles array
      // This handles cases where vehicle might be retired or temporarily unavailable
      vehicle_id: vehicle?.id || booking.vehicle_id || booking.booking_details?.vehicle_id || '',
      // CRITICAL: Convert UTC times from database to Rome local time for display
      // Use toLocaleString with Europe/Rome timezone to handle DST automatically
      pickup_date: pickupDate ? (() => {
        // Extract date parts using Rome timezone
        const year = pickupDate.toLocaleString('en-CA', { timeZone: 'Europe/Rome', year: 'numeric' });
        const month = pickupDate.toLocaleString('en-CA', { timeZone: 'Europe/Rome', month: '2-digit' });
        const day = pickupDate.toLocaleString('en-CA', { timeZone: 'Europe/Rome', day: '2-digit' });
        return `${year}-${month}-${day}`;
      })() : '',
      pickup_time: pickupDate ? (() => {
        return pickupDate.toLocaleString('it-IT', { timeZone: 'Europe/Rome', hour: '2-digit', minute: '2-digit', hour12: false });
      })() : '',
      return_date: dropoffDate ? (() => {
        const year = dropoffDate.toLocaleString('en-CA', { timeZone: 'Europe/Rome', year: 'numeric' });
        const month = dropoffDate.toLocaleString('en-CA', { timeZone: 'Europe/Rome', month: '2-digit' });
        const day = dropoffDate.toLocaleString('en-CA', { timeZone: 'Europe/Rome', day: '2-digit' });
        return `${year}-${month}-${day}`;
      })() : '',
      return_time: dropoffDate ? (() => {
        return dropoffDate.toLocaleString('it-IT', { timeZone: 'Europe/Rome', hour: '2-digit', minute: '2-digit', hour12: false });
      })() : '',
      pickup_location: pickupLoc,
      dropoff_location: dropoffLoc,
      status: booking.status,
      payment_status: booking.payment_status || 'paid',
      // Piano a rate gia' attivo su una prenotazione rimasta "Pay by Link": al
      // Salva partirebbe il link di tutto il residuo.
      payment_method: pianiRateAttivi[booking.id] && isNexiPayByLink(booking.payment_method)
        ? METODO_A_RATE
        : (booking.payment_method || 'Contanti'),
      // Track conferma state at load so the save handler can detect
      // a pending->paid transition on an already-confirmed booking and
      // skip the duplicate "Conferma Noleggio" send (the customer already
      // got "Conferma Da Saldare" on initial save; on payment they only
      // need the per-method "Pagamento ricevuto", not another conferma).
      _wasConfirmedAtLoad: booking.booking_details?.manually_confirmed === true,
      // 2026-08-03: l'importo incassato sta in booking_details.amountPaid MA
      // alcuni flussi scrivono solo la colonna bookings.amount_paid (callback
      // Nexi pagamento pieno, incassi registrati altrove). Leggendo solo i
      // details il campo si apriva a 0 su prenotazioni davvero pagate/parziali
      // e il salvataggio azzerava l'acconto. Ora: details, poi colonna.
      amount_paid: centsToEurStr(Math.round(
        Number(booking.booking_details?.amountPaid ?? booking.amount_paid ?? 0) || 0
      )),
      // 2026-05-30: carica il TOTALE pieno. Prima si sottraevano consegna/ritiro
      // per ottenere il "base", perché il save li ri-aggiungeva — ma quel
      // doppio conteggio è stato rimosso (price_total = total_amount esatto).
      // Ora total_amount in form = price_total intero; nessuna sottrazione,
      // altrimenti modificare+salvare ridurrebbe il totale di ogni fee.
      total_amount: centsToEurStr(Math.round(booking.price_total)),
      // 03/09/2026: senza guardia, una riga priva di `currency` faceva
      // esplodere l'apertura del dettaglio con un TypeError.
      currency: (booking.currency || 'EUR').toUpperCase(),
      source: 'admin',
      // 2nd Driver
      has_second_driver: !!booking.booking_details?.second_driver,
      second_driver_id: booking.booking_details?.second_driver?.customer_id || '',
      second_driver_name: booking.booking_details?.second_driver?.name || '',
      second_driver_surname: booking.booking_details?.second_driver?.surname || '',
      second_driver_codice_fiscale: booking.booking_details?.second_driver?.codice_fiscale || '',
      second_driver_sesso: booking.booking_details?.second_driver?.sesso || '',
      second_driver_indirizzo: booking.booking_details?.second_driver?.indirizzo || '',
      second_driver_cap: booking.booking_details?.second_driver?.cap || '',
      second_driver_citta: booking.booking_details?.second_driver?.citta || '',
      second_driver_provincia: booking.booking_details?.second_driver?.provincia || '',
      second_driver_birth_date: booking.booking_details?.second_driver?.birth_date || '',
      second_driver_birth_place: booking.booking_details?.second_driver?.birth_place || '',
      second_driver_birth_provincia: booking.booking_details?.second_driver?.birth_provincia || '',
      second_driver_phone: booking.booking_details?.second_driver?.phone || '',
      second_driver_email: booking.booking_details?.second_driver?.email || '',
      second_driver_license_type: booking.booking_details?.second_driver?.license_type || '',
      second_driver_license_number: booking.booking_details?.second_driver?.license_number || '',
      second_driver_license_issued_by: booking.booking_details?.second_driver?.license_issued_by || '',
      second_driver_license_issue_date: booking.booking_details?.second_driver?.license_issue_date || '',
      second_driver_license_expiry: booking.booking_details?.second_driver?.license_expiry || '',
      // 2026-05-29: Garanti / Fideiussori — ricostruisci formData dai
      // booking_details.guarantors[] persistiti al save. I field name sono
      // FROZEN (Adobe Acrobat PDF autofill), quindi leggiamo per chiave
      // assoluta (guarantor_N_*) e non per index relativo.
      ...(() => {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const arr: any[] = Array.isArray((booking.booking_details as any)?.guarantors)
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          ? (booking.booking_details as any).guarantors
          : []
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const persistedCount = Number((booking.booking_details as any)?.garante_count) || arr.length
        const cnt = Math.min(3, Math.max(0, persistedCount)) as 0 | 1 | 2 | 3
        const out: Record<string, unknown> = { garante_count: cnt }
        const fields = ['nome_cognome','codice_fiscale','sesso','indirizzo','cap','citta','provincia','data_nascita','citta_nascita','provincia_nascita','telefono','email']
        for (let n = 1; n <= 3; n++) {
          const row = arr.find(r => Number(r?.index) === n) || {}
          for (const f of fields) {
            const k = `garante_${n}_${f}`
            out[k] = (row as Record<string, unknown>)[k] || ''
          }
        }
        return out
      })(),
      // Insurance resolution:
      // 1. booking.insurance_option (top-level column, written by RPC + admin)
      // 2. booking_details.insuranceOption (camelCase, written by the website wizard)
      // 3. Default KASKO_BASE only if both are missing.
      // The legacy reader (insuranceOption only) defaulted to KASKO_BASE
      // whenever the wizard hadn't written that nested field, so wallet
      // bookings showed the wrong tier in admin (Massimo Runchina case).
      // 23/09/2026: anche booking_details.insurance_option (snake_case), la
      // chiave scritta dalla conversione preventivo -> prenotazione. Senza,
      // la modifica leggeva "nessuna assicurazione" e al Salva scriveva
      // insuranceOption vuoto: contratto senza Kasko (caso Mattia Cane').
      insurance_option: (booking as { insurance_option?: string }).insurance_option
        || booking.booking_details?.insuranceOption
        || (booking.booking_details as { insurance_option?: string } | undefined)?.insurance_option
        || '',
      kasko_una_volta: leggiKaskoUnaVolta((booking.booking_details as { kasko_una_volta?: unknown } | undefined)?.kasko_una_volta),
      // Cauzione amount + status — read in TWO shapes:
      //  • admin-shape (created via this form): booking_details.deposit + booking_details.deposit_status
      //  • website-shape (CarBookingWizard): top-level booking.deposit_amount
      //    + booking_details.depositOption ('no_deposit' / 'vehicle_deposit' / 'card_deposit_*')
      // Without the second branch, every website booking opened in admin showed
      // deposit=0 and status='da_incassare' regardless of what the customer chose.
      deposit: (() => {
        const adminShape = booking.booking_details?.deposit
        if (adminShape != null && String(adminShape) !== '') return String(adminShape)
        const topLevel = (booking as { deposit_amount?: number | null }).deposit_amount
        if (topLevel != null && Number(topLevel) > 0) return String(topLevel)
        return '0'
      })(),
      deposit_status: (() => {
        const explicit = booking.booking_details?.deposit_status
        if (explicit) return explicit as 'da_incassare' | 'incassata' | 'no_cauzione'
        // Website bookings: depositOption='no_deposit' → no_cauzione status.
        const opt = booking.booking_details?.depositOption
        if (opt === 'no_deposit') return 'no_cauzione' as const
        return 'da_incassare' as const
      })(),
      // Carry the website's option id so the admin form's deposit_option_id
      // dropdown can preselect it. Otherwise the operator has to pick again.
      deposit_option_id: booking.booking_details?.depositOption || booking.booking_details?.deposit_option_id || '',
      // Cauzione Auto
      cauzione_auto: !!booking.booking_details?.cauzione_auto,
      cauzione_targa: booking.booking_details?.cauzione_targa || '',
      cauzione_targa_year: booking.booking_details?.cauzione_veicolo?.year || '',
      cauzione_targa_brand: booking.booking_details?.cauzione_veicolo?.brand || '',
      cauzione_targa_model: booking.booking_details?.cauzione_veicolo?.model || '',
      cauzione_telaio: booking.booking_details?.cauzione_veicolo?.telaio || '',
      cauzione_proprietario_tipo: booking.booking_details?.garante_veicolo?.tipo || 'guidatore',
      garante_customer_id: booking.booking_details?.garante_veicolo?.customer_id || '',
      garante_nome: booking.booking_details?.garante_veicolo?.nome || '',
      garante_cognome: booking.booking_details?.garante_veicolo?.cognome || '',
      garante_codice_fiscale: booking.booking_details?.garante_veicolo?.codice_fiscale || '',
      garante_sesso: booking.booking_details?.garante_veicolo?.sesso || '',
      garante_indirizzo: booking.booking_details?.garante_veicolo?.indirizzo || '',
      garante_cap: booking.booking_details?.garante_veicolo?.cap || '',
      garante_citta: booking.booking_details?.garante_veicolo?.citta || '',
      garante_provincia: booking.booking_details?.garante_veicolo?.provincia || '',
      garante_birth_date: booking.booking_details?.garante_veicolo?.birth_date || '',
      garante_birth_place: booking.booking_details?.garante_veicolo?.birth_place || '',
      garante_birth_provincia: booking.booking_details?.garante_veicolo?.birth_provincia || '',
      garante_phone: booking.booking_details?.garante_veicolo?.phone || '',
      garante_email: booking.booking_details?.garante_veicolo?.email || '',
      km_overage_fee: booking.km_overage_fee ? (booking.km_overage_fee).toFixed(2) : '',
      include_cauzione_veicoli: !!booking.booking_details?.include_cauzione_veicoli,
      vedere_quadro_strumenti: booking.booking_details?.vedere_quadro_strumenti !== false,
      km_consegna: String(booking.booking_details?.km_consegna ?? ''),
      carburante_riconsegna: String(booking.booking_details?.carburante_riconsegna ?? ''),
      territorio: territorioPrenotazione(booking.booking_details, booking.created_at),
      unlimited_km: booking.booking_details?.unlimited_km === true
        || booking.booking_details?.km_limit === 'Illimitati'
        // Website-created bookings store unlimited in kmPackage.type / includedKm.
        || booking.booking_details?.kmPackage?.type === 'unlimited'
        || Number(booking.booking_details?.kmPackage?.includedKm) >= 9999
        || false,
      km_limit: (booking.booking_details?.unlimited_km === true
        || booking.booking_details?.km_limit === 'Illimitati'
        || booking.booking_details?.kmPackage?.type === 'unlimited'
        || Number(booking.booking_details?.kmPackage?.includedKm) >= 9999)
        ? '0'
        : (booking.booking_details?.km_limit
            || (typeof booking.booking_details?.kmPackage?.includedKm === 'number' ? String(booking.booking_details.kmPackage.includedKm) : null)
            || DEFAULT_KM_LIMIT),
      // 2026-05-17: ripristina pacchetti KM extra dal booking esistente
      // cosi' l'admin vede subito quali ha comprato il cliente e puo'
      // aggiungerne/rimuoverne. Senza questa restore il modal apriva
      // con km_packages={} (vuoto) → l'operatore non vedeva il pacchetto
      // gia' acquistato e quando ne aggiungeva uno nuovo, il ricalcolo
      // appariva come se fosse l'unico (subtotale rimaneva apparentemente
      // invariato perche\' il vecchio pacchetto era invisibile).
      km_packages: (() => {
        const out: Record<string, number> = {}
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const raw = (booking.booking_details as any)?.km_packages
        if (Array.isArray(raw)) {
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          for (const p of raw as any[]) {
            if (!p || !p.id) continue
            const q = Number(p.quantity) || 1
            if (q > 0) out[String(p.id)] = q
          }
        }
        // Backward-compat: legacy single-package shape booking_details.km_package
        // (object) with id + quantity.
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const single = (booking.booking_details as any)?.km_package
        if (single && typeof single === 'object' && single.id && !out[single.id]) {
          const q = Number(single.quantity) || 1
          if (q > 0) out[String(single.id)] = q
        }
        return out
      })(),
      // Home Delivery & Pickup
      delivery_enabled: booking.delivery_enabled || booking.booking_details?.delivery_enabled || false,
      delivery_street: booking.delivery_address?.street || booking.booking_details?.delivery_address?.street || '',
      delivery_city: booking.delivery_address?.city || booking.booking_details?.delivery_address?.city || '',
      delivery_zip: booking.delivery_address?.zip || booking.booking_details?.delivery_address?.zip || '',
      delivery_province: booking.delivery_address?.province || booking.booking_details?.delivery_address?.province || '',
      delivery_notes: booking.delivery_address?.notes || booking.booking_details?.delivery_address?.notes || '',
      delivery_fee: booking.delivery_fee != null ? centsToEurStr(Math.round(booking.delivery_fee)) : (booking.booking_details?.delivery_fee || '0'),
      pickup_enabled: booking.pickup_enabled || booking.booking_details?.pickup_enabled || false,
      pickup_street: booking.pickup_address?.street || booking.booking_details?.pickup_address?.street || '',
      pickup_city: booking.pickup_address?.city || booking.booking_details?.pickup_address?.city || '',
      pickup_zip: booking.pickup_address?.zip || booking.booking_details?.pickup_address?.zip || '',
      pickup_province: booking.pickup_address?.province || booking.booking_details?.pickup_address?.province || '',
      pickup_notes: booking.pickup_address?.notes || booking.booking_details?.pickup_address?.notes || '',
      pickup_fee: booking.pickup_fee != null ? centsToEurStr(Math.round(booking.pickup_fee)) : (booking.booking_details?.pickup_fee || '0'),
      notes: booking.booking_details?.notes || booking.notes || '',
      // Experience Services & DR7 Flex
      experience_services: booking.booking_details?.experience_services || {},
      dr7_flex: booking.booking_details?.dr7_flex || false,
    }
    setFormData(editSnap)
    // Snapshot the populated form state. processBookingSubmission diffs
    // it against the live formData at Salva time, so the OTP email shows
    // only fields actually modified by the operator (not parsing/format
    // differences between booking_details shapes and the form's keys).
    editFormSnapshotRef.current = editSnap
    setGaranteVeicolo(null)
    editingBookingRef.current = booking
    // 04/11/2026: prevendita gia' legata a questa prenotazione (la ricarica
    // l'effetto delle prevendite; aprirla non ricalcola il totale).
    prevenditaOriginaleIdRef.current = booking.booking_details?.prevendita_cliente_id || null
    ultimaPrevenditaPrezzataRef.current = prevenditaOriginaleIdRef.current
    prevenditaToccataRef.current = false
    primaDellaPrevenditaRef.current = null
    setPrevenditaScelta(null)
    // Punto di partenza della cauzione = quello della prenotazione. Senza,
    // il ref teneva i valori del form precedente e la prima esecuzione del
    // ricalcolo vedeva un "cambio cauzione" mai fatto e riscriveva totale e km.
    prevDepositRef.current = { status: editSnap.deposit_status, option_id: editSnap.deposit_option_id }

    // Restore tier from booking_details or re-compute from customer
    if (booking.booking_details?.driver_tier && booking.booking_details?.driver_age != null && booking.booking_details?.driver_license_years != null) {
      setCustomerTier({
        tier: booking.booking_details.driver_tier as DriverTier,
        driverAge: booking.booking_details.driver_age,
        licenseYears: booking.booking_details.driver_license_years,
        reason: booking.booking_details.driver_tier === 'TIER_2' ? 'Fascia A — Conducente esperto' : 'Fascia B — Conducente giovane o patente recente',
      })
    } else if (customerId) {
      // Re-compute tier from customer data
      fetch(`/.netlify/functions/get-customer?id=${customerId}`)
        .then(r => r.ok ? r.json() : null)
        .then(data => {
          if (!data?.customer) return
          const cust = data.customer
          const birthDate = cust.data_nascita
          const patenteDate = cust.data_rilascio_patente || cust.metadata?.patente?.rilascio
          if (birthDate && patenteDate) {
            setCustomerTier(classifyDriverTier(calculateAge(birthDate), calculateLicenseYears(patenteDate)))
          }
        })
        .catch(() => {})
    }

    setEditingId(booking.id)
    newSession('booking_edit')
    // Carica l'autista eventualmente assegnato a questa prenotazione.
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const _bdAut = (booking as any).booking_details || {}
    // 2026-08-27: le prenotazioni salvate PRIMA del multi-autista hanno il
    // singolo oggetto `autista_ritiro`/`autista_riconsegna` (o il vecchissimo
    // `autista`). Senza questo fallback, riaprendo una prenotazione storica
    // l'autista sparirebbe dal form e verrebbe cancellato al salvataggio.
    const _normAut = (v: unknown): AutistaRef[] =>
      Array.isArray(v) ? (v.filter(Boolean) as AutistaRef[]) : (v ? [v as AutistaRef] : [])
    setAutistiRitiro(_normAut(_bdAut.autisti_ritiro ?? _bdAut.autista_ritiro ?? _bdAut.autista))
    setAutistiRiconsegna(_normAut(_bdAut.autisti_riconsegna ?? _bdAut.autista_riconsegna))
    setEditingOriginalPaymentStatus(booking.payment_status || 'pending')
    setConfirmBooking(booking.booking_details?.manually_confirmed === true)
    setShowForm(true)
  }

  // ===== SIMPLE EXTEND BOOKING FUNCTION =====
  function handleExtendBooking(booking: Booking) {
    logger.log('[handleExtendBooking] Opening extend modal for booking:', booking.id)

    // Pre-populate with current return date in Rome timezone
    const currentReturnDate = new Date(booking.dropoff_date)
    const romeDateStr = currentReturnDate.toLocaleDateString('sv-SE', { timeZone: 'Europe/Rome' }) // YYYY-MM-DD
    const romeTimeStr = currentReturnDate.toLocaleTimeString('it-IT', { timeZone: 'Europe/Rome', hour: '2-digit', minute: '2-digit', hour12: false })

    setExtendingBooking(booking)
    const currentUnlimitedKm = booking.booking_details?.unlimited_km || booking.booking_details?.km_limit === 'Illimitati'
    setExtendData({
      new_return_date: romeDateStr,
      new_return_time: romeTimeStr,
      additional_amount: '0',
      extension_payment_status: 'pending',
      extension_payment_method: '',
      link_expiration_hours: '1',
      notes: '',
      extension_km_added: '',
      extension_unlimited_km: currentUnlimitedKm || false,
      conferma: false
    })
    setShowExtendModal(true)
  }

  async function handleConfirmExtend() {
    if (!extendingBooking) return

    setIsExtending(true)

    try {
      // Nuova riconsegna in ora di Roma. 31/08/2026: la copia locale del
      // calcolo dell'offset e' stata sostituita dall'helper condiviso, cosi'
      // la regola dell'ora legale sta in un posto solo.
      const newDropoffDateTime = romeDateFromParts(extendData.new_return_date, extendData.new_return_time)

      // Calculate new total — use eurToCents (string-based) to avoid float drift
      const additionalAmountCents = eurToCents(extendData.additional_amount || '0')
      const additionalAmount = additionalAmountCents / 100
      const newTotal = Math.round(extendingBooking.price_total + additionalAmountCents)

      // 17/09/2026 (direzione): se la prenotazione e' pagata col Credit Wallet
      // il database preleva anche il supplemento dell'estensione; se e' il
      // supplemento a essere pagato col wallet, e' quello l'importo. In
      // entrambi i casi serve il codice del cliente.
      const walletPrenotazione = isCreditWallet(extendingBooking.payment_method)
      const metodoWalletEstensione = walletPrenotazione
        ? extendingBooking.payment_method
        : (isCreditWallet(extendData.extension_payment_method) ? extendData.extension_payment_method : '')
      let esitoWalletEstensione: Awaited<ReturnType<typeof autWallet.chiediSeWallet>> = false
      if (metodoWalletEstensione && additionalAmountCents > 0) {
        esitoWalletEstensione = await autWallet.chiediSeWallet(metodoWalletEstensione, {
          cliente: {
            userId: extendingBooking.user_id || null,
            email: extendingBooking.customer_email || extendingBooking.booking_details?.customer?.email || null,
          },
          customerName: extendingBooking.customer_name || undefined,
          totaleEur: walletPrenotazione ? newTotal / 100 : additionalAmount,
          bookingId: walletPrenotazione ? extendingBooking.id : null,
          bookingDetails: walletPrenotazione ? extendingBooking.booking_details : null,
        })
        if (esitoWalletEstensione === null) {
          setIsExtending(false)
          return
        }
      }

      // 09/11/2026 (direzione): l'estensione non cambia piu' il veicolo,
      // allunga solo le date sulla stessa auto. Le estensioni gia' salvate
      // con cambio auto restano leggibili (extension_history,
      // utils/vehicleSegments).

      // Calculate KM limit update
      const extensionKmAdded = parseInt(extendData.extension_km_added) || 0
      const previousKmLimit = extendingBooking.booking_details?.km_limit
      let newKmLimit = previousKmLimit

      if (extendData.extension_unlimited_km) {
        newKmLimit = 'Illimitati'
      } else if (extensionKmAdded > 0 && previousKmLimit && previousKmLimit !== 'Illimitati') {
        newKmLimit = String(parseInt(String(previousKmLimit)) + extensionKmAdded)
      }

      // Update booking_details with extension info
      // Reset deposit_reminder_sent so IBAN message re-sends 60 min after the NEW dropoff
      const updatedBookingDetails = {
        ...extendingBooking.booking_details,
        ...autWallet.perBookingDetails(esitoWalletEstensione),
        // 2026-05-28: protezione anti-auto-cancel. Una volta che direzione
        // conferma un'estensione il booking NON deve essere cancellato dal
        // cron `cancel-unpaid-nexi-bookings` anche se payment_status resta
        // pending (estensione "Da Saldare" su booking originale unpaid).
        // Il cron salta i record con manually_confirmed === true.
        manually_confirmed: true,
        manually_confirmed_at: new Date().toISOString(),
        deposit_reminder_sent: false,
        deposit_reminder_sent_at: null,
        iban_request_sent: false,
        day_before_reminder_sent: false,
        day_before_reminder_sent_at: null,
        km_limit: newKmLimit,
        unlimited_km: extendData.extension_unlimited_km,
        extension_history: [
          ...(extendingBooking.booking_details?.extension_history || []),
          {
            extended_at: new Date().toISOString(),
            previous_dropoff: extendingBooking.dropoff_date,
            new_dropoff: newDropoffDateTime.toISOString(),
            additional_amount: additionalAmount,
            payment_status: extendData.extension_payment_status, // 'paid' or 'pending'
            notes: extendData.notes,
            km_added: extensionKmAdded > 0 ? extensionKmAdded : undefined,
            unlimited_km: extendData.extension_unlimited_km || undefined,
          }
        ]
      }

      // Build update payload
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const bookingUpdate: Record<string, any> = {
        dropoff_date: newDropoffDateTime.toISOString(),
        price_total: newTotal,
        booking_details: updatedBookingDetails,
        updated_at: new Date().toISOString()
      }

      // Update the booking directly - NO validation checks
      let { error: updateError } = await supabase
        .from('bookings')
        .update(bookingUpdate)
        .eq('id', extendingBooking.id)

      // 2026-06-13: estendere la riconsegna può far sovrapporre la prenotazione
      // a un'altra prenotazione back-to-back dello stesso veicolo -> il trigger
      // DB prevent_overlapping_bookings solleva CONFLICT_DOUBLE_BOOKING (23505).
      // La direzione vuole estendere comunque (stesso comportamento del
      // salvataggio prenotazione): riproviamo una volta col flag
      // allow_double_booking=true, che il trigger rispetta.
      const isConflictError = !!updateError && ((updateError as { code?: string }).code === '23505' || /CONFLICT_DOUBLE_BOOKING/i.test(updateError.message || ''))
      if (isConflictError) {
        const forcedUpdate = {
          ...bookingUpdate,
          booking_details: { ...updatedBookingDetails, allow_double_booking: true },
        }
        ;({ error: updateError } = await supabase
          .from('bookings')
          .update(forcedUpdate)
          .eq('id', extendingBooking.id))
      }

      if (updateError) {
        console.error('[handleConfirmExtend] Update error:', updateError)
        alert('Errore durante l\'estensione: ' + updateError.message)
        return
      }

      logger.log('[handleConfirmExtend] ✅ Booking extended successfully')
      logAdminAction('extend_booking', 'booking', extendingBooking.id, {
        ...buildBookingContext(extendingBooking),
        old_dropoff: extendingBooking.dropoff_date,
        new_dropoff: newDropoffDateTime.toISOString(),
      })

      // Send WhatsApp notification for extension
      try {
        const prevDropoff = new Date(extendingBooking.dropoff_date)
        const prevDropoffStr = prevDropoff.toLocaleDateString('it-IT', { day: '2-digit', month: '2-digit', year: 'numeric', timeZone: 'Europe/Rome' })
        const prevTimeStr = prevDropoff.toLocaleTimeString('it-IT', { hour: '2-digit', minute: '2-digit', hour12: false, timeZone: 'Europe/Rome' })
        const newDropoffStr = newDropoffDateTime.toLocaleDateString('it-IT', { day: '2-digit', month: '2-digit', year: 'numeric', timeZone: 'Europe/Rome' })
        const newTimeStr = newDropoffDateTime.toLocaleTimeString('it-IT', { hour: '2-digit', minute: '2-digit', hour12: false, timeZone: 'Europe/Rome' })
        const bookingIdShort = extendingBooking.id.substring(0, 8).toUpperCase()

        const adminExtPayLabel = extendData.extension_payment_status === 'paid'
          ? `Pagato${extendData.extension_payment_method ? ` (${extendData.extension_payment_method})` : ''}`
          : extendData.extension_payment_status === 'nexi_pay_by_link'
          ? 'Nexi Pay by Link'
          : 'Da saldare'

        let extensionMsg = `*ESTENSIONE PRENOTAZIONE NOLEGGIO*\n\n`
        extensionMsg += `*ID:* DR7-${bookingIdShort}\n`
        extensionMsg += `*Cliente:* ${extendingBooking.customer_name || extendingBooking.booking_details?.customer?.fullName || 'N/A'}\n`
        extensionMsg += `*Veicolo:* ${extendingBooking.vehicle_name || 'N/A'}\n`
        extensionMsg += `*Riconsegna precedente:* ${prevDropoffStr} alle ${prevTimeStr}\n`
        extensionMsg += `*Nuova riconsegna:* ${newDropoffStr} alle ${newTimeStr}\n`
        extensionMsg += `*Importo aggiuntivo:* €${additionalAmount.toFixed(2)}\n`
        extensionMsg += `*Nuovo totale:* €${(newTotal / 100).toFixed(2)}\n`
        extensionMsg += `*Km:* ${extendData.extension_unlimited_km ? 'Illimitati' : (extensionKmAdded > 0 ? `+${extensionKmAdded} km (totale: ${newKmLimit} Km)` : `${newKmLimit} Km (invariato)`)}\n`
        extensionMsg += `*Pagamento estensione:* ${adminExtPayLabel}`

        // Send to admin notification phone
        await fetch('/.netlify/functions/send-whatsapp-notification', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ customMessage: extensionMsg })
        })
        logger.log('[handleConfirmExtend] ✅ WhatsApp admin notification sent')

        // Send to customer phone — resolve from multiple sources.
        // 2026-05-28: rimosso il guard extensionFullySettled. Il cliente HA
        // GIA' la macchina: deve sapere che l'estensione e' stata confermata
        // a prescindere dal pagamento. Per "Nexi Pay by Link" parte ANCHE
        // il messaggio col link (sotto, riga ~3908). Per "Da Saldare" il
        // template {payment_status} sara' "Da saldare" — il cliente vede
        // le nuove date + saldera' dopo.
        let customerPhone = extendingBooking.customer_phone || extendingBooking.booking_details?.customer?.phone

        // Fallback: look up phone from customers_extended if not on the booking
        if (!customerPhone) {
          const custEmail = extendingBooking.customer_email || extendingBooking.booking_details?.customer?.email
          const custId = extendingBooking.booking_details?.customer?.customerId || extendingBooking.booking_details?.customer_id
          if (custId) {
            const { data: cust } = await supabase.from('customers_extended').select('telefono').eq('id', custId).maybeSingle()
            if (cust?.telefono) customerPhone = cust.telefono
          }
          if (!customerPhone && custEmail) {
            const { data: cust } = await supabase.from('customers_extended').select('telefono').eq('email', custEmail).maybeSingle()
            if (cust?.telefono) customerPhone = cust.telefono
          }
        }

        if (customerPhone) {
          // 2026-05-28: invio SEMPRE — il cliente ha gia' la macchina,
          // deve sapere che l'estensione e' stata confermata indipendentemente
          // dal pagamento. {payment_status} nel template Pro mostrera'
          // "Da saldare" / "Pagato" / "Da saldare" secondo il caso.
          const updatedBooking = {
            ...extendingBooking,
            dropoff_date: newDropoffDateTime.toISOString(),
            booking_details: updatedBookingDetails,
            // 2026-05-28: il template {payment_status} riflette lo stato
            // dell'ESTENSIONE, non del booking originale. Il messaggio sta
            // confermando l'estensione: se questa e' "Da Saldare" o "Nexi
            // Pay by Link" il cliente deve vedere "Da saldare", anche se
            // il booking originale era gia' pagato in pieno. Altrimenti
            // arriva "Pagato" anche quando in realta' deve ancora saldare
            // l'estensione (bug riportato 2026-05-28: extension Da Saldare
            // su booking originale paid -> messaggio "Pagato").
            // 2026-06-13: estensione a costo €0 = nulla da saldare = "pagata"
            // anche se l'operatore lascia "Da Saldare". Il cliente deve vedere
            // "Pagato" (non c'e' nulla da saldare).
            payment_status: (extendData.extension_payment_status === 'paid' || additionalAmount === 0)
              ? 'paid'
              : 'pending',
            // 2026-07-13: estensione PAGATA (o €0) -> messaggio di CONFERMA
            // (rental_new_customer). Estensione DA SALDARE -> template "modifica"
            // (rental_modified), NON conferma: un'estensione non pagata non deve
            // risultare "confermata" (segue lo schema del noleggio normale).
            isEdit: !(extendData.extension_payment_status === 'paid' || additionalAmount === 0),
          }
          const waResp = await fetch('/.netlify/functions/send-whatsapp-notification', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              customPhone: customerPhone,
              booking: updatedBooking,
              skipHeader: true,
            })
          })
          const waResult = await waResp.json().catch(() => ({}))
          if (!waResp.ok || waResult?.skipped) {
            toast.error('Template mancante in Messaggi di Sistema Pro (conferma/modifica noleggio)')
          } else {
            logger.log('[handleConfirmExtend] WhatsApp customer notification sent to', customerPhone, 'status=', extendData.extension_payment_status)
          }

          // 2026-05-28: contratto SOLO se estensione pagata. "Da Saldare"
          // e "Nexi Pay by Link" CON COSTO > 0 attendono il pagamento — il
          // contratto partira' dopo (per Nexi via callback, per Da Saldare
          // quando l'admin segna pagato manualmente). Direzione: non vogliamo
          // dare il contratto firmato al cliente prima che paghi.
          // 2026-06-13: un'estensione a costo €0 NON ha nulla da saldare, quindi
          // e' "pagata" a tutti gli effetti -> il contratto aggiornato (nuove
          // date) DEVE partire anche se lo stato e' "Da Saldare". (Supera la
          // regola 2026-06-03 che saltava sempre il €0.)
          // 2026-07-16: come la "Conferma Prenotazione" del noleggio normale —
          // se l'operatore spunta "Conferma", il contratto RICONDOTTO (gia
          // firmato, nuove date) parte SUBITO anche se l'estensione e' ancora
          // Da Saldare: il cliente ha gia l'auto, deve avere il contratto valido.
          const extensionEffectivelyPaid = extendData.extension_payment_status === 'paid' || additionalAmount === 0
          if (extensionEffectivelyPaid || extendData.conferma) {
            try {
              // Stesso processo di una prenotazione: rigenera il contratto con
              // le nuove date e invia il LINK CONTRATTO tramite il flusso firma
              // standard (signature-init → template Pro esistente). Niente testo
              // hardcoded, niente template nuovo: la conferma usa "Conferma
              // Noleggio", il link contratto usa il template firma.
              // 2026-07-13: RICONDUZIONE. reconduct=true → se c'e' gia una firma,
              // il backend ristampa la firma sul contratto con le NUOVE date e lo
              // invia via WhatsApp: niente nuovo link firma. Solo senza firma
              // precedente si invia il link (prima estensione su booking mai firmato).
              // 2026-08-26: `reconduct: true` era FISSO qui. Centralina Pro >
              // Contratto & Modifiche ha la voce "Estensione", ma questo flusso
              // non la leggeva: impostarla su Rifirma non produceva niente e il
              // cliente riceveva comunque il contratto gia' firmato sulle nuove
              // date. Ora la scelta della direzione vale anche per l'estensione.
              // 09/11/2026: l'estensione non cambia piu' veicolo, vale solo
              // la voce "Estensione".
              const vociEstensione = ['estensione']
              const vociRifirmaEstensione = vociEstensione.filter(v => richiedeNuovaFirma([v], contrattoRegole))
              const rifirmaEstensione = vociRifirmaEstensione.length > 0
              // Stessa traccia del flusso di modifica: senza il flag, un
              // "Rinvia contratto" successivo (che passa reconduct fisso)
              // riconcilierebbe comunque e la rifirma appena chiesta sparirebbe.
              if (rifirmaEstensione) {
                try {
                  const { data: bRow } = await supabase
                    .from('bookings').select('booking_details').eq('id', extendingBooking.id).maybeSingle()
                  const bd = (bRow?.booking_details || {}) as Record<string, unknown>
                  await supabase.from('bookings').update({
                    booking_details: {
                      ...bd,
                      contratto_rifirma_richiesta: true,
                      contratto_rifirma_voci: vociRifirmaEstensione,
                      contratto_rifirma_at: new Date().toISOString(),
                    },
                  }).eq('id', extendingBooking.id)
                } catch (flagErr) {
                  console.error('[handleConfirmExtend] flag rifirma non salvato:', flagErr)
                }
              }
              const contractRes = await authFetch('/.netlify/functions/generate-contract', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                  bookingId: extendingBooking.id,
                  reconduct: !rifirmaEstensione,
                  ...(rifirmaEstensione ? { resign: true } : {}),
                  motivo: 'estensione',
                }),
              })
              if (contractRes.ok) {
                const cd = await contractRes.json().catch(() => ({} as any))
                if (cd?.reconducted) {
                  logger.log('[handleConfirmExtend] Estensione ricondotta senza nuova firma — restamp:', cd?.signed)
                  toast.success('Contratto ricondotto per estensione — arriva già firmato, nessuna nuova firma richiesta')
                } else {
                  logger.log('[handleConfirmExtend]', rifirmaEstensione
                    ? 'Estensione impostata su Rifirma: link firma a tutti i firmatari'
                    : 'Nessuna firma precedente; invio link firma')
                  await fetch('/.netlify/functions/signature-init', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ bookingId: extendingBooking.id, ...(rifirmaEstensione ? { resign: true } : {}) }),
                  })
                  if (rifirmaEstensione) toast.success('Estensione: richiesta la firma di nuovo (impostazione Contratto & Modifiche)', { duration: 5000 })
                }
              } else {
                const errData = await contractRes.json().catch(() => ({}))
                logger.warn('[handleConfirmExtend] Extension contract regen failed:', errData?.error || contractRes.status)
                toast.error(`Contratto estensione non generato: ${errData?.error || 'errore sconosciuto'}`)
              }
            } catch (contractErr) {
              logger.warn('[handleConfirmExtend] Extension contract send failed (non-blocking):', contractErr)
            }
          } else {
            logger.log('[handleConfirmExtend] Skipping contract/link — extension status =', extendData.extension_payment_status, 'additionalAmount =', additionalAmount, '(contract+link parte se pagata OPPURE costo €0; salta solo Da Saldare/Nexi con costo > 0)')
          }
        } else {
          logger.warn('[handleConfirmExtend] No customer phone — skipped customer notification')
        }
      } catch (whatsappError) {
        console.error('[handleConfirmExtend] ⚠️ WhatsApp notification failed:', whatsappError)
      }

      // Sync cauzione with new return date
      try {
        const depositAmount = parseFloat(extendingBooking.booking_details?.deposit) || extendingBooking.deposit_amount || 0
        await fetch('/.netlify/functions/sync-booking-cauzione', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            bookingId: extendingBooking.id,
            customerId: extendingBooking.user_id,
            vehicleId: extendingBooking.vehicle_id,
            returnDate: newDropoffDateTime.toISOString(),
            depositAmount: depositAmount,
            paymentMethod: extendingBooking.payment_method || 'carta',
            depositPaid: extendingBooking.booking_details?.deposit_status === 'incassata',
            depositStatus: extendingBooking.booking_details?.deposit_status || 'da_incassare'
          })
        })
        logger.log('[handleConfirmExtend] ✅ Cauzione synced with new return date')
      } catch (cauzioneError) {
        console.error('[handleConfirmExtend] ⚠️ Cauzione sync failed:', cauzioneError)
      }

      // DR7 Privilege — fire on extension paid. Gated STRICTLY on
      // extension_payment_status === 'paid' (NEVER on confirmed alone).
      // Backend idempotente via dr7_privilege_sent_at, niente doppio invio
      // se il privilege era gia' partito alla prenotazione iniziale.
      if (extendData.extension_payment_status === 'paid' && extendingBooking?.id) {
        authFetch('/.netlify/functions/trigger-dr7-privilege', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ bookingId: extendingBooking.id, kind: 'noleggio' }),
        }).catch(() => { /* non-blocking */ })
      }

      // Auto-generate fattura for extension when paid
      if (extendData.extension_payment_status === 'paid' && additionalAmount > 0) {
        try {
          logger.log('[handleConfirmExtend] Generating extension fattura for €' + additionalAmount.toFixed(2))
          const invoiceRes = await authFetch('/.netlify/functions/generate-invoice-from-booking', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ bookingId: extendingBooking.id, includeIVA: true, extensionAmount: additionalAmount })
          })
          if (invoiceRes.ok) {
            logger.log('[handleConfirmExtend] ✅ Extension fattura generated and sent to SDI')
          } else {
            const errData = await invoiceRes.json()
            const errMsg = errData.message || errData.error || 'Errore sconosciuto'
            logger.warn('[handleConfirmExtend] ⚠️ Extension fattura failed:', errMsg)
            toast.error(`Fattura estensione non generata: ${errMsg}`, { duration: 8000 })
          }
        } catch (invoiceError) {
          console.error('[handleConfirmExtend] ⚠️ Failed to generate extension fattura:', invoiceError)
        }
      }

      // Generate Nexi Pay by Link for extension.
      // Defensive: 1) we DO know if the link generation succeeded; 2) we DO
      // check the WhatsApp send result; 3) on ANY failure (no phone, template
      // disabled, Green API offline, link gen error) we copy the link to the
      // clipboard and show a yellow warning so the admin sends it manually.
      if (extendData.extension_payment_status === 'nexi_pay_by_link' && additionalAmount > 0) {
        let nexiLink: string | null = null
        let waSent = false
        let waReason = ''
        try {
          let customerPhone = extendingBooking.customer_phone || extendingBooking.booking_details?.customer?.phone
          const custEmail = extendingBooking.customer_email || extendingBooking.booking_details?.customer?.email
          const custName = extendingBooking.customer_name || extendingBooking.booking_details?.customer?.fullName || 'Cliente'

          if (!customerPhone) {
            const custId = extendingBooking.booking_details?.customer?.customerId || extendingBooking.booking_details?.customer_id
            if (custId) {
              const { data: cust } = await supabase.from('customers_extended').select('telefono').eq('id', custId).maybeSingle()
              if (cust?.telefono) customerPhone = cust.telefono
            }
          }

          const expirationHours = parseInt(extendData.link_expiration_hours) || 1
          const linkRes = await authFetch('/.netlify/functions/nexi-pay-by-link', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              bookingId: extendingBooking.id,
              amount: additionalAmount,
              customerEmail: custEmail || '',
              customerName: custName,
              description: `Estensione noleggio — ${custName}`,
              expirationHours,
              paymentPurpose: 'extension',
            }),
          })
          const linkData = await linkRes.json().catch(() => ({}))

          if (linkRes.ok && linkData.paymentUrl) {
            nexiLink = linkData.paymentUrl
            // Persist the link on the booking BEFORE attempting WhatsApp, so
            // even if everything below fails the admin can still find it.
            await supabase.from('bookings').update({
              booking_details: {
                ...updatedBookingDetails,
                nexi_payment_link: linkData.paymentUrl,
                nexi_order_id: linkData.orderId,
              }
            }).eq('id', extendingBooking.id)

            if (customerPhone) {
              const bookingRef = extendingBooking.id.substring(0, 8).toUpperCase()
              try {
                const expiryLabel = `${expirationHours} ${expirationHours === 1 ? 'ora' : 'ore'}`
                // Pass every common name placeholder variant — admin's
                // template in Messaggi di Sistema Pro can use {nome},
                // {customer_name}, {cliente}, etc. Without aliasing, only
                // the variant that matches the template ever resolves and
                // the others get sent literally to the customer.
                const waRes = await fetch('/.netlify/functions/send-whatsapp-notification', {
                  method: 'POST',
                  headers: { 'Content-Type': 'application/json' },
                  body: JSON.stringify({
                    customPhone: customerPhone,
                    booking: {
                      id: extendingBooking.id,
                      service_type: extendingBooking.service_type || 'car_rental',
                    },
                    templateKey: 'payment_link_customer',
                    templateVars: {
                      '{nome}': custName,
                      '{customer_name}': custName,
                      '{cliente}': custName,
                      '{name}': custName,
                      '{booking_id}': bookingRef,
                      '{total}': additionalAmount.toFixed(2),
                      '{payment_link}': linkData.paymentUrl,
                      '{expiry}': expiryLabel,
                    }
                  })
                })
                const waJson = await waRes.json().catch(() => ({}))
                if (!waRes.ok) {
                  waReason = `server: ${waJson.message || waJson.error || waRes.status}`
                } else if (waJson.skipped) {
                  // send-whatsapp-notification returns 200 + skipped:true when
                  // template disabled, missing, or Green API not configured.
                  waReason = `template/Green API: ${waJson.reason || waJson.message || 'skipped'}`
                } else {
                  waSent = true
                }
              } catch (waErr: unknown) {
                waReason = waErr instanceof Error ? waErr.message : String(waErr)
              }
            } else {
              waReason = 'cliente senza numero di telefono'
            }
          } else {
            // Nexi link generation failed
            toast.error('Errore Pay by Link: ' + (linkData.error || 'Errore'))
          }
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        } catch (linkErr: any) {
          console.error('[handleConfirmExtend] Pay by Link error:', linkErr)
          toast.error('Errore Pay by Link: ' + linkErr.message)
        }

        // Final feedback. Three outcomes:
        //   1) link generated AND WhatsApp queued → success
        //   2) link generated, WhatsApp NOT delivered → warn + copy to clipboard
        //   3) link generation itself failed → already shown above (toast.error)
        if (nexiLink) {
          if (waSent) {
            toast.success(`Pay by Link estensione inviato via WhatsApp! €${additionalAmount.toFixed(2)}`)
          } else {
            // Copy link via DOM fallback (Safari blocks navigator.clipboard
            // after async fetch — exec falls back to a hidden textarea).
            try {
              const ta = document.createElement('textarea')
              ta.value = nexiLink
              ta.style.position = 'fixed'
              ta.style.opacity = '0'
              document.body.appendChild(ta)
              ta.select()
              document.execCommand('copy')
              document.body.removeChild(ta)
            } catch { /* ignore — link is on the booking anyway */ }
            toast(
              `Link generato MA WhatsApp non inviato (${waReason}). Link copiato negli appunti — invialo manualmente al cliente.`,
              { icon: '⚠️', duration: 9000, style: { background: '#78350f', color: '#fef3c7', maxWidth: '480px' } }
            )
          }
        }
      }

      // Close modal
      setShowExtendModal(false)
      setExtendingBooking(null)

      // Refresh data
      await loadData()

    } catch (error: unknown) {
      const _errMsg = error instanceof Error ? error.message : String(error)
      console.error('[handleConfirmExtend] Error:', error)
      alert('Errore: ' + (_errMsg || 'Errore sconosciuto'))
    } finally {
      setIsExtending(false)
    }
  }

  const [isSubmitting, setIsSubmitting] = useState(false)
  const submitLockRef = useRef(false)
  // Dettaglio del conflitto slot gia' accettato alla scelta del mezzo
  // (vedi onChange del select veicolo): al Salva non si richiede di nuovo.
  const slotAvvisoAccettatoRef = useRef<string | null>(null)
  // 23/12/2026 (direzione): ore in cui l'auto scelta e' gia' prenotata, per
  // segnarle nelle tendine di ritiro e riconsegna (come nel lavaggio). Stesso
  // motore del salvataggio (isVehicleAvailable, buffer compresi): un istante
  // e' occupato se cade dentro un'altra prenotazione della stessa auto.
  const autoOccupataAlle = (dateStr: string | undefined) => {
    const veicolo = formData.vehicle_id ? vehicles.find(v => v.id === formData.vehicle_id) : undefined
    if (!veicolo || !dateStr) return undefined
    const tutte = [...bookings, ...carWashBookings]
    const cache = new Map<string, boolean>()
    return (time: string) => {
      if (!cache.has(time)) {
        const r = isVehicleAvailable(veicolo, dateStr, dateStr, time, time, tutte, editingId || undefined)
        cache.set(time, !r.available)
      }
      return cache.get(time)!
    }
  }
  const [confirmBooking, setConfirmBooking] = useState(false)

  async function processBookingSubmission(skipValidation = false, overrideCustomerId?: string) {
    logger.log('[processBookingSubmission] 🚀 STARTING SUBMISSION PROCESS', { skipValidation, overrideCustomerId })

    // Re-entry guard PRIMA di qualsiasi side-effect (modali OTP, fetch DB,
    // WhatsApp send). isSubmitting e' async => doppio click rapido entra
    // due volte qui prima del re-render. Il ref e' sincrono => secondo
    // ingresso bail-out immediato senza spawnare alcun modal/sending.
    if (submitLockRef.current || isSubmitting) return
    submitLockRef.current = true

    // 2026-05-18: helper per abort quando si apre la modale OTP — salva
    // skipValidation/overrideCustomerId in pendingSubmitRef cosi' la
    // useEffect su overrideCodes ri-fira processBookingSubmission dopo
    // l'approvazione. Niente piu' "click OK → devo ri-cliccare Salva".
    const abortForOtp = () => {
      pendingSubmitRef.current = { skipValidation, overrideCustomerId }
      setIsSubmitting(false)
      submitLockRef.current = false
    }

    // ─── OTP gates (Salva-time) ─────────────────────────────────────────
    // Valutiamo TUTTI i gate insieme: se più condizioni richiedono
    // autorizzazione, la direzione riceve UNA sola email con TUTTE le
    // motivazioni reali. All'approvazione della prima limitation marchiamo
    // come autorizzati anche i codici aggiuntivi tripped (stesso overrideId).
    {
      type ComboTrip = { code: string; motivazione: string }
      const trips: ComboTrip[] = []

      // (a) Fuori orario standard (pickup e/o riconsegna)
      if (!hasOverride('out_of_office_hours')) {
        const pickupOff = formData.pickup_date && formData.pickup_time
          && !isInRentalHours(formData.pickup_date, formData.pickup_time, 'pickup')
        const returnOff = formData.return_date && formData.return_time
          && !isInRentalHours(formData.return_date, formData.return_time, 'return')
        if (pickupOff || returnOff) {
          const fmt = (m: number) => `${String(Math.floor(m/60)).padStart(2,'0')}:${String(m%60).padStart(2,'0')}`
          const describe = (date: string, time: string, kind: 'pickup' | 'return') => {
            const r = rentalHoursFor(date, kind)
            const hoursLabel = r ? r.map(([a, b]) => `${fmt(a)}-${fmt(b)}`).join(' / ') : 'Domenica chiusa'
            const verb = kind === 'pickup' ? 'Ritiro' : 'Riconsegna'
            return `${verb} alle ${time} fuori orario standard (orari: ${hoursLabel})`
          }
          const parts: string[] = []
          if (pickupOff) parts.push(describe(formData.pickup_date, formData.pickup_time, 'pickup'))
          if (returnOff) parts.push(describe(formData.return_date, formData.return_time, 'return'))
          trips.push({ code: 'out_of_office_hours', motivazione: `Fuori orario — ${parts.join(' · ')}` })
        }
      }

      // (b) Modifica prenotazione pagata/confermata
      let editDiffDetails: Array<{ label: string; value: string }> | null = null
      if (editingId && !hasOverride('paid_rental_modify')) {
        const original = bookings.find(b => b.id === editingId)
        if (original) {
          const PAID = ['paid', 'completed', 'succeeded']
          const CONFIRMED = ['confirmed', 'confermata', 'active', 'in_corso']
          const isPaid = PAID.includes((original.payment_status || '').toLowerCase())
          const isConfirmed = CONFIRMED.includes((original.status || '').toLowerCase())
          if (isPaid || isConfirmed) {
            const cust = customers.find(c => c.id === formData.customer_id)
            const customerNameForDiff = cust?.full_name
              || original.customer_name
              || original.booking_details?.customer?.fullName
              || original.booking_details?.customer?.name
              || '—'
            const before = editFormSnapshotRef.current || formData
            editDiffDetails = buildBookingEditDiff(before, formData, String(customerNameForDiff), original.id, vehicles)
            trips.push({
              code: 'paid_rental_modify',
              motivazione: 'Modifica di una prenotazione pagata o confermata',
            })
          }
        }
      }

      // (c) No Cauzione + Fascia B
      if (
        formData.deposit_status === 'no_cauzione'
        && customerTier?.tier === 'TIER_1'
        && !hasOverride('tier1_no_cauzione')
      ) {
        trips.push({
          code: 'tier1_no_cauzione',
          motivazione: 'No Cauzione richiesta per cliente Fascia B (età 21-25 o patente 3-4 anni)',
        })
      }

      // (d) No Cauzione + RCA only (richiede Kasko attiva)
      if (
        formData.deposit_status === 'no_cauzione'
        && isRcaInsurance(rentalConfig, formData.insurance_option)
        && !hasOverride('no_cauzione_rca_only')
      ) {
        trips.push({
          code: 'no_cauzione_rca_only',
          motivazione: 'No Cauzione abbinata a RCA: richiesta autorizzazione perché manca la Kasko',
        })
      }

      // (e) Driver bloccato (età <21, ≥70 o patente <3 anni)
      if (customerTier?.tier === 'BLOCKED' && !hasOverride('driver_blocked')) {
        trips.push({
          code: 'driver_blocked',
          motivazione: `Cliente non idoneo al noleggio: ${customerTier.reason || 'fascia bloccata'}`,
        })
      }

      // (f) 2026-07-20: CONFLITTO HANDOVER CROSS-VEICOLO. Se il ritiro/riconsegna
      //     di questa prenotazione cade entro il "gap tra veicoli diversi"
      //     (Centralina Pro > cross_vehicle_gap_minutes) da un ritiro/riconsegna
      //     di UN'ALTRA auto, lo staff non puo' gestire i due handover insieme.
      //     Richiesta utente: OTP (bypassabile) MA con ALERT WhatsApp allo staff
      //     SEMPRE, anche se l'OTP viene bypassato.
      {
        const gapMin = getCrossVehicleGapMinutes()
        const toDt = (d?: string | null, t?: string | null) => (d && t) ? new Date(`${d}T${t}`).getTime() : NaN
        const newPickup = toDt(formData.pickup_date, formData.pickup_time)
        const newReturn = toDt(formData.return_date, formData.return_time)
        const myVehId = String(formData.vehicle_id || '')
        let conflict: { otherLabel: string; myEvent: string; otherEvent: string } | null = null
        if (gapMin > 0 && myVehId) {
          for (const b of bookings) {
            if (!b || b.status === 'cancelled' || b.id === editingId) continue
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            if (String((b as any).vehicle_id || '') === myVehId) continue // stesso veicolo: altro buffer
            const bPickup = b.pickup_date ? new Date(b.pickup_date).getTime() : NaN
            const bReturn = b.dropoff_date ? new Date(b.dropoff_date).getTime() : NaN
            const myEvents: Array<[string, number]> = [['ritiro', newPickup], ['riconsegna', newReturn]]
            const obEvents: Array<[string, number]> = [['ritiro', bPickup], ['riconsegna', bReturn]]
            for (const [myName, myT] of myEvents) {
              if (!Number.isFinite(myT)) continue
              for (const [obName, obT] of obEvents) {
                if (!Number.isFinite(obT)) continue
                if (Math.abs(myT - obT) < gapMin * 60000) {
                  conflict = {
                    otherLabel: `${b.vehicle_name || b.vehicle_plate || 'altra auto'}${b.customer_name ? ` (${b.customer_name})` : ''}`,
                    myEvent: myName,
                    otherEvent: obName,
                  }
                  break
                }
              }
              if (conflict) break
            }
            if (conflict) break
          }
        }
        if (conflict) {
          const alertMsg = `⚠️ *Conflitto handover veicoli*\nLa ${conflict.myEvent} di questa prenotazione cade entro ${gapMin} min dalla ${conflict.otherEvent} di *${conflict.otherLabel}*.\nLo staff non puo' gestire due handover alla stessa ora — verificare gli orari.`
          // ALERT WhatsApp allo staff SEMPRE (anche se l'OTP viene bypassato).
          fetch('/.netlify/functions/send-whatsapp-notification', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ notifyAdmin: true, customMessage: alertMsg, skipHeader: true }),
          }).catch(() => { /* non-blocking */ })
          if (!hasOverride('cross_vehicle_gap')) {
            trips.push({
              code: 'cross_vehicle_gap',
              motivazione: `Handover a meno di ${gapMin} min da un'altra auto: ${conflict.myEvent} vs ${conflict.otherEvent} di ${conflict.otherLabel}`,
            })
          }
        }
      }

      // Filtro Gestione OTP: rimuoviamo dalla lista trips i codici che la
      // direzione ha disattivato in system_otp_overrides (is_required=false).
      // Per quei codici chiamiamo requestOverride: il hook auto-bypassa
      // (synthetic bypass id) senza aprire la modal e senza inviare email.
      // Risultato: disattivare un OTP nel tab Gestione OTP lo disattiva
      // davvero anche per i bookings.
      const filteredTrips: ComboTrip[] = []
      for (const t of trips) {
        if (!isOtpRequired(t.code)) {
          // Bypass silenzioso — il hook setta l'override in mappa.
          requestOverride(t.code, t.motivazione)
          continue
        }
        filteredTrips.push(t)
      }
      // Sostituiamo la lista così la modal mostra solo motivazioni
      // realmente attive.
      trips.length = 0
      trips.push(...filteredTrips)

      if (trips.length > 0) {
        // Snapshot del booking nell'email — la direzione vede chi/cosa/quando/quanto.
        const cust = customers.find(c => c.id === formData.customer_id)
        const newName = `${newCustomerData?.nome || ''} ${newCustomerData?.cognome || ''}`.trim()
        const customerName = newCustomerMode
          ? (newName || newCustomerData?.denominazione || '—')
          : (cust?.full_name || '—')
        const customerPhone = newCustomerMode
          ? (newCustomerData?.telefono || '—')
          : (cust?.phone || '—')
        const veh = vehicles.find(v => v.id === formData.vehicle_id)
        const vehLabel = veh ? `${veh.display_name}${veh.plate ? ` (${veh.plate})` : ''}` : '—'
        const fmtDate = (d: string, t: string) => {
          if (!d) return '—'
          const [y, mo, da] = d.split('-')
          return y && mo && da ? `${da}/${mo}/${y} ${t || ''}`.trim() : `${d} ${t || ''}`.trim()
        }
        const eur = (n: unknown) => {
          const num = typeof n === 'number' ? n : parseFloat(String(n ?? 0))
          return Number.isFinite(num)
            ? `€${num.toLocaleString('it-IT', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
            : '—'
        }
        const baseDetails: Array<{ label: string; value: string }> = [
          { label: 'Operazione', value: editingId ? 'Modifica prenotazione' : 'Nuova prenotazione' },
          { label: 'Cliente', value: customerName },
          { label: 'Telefono', value: customerPhone },
          { label: 'Veicolo', value: vehLabel },
          { label: 'Ritiro', value: fmtDate(formData.pickup_date, formData.pickup_time) },
          { label: 'Riconsegna', value: fmtDate(formData.return_date, formData.return_time) },
          { label: 'Luogo ritiro', value: formData.pickup_location || '—' },
          { label: 'Totale', value: eur(formData.total_amount) },
          { label: 'Cauzione', value: formData.deposit_status === 'no_cauzione' ? 'No Cauzione' : eur(formData.deposit) },
          { label: 'Pagamento', value: formData.payment_method || '—' },
        ]
        if (editingId) baseDetails.splice(1, 0, { label: 'Prenotazione', value: editingId.slice(0, 8) })

        // Payload strutturato — la direzione vede sezioni colorate:
        //   gate (rosso): motivazioni (perche' scatta l'OTP)
        //   customer (blu): nome, telefono
        //   diff (ambra): Prima→Dopo per ogni campo cambiato (solo se modifica)
        //   operation (categoria): veicolo, date, importi, pagamento
        //   meta (grigio): timestamp
        const motivazioni: Record<string, string> = {}
        if (trips.length === 1) {
          motivazioni['Motivo'] = trips[0].motivazione
        } else {
          trips.forEach((t, i) => { motivazioni[`Motivo ${i + 1}`] = t.motivazione })
        }
        // Trasforma editDiffDetails (array di {label, value}) in diff strutturato.
        // buildBookingEditDiff produce righe del tipo:
        //   { label: 'Data ritiro', value: '15/05/2026 10:00 → 16/05/2026 10:00' }
        // Splittiamo sul ' → ' per ottenere before/after; se non c'e' separatore
        // mettiamo tutto in `after` (caso edge).
        const diffStructured: Array<{ field: string; before: string; after: string }> = []
        if (editDiffDetails) {
          for (const row of editDiffDetails) {
            const v = String(row.value || '')
            const arrowIdx = v.indexOf(' → ')
            if (arrowIdx > -1) {
              diffStructured.push({ field: row.label, before: v.slice(0, arrowIdx).trim(), after: v.slice(arrowIdx + 3).trim() })
            } else {
              diffStructured.push({ field: row.label, before: '', after: v })
            }
          }
        }
        const finalDetails = {
          gate: motivazioni,
          customer: { Nome: customerName, Telefono: customerPhone },
          ...(diffStructured.length > 0 ? { diff: diffStructured } : {}),
          operation: {
            'Tipo operazione': editingId ? 'Modifica prenotazione' : 'Nuova prenotazione',
            ...(editingId ? { 'Riferimento': `DR7-${editingId.slice(0, 8).toUpperCase()}` } : {}),
            Veicolo: vehLabel,
            Ritiro: fmtDate(formData.pickup_date, formData.pickup_time),
            Riconsegna: fmtDate(formData.return_date, formData.return_time),
            'Luogo ritiro': formData.pickup_location || '—',
            Totale: eur(formData.total_amount),
            Cauzione: formData.deposit_status === 'no_cauzione' ? 'No Cauzione' : eur(formData.deposit),
            Pagamento: formData.payment_method || '—',
          },
          meta: {
            'Data richiesta': new Date().toLocaleString('it-IT', { timeZone: 'Europe/Rome', day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' }),
          },
        }
        void baseDetails // legacy var conservata ma non usata nel nuovo payload

        setOverrideDetails(finalDetails)

        const primary = trips[0]
        const extras = trips.slice(1).map(t => t.code)
        comboExtraCodesRef.current = extras
        comboMessageRef.current = trips.map(t => t.motivazione).join(' · ')

        const limitationMessage = trips.length === 1
          ? primary.motivazione
          : `${trips.length} condizioni richiedono autorizzazione`

        pendingSubmitRef.current = { skipValidation, overrideCustomerId }
        // Test bookings bypassano sempre l'OTP — operatori QA non devono
        // ricevere autorizzazioni direzionali per i veicoli di test.
        const selectedVeh = vehicles.find(v => v.id === formData.vehicle_id)
        const isTestRental = isTestVehicle(selectedVeh?.display_name || null, selectedVeh?.plate || null)
        // 2026-05-18: requestOverride ritorna true se bypassato (admin con
        // role:bypass-otp o test rental). In quel caso NON abortiamo: il
        // save continua subito, niente toast/alert/click extra. Direzione
        // decide CHI ha bypass via Operatori > Permessi & Ruoli (toggle
        // role:bypass-otp per operatore).
        // 2026-05-30: ripristinato il flusso OTP originale dopo che il
        // 36f35127 lo aveva rimosso globalmente. Direzione vuole mantenere
        // l'OTP per gli operatori NON in role:bypass-otp.
        const wasBypassed = requestOverride(
          primary.code,
          limitationMessage,
          {
            audit: primary.code === 'paid_rental_modify' ? `booking_edit_${editingId}` : undefined,
            bypass: isTestRental,
          },
        )
        if (!wasBypassed) {
          // pendingSubmitRef gia' settato sopra, l'auto-resume riprende
          // dopo l'approvazione OTP via useEffect su overrideCodes.
          submitLockRef.current = false
          return
        }
        // bypassed: prosegui col save
      }
    }

    // VALIDATION LOGIC
    if (!skipValidation) {
      let missing: string[] = []
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      let tempCustData: any = {}
      let targetCustomerId = ''

      if (newCustomerMode) {
        // Validate newCustomerData
        if (!newCustomerData.tipo_cliente) missing.push('tipo_cliente')

        if (newCustomerData.tipo_cliente === 'persona_fisica') {
          if (!newCustomerData.nome) missing.push('nome')
          if (!newCustomerData.cognome) missing.push('cognome')
          if (!newCustomerData.codice_fiscale) missing.push('codice_fiscale')
          if (!newCustomerData.data_nascita) missing.push('data_nascita')
          if (!newCustomerData.luogo_nascita) missing.push('luogo_nascita')
          if (!newCustomerData.indirizzo) missing.push('indirizzo')
          if (!newCustomerData.citta_residenza) missing.push('citta_residenza')
          if (!newCustomerData.patente) missing.push('patente')

          // ===== LIMITATION CHECKS: Driver tier (new customer) =====
          // Note: data_rilascio_patente not collected in new customer form,
          // so license_too_recent check runs after customer is saved to DB (existing customer path on retry)
          if (newCustomerData.data_nascita && customerTier?.tier === 'BLOCKED' && !hasOverride('driver_blocked')) {
            setOverrideDetails(buildOverrideDetailsBase([
              { label: 'Motivo richiesta', value: `Cliente non idoneo al noleggio: ${customerTier.reason || 'fascia bloccata'}` },
            ]))
            if (!requestOverride('driver_blocked', `Cliente non idoneo al noleggio: ${customerTier.reason}`)) {
              abortForOtp()
              return
            }
          }
          if (customerTier?.tier === 'TIER_1' && formData.deposit_status === 'no_cauzione' && !hasOverride('tier1_no_cauzione')) {
            setOverrideDetails(buildOverrideDetailsBase([
              { label: 'Motivo richiesta', value: 'No Cauzione richiesta per cliente Fascia B' },
            ]))
            if (!requestOverride('tier1_no_cauzione', 'No Cauzione non disponibile per clienti Fascia B (età 21-25 o patente 3-4 anni).')) {
              abortForOtp()
              return
            }
          }
          if (formData.deposit_status === 'no_cauzione' && isRcaInsurance(rentalConfig, formData.insurance_option) && !hasOverride('no_cauzione_rca_only')) {
            setOverrideDetails(buildOverrideDetailsBase([
              { label: 'Motivo richiesta', value: 'No Cauzione abbinata a RCA (Kasko mancante)' },
            ]))
            if (!requestOverride('no_cauzione_rca_only', 'No Cauzione richiede una Kasko attiva. Seleziona una Kasko prima di procedere.')) {
              abortForOtp()
              return
            }
          }
        } else if (newCustomerData.tipo_cliente === 'azienda') {
          // 2026-08-17: si chiedeva anche `citta`, ma nel form azienda quel
          // campo NON esiste (c'e' solo nella sezione PA): la validazione non
          // poteva mai essere soddisfatta e ogni nuovo cliente azienda restava
          // bloccato su "citta" mancante. L'indirizzo digitato qui e' la SEDE
          // LEGALE, un'unica stringa: e' l'unico dato di indirizzo che serve.
          if (!newCustomerData.denominazione) missing.push('denominazione')
          if (!newCustomerData.partita_iva) missing.push('partita_iva')
          if (!newCustomerData.indirizzo) missing.push('sede_legale')
        }

        // Common — WhatsApp è il canale primario, quindi richiediamo SOLO
        // il telefono. L'email rimane opzionale: contratto, fattura e
        // notifiche usano già il telefono come fallback (vedi
        // signature-init.ts che sintetizza un placeholder email quando
        // serve). Prima richiedevamo entrambi e gli admin venivano bloccati
        // su clienti azienda senza email anche se avevano il numero.
        if (!newCustomerData.telefono) missing.push('telefono')

        // CRITICAL FIX: Generate UUID for new customer to ensure modal has valid ID
        // This prevents "ID cliente mancante" error in MissingFieldsModal
        const newCustomerId = crypto.randomUUID()
        logger.log('[processBookingSubmission] Generated new customer ID:', newCustomerId)

        tempCustData = {
          ...newCustomerData,
          id: newCustomerId // Ensure ID is always present
        }
      } else {
        // Existing customer
        // If we have an override ID (from modal), use it. Otherwise verify formData.
        // L'autista e' SEMPRE aggiuntivo: serve comunque un cliente intestatario
        // (e' lui che firma il contratto). L'autista riceve solo l'avviso.
        const targetId = overrideCustomerId || formData.customer_id

        if (!targetId) {
          alert('Seleziona un cliente')
          submitLockRef.current = false
          return
        }

        targetCustomerId = targetId

        // Fetch fresh customer data - try multiple methods
        logger.log('[processBookingSubmission] Looking up customer:', targetCustomerId)

        // First, try to find in local customers array (includes customers from bookings)
        const localCustomer = customers.find(c => c.id === targetCustomerId)
        logger.log('[processBookingSubmission] Local customer found:', localCustomer?.full_name || 'NOT FOUND')

        // Then try database lookup
        logger.log('[processBookingSubmission] 🔍 Querying customers_extended for ID:', targetCustomerId)
        const queryResult = await supabase
          .from('customers_extended')
          .select('*')
          .eq('id', targetCustomerId)
          .limit(1)
        let customerData = queryResult.data
        const customerError = queryResult.error

        // Track if we found customer directly in DB
        let foundDirectlyInDB = customerData && customerData.length > 0
        logger.log('[processBookingSubmission] Direct DB lookup result:', {
          found: foundDirectlyInDB,
          dataLength: customerData?.length || 0,
          error: customerError?.message || 'none'
        })

        // If not found by ID, try by email from local customer
        if ((!customerData || customerData.length === 0) && localCustomer?.email) {
          logger.log('[processBookingSubmission] Trying lookup by email:', localCustomer.email)
          const { data: emailData } = await supabase
            .from('customers_extended')
            .select('*')
            .eq('email', localCustomer.email)
            .limit(1)
          if (emailData && emailData.length > 0) {
            customerData = emailData
            foundDirectlyInDB = true
            logger.log('[processBookingSubmission] ✅ Found by email:', emailData[0].id)
          }
        }

        // If not found by email, try by phone — MA solo se UNIVOCO (roadmap #19).
        // Piu' lead possono condividere lo stesso numero e restano SEPARATE: se il
        // numero identifica piu' clienti NON si sceglie a caso (si legava la
        // prenotazione/contratto alla lead sbagliata, caso Mario Ambu). In caso di
        // ambiguita' si usa l'identita' selezionata (localCustomer piu' sotto).
        if ((!customerData || customerData.length === 0) && localCustomer?.phone) {
          let normPhone = localCustomer.phone.replace(/[\s\-+()]/g, '')
          if (normPhone.startsWith('00')) normPhone = normPhone.substring(2)
          if (normPhone.length === 10) normPhone = '39' + normPhone
          logger.log('[processBookingSubmission] Trying lookup by phone (solo se univoco):', normPhone)
          const { data: phoneData } = await supabase
            .from('customers_extended')
            .select('*')
            .eq('telefono', normPhone)
          if (phoneData && phoneData.length === 1) {
            customerData = phoneData
            foundDirectlyInDB = true
            logger.log('[processBookingSubmission] ✅ Found by phone (univoco):', phoneData[0].id)
          } else if (phoneData && phoneData.length > 1) {
            logger.log(`[processBookingSubmission] ⚠️ Numero ${normPhone} condiviso da ${phoneData.length} lead: salto match per telefono (roadmap #19), uso il cliente selezionato`)
          }
        }

        if (customerError && customerError.code !== 'PGRST116') {
          console.error('[processBookingSubmission] Customer lookup error:', customerError)
          const errorMsg = customerError.message || JSON.stringify(customerError, null, 2)
          alert(
            `Errore nel caricamento del cliente:\n\n${errorMsg}\n\n` +
            `ID Cliente: ${targetCustomerId}\n\n` +
            'Riprova o contatta il supporto tecnico.'
          )
          submitLockRef.current = false
          return
        }

        let customer = customerData?.[0]

        // If still not found in DB but we have local data, use that with a warning
        if (!customer && localCustomer) {
          logger.log('[processBookingSubmission] ⚠️ Customer not in DB, using local data from autocomplete')
          customer = {
            id: localCustomer.id,
            full_name: localCustomer.full_name,
            email: localCustomer.email,
            telefono: localCustomer.phone,
            tipo_cliente: 'persona_fisica', // Default
            nome: localCustomer.full_name?.split(' ')[0] || '',
            cognome: localCustomer.full_name?.split(' ').slice(1).join(' ') || ''
          }
        }

        if (customer) {
          logger.log('[processBookingSubmission] ✅ Customer resolved:', {
            id: customer.id,
            nome: customer.nome,
            cognome: customer.cognome,
            full_name: customer.full_name,
            email: customer.email,
            foundDirectlyInDB
          })

          // CRITICAL FIX: Ensure customer ID is always present in tempCustData
          tempCustData = {
            ...customer,
            id: customer.id || targetCustomerId
          }

          // Validate only essential fields for booking creation
          // Contract/fattura generation will handle its own validation when needed
          const isAzienda = customer.tipo_cliente === 'azienda'

          if (isAzienda) {
            if (!customer.partita_iva && !customer.codice_fiscale) missing.push('partita_iva')
            if (!customer.denominazione && !customer.ragione_sociale) missing.push('denominazione')
          } else {
            if (!customer.nome) missing.push('nome')
            if (!customer.cognome) missing.push('cognome')

            // ===== LIMITATION CHECKS: License age & driver tier =====
            const patenteDate = customer.data_rilascio_patente || customer.metadata?.patente?.rilascio
            if (patenteDate) {
              const licYears = calculateLicenseYears(patenteDate)
              if (licYears < 3 && !hasOverride('license_too_recent')) {
                const patNum = customer.patente || customer.numero_patente || customer.metadata?.patente?.numero || '—'
                setOverrideDetails(buildOverrideDetailsBase([
                  { label: 'Motivo richiesta', value: 'Patente rilasciata da meno di 3 anni' },
                  { label: 'Numero patente', value: String(patNum) },
                  { label: 'Data rilascio patente', value: new Date(patenteDate).toLocaleDateString('it-IT') },
                  { label: 'Anni patente', value: `${licYears} anni` },
                ]))
                if (!requestOverride('license_too_recent', 'Patente rilasciata da meno di 3 anni. Il cliente non può noleggiare.')) {
                  abortForOtp()
                  return
                }
              }
            }
            if (customer.data_nascita && patenteDate) {
              const age = calculateAge(customer.data_nascita)
              const licYears = calculateLicenseYears(patenteDate)
              const tier = classifyDriverTier(age, licYears)
              if (tier.tier === 'BLOCKED' && !hasOverride('driver_blocked')) {
                setOverrideDetails(buildOverrideDetailsBase([
                  { label: 'Motivo richiesta', value: `Cliente non idoneo al noleggio: ${tier.reason}` },
                  { label: 'Eta cliente', value: `${age} anni` },
                  { label: 'Anni patente', value: `${licYears} anni` },
                ]))
                if (!requestOverride('driver_blocked', `Cliente non idoneo al noleggio: ${tier.reason}`)) {
                  abortForOtp()
                  return
                }
              }
              if (tier.tier === 'TIER_1' && formData.deposit_status === 'no_cauzione' && !hasOverride('tier1_no_cauzione')) {
                setOverrideDetails(buildOverrideDetailsBase([
                  { label: 'Motivo richiesta', value: 'No Cauzione richiesta per cliente Fascia B' },
                  { label: 'Eta cliente', value: `${age} anni` },
                  { label: 'Anni patente', value: `${licYears} anni` },
                ]))
                if (!requestOverride('tier1_no_cauzione', 'No Cauzione non disponibile per clienti Fascia B (età 21-25 o patente 3-4 anni).')) {
                  abortForOtp()
                  return
                }
              }
            }
            if (formData.deposit_status === 'no_cauzione' && isRcaInsurance(rentalConfig, formData.insurance_option) && !hasOverride('no_cauzione_rca_only')) {
              setOverrideDetails(buildOverrideDetailsBase([
                { label: 'Motivo richiesta', value: 'No Cauzione abbinata a RCA (Kasko mancante)' },
              ]))
              if (!requestOverride('no_cauzione_rca_only', 'No Cauzione richiede una Kasko attiva. Seleziona una Kasko prima di procedere.')) {
                abortForOtp()
                return
              }
            }
          }

          if (missing.length > 0) {
            logger.log('[processBookingSubmission] ⚠️ Missing fields for contract/fattura:', missing)
          } else {
            logger.log('[processBookingSubmission] ✅ All required fields present')
          }
        } else {
          // Customer not found in customers_extended, but exists in autocomplete (from bookings)
          // This means the customer was created via the website but never got a full profile
          console.error('[processBookingSubmission] Customer not found in customers_extended. ID:', targetCustomerId)

          // Try to get customer info from the autocomplete list
          const customerFromList = customers.find(c => c.id === targetCustomerId)

          if (customerFromList) {
            // Create a minimal customer record to trigger the missing data modal

            // ENSURE ID IS A VALID UUID
            // If the booking has a "temp" ID or non-UUID, we must generate a real UUID 
            // so the database accepts the insert into customers_extended (which requires UUID type)
            let safeId = targetCustomerId
            const uuidRegex = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
            if (!uuidRegex.test(safeId)) {
              logger.warn('[processBookingSubmission] Detected non-UUID ID:', safeId, 'Generating new valid UUID.')
              safeId = crypto.randomUUID()
            }

            tempCustData = {
              id: safeId,
              tipo_cliente: 'persona_fisica',
              nome: customerFromList.full_name.split(' ')[0] || '',
              cognome: customerFromList.full_name.split(' ').slice(1).join(' ') || '',
              email: customerFromList.email || '',
              telefono: customerFromList.phone || '',
              // CRITICAL FIX: Only treat as "New" if the ID was NOT a valid UUID.
              // If it IS a valid UUID, we assume the record exists (or should exist) and we want to UPDATE it, not create a duplicate.
              _isNew: !uuidRegex.test(targetCustomerId)
            }

            // Mark ALL required fields as missing since this is a new customer.
            // 2026-08-17: la lista era quella della PERSONA FISICA per tutti —
            // a un'azienda venivano chiesti nome, cognome, data e luogo di
            // nascita e l'indirizzo di residenza, dati che un'azienda non ha.
            // Ogni tipo chiede ora i propri.
            if (tempCustData.tipo_cliente === 'azienda') {
              missing = ['denominazione', 'partita_iva', 'sede_legale']
            } else if (tempCustData.tipo_cliente === 'pubblica_amministrazione') {
              missing = ['denominazione', 'codice_univoco', 'codice_fiscale', 'citta']
            } else {
              missing = ['nome', 'cognome', 'codice_fiscale', 'data_nascita', 'luogo_nascita', 'indirizzo', 'citta_residenza', 'patente']
            }
            // Email opzionale: WhatsApp è il canale primario di consegna
            // (contratto, fattura, notifiche). Richiediamo solo telefono.
            if (!tempCustData.telefono) missing.push('telefono')

            logger.log('[processBookingSubmission] Customer exists in bookings but not in customers_extended. Will create new profile with missing fields:', missing)
          } else {
            alert(
              'Cliente non trovato nel database.\n\n' +
              'Il cliente selezionato non esiste nel sistema.\n\n' +
              'Per favore, crea prima il profilo del cliente nella tab "Clienti".'
            )
            submitLockRef.current = false
            return
          }
        }
      }

      if (missing.length > 0) {
        logger.log('[processBookingSubmission] 🚨 Missing data detected! Opening NewClientModal for fields:', missing)

        // CRITICAL VALIDATION: Ensure tempCustData has a valid ID before opening modal
        if (!tempCustData || !tempCustData.id) {
          console.error('[processBookingSubmission] CRITICAL ERROR: tempCustData missing ID!', {
            tempCustData,
            targetCustomerId,
            newCustomerMode,
            formData_customer_id: formData.customer_id
          })

          alert(
            'ERRORE INTERNO: ID Cliente Mancante\n\n' +
            'Si è verificato un errore nel recupero dei dati del cliente.\n\n' +
            'Dettagli tecnici:\n' +
            `- Modalità nuovo cliente: ${newCustomerMode ? 'Sì' : 'No'}\n` +
            `- ID cliente selezionato: ${formData.customer_id || 'N/A'}\n` +
            `- ID target: ${targetCustomerId || 'N/A'}\n\n` +
            'Azioni suggerite:\n' +
            '1. Riprova a selezionare il cliente\n' +
            '2. Se il problema persiste, crea un nuovo cliente\n' +
            '3. Contatta il supporto tecnico se necessario'
          )
          setIsSubmitting(false)
          submitLockRef.current = false
          return
        }

        logger.log('[processBookingSubmission] ✅ Customer ID validated:', tempCustData.id)
        logger.log('[processBookingSubmission] 🛑 BLOCKING booking creation - opening NewClientModal for completion')

        // NEW LOGIC: Use NewClientModal
        // Pass the partial/missing data as initialData so the user can fill it
        setCustomerToEdit(tempCustData)
        setValidationContext('booking')
        setCurrentValidationBooking(null)
        setEditModalOpen(true) // Open NewClientModal

        setIsSubmitting(false) // CRITICAL: Reset submitting state to allow retry after modal
        submitLockRef.current = false
        return // STOP HERE - do not create booking until missing data is provided
      }
    }

    // DEFENSIVE CHECK: Ensure we don't proceed if validation triggered the modal
    // This prevents race conditions where state updates haven't propagated yet
    if (showMissingDataModal) {
      logger.log('[processBookingSubmission] ⚠️ Modal is open, aborting booking creation')
      setIsSubmitting(false)
      submitLockRef.current = false
      return
    }

    // ===== VALIDATION PASSED - PROCEEDING WITH BOOKING CREATION =====
    logger.log('[processBookingSubmission] ✅ All validation passed, proceeding with booking creation')
    logger.log('[processBookingSubmission] Customer ID:', formData.customer_id || 'new customer')

    // Call the original submit logic (embedded here or separate)

    // (Il re-entry guard sincrono e' gia' stato applicato in cima alla
    // funzione — qui ci limitiamo a marcare lo stato React "in submitting".)
    setIsSubmitting(true)
    try {
      // ===== VALIDATION: Check all required date/time fields are populated =====
      if (!formData.pickup_date || !formData.pickup_time || !formData.return_date || !formData.return_time) {
        const missingFields: string[] = []
        if (!formData.pickup_date) missingFields.push('Data Ritiro')
        if (!formData.pickup_time) missingFields.push('Ora Ritiro')
        if (!formData.return_date) missingFields.push('Data Riconsegna')
        if (!formData.return_time) missingFields.push('Ora Riconsegna')

        setTimeout(() => {
          alert(
            'CAMPI MANCANTI\n\n' +
            'I seguenti campi sono obbligatori:\n\n' +
            missingFields.map(f => `- ${f}`).join('\n') +
            '\n\nCompila tutti i campi richiesti prima di salvare la prenotazione.'
          )
        }, 100)
        setIsSubmitting(false)
        submitLockRef.current = false
        return
      }

      // ===== VALIDATION: Check pickup is not in the past (only for NEW bookings) =====
      if (!editingId) {
        const nowRome = new Date(new Date().toLocaleString('en-US', { timeZone: 'Europe/Rome' }))
        const pickupCheck = new Date(`${formData.pickup_date}T${formData.pickup_time}:00`)
        if (pickupCheck < nowRome && !hasOverride('pickup_in_past')) {
          // 05/10/2026 (direzione): popup rosso per tutti, anche con bypass OTP.
          const [aa, mm, gg] = formData.pickup_date.split('-')
          if (!(await confermaRitiroNelPassato(
            `Il ritiro e' impostato al ${gg}/${mm}/${aa} alle ${formData.pickup_time}, che e' gia' passato.\nOra attuale: ${nowRome.toLocaleString('it-IT', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' })}.\nControlla data e ora del ritiro.`
          ))) {
            setIsSubmitting(false)
            submitLockRef.current = false
            return
          }
          setOverrideDetails(buildOverrideDetailsBase([
            { label: 'Motivo richiesta', value: 'Data e ora di ritiro nel passato' },
            { label: 'Ora attuale (Roma)', value: nowRome.toLocaleString('it-IT', { timeZone: 'Europe/Rome' }) },
          ]))
          if (!requestOverride('pickup_in_past', 'La data e ora di ritiro è nel passato. Serve autorizzazione per procedere.')) {
            abortForOtp()
            return
          }
        }
      }

      // ===== PREVENDITA: ultimo verdetto del database prima di salvare =====
      // 04/11/2026: il trigger su bookings scala l'utilizzo se trova
      // booking_details.prevendita_cliente_id. Una prevendita che il database
      // non accetta (date, veicolo, utilizzi, scadenza) non si puo' attaccare:
      // la si toglie, il totale torna al prezzo pieno e l'operatore lo rivede
      // prima di salvare di nuovo. Nessun blocco: la prenotazione si salva
      // comunque, senza prevendita.
      if (!isAltroBusiness && prevenditaScelta) {
        let esitoPv: { ok: boolean; errore?: string | null }
        if (editingId && prevenditaScelta.id === prevenditaOriginaleIdRef.current && await prenotazioneGiaScalata(editingId)) {
          esitoPv = { ok: true }
        } else {
          esitoPv = await verificaPrevendita({
            prevenditaClienteId: prevenditaScelta.id,
            dataInizio: formData.pickup_date,
            dataFine: formData.return_date,
            vehicleId: formData.vehicle_id || null,
            veicoloNome: vehicles.find(v => v.id === formData.vehicle_id)?.display_name || null,
          })
        }
        if (!esitoPv.ok || prevenditaVerifica.ok !== true) {
          if (!esitoPv.ok) {
            toast.error(`Prevendita "${prevenditaScelta.nome}" non utilizzabile: ${esitoPv.errore || 'verifica non superata'}. L'ho tolta: controlla il totale e salva di nuovo.`, { duration: 9000 })
            togliPrevenditaDalForm()
          } else {
            // Verifica ok ma il totale non e' ancora stato ricalcolato con la prevendita.
            setPrevenditaVerifica({ ok: true, errore: null, giaScalata: false })
            toast('Prevendita verificata: controlla il totale aggiornato e salva di nuovo.', { duration: 6000 })
          }
          setIsSubmitting(false)
          submitLockRef.current = false
          pendingSubmitRef.current = null
          return
        }
      }

      // ===== VALIDATION: Credit Wallet — credito sufficiente =====
      // 15/09/2026 (direzione): salvando con metodo "Credit Wallet" l'importo
      // esce davvero dal wallet del cliente (trigger di database). Il Credit
      // Wallet NON puo' andare in negativo: se il saldo non basta la
      // prenotazione non si salva, punto. Qui non c'e' OTP di proposito — con
      // il toggle spento in Gestione OTP si auto-approverebbe in silenzio, ed
      // e' cosi' che era passata la prima prenotazione senza copertura.
      if (isCreditWallet(formData.payment_method)) {
        const dovutoWallet = importoDovutoWallet({
          metodo: formData.payment_method,
          statoPagamento: formData.payment_status,
          totaleEur: parseFloat(formData.total_amount || '0') || 0,
          acconoEur: parseFloat(formData.amount_paid || '0') || 0,
        })
        if (dovutoWallet > 0) {
          // Il saldo mostrato nel form puo' essere vecchio di qualche minuto:
          // prima di decidere lo si rilegge.
          const saldoAggiornato = await leggiSaldoWallet(formData.customer_id, serviceType, formData.vehicle_id)
          setSaldoWallet(saldoAggiornato)
          const residuoWallet = Math.round(((saldoAggiornato.saldo ?? 0) - dovutoWallet) * 100) / 100
          // 16/09/2026 (direzione): anche senza account (= nessun wallet,
          // credito zero) si blocca: prima passava come pagata senza prelievo.
          if (!saldoAggiornato.userId || residuoWallet < 0) {
            // 15/09/2026 (direzione): con credito insufficiente la prenotazione
            // NON si salva. Qui non c'e' OTP di proposito — un OTP con il toggle
            // spento in Gestione OTP si auto-approva in silenzio, ed e' esattamente
            // come e' passata la prima prenotazione senza copertura. Si sceglie un
            // altro metodo di pagamento.
            setWalletInsufficiente({ saldo: saldoAggiornato.saldo ?? 0, dovuto: dovutoWallet })
            setIsSubmitting(false)
            submitLockRef.current = false
            // Niente pendingSubmitRef: non c'e' niente da riprendere, la
            // prenotazione va salvata con un altro metodo di pagamento.
            pendingSubmitRef.current = null
            return
          }
        }

      }

      // 17/09/2026 (direzione): col Credit Wallet il prelievo lo autorizza il
      // cliente con il codice via email, qualunque sia lo stato pagamento.
      // Senza codice non si salva.
      if (isCreditWallet(formData.payment_method) && formData.customer_id) {
        const esitoWallet = await chiediAutorizzazioneWallet(formData.payment_method)
        if (esitoWallet === null) {
          setIsSubmitting(false)
          submitLockRef.current = false
          return
        }
      }

      // ===== VALIDATION: Check dates are valid before parsing =====
      // Test parse the dates first to ensure they're valid
      const testPickupDate = new Date(`${formData.pickup_date}T${formData.pickup_time}:00`)
      const testReturnDate = new Date(`${formData.return_date}T${formData.return_time}:00`)

      if (isNaN(testPickupDate.getTime()) || isNaN(testReturnDate.getTime())) {
        setTimeout(() => {
          alert(
            'DATE NON VALIDE\n\n' +
            'Le date inserite non sono valide.\n\n' +
            `Data Ritiro: ${formData.pickup_date} ${formData.pickup_time}\n` +
            `Data Riconsegna: ${formData.return_date} ${formData.return_time}\n\n` +
            'Verifica che le date siano nel formato corretto (YYYY-MM-DD) e che gli orari siano validi.'
          )
        }, 100)
        setIsSubmitting(false)
        submitLockRef.current = false
        return
      }

      // ===== VALIDATION: Check return date is after pickup date =====
      if (testReturnDate <= testPickupDate) {
        setTimeout(() => {
          alert(
            'DATE NON VALIDE\n\n' +
            'La data e ora di riconsegna devono essere successive al ritiro (la riconsegna in giornata e\' ammessa).\n\n' +
            `Ritiro: ${testPickupDate.toLocaleDateString('it-IT')} ${testPickupDate.toLocaleTimeString('it-IT', { hour: '2-digit', minute: '2-digit' })}\n` +
            `Riconsegna: ${testReturnDate.toLocaleDateString('it-IT')} ${testReturnDate.toLocaleTimeString('it-IT', { hour: '2-digit', minute: '2-digit' })}\n\n` +
            'Modifica le date e riprova.'
          )
        }, 100)
        setIsSubmitting(false)
        submitLockRef.current = false
        return
      }

      // ===== VALIDATION: Home Delivery fields =====
      // 2026-05-18: solo Città + Costo sono richiesti. Indirizzo completo
      // (via/CAP/provincia) e' opzionale — l'utente vuole poter mettere
      // solo "Cagliari" senza dover compilare l'indirizzo intero.
      // Solo per CONSEGNA A DOMICILIO (indirizzo libero) servono Città+Costo.
      // Per i luoghi nominati (aeroporti: Cagliari, Alghero, ...) i campi sono
      // auto-compilati dal dropdown (label + fee da LOCATIONS): NON richiedere
      // la città, altrimenti i ritiri/riconsegne in aeroporto diversi da
      // Cagliari (es. Alghero) venivano bloccati con "Città mancante" (2026-06-08).
      if (formData.delivery_enabled && formData.pickup_location === 'domicilio') {
        const deliveryMissing: string[] = []
        // Basta l'indirizzo OPPURE la città — non bloccare se l'operatore ha
        // compilato la via ma non il campo Città separato (2026-06-08).
        if (!formData.delivery_city.trim() && !formData.delivery_street.trim()) deliveryMissing.push('Indirizzo o Città (consegna)')
        if (!formData.delivery_fee || parseFloat(formData.delivery_fee) < 0) deliveryMissing.push('Costo consegna')
        // 2026-07-06 (direzione): niente blocco secco -> OTP direzionale.
        if (deliveryMissing.length > 0 && !hasOverride('delivery_fields_incomplete')) {
          if (!requestOverride('delivery_fields_incomplete',
              `Consegna a domicilio incompleta (${deliveryMissing.join(', ')}). Procedere richiede approvazione direzionale.`)) {
            abortForOtp()
            return
          }
        }
      }

      // ===== VALIDATION: Home Pickup fields =====
      // 2026-05-18: solo Città + Costo sono richiesti per ritiro a domicilio.
      // Come sopra: la città è richiesta SOLO per il ritiro a domicilio
      // (indirizzo libero). Per i luoghi nominati (aeroporti) è auto-compilata
      // dal dropdown, quindi non bloccare (bug Alghero 2026-06-08).
      if (formData.pickup_enabled && formData.dropoff_location === 'domicilio') {
        const pickupMissing: string[] = []
        // Basta l'indirizzo OPPURE la città (vedi nota consegna sopra).
        if (!formData.pickup_city.trim() && !formData.pickup_street.trim()) pickupMissing.push('Indirizzo o Città (ritiro)')
        if (!formData.pickup_fee || parseFloat(formData.pickup_fee) < 0) pickupMissing.push('Costo ritiro')
        // 2026-07-06 (direzione): niente blocco secco -> OTP direzionale.
        if (pickupMissing.length > 0 && !hasOverride('pickup_fields_incomplete')) {
          if (!requestOverride('pickup_fields_incomplete',
              `Ritiro a domicilio incompleto (${pickupMissing.join(', ')}). Procedere richiede approvazione direzionale.`)) {
            abortForOtp()
            return
          }
        }
      }

      // ===== VALIDATION: Cauzione Auto — targa must be looked up =====
      // BUG FIX 2026-05-15: se la direzione ha gia' approvato l'override
      // 'vehicle_year_too_old' (OTP confermato), saltiamo la validation
      // brand/year — l'admin ha esplicitamente autorizzato il veicolo a
      // procedere come cauzione anche se la lookup non ha popolato tutti
      // i campi. Senza questo gate, il save bouncava sempre nonostante
      // l'OTP corretto.
      // 2026-07-06 (direzione): NIENTE blocco secco. Se la Cauzione Auto non e'
      // verificata (targa mancante o lookup non riuscita — es. API verifica
      // targa 401/non disponibile) NON si blocca: si chiede OTP direzionale e,
      // approvata, il save riparte e prosegue. Solo OTP puo' fermare il flusso.
      if (formData.cauzione_auto
          && !hasOverride('vehicle_year_too_old')
          && !hasOverride('cauzione_auto_unverified')) {
        const cauzioneMissing: string[] = []
        if (!formData.cauzione_targa || formData.cauzione_targa.length < 5) {
          cauzioneMissing.push('targa non inserita')
        }
        if (!formData.cauzione_targa_brand) {
          cauzioneMissing.push('veicolo non verificato (Cerca)')
        }
        if (cauzioneMissing.length > 0) {
          // requestOverride: true = bypass/gia' approvato (prosegui subito),
          // false = popup OTP aperto (abortForOtp arma l'auto-resume dopo l'OK).
          if (!requestOverride('cauzione_auto_unverified',
              `Cauzione Auto non verificata (${cauzioneMissing.join(', ')}). Procedere richiede approvazione direzionale.`)) {
            abortForOtp()
            return
          }
        }
      }

      // ===== AVAILABILITY ENGINE VALIDATION =====
      // Blocks same-car 75-min buffer AND the 15-min cross-vehicle handover gap.
      // Admin can override both via director OTP (slot_unavailable).
      // 2026-05-28: rimosso il bypass su `!showAllVehicles`. Anche quando
      // l'operatore spunta "Mostra tutti i veicoli" e seleziona un'auto
      // gia' prenotata, il check parte: requestOverride apre la modale OTP
      // per chi non ha role:bypass-otp (direzione decide), e auto-bypassa
      // per i ruoli autorizzati. Cosi' l'operatore non viene mai bloccato
      // in modo opaco — o passa via OTP o via bypass, mai un hard-block.
      if (formData.vehicle_id && !editingId) {
        const selectedVehicle = vehicles.find(v => v.id === formData.vehicle_id)

        if (selectedVehicle) {
          const allBookingsForCheck = [...bookings, ...carWashBookings]

          logger.log('[AVAILABILITY DEBUG] Checking for new booking, vehicle:', selectedVehicle.display_name)

          const availabilityResult = isVehicleAvailable(
            selectedVehicle,
            formData.pickup_date,
            formData.return_date,
            formData.pickup_time,
            formData.return_time,
            allBookingsForCheck,
            undefined
          )

          if (!availabilityResult.available && !hasOverride('slot_unavailable')) {
            // Stesso conflitto gia' accettato alla scelta del mezzo: niente
            // secondo popup. Se date/ore sono cambiate il dettaglio e' diverso
            // e l'avviso riparte.
            const dettaglioSlot = availabilityResult.reason || 'Slot non disponibile'
            if (slotAvvisoAccettatoRef.current !== dettaglioSlot && !(await confermaSlotOccupato(dettaglioSlot))) {
              setIsSubmitting(false)
              submitLockRef.current = false
              return
            }
            setOverrideDetails(buildOverrideDetailsBase([
              { label: 'Motivo richiesta', value: 'Slot non disponibile / conflitto disponibilita' },
              { label: 'Dettaglio conflitto', value: availabilityResult.reason || 'Slot non disponibile' },
            ]))
            // 2026-05-30: regola definitiva sui conflitti di disponibilita'.
            //  - Checkbox "Mostra tutte le disponibilità (ignora il calendario)"
            //    spuntata = bypass esplicito ("so cosa sto facendo"),
            //    nessun OTP. Solo gli operatori che vedono la checkbox
            //    (admin Reservations) possono attivare questo bypass.
            //  - Checkbox NON spuntata = OTP standard (modale direzione)
            //    per chi non ha role:bypass-otp.
            const wasBypassed = requestOverride(
              'slot_unavailable',
              availabilityResult.reason || 'Slot non disponibile',
              showAllVehicles
                ? { audit: 'force_mode_show_all_vehicles', bypass: true }
                : undefined
            )
            if (!wasBypassed) {
              abortForOtp()
              return
            }
            // bypass: l'override e' gia' in overrideMap, proseguiamo col save
          }

          logger.log('✅ Vehicle availability check passed')
        }
      } else if (editingId) {
        logger.log('✅ Skipping availability check for booking extension (editingId:', editingId, ')')
      }

      // ===== SCHEDULING RULES VALIDATION =====
      // Enforce non-negotiable scheduling rules for DEPARTURE (pickup) and RETURN (dropoff)
      // SKIP this check when EDITING an existing booking - admin is extending/modifying their own booking
      const vehicle = vehicles.find(v => v.id === formData.vehicle_id)

      if (vehicle && !editingId) {
        logger.log('🔍 Validating scheduling rules for NEW rental booking...')
        logger.log(`  Vehicle: ${vehicle.display_name}`)
        logger.log(`  Pickup (DEPARTURE): ${testPickupDate.toISOString()}`)
        logger.log(`  Dropoff (RETURN): ${testReturnDate.toISOString()}`)

        const schedulingValidation = await validateRentalBooking(
          testPickupDate,
          testReturnDate,
          vehicle.id,
          vehicle.display_name,
          vehicle.plate || vehicle.targa || undefined,
          undefined
        )

        if (!schedulingValidation.isValid) {
          logger.warn('⚠️ Scheduling validation warning:', schedulingValidation.errors)
        }

        logger.log('✅ Scheduling validation passed')
      } else if (editingId) {
        logger.log('✅ Skipping scheduling validation for booking extension (editingId:', editingId, ')')
      }

      // Check for existing bookings on the same vehicle and dates (only for new bookings, not edits)
      if (!editingId) {
        const pickupDateTime = new Date(`${formData.pickup_date}T${formData.pickup_time}:00`)
        const returnDateTime = new Date(`${formData.return_date}T${formData.return_time}:00`)

        // Buffer pre-pickup carwash (Centralina Pro > Automazioni, default 90).
        const BUFFER_MINUTES = getPrePickupCarwashBufferMinutes()
        const pickupWithBuffer = new Date(pickupDateTime.getTime() - BUFFER_MINUTES * 60 * 1000)

        // First, check if the vehicle is currently in the car wash
        const carWashPlate = vehicle?.plate || vehicle?.targa || ''
        let carWashQuery = supabase
          .from('bookings')
          .select('id, service_type, service_name, vehicle_name, appointment_date, appointment_time, pickup_date, dropoff_date')
          .eq('service_type', 'car_wash')
          .neq('status', 'cancelled')
          .or(`and(pickup_date.lte.${pickupDateTime.toISOString()},dropoff_date.gte.${pickupDateTime.toISOString()})`)
        if (carWashPlate) {
          carWashQuery = carWashQuery.eq('vehicle_plate', carWashPlate)
        } else if (vehicle?.id) {
          carWashQuery = carWashQuery.eq('vehicle_id', vehicle.id)
        }
        const { data: carWashBookings, error: carWashError } = await carWashQuery

        if (!carWashError && carWashBookings && carWashBookings.length > 0) {
          // Check if any car wash booking overlaps with the pickup time
          for (const carWash of carWashBookings) {
            const carWashStart = new Date(carWash.pickup_date || carWash.appointment_date)
            const carWashEnd = new Date(carWash.dropoff_date || carWash.appointment_date)

            // If car wash hasn't ended yet, calculate end time (45 minutes from start)
            if (carWashEnd.getTime() === carWashStart.getTime()) {
              carWashEnd.setMinutes(carWashEnd.getMinutes() + 45)
            }

            // Check if pickup time conflicts with car wash
            if (pickupDateTime >= carWashStart && pickupDateTime < carWashEnd) {
              logger.log('⚠️ Car wash conflict detected, proceeding anyway')
            }
          }
        }

        // Check for overlapping bookings AND bookings that violate the 1h30 buffer
        let query = supabase
          .from('bookings')
          .select('id, customer_name, vehicle_name, vehicle_plate, pickup_date, dropoff_date, status, service_type')
          .neq('status', 'cancelled')
          .neq('service_type', 'car_wash') // Exclude car wash bookings from rental conflicts
          .or(`and(pickup_date.lte.${returnDateTime.toISOString()},dropoff_date.gte.${pickupWithBuffer.toISOString()})`)

        if (vehicle?.plate || vehicle?.targa) {
          query = query.eq('vehicle_plate', vehicle.plate || vehicle.targa)
        } else if (vehicle?.id) {
          query = query.eq('vehicle_id', vehicle.id)
        }

        const { data: existingBookings, error: checkError } = await query

        if (checkError) {
          console.error('Error checking existing bookings:', checkError)
        }

        if (existingBookings && existingBookings.length > 0) {
          // Sort by dropoff_date to find the most relevant conflict
          const sortedBookings = existingBookings.sort((a, b) =>
            new Date(b.dropoff_date).getTime() - new Date(a.dropoff_date).getTime()
          )

          for (const conflictingBooking of sortedBookings) {
            const bookingId = conflictingBooking.id.substring(0, 8).toUpperCase()
            const conflictReturn = new Date(conflictingBooking.dropoff_date)

            const isOverlap = pickupDateTime < conflictReturn && returnDateTime > new Date(conflictingBooking.pickup_date)
            const timeDiff = pickupDateTime.getTime() - conflictReturn.getTime()
            const isBufferViolation = timeDiff > 0 && (timeDiff / (1000 * 60)) < BUFFER_MINUTES

            if (isOverlap) {
              logger.log(`⚠️ Double booking conflict with DR7-${bookingId}, proceeding anyway`)
            } else if (isBufferViolation) {
              logger.log(`⚠️ Buffer violation with DR7-${bookingId}, proceeding anyway`)
            }
          }
        }
      }

      let customerId = overrideCustomerId || formData.customer_id || null
      let secondDriverId = formData.second_driver_id || null

      // If creating new second driver, create them in customers_extended table first
      // BUT FIRST check if an identical second driver already exists (prevent duplicates)
      if (formData.has_second_driver && newSecondDriverMode) {
        logger.log('[processBookingSubmission] Creating new customer for second driver...')
        try {
          // DEDUP CHECK for second driver: codice_fiscale, then email, then telefono (with phone normalization)
          let existingSecondDriver: { id: string } | null = null
          if (formData.second_driver_codice_fiscale?.trim()) {
            const { data } = await supabase
              .from('customers_extended')
              .select('id')
              .eq('codice_fiscale', formData.second_driver_codice_fiscale.trim())
              .maybeSingle()
            existingSecondDriver = data
          }
          if (!existingSecondDriver && formData.second_driver_email?.trim()) {
            const { data } = await supabase
              .from('customers_extended')
              .select('id')
              .eq('email', formData.second_driver_email.trim().toLowerCase())
              .maybeSingle()
            existingSecondDriver = data
          }
          // roadmap #19: NIENTE dedup del secondo guidatore per telefono (ne' per
          // nome). Come per l'intestatario, due persone possono condividere lo
          // stesso numero e restano lead separate: si deduplica SOLO su CF/email.
          // Prima un match per telefono riusava la lead sbagliata come 2° guidatore.

          if (existingSecondDriver) {
            secondDriverId = existingSecondDriver.id
            logger.log('✅ Existing second driver found (dedup), reusing ID:', existingSecondDriver.id)
          } else {
            const secondDriverData = {
              tipo_cliente: 'persona_fisica',
              nome: formData.second_driver_name,
              cognome: formData.second_driver_surname,
              codice_fiscale: formData.second_driver_codice_fiscale,
              sesso: formData.second_driver_sesso,
              indirizzo: formData.second_driver_indirizzo,
              codice_postale: formData.second_driver_cap,
              citta_residenza: formData.second_driver_citta,
              provincia_residenza: formData.second_driver_provincia,
              data_nascita: formData.second_driver_birth_date || null,
              luogo_nascita: formData.second_driver_birth_place || null,
              telefono: formData.second_driver_phone,
              email: formData.second_driver_email,
              patente: formData.second_driver_license_number,
              scadenza_patente: formData.second_driver_license_expiry || null,
              source: 'admin_second_driver',
              created_at: new Date().toISOString()
            }

            const { data: newSecondDriver, error: secondDriverError } = await supabase
              .from('customers_extended')
              .insert([secondDriverData])
              .select()
              .single()

            if (secondDriverError) {
              console.error('Failed to create second driver customer:', secondDriverError)
              throw new Error(`Errore creazione secondo guidatore: ${secondDriverError.message}`)
            }

            secondDriverId = newSecondDriver.id
            logger.log('✅ New second driver created:', newSecondDriver)
          }
        } catch (error) {
          console.error('Error creating second driver:', error)
          throw new Error('Errore creazione secondo guidatore: ' + (error as Error).message)
        }
      }

      // If creating new customer, create them in customers_extended table
      // BUT FIRST check if an identical customer already exists (prevent duplicates)
      // Skip entirely if overrideCustomerId is provided (customer already created by NewClientModal)
      if (newCustomerMode && !overrideCustomerId) {
        try {
          // DEDUP CHECK: Look for existing customer by type-specific unique field, then email, then telefono (with phone normalization)
          let existingCustomer: { id: string } | null = null

          if (newCustomerData.tipo_cliente === 'persona_fisica' && newCustomerData.codice_fiscale?.trim()) {
            const { data } = await supabase
              .from('customers_extended')
              .select('id')
              .eq('codice_fiscale', newCustomerData.codice_fiscale.trim())
              .maybeSingle()
            existingCustomer = data
          } else if (newCustomerData.tipo_cliente === 'azienda' && newCustomerData.partita_iva?.trim()) {
            const { data } = await supabase
              .from('customers_extended')
              .select('id')
              .eq('partita_iva', newCustomerData.partita_iva.trim())
              .maybeSingle()
            existingCustomer = data
          } else if (newCustomerData.tipo_cliente === 'pubblica_amministrazione' && newCustomerData.codice_univoco_pa?.trim()) {
            const { data } = await supabase
              .from('customers_extended')
              .select('id')
              .eq('codice_univoco', newCustomerData.codice_univoco_pa.trim())
              .maybeSingle()
            existingCustomer = data
          }

          if (!existingCustomer && newCustomerData.email?.trim()) {
            const { data } = await supabase
              .from('customers_extended')
              .select('id')
              .ilike('email', newCustomerData.email.trim())
              .maybeSingle()
            existingCustomer = data
          }
          // (roadmap 19) NIENTE dedup per telefono NE' per nome+cognome: due o piu'
          // lead possono condividere lo stesso numero o lo stesso nome (familiari,
          // omonimi, stesso contatto di riferimento) e restano lead SEPARATE e
          // distinte. Come in save-customer.ts, la deduplicazione avviene SOLO
          // sull'identita' fiscale (CF / P.IVA / codice univoco) o sull'email dello
          // stesso tipo_cliente. Prima qui si fondeva per telefono/nome e la
          // direzione otteneva una lead sola invece di due (verifica 29/07).

          if (existingCustomer) {
            // Customer already exists -- reuse their ID instead of creating a duplicate
            customerId = existingCustomer.id
            logger.log('✅ Existing customer found (dedup), reusing ID:', existingCustomer.id)
          } else {
            // No existing customer found -- create new one
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            const customerData: any = {
              tipo_cliente: newCustomerData.tipo_cliente,
              nazione: newCustomerData.nazione,
              email: newCustomerData.email || null,
              telefono: newCustomerData.telefono || null,
              // 2026-08-17: per l'azienda l'indirizzo digitato e' la SEDE
              // LEGALE e va scritto li'. Scriverlo in `indirizzo` (campo della
              // persona fisica) e' esattamente cio' che rompeva la fattura:
              // il generatore cerca sede_legale e non trovava nulla.
              ...(newCustomerData.tipo_cliente === 'azienda'
                ? { sede_legale: newCustomerData.indirizzo || null }
                : { indirizzo: newCustomerData.indirizzo || null }),
              source: 'admin',
              created_at: new Date().toISOString()
            }

            // Add type-specific fields
            if (newCustomerData.tipo_cliente === 'persona_fisica') {
              customerData.nome = newCustomerData.nome
              customerData.cognome = newCustomerData.cognome
              customerData.codice_fiscale = newCustomerData.codice_fiscale
              customerData.data_nascita = newCustomerData.data_nascita || null
              customerData.luogo_nascita = newCustomerData.luogo_nascita || null
              customerData.numero_civico = newCustomerData.numero_civico || null
              customerData.codice_postale = newCustomerData.codice_postale
              customerData.citta_residenza = newCustomerData.citta_residenza
              customerData.provincia_residenza = newCustomerData.provincia_residenza
              customerData.pec = newCustomerData.pec || null
              customerData.patente = newCustomerData.driver_license_number || null
            } else if (newCustomerData.tipo_cliente === 'azienda') {
              customerData.denominazione = newCustomerData.denominazione
              customerData.partita_iva = newCustomerData.partita_iva
              customerData.codice_destinatario = newCustomerData.codice_destinatario || null
              customerData.codice_fiscale = newCustomerData.codice_fiscale || null
              customerData.pec = newCustomerData.pec || null
            } else if (newCustomerData.tipo_cliente === 'pubblica_amministrazione') {
              customerData.codice_univoco = newCustomerData.codice_univoco_pa
              customerData.codice_fiscale = newCustomerData.codice_fiscale_pa
              customerData.ente_o_ufficio = newCustomerData.ente_o_ufficio
              customerData.citta = newCustomerData.citta
              customerData.pec = newCustomerData.pec || null
            }

            const { data: newCustomer, error: customerError } = await supabase
              .from('customers_extended')
              .insert([customerData])
              .select()
              .single()

            if (customerError) {
              console.error('Failed to create customer:', customerError)
              throw new Error(`Errore creazione cliente: ${customerError.message}`)
            }

            customerId = newCustomer.id
            logger.log('✅ New customer created in customers_extended table:', newCustomer)
          }
        } catch (error) {
          console.error('Error creating customer:', error)
          throw new Error('Errore creazione cliente: ' + (error as Error).message)
        }
      }

      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      let customerInfo: any = newCustomerMode && !overrideCustomerId ? {
        ...newCustomerData,
        id: customerId,
        full_name: newCustomerData.tipo_cliente === 'persona_fisica'
          ? `${newCustomerData.nome} ${newCustomerData.cognome}`
          : newCustomerData.tipo_cliente === 'azienda'
            ? newCustomerData.denominazione
            : newCustomerData.ente_o_ufficio,
        phone: newCustomerData.telefono
      } : null

      // If we didn't just create it in memory (or even if we did, but we want to be safe),
      // let's fetch the definitive record from DB if we have an ID
      if (!customerInfo && customerId) {
        const { data: dbCustomer } = await supabase
          .from('customers_extended')
          .select('*')
          .eq('id', customerId)
          .single()

        if (dbCustomer) {
          // Map DB fields to customerInfo shape expected below
          const fullName = dbCustomer.tipo_cliente === 'azienda'
            ? (dbCustomer.ragione_sociale || dbCustomer.denominazione)
            : dbCustomer.tipo_cliente === 'pubblica_amministrazione'
              ? (dbCustomer.ente_o_ufficio || dbCustomer.ragione_sociale)
              : `${dbCustomer.nome} ${dbCustomer.cognome}`

          customerInfo = {
            ...dbCustomer,
            full_name: fullName,
            phone: dbCustomer.telefono,
            email: dbCustomer.email
          }
        } else {
          // Fallback to local state if DB fetch fails (unlikely)
          const local = customers.find(c => c.id === customerId)
          if (local) customerInfo = local
        }
      }

      // Final Check
      if (!customerInfo) {
        customerInfo = customers.find(c => c.id === customerId)
      }

      // ===== VEHICLE CONSISTENCY VALIDATION =====
      // Ensure vehicle linkage is consistent and warn about any changes
      if (editingId) {
        // When editing, check if the vehicle has changed
        const { data: existingBooking } = await supabase
          .from('bookings')
          .select('vehicle_id, vehicle_plate, vehicle_name')
          .eq('id', editingId)
          .single()

        if (existingBooking && vehicle) {
          const vehicleChanged = existingBooking.vehicle_id !== vehicle.id
          const plateChanged = existingBooking.vehicle_plate !== vehicle.plate

          if (vehicleChanged) {
            logger.log(`Vehicle change: ${existingBooking.vehicle_name} -> ${vehicle.display_name}`)
          } else if (plateChanged && existingBooking.vehicle_plate) {
            logger.log(`✅ Plate change: ${existingBooking.vehicle_plate} -> ${vehicle.plate || 'N/A'}`)
          }
        }
      }

      // Validate that vehicle still exists and has consistent data
      if (vehicle) {
        logger.log('🔍 Vehicle consistency check:', {
          vehicle_id: vehicle.id,
          vehicle_plate: vehicle.plate,
          vehicle_name: vehicle.display_name,
          booking_mode: editingId ? 'edit' : 'create'
        })
      } else {
        console.error('❌ Vehicle not found for vehicle_id:', formData.vehicle_id)
        alert('Errore: Veicolo non trovato. Seleziona un veicolo valido.')
        setIsSubmitting(false)
        submitLockRef.current = false
        return
      }

      // ===== OTP GATE: Conferma Prenotazione (toggle in Gestione OTP) =====
      // Quando l'admin spunta "Conferma Prenotazione" e l'OTP per questa
      // azione e' attivo (system_otp_overrides.is_required=true) chiediamo
      // OTP della direzione. useLimitationOverride bypassa server-side se
      // il toggle e' OFF, quindi quando off questa chiamata non blocca nulla.
      // Test bookings (veicolo TEST*) bypassano sempre.
      const selectedVeh = vehicles.find(v => v.id === formData.vehicle_id)
      const isTestRental = isTestVehicle(selectedVeh?.display_name || null, selectedVeh?.plate || null)
      // 2026-05-30: ripristinato il gate "Conferma Prenotazione". Direzione
      // vuole l'OTP attivo per operatori senza role:bypass-otp.
      if (confirmBooking && !isTestRental && !hasOverride('prenotazione_noleggio_conferma')) {
        setOverrideDetails(buildOverrideDetailsBase([
          { label: 'Motivo richiesta', value: 'Conferma prenotazione noleggio richiede autorizzazione direzionale' },
        ]))
        if (!requestOverride('prenotazione_noleggio_conferma', 'Conferma prenotazione noleggio richiede autorizzazione direzionale')) {
          abortForOtp()
          return
        }
      }

      // Create or update vehicle rental booking in bookings table (for website availability blocking)
      // Note: vehicle is already declared above in scheduling validation block

      // Get location labels — use actual address for domicilio, not the dropdown placeholder.
      // 2026-06-08: rimuovi il suffisso " (+€XX.XX)" dei label dropdown (LOCATIONS)
      // dai testi che finiscono nel contratto/messaggio: il prezzo del luogo va
      // nel riepilogo/totale, non nel nome del luogo (e confondeva su totale 0).
      const stripFee = (s: string) => s.replace(/\s*\(\+\s*€[\d.,]+\)\s*$/, '').trim()
      const pickupLocationLabel = formData.pickup_location === 'domicilio'
        ? `${formData.delivery_street || ''}, ${formData.delivery_city || ''}${formData.delivery_zip ? ' ' + formData.delivery_zip : ''}${formData.delivery_province ? ' ' + formData.delivery_province : ''}`.trim().replace(/^,\s*/, '') || 'Consegna a domicilio'
        : stripFee(LOCATIONS.find(l => l.value === formData.pickup_location)?.label || formData.pickup_location)
      const dropoffLocationLabel = formData.dropoff_location === 'domicilio'
        ? `${formData.pickup_street || ''}, ${formData.pickup_city || ''}${formData.pickup_zip ? ' ' + formData.pickup_zip : ''}${formData.pickup_province ? ' ' + formData.pickup_province : ''}`.trim().replace(/^,\s*/, '') || 'Ritiro a domicilio'
        : stripFee(LOCATIONS.find(l => l.value === formData.dropoff_location)?.label || formData.dropoff_location)

      // SIMPLIFIED TIMEZONE HANDLING: Construct ISO strings directly
      // This ensures times entered in the admin panel are stored EXACTLY as entered
      // No complex timezone conversion needed - admin panel times are already in Europe/Rome

      // Helper function to get correct timezone offset for Europe/Rome (handles DST automatically)
      const getRomeOffset = (dateString: string): string => {
        // Use noon to avoid DST boundary issues
        const date = new Date(`${dateString}T12:00:00`)
        // Calculate offset by comparing UTC time with Rome local time
        const utcStr = date.toLocaleString('en-US', { timeZone: 'UTC' })
        const romeStr = date.toLocaleString('en-US', { timeZone: 'Europe/Rome' })
        const utcDate = new Date(utcStr)
        const romeDate = new Date(romeStr)
        const diffMinutes = Math.round((romeDate.getTime() - utcDate.getTime()) / 60000)
        const sign = diffMinutes >= 0 ? '+' : '-'
        const absMinutes = Math.abs(diffMinutes)
        const hours = String(Math.floor(absMinutes / 60)).padStart(2, '0')
        const mins = String(absMinutes % 60).padStart(2, '0')
        return `${sign}${hours}:${mins}`
      }

      // Get the correct timezone offset for the pickup date
      const pickupOffset = getRomeOffset(formData.pickup_date)
      const returnOffset = getRomeOffset(formData.return_date)

      // Construct ISO strings with explicit timezone offset
      const pickupDateTime = `${formData.pickup_date}T${formData.pickup_time}:00${pickupOffset}`
      const returnDateTime = `${formData.return_date}T${formData.return_time}:00${returnOffset}`

      // Create Date objects from ISO strings
      const pickupDate = new Date(pickupDateTime)
      const returnDate = new Date(returnDateTime)

      // Debug logging to verify correct conversion
      logger.log('[Admin Booking] Timezone conversion:', {
        pickup: {
          input: `${formData.pickup_date} ${formData.pickup_time}`,
          offset: pickupOffset,
          iso: pickupDateTime,
          utc: pickupDate.toISOString()
        },
        return: {
          input: `${formData.return_date} ${formData.return_time}`,
          offset: returnOffset,
          iso: returnDateTime,
          utc: returnDate.toISOString()
        }
      })

      // 17/09/2026: in modifica si riparte dalla prenotazione COM'E' ADESSO nel
      // database. Prima il booking_details veniva ricostruito da una lista
      // corta di chiavi prese dall'elenco (e se la prenotazione non era
      // nell'elenco caricato, da niente): tutto il resto spariva al primo
      // Salva. Se non si riesce a rileggerla non si salva.
      let bookingOriginale: Booking | null = null
      if (editingId) {
        const { data: rigaFresca } = await supabase
          .from('bookings')
          .select('*')
          .eq('id', editingId)
          .maybeSingle()
        bookingOriginale = (rigaFresca as Booking | null)
          || (editingBookingRef.current?.id === editingId ? editingBookingRef.current : null)
          || bookings.find(b => b.id === editingId)
          || null
        if (!bookingOriginale) {
          throw new Error('Impossibile rileggere la prenotazione dal database. Salvataggio annullato per non perdere i dati: riprova tra un attimo.')
        }
      }

      const bookingData = {
        user_id: customerId, // Store customer ID to link booking to customer for contract generation
        guest_name: customerInfo?.full_name || 'N/A', // Required for guest bookings
        guest_email: customerInfo?.email || null,
        guest_phone: customerInfo?.phone || null,
        // 2026-08-14 (roadmap #11): su un business dedicato la prenotazione
        // DEVE nascere col suo service_type, altrimenti finisce nell'elenco
        // del Noleggio Terra e sparisce da quello del Mare. Su Terra si
        // continua a NON scrivere il campo (resta NULL), com'e' sempre stato:
        // il filtro dell'elenco e' per esclusione, non per uguaglianza.
        ...(isAltroBusiness ? { service_type: serviceType } : {}),
        vehicle_type: isAltroBusiness
          ? (serviceType === 'boat_rental' ? 'boat' : serviceType === 'heli_rental' ? 'helicopter' : 'stay')
          : 'car',
        // 2026-08-24: su Mare/Aria/Soggiorni il mezzo viene da
        // `noleggio_catalog`, mentre `bookings.vehicle_id` riferisce
        // `vehicles` (la flotta auto). Scriverci l'id del catalogo e' una
        // chiave esterna che non esiste: la prenotazione non si salvava.
        // L'id del mezzo va in `booking_details.vehicle_id`, dove il
        // calendario e i report lo cercano gia'.
        vehicle_id: isAltroBusiness ? null : formData.vehicle_id, // CRITICAL: Store vehicle_id for availability filtering
        vehicle_name: vehicle?.display_name || 'N/A',
        vehicle_plate: vehicle?.plate || null,
        vehicle_image_url: null,
        pickup_date: pickupDate.toISOString(),
        dropoff_date: returnDate.toISOString(),
        pickup_location: pickupLocationLabel,
        dropoff_location: dropoffLocationLabel,
        // 2026-05-30 BUG FIX: NON ri-aggiungere consegna/ritiro qui. `total_amount`
        // È GIÀ il prezzo finale che l'admin vede come "Totale" e include già le fee
        // di consegna/ritiro (l'auto-calc le mette in extrasAtList → total_amount,
        // vedi ~riga 1515). Sommarle di nuovo qui le contava DUE volte: il prezzo
        // finale impostato dall'admin veniva gonfiato all'ultimo momento dalla
        // consegna a domicilio. price_total = esattamente il totale mostrato.
        // (delivery_fee/pickup_fee restano salvati a parte in booking_details
        // come dettaglio, non si sommano al totale.)
        price_total: Math.round(eurToCents(formData.total_amount)),
        km_overage_fee: parseFloat(formData.km_overage_fee) || 0,
        currency: formData.currency.toUpperCase(),
        // 2026-05-30 BUG FIX: persisti l'ACCONTO su una nuova prenotazione
        // Pay-by-Link 'partial'. Prima amount_paid non veniva salvato e lo stato
        // era forzato a 'unpaid', quindi quando il cliente pagava il link del
        // RESIDUO il callback topup partiva da 0 → restava "in attesa" perché il
        // residuo da solo non copriva il totale. Ora salviamo l'acconto.
        // 2026-08-03: in MODIFICA l'importo pagato del form e' la verita' e
        // finisce anche nella COLONNA. Prima si aggiornava solo
        // booking_details.amountPaid: lista e scheda (che leggono la colonna)
        // continuavano a mostrare il vecchio "Parziale €X" mentre il form ne
        // mostrava un altro. Su NUOVA prenotazione resta il comportamento
        // precedente (solo 'partial' valorizza, altrimenti default DB).
        // Credit Wallet + "Pagato" = il wallet paga l'intero totale, ed e'
        // quello che il database preleva. Senza scriverlo qui la prenotazione
        // risultava pagata con "Importo Pagato €0,00": due schermate che si
        // contraddicono, e i report che sommano l'incassato non lo vedevano.
        amount_paid: (isCreditWallet(formData.payment_method) && formData.payment_status === 'paid')
          ? Math.round(eurToCents(formData.total_amount))
          : editingId
            ? eurToCents(formData.amount_paid || '0')
            : (formData.payment_status === 'partial' ? eurToCents(formData.amount_paid || '0') : undefined),
        // Pay by Link bookings start as pending_payment/unpaid;
        // other payment methods start as confirmed/paid.
        // 2026-05-28: se l'admin ha spuntato "Conferma Prenotazione" il
        // booking va creato come 'confirmed' anche con Pay by Link, cosi'
        // il cron `cancel-unpaid-nexi-bookings` non lo prende in
        // considerazione (filtra per status='pending') e nel calendario
        // appare come confermato (rosso col nome cliente, non "Da Saldare").
        // payment_status resta 'unpaid' per far vedere "Da saldare" finche'
        // il cliente non paga il link. Allineato a CarWashBookingsTab.
        // 2026-06-12 FIX: la conferma deve valere ANCHE in modifica. Prima
        // (!editingId && confirmBooking) onorava il check SOLO in creazione:
        // confermando in EDIT, manually_confirmed=true finiva nei booking_details
        // ma lo status restava 'pending' → il cron cancel-unpaid-nexi-bookings
        // (filtra status='pending') la cancellava dopo 1h anche se confermata.
        // Ora: se conferma e' spuntata e lo status risulterebbe 'pending', si
        // porta a 'confirmed', SENZA declassare booking gia' active/completed.
        status: (() => {
          const base = (!editingId && isNexiPayByLink(formData.payment_method) && formData.payment_status !== 'paid')
            ? 'pending'
            : formData.status === 'pending_payment' ? 'pending' : (formData.status || 'confirmed')
          return (confirmBooking && base === 'pending') ? 'confirmed' : base
        })(),
        // 2026-05-30: NON forzare 'unpaid' quando l'admin ha registrato un
        // ACCONTO (partial). Solo le booking senza nulla pagato partono 'unpaid';
        // le 'partial' mantengono lo stato così l'acconto resta visibile e il
        // callback topup del link residuo lo somma correttamente.
        payment_status: (!editingId && isNexiPayByLink(formData.payment_method)
                          && formData.payment_status !== 'paid' && formData.payment_status !== 'partial')
          ? 'unpaid' : formData.payment_status,
        // 04/11/2026: totale zero da prevendita = metodo 'prevendita', come il
        // sito (mai 'discount_code': falserebbe i report).
        payment_method: (!isAltroBusiness && prevenditaScelta && eurToCents(formData.total_amount || '0') <= 0)
          ? 'prevendita'
          : formData.payment_method,
        customer_name: customerInfo?.full_name || 'N/A',
        customer_email: customerInfo?.email || null,
        customer_phone: customerInfo?.phone || null,
        booked_at: editingId ? undefined : new Date().toISOString(), // Don't update booked_at on edit
        booking_source: 'admin', // Mark as admin booking
        // payment_link_expires_at set after Nexi responds (via update)
        // Home Delivery & Pickup (top-level DB columns)
        delivery_enabled: formData.delivery_enabled,
        delivery_address: formData.delivery_enabled ? {
          street: formData.delivery_street,
          city: formData.delivery_city,
          zip: formData.delivery_zip,
          province: formData.delivery_province,
          notes: formData.delivery_notes
        } : null,
        delivery_fee: eurToCents(formData.delivery_fee || '0'),
        pickup_enabled: formData.pickup_enabled,
        pickup_address: formData.pickup_enabled ? {
          street: formData.pickup_street,
          city: formData.pickup_city,
          zip: formData.pickup_zip,
          province: formData.pickup_province,
          notes: formData.pickup_notes
        } : null,
        pickup_fee: eurToCents(formData.pickup_fee || '0'),
        booking_details: {
          // When editing, preserve metadata that the form doesn't manage
          // (extension history, contracts, deposit options, etc.)
          ...(editingId ? (() => {
            const bd = bookingOriginale?.booking_details
            // 2026-06-06: quando una modifica salda interamente la prenotazione
            // (payment_status = 'paid'), marca come 'paid' anche le estensioni
            // ancora 'pending'/'partial'/'nexi_pay_by_link' in extension_history.
            // Senza questo il totale risulta pagato ma la prenotazione resta in
            // "Da Saldare", perche' UnpaidBookingsTab segnala qualsiasi estensione
            // non saldata (caso Bartoli: €2500 incassati ma 2 estensioni pending).
            const isFullyPaidEdit = formData.payment_status === 'paid'
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            const settledExtensionHistory = (isFullyPaidEdit && Array.isArray(bd?.extension_history))
              ? bd!.extension_history.map((ext: any) => (
                  (ext?.payment_status === 'pending' || ext?.payment_status === 'partial' || ext?.payment_status === 'nexi_pay_by_link')
                    ? { ...ext, payment_status: 'paid', amount_paid: ext?.additional_amount ?? ext?.amount_paid, paid_at: new Date().toISOString() }
                    : ext
                ))
              : bd?.extension_history
            if (!bd) return {}
            // TUTTO il booking_details salvato, poi sopra i campi del form.
            // Le uniche chiavi tolte sono quelle che il form scrive solo se
            // accese (conferma manuale): spegnerle deve cancellarle davvero.
            // eslint-disable-next-line @typescript-eslint/no-unused-vars, @typescript-eslint/no-explicit-any
            const { manually_confirmed: _mc, manually_confirmed_at: _mca, ...restoBd } = bd as any
            return {
              ...(confirmBooking ? bd : restoBd),
              extension_history: settledExtensionHistory,
            }
          })() : {}),
          // 15/12/2026: con le rate il metodo e' "A rate"; qui resta come e' entrato l'acconto.
          ...(isARate(formData.payment_method) && metodoPrimaDelleRateRef.current && eurToCents(formData.amount_paid || '0') > 0
            ? { metodo_acconto: metodoPrimaDelleRateRef.current } : {}),
          // 17/09/2026: traccia dell'autorizzazione del cliente al prelievo wallet.
          ...(isCreditWallet(formData.payment_method) && autorizzazioneWalletRef.current
            && autorizzazioneWalletRef.current.customerId === formData.customer_id
            ? { wallet_autorizzazione_cliente: { override_id: autorizzazioneWalletRef.current.overrideId, importo: autorizzazioneWalletRef.current.importo, autorizzato_il: new Date().toISOString() } }
            : {}),
          // 04/11/2026: PREVENDITA. prevendita_cliente_id e' il campo che legge
          // il trigger trg_prevendita_scala_da_prenotazione per scalare
          // l'utilizzo (a prenotazione confermata o pagata). Stesse chiavi del sito.
          ...((!isAltroBusiness && prevenditaScelta)
            ? {
                prevendita_cliente_id: prevenditaScelta.id,
                prevendita_nome: prevenditaScelta.nome,
                prevendita_km_inclusi: prevenditaScelta.km_inclusi,
                prevendita_assicurazione: prevenditaScelta.assicurazione_inclusa || null,
                prevendita_copertura_eur: prevenditaCopertura > 0
                  ? prevenditaCopertura
                  : (bookingOriginale?.booking_details?.prevendita_cliente_id === prevenditaScelta.id
                      ? (bookingOriginale?.booking_details?.prevendita_copertura_eur ?? 0)
                      : 0),
              }
            : (editingId && prevenditaToccataRef.current && bookingOriginale?.booking_details?.prevendita_cliente_id)
              // Tolta dall'operatore: la prenotazione non e' piu' legata alla
              // prevendita. L'utilizzo gia' scalato NON torna da solo: lo
              // rimette la direzione da Prevendite Vendute (Ripristina utilizzo).
              ? { prevendita_cliente_id: null, prevendita_nome: null, prevendita_km_inclusi: null, prevendita_assicurazione: null, prevendita_copertura_eur: null }
              : {}),
          customer: {
            fullName: customerInfo?.full_name || '',
            email: customerInfo?.email || '',
            phone: customerInfo?.phone || '',
            id: customerId, // Primary field for customer resolution
            customerId: customerId // Backward compatibility
          },
          // 2026-08-24: su Mare/Aria/Soggiorni questo NON e' un duplicato ma
          // l'unico posto dove finisce l'id del mezzo: la colonna
          // bookings.vehicle_id riferisce la flotta auto e resta NULL.
          vehicle_id: formData.vehicle_id, // Also store in booking_details for backward compatibility
          pickupLocation: formData.pickup_location,
          dropoffLocation: formData.dropoff_location,
          amountPaid: eurToCents(formData.amount_paid), // Store amount paid in cents
          source: 'admin_manual',
          // Autisti assegnati (consegna/ritiro fuori sede). Se ce n'e' almeno
          // uno, la prenotazione e' confermata SENZA contratto.
          autisti_ritiro: autistiRitiro,
          autisti_riconsegna: autistiRiconsegna,
          // 2026-08-27: mirror del PRIMO autista sulle chiavi singole storiche.
          // Le leggono il detector allarmi "Consegna fuori sede senza autista"
          // (utils/alarmDetectors.ts) e la variabile {autista} lato server
          // (send-whatsapp-notification.ts): senza mirror, ogni prenotazione
          // nuova risulterebbe SENZA autista per l'allarme.
          autista_ritiro: autistiRitiro[0] || null,
          autista_riconsegna: autistiRiconsegna[0] || null,
          // Driver Tier
          // 23/09/2026: in modifica, se la fascia non si puo' ricalcolare
          // (scheda senza data di nascita o patente) resta quella salvata:
          // prima diventava null e il contratto perdeva la fascia.
          driver_tier: customerTier?.tier || (editingId ? bookingOriginale?.booking_details?.driver_tier : null) || null,
          driver_age: customerTier?.driverAge || (editingId ? bookingOriginale?.booking_details?.driver_age : null) || null,
          driver_license_years: customerTier?.licenseYears || (editingId ? bookingOriginale?.booking_details?.driver_license_years : null) || null,
          // Kasko & Deposit
          insuranceOption: formData.insurance_option,
          // Accordo valido solo per questa prenotazione (prezzo/franchigie).
          // Se nel frattempo si e' cambiata opzione, l'accordo non vale piu'.
          kasko_una_volta: modificaAttiva(formData.insurance_option, formData.kasko_una_volta)
            ? formData.kasko_una_volta
            : null,
          deposit: formData.deposit,
          deposit_status: formData.deposit_status,
          // 2026-05-18: persist depositOption + noDepositSurcharge for contract gen
          // and WhatsApp notifications. Previously these were only preserved from
          // existing bookings, so a fresh admin-created No Cauzione booking would
          // show €0 surcharge in the contract / pre-rental message even though the
          // amount was already added to total_amount.
          depositOption: formData.deposit_option_id
            || (formData.deposit_status === 'no_cauzione' ? 'no_deposit' : null),
          noDepositSurcharge: Math.round(
            (selectedDepositSurchargePerDay
              || (formData.deposit_status === 'no_cauzione' ? CFG_NO_CAUZIONE_PER_DAY : 0))
            * (revenueSuggestion?.rentalDays || 1) * 100
          ) / 100,
          no_cauzione_surcharge_per_day: selectedDepositSurchargePerDay
            || (formData.deposit_status === 'no_cauzione' ? CFG_NO_CAUZIONE_PER_DAY : 0),
          // 2026-05-27: Cauzione Veicoli opt-in persistito nel JSONB
          // booking_details. Stesso campo letto da PreventiviTab quando
          // converte un preventivo in booking.
          include_cauzione_veicoli: !!formData.include_cauzione_veicoli,
          // Km, carburante e territorio del contratto (solo flotta auto).
          ...(isAltroBusiness ? {} : {
            vedere_quadro_strumenti: formData.vedere_quadro_strumenti,
            km_consegna: formData.km_consegna.trim(),
            carburante_riconsegna: formData.carburante_riconsegna.trim(),
            // Si salva sempre il territorio che l'operatore vede: cambiare poi
            // il predefinito non tocca le prenotazioni gia' fatte.
            ...(formData.territorio?.tipo === '' ? {} : {
              territorio_consentito: formData.territorio && testoTerritorio(formData.territorio as Territorio).trim()
                ? formData.territorio
                : territorioPredefinito,
            }),
          }),
          // KM Limit
          km_limit: formData.unlimited_km ? 'Illimitati' : formData.km_limit,
          unlimited_km: formData.unlimited_km,
          // Prenotazioni nate sul sito: contratto e messaggi leggono anche
          // kmPackage. Va allineato ai km del form, altrimenti la modifica
          // dei km non arriverebbe mai sul contratto.
          ...((() => {
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            const pkg = (bookingOriginale?.booking_details as any)?.kmPackage
            if (!pkg || typeof pkg !== 'object') return {}
            if (formData.unlimited_km) {
              return { kmPackage: { ...pkg, type: 'unlimited', distance: 'unlimited', includedKm: Math.max(9999, Number(pkg.includedKm) || 0) } }
            }
            const km = parseInt(String(formData.km_limit), 10)
            if (!Number.isFinite(km) || km <= 0) {
              // Illimitati tolto senza scrivere i km: il pacchetto non deve
              // continuare a dire "illimitati".
              return { kmPackage: { ...pkg, type: 'included', distance: '', includedKm: 0 } }
            }
            return { kmPackage: { ...pkg, type: 'included', distance: `${km} km`, includedKm: km } }
          })()),
          // 2026-05-16: pacchetti KM CUMULATIVI (lista).
          // booking_details.km_packages = [] di tutti i pacchetti selezionati,
          // ciascuno con qty + totali. booking_details.km_package (singolo) =
          // backward-compat se solo 1 selezionato (altrimenti null).
          km_packages: (() => {
            if (formData.unlimited_km) return []
            const list = formData.km_packages || {}
            const v = vehicles.find(vv => vv.id === formData.vehicle_id)
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            const pkgsByCat = (rentalConfig as any)?.pacchetti_km as Record<string, Array<{ id: string; km: number; sconto_pct: number; price: number; label: string; is_quantity_buyable?: boolean; max_quantity?: number }>> | undefined
            const pkgs = resolvePacchetti(v?.category, pkgsByCat)
            const out: Array<{ id: string; label: string; km: number; sconto_pct: number; price: number; quantity: number; total_km: number; total_price: number }> = []
            // Pacchetti gia' comprati che la config attuale non riconosce piu':
            // restano come erano salvati invece di sparire.
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            const salvati: any[] = Array.isArray((bookingOriginale?.booking_details as any)?.km_packages)
              // eslint-disable-next-line @typescript-eslint/no-explicit-any
              ? (bookingOriginale!.booking_details as any).km_packages : []
            for (const vecchio of salvati) {
              if (vecchio?.id && (list[vecchio.id] || 0) > 0 && !pkgs.some(p => p.id === vecchio.id)) out.push(vecchio)
            }
            for (const found of pkgs) {
              const q = list[found.id] || 0
              if (q <= 0) continue
              const cap = found.is_quantity_buyable ? Math.max(1, Number(found.max_quantity) || 2) : 1
              const clamped = Math.max(0, Math.min(cap, q))
              if (clamped > 0) {
                out.push({
                  id: found.id, label: found.label, km: found.km, sconto_pct: found.sconto_pct,
                  price: found.price, quantity: clamped,
                  total_km: found.km * clamped, total_price: Math.round(found.price * clamped * 100) / 100,
                })
              }
            }
            return out
          })(),
          // Centralina Pro: prezzo per-veicolo-categoria + per-fascia.
          // getUnlimitedKmPriceRes(vehicle, tier) legge rental_config.unlimited_km[category][tier]
          // invece del fallback globale CFG_UNLIMITED_KM (che ignora la categoria).
          unlimited_km_price_per_day: formData.unlimited_km
            ? getUnlimitedKmPriceRes(vehicles.find(v => v.id === formData.vehicle_id), customerTier?.tier)
            : null,
          // Second driver
          second_driver_fee_per_day: formData.has_second_driver && customerTier?.tier
            ? (customerTier.tier === 'TIER_2' ? CFG_SECOND_DRIVER.TIER_2 : CFG_SECOND_DRIVER.TIER_1)
            : null,
          // 2026-05-29: Garanti / Fideiussori Solidali (max 3). Persistiti
          // nel JSONB booking_details cosi' il contratto fideiussione
          // PDF (Adobe Acrobat) puo' auto-fillarsi leggendo i field name
          // FROZEN. Salviamo solo card N se garante_count >= N — niente
          // entry vuote in DB.
          garante_count: formData.garante_count,
          guarantors: ([1, 2, 3] as const)
            .filter(n => formData.garante_count >= n)
            .map(n => ({
              index: n,
              [`garante_${n}_nome_cognome`]: formData[`garante_${n}_nome_cognome` as keyof typeof formData] || '',
              [`garante_${n}_codice_fiscale`]: formData[`garante_${n}_codice_fiscale` as keyof typeof formData] || '',
              [`garante_${n}_sesso`]: formData[`garante_${n}_sesso` as keyof typeof formData] || '',
              [`garante_${n}_indirizzo`]: formData[`garante_${n}_indirizzo` as keyof typeof formData] || '',
              [`garante_${n}_cap`]: formData[`garante_${n}_cap` as keyof typeof formData] || '',
              [`garante_${n}_citta`]: formData[`garante_${n}_citta` as keyof typeof formData] || '',
              [`garante_${n}_provincia`]: formData[`garante_${n}_provincia` as keyof typeof formData] || '',
              [`garante_${n}_data_nascita`]: formData[`garante_${n}_data_nascita` as keyof typeof formData] || '',
              [`garante_${n}_citta_nascita`]: formData[`garante_${n}_citta_nascita` as keyof typeof formData] || '',
              [`garante_${n}_provincia_nascita`]: formData[`garante_${n}_provincia_nascita` as keyof typeof formData] || '',
              [`garante_${n}_telefono`]: formData[`garante_${n}_telefono` as keyof typeof formData] || '',
              [`garante_${n}_email`]: formData[`garante_${n}_email` as keyof typeof formData] || '',
            })),
          // Experience Services & DR7 Flex
          experience_services: formData.experience_services,
          experience_cost: calculateExperienceCost(formData.experience_services, revenueSuggestion?.rentalDays || 1),
          dr7_flex: formData.dr7_flex,
          dr7_flex_price_per_day: formData.dr7_flex ? CFG_DR7_FLEX_PER_DAY : 0,
          // Cauzione Auto
          cauzione_auto: formData.cauzione_auto,
          cauzione_targa: formData.cauzione_auto ? formData.cauzione_targa : null,
          cauzione_veicolo: formData.cauzione_auto ? {
            targa: formData.cauzione_targa,
            brand: formData.cauzione_targa_brand,
            model: formData.cauzione_targa_model,
            telaio: formData.cauzione_telaio.trim(),
            year: formData.cauzione_targa_year,
          } : null,
          garante_veicolo: formData.cauzione_auto ? (() => {
            if (formData.cauzione_proprietario_tipo === 'guidatore') {
              // Duplicate from booking customer
              const cust = customers.find(c => c.id === formData.customer_id)
              return {
                tipo: 'guidatore',
                customer_id: formData.customer_id || null,
                nome: cust?.full_name?.split(' ').slice(0, -1).join(' ') || '',
                cognome: cust?.full_name?.split(' ').pop() || '',
              }
            }
            return {
              tipo: 'diverso',
              customer_id: formData.garante_customer_id || null,
              nome: formData.garante_nome,
              cognome: formData.garante_cognome,
              codice_fiscale: formData.garante_codice_fiscale,
              sesso: formData.garante_sesso,
              indirizzo: formData.garante_indirizzo,
              cap: formData.garante_cap,
              citta: formData.garante_citta,
              provincia: formData.garante_provincia,
              birth_date: formData.garante_birth_date,
              birth_place: formData.garante_birth_place,
              birth_provincia: formData.garante_birth_provincia,
              phone: formData.garante_phone,
              email: formData.garante_email,
            }
          })() : null,
          second_driver: formData.has_second_driver ? {
            customer_id: secondDriverId || null,
            name: formData.second_driver_name,
            surname: formData.second_driver_surname,
            codice_fiscale: formData.second_driver_codice_fiscale,
            sesso: formData.second_driver_sesso,
            indirizzo: formData.second_driver_indirizzo,
            cap: formData.second_driver_cap,
            citta: formData.second_driver_citta,
            provincia: formData.second_driver_provincia,
            birth_date: formData.second_driver_birth_date,
            birth_place: formData.second_driver_birth_place,
            birth_provincia: formData.second_driver_birth_provincia,
            phone: formData.second_driver_phone,
            email: formData.second_driver_email,
            license_type: formData.second_driver_license_type,
            license_number: formData.second_driver_license_number,
            license_issued_by: formData.second_driver_license_issued_by,
            license_issue_date: formData.second_driver_license_issue_date,
            license_expiry: formData.second_driver_license_expiry
          } : null,
          // Home Delivery & Pickup (backup in booking_details JSONB)
          delivery_enabled: formData.delivery_enabled,
          delivery_address: formData.delivery_enabled ? {
            street: formData.delivery_street,
            city: formData.delivery_city,
            zip: formData.delivery_zip,
            province: formData.delivery_province,
            notes: formData.delivery_notes
          } : null,
          delivery_fee: formData.delivery_fee || '0',
          pickup_enabled: formData.pickup_enabled,
          pickup_address: formData.pickup_enabled ? {
            street: formData.pickup_street,
            city: formData.pickup_city,
            zip: formData.pickup_zip,
            province: formData.pickup_province,
            notes: formData.pickup_notes
          } : null,
          pickup_fee: formData.pickup_fee || '0',
          notes: formData.notes || null,
          // Il campo avvisa che le note finiscono sul contratto (noteContratto).
          note_su_contratto: true,
          // Manually confirmed flag: prevents auto-cancel + shows red in calendar with customer name
          ...(confirmBooking ? {
            manually_confirmed: true,
            manually_confirmed_at: new Date().toISOString(),
          } : {}),
          // Revenue Management tracking
          ...(revenueSuggestion ? {
            revenue_suggested_price: revenueSuggestion.finalTotalEur,
            revenue_breakdown: revenueSuggestion.breakdown,
            revenue_daily_rate: revenueSuggestion.finalDailyRateEur,
            revenue_base_price: revenueSuggestion.selectedBaseRateEur,
            revenue_mode: revenueSuggestion.mode,
            revenue_base_source: revenueSuggestion.selectedBaseRateSource,
            operator_override: Math.abs(eurToCents(formData.total_amount || '0') - Math.round(revenueSuggestion.finalTotalEur * 100)) > 1
          } : {}),
          // Limitation override audit trail
          ...(getOverrideAuditSnapshot() ? {
            limitation_overrides: getOverrideAuditSnapshot()
          } : {})
        }
      }

      logger.log(editingId ? 'Updating rental booking' : 'Creating rental booking', 'with data:', bookingData)
      logger.log('💰 PRICE DEBUG: formData.total_amount =', JSON.stringify(formData.total_amount),
        '→ eurToCents =', eurToCents(formData.total_amount),
        '→ EUR =', (eurToCents(formData.total_amount) / 100).toFixed(2),
        '| price_total (with fees) =', bookingData.price_total,
        '→ EUR =', (bookingData.price_total / 100).toFixed(2))

      // 2026-06-04: force-override conflitto doppia prenotazione. Il trigger DB
      // prevent_overlapping_bookings rispetta booking_details.allow_double_booking
      // = true. Quando il salvataggio fallisce con CONFLICT_DOUBLE_BOOKING (codice
      // 23505) chiediamo conferma all'operatore e riproviamo una volta col flag.
      const isConflictError = (e: { code?: string; message?: string } | null | undefined) =>
        !!e && (e.code === '23505' || /CONFLICT_DOUBLE_BOOKING/i.test(e.message || ''))

      // 2026-08-25: su Mare/Aria/Soggiorni la prenotazione nasce col tipo di
      // mezzo ('boat' / 'helicopter' / 'stay'), ma il CHECK su
      // bookings.vehicle_type e' quello dei tempi del solo noleggio auto: il
      // DATABASE rifiuta la riga (23514) e la prenotazione non si salva.
      // La migrazione 20260825_bookings_vehicle_type_business.sql allarga il
      // vincolo, ma va eseguita a mano: finche' non e' passata si salva senza
      // quel campo (NULL e' sempre ammesso da un CHECK) invece di perdere la
      // prenotazione. Vedi la stessa regola sui preventivi per business.
      const isVehicleTypeCheckError = (e: { code?: string; message?: string; details?: string } | null | undefined) =>
        !!e && e.code === '23514' && /vehicle_type/i.test(`${e.message || ''} ${e.details || ''}`)
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const senzaVehicleType = (payload: any) => {
        const { vehicle_type: _scartato, ...resto } = payload
        return resto
      }
      let vehicleTypeRifiutato = false

      let insertedBooking
      if (editingId) {
        // Update existing booking - trigger will properly exclude current booking from conflict check
        // IMPORTANT: stamp updated_at on every save. The bookings table doesn't
        // have an auto-update trigger, so without this the column stays equal
        // to booked_at and we can't tell which bookings have been modified.
        let { data, error: bookingError } = await supabase
          .from('bookings')
          .update({ ...bookingData, updated_at: new Date().toISOString() })
          .eq('id', editingId)
          .select()
          .single()

        if (isConflictError(bookingError)) {
          // 2026-06-04: nessun popup di conferma. La direzione vuole salvare
          // SEMPRE anche in conflitto — riproviamo automaticamente col flag.
          const forcedData = {
            ...bookingData,
            booking_details: { ...(bookingData as any).booking_details, allow_double_booking: true },
            updated_at: new Date().toISOString(),
          }
          ;({ data, error: bookingError } = await supabase
            .from('bookings')
            .update(forcedData)
            .eq('id', editingId)
            .select()
            .single())
        }

        if (isVehicleTypeCheckError(bookingError)) {
          vehicleTypeRifiutato = true
          ;({ data, error: bookingError } = await supabase
            .from('bookings')
            .update({ ...senzaVehicleType(bookingData), updated_at: new Date().toISOString() })
            .eq('id', editingId)
            .select()
            .single())
        }

        if (bookingError) {
          console.error('Failed to update booking:', bookingError)
          console.error('Booking data that failed:', bookingData)
          // 2026-05-30: dump completo dell'errore per facilitare debug
          // quando la causa non e' ovvia dal solo .message (es. RLS,
          // trigger, FK violation). User ha riportato errori opachi
          // tipo "booked in the request window" senza contesto.
          // Credito Wallet insufficiente: il database ha rifiutato. Non e' un
          // guasto, e' la regola — all'operatore va la frase, non il dump.
          if (/Credito Wallet insufficiente/i.test(bookingError.message || '')) {
            throw new Error(bookingError.message)
          }
          const full = `${bookingError.message || ''}\n\nCodice: ${bookingError.code || 'N/D'}\nDettaglio: ${bookingError.details || 'N/D'}\nHint: ${bookingError.hint || 'N/D'}`
          throw new Error(`Errore aggiornamento prenotazione:\n${full}`)
        }
        insertedBooking = data
        logger.log('Booking updated successfully:', insertedBooking)
        if (vehicleTypeRifiutato) {
          toast('Prenotazione salvata, ma il database non accetta ancora il tipo di mezzo di questo business. Esegui la migrazione 20260825_bookings_vehicle_type_business.sql in Supabase.', { duration: 9000, icon: '!' })
        }

        // Audit diff: capture every field that actually changed between the
        // snapshot loaded into the form (editFormSnapshotRef) and the saved
        // payload (bookingData / insertedBooking). Without this the
        // edit_booking log was a post-edit snapshot only, so we couldn't tell
        // which admin changed which field. Particularly important after the
        // insurance dropdown bug — even though the form now ghosts the stored
        // value, the diff lets us spot any future silent regression.
        const beforeSnap = editFormSnapshotRef.current
        const diff: Record<string, { from: any; to: any }> = {}
        if (beforeSnap) {
          const trackedFields = [
            'pickup_date','pickup_time','return_date','return_time',
            'pickup_location','dropoff_location',
            'vehicle_id','vehicle_plate',
            'customer_id','customer_name','customer_email','customer_phone',
            'insurance_option','deposit','deposit_status','deposit_option_id',
            'km_limit','km_overage_fee','unlimited_km',
            'total_amount','amount_paid','payment_status','payment_method',
            'has_second_driver','dr7_flex',
            'notes','vehicle_name',
          ] as const
          for (const f of trackedFields) {
            const beforeVal = (beforeSnap as Record<string, any>)[f]
            const afterVal = (bookingData as Record<string, any>)[f]
            // Coerce both to JSON-equivalent strings for stable comparison.
            const a = beforeVal === undefined ? null : beforeVal
            const b = afterVal === undefined ? null : afterVal
            if (JSON.stringify(a) !== JSON.stringify(b)) {
              diff[f] = { from: a, to: b }
            }
          }
        }

        logAdminAction('edit_booking', 'booking', editingId, {
          ...buildBookingContext(insertedBooking),
          customer: insertedBooking?.customer_name || customerInfo?.full_name,
          // Include the diff in the log so we can answer "who changed what"
          // questions like Massimo Runchina's insurance going DR7 -> Base.
          ...(Object.keys(diff).length > 0 ? { changes: diff, changes_count: Object.keys(diff).length } : {}),
        })
      } else {
        // Create new booking - direct insert
        logger.log('Creating new booking...', showAllVehicles ? '(FORCE MODE)' : '')
        let { data, error: bookingError } = await supabase
          .from('bookings')
          .insert([bookingData])
          .select()
          .single()

        if (isConflictError(bookingError)) {
          // 2026-06-04: nessun popup di conferma. La direzione vuole creare
          // SEMPRE anche in conflitto — riproviamo automaticamente col flag.
          const forcedData = {
            ...bookingData,
            booking_details: { ...(bookingData as any).booking_details, allow_double_booking: true },
          }
          ;({ data, error: bookingError } = await supabase
            .from('bookings')
            .insert([forcedData])
            .select()
            .single())
        }

        if (isVehicleTypeCheckError(bookingError)) {
          vehicleTypeRifiutato = true
          ;({ data, error: bookingError } = await supabase
            .from('bookings')
            .insert([senzaVehicleType(bookingData)])
            .select()
            .single())
        }

        if (bookingError) {
          console.error('Failed to create booking:', bookingError)
          console.error('Booking data that failed:', bookingData)
          // 2026-05-30: dump completo dell'errore (vedi commento gemello sopra)
          // Credito Wallet insufficiente: il database ha rifiutato. Non e' un
          // guasto, e' la regola — all'operatore va la frase, non il dump.
          if (/Credito Wallet insufficiente/i.test(bookingError.message || '')) {
            throw new Error(bookingError.message)
          }
          const full = `${bookingError.message || ''}\n\nCodice: ${bookingError.code || 'N/D'}\nDettaglio: ${bookingError.details || 'N/D'}\nHint: ${bookingError.hint || 'N/D'}`
          throw new Error(`Errore creazione prenotazione:\n${full}`)
        }
        insertedBooking = data
        logger.log('Booking created successfully:', insertedBooking)
        if (vehicleTypeRifiutato) {
          toast('Prenotazione salvata, ma il database non accetta ancora il tipo di mezzo di questo business. Esegui la migrazione 20260825_bookings_vehicle_type_business.sql in Supabase.', { duration: 9000, icon: '!' })
        }
        logAdminAction('create_booking', 'booking', insertedBooking?.id, {
          ...buildBookingContext(insertedBooking),
          customer: insertedBooking?.customer_name || customerInfo?.full_name,
        })
      }

      // ── Pagamento a rate scelto in creazione (11/12/2026) ──────────────
      // Il piano e il suo contratto (Autorizzazione all'addebito automatico,
      // in firma con DR7 Trust) nascono ora che c'e' l'id. Il contratto di
      // noleggio resta quello normale. Non blocca il salvataggio.
      // 11/12/2026: anche in MODIFICA. Prima il piano compilato nel riquadro
      // nasceva solo col tasto "Crea X rate": col Salva non partiva nulla.
      const idPerRate = editingId || insertedBooking?.id
      const pianoNuovo = !!bozzaRateRef.current
      let venditaNuova = false
      if (idPerRate && bozzaRateRef.current) {
        const bozzaRate = bozzaRateRef.current
        bozzaRateRef.current = null
        try {
          let numeroDa = 0
          if (editingId) {
            // Le rate vecchie (annullate o pagate) restano: i numeri continuano.
            const { data: vecchie } = await supabase.from('booking_rate').select('numero').eq('booking_id', editingId)
            numeroDa = (vecchie || []).reduce((m: number, r: { numero: number }) => Math.max(m, r.numero || 0), 0)
          }
          const esito = await creaPianoRate(idPerRate, bozzaRate, numeroDa)
          venditaNuova = esito.vendita
          toast.success(`Piano di ${esito.nRate} rate creato${esito.pratica ? ` — pratica n. ${esito.pratica}` : ''}${esito.firmaInviata ? ': contratto delle rate inviato in firma' : ''}${esito.linkCartaInviato ? ', link per la carta inviato' : ''}`, { duration: 6000 })
          if (esito.avviso) toast.error(esito.avviso, { duration: 9000 })
          void caricaPianiRate()
        } catch (e) {
          toast.error('Prenotazione salvata, ma il piano a rate non e\' stato creato: ' + ((e as Error).message || '') + '. Crealo dalla modifica della prenotazione.', { duration: 10000 })
        }
      }

      // ── Credit Wallet: conferma di cosa e' uscito davvero ──────────────
      // L'addebito lo ha gia' fatto il database insieme al salvataggio
      // (trigger trg_dr7_wallet_sync_prenotazione): qui si rilegge il registro
      // dei movimenti per dirlo all'operatore con l'importo reale, non con
      // quello che la schermata si aspettava. Non blocca nulla: la
      // prenotazione e' salvata comunque.
      if (isCreditWallet(formData.payment_method) && insertedBooking?.id) {
        try {
          const movimento = await leggiMovimentoWallet(insertedBooking.id)
          // 17/09/2026: `movimento.saldo` e' il solo saldo LIBERO (balance_after
          // del registro). Con credito vincolato il messaggio diceva "Saldo del
          // cliente: € 0,00" a chi aveva ancora 171 EUR. Si mostra il totale
          // spendibile, libero + vincolato, come nel modulo.
          if (movimento.addebitato !== 0) {
            const saldoDopo = await leggiSaldoWallet(formData.customer_id, serviceType, formData.vehicle_id)
            setSaldoWallet(saldoDopo)
            const saldoTot = saldoDopo.saldo ?? movimento.saldo ?? 0
            const dettaglio = saldoDopo.vincolato > 0
              ? ` (${formattaEuro(saldoDopo.saldoLibero)} libero + ${formattaEuro(saldoDopo.vincolato)} vincolato)`
              : ''
            toast.success(
              movimento.addebitato > 0
                ? `Credit Wallet: addebitati ${formattaEuro(movimento.addebitato)}. Saldo del cliente: ${formattaEuro(saldoTot)}${dettaglio}.`
                : `Credit Wallet: restituiti ${formattaEuro(Math.abs(movimento.addebitato))}. Saldo del cliente: ${formattaEuro(saldoTot)}${dettaglio}.`,
              { duration: 6000 },
            )
          } else if (['paid', 'succeeded', 'completed', 'partial'].includes((formData.payment_status || '').toLowerCase())) {
            // Nessun movimento a registro. Due cause diverse, e dirne una per
            // l'altra manda l'operatore a cercare un problema che non c'e':
            // sui VEICOLI DI PROVA il denaro non si muove mai, per scelta.
            const targaProva = (vehicle?.plate || '').toUpperCase().startsWith('TEST')
              || (vehicle?.display_name || '').trim().toLowerCase() === 'test'
            if (targaProva) {
              toast('Veicolo di prova: nessun movimento sul Credit Wallet. E voluto — le prenotazioni di test non toccano denaro vero.', { duration: 8000, icon: '!' })
            } else {
              toast('Credit Wallet: nessun addebito registrato. Verifica che il cliente abbia un account sul sito.', { duration: 8000, icon: '!' })
            }
          }
        } catch { /* la lettura del wallet non puo' far fallire il salvataggio */ }
      }

      // 2026-06-12: rilevamento cambio orari. Modificare data/ora di ritiro o
      // riconsegna è una modifica MATERIALE: il cliente deve ricevere la conferma
      // aggiornata con i NUOVI orari e il contratto aggiornato da firmare, anche
      // se la prenotazione era già confermata. Le modifiche non di orario (note,
      // "segna pagato") mantengono l'anti-duplicato esistente.
      const scheduleChanged = !!editingId && (() => {
        const snap = editFormSnapshotRef.current as Record<string, unknown> | null
        if (!snap) return false
        return (
          String(snap.pickup_date ?? '') !== String(formData.pickup_date ?? '')
          || String(snap.pickup_time ?? '') !== String(formData.pickup_time ?? '')
          || String(snap.return_date ?? '') !== String(formData.return_date ?? '')
          || String(snap.return_time ?? '') !== String(formData.return_time ?? '')
        )
      })()

      // Generate Nexi Pay by Link only when the admin actually chose "Nexi Pay
      // by Link" as the payment method. For Contanti / Bonifico / Carta etc.
      // the customer will pay in person — sending a payment URL is wrong and
      // confusing.
      // 2026-06-03: REGOLA — se la prenotazione è già PAGATA non si invia MAI
      // un link di pagamento, qualunque sia il metodo (anche "Nexi Pay by Link").
      // Bug Fofana: creando/salvando una prenotazione PAGATA il cliente riceveva
      // comunque il link. isAlreadyPaid è il guardrail esplicito.
      const isAlreadyPaid = ['paid', 'succeeded', 'completed'].includes((formData.payment_status || '').toLowerCase())
      const isPendingForLink = !isAlreadyPaid && (formData.payment_status === 'pending' || formData.payment_status === 'unpaid' || formData.payment_status === 'partial')
      const isPayByLinkMethod = isNexiPayByLink(formData.payment_method)
      // 2026-06-01: log diagnostico — direzione si lamenta che il link
      // non parte su Da Saldare + Conferma. Logghiamo i gating cosi'
      // se uno e' false sappiamo subito quale.
      logger.log('[PayByLink GATE]', {
        editingId,
        formData_payment_status: formData.payment_status,
        formData_payment_method: formData.payment_method,
        isAlreadyPaid,
        isPendingForLink,
        isPayByLinkMethod,
        hasInsertedBooking: !!insertedBooking,
        willFire: !editingId && !isAlreadyPaid && isPendingForLink && isPayByLinkMethod && !!insertedBooking,
      })
      if (!editingId && !isAlreadyPaid && isPendingForLink && isPayByLinkMethod && insertedBooking) {
        try {
          // Use cents-based addition to avoid float drift, then convert to EUR
          // Subtract already paid amount for partial payments
          // 2026-05-30: total_amount È GIÀ il totale pieno (include consegna/ritiro).
          // Non ri-aggiungere le fee qui o il link chiederebbe più del dovuto.
          const fullTotalCents = eurToCents(formData.total_amount || '0')
          const alreadyPaidCents = formData.payment_status === 'partial' ? eurToCents(formData.amount_paid || '0') : 0
          const totalCents = Math.max(0, fullTotalCents - alreadyPaidCents)
          const totalEur = totalCents / 100

          if (totalEur <= 0) {
            toast.error('Totale non valido per generare il link di pagamento.')
            logger.warn('[PayByLink] Skipped — totalEur is 0. Check total_amount field.')
          } else {
            logger.log('[PayByLink] Generating link for booking', insertedBooking.id, 'amount €' + totalEur.toFixed(2))
            // 2026-05-30 BUG FIX: per un acconto/partial il link copre solo il
            // RESIDUO (totalEur = totale − già pagato). Va trattato come
            // booking_topup nel callback così l'importo si SOMMA all'amount_paid
            // esistente (acconto) invece di sovrascriverlo, e lo stato diventa
            // 'paid' solo se copre l'intero totale (altrimenti resta 'partial').
            // Prima mancava paymentPurpose → callback lo trattava come 'booking'
            // (prima-volta): sovrascriveva amount_paid col solo residuo e/o non
            // aggiornava correttamente, lasciando "in attesa di pagamento".
            const isPartialLink = formData.payment_status === 'partial' && alreadyPaidCents > 0
            const linkRes = await authFetch('/.netlify/functions/nexi-pay-by-link', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                bookingId: insertedBooking.id,
                amount: totalEur,
                customerEmail: customerInfo?.email || '',
                customerName: customerInfo?.full_name || 'Cliente',
                description: `Noleggio DR7 - ${vehicle?.display_name || ''} - ${customerInfo?.full_name || ''}`,
                expirationHours: 1,
                ...(isPartialLink ? { paymentPurpose: 'booking_topup' } : {}),
              })
            })
            const linkData = await linkRes.json().catch(() => ({} as any))

            if (linkRes.ok && linkData.paymentUrl) {
              // Payment link tracking fields are now set by the backend (nexi-pay-by-link),
              // but we also update booking_details for backward compatibility
              await supabase.from('bookings').update({
                booking_details: {
                  ...insertedBooking.booking_details,
                  nexi_payment_link: linkData.paymentUrl,
                  nexi_order_id: linkData.orderId,
                  nexi_link_id: linkData.nexiLinkId || null,
                  payment_link_sent_at: linkData.sentAt,
                  payment_link_expires_at: linkData.expiresAt,
                  payment_link_created_at: linkData.linkCreatedAt || new Date().toISOString(),
                  payment_provider_expires_at: linkData.providerExpiresAt,
                }
              }).eq('id', insertedBooking.id)

              // Send payment link to customer via WhatsApp. Verify the send
              // actually went out — the endpoint returns 200 with skipped:true
              // when the Pro template is missing, and previously we showed a
              // "sent!" toast even on silent skip.
              const custPhone = customerInfo?.phone
              if (!custPhone) {
                toast(`Link generato ma cliente senza numero: ${linkData.paymentUrl}`, { duration: 12000 })
                logger.warn('[PayByLink] No customer phone — link not sent via WhatsApp')
              } else {
                const waRes = await fetch('/.netlify/functions/send-whatsapp-notification', {
                  method: 'POST',
                  headers: { 'Content-Type': 'application/json' },
                  body: JSON.stringify({
                    customPhone: custPhone,
                    // Passa il booking cosi' il resolver vede il service_type
                    // e puo' matchare i template con filtro "solo Noleggio".
                    // Senza questo il template "Link Pagamento" (target rental)
                    // veniva scartato e il messaggio non partiva.
                    booking: {
                      id: insertedBooking.id,
                      service_type: insertedBooking.service_type || 'car_rental',
                    },
                    templateKey: 'payment_link_customer',
                    templateVars: {
                      '{customer_name}': customerInfo?.full_name || 'Cliente',
                      '{nome}': (customerInfo?.full_name || 'Cliente').split(' ')[0] || 'Cliente',
                      '{booking_id}': insertedBooking.id.substring(0, 8).toUpperCase(),
                      '{booking_ref}': insertedBooking.id.substring(0, 8).toUpperCase(),
                      '{total}': totalEur.toFixed(2),
                      '{amount}': totalEur.toFixed(2),
                      '{importo}': totalEur.toFixed(2),
                      '{payment_link}': linkData.paymentUrl,
                      '{link}': linkData.paymentUrl,
                      '{expiry}': '1 ora',
                    }
                  })
                })
                const waJson = await waRes.json().catch(() => ({} as any))
                // 2026-06-01: fallback robusto — se il template Pro non e'
                // configurato (skipped), invia comunque il link al cliente
                // con un messaggio di fallback hardcoded. Direzione si
                // lamentava di "ho confermato Da Saldare + PBL e il cliente
                // NON riceve il link". Causa root: template mancante in
                // Messaggi di Sistema Pro. Adesso il link parte sempre,
                // poi l'admin puo' configurare il template Pro a piacere.
                const templateSkipped = waJson?.skipped && waJson?.reason === 'pro_template_unavailable'
                if (templateSkipped || !waRes.ok) {
                  logger.warn('[PayByLink] Template Pro non disponibile — invio fallback hardcoded')
                  const custName = customerInfo?.full_name || 'Cliente'
                  const firstName = custName.split(' ')[0] || 'Cliente'
                  const fallbackMsg = `Ciao ${firstName},\n\nLa tua prenotazione DR7 e' confermata. Per completarla, paga ${totalEur.toFixed(2)} € entro 1 ora a questo link:\n\n${linkData.paymentUrl}\n\nRif. prenotazione: ${insertedBooking.id.substring(0, 8).toUpperCase()}\n\nGrazie,\nDR7`
                  const fbRes = await fetch('/.netlify/functions/send-whatsapp-notification', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({
                      customPhone: custPhone,
                      customMessage: fallbackMsg,
                      type: 'Link Pagamento (fallback)',
                      prenotazioneId: insertedBooking.id,
                    })
                  })
                  if (fbRes.ok) {
                    toast.success('Pay by Link inviato (fallback — configura "pro_richiesta_pagamento" in Messaggi di Sistema Pro)', { duration: 8000 })
                    logger.log('✅ Nexi Pay by Link sent via fallback:', linkData.paymentUrl)
                  } else {
                    toast.error(`Link creato ma invio WhatsApp fallito anche su fallback: ${waJson?.message || waRes.status}`, { duration: 10000 })
                  }
                } else {
                  toast.success('Pay by Link generato e inviato al cliente!')
                  logger.log('✅ Nexi Pay by Link sent:', linkData.paymentUrl)
                }
              }
            } else {
              const errMsg = linkData.error || linkData.message || `HTTP ${linkRes.status}`
              toast.error('Errore generazione Pay by Link: ' + errMsg, { duration: 10000 })
              logger.error('[PayByLink] nexi-pay-by-link failed:', errMsg, linkData)
            }
          }
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        } catch (linkErr: any) {
          console.error('⚠️ Nexi Pay by Link error:', linkErr)
          toast.error('Errore Pay by Link: ' + (linkErr?.message || 'sconosciuto'), { duration: 10000 })
        }
      }

      // Create Google Calendar event — fire and forget (no await, runs in background)
      fetch('/.netlify/functions/create-calendar-event', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          vehicleName: vehicle?.display_name || '',
          customerName: customerInfo?.full_name || '',
          customerEmail: customerInfo?.email || '',
          customerPhone: customerInfo?.phone || '',
          pickupDate: formData.pickup_date,
          pickupTime: formData.pickup_time,
          returnDate: formData.return_date,
          returnTime: formData.return_time,
          pickupLocation: pickupLocationLabel,
          returnLocation: dropoffLocationLabel,
          totalPrice: eurToCents(formData.total_amount) / 100,
          bookingId: insertedBooking?.id?.substring(0, 8)
        })
      })
        .then(() => logger.log('✅ Calendar event created successfully'))
        .catch(err => console.error('⚠️ Failed to create calendar event:', err))

      // Generate PDF invoice for car rental
      if (!editingId) { // Only for new bookings
        // Generate PDF invoice — fire and forget (runs in background)
        authFetch('/.netlify/functions/generate-invoice-pdf', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            bookingId: insertedBooking?.id || '',
            bookingType: 'car_rental',
            customerName: customerInfo?.full_name || '',
            customerEmail: customerInfo?.email || '',
            customerPhone: customerInfo?.phone || '',
            // 2026-05-30: total_amount È GIÀ il totale (include consegna/ritiro).
            // Mostriamo consegna/ritiro come righe separate per chiarezza, ma la
            // riga Noleggio è il TOTALE MENO quelle fee, così la somma righe ==
            // subtotal == total == total_amount (niente doppio conteggio).
            items: (() => {
              const delCents = formData.delivery_enabled ? eurToCents(formData.delivery_fee || '0') : 0
              const pckCents = formData.pickup_enabled ? eurToCents(formData.pickup_fee || '0') : 0
              const rentalCents = Math.max(0, eurToCents(formData.total_amount) - delCents - pckCents)
              return [
                {
                  description: `Noleggio ${vehicle?.display_name || 'Veicolo'}`,
                  quantity: 1,
                  unitPrice: rentalCents,
                  total: rentalCents
                },
                ...(delCents > 0 ? [{
                  description: 'Consegna a domicilio',
                  quantity: 1,
                  unitPrice: delCents,
                  total: delCents
                }] : []),
                ...(pckCents > 0 ? [{
                  description: 'Ritiro a domicilio',
                  quantity: 1,
                  unitPrice: pckCents,
                  total: pckCents
                }] : [])
              ]
            })(),
            subtotal: eurToCents(formData.total_amount),
            tax: 0,
            total: eurToCents(formData.total_amount),
            paymentStatus: formData.payment_status || 'pending',
            bookingDate: new Date().toISOString(),
            serviceDate: `${formData.pickup_date}T${formData.pickup_time}:00`,
            notes: `Ritiro: ${pickupLocationLabel}\nRiconsegna: ${dropoffLocationLabel}`
          })
        })
          .then(() => logger.log('✅ Invoice generated successfully'))
          .catch(err => console.error('⚠️ Failed to generate invoice:', err))
      }

      // Send WhatsApp notification for car rental
      // Always send on new booking (paid OR pending) + on any edit
      const paymentStatus = formData.payment_status || 'pending'
      {
      try {
        // Use pickupDateTime/returnDateTime which have correct Italy timezone offset
        // Fire and forget — don't block UI on WhatsApp sending
        fetch('/.netlify/functions/send-whatsapp-notification', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            // Admin booking-created notification. Opt-in resolves to
            // centralina_pro_config admin_whatsapp_phone server-side.
            notifyAdmin: true,
            booking: {
              id: insertedBooking?.id || '',
              service_type: 'car_rental',
              isEdit: !!editingId,
              customer_name: customerInfo?.full_name || '',
              customer_email: customerInfo?.email || '',
              customer_phone: customerInfo?.phone || '',
              vehicle_name: vehicle?.display_name || '',
              pickup_date: pickupDateTime,
              dropoff_date: returnDateTime,
              pickup_location: pickupLocationLabel,
              insurance_option: formData.insurance_option || '',
              kasko_una_volta: formData.kasko_una_volta,
              price_total: insertedBooking?.price_total || eurToCents(formData.total_amount),
              payment_status: paymentStatus,
              payment_method: formData.payment_method || '',
              deposit_amount: parseFloat(formData.deposit) || 0,
              km_overage_fee: parseFloat(formData.km_overage_fee) || 0,
              booking_details: {
                amountPaid: paymentStatus === 'paid' ? (insertedBooking?.price_total || eurToCents(formData.total_amount)) : 0,
                insuranceOption: formData.insurance_option || '',
                deposit: parseFloat(formData.deposit) || 0,
                deposit_status: formData.deposit_status,
                include_cauzione_veicoli: !!formData.include_cauzione_veicoli,
                km_limit: formData.unlimited_km ? 'Illimitati' : formData.km_limit,
                unlimited_km: formData.unlimited_km,
                delivery_enabled: formData.delivery_enabled,
                delivery_address: formData.delivery_enabled ? {
                  street: formData.delivery_street,
                  city: formData.delivery_city,
                  zip: formData.delivery_zip,
                  province: formData.delivery_province
                } : null,
                delivery_fee: formData.delivery_fee || '0',
                pickup_enabled: formData.pickup_enabled,
                pickup_address: formData.pickup_enabled ? {
                  street: formData.pickup_street,
                  city: formData.pickup_city,
                  zip: formData.pickup_zip,
                  province: formData.pickup_province
                } : null,
                pickup_fee: formData.pickup_fee || '0',
                notes: formData.notes || null,
                depositOption: insertedBooking?.booking_details?.depositOption,
                noDepositSurcharge: insertedBooking?.booking_details?.noDepositSurcharge
              }
            }
          })
        }).then(() => logger.log('✅ WhatsApp admin notification sent'))
          .catch(err => console.error('⚠️ WhatsApp admin notification failed:', err))

        // Send customer confirmation — template varies by payment state
        const custPhone = customerInfo?.phone
        if (custPhone) {
          // A booking is "pending" (owes money) if status is pending, unpaid, or partial.
          // For partial, also verify amount_paid < total (otherwise admin meant "done").
          const totalForCheckCents = insertedBooking?.price_total || eurToCents(formData.total_amount || '0')
          const paidForCheckCents = formData.amount_paid ? eurToCents(formData.amount_paid) : 0
          const isPending = paymentStatus === 'pending'
            || paymentStatus === 'unpaid'
            || (paymentStatus === 'partial' && paidForCheckCents < totalForCheckCents)

          // Build template vars
          const pickupD = new Date(pickupDateTime)
          const dropoffD = new Date(returnDateTime)
          // Nome dell'assicurazione: si legge SOLO dalla Centralina Pro.
          // Prima si cerca fra le opzioni della categoria del veicolo, poi in
          // tutta la Centralina (l'id scelto puo' stare in un'altra fascia).
          // Se la Centralina non conosce l'id, il nome resta vuoto: nessun
          // nome di ripiego scritto nel codice.
          const insuranceKaskoOpts = vehicle ? getInsuranceOptions(vehicle, customerTier?.tier, configOverlay, rentalConfig) : []
          const insuranceMatch = insuranceKaskoOpts.find(k => k.id === formData.insurance_option)
          const insuranceDisplayName =
            insuranceMatch?.label
            || getInsuranceNameById(rentalConfig, formData.insurance_option || '')
            || ''
          const templateVars = {
            '{customer_name}': customerInfo?.full_name || 'Cliente',
            '{nome}': (customerInfo?.full_name || 'Cliente').split(' ')[0],
            // {autista} = nome/i (solo primo nome) dell'autista assegnato a
            // ritiro/riconsegna, cosi' il cliente sa chi gli consegna/ritira.
            '{autista}': (() => {
              const names = [...autistiRitiro, ...autistiRiconsegna]
                .map(a => a?.full_name)
                .filter(Boolean)
                .map(n => String(n).split(' ')[0])
              return [...new Set(names)].join(' / ')
            })(),
            '{booking_id}': insertedBooking?.id?.substring(0, 8).toUpperCase() || '',
            '{vehicle_name}': vehicle?.display_name || '',
            '{plate}': vehicle?.plate || '',
            '{pickup_date}': pickupD.toLocaleDateString('it-IT', { timeZone: 'Europe/Rome' }),
            '{pickup_time}': pickupD.toLocaleTimeString('it-IT', { hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Rome' }),
            '{dropoff_date}': dropoffD.toLocaleDateString('it-IT', { timeZone: 'Europe/Rome' }),
            '{dropoff_time}': dropoffD.toLocaleTimeString('it-IT', { hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Rome' }),
            '{pickup_location}': pickupLocationLabel || '',
            '{insurance}': insuranceDisplayName,
            '{deposit}': testoCauzione(parseFloat(formData.deposit) || 0, insertedBooking?.booking_details || (formData.cauzione_auto ? { cauzione_auto: true, cauzione_veicolo: { brand: formData.cauzione_targa_brand, model: formData.cauzione_targa_model, targa: formData.cauzione_targa } } : null), (n) => `€${n.toFixed(2)}`),
            '{km_info}': (() => {
              // 1. Form says unlimited → Illimitati
              if (formData.unlimited_km) return 'Illimitati'
              // 2. Freshly-saved booking has unlimited flag set → Illimitati (covers edits
              //    where the original booking was unlimited but form state got out of sync)
              if (insertedBooking?.booking_details?.unlimited_km === true) return 'Illimitati'
              // 3. Original pre-edit booking had unlimited — if the user didn't explicitly
              //    toggle it off in the form, preserve it rather than writing 0 km.
              if (editingId) {
                const orig = bookings.find(b => b.id === editingId)
                const od = orig?.booking_details as Record<string, unknown> | undefined
                const pkg = od?.kmPackage as Record<string, unknown> | undefined
                if (od?.unlimited_km === true
                  || od?.km_limit === 'Illimitati'
                  || pkg?.type === 'unlimited'
                  || Number(pkg?.includedKm) >= 9999) {
                  return 'Illimitati'
                }
              }
              const fromBooking = insertedBooking?.booking_details?.km_limit
              if (fromBooking === 'Illimitati') return 'Illimitati'
              const candidates = [
                typeof fromBooking === 'string' ? parseInt(fromBooking, 10) : (typeof fromBooking === 'number' ? fromBooking : NaN),
                typeof formData.km_limit === 'string' ? parseInt(formData.km_limit, 10) : NaN,
              ]
              let km = candidates.find(n => Number.isFinite(n) && n > 0)
              if (!km && vehicle && rentalConfig) {
                const kmCat = vehicle.category === 'urban' ? 'urban' : (vehicle.category || '_global')
                // 19/09/2026: stessi giorni del prezzo e del contratto.
                const rentalDaysForKm = giorniDiAddebito(new Date(pickupDateTime), new Date(returnDateTime))
                const computed = getKmIncluded(rentalConfig, rentalDaysForKm, kmCat)
                if (computed === 'unlimited') return 'Illimitati'
                if (typeof computed === 'number' && computed > 0) km = computed
              }
              return km ? `${km} km` : 'Illimitati'
            })(),
            '{total}': ((insertedBooking?.price_total || eurToCents(formData.total_amount)) / 100).toFixed(2),
            '{payment_method}': formData.payment_method || '',
            '{payment_status}': isPending ? 'Da saldare' : 'Pagato',
            // 2026-05-19: {payment_info} è la composizione "metodo · stato"
            // che molti template Pro usano nella riga "Pagamento:". Senza
            // questa var il safety-net (line 271 send-whatsapp-notification.ts)
            // strippava il placeholder lasciando "Pagamento:" vuoto.
            // Alias {pagamento} aggiunto per compatibilità con template
            // scritti in italiano dall'admin.
            '{payment_info}': (() => {
              const status = isPending ? 'Da saldare' : 'Pagato'
              const method = formData.payment_method || ''
              if (!method) return status
              return `${method} · ${status}`
            })(),
            '{pagamento}': (() => {
              const status = isPending ? 'Da saldare' : 'Pagato'
              const method = formData.payment_method || ''
              if (!method) return status
              return `${method} · ${status}`
            })(),
            '{notes}': formData.notes || '',
            // Payment link + expiry placeholders — only meaningful when the
            // rental_da_saldare_customer / payment_link_customer template is
            // chosen below. Pass '' when no link exists so the placeholder
            // doesn't leak into the message as "{payment_link}".
            '{payment_link}': '',
            '{link}': '',
            '{expiry}': '1 ora',
          }

          // Pick the right template. `null` means "do not send confirmation
          // WhatsApp from this block" — the pay-by-link block handles the
          // customer message in those cases. IMPORTANT: do NOT `return` from
          // here; the function still needs to run contract generation, the
          // EditDiffLink block, and the signing-link dispatch below.
          // - Any pending booking (new OR edit) → null. Conferma is delivered
          //   only AFTER payment is recorded (admin clicks "Segna Pagato",
          //   pay-by-link callback marks the row paid, etc.). Sending the
          //   confirmation before payment is misleading: customer thinks the
          //   booking is locked when it isn't yet.
          // - Conferma Prenotazione ON → rental_new_customer (works for BOTH
          //   paid AND da-saldare; the {payment_status} placeholder shows
          //   "Da saldare" when payment is still pending)
          // - Edit fully paid → rental_new_customer
          // - New + paid (no conferma checkbox) → rental_new_customer
          // - Pending (da-saldare) without conferma → null (silent until
          //   admin records the payment or explicitly ticks Conferma)
          // Regola anti-duplicato: la conferma noleggio parte UNA SOLA VOLTA
          // nella vita di una prenotazione. Una volta che il cliente ha
          // ricevuto un messaggio di conferma (Da Saldare o Noleggio),
          // qualsiasi modifica successiva (cambio data, nota, segna pagato,
          // ecc.) NON deve rispedire una nuova conferma.
          //
          // Il segnale e' booking_details.manually_confirmed: la prima volta
          // che la conferma parte, viene salvato a true. Da quel momento in
          // poi, su edit l'invio della conferma e' bloccato.
          //
          // Il messaggio per-metodo (booking_paid_cash, booking_paid_card,
          // ecc.) continua a partire al momento del pagamento — quello e' il
          // segnale corretto "abbiamo ricevuto il tuo pagamento".
          const prevSnap = editFormSnapshotRef.current
          const wasConfirmedAtLoad = prevSnap?._wasConfirmedAtLoad === true

          let templateKey: string | null
          if (editingId && wasConfirmedAtLoad && scheduleChanged) {
            // Orari modificati su prenotazione già confermata: il cliente DEVE
            // ricevere la conferma aggiornata con i NUOVI orari. Eccezione mirata
            // all'anti-duplicato (commit 1189e43a) che altrimenti bloccava OGNI
            // reinvio su edit, incluso un cambio orari materiale. Usa il template
            // da-saldare se resta un saldo, altrimenti la conferma noleggio.
            logger.log('[Save] Orari modificati — reinvio conferma con i nuovi orari.')
            templateKey = isPending ? 'booking_confirmed_da_saldare' : confermaNuovaKey(serviceType)
          } else if (editingId && wasConfirmedAtLoad) {
            // Booking gia' stato confermato in precedenza — niente reinvio
            // conferma su questa modifica non-orari (da saldare -> paid,
            // aggiunta nota, ecc.).
            logger.log('[Save] Booking gia\' confermato in precedenza — salto reinvio conferma.')
            templateKey = null
          } else if (isPending) {
            // 2026-06-05: Da Saldare → il cliente riceve SOLO il link di
            // pagamento (gestito dal blocco Pay-by-Link più sopra). La
            // conferma "confermiamo la sua prenotazione" parte SOLO se
            // l'admin spunta "Conferma Prenotazione". Senza la spunta NON
            // si invia alcun messaggio di conferma.
            // (Reverte il comportamento 2026-05-22 "parte sempre": la
            // direzione vuole che la conferma sia gated sul checkbox.)
            // Conferma + Da Saldare + Pay-by-Link → conferma + link insieme
            // (dual message, vedi memoria dr7-conferma-pbl-dual-message).
            templateKey = confirmBooking ? 'booking_confirmed_da_saldare' : null
          } else if (confirmBooking) {
            // Prima conferma con pagamento gia' registrato.
            templateKey = confermaNuovaKey(serviceType)
          } else if (editingId) {
            // Edit di booking gia' pagato ma MAI confermato in precedenza
            // (es. l'admin aveva creato senza spuntare Conferma e ora la
            // sta spuntando per la prima volta).
            templateKey = confermaNuovaKey(serviceType)
          } else {
            // Nuova prenotazione gia' pagata (senza checkbox conferma).
            templateKey = confermaNuovaKey(serviceType)
          }

          if (templateKey) {
            const finalTemplateKey = templateKey
            fetch('/.netlify/functions/send-whatsapp-notification', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                customPhone: custPhone,
                booking: {
                  id: insertedBooking?.id || editingId || null,
                  service_type: (insertedBooking as { service_type?: string } | null)?.service_type || serviceType || 'rental',
                },
                templateKey: finalTemplateKey,
                templateVars,
              })
            }).then(() => logger.log(`✅ Customer WhatsApp sent (${finalTemplateKey}) to`, custPhone))
              .catch(err => console.error('⚠️ Customer WhatsApp failed:', err))
          }

          // Per-payment-method receipt event — fires IN ADDITION to the
          // conferma above when admin saves a paid booking with Conferma
          // Prenotazione ticked. Admin can have a dedicated template per
          // method (Pagato Contanti, Pagato Carta, ...) by ticking the
          // matching event in the template's handled_events. If no template
          // claims the event, the send silently skips (no fallback).
          //
          // Anti-duplicato: parte SOLO se il pagamento e' appena diventato
          // paid (transition pending -> paid) OPPURE se e' una prenotazione
          // nuova creata direttamente paid. Su edit di una booking gia'
          // pagata al momento del load, NON ririlascia il "Pagamento ricevuto".
          const prevPaymentStatusForMethod = String(editFormSnapshotRef.current?.payment_status || '').toLowerCase()
          const prevWasPaidAtLoad = ['paid', 'succeeded', 'completed'].includes(prevPaymentStatusForMethod)
          const justTransitionedToPaid = !editingId || !prevWasPaidAtLoad
          if (confirmBooking && !isPending && justTransitionedToPaid) {
            const pm = String(formData.payment_method || '').toLowerCase().trim()
            let methodEvent: string | null = null
            if (pm.includes('contanti') || pm === 'cash' || pm === 'prepagata') methodEvent = 'booking_paid_cash'
            else if (pm.includes('carta') || pm.includes('bancomat') || pm === 'pos') methodEvent = 'booking_paid_card'
            else if (pm.includes('bonifico') || pm.includes('sepa')) methodEvent = 'booking_paid_bank_transfer'
            else if (pm === 'paypal') methodEvent = 'booking_paid_paypal'
            else if (pm.includes('wallet') || pm === 'credit wallet') methodEvent = 'booking_paid_wallet'

            if (methodEvent) {
              const finalMethodEvent = methodEvent
              fetch('/.netlify/functions/send-whatsapp-notification', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                  customPhone: custPhone,
                  booking: {
                    id: insertedBooking?.id || editingId || null,
                    service_type: (insertedBooking as { service_type?: string } | null)?.service_type || serviceType || 'rental',
                  },
                  templateKey: finalMethodEvent,
                  templateVars,
                })
              }).then(() => logger.log(`✅ Per-method WhatsApp sent (${finalMethodEvent}) to`, custPhone))
                .catch(err => console.error(`⚠️ Per-method WhatsApp (${finalMethodEvent}) failed:`, err))
            }
          }
        }
      } catch (whatsappError) {
        console.error('⚠️ Failed to send WhatsApp notification:', whatsappError)
        // Don't fail the whole booking if WhatsApp fails
      }
      } // end WhatsApp block

      // Sync cauzione (security deposit) record. Fire-and-forget but
      // surface failures: previously HTTP 4xx/5xx from the sync function
      // were swallowed because `.catch` only catches network errors, so
      // a missing customer_id / vehicle_id silently dropped the cauzione
      // and admin had no idea why "Da Incassare" stayed empty.
      const depositAmount = parseFloat(formData.deposit) || 0
      const depositPaid = formData.deposit_status === 'incassata'
      const isNoCauzione = formData.deposit_status === 'no_cauzione'
      ;(async () => {
        try {
          const syncRes = await fetch('/.netlify/functions/sync-booking-cauzione', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              bookingId: insertedBooking.id,
              customerId: insertedBooking.user_id || formData.customer_id,
              vehicleId: insertedBooking.vehicle_id || formData.vehicle_id,
              returnDate: insertedBooking.dropoff_date || formData.return_date,
              depositAmount: depositAmount,
              paymentMethod: formData.payment_method || 'carta',
              depositPaid: depositPaid,
              depositStatus: formData.deposit_status
            })
          })
          if (!syncRes.ok) {
            const err = await syncRes.json().catch(() => ({} as any))
            console.error('⚠️ Cauzione sync HTTP error:', syncRes.status, err)
            // Only toast when admin actually expected a cauzione — staying
            // silent for no_cauzione bookings or zero-amount edits.
            if (depositAmount > 0 && !isNoCauzione) {
              toast.error(`Cauzione non creata: ${err.error || `HTTP ${syncRes.status}`}`, { duration: 8000 })
            }
            return
          }
          if (editingId) {
            const dataIncasso = formData.deposit_status === 'incassata' ? new Date().toISOString() : null
            // 19/12/2026: solo la cauzione originale della prenotazione (la
            // prima). Una parte "rimasta a fondo" ha la stessa prenotazione e
            // non deve perdere il suo incasso.
            const { data: righeCauzione } = await supabase
              .from('cauzioni')
              .select('id')
              .eq('riferimento_contratto_id', insertedBooking.id)
              .order('created_at', { ascending: true })
              .limit(1)
            const primaCauzione = (righeCauzione || [])[0]?.id
            if (primaCauzione) {
              await supabase
                .from('cauzioni')
                .update({ data_incasso: dataIncasso, updated_at: new Date().toISOString() })
                .eq('id', primaCauzione)
            }
          }
          // 19/12/2026 (direzione): fondo cauzione. Se il cliente ha gia' versato
          // una parte, si dice quanto resta da incassare (non il deposito intero).
          const esitoSync = await syncRes.json().catch(() => ({} as any))
          const fondoSync = Number(esitoSync?.fondo) || 0
          if (depositAmount > 0 && !isNoCauzione && fondoSync > 0) {
            const daVersare = Number(esitoSync?.daVersare) || 0
            toast.success(
              daVersare > 0
                ? `Cauzione €${depositAmount}: €${fondoSync} gia' versati dal cliente, da incassare €${daVersare}`
                : `Cauzione €${depositAmount} coperta dal fondo del cliente (€${fondoSync} gia' versati): niente da incassare`,
              { duration: 7000 }
            )
          } else if (depositAmount > 0 && !isNoCauzione && !editingId) {
            toast.success(`Cauzione €${depositAmount} creata in Da Incassare`, { duration: 4000 })
          }
          logger.log('✅ Cauzione synced successfully')
        } catch (err) {
          console.error('⚠️ Failed to sync cauzione:', err)
          if (depositAmount > 0 && !isNoCauzione) {
            toast.error('Errore di rete durante creazione cauzione — controlla la console', { duration: 8000 })
          }
        }
      })()

      // When MODIFYING a booking and the new totals leave a balance owed
      // (pending / unpaid / partial-with-remainder), DEFER contract regeneration
      // and the signing link until AFTER the customer pays the delta. The
      // nexi-payment-callback booking_topup branch regenerates the contract
      // and fires signature-init once payment lands. Previously the edit
      // immediately sent the updated contract for signing even though the
      // customer still owed money — the admin's ask was to wait for payment.
      //
      // Scope is deliberately narrow: only the edit-with-balance case defers.
      // Every other flow (new paid booking, new pending booking, edit that
      // is already fully paid, Segna Pagato) keeps its original behaviour so
      // yesterday's broader rework cannot reintroduce regressions.
      const editTotalCentsForGate = insertedBooking?.price_total || eurToCents(formData.total_amount || '0')
      const editPaidCentsForGate = formData.amount_paid ? eurToCents(formData.amount_paid) : 0
      const editHasBalanceOwed = !!editingId && (
        formData.payment_status === 'pending'
        || formData.payment_status === 'unpaid'
        || (formData.payment_status === 'partial' && editPaidCentsForGate < editTotalCentsForGate)
      )

      // 2026-06-04: il CONTRATTO (PDF) si rigenera SEMPRE al salvataggio, sia su
      // nuova prenotazione sia su modifica, ANCHE se resta un saldo dovuto. La
      // direzione si lamentava che modificando una prenotazione il contratto non
      // veniva più rigenerato (il vecchio gate editHasBalanceOwed lo saltava del
      // tutto). Il deferral resta SOLO per il LINK DI FIRMA (vedi
      // shouldSendSigningLink più sotto, che continua a usare editHasBalanceOwed):
      // così il documento è sempre aggiornato ma al cliente non si chiede di
      // firmare prima di aver pagato il saldo.
      // Generate Contract PDF — AWAIT so signing link below finds the contract
      logger.log('[Auto-Gen] Generating contract for booking:', insertedBooking.id,
        editingId ? '(edit - regenerating)' : '(new)',
        editHasBalanceOwed ? '(saldo dovuto — link firma rimandato al pagamento)' : '')
      // Il CONTRATTO va SEMPRE generato per il CLIENTE, anche quando c'e' un
      // autista. L'autista NON firma alcun contratto (riceve solo l'avviso del
      // suo incarico, sotto), ma il cliente firma normalmente.
      const hasAnyAutista = autistiRitiro.length > 0 || autistiRiconsegna.length > 0
      // 2026-08-02 FIX (direzione): MODIFICA di una prenotazione GIA' FIRMATA =
      // stessa logica dell'ESTENSIONE → RICONDUZIONE, non nuova firma. Prima la
      // rigenerazione al salvataggio partiva SENZA reconduct: generate-contract
      // superseder-ava la firma esistente (hash del PDF diverso) e subito dopo
      // shouldSendSigningLink mandava un nuovo link di firma. Risultato: estensione
      // = contratto già firmato, modifica = da rifirmare. Ora la modifica riconduce
      // (firma originale ristampata sulle nuove condizioni + invio WhatsApp del
      // contratto firmato) e il link di firma NON parte. Se non c'è nessuna firma
      // precedente, reconduct è inerte e resta il flusso normale (link di firma).
      //
      // 2026-08-25 FIX (direzione): la riconduzione NON e' piu' automatica su
      // ogni modifica. Centralina Pro > Contratto & Modifiche decide voce per
      // voce (veicolo, guidatore, garanti, assicurazioni... = Rifirma per
      // default). Quella config veniva salvata ma non la leggeva nessuno:
      // cambiando la VETTURA il cliente riceveva il contratto gia' firmato per
      // un mezzo che non aveva mai accettato. Ora confrontiamo lo snapshot del
      // form con i valori al Salva: se anche UNA sola voce toccata e' impostata
      // su Rifirma, niente riconduzione → parte un nuovo link di firma.
      const azioneContratto = editingId
        ? decidiAzioneContratto(editFormSnapshotRef.current as Record<string, unknown> | null, formData, contrattoRegole)
        : { voci: [], vociRifirma: [], rifirma: false }
      const reconductThisSave = !!editingId && !azioneContratto.rifirma
      if (editingId) {
        logger.log('[Contratto] voci modificate:', azioneContratto.voci,
          '| che impongono la rifirma:', azioneContratto.vociRifirma,
          '→', reconductThisSave ? 'RICONDOTTO' : 'RIFIRMA')
      }

      // 2026-08-25: la decisione RIFIRMA va SCRITTA sulla prenotazione, non solo
      // usata qui. Senza traccia, bastava un "Rinvia contratto" o il callback del
      // saldo pagato (che passano reconduct:true fisso) per riconciliare comunque:
      // il cliente riceveva il contratto gia' firmato per la vettura che non aveva
      // mai accettato. generate-contract legge questo flag e RIFIUTA di riconciliare
      // finche' e' alzato; signature-complete lo abbassa quando la firma nuova
      // arriva davvero.
      if (editingId && azioneContratto.rifirma && insertedBooking?.id) {
        try {
          const { data: bRow } = await supabase
            .from('bookings').select('booking_details').eq('id', insertedBooking.id).maybeSingle()
          const bd = (bRow?.booking_details || {}) as Record<string, unknown>
          await supabase.from('bookings').update({
            booking_details: {
              ...bd,
              contratto_rifirma_richiesta: true,
              contratto_rifirma_voci: azioneContratto.vociRifirma,
              contratto_rifirma_at: new Date().toISOString(),
            },
          }).eq('id', insertedBooking.id)
        } catch (flagErr) {
          // Non blocca il salvataggio: il link di firma parte comunque qui sotto.
          console.error('[Contratto] flag rifirma non salvato:', flagErr)
        }
      }

      let contractReconducted = false
      let contrattoInAttesa = false
      firmaDaInviareRef.current = null
      venditaDaInviareRef.current = null
      try {
        const genRes = await handleGenerateContract(insertedBooking, true, { reconduct: reconductThisSave, resign: azioneContratto.rifirma })
        contractReconducted = !!genRes?.reconducted
        contrattoInAttesa = !!genRes?.inAttesa
        logger.log('[Auto-Gen] ✅ Contract generated successfully', contractReconducted ? '(ricondotto — nessuna nuova firma)' : '')
      } catch (err) {
        console.error('[Auto-Gen] ⚠️ Failed to generate contract:', err)
      }

      // Avvisa gli AUTISTI assegnati via WhatsApp (un messaggio per autista, con
      // il/i tratto/i assegnato/i). Salta l'autista che e' anche l'intestatario
      // (riceve gia' la conferma) e raggruppa se lo stesso autista fa entrambi.
      if (hasAnyAutista && insertedBooking?.id) {
        const idShort = String(insertedBooking.id).slice(0, 8).toUpperCase()
        const plate = vehicle?.plate || vehicle?.targa || ''
        const veic = `${vehicle?.display_name || 'N/A'}${plate ? ` (${plate})` : ''}`
        // Data in formato europeo DD/MM/YYYY (formData.*_date e' YYYY-MM-DD).
        const itDate = (d: string) => (d && /^\d{4}-\d{2}-\d{2}/.test(d)) ? d.slice(0, 10).split('-').reverse().join('/') : (d || '')
        type Leg = { label: string; luogo: string; quando: string }
        const groups: Record<string, { aut: { id: string; full_name: string; phone: string }; legs: Leg[] }> = {}
        const addLeg = (aut: { id: string; full_name: string; phone: string } | null, leg: Leg) => {
          if (!aut) return
          if (!groups[aut.id]) groups[aut.id] = { aut, legs: [] }
          groups[aut.id].legs.push(leg)
        }
        // Un messaggio per OGNI autista assegnato. Chi copre entrambi i tratti
        // resta raggruppato su un solo messaggio (groups e' per aut.id).
        for (const a of autistiRitiro) addLeg(a, { label: 'RITIRO (consegna al cliente)', luogo: pickupLocationLabel, quando: `${itDate(formData.pickup_date)}${formData.pickup_time ? ' alle ' + formData.pickup_time : ''}`.trim() })
        for (const a of autistiRiconsegna) addLeg(a, { label: 'RICONSEGNA (ritiro dal cliente)', luogo: dropoffLocationLabel, quando: `${itDate(formData.return_date)}${formData.return_time ? ' alle ' + formData.return_time : ''}`.trim() })
        // 2026-06-13: il messaggio autista NON e' piu' hardcoded. Arriva SEMPRE
        // dal template Pro "Notifica Autista — Uscita Straordinaria" (lo STESSO
        // della Uscita Straordinaria, come richiesto dalla direzione). Lookup per
        // LABEL, fallback per prefisso message_key (robusto al trattino). Se il
        // template manca/e' disattivato NON si invia nulla: niente testo hardcoded.
        const AUT_LABEL = 'Notifica Autista — Uscita Straordinaria'
        let autTpl: { message_body?: string; is_enabled?: boolean } | null = null
        {
          const { data: byLabel } = await supabase
            .from('system_messages').select('message_body, is_enabled').eq('label', AUT_LABEL).maybeSingle()
          autTpl = byLabel
          if (!autTpl || autTpl.is_enabled === false || !autTpl.message_body) {
            const { data: byKey } = await supabase
              .from('system_messages').select('message_body, is_enabled')
              .ilike('message_key', 'pro_custom_notifica_autista_uscita_straordinaria_%').limit(5)
            const m = (byKey || []).find(r => r.is_enabled !== false && !!r.message_body)
            if (m) autTpl = m
          }
        }
        console.log('[autista-debug] groups:', Object.values(groups).map(g => ({ id: g.aut.id, name: g.aut.full_name, phone: g.aut.phone, legs: g.legs.length })), 'customerId:', customerId, 'templateFound:', !!autTpl, 'enabled:', autTpl?.is_enabled, 'bodyLen:', autTpl?.message_body?.length)
        if (!autTpl || autTpl.is_enabled === false || !autTpl.message_body) {
          toast.error('Template "Notifica Autista — Uscita Straordinaria" mancante/disattivato in Messaggi di Sistema Pro: nessun avviso autista inviato. Configuralo per abilitare l\'invio.', { duration: 11000 })
        } else {
          const tplBody = autTpl.message_body
          // 18/12/2026 (direzione): l'autista esce dalla sede prima dell'orario
          // del cliente: tragitto in auto calcolato una volta per tratta.
          // Consegna/ritiro in sede: nessun tragitto. Indirizzo non trovato:
          // il messaggio parte lo stesso, senza l'ora di partenza.
          const inSede = (luogo: string) => luogo === 'dr7_office'
          const partenzaDi = async (ora: string, luogo: string, indirizzo: string) => {
            if (!ora || inSede(luogo)) return null
            const minuti = await minutiDallaSede(indirizzo)
            return minuti == null ? null : oraPartenza(ora, minuti)
          }
          const [partenzaConsegna, partenzaRitiro] = await Promise.all([
            autistiRitiro.length ? partenzaDi(formData.pickup_time, formData.pickup_location, pickupLocationLabel) : null,
            autistiRiconsegna.length ? partenzaDi(formData.return_time, formData.dropoff_location, dropoffLocationLabel) : null,
          ])
          for (const { aut, legs } of Object.values(groups)) {
            console.log('[autista-debug] processing', aut.id, aut.full_name, 'phone=', JSON.stringify(aut.phone), 'isCustomer=', aut.id === customerId, '=> willSkip=', (!aut.phone || aut.id === customerId))
            if (!aut.phone || aut.id === customerId) continue
            const hasRit = legs.some(l => l.label.startsWith('RITIRO'))
            const hasRic = legs.some(l => l.label.startsWith('RICONSEGNA'))
            const firstName = (aut.full_name || '').split(' ')[0] || aut.full_name || 'Autista'
            // 2026-06-13: SOLO le 3 "Condizioni operative" arrivano dal booking
            // (pagamento, cauzione, servizi). Ritiro/riconsegna restano PER-TRATTA:
            // l'autista del ritiro vede solo il ritiro, quello della riconsegna
            // solo la riconsegna.
            const payLabel = formData.payment_status === 'paid' ? 'Pagato'
              : formData.payment_status === 'partial' ? 'Acconto parziale'
              : formData.payment_status === 'pending' ? 'In attesa' : 'Da saldare'
            const cauzioneLabel = formData.deposit_status === 'no_cauzione'
              ? 'No Cauzione'
              : (formData.deposit ? `€${formData.deposit}` : '—')
            const serviziLabel = Object.keys(formData.experience_services || {}).join(', ') || '—'
            const vars: Record<string, string> = {
              nome_autista: firstName,
              titolo_corsa: `Noleggio ${customerInfo?.full_name || ''}`.trim(),
              veicolo: vehicle?.display_name || '',
              targa: plate || '',
              booking_id: `DR7-${idShort}`,
              booking_collegato: `DR7-${idShort} · ${customerInfo?.full_name || 'N/A'} · ${veic}`,
              data_ritiro: hasRit ? itDate(formData.pickup_date) : '',
              ora_ritiro: hasRit ? (formData.pickup_time || '') : '',
              luogo_ritiro: hasRit ? (pickupLocationLabel || '') : '',
              indirizzo_ritiro: '',
              data_riconsegna: hasRic ? itDate(formData.return_date) : '',
              ora_riconsegna: hasRic ? (formData.return_time || '') : '',
              luogo_riconsegna: hasRic ? (dropoffLocationLabel || '') : '',
              indirizzo_riconsegna: '',
              motivazione_uscita: '',
              stato_pagamento: payLabel,
              payment_status: payLabel,
              stato_cauzione: cauzioneLabel,
              servizi_extra: serviziLabel,
              note_integrative: '',
            }
            let autMsg = tplBody
            for (const [k, v] of Object.entries(vars)) autMsg = autMsg.split(`{${k}}`).join(v)
            autMsg = vociConsegnaRitiro(autMsg, { consegna: hasRit ? partenzaConsegna : null, ritiro: hasRic ? partenzaRitiro : null })
            try {
              const _r = await fetch('/.netlify/functions/send-whatsapp-notification', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ customPhone: aut.phone, customMessage: autMsg }),
              })
              const _rt = await _r.text().catch(() => '')
              console.log('[autista-debug] SEND to', aut.phone, 'HTTP', _r.status, _rt.slice(0, 200))
              logger.log('[Auto-Gen] ✅ Avviso autista (template Pro) inviato a', aut.phone)
            } catch (autErr) {
              console.error('[autista-debug] SEND FAILED to', aut.phone, autErr)
            }
          }
        }
      }

      // Detect if payment status just changed from unpaid → paid (on edit)
      const justMarkedPaid = editingId
        && formData.payment_status === 'paid'
        && editingOriginalPaymentStatus !== 'paid'
        && editingOriginalPaymentStatus !== 'completed'
        && editingOriginalPaymentStatus !== 'succeeded'

      // 2026-08: la decisione "questo metodo genera fattura o no" e' UNA sola e
      // vive nel SERVER (generate-invoice-from-booking → shouldAutoInvoice legge
      // Centralina Pro > Fiscale e torna skipped:true con reason='auto_invoice_disabled'
      // quando il metodo ha auto_invoice=false). NON pre-gatiamo piu' lato client:
      // il vecchio pre-check paymentMethodAutoInvoice() poteva divergere (cache
      // stantia / label) e SALTARE la chiamata anche con metodo ON in Centralina
      // (bonifico ON ma nessuna fattura — caso Balducci). Ora su 'paid' chiamiamo
      // SEMPRE e il server applica la regola di Centralina.
      const shouldGenerateFattura = formData.payment_status === 'paid'
        && insertedBooking?.id
        && (!editingId || justMarkedPaid)
      if (shouldGenerateFattura) {
        // Always try to generate fattura — backend has fallbacks for missing data
        try {
          logger.log('[Auto-Gen] Generating fattura for paid booking:', insertedBooking.id, 'payment:', formData.payment_method)
          const invoiceRes = await authFetch('/.netlify/functions/generate-invoice-from-booking', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ bookingId: insertedBooking.id, includeIVA: true })
          })
          if (invoiceRes.ok) {
            // 200 OK puo' essere "fattura creata" OPPURE "fattura saltata"
            // (skipped: true) — wallet/gift card, importo €0, gia' esistente.
            // Niente toast quando saltata, altrimenti l'admin pensa che la
            // fattura sia stata creata davvero.
            const okJson = await invoiceRes.clone().json().catch(() => null) as { skipped?: boolean; message?: string; invoice?: { numero_fattura?: string } } | null
            if (okJson?.skipped) {
              logger.log('[Auto-Gen] Fattura saltata:', okJson.message || '(no message)')
              // No toast — la booking e' stata salvata, basta la conferma di salvataggio
            } else {
              logger.log('[Auto-Gen] ✅ Fattura generated and sent to SDI')
              const numero = okJson?.invoice?.numero_fattura
              toast.success(numero ? `Fattura ${numero} generata` : 'Fattura generata', { duration: 3000 })
            }
          } else {
            const errData = await invoiceRes.json()
            const errMsg = errData.message || errData.error || 'Errore sconosciuto'
            logger.warn('[Auto-Gen] ⚠️ Fattura generation failed:', errMsg)

            // If failed due to missing customer data, show popup
            if (errMsg.toLowerCase().includes('dati') || errMsg.toLowerCase().includes('mancant') || errMsg.toLowerCase().includes('missing') || errMsg.toLowerCase().includes('required')) {
              try {
                const bookingForValidation = { ...insertedBooking, user_id: customerId, customer_email: customerInfo?.email, customer_phone: customerInfo?.phone } as unknown as Booking
                const invoiceMissing = (await validateCustomerData(bookingForValidation, true)).filter(f => f !== '__limitation_override_requested__')
                if (invoiceMissing.length > 0) {
                  const custId = customerId || insertedBooking.user_id || insertedBooking.booking_details?.customer?.customerId
                  let custData = {}
                  if (custId) {
                    try {
                      const resp = await authFetch(`/.netlify/functions/get-customer?id=${custId}`)
                      if (resp.ok) {
                        const result = await resp.json()
                        custData = result.customer || { id: custId }
                      }
                    } catch { custData = { id: custId } }
                  }
                  setMissingFields(invoiceMissing)
                  setTempCustomerData(custData)
                  setCurrentValidationBooking(bookingForValidation)
                  setValidationContext('invoice')
                  setShowMissingDataModal(true)
                }
              } catch { /* ignore validation errors */ }
            }
            toast.error(`Fattura non generata: ${errMsg}`, { duration: 8000 })
          }
        } catch (invoiceError) {
          console.error('[Auto-Gen] ⚠️ Failed to generate fattura:', invoiceError)
          toast.error('Errore generazione fattura: ' + (invoiceError instanceof Error ? invoiceError.message : 'sconosciuto'), { duration: 8000 })
        }
      }

      // DR7 Privilege noleggio — fire-and-forget quando il booking diventa
      // "paid" da Modifica → Salva. Backend (utils/dr7Privilege) e'
      // idempotente via dr7_privilege_sent_at, quindi se UnpaidBookingsTab
      // o CarWashBookingsTab triggerano dopo, il backend ignora il duplicato.
      const shouldFirePrivilege = formData.payment_status === 'paid'
        && insertedBooking?.id
        && (!editingId || justMarkedPaid)
      if (shouldFirePrivilege) {
        authFetch('/.netlify/functions/trigger-dr7-privilege', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ bookingId: insertedBooking.id, kind: 'noleggio' }),
        }).catch(() => { /* non-blocking */ })
      }

      // ── Edit flow: send pay-by-link for any remaining balance ──
      // Covers every "customer still owes something" case after an edit:
      //   • Originally fully PAID + price went up     → link for (new - old)
      //   • Originally PARTIAL, admin left paid the   → link for (new - amount_paid)
      //     same 155 but raised total to 250             link for 95
      //   • Originally pending + still pending          → handled by the
      //     earlier "new booking pending" branch (not this one)
      // In short: owedCents = newTotal − alreadyPaid.
      // If owed > 0 AND payment_method is Nexi Pay by Link, fire a link.
      // 2026-05-22 BUG FIX: questa branch generava link anche per Contanti /
      // Bonifico / Carta. La direzione confermava una prenotazione in
      // contanti e il cliente riceveva un link WhatsApp confuso.
      if (editingId && insertedBooking && isNexiPayByLink(formData.payment_method)) {
        try {
          const originalBooking = bookings.find(b => b.id === editingId)
          const newTotalCents = insertedBooking?.price_total || eurToCents(formData.total_amount || '0')

          // Determine the "already paid" amount:
          //   1. form amount_paid when status is partial/paid (admin just set it)
          //   2. original booking_details — tries camelCase amountPaid FIRST
          //      (that's the shape the admin writes at save time, see line 4016),
          //      then snake_case amount_paid as a backup.
          //   3. original booking's price_total if original status was paid
          //   4. 0 fallback
          const origStatus = editingOriginalPaymentStatus
          const origWasPaid = origStatus === 'paid' || origStatus === 'succeeded' || origStatus === 'completed'
          const formPaidCents = formData.amount_paid ? eurToCents(formData.amount_paid) : 0
          const origBd = (originalBooking?.booking_details as Record<string, unknown> | undefined) || {}
          const origBdPaidCents = Number(origBd.amountPaid ?? origBd.amount_paid ?? 0) || 0
          const origTotalCents = originalBooking?.price_total || 0
          const alreadyPaidCents = formPaidCents > 0
            ? formPaidCents
            : (origBdPaidCents > 0 ? origBdPaidCents : (origWasPaid ? origTotalCents : 0))
          logger.log('[EditDiffLink] state:', {
            newTotalCents,
            formPaidCents,
            origBdPaidCents,
            origTotalCents,
            alreadyPaidCents,
            formPaymentStatus: formData.payment_status,
            origPaymentStatus: origStatus,
          })

          // Skip entirely if the admin has now marked the booking as fully paid
          // (no balance outstanding even if total went up — admin recorded the
          // extra as paid, so no link needed). Any other status (pending,
          // partial, unpaid) falls through and we compute the balance.
          if (formData.payment_status === 'paid' && formPaidCents >= newTotalCents) {
            logger.log('[EditDiffLink] Booking marked fully paid — skip pay-by-link')
          } else {

          const diffCents = newTotalCents - alreadyPaidCents
          const diffEur = diffCents / 100
          if (diffCents > 0) {
            logger.log(`[EditDiffLink] Owed €${diffEur.toFixed(2)} (new total €${(newTotalCents/100).toFixed(2)} − already paid €${(alreadyPaidCents/100).toFixed(2)}) — creating pay-by-link`)
            logger.log('[EditDiffLink] Price increased by €' + diffEur.toFixed(2) + ' — creating pay-by-link for the delta')
            const linkRes = await authFetch('/.netlify/functions/nexi-pay-by-link', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                bookingId: insertedBooking.id,
                amount: diffEur,
                customerEmail: customerInfo?.email || '',
                customerName: customerInfo?.full_name || 'Cliente',
                description: `Integrazione noleggio DR7 - ${vehicle?.display_name || ''} - ${customerInfo?.full_name || ''}`,
                expirationHours: 1,
                // Flag this link so the Nexi callback knows to treat the
                // payment as an INTEGRATION of an existing booking
                // (not a first-time payment). It will then:
                //   - add this amount to booking.amount_paid (not overwrite)
                //   - generate a fattura for just this amount (delta invoice)
                //   - regenerate + send the updated contract
                paymentPurpose: 'booking_topup',
              }),
            })
            const linkData = await linkRes.json().catch(() => ({} as any))
            if (linkRes.ok && linkData.paymentUrl) {
              const custPhone = customerInfo?.phone
              if (custPhone) {
                const bookingRef = insertedBooking.id.substring(0, 8).toUpperCase()
                const firstName = (customerInfo?.full_name || 'Cliente').split(' ')[0] || 'Cliente'
                const waRes = await fetch('/.netlify/functions/send-whatsapp-notification', {
                  method: 'POST',
                  headers: { 'Content-Type': 'application/json' },
                  body: JSON.stringify({
                    customPhone: custPhone,
                    booking: {
                      id: insertedBooking.id,
                      service_type: insertedBooking.service_type || 'car_rental',
                    },
                    templateKey: 'payment_link_customer',
                    templateVars: {
                      '{customer_name}': customerInfo?.full_name || firstName,
                      '{nome}': firstName,
                      '{booking_id}': bookingRef,
                      '{booking_ref}': bookingRef,
                      '{amount}': diffEur.toFixed(2),
                      '{total}': diffEur.toFixed(2),
                      '{importo}': diffEur.toFixed(2),
                      '{payment_link}': linkData.paymentUrl,
                      '{link}': linkData.paymentUrl,
                      '{expiry}': '1 ora',
                    },
                  }),
                })
                const waJson = await waRes.json().catch(() => ({} as any))
                if (waJson?.skipped) {
                  toast.error('Link integrazione creato ma template "pro_richiesta_pagamento" mancante — messaggio NON inviato.', { duration: 10000 })
                } else if (!waRes.ok) {
                  toast.error(`Link integrazione creato ma invio WhatsApp fallito: ${waJson?.message || waRes.status}`, { duration: 10000 })
                } else {
                  toast.success(`Link di integrazione per €${diffEur.toFixed(2)} inviato al cliente`)
                }
              } else {
                toast(`Link integrazione €${diffEur.toFixed(2)} creato ma cliente senza telefono: ${linkData.paymentUrl}`, { duration: 12000 })
              }
            } else {
              toast.error(`Errore creazione link integrazione: ${linkData.error || `HTTP ${linkRes.status}`}`, { duration: 10000 })
            }
          } else if (diffCents < 0) {
            logger.log('[EditDiffLink] Already paid > new total (€' + Math.abs(diffEur).toFixed(2) + ' overpaid) — no auto-refund; admin must handle manually')
          } else {
            logger.log('[EditDiffLink] No balance outstanding after edit — no link needed')
          }
          } // end else (not fully paid)
        } catch (err) {
          console.error('[EditDiffLink] Failed:', err)
          toast.error(`Errore link integrazione: ${err instanceof Error ? err.message : 'sconosciuto'}`, { duration: 8000 })
        }
      }

      // Auto-send contract for signature via WhatsApp.
      // Cases that trigger:
      //   - formData.payment_status ∈ {paid, completed, succeeded}
      //       → new paid booking, or edit that stays paid, or transition to paid.
      //   - Edit of a PREVIOUSLY paid booking (even if admin now saves as
      //     Da Saldare to ask for more money): the original customer already
      //     signed the old terms, so they need the updated contract. The
      //     pay-by-link handles the additional payment separately.
      // Cases that DON'T trigger:
      //   - New Da Saldare booking (customer has never paid, not confirmed).
      //   - Edit with an outstanding balance (defer until customer pays delta).
      //   - Conferma Prenotazione ticked su pending booking: il contratto
      //     parte SOLO dopo il pagamento effettivo (non basta confermare
      //     la prenotazione). 2026-05-19: rimosso confirmBooking dalla
      //     condizione perché direzione vuole il contratto post-pagamento.
      //     Il pay-by-link callback (nexi-payment-callback.ts) farà partire
      //     il contratto quando il pagamento arriva davvero.
      const PAID_STATUSES = ['paid', 'completed', 'succeeded']
      const currentlyPaid = PAID_STATUSES.includes(formData.payment_status || '')
      // 2026-05-30: REGOLA DIREZIONE — se "Conferma Prenotazione" è spuntata,
      // il contratto di firma DEVE partire subito al salvataggio, IN AGGIUNTA
      // alla conferma noleggio, QUALUNQUE sia il metodo o lo stato pagamento
      // (anche Da Saldare / Contanti / Pay-by-Link). Confermare = il cliente
      // ha la macchina, quindi deve firmare ora; non si aspetta il pagamento.
      // (Il deferral resta solo per gli EDIT con saldo dovuto, sotto.)
      // 2026-07-15 (direzione): OGNI modifica rimanda SEMPRE al cliente il
      // contratto aggiornato, anche se resta un saldo da pagare (prima il link
      // di firma era rimandato al pagamento sugli edit con saldo). Le NUOVE
      // prenotazioni mantengono il gating originale: link firma solo se pagata o
      // "Conferma Prenotazione" spuntata (post-pagamento parte dal callback Nexi).
      // (editHasBalanceOwed / scheduleChanged restano usati altrove.)
      // 2026-08-02: se la modifica è stata RICONDOTTA (contratto già firmato
      // ristampato sulle nuove condizioni e già inviato via WhatsApp da
      // generate-contract), NON si chiede una nuova firma — come per l'estensione.
      const shouldSendSigningLink = !!insertedBooking?.id
        && !contractReconducted
        && (
          !!editingId                        // qualsiasi modifica → invia sempre il contratto aggiornato
          || currentlyPaid || confirmBooking // nuove: solo se pagata o confermata
          || pianoNuovo                      // 15/12/2026: a rate = il noleggio va firmato insieme all'autorizzazione
        )
      if (contractReconducted) {
        toast.success('Contratto ricondotto e inviato al cliente — già firmato, nessuna nuova firma richiesta', { duration: 6000 })
      }
      if (shouldSendSigningLink && contrattoInAttesa) {
        // 15/12/2026: mancano dati del cliente, il contratto nasce dal popup.
        // Prima il link di firma qui si perdeva in silenzio (o partiva quello
        // vecchio): al cliente arrivava solo l'autorizzazione delle rate.
        firmaDaInviareRef.current = { bookingId: insertedBooking.id, resign: azioneContratto.rifirma, immediato: pianoNuovo }
        toast('Contratto di noleggio NON ancora inviato: completa i dati del cliente (o "Genera comunque") e il link di firma parte da solo.', { duration: 12000, icon: '!' })
      } else if (shouldSendSigningLink) {
        try {
          // Fetch the contract that was just generated for this booking
          const { data: contractForSig } = await supabase
            .from('contracts')
            .select('id, pdf_url, customer_email, booking_id')
            .eq('booking_id', insertedBooking.id)
            .order('created_at', { ascending: false })
            .limit(1)
            .maybeSingle()

          if (contractForSig?.id && contractForSig?.pdf_url) {
            logger.log('[Auto-Gen] Sending contract for signature via WhatsApp:', contractForSig.id)
            // Rifirma decisa da Contratto & Modifiche: il link deve ripartire
            // per TUTTI i firmatari (cliente, 2o guidatore, garante,
            // fideiussori), non solo per chi non risulta gia' firmato.
            const sigRes = await inviaLinkFirma(contractForSig.id, insertedBooking.id, { resign: azioneContratto.rifirma, immediato: pianoNuovo })
            if (sigRes.programmato) {
              // Centralina Pro > Invio contratto: il link partira' piu' tardi.
              toast.success(sigRes.message || 'Invio del contratto programmato', { duration: 6000 })
            } else if (sigRes.ok) {
              logger.log('[Auto-Gen] ✅ Signing link sent via WhatsApp')
              if (editingId) toast.success(azioneContratto.rifirma
                ? `Rifirma richiesta a tutti i firmatari (${azioneContratto.vociRifirma.join(', ')})`
                : 'Nuovo contratto inviato per firma', { duration: 5000 })
              // Garante signing link is now handled by signature-init (multi-signer support)
            } else {
              logger.warn('[Auto-Gen] ⚠️ Signature init failed:', sigRes.errore)
              toast.error(`Link firma non inviato: ${sigRes.errore || 'Errore sconosciuto'}`, { duration: 8000 })
            }
          } else {
            // Surface this to the admin on edit — the expectation is that saving a
            // modification regenerates and resends the contract. If the contract
            // row isn't available yet (generate-contract above failed or returned
            // empty), the admin needs to know so they can retry manually.
            logger.warn('[Auto-Gen] ⚠️ No contract found for booking, skipping signature-init')
            // Non sulle altre nuove: Mare/Aria senza modello avviserebbero a ogni salvataggio.
            if (editingId || pianoNuovo) toast.error('Contratto non trovato, link di firma non inviato — usa il tasto "Rigenera contratto" e poi "Invia contratto" per rispedirlo.', { duration: 10000 })
          }
        } catch (sigError) {
          console.error('[Auto-Gen] ⚠️ Failed to send signing link:', sigError)
          if (editingId) {
            toast.error(`Errore invio contratto: ${sigError instanceof Error ? sigError.message : 'sconosciuto'}`, { duration: 8000 })
          }
        }
      }

      // 15/12/2026 (direzione): a rate = noleggio, vendita e autorizzazione insieme.
      if (venditaNuova && insertedBooking?.id) {
        if (contrattoInAttesa) venditaDaInviareRef.current = insertedBooking.id
        else await inviaVendita(insertedBooking.id)
      }

      setShowForm(false)
      setEditingId(null)
      setNewCustomerMode(false)
      setConfirmBooking(false)
      resetForm()
      await loadData()

      await consumeAllOverrides(insertedBooking?.id)
      toast.success(editingId ? 'Prenotazione aggiornata!' : 'Prenotazione creata!')
    } catch (error) {
      console.error('Failed to save reservation:', error)
      alert('Errore salvataggio prenotazione: ' + (error as Error).message)
    } finally {
      setIsSubmitting(false)
      submitLockRef.current = false
    }
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault()
    // 15/12/2026: piano su IBAN da correggere = lo si dice prima di salvare,
    // altrimenti la prenotazione nasce e le rate no.
    const problemaIban = bozzaRateRef.current?.iban ? erroreIban(bozzaRateRef.current.iban) : null
    if (problemaIban) { toast.error(`Pagamento a rate: ${problemaIban}`); return }
    if (bozzaRateRef.current?.problema) { toast.error(`Pagamento a rate: ${bozzaRateRef.current.problema}`, { duration: 8000 }); return }
    const senzaTelefono = sezioneForm('garante') ? garantiSenzaTelefono(formData) : []
    if (senzaTelefono.length > 0) { setGarantiDaChiamare(senzaTelefono); return }
    // "A rate" senza un piano = nessuno incassa: meglio dirlo prima di salvare.
    const metodoAllApertura = editFormSnapshotRef.current?.payment_method as string | undefined
    if (isARate(formData.payment_method) && !bozzaRateRef.current && !(editingId && (pianiRateAttivi[editingId] || isARate(metodoAllApertura)))) {
      toast.error('Metodo "A rate" ma le rate non sono compilate: completa il riquadro Pagamento a rate o scegli un altro metodo.', { duration: 8000 })
      return
    }
    processBookingSubmission(false)
  }

  function resetForm() {
    setGaranteVeicolo(null)
    bozzaRateRef.current = null
    metodoPrimaDelleRateRef.current = ''
    setRateBoxSessione(n => n + 1)
    setCustomerTier(null)
    aggiornaAutorizzazioneWallet(null)
    autWallet.reset()
    setAutistiRitiro([])
    setAutistiRiconsegna([])
    editFormSnapshotRef.current = null
    editingBookingRef.current = null
    // 04/11/2026: prevendita del form precedente
    prevenditaOriginaleIdRef.current = null
    ultimaPrevenditaPrezzataRef.current = null
    prevenditaToccataRef.current = false
    primaDellaPrevenditaRef.current = null
    setPrevenditaScelta(null)
    setPrevenditeCliente([])
    setPrevenditaCopertura(0)
    kmLimitManualRef.current = false
    setTotalLock(false)
    // 2026-05-18: pulizia stato OTP residuo per evitare auto-resume su
    // form fresca dopo una sessione di approvazioni.
    pendingSubmitRef.current = null
    comboExtraCodesRef.current = []
    comboMessageRef.current = ''
    setFormData({
      customer_id: '',
      vehicle_id: '',
      start_at: '',
      end_at: '',
      pickup_date: '',
      pickup_time: getNext15MinuteTime(),
      return_date: '',
      return_time: '10:00',
      pickup_location: 'dr7_office',
      dropoff_location: 'dr7_office',
      status: 'confirmed',
      source: 'admin',
      total_amount: '0',
      amount_paid: '0',
      km_overage_fee: '', // si popola da Centralina quando si seleziona il veicolo
      payment_status: 'pending',
      // 2026-06-03: default NON pay-by-link (vedi nota sull'initial form). Il
      // link parte solo se l'admin sceglie esplicitamente Nexi Pay by Link.
      payment_method: 'Contanti',
      currency: 'EUR',
      has_second_driver: false,
      second_driver_id: '',
      second_driver_name: '',
      second_driver_surname: '',
      second_driver_codice_fiscale: '',
      second_driver_sesso: '',
      second_driver_indirizzo: '',
      second_driver_cap: '',
      second_driver_citta: '',
      second_driver_provincia: '',
      second_driver_birth_date: '',
      second_driver_birth_place: '',
      second_driver_birth_provincia: '',
      second_driver_phone: '',
      second_driver_email: '',
      second_driver_license_type: '',
      second_driver_license_number: '',
      second_driver_license_issued_by: '',
      second_driver_license_issue_date: '',
      second_driver_license_expiry: '',
      // Kasko & Deposit — l'assicurazione la porta la Centralina Pro
      insurance_option: '',
      kasko_una_volta: null,
      deposit: '0',
      deposit_status: 'da_incassare' as 'da_incassare' | 'incassata' | 'no_cauzione',
      deposit_option_id: '',
      include_cauzione_veicoli: false,
      unlimited_km: false,
      km_limit: DEFAULT_KM_LIMIT,
      vedere_quadro_strumenti: true,
      km_consegna: '',
      carburante_riconsegna: '',
      territorio: null,
      km_package_id: '',
      km_package_qty: 1,
      // Home Delivery & Pickup
      // Noleggio Mare: skipper / patente nautica / passeggeri.
      con_skipper: true,
      patente_nautica: { tipo: '', numero: '', emessa_da: '', rilascio: '', scadenza: '' },
      passengers: [],
      delivery_enabled: false,
      delivery_street: '',
      delivery_city: '',
      delivery_zip: '',
      delivery_province: '',
      delivery_notes: '',
      delivery_fee: '0',
      pickup_enabled: false,
      pickup_street: '',
      pickup_city: '',
      pickup_zip: '',
      pickup_province: '',
      pickup_notes: '',
      pickup_fee: '0',
      notes: '',
      // Experience Services & DR7 Flex
      experience_services: {},
      dr7_flex: false,
      // Cauzione Auto (Vehicle as Security Deposit)
      cauzione_auto: false,
      cauzione_targa: '',
      cauzione_targa_year: '',
      cauzione_targa_brand: '',
      cauzione_targa_model: '',
      cauzione_telaio: '',
      cauzione_proprietario_tipo: 'guidatore' as 'guidatore' | 'diverso',
      garante_customer_id: '',
      garante_nome: '',
      garante_cognome: '',
      garante_codice_fiscale: '',
      garante_sesso: '',
      garante_indirizzo: '',
      garante_cap: '',
      garante_citta: '',
      garante_provincia: '',
      garante_birth_date: '',
      garante_birth_place: '',
      garante_birth_provincia: '',
      garante_phone: '',
      garante_email: '',
      // 2026-05-29: Garante / Fideiussore Solidale reset (max 3).
      garante_count: 0 as 0 | 1 | 2 | 3,
      garante_1_nome_cognome: '',
      garante_1_codice_fiscale: '',
      garante_1_sesso: '',
      garante_1_indirizzo: '',
      garante_1_cap: '',
      garante_1_citta: '',
      garante_1_provincia: '',
      garante_1_data_nascita: '',
      garante_1_citta_nascita: '',
      garante_1_provincia_nascita: '',
      garante_1_telefono: '',
      garante_1_email: '',
      garante_2_nome_cognome: '',
      garante_2_codice_fiscale: '',
      garante_2_sesso: '',
      garante_2_indirizzo: '',
      garante_2_cap: '',
      garante_2_citta: '',
      garante_2_provincia: '',
      garante_2_data_nascita: '',
      garante_2_citta_nascita: '',
      garante_2_provincia_nascita: '',
      garante_2_telefono: '',
      garante_2_email: '',
      garante_3_nome_cognome: '',
      garante_3_codice_fiscale: '',
      garante_3_sesso: '',
      garante_3_indirizzo: '',
      garante_3_cap: '',
      garante_3_citta: '',
      garante_3_provincia: '',
      garante_3_data_nascita: '',
      garante_3_citta_nascita: '',
      garante_3_provincia_nascita: '',
      garante_3_telefono: '',
      garante_3_email: '',
      km_packages: {},
    })
    setNewCustomerData({
      tipo_cliente: 'persona_fisica',
      nome: '',
      cognome: '',
      codice_fiscale: '',
      sesso: '',
      data_nascita: '',
      luogo_nascita: '',
      numero_civico: '',
      codice_postale: '',
      citta_residenza: '',
      provincia_residenza: '',
      pec: '',
      denominazione: '',
      partita_iva: '',
      codice_destinatario: '',
      codice_univoco_pa: '',
      codice_fiscale_pa: '',
      ente_o_ufficio: '',
      citta: '',
      nazione: 'Italia',
      telefono: '',
      email: '',
      indirizzo: '',
      driver_license_number: '',
      patente: ''
    })
  }

  // ── Meteo live (2026-08-22) ────────────────────────────────────────────
  // Il bottone "Allerta Meteo" inviava alla cieca: nessuna lettura del meteo,
  // quindi partiva anche col sole. Ora legge la stessa sorgente Open-Meteo del
  // cron (weather-now -> weather-source) e mostra le condizioni prima di
  // inviare. Nessun blocco: se non piove avvisa, ma l'invio resta possibile.
  const [meteo, setMeteo] = useState<MeteoLive | null>(null)
  const [meteoLoading, setMeteoLoading] = useState(false)
  const [meteoAuto, setMeteoAuto] = useState<boolean | null>(null)
  // Selettore citta': Olbia, Cagliari, Alghero... Geocoding gratuito Open-Meteo.
  const [meteoCittaOpen, setMeteoCittaOpen] = useState(false)
  const [meteoCittaQuery, setMeteoCittaQuery] = useState('')
  const [meteoCittaResults, setMeteoCittaResults] = useState<MeteoCitta[]>([])
  const [meteoCittaBusy, setMeteoCittaBusy] = useState(false)

  // 31/08/2026: la tab serve tutti i business (serviceType). Il meteo che
  // guarda, i clienti che avvisa e le soglie che applica sono quelli del
  // business aperto, non piu' sempre quelli del Noleggio Terra.
  const meteoBusiness = meteoBusinessOfServiceType(serviceType)
  const meteoTemplateLegacy = meteoBusiness === 'mare' ? 'pro_allerta_meteo_mare' : meteoBusiness === 'terra' ? 'pro_allerta_meteo' : null

  const loadMeteo = async () => {
    setMeteoLoading(true)
    try {
      const res = await fetch(`/.netlify/functions/weather-now?business=${meteoBusiness}`)
      setMeteo(res.ok ? await res.json() : { available: false })
    } catch {
      setMeteo({ available: false })
    } finally {
      setMeteoLoading(false)
    }
  }

  // Stato "Automatico" di QUESTO business: lo dice meteo_config.attiva della
  // sua riga di Centralina. Se non e' mai stato scelto valgono i vecchi toggle
  // "Cron ON" dei template (li avevano solo Terra e Mare).
  const loadMeteoAuto = async () => {
    try {
      const cfg = await loadMeteoConfigClient(meteoBusiness)
      if (typeof cfg.attiva === 'boolean') { setMeteoAuto(cfg.attiva); return }
      if (!meteoTemplateLegacy) { setMeteoAuto(false); return }
      const { data } = await supabase
        .from('system_messages')
        .select('message_key, is_enabled, cron_approved')
        .eq('message_key', meteoTemplateLegacy)
      const on = (data || []).some((r: { is_enabled?: boolean; cron_approved?: boolean }) =>
        r.is_enabled !== false && r.cron_approved === true)
      setMeteoAuto(on)
    } catch {
      setMeteoAuto(null)
    }
  }

  useEffect(() => {
    loadMeteo()
    loadMeteoAuto()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // Ricerca citta' con debounce: si interroga il geocoder solo quando l'utente
  // smette di digitare, non a ogni tasto.
  useEffect(() => {
    const q = meteoCittaQuery.trim()
    if (!meteoCittaOpen || q.length < 2) { setMeteoCittaResults([]); return }
    const t = setTimeout(async () => {
      setMeteoCittaBusy(true)
      try {
        const res = await fetch(`/.netlify/functions/weather-now?q=${encodeURIComponent(q)}`)
        const d = await res.json()
        setMeteoCittaResults(res.ok ? (d.results || []) : [])
      } catch {
        setMeteoCittaResults([])
      } finally {
        setMeteoCittaBusy(false)
      }
    }, 350)
    return () => clearTimeout(t)
  }, [meteoCittaQuery, meteoCittaOpen])

  const handleSelectMeteoCitta = async (loc: MeteoCitta) => {
    setMeteoCittaBusy(true)
    try {
      const res = await authFetch('/.netlify/functions/weather-now', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ business: meteoBusiness, location: { name: loc.name, lat: loc.lat, lon: loc.lon, admin1: loc.admin1 } }),
      })
      const d = await res.json()
      if (!res.ok || !d.success) throw new Error(d.error || 'Salvataggio non riuscito')
      toast.success(`Allerta meteo impostata su ${loc.label || loc.name}`)
      setMeteoCittaOpen(false)
      setMeteoCittaQuery('')
      setMeteoCittaResults([])
      await loadMeteo()
    } catch (e) {
      toast.error('Errore: ' + (e instanceof Error ? e.message : 'Riprova'))
    } finally {
      setMeteoCittaBusy(false)
    }
  }

  const handleToggleMeteoAuto = async () => {
    const newVal = !meteoAuto
    const cfg = await loadMeteoConfigClient(meteoBusiness)
    const luogo = meteo?.location?.label || meteo?.luogo || 'la citta\' configurata'
    const criterio = cfg.criterio === 'pioggia' ? 'pioggia' : cfg.criterio === 'vento' ? 'vento forte' : 'pioggia o vento forte'
    const ok = window.confirm(newVal
      ? `Attivare l'invio AUTOMATICO dell'allerta meteo per ${METEO_BUSINESS_LABELS[meteoBusiness]}?\n\n`
        + `Ogni ora il sistema controlla la previsione di ${luogo} e, se e' prevista ${criterio} `
        + `almeno di livello ${METEO_LIVELLO_LABELS[cfg.livello_minimo]} nelle ${cfg.ore_avanti} ore successive, `
        + `avvisa i clienti esposti. Una sola volta per episodio, solo tra le ${String(cfg.ora_inizio).padStart(2, '0')}:00 e le ${String(cfg.ora_fine).padStart(2, '0')}:00.\n\n`
        + 'Soglie e criterio si cambiano in Centralina Pro > Allerta Meteo.'
      : "Disattivare l'invio automatico?\n\nL'allerta meteo partira' solo quando la invii a mano con il bottone Allerta Meteo.")
    if (!ok) return
    try {
      // La scelta vive nella riga di Centralina del business: cosi' accendere
      // il Mare non accende anche Terra (i due condividevano i template).
      await saveMeteoConfigClient(meteoBusiness, { ...cfg, attiva: newVal })
      // Terra e Mare: si allinea anche il vecchio toggle "Cron ON" del loro
      // template, altrimenti Messaggi di Sistema Pro mostra un altro stato.
      // Solo cron_approved: `is_automatic` autorizzerebbe pure lo scheduler
      // generico dei messaggi programmati (incidente del 26/08/2026).
      if (meteoTemplateLegacy && cfg.template_key === meteoTemplateLegacy) {
        await supabase
          .from('system_messages')
          .update({ cron_approved: newVal, updated_at: new Date().toISOString() })
          .eq('message_key', meteoTemplateLegacy)
      }
      setMeteoAuto(newVal)
      toast.success(newVal ? 'Allerta meteo automatica ATTIVA' : 'Allerta meteo in modalita\' manuale')
    } catch (e) {
      toast.error('Errore: ' + (e instanceof Error ? e.message : 'Riprova'))
    }
  }

  // Allerta Meteo — invia un avviso WhatsApp a tutti i clienti con un noleggio
  // auto attualmente in corso. Il testo è editabile da Messaggi di Sistema Pro
  // (chiave pro_allerta_meteo). Prima chiediamo un preview (nessun invio) per
  // mostrare all'admin quanti/quali clienti riceveranno il messaggio.
  const handleAllertaMeteo = async (testOnly = false) => {
    try {
      const prevRes = await authFetch('/.netlify/functions/send-weather-alert', {
        method: 'POST',
        body: JSON.stringify({ business: meteoBusiness, preview: true, testOnly }),
      })
      const prevData = await prevRes.json()
      if (!prevRes.ok) {
        toast.error('Errore nel calcolo dei destinatari: ' + (prevData.error || 'Riprova'))
        return
      }
      const recipients: { name: string; vehicle: string }[] = prevData.recipients || []
      const count: number = prevData.count ?? recipients.length
      if (count === 0) {
        toast(testOnly ? 'Nessun noleggio in corso con targa TEST' : `Nessun cliente esposto adesso su ${METEO_BUSINESS_LABELS[meteoBusiness]}`, { icon: 'ℹ️' })
        return
      }
      const lista = recipients
        .map(r => [r.vehicle, r.name].filter(Boolean).join(' '))
        .filter(Boolean)
        .join(', ')
      // Legge il meteo REALE prima di chiedere conferma, cosi' l'operatore vede
      // cosa sta per succedere. Se il meteo non risponde si invia lo stesso.
      // Il meteo letto e' quello del BUSINESS aperto, con le sue soglie: la
      // riga di conferma dice il livello raggiunto, non un generico "piove".
      let meteoRiga = ''
      try {
        const wRes = await fetch(`/.netlify/functions/weather-now?business=${meteoBusiness}`)
        const w: MeteoLive = wRes.ok ? await wRes.json() : { available: false }
        if (w.available) {
          setMeteo(w)
          meteoRiga = `Meteo ${w.luogo || 'Cagliari'} ora: ${w.labelNow}\n`
            + `Prossime ${w.soglie?.oreAvanti ?? 3} ore: ${w.label}\n`
            + (w.valutazione ? `Livello ${w.valutazione.livelloLabel || w.valutazione.livello} — ${w.valutazione.motivo || ''}\n` : '')
            + (w.valutazione?.supera === false ? '\nATTENZIONE: sotto la soglia di invio configurata. Invii lo stesso?\n' : '')
            + '\n'
        }
      } catch { /* meteo non disponibile: si prosegue */ }

      const ok = window.confirm(
        (testOnly ? '[TEST — solo targhe TEST] ' : '') +
        meteoRiga +
        `Inviare l'allerta meteo di ${METEO_BUSINESS_LABELS[meteoBusiness]} a ${count} ${count === 1 ? 'cliente' : 'clienti'}?` +
        (lista ? `\n\n${lista}` : '')
      )
      if (!ok) return

      toast.loading('Invio allerta meteo in corso...')
      const sendRes = await authFetch('/.netlify/functions/send-weather-alert', {
        method: 'POST',
        body: JSON.stringify({ business: meteoBusiness, testOnly }),
      })
      const sendData = await sendRes.json()
      toast.dismiss()
      if (!sendRes.ok || !sendData.success) {
        toast.error('Errore invio allerta meteo: ' + (sendData.error || 'Riprova'))
        return
      }
      const sent: number = sendData.sent ?? 0
      const failed: number = sendData.failed ?? 0
      toast.success(
        `Allerta meteo inviata a ${sent} ${sent === 1 ? 'cliente' : 'clienti'}` +
        (failed > 0 ? ` (${failed} non riusciti)` : '')
      )
    } catch (e) {
      toast.dismiss()
      toast.error('Errore invio allerta meteo: ' + (e instanceof Error ? e.message : 'Riprova'))
    }
  }

  if (loading) {
    return <ScheletroPagina card={4} righe={8} colonne={7} />
  }

  return (
    <>
      <style>{scrollbarStyle}</style>
      <div className="space-y-4">
        {/* Premium dashboard header: title + KPI stat cards */}
        <ReservationsDashboardHeader
          bookings={bookings}
          viewMode={viewMode}
          serviceType={serviceType}
          onNewBooking={() => { resetForm(); setEditingId(null); newSession('booking_create'); setShowForm(true) }}
          onNewUscita={() => { setEditUscitaGroupId(null); setShowUscita(true) }}
          onAllertaMeteo={() => handleAllertaMeteo(false)}
          onAllertaMeteoTest={() => handleAllertaMeteo(true)}
          meteo={meteo}
          meteoLoading={meteoLoading}
          meteoAuto={meteoAuto}
          onMeteoRefresh={loadMeteo}
          onMeteoToggleAuto={handleToggleMeteoAuto}
          meteoCittaOpen={meteoCittaOpen}
          onMeteoCittaOpen={setMeteoCittaOpen}
          meteoCittaQuery={meteoCittaQuery}
          onMeteoCittaQuery={setMeteoCittaQuery}
          meteoCittaResults={meteoCittaResults}
          meteoCittaBusy={meteoCittaBusy}
          onMeteoCittaSelect={handleSelectMeteoCitta}
        />

        {/* Search Bar */}
        <BarraRicerca
          className="w-full mb-4"
          value={bookingSearchQuery}
          onChange={setBookingSearchQuery}
          placeholder="Cerca per codice prenotazione, nome, email, telefono, targa o veicolo..."
        />

        {/* 2026-06-01: filtro periodo per pickup_date — DD/MM/YYYY a DD/MM/YYYY */}
        <div className="mb-4">
          <DateRangeFilter value={bookingDateRange} onChange={setBookingDateRange} />
        </div>

        {/* Quick Edit Customer Modal */}
        <NewClientModal
          isOpen={editModalOpen}
          onClose={() => setEditModalOpen(false)}
          initialData={customerToEdit}
          onClientCreated={async (newClientId) => {
            await loadData()

            // NEW: Resume booking creation flow if context is 'booking'
            if (validationContext === 'booking' && newClientId) {
              logger.log('[ReservationsTab] NewClientModal finished. Resuming booking with:', newClientId)
              setFormData(prev => ({ ...prev, customer_id: newClientId }))
              // Small delay to ensure state updates
              setTimeout(() => {
                processBookingSubmission(true, newClientId)
              }, 100)
              return
            }

            // If we were validating a booking for contract/invoice (existing booking)
            if (currentValidationBooking && newClientId) {
              try {
                const { error } = await supabase
                  .from('bookings')
                  .update({
                    user_id: newClientId,
                    // Update denormalized fields too
                    customer_name: customerToEdit?.full_name || customerToEdit?.nome + ' ' + customerToEdit?.cognome,
                  })
                  .eq('id', currentValidationBooking.id)

                if (!error) {
                  // Fetch fresh and retry
                  const { data: fresh } = await supabase.from('bookings').select('*').eq('id', currentValidationBooking.id).single()
                  if (fresh) {
                    if (validationContext === 'invoice') handleGenerateInvoice(fresh)
                    else handleGenerateContract(fresh, true)
                  }
                }
              } catch (e) {
                console.error('Error auto-linking new client:', e)
              }
            }
          }}
        />

        {/* Penalty Modal */}
        {selectedBookingForPenalty && (
          <PenaltyModal
            isOpen={penaltyModalOpen}
            serviceType={serviceType}
            booking={{
              id: selectedBookingForPenalty.id,
              customer_name: selectedBookingForPenalty.customer_name || 'Cliente',
              customer_id: selectedBookingForPenalty.booking_details?.customer?.customerId || undefined,
              user_id: selectedBookingForPenalty.user_id || undefined,
              vehicle_name: selectedBookingForPenalty.vehicle_name || undefined,
              // 01/09/2026 — senza questi tre campi la modale non poteva
              // leggere `vehicles.category` e restava prigioniera della
              // categoria fotografata in booking_details.
              vehicle_id: selectedBookingForPenalty.vehicle_id || undefined,
              vehicle_plate: selectedBookingForPenalty.vehicle_plate || undefined,
              vehicle_category: (selectedBookingForPenalty as { vehicle_category?: string | null }).vehicle_category || undefined,
              km_overage_fee: selectedBookingForPenalty.km_overage_fee,
              booking_details: selectedBookingForPenalty.booking_details || undefined,
            }}
            onClose={() => {
              setPenaltyModalOpen(false)
              setSelectedBookingForPenalty(null)
            }}
            onSuccess={() => {
              loadData()
            }}
            onEditCustomer={(customerId) => {
              openEditCustomer(customerId)
              setPenaltyModalOpen(false)
            }}
          />
        )}

        {/* Danni Modal */}
        {selectedBookingForDanni && (
          <DanniModal
            isOpen={danniModalOpen}
            serviceType={serviceType}
            booking={{
              id: selectedBookingForDanni.id,
              customer_name: selectedBookingForDanni.customer_name || 'Cliente',
              customer_id: selectedBookingForDanni.booking_details?.customer?.customerId || selectedBookingForDanni.booking_details?.customer_id || undefined,
              user_id: selectedBookingForDanni.user_id || undefined,
              customer_email: selectedBookingForDanni.customer_email || selectedBookingForDanni.booking_details?.customer?.email || undefined,
              customer_phone: selectedBookingForDanni.customer_phone || selectedBookingForDanni.booking_details?.customer?.phone || undefined,
              vehicle_name: selectedBookingForDanni.vehicle_name || undefined,
              // 01/09/2026 — senza questi tre campi la modale non poteva
              // leggere `vehicles.category` e restava prigioniera della
              // categoria fotografata in booking_details.
              vehicle_id: selectedBookingForDanni.vehicle_id || undefined,
              vehicle_plate: selectedBookingForDanni.vehicle_plate || undefined,
              vehicle_category: (selectedBookingForDanni as { vehicle_category?: string | null }).vehicle_category || undefined,
              // Mancava del tutto: senza, la modale non aveva nessuna
              // fonte per la categoria e mostrava sempre "sconosciuta".
              booking_details: selectedBookingForDanni.booking_details || undefined,
            }}
            onClose={() => {
              setDanniModalOpen(false)
              setSelectedBookingForDanni(null)
            }}
            onSuccess={() => {
              loadData()
            }}
            onEditCustomer={(customerId) => {
              openEditCustomer(customerId)
              setDanniModalOpen(false)
            }}
          />
        )}

        {/* 20/10/2026: Segna rientrata */}
        <SegnaRientrataModal
          booking={rientroBooking ? {
            id: rientroBooking.id,
            customer_name: rientroBooking.customer_name || 'Cliente',
            vehicle_name: rientroBooking.vehicle_name,
            vehicle_plate: rientroBooking.vehicle_plate || undefined,
            pickup_date: rientroBooking.pickup_date,
            dropoff_date: rientroBooking.dropoff_date,
          } : null}
          onClose={() => setRientroBooking(null)}
          onDone={() => void loadData()}
        />

        {/* Combined Danni & Penali Modal */}
        {selectedBookingForDanniPenali && (
          <DanniPenaliModal
            isOpen={danniPenaliModalOpen}
            serviceType={serviceType}
            initialTab={danniPenaliInitialTab}
            booking={{
              id: selectedBookingForDanniPenali.id,
              customer_name: selectedBookingForDanniPenali.customer_name || 'Cliente',
              customer_id: selectedBookingForDanniPenali.booking_details?.customer?.customerId || selectedBookingForDanniPenali.booking_details?.customer_id || undefined,
              user_id: selectedBookingForDanniPenali.user_id || undefined,
              customer_email: selectedBookingForDanniPenali.customer_email || selectedBookingForDanniPenali.booking_details?.customer?.email || undefined,
              customer_phone: selectedBookingForDanniPenali.customer_phone || selectedBookingForDanniPenali.booking_details?.customer?.phone || undefined,
              vehicle_name: selectedBookingForDanniPenali.vehicle_name || undefined,
              // 01/09/2026 — senza questi tre campi la modale non poteva
              // leggere `vehicles.category` e restava prigioniera della
              // categoria fotografata in booking_details.
              vehicle_id: selectedBookingForDanniPenali.vehicle_id || undefined,
              vehicle_plate: selectedBookingForDanniPenali.vehicle_plate || undefined,
              vehicle_category: (selectedBookingForDanniPenali as { vehicle_category?: string | null }).vehicle_category || undefined,
              km_overage_fee: selectedBookingForDanniPenali.km_overage_fee,
              booking_details: selectedBookingForDanniPenali.booking_details || undefined,
            }}
            onClose={() => {
              setDanniPenaliModalOpen(false)
              setSelectedBookingForDanniPenali(null)
            }}
            onSuccess={() => {
              loadData()
            }}
            onEditCustomer={(customerId) => {
              openEditCustomer(customerId)
              setDanniPenaliModalOpen(false)
            }}
          />
        )}

        {/* Limitation Override Modal (OTP director approval).
            showNotes: campo note operatore opzionale, mostrato per tutti i
            gate Salva-time. Se compilato il testo arriva nell'email a
            direzione e nel log attività. */}
        <LimitationOverrideModal
          isOpen={limitationState.isOpen}
          limitationCode={limitationState.limitationCode}
          limitationMessage={limitationState.limitationMessage}
          actionContext={limitationState.actionContext}
          draftSessionId={draftSessionId}
          flowType={flowType}
          details={
            // Mostriamo i dettagli per OGNI gate OTP cosi' la direzione
            // vede sempre cliente / veicolo / date / importi nella mail.
            // Se il flusso ha gia' settato overrideDetails (combo Salva,
            // gate driver, gate slot) usiamo quelli; altrimenti
            // costruiamo al volo le righe base dallo stato corrente.
            limitationState.isOpen
              ? (limitationState.limitationCode === 'booking.delete' && dettagliCancellazione
                ? dettagliCancellazione
                : overrideDetails && overrideDetails.length > 0
                  ? overrideDetails
                  : buildOverrideDetailsBase([
                      { label: 'Motivo richiesta', value: limitationState.limitationMessage || '' },
                    ]))
              : undefined
          }
          showNotes={[
            'paid_rental_modify',
            'out_of_office_hours',
            'tier1_no_cauzione',
            'no_cauzione_rca_only',
            'driver_blocked',
          ].includes(limitationState.limitationCode)}
          onClose={closeLimitation}
          onCancel={() => {
            // X = abort save and go back to the form. The booking values the
            // operator typed stay intact; nothing is persisted.
            pendingSubmitRef.current = null
            comboExtraCodesRef.current = []
            comboMessageRef.current = ''
            setOverrideDetails(undefined)
            cancelLimitation()
          }}
          onOverrideApproved={(overrideId, notes) => {
            handleOverrideApproved(overrideId, notes)
            // Combo OTP: una sola autorizzazione copre tutti i gate scattati.
            const extras = comboExtraCodesRef.current
            if (extras.length > 0) {
              markCodesApproved(extras, overrideId, comboMessageRef.current || '')
              comboExtraCodesRef.current = []
              comboMessageRef.current = ''
            }
          }}
        />

        <UscitaStraordinariaModal
          open={showUscita}
          editGroupId={editUscitaGroupId}
          onClose={() => { setShowUscita(false); setEditUscitaGroupId(null) }}
          vehicles={vehicles}
          serviceType={serviceType}
          onSaved={() => loadData()}
        />

        {showForm && (
          <form ref={bookingFormRef} onSubmit={handleSubmit} className="p-4 sm:p-6 rounded-lg mb-6 border border-theme-border/30">
            <h3 className="text-lg sm:text-xl font-semibold text-dr7-gold mb-4">
              {editingId ? 'Modifica Prenotazione' : 'Nuova Prenotazione'}
            </h3>

            {/* Active override badges */}
            {activeOverrides.length > 0 && (
              <div className="mb-4 space-y-1">
                {activeOverrides.map((o) => (
                  <div key={o.overrideId} className="flex items-center gap-2 px-3 py-1.5 bg-amber-500/10 border border-amber-500/30 rounded-lg text-xs">
                    <svg className="w-3.5 h-3.5 text-amber-400 flex-shrink-0" fill="currentColor" viewBox="0 0 20 20">
                      <path fillRule="evenodd" d="M8.257 3.099c.765-1.36 2.722-1.36 3.486 0l5.58 9.92c.75 1.334-.213 2.98-1.742 2.98H4.42c-1.53 0-2.493-1.646-1.743-2.98l5.58-9.92zM11 13a1 1 0 11-2 0 1 1 0 012 0zm-1-8a1 1 0 00-1 1v3a1 1 0 002 0V6a1 1 0 00-1-1z" clipRule="evenodd" />
                    </svg>
                    <span className="text-amber-300">Limitazione bypassata con autorizzazione OTP:</span>
                    <span className="text-theme-text-muted font-mono">{o.limitationCode}</span>
                  </div>
                ))}
              </div>
            )}

            {/* Booking Type Selection - Mobile Optimized */}
            {/* Customer Selection - Mobile Optimized */}
            <div className="mb-4 sm:mb-6 p-3 sm:p-4  rounded-lg border border-theme-border">
              {/* 17/09/2026 (direzione): 1° guidatore obbligatorio. La fascia non si
                  sceglie a mano: la calcola il gestionale (badge sotto il cliente). */}
              <h4 className="mb-4 text-theme-text-primary font-semibold">
                1° Guidatore <span className="text-red-500">*</span>
                <span className="ml-2 text-xs font-normal text-theme-text-muted">obbligatorio</span>
              </h4>
              <div className="border-b border-theme-border pb-4">
                <div className="flex flex-wrap items-center gap-3 mb-4">
                  <button
                    type="button"
                    onClick={() => setNewCustomerMode(false)}
                    className={`px-4 py-2 min-h-[44px] rounded-full ${!newCustomerMode ? 'bg-dr7-gold text-white font-semibold' : 'bg-theme-bg-tertiary text-theme-text-secondary hover:bg-theme-bg-hover'}`}
                  >
                    Seleziona Cliente
                  </button>
                  <button
                    type="button"
                    onClick={() => setNewCustomerMode(true)}
                    className={`px-4 py-2 min-h-[44px] rounded-full ${newCustomerMode ? 'bg-dr7-gold text-white font-semibold' : 'bg-theme-bg-tertiary text-theme-text-secondary hover:bg-theme-bg-hover'}`}
                  >
                    Nuovo Cliente
                  </button>
                </div>

                {newCustomerMode ? (
                  <div className="space-y-4">
                    <Select
                      label="Tipo Cliente"
                      required
                      value={newCustomerData.tipo_cliente}
                      onChange={(e) => setNewCustomerData({ ...newCustomerData, tipo_cliente: e.target.value as typeof newCustomerData.tipo_cliente })}
                      options={[
                        { value: 'persona_fisica', label: 'Persona Fisica' },
                        { value: 'azienda', label: 'Azienda' },
                        { value: 'pubblica_amministrazione', label: 'Pubblica Amministrazione' }
                      ]}
                    />

                    <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                      {/* Common fields for ALL types */}
                      <Select
                        label="Nazione"
                        required
                        value={newCustomerData.nazione}
                        onChange={(e) => setNewCustomerData({ ...newCustomerData, nazione: e.target.value })}
                        options={[
                          { value: 'Italia', label: 'Italia' },
                          { value: 'Francia', label: 'Francia' },
                          { value: 'Germania', label: 'Germania' },
                          { value: 'Spagna', label: 'Spagna' },
                          { value: 'Regno Unito', label: 'Regno Unito' },
                          { value: 'Altro', label: 'Altro' }
                        ]}
                      />

                      {/* Type-specific fields */}
                      {newCustomerData.tipo_cliente === 'persona_fisica' && (
                        <>
                          <Input label="Nome *" required value={newCustomerData.nome} onChange={(e) => setNewCustomerData({ ...newCustomerData, nome: e.target.value })} />
                          <Input label="Cognome *" required value={newCustomerData.cognome} onChange={(e) => setNewCustomerData({ ...newCustomerData, cognome: e.target.value })} />
                          <div className="flex gap-2 items-end">
                            <div className="flex-1">
                              <Input label="Codice Fiscale *" required value={newCustomerData.codice_fiscale} onChange={(e) => {
                                const val = e.target.value.toUpperCase()
                                // Auto-decode when 16 chars entered
                                if (val.length === 16) {
                                  const decoded = decodificaCodiceFiscale(val)
                                  if (decoded) {
                                    setNewCustomerData(prev => ({
                                      ...prev,
                                      codice_fiscale: val,
                                      data_nascita: decoded.data_nascita,
                                      sesso: decoded.sesso,
                                      luogo_nascita: decoded.luogo_nascita,
                                    }))
                                    toast.success('Dati estratti dal CF')
                                    return
                                  }
                                }
                                setNewCustomerData(prev => ({ ...prev, codice_fiscale: val }))
                              }} />
                            </div>
                            <CalcolaCFButton
                              className="px-3 py-2 mb-[1px] bg-dr7-gold hover:bg-dr7-gold/80 text-white text-xs font-medium rounded whitespace-nowrap transition-colors"
                              config={{
                                getCognome: () => newCustomerData.cognome,
                                getNome: () => newCustomerData.nome,
                                getDataNascita: () => newCustomerData.data_nascita,
                                getSesso: () => newCustomerData.sesso,
                                getLuogoNascita: () => newCustomerData.luogo_nascita,
                                getCodiceFiscale: () => newCustomerData.codice_fiscale,
                                setCodiceFiscale: (v) => setNewCustomerData(p => ({ ...p, codice_fiscale: v })),
                                setSesso: (v) => setNewCustomerData(p => ({ ...p, sesso: v as '' | 'M' | 'F' })),
                                setDataNascita: (v) => setNewCustomerData(p => ({ ...p, data_nascita: v })),
                                setLuogoNascita: (v) => setNewCustomerData(p => ({ ...p, luogo_nascita: v })),
                                setProvinciaNascita: (v) => setNewCustomerData(p => ({ ...p, provincia_nascita: v })),
                              }}
                            />
                          </div>
                          <Input label="Data di Nascita *" type="date" value={newCustomerData.data_nascita} onChange={(e) => setNewCustomerData({ ...newCustomerData, data_nascita: e.target.value })} />
                          <Input label="Luogo di Nascita *" value={newCustomerData.luogo_nascita} onChange={(e) => setNewCustomerData({ ...newCustomerData, luogo_nascita: e.target.value })} />
                          <Select label="Sesso *" value={newCustomerData.sesso} onChange={(e) => setNewCustomerData({ ...newCustomerData, sesso: e.target.value as '' | 'M' | 'F' })} options={[{ value: '', label: 'Seleziona...' }, { value: 'M', label: 'Maschio' }, { value: 'F', label: 'Femmina' }]} />
                          <Input label="Numero Civico" value={newCustomerData.numero_civico} onChange={(e) => setNewCustomerData({ ...newCustomerData, numero_civico: e.target.value })} />
                          <Input label="Città di Residenza *" required value={newCustomerData.citta_residenza} onChange={(e) => setNewCustomerData({ ...newCustomerData, citta_residenza: e.target.value })} />
                          <Input label="CAP *" required value={newCustomerData.codice_postale} onChange={(e) => setNewCustomerData({ ...newCustomerData, codice_postale: e.target.value })} />
                          <Input label="Provincia *" required value={newCustomerData.provincia_residenza} onChange={(e) => setNewCustomerData({ ...newCustomerData, provincia_residenza: e.target.value.toUpperCase() })} />
                          <Input label="PEC" type="email" value={newCustomerData.pec} onChange={(e) => setNewCustomerData({ ...newCustomerData, pec: e.target.value })} />
                          <Input label="Patente" value={newCustomerData.driver_license_number} onChange={(e) => setNewCustomerData({ ...newCustomerData, driver_license_number: e.target.value })} />
                        </>
                      )}

                      {newCustomerData.tipo_cliente === 'azienda' && (
                        <>
                          <Input label="Denominazione *" required value={newCustomerData.denominazione} onChange={(e) => setNewCustomerData({ ...newCustomerData, denominazione: e.target.value })} />
                          <Input label="Partita IVA *" required value={newCustomerData.partita_iva} onChange={(e) => setNewCustomerData({ ...newCustomerData, partita_iva: e.target.value })} />
                          <Input label="Codice Fiscale" value={newCustomerData.codice_fiscale} onChange={(e) => setNewCustomerData({ ...newCustomerData, codice_fiscale: e.target.value })} />
                          <Input label="Codice Destinatario" value={newCustomerData.codice_destinatario} onChange={(e) => setNewCustomerData({ ...newCustomerData, codice_destinatario: e.target.value })} />
                          <Input label="PEC" type="email" value={newCustomerData.pec} onChange={(e) => setNewCustomerData({ ...newCustomerData, pec: e.target.value })} />
                        </>
                      )}

                      {newCustomerData.tipo_cliente === 'pubblica_amministrazione' && (
                        <>
                          <Input label="Codice Univoco *" required value={newCustomerData.codice_univoco_pa} onChange={(e) => setNewCustomerData({ ...newCustomerData, codice_univoco_pa: e.target.value })} />
                          <Input label="Codice Fiscale *" required value={newCustomerData.codice_fiscale_pa} onChange={(e) => setNewCustomerData({ ...newCustomerData, codice_fiscale_pa: e.target.value })} />
                          <Input label="Ente o Ufficio *" required value={newCustomerData.ente_o_ufficio} onChange={(e) => setNewCustomerData({ ...newCustomerData, ente_o_ufficio: e.target.value })} />
                          <Input label="Città *" required value={newCustomerData.citta} onChange={(e) => setNewCustomerData({ ...newCustomerData, citta: e.target.value })} />
                          <Input label="PEC" type="email" value={newCustomerData.pec} onChange={(e) => setNewCustomerData({ ...newCustomerData, pec: e.target.value })} />
                        </>
                      )}

                      {/* Common mandatory fields */}
                      <Input label="Telefono *" type="tel" required value={newCustomerData.telefono} onChange={(e) => setNewCustomerData({ ...newCustomerData, telefono: e.target.value })} />
                      <Input label="Email *" type="email" required value={newCustomerData.email} onChange={(e) => setNewCustomerData({ ...newCustomerData, email: e.target.value })} />
                      <div className="md:col-span-2">
                        {/* 2026-08-17: per un'azienda questo campo E' la sede
                            legale (una sola stringa: via, CAP, comune, prov.).
                            Chiamarlo "Indirizzo" faceva salvare l'indirizzo
                            aziendale in un campo della persona fisica, e la
                            fattura poi non lo trovava. */}
                        <Input
                          label={newCustomerData.tipo_cliente === 'azienda' ? 'Sede Legale *' : 'Indirizzo *'}
                          required
                          placeholder={newCustomerData.tipo_cliente === 'azienda' ? 'Via Roma 12, 09100 Cagliari (CA)' : undefined}
                          value={newCustomerData.indirizzo}
                          onChange={(e) => setNewCustomerData({ ...newCustomerData, indirizzo: e.target.value })}
                        />
                      </div>
                    </div>
                    {/* 17/09/2026 (direzione): residenza sotto la fascia, automatica e non
                        modificabile — la sanno gia' i dati del cliente. */}
                    {(formData.customer_id || newCustomerMode) && (
                      <div className={`mt-2 px-3 py-2 rounded-lg flex items-center gap-2 border ${!customerProvincia ? 'bg-theme-bg-tertiary/40 border-theme-border' : isResidenteSardegna ? 'bg-green-900/20 border-green-600/50' : 'bg-amber-900/20 border-amber-600/50'}`}>
                        <span className={`text-xs font-bold px-2 py-0.5 rounded text-white ${!customerProvincia ? 'bg-gray-500' : isResidenteSardegna ? 'bg-green-600' : 'bg-amber-600'}`}>
                          {!customerProvincia ? 'RESIDENZA ?' : isResidenteSardegna ? 'RESIDENTE SARDEGNA' : 'NON RESIDENTE'}
                        </span>
                        <span className="text-sm text-theme-text-secondary">
                          {!customerProvincia
                            ? 'Provincia non presente nella scheda cliente: completala nella scheda.'
                            : `Dai dati del cliente${customerProvincia !== 'ALTRO' ? ` (provincia ${customerProvincia})` : ''}`}
                        </span>
                      </div>
                    )}
                  </div>
                ) : (
                  <div>
                    <label className="block text-sm font-medium text-theme-text-secondary mb-2">Cerca Cliente</label>
                    <CustomerAutocomplete
                      customers={customersPerRicerca}
                      selectedCustomerId={formData.customer_id}
                      onSelectCustomer={async (customerId) => {
                        setFormData(prev => ({ ...prev, customer_id: customerId }))
                        setCustomerTier(null) // Reset tier while loading
                        if (!customerId) return

                        // Incrementa l'ID di richiesta: qualunque fetch in volo dal
                        // customer precedente scarterà la sua risposta se trova un ID
                        // diverso. Previene la race: A selezionato → fetch lento → B
                        // selezionato → fetch B veloce → fetch A torna e sovrascrive.
                        customerTierRequestRef.current += 1
                        const requestId = customerTierRequestRef.current

                        // Primo tentativo: dati dal customers array locale (stessa
                        // fonte di PreventiviTab). Se i campi sono già lì, classifica
                        // subito senza HTTP. Niente più customerTier undefined quando
                        // il cliente è in list-customers.
                        // eslint-disable-next-line @typescript-eslint/no-explicit-any
                        const localCust = customers.find((c: any) => c.id === customerId) as any
                        const localBirth = localCust?.data_nascita
                        const localPatente = localCust?.data_rilascio_patente
                        if (localBirth && localPatente) {
                          try {
                            const age = calculateAge(localBirth)
                            const licYears = calculateLicenseYears(localPatente)
                            const tier = classifyDriverTier(age, licYears)
                            if (customerTierRequestRef.current === requestId) setCustomerTier(tier)
                          } catch (e) { console.warn('[ReservationsTab] local tier classify failed:', e) }
                        }

                        try {
                          const resp = await authFetch(`/.netlify/functions/get-customer?id=${customerId}`)
                          if (customerTierRequestRef.current !== requestId) return // stale
                          if (!resp.ok) return
                          const { customer: cust } = await resp.json()
                          if (customerTierRequestRef.current !== requestId) return // stale dopo parse
                          const birthDate = cust?.data_nascita
                          const patenteDate = cust?.data_rilascio_patente || cust?.metadata?.patente?.rilascio

                          // Classify driver tier
                          if (birthDate && patenteDate) {
                            const age = calculateAge(birthDate)
                            const licYears = calculateLicenseYears(patenteDate)
                            const tier = classifyDriverTier(age, licYears)
                            setCustomerTier(tier)

                            // IMMEDIATE checks — OTP required before proceeding
                            if (tier.tier === 'BLOCKED' && !hasOverride('driver_blocked')) {
                              setOverrideDetails(buildOverrideDetailsBase([
                                { label: 'Motivo richiesta', value: `Cliente non idoneo al noleggio: ${tier.reason}` },
                                { label: 'Eta cliente', value: `${age} anni` },
                                { label: 'Anni patente', value: `${licYears} anni` },
                              ]))
                              requestOverride('driver_blocked', `Cliente non idoneo al noleggio: ${tier.reason} (Età: ${age} anni — Patente: ${licYears} anni)`)
                            }
                            if (licYears < 3 && !hasOverride('license_too_recent')) {
                              const patNum = cust?.patente || cust?.numero_patente || cust?.metadata?.patente?.numero || '—'
                              setOverrideDetails(buildOverrideDetailsBase([
                                { label: 'Motivo richiesta', value: 'Patente rilasciata da meno di 3 anni' },
                                { label: 'Numero patente', value: String(patNum) },
                                { label: 'Anni patente', value: `${licYears} anni` },
                                { label: 'Data rilascio patente', value: new Date(patenteDate).toLocaleDateString('it-IT') },
                              ]))
                              requestOverride('license_too_recent', `Patente rilasciata da meno di 3 anni (${licYears} anni). Il cliente non può noleggiare.`)
                            }

                            // Check expired license immediately
                            const scadenzaP = cust?.scadenza_patente || cust?.data_scadenza_patente || cust?.metadata?.patente?.scadenza
                            if (scadenzaP) {
                              const expDate = new Date(scadenzaP)
                              if (expDate < new Date() && !hasOverride('license_expired')) {
                                const patNum = cust?.patente || cust?.numero_patente || cust?.metadata?.patente?.numero || '—'
                                setOverrideDetails(buildOverrideDetailsBase([
                                  { label: 'Motivo richiesta', value: 'Patente scaduta' },
                                  { label: 'Numero patente', value: String(patNum) },
                                  { label: 'Scadenza patente', value: expDate.toLocaleDateString('it-IT') },
                                ]))
                                requestOverride('license_expired', `Patente scaduta il ${expDate.toLocaleDateString('it-IT')}. Il cliente non può noleggiare con patente scaduta.`)
                              }
                            }

                            // Reset incompatible options when tier changes
                            setFormData(prev => {
                              const updates: Record<string, unknown> = {}
                              // If TIER_1, block no_cauzione
                              if (tier.tier === 'TIER_1' && prev.deposit_status === 'no_cauzione') {
                                updates.deposit_status = 'da_incassare'
                              }
                              // Check if current insurance option is valid for this tier
                              const selectedVehicle = vehicles.find(v => v.id === prev.vehicle_id)
                              const tierOptions = getInsuranceOptions(selectedVehicle, tier.tier, configOverlay, rentalConfig)
                              // Cambio fascia: se l'opzione scelta non e' fra
                              // quelle che la Centralina Pro da' a questa
                              // fascia, si prende la prima valida — RCA se la
                              // categoria ce l'ha. Mai un id fisso.
                              if (!tierOptions.some(o => o.id === prev.insurance_option)) {
                                const rca = tierOptions.find(o => soloRca(o.label || ''))
                                updates.insurance_option = (rca?.id || tierOptions[0]?.id || '') as KaskoTier
                              }
                              return Object.keys(updates).length > 0 ? { ...prev, ...updates } : prev
                            })
                          } else if (patenteDate) {
                            // Only license date available — still check minimum
                            const licYears = calculateLicenseYears(patenteDate)
                            if (licYears < 3 && !hasOverride('license_too_recent')) {
                              const patNum = cust?.patente || cust?.numero_patente || cust?.metadata?.patente?.numero || '—'
                              setOverrideDetails(buildOverrideDetailsBase([
                                { label: 'Motivo richiesta', value: 'Patente rilasciata da meno di 3 anni' },
                                { label: 'Numero patente', value: String(patNum) },
                                { label: 'Anni patente', value: `${licYears} anni` },
                                { label: 'Data rilascio patente', value: new Date(patenteDate).toLocaleDateString('it-IT') },
                              ]))
                              requestOverride('license_too_recent', `Patente rilasciata da meno di 3 anni (${licYears} anni). Il cliente non può noleggiare.`)
                            }
                          }
                        } catch (e) {
                          logger.warn('Customer tier check failed:', e)
                        }
                      }}
                      placeholder="Inizia a scrivere nome, email o telefono..."
                      required={true}
                      showCardInfoOnSelect={true}
                    />

                    {/* Show selected customer details */}
                    {formData.customer_id && (() => {
                      const selectedCustomer = customers.find(c => c.id === formData.customer_id)
                      if (selectedCustomer) {
                        return (
                          <div className={`mt-3 p-3 rounded-lg ${selectedCustomer.scadenza_patente && new Date(selectedCustomer.scadenza_patente) < new Date() ? 'bg-red-900/40 border border-red-500/70' : 'bg-green-900/30 border border-green-600/50'}`}>
                            <p className={`font-medium mb-1 ${selectedCustomer.scadenza_patente && new Date(selectedCustomer.scadenza_patente) < new Date() ? 'text-red-400' : 'text-green-400'}`}>Cliente selezionato:</p>
                            <p className="text-theme-text-primary font-bold">{selectedCustomer.full_name}</p>
                            {selectedCustomer.email && <p className="text-theme-text-secondary text-sm">{selectedCustomer.email}</p>}
                            {selectedCustomer.phone && <p className="text-theme-text-secondary text-sm">{selectedCustomer.phone}</p>}
                            {selectedCustomer.scadenza_patente && new Date(selectedCustomer.scadenza_patente) < new Date() && (
                              <div className="mt-2 px-3 py-2 bg-red-500/20 border border-red-500/40 rounded-lg flex items-center gap-2">
                                <span className="text-red-400 text-lg">&#9888;</span>
                                <div>
                                  <p className="text-red-400 font-bold text-sm">PATENTE SCADUTA</p>
                                  <p className="text-red-300 text-xs">Scaduta il {new Date(selectedCustomer.scadenza_patente).toLocaleDateString('it-IT')}</p>
                                </div>
                              </div>
                            )}
                            {selectedCustomer.scadenza_patente && (() => {
                              const exp = new Date(selectedCustomer.scadenza_patente)
                              const now = new Date()
                              const diffDays = Math.ceil((exp.getTime() - now.getTime()) / (1000 * 60 * 60 * 24))
                              if (diffDays > 0 && diffDays <= 30) {
                                return (
                                  <div className="mt-2 px-3 py-2 bg-amber-500/20 border border-amber-500/40 rounded-lg flex items-center gap-2">
                                    <span className="text-amber-400 text-lg">&#9888;</span>
                                    <p className="text-amber-400 font-medium text-sm">Patente scade tra {diffDays} giorni ({new Date(selectedCustomer.scadenza_patente).toLocaleDateString('it-IT')})</p>
                                  </div>
                                )
                              }
                              return null
                            })()}
                          </div>
                        )
                      }
                      return null
                    })()}

                    {/* Tier Badge */}
                    {customerTier && customerTier.tier !== 'BLOCKED' && (
                      <div className={`mt-2 px-3 py-2 rounded-lg flex items-center gap-2 ${
                        customerTier.tier === 'TIER_2'
                          ? 'bg-green-900/20 border border-green-600/50'
                          : 'bg-amber-900/20 border border-amber-600/50'
                      }`}>
                        <span className={`text-xs font-bold px-2 py-0.5 rounded ${
                          customerTier.tier === 'TIER_2' ? 'bg-green-600 text-white' : 'bg-amber-600 text-white'
                        }`}>
                          {customerTier.tier === 'TIER_2' ? 'FASCIA A' : 'FASCIA B'}
                        </span>
                        <span className="text-sm text-theme-text-secondary">
                          {customerTier.reason} — Età: {customerTier.driverAge}, Patente: {customerTier.licenseYears} anni
                        </span>
                      </div>
                    )}
                    {/* 17/09/2026 (direzione): residenza sotto la fascia, automatica e non
                        modificabile — la sanno gia' i dati del cliente. */}
                    {(formData.customer_id || newCustomerMode) && (
                      <div className={`mt-2 px-3 py-2 rounded-lg flex items-center gap-2 border ${!customerProvincia ? 'bg-theme-bg-tertiary/40 border-theme-border' : isResidenteSardegna ? 'bg-green-900/20 border-green-600/50' : 'bg-amber-900/20 border-amber-600/50'}`}>
                        <span className={`text-xs font-bold px-2 py-0.5 rounded text-white ${!customerProvincia ? 'bg-gray-500' : isResidenteSardegna ? 'bg-green-600' : 'bg-amber-600'}`}>
                          {!customerProvincia ? 'RESIDENZA ?' : isResidenteSardegna ? 'RESIDENTE SARDEGNA' : 'NON RESIDENTE'}
                        </span>
                        <span className="text-sm text-theme-text-secondary">
                          {!customerProvincia
                            ? 'Provincia non presente nella scheda cliente: completala nella scheda.'
                            : `Dai dati del cliente${customerProvincia !== 'ALTRO' ? ` (provincia ${customerProvincia})` : ''}`}
                        </span>
                      </div>
                    )}

                    {customers.length === 0 && (
                      <p className="text-sm text-yellow-400 mt-2">
                        Nessun cliente trovato. Verifica che l'API sia attiva o crea un nuovo cliente.
                      </p>
                    )}
                  </div>
                )}
              </div>
            </div>

            {/* 17/09/2026 (direzione): ordine — 1° guidatore con Fascia,
                2° guidatore, garanti 1-2-3, poi residenza; date e veicolo dopo. */}
            <div className="mb-4 sm:mb-6 space-y-4">
              {sezioneForm('secondo') && (
              <div className="md:col-span-2  p-4 rounded-lg border border-theme-border">
                <div className="flex items-center mb-4">
                  <input
                    type="checkbox"
                    id="has_second_driver"
                    checked={formData.has_second_driver}
                    onChange={(e) => setFormData(prev => ({ ...prev, has_second_driver: e.target.checked }))}
                    className="w-4 h-4 text-dr7-gold bg-theme-bg-tertiary border-theme-border-light rounded focus:ring-dr7-gold focus:ring-offset-gray-800"
                  />
                  {/* 17/09/2026 (direzione): stesso formato del 1° guidatore. */}
                  <label htmlFor="has_second_driver" className="ml-2 text-theme-text-primary font-semibold cursor-pointer">
                    2° Guidatore
                    <span className="ml-2 text-xs font-normal text-theme-text-muted">
                      {(() => {
                        const tier = customerTier?.tier
                        const price = tier === 'TIER_2' ? CFG_SECOND_DRIVER.TIER_2 : CFG_SECOND_DRIVER.TIER_1
                        return `facoltativo (+€${price}/giorno)`
                      })()}
                    </span>
                  </label>
                </div>

                {formData.has_second_driver && (
                  <div className="space-y-4 animate-fadeIn">
                    {/* Toggle between Select Customer and New Driver */}
                    <div className="flex items-center gap-4 mb-4">
                      <button
                        type="button"
                        onClick={() => setNewSecondDriverMode(false)}
                        className={`px-4 py-2 rounded-full ${!newSecondDriverMode ? 'bg-dr7-gold text-white font-semibold' : 'bg-theme-bg-tertiary text-theme-text-secondary hover:bg-theme-bg-hover'}`}
                      >
                        Seleziona Cliente
                      </button>
                      <button
                        type="button"
                        onClick={() => setNewSecondDriverMode(true)}
                        className={`px-4 py-2 rounded-full ${newSecondDriverMode ? 'bg-dr7-gold text-white font-semibold' : 'bg-theme-bg-tertiary text-theme-text-secondary hover:bg-theme-bg-hover'}`}
                      >
                        Nuovo Guidatore
                      </button>
                    </div>

                    {newSecondDriverMode ? (
                      // New Driver Mode - Manual Entry
                      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                        <Input
                          label="Nome *"
                          required
                          value={formData.second_driver_name}
                          onChange={(e) => setFormData(prev => ({ ...prev, second_driver_name: e.target.value }))}
                        />
                        <Input
                          label="Cognome *"
                          required
                          value={formData.second_driver_surname}
                          onChange={(e) => setFormData(prev => ({ ...prev, second_driver_surname: e.target.value }))}
                        />
                        <div>
                          <label className="block text-sm font-medium text-theme-text-primary mb-2">Codice Fiscale *</label>
                          <div className="flex gap-2">
                            <input
                              required
                              value={formData.second_driver_codice_fiscale}
                              onChange={(e) => setFormData(prev => ({ ...prev, second_driver_codice_fiscale: e.target.value.toUpperCase() }))}
                              className="flex-1 px-3 py-2 min-h-[44px] bg-theme-bg-primary border border-dr7-gold/30 rounded text-base sm:text-sm text-theme-text-primary focus:outline-none focus:border-dr7-gold transition-colors uppercase"
                            />
                            <CalcolaCFButton
                              className="px-3 py-2 bg-dr7-gold hover:bg-dr7-gold/80 text-white text-xs font-medium rounded whitespace-nowrap transition-colors"
                              config={{
                                getCognome: () => formData.second_driver_surname,
                                getNome: () => formData.second_driver_name,
                                getDataNascita: () => formData.second_driver_birth_date,
                                getSesso: () => formData.second_driver_sesso,
                                getLuogoNascita: () => formData.second_driver_birth_place,
                                getCodiceFiscale: () => formData.second_driver_codice_fiscale,
                                setCodiceFiscale: (v) => setFormData(p => ({ ...p, second_driver_codice_fiscale: v })),
                                setSesso: (v) => setFormData(p => ({ ...p, second_driver_sesso: v })),
                                setDataNascita: (v) => setFormData(p => ({ ...p, second_driver_birth_date: v })),
                                setLuogoNascita: (v) => setFormData(p => ({ ...p, second_driver_birth_place: v })),
                                setProvinciaNascita: (v) => setFormData(p => ({ ...p, second_driver_birth_provincia: v })),
                              }}
                            />
                          </div>
                        </div>
                        <Select
                          label="Sesso *"
                          required
                          value={formData.second_driver_sesso}
                          onChange={(e) => setFormData(prev => ({ ...prev, second_driver_sesso: e.target.value }))}
                          options={[
                            { value: '', label: 'Seleziona...' },
                            { value: 'M', label: 'Maschio' },
                            { value: 'F', label: 'Femmina' }
                          ]}
                        />
                        <Input
                          label="Indirizzo *"
                          required
                          value={formData.second_driver_indirizzo}
                          onChange={(e) => setFormData(prev => ({ ...prev, second_driver_indirizzo: e.target.value }))}
                        />
                        <Input
                          label="CAP *"
                          required
                          value={formData.second_driver_cap}
                          onChange={(e) => setFormData(prev => ({ ...prev, second_driver_cap: e.target.value }))}
                        />
                        <Input
                          label="Città *"
                          required
                          value={formData.second_driver_citta}
                          onChange={(e) => setFormData(prev => ({ ...prev, second_driver_citta: e.target.value }))}
                        />
                        <Input
                          label="Provincia *"
                          required
                          value={formData.second_driver_provincia}
                          onChange={(e) => setFormData(prev => ({ ...prev, second_driver_provincia: e.target.value.toUpperCase() }))}
                          maxLength={2}
                        />
                        <Input
                          label="Data di Nascita *"
                          type="date"
                          required
                          value={formData.second_driver_birth_date}
                          onChange={(e) => setFormData(prev => ({ ...prev, second_driver_birth_date: e.target.value }))}
                        />
                        <Input
                          label="Città di Nascita *"
                          required
                          value={formData.second_driver_birth_place}
                          onChange={(e) => setFormData(prev => ({ ...prev, second_driver_birth_place: e.target.value }))}
                        />
                        <Input
                          label="Provincia di Nascita *"
                          required
                          value={formData.second_driver_birth_provincia}
                          onChange={(e) => setFormData(prev => ({ ...prev, second_driver_birth_provincia: e.target.value.toUpperCase() }))}
                          maxLength={2}
                        />
                        <Input
                          label="Telefono *"
                          type="tel"
                          required
                          value={formData.second_driver_phone}
                          onChange={(e) => setFormData(prev => ({ ...prev, second_driver_phone: e.target.value }))}
                        />
                        <Input
                          label="E-mail *"
                          type="email"
                          required
                          value={formData.second_driver_email}
                          onChange={(e) => setFormData(prev => ({ ...prev, second_driver_email: e.target.value }))}
                        />

                        {/* License Details */}
                        <div className="md:col-span-2 border-t border-theme-border-light pt-4 mt-2">
                          <h4 className="text-theme-text-primary font-semibold mb-3">Dettagli Patente</h4>
                          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                            <Input
                              label="Tipo di Patente *"
                              required
                              value={formData.second_driver_license_type}
                              onChange={(e) => setFormData(prev => ({ ...prev, second_driver_license_type: e.target.value }))}
                              placeholder="es. B"
                            />
                            <Input
                              label="Numero Patente *"
                              required
                              value={formData.second_driver_license_number}
                              onChange={(e) => setFormData(prev => ({ ...prev, second_driver_license_number: e.target.value }))}
                            />
                            <Input
                              label="Emessa da *"
                              required
                              value={formData.second_driver_license_issued_by}
                              onChange={(e) => setFormData(prev => ({ ...prev, second_driver_license_issued_by: e.target.value }))}
                              placeholder="es. Motorizzazione Civile"
                            />
                            <Input
                              label="Data di Rilascio *"
                              type="date"
                              required
                              value={formData.second_driver_license_issue_date}
                              onChange={(e) => setFormData(prev => ({ ...prev, second_driver_license_issue_date: e.target.value }))}
                            />
                            <Input
                              label="Scadenza Patente *"
                              type="date"
                              required
                              value={formData.second_driver_license_expiry}
                              onChange={(e) => setFormData(prev => ({ ...prev, second_driver_license_expiry: e.target.value }))}
                            />
                          </div>
                        </div>
                      </div>
                    ) : (
                      // Select Existing Customer Mode
                      <div>
                        <label className="block text-sm font-medium text-theme-text-secondary mb-2">Cerca Cliente per Secondo Guidatore</label>
                        <CustomerAutocomplete
                          customers={customersPerRicerca}
                          selectedCustomerId={formData.second_driver_id}
                          onSelectCustomer={(customerId) => setFormData(prev => ({ ...prev, second_driver_id: customerId }))}
                          placeholder="Inizia a scrivere nome, email o telefono..."
                          required={false}
                        />
                      </div>
                    )}
                    {/* 17/09/2026 (direzione): fascia del 2° guidatore, da sola,
                        dalla sua data di nascita e di rilascio patente. */}
                    {(() => {
                      const nascita = formData.second_driver_birth_date
                      const rilascio = formData.second_driver_license_issue_date
                      if (!nascita || !rilascio) {
                        return (formData.second_driver_id || newSecondDriverMode) ? (
                          <p className="text-xs text-theme-text-muted">
                            Fascia 2° guidatore: servono data di nascita e data di rilascio patente.
                          </p>
                        ) : null
                      }
                      const t = classifyDriverTier(calculateAge(nascita), calculateLicenseYears(rilascio))
                      const colore = t.tier === 'TIER_2'
                        ? 'bg-green-900/20 border-green-600/50'
                        : t.tier === 'TIER_1' ? 'bg-amber-900/20 border-amber-600/50' : 'bg-red-900/20 border-red-600/50'
                      const etichetta = t.tier === 'TIER_2' ? 'FASCIA A' : t.tier === 'TIER_1' ? 'FASCIA B' : 'NON IDONEO'
                      const badge = t.tier === 'TIER_2' ? 'bg-green-600' : t.tier === 'TIER_1' ? 'bg-amber-600' : 'bg-red-600'
                      return (
                        <div className={`mt-2 px-3 py-2 rounded-lg flex items-center gap-2 border ${colore}`}>
                          <span className={`text-xs font-bold px-2 py-0.5 rounded text-white ${badge}`}>{etichetta}</span>
                          <span className="text-sm text-theme-text-secondary">
                            2° guidatore — {t.reason} — Età: {t.driverAge}, Patente: {t.licenseYears} anni
                          </span>
                        </div>
                      )
                    })()}
                    {/* Residenza del 2° guidatore: automatica dai suoi dati, come per il 1°. */}
                    {(formData.second_driver_id || newSecondDriverMode) && (() => {
                      const prov = provinciaDaAnagrafica({
                        provincia_residenza: formData.second_driver_provincia,
                        indirizzo: formData.second_driver_indirizzo,
                        codice_postale: formData.second_driver_cap,
                      })
                      const residente = prov ? SARDEGNA_PROVINCES.has(prov) : false
                      return (
                        <div className={`mt-2 px-3 py-2 rounded-lg flex items-center gap-2 border ${!prov ? 'bg-theme-bg-tertiary/40 border-theme-border' : residente ? 'bg-green-900/20 border-green-600/50' : 'bg-amber-900/20 border-amber-600/50'}`}>
                          <span className={`text-xs font-bold px-2 py-0.5 rounded text-white ${!prov ? 'bg-gray-500' : residente ? 'bg-green-600' : 'bg-amber-600'}`}>
                            {!prov ? 'RESIDENZA ?' : residente ? 'RESIDENTE SARDEGNA' : 'NON RESIDENTE'}
                          </span>
                          <span className="text-sm text-theme-text-secondary">
                            {!prov
                              ? 'Provincia non presente nei dati del 2° guidatore.'
                              : `2° guidatore — dai suoi dati${prov !== 'ALTRO' ? ` (provincia ${prov})` : ''}`}
                          </span>
                        </div>
                      )
                    })()}
                  </div>
                )}
              </div>
              )}

              {/* ─── Garante / Fideiussore Solidale (max 3) ───────────────
                  2026-05-29: progressive disclosure — niente form vuoti.
                  Click "+ Aggiungi Garante" -> mostra card 1.
                  Click "+ Aggiungi un altro garante" sotto la card N -> card N+1.
                  Max 3. "Rimuovi garante" cancella SOLO quella card e
                  ricompatta il counter mantenendo le altre intatte.

                  I field name (guarantor_N_*) sono FROZEN per il PDF autofill
                  Adobe Acrobat — vedi tabella in fondo all'implementazione. */}
              {(() => {
                // Interruttori ON/OFF: sezione Garante spenta per questo business.
                if (!sezioneForm('garante')) return null
                // Italian suffix list — corrisponde al naming permanente Adobe Acrobat
                const GUARANTOR_SUFFIXES = [
                  'nome_cognome','codice_fiscale','sesso','indirizzo','cap','citta','provincia',
                  'data_nascita','citta_nascita','provincia_nascita','telefono','email'
                ] as const
                type GS = typeof GUARANTOR_SUFFIXES[number]
                const renderGuarantorCard = (n: 1 | 2 | 3) => {
                  const fk = (suffix: GS) => `garante_${n}_${suffix}` as keyof typeof formData
                  const val = (suffix: GS) => String(formData[fk(suffix)] ?? '')
                  const removeGuarantor = () => {
                    setFormData(prev => senzaGarante(prev, n))
                    setGaranteVeicolo(g => !g || g.n === n ? null : g.n > n ? { ...g, n: g.n - 1 } : g)
                  }
                  return (
                    // 22/12/2026 (direzione): "barra di ricerca nascosta". overflow-hidden
                    // tagliava la lista dei risultati di Cerca Cliente: si vedeva solo una
                    // riga blu sotto il campo. Angoli arrotondati ora sull'intestazione.
                    <div key={`guarantor-card-${n}`} className="rounded-lg border border-theme-border bg-theme-bg-primary">
                      {/* Header bar — dark title style (matches contract design) */}
                      <div className="flex items-center justify-between px-4 py-2.5 bg-theme-bg-tertiary border-b border-theme-border rounded-t-lg">
                        <h5 className="text-theme-text-primary text-sm font-bold tracking-wide uppercase">
                          {n}° Garante / Fideiussore Solidale
                        </h5>
                        <button
                          type="button"
                          onClick={removeGuarantor}
                          className="text-xs font-medium text-red-500 hover:text-red-600 hover:underline transition-colors"
                        >
                          Rimuovi garante
                        </button>
                      </div>
                      <div className="p-4 space-y-4">
                        {/* Cliente picker — auto-popola i 12 campi del garante
                            leggendo da customers_extended.
                            17/09/2026 (direzione): solo la ricerca, niente campi
                            da compilare a mano; sotto un riepilogo del garante. */}
                        <div>
                          <label className="block text-sm font-medium text-theme-text-secondary mb-2">
                            Cerca Cliente
                          </label>
                          <CustomerAutocomplete
                            customers={customersPerRicerca}
                            selectedCustomerId=""
                            onSelectCustomer={async (customerId) => {
                              if (!customerId) return
                              const { data: full } = await supabase
                                .from('customers_extended')
                                .select('*')
                                .eq('id', customerId)
                                .single()
                              const basic = customers.find(c => c.id === customerId)
                              if (!full && !basic) return
                              // eslint-disable-next-line @typescript-eslint/no-explicit-any
                              const fc: any = full || {}
                              const fullName = (fc.nome && fc.cognome)
                                ? `${fc.nome} ${fc.cognome}`.trim()
                                : (basic?.full_name || '')
                              setFormData(prev => ({
                                ...prev,
                                [`garante_${n}_nome_cognome`]: fullName,
                                [`garante_${n}_codice_fiscale`]: (fc.codice_fiscale || '').toUpperCase(),
                                [`garante_${n}_sesso`]: fc.sesso || '',
                                [`garante_${n}_indirizzo`]: fc.indirizzo || '',
                                [`garante_${n}_cap`]: fc.codice_postale || fc.cap || '',
                                [`garante_${n}_citta`]: fc.citta_residenza || fc.citta || '',
                                [`garante_${n}_provincia`]: (fc.provincia_residenza || fc.provincia || '').toUpperCase(),
                                [`garante_${n}_data_nascita`]: fc.data_nascita || '',
                                [`garante_${n}_citta_nascita`]: fc.luogo_nascita || fc.citta_nascita || '',
                                [`garante_${n}_provincia_nascita`]: (fc.provincia_nascita || '').toUpperCase(),
                                [`garante_${n}_telefono`]: fc.telefono || basic?.phone || '',
                                [`garante_${n}_email`]: fc.email || basic?.email || '',
                              }))
                            }}
                            placeholder="Cerca nome, email o telefono..."
                            testoScelto={val('nome_cognome')}
                            required={false}
                          />
                        </div>
                        {val('nome_cognome') && (
                          <div className="px-3 py-2 rounded-lg border border-theme-border bg-theme-bg-tertiary/40 text-sm text-theme-text-secondary space-y-0.5">
                            <div className="font-semibold text-theme-text-primary">{val('nome_cognome')}</div>
                            {[
                              val('codice_fiscale') && `CF ${val('codice_fiscale')}`,
                              val('data_nascita') && `nato/a il ${val('data_nascita').split('-').reverse().join('/')}${val('citta_nascita') ? ` a ${val('citta_nascita')}` : ''}`,
                              [val('indirizzo'), val('cap'), val('citta'), val('provincia') && `(${val('provincia')})`].filter(Boolean).join(' '),
                              [val('telefono'), val('email')].filter(Boolean).join(' · '),
                            ].filter(Boolean).map((riga, i) => <div key={i}>{riga}</div>)}
                          </div>
                        )}
                        {val('nome_cognome') && (
                          <Input label="Telefono *" type="tel"
                            value={val('telefono')}
                            onChange={(e) => setFormData(prev => ({
                              ...prev,
                              [fk('telefono')]: e.target.value,
                              // Stessa persona del proprietario del veicolo: un numero solo.
                              ...(garanteVeicolo?.n === n ? { garante_phone: e.target.value } : {}),
                            }))}
                            placeholder="+39 333 1234567" />
                        )}
                      </div>
                    </div>
                  )
                }
                const addLabel = formData.garante_count === 0
                  ? '+ Aggiungi Garante / Fideiussore'
                  : '+ Aggiungi un altro garante'
                return (
                  <div className="md:col-span-2 p-4 rounded-lg border border-theme-border space-y-4">
                    <h4 className="text-theme-text-primary font-semibold">Garante / Fideiussore Solidale</h4>
                    {formData.garante_count >= 1 && renderGuarantorCard(1)}
                    {formData.garante_count >= 2 && renderGuarantorCard(2)}
                    {formData.garante_count >= 3 && renderGuarantorCard(3)}
                    {formData.garante_count < 3 && (
                      <button
                        type="button"
                        onClick={() => setFormData(prev => ({ ...prev, garante_count: (prev.garante_count + 1) as 0 | 1 | 2 | 3 }))}
                        className="w-full sm:w-auto px-4 py-2.5 rounded-lg border border-dashed border-dr7-gold/50 bg-dr7-gold/5 hover:bg-dr7-gold/10 text-dr7-gold text-sm font-semibold transition-colors"
                      >
                        {addLabel}
                      </button>
                    )}
                  </div>
                )
              })()}

            </div>

            {/* Service Details */}
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              {/* DATE SELECTION FIRST - Moved before vehicle selection */}
              {/* 17/09/2026 (direzione): un campo per riga — data, ora, luogo ritiro, poi riconsegna. */}
              <div className="md:col-span-2 grid grid-cols-1 gap-4 p-4  rounded-lg border border-theme-border">
                <div className="space-y-3">
                  <Input
                    label="Data Ritiro"
                    type="date"
                    required
                    min={editingId ? undefined : new Date().toLocaleDateString('en-CA', { timeZone: 'Europe/Rome' })}
                    value={formData.pickup_date}
                    onChange={(e) => {
                      const v = e.target.value
                      setFormData(prev => {
                        // 19/09/2026 (direzione): la Data Riconsegna proposta e'
                        // il GIORNO DOPO il ritiro (il 12/09 era stata allineata
                        // allo stesso giorno). Si compila da sola solo se manca
                        // o se e' rimasta PRIMA del ritiro: una riconsegna gia'
                        // scelta — anche in giornata, per il noleggio a ore —
                        // resta com'e'.
                        let nextReturn = prev.return_date
                        let autoRiconsegna = false
                        if (v && (!prev.return_date || prev.return_date < v)) {
                          nextReturn = giornoDopo(v)
                          autoRiconsegna = true
                        }
                        // Ora riconsegna = ritiro - 1h30. Nello stesso giorno
                        // finirebbe PRIMA del ritiro (salvataggio bloccato):
                        // in quel caso suggestReturnTime propone la fine
                        // dell'ultima fascia del giorno.
                        let nextReturnTime = prev.return_time
                        if (v && prev.pickup_time && (autoRiconsegna || (nextReturn === v && (!nextReturnTime || nextReturnTime <= prev.pickup_time)))) {
                          nextReturnTime = suggestReturnTime(prev.pickup_time, v, nextReturn)
                        }
                        return { ...prev, pickup_date: v, return_date: nextReturn, return_time: nextReturnTime }
                      })
                    }}
                  />
                  <Select
                    label="Ora Ritiro"
                    required
                    value={formData.pickup_time}
                    onChange={(e) => {
                      const pickupTime = e.target.value
                      setFormData(prev => {
                        // Se l'ora si sceglie prima della data, la riconsegna
                        // resterebbe vuota: si propone comunque il giorno dopo.
                        const nextReturn = prev.return_date || giornoDopo(prev.pickup_date)
                        return {
                          ...prev,
                          pickup_time: pickupTime,
                          return_date: nextReturn,
                          return_time: suggestReturnTime(pickupTime, prev.pickup_date, nextReturn),
                        }
                      })
                    }}
                    options={buildRentalTimeOptions(formData.pickup_date, 'pickup', autoOccupataAlle(formData.pickup_date))}
                  />
                  {!isInRentalHours(formData.pickup_date, formData.pickup_time, 'pickup') && formData.pickup_time && formData.pickup_date && (
                    <p className="text-xs text-red-400 mt-1 font-semibold">
                      ⚠️ FUORI ORARIO — il ritiro alle {formData.pickup_time} non è in orario di apertura
                      {(() => {
                        const r = rentalHoursFor(formData.pickup_date, 'pickup')
                        if (!r) return ' (Domenica chiuso)'
                        const fmt = (m: number) => `${String(Math.floor(m/60)).padStart(2,'0')}:${String(m%60).padStart(2,'0')}`
                        return ` (orari: ${r.map(([a,b]) => `${fmt(a)}-${fmt(b)}`).join(' / ')})`
                      })()}
                    </p>
                  )}
                  <p className="text-xs text-green-400 mt-1">Admin: Qualsiasi orario disponibile · 🔴 = fuori orario standard</p>
                </div>
                <Select
                  label="Luogo Ritiro"
                  required
                  value={formData.pickup_location}
                  onChange={(e) => {
                    const loc = e.target.value
                    const locConfig = LOCATIONS.find(l => l.value === loc)
                    const isDomicilio = loc === 'domicilio'
                    const isOffice = loc === 'dr7_office'
                    setFormData(prev => ({
                      ...prev,
                      pickup_location: loc,
                      delivery_enabled: !isOffice,
                      delivery_fee: isDomicilio ? prev.delivery_fee : String(locConfig?.fee ?? 0),
                      ...(loc === 'cagliari_airport' ? {
                        delivery_street: 'Aeroporto di Cagliari Elmas',
                        delivery_city: 'Elmas', delivery_zip: '09030', delivery_province: 'CA',
                      } : isOffice ? {
                        delivery_enabled: false, delivery_fee: '0',
                        delivery_street: '', delivery_city: '', delivery_zip: '', delivery_province: '',
                      } : {}),
                    }))
                  }}
                  options={LOCATIONS}
                />
                {formData.pickup_location === 'domicilio' && (
                  <div className="mt-2 space-y-2 p-3 bg-theme-bg-tertiary rounded border border-theme-border">
                    <p className="text-xs text-amber-400 font-semibold">Indirizzo di consegna (basta la città)</p>
                    <AddressAutocomplete
                      label="Indirizzo Consegna (opzionale)"
                      value={formData.delivery_street}
                      onChange={(val) => setFormData(prev => ({ ...prev, delivery_street: val }))}
                      onSelectParts={(parts) => {
                        // 2026-05-29: calcola il Costo consegna dalla distanza
                        // ufficio→indirizzo (km × tariffa categoria Centralina
                        // Pro), come nel preventivo. Prima onSelectParts riempiva
                        // solo via/citta/CAP/prov e NON calcolava nulla, quindi
                        // l'operatore doveva digitare il costo a mano. Ora,
                        // selezionando un indirizzo dai suggerimenti, il costo
                        // si compila da solo (sovrascrivibile). Se la tariffa
                        // categoria non e' configurata (rate null) teniamo il
                        // valore precedente per non azzerare un eventuale manuale.
                        const km = (parts.lat != null && parts.lon != null)
                          ? kmFromDR7Office({ lat: parts.lat, lon: parts.lon })
                          : 0
                        const rate = deliveryRateForSelectedVehicle ?? 0
                        const fee = km * rate
                        if (fee > 0) tragittoRef.current.delivery = { via: parts.street || parts.full, km, tariffa: rate }
                        else delete tragittoRef.current.delivery
                        setFormData(prev => ({
                          ...prev,
                          delivery_street: parts.street || parts.full,
                          delivery_city: parts.city,
                          delivery_zip: parts.zip,
                          delivery_province: parts.province,
                          delivery_fee: fee > 0 ? fee.toFixed(2) : prev.delivery_fee,
                        }))
                      }}
                      placeholder="Via Roma 15, 09131 Cagliari"
                    />
                    <div className="grid grid-cols-3 gap-2 mt-1">
                      <Input label="Città" value={formData.delivery_city}
                        onChange={(e) => setFormData({ ...formData, delivery_city: e.target.value })} placeholder="Cagliari" />
                      <Input label="CAP" value={formData.delivery_zip}
                        onChange={(e) => setFormData({ ...formData, delivery_zip: e.target.value })} placeholder="09131" maxLength={5} />
                      <Input label="Provincia" value={formData.delivery_province}
                        onChange={(e) => setFormData({ ...formData, delivery_province: e.target.value.toUpperCase() })} placeholder="CA" maxLength={2} />
                    </div>
                    {deliveryRateForSelectedVehicle != null ? (
                      <p className="text-[11px] text-theme-text-muted">
                        Tariffa categoria (da Centralina Pro): €{deliveryRateForSelectedVehicle.toFixed(2)}/km
                      </p>
                    ) : (
                      <p className="text-[11px] text-amber-400">
                        Prezzo consegna domicilio non configurato per questa categoria. Configura in Centralina Pro &gt; Servizi &gt; Consegna a Domicilio.
                      </p>
                    )}
                    <Input label="Costo consegna (€) *" type="number" step="0.01" min="0" required
                      value={formData.delivery_fee}
                      onChange={(e) => setFormData({ ...formData, delivery_fee: e.target.value })} placeholder="0.00" />
                  </div>
                )}
                <div className="space-y-3">
                  <Input
                    label="Data Riconsegna"
                    type="date"
                    required
                    min={formData.pickup_date}
                    value={formData.return_date}
                    onChange={(e) => {
                      const v = e.target.value
                      setFormData(prev => {
                        // Riconsegna nello stesso giorno del ritiro: se l'ora
                        // rimasta e' precedente al ritiro la si risuggerisce.
                        let nextReturnTime = prev.return_time
                        if (v && v === prev.pickup_date && prev.pickup_time && (!nextReturnTime || nextReturnTime <= prev.pickup_time)) {
                          nextReturnTime = suggestReturnTime(prev.pickup_time, prev.pickup_date, v)
                        }
                        return { ...prev, return_date: v, return_time: nextReturnTime }
                      })
                    }}
                  />
                  <Select
                    label="Ora Riconsegna"
                    required
                    value={formData.return_time}
                    onChange={(e) => {
                      const v = e.target.value
                      setFormData(prev => ({ ...prev, return_time: v }))
                    }}
                    options={buildRentalTimeOptions(formData.return_date, 'return', autoOccupataAlle(formData.return_date))}
                  />
                  {!isInRentalHours(formData.return_date, formData.return_time, 'return') && formData.return_time && formData.return_date && (
                    <p className="text-xs text-red-400 mt-1 font-semibold">
                      ⚠️ FUORI ORARIO — la riconsegna alle {formData.return_time} non è in orario di apertura
                      {(() => {
                        const r = rentalHoursFor(formData.return_date, 'return')
                        if (!r) return ' (Domenica chiuso)'
                        const fmt = (m: number) => `${String(Math.floor(m/60)).padStart(2,'0')}:${String(m%60).padStart(2,'0')}`
                        return ` (orari: ${r.map(([a,b]) => `${fmt(a)}-${fmt(b)}`).join(' / ')})`
                      })()}
                    </p>
                  )}
                  <p className="text-xs text-blue-400 mt-1">
                    {formData.return_date && formData.return_date === formData.pickup_date
                      ? 'Riconsegna in giornata: si paga comunque 1 giornata intera'
                      : 'Suggerito: Ritiro - 1h30'}
                  </p>
                  <p className="text-xs text-green-400">Admin: Qualsiasi orario disponibile · 🔴 = fuori orario standard</p>
                </div>
                <Select
                  label="Luogo Riconsegna"
                  required
                  value={formData.dropoff_location}
                  onChange={(e) => {
                    const loc = e.target.value
                    const locConfig = LOCATIONS.find(l => l.value === loc)
                    const isDomicilio = loc === 'domicilio'
                    const isOffice = loc === 'dr7_office'
                    setFormData(prev => ({
                      ...prev,
                      dropoff_location: loc,
                      pickup_enabled: !isOffice,
                      pickup_fee: isDomicilio ? prev.pickup_fee : String(locConfig?.fee ?? 0),
                      ...(loc === 'cagliari_airport' ? {
                        pickup_street: 'Aeroporto di Cagliari Elmas',
                        pickup_city: 'Elmas', pickup_zip: '09030', pickup_province: 'CA',
                      } : isOffice ? {
                        pickup_enabled: false, pickup_fee: '0',
                        pickup_street: '', pickup_city: '', pickup_zip: '', pickup_province: '',
                      } : {}),
                    }))
                  }}
                  options={LOCATIONS}
                />
                {formData.dropoff_location === 'domicilio' && (
                  <div className="mt-2 space-y-2 p-3 bg-theme-bg-tertiary rounded border border-theme-border">
                    <p className="text-xs text-amber-400 font-semibold">Indirizzo di ritiro veicolo (basta la città)</p>
                    <AddressAutocomplete
                      label="Indirizzo Ritiro (opzionale)"
                      value={formData.pickup_street}
                      onChange={(val) => setFormData(prev => ({ ...prev, pickup_street: val }))}
                      onSelectParts={(parts) => {
                        // 2026-05-29: vedi nota in delivery — calcola il Costo
                        // ritiro da km×tariffa categoria selezionando un indirizzo.
                        const km = (parts.lat != null && parts.lon != null)
                          ? kmFromDR7Office({ lat: parts.lat, lon: parts.lon })
                          : 0
                        const rate = deliveryRateForSelectedVehicle ?? 0
                        const fee = km * rate
                        if (fee > 0) tragittoRef.current.pickup = { via: parts.street || parts.full, km, tariffa: rate }
                        else delete tragittoRef.current.pickup
                        setFormData(prev => ({
                          ...prev,
                          pickup_street: parts.street || parts.full,
                          pickup_city: parts.city,
                          pickup_zip: parts.zip,
                          pickup_province: parts.province,
                          pickup_fee: fee > 0 ? fee.toFixed(2) : prev.pickup_fee,
                        }))
                      }}
                      placeholder="Via Roma 15, 09131 Cagliari"
                    />
                    <div className="grid grid-cols-3 gap-2 mt-1">
                      <Input label="Città" value={formData.pickup_city}
                        onChange={(e) => setFormData({ ...formData, pickup_city: e.target.value })} placeholder="Cagliari" />
                      <Input label="CAP" value={formData.pickup_zip}
                        onChange={(e) => setFormData({ ...formData, pickup_zip: e.target.value })} placeholder="09131" maxLength={5} />
                      <Input label="Provincia" value={formData.pickup_province}
                        onChange={(e) => setFormData({ ...formData, pickup_province: e.target.value.toUpperCase() })} placeholder="CA" maxLength={2} />
                    </div>
                    {deliveryRateForSelectedVehicle != null ? (
                      <p className="text-[11px] text-theme-text-muted">
                        Tariffa categoria (da Centralina Pro): €{deliveryRateForSelectedVehicle.toFixed(2)}/km
                      </p>
                    ) : (
                      <p className="text-[11px] text-amber-400">
                        Prezzo consegna domicilio non configurato per questa categoria. Configura in Centralina Pro &gt; Servizi &gt; Consegna a Domicilio.
                      </p>
                    )}
                    <Input label="Costo ritiro (€) *" type="number" step="0.01" min="0" required
                      value={formData.pickup_fee}
                      onChange={(e) => setFormData({ ...formData, pickup_fee: e.target.value })} placeholder="0.00" />
                  </div>
                )}
                {/* 15/12/2026 (direzione): dove puo' circolare il veicolo. Va sul contratto. */}
                {!isAltroBusiness && (
                  <div className="mt-3">
                    <TerritorioCampo
                      label="Territorio consentito"
                      valore={formData.territorio ?? territorioPredefinito}
                      onChange={(territorio) => setFormData(prev => ({ ...prev, territorio }))}
                      vuotoDiventa={testoTerritorio(territorioPredefinito)}
                    />
                  </div>
                )}
              </div>

              {/* AUTISTA — appare quando ritiro e/o riconsegna NON sono la sede
                  DR7 (serve un autista per consegna/ritiro fuori sede). Se
                  assegnato, la prenotazione si conferma SENZA contratto e
                  l'autista riceve un avviso WhatsApp. */}
              {(formData.pickup_location !== 'dr7_office' || formData.dropoff_location !== 'dr7_office') && (
                <div className="md:col-span-2 p-3 rounded-lg border border-dr7-gold/40 bg-dr7-gold/5 space-y-3">
                  <div>
                    <p className="text-sm font-semibold text-dr7-gold">Autisti (consegna/ritiro fuori sede)</p>
                    <p className="text-[11px] text-theme-text-muted">Assegna UNO O PIU' autisti per ogni tratto fuori sede (le due liste sono indipendenti). Con almeno un autista la prenotazione si conferma SENZA contratto e OGNI autista assegnato riceve il suo incarico.</p>
                  </div>

                  {autistiLoading && <ScheletroTesto righe={2} />}
                  {!autistiLoading && autisti.length === 0 && (
                    <p className="text-[11px] text-amber-400">Nessun autista. Taggane uno in Clienti con "+ Autista".</p>
                  )}

                  {!autistiLoading && autisti.length > 0 && (
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      {formData.pickup_location !== 'dr7_office' && (
                        <div>
                          <label className="text-[11px] text-theme-text-muted">Autisti RITIRO (consegna al cliente)</label>
                          {/* Stesso schema delle Uscite Straordinarie: il select
                              AGGIUNGE (mostra solo chi non e' gia' in lista) e
                              ogni autista scelto ha la sua riga con la × per
                              toglierlo. Il select resta su value="" per tornare
                              subito al placeholder dopo l'aggiunta. */}
                          <select
                            className="w-full mt-1 px-2 py-1.5 rounded-md bg-theme-bg-primary border border-theme-border text-theme-text-primary text-sm focus:outline-none focus:border-dr7-gold"
                            value=""
                            onChange={(e) => {
                              const a = autisti.find(x => x.id === e.target.value)
                              if (a) setAutistiRitiro(prev => prev.some(p => p.id === a.id) ? prev : [...prev, a])
                            }}
                          >
                            <option value="">+ Aggiungi autista…</option>
                            {autisti.filter(a => !autistiRitiro.some(p => p.id === a.id)).map(a => <option key={a.id} value={a.id}>{a.full_name}{a.phone ? ` · ${numeroLeggibile(a.phone)}` : ''}</option>)}
                          </select>
                          {autistiRitiro.length > 0 && (
                            <div className="mt-2 space-y-1.5">
                              {autistiRitiro.map(a => (
                                <div key={a.id} className="flex items-center gap-2 rounded-md bg-theme-bg-tertiary/40 border border-theme-border px-2 py-1.5">
                                  <span className="flex-1 min-w-0 truncate text-xs text-theme-text-primary">{a.full_name}{a.phone ? ` · ${numeroLeggibile(a.phone)}` : ' · (no tel.)'}</span>
                                  <button type="button" title="Rimuovi autista" onClick={() => setAutistiRitiro(prev => prev.filter(p => p.id !== a.id))}
                                    className="shrink-0 px-1 text-base leading-none text-red-500 hover:text-red-400">×</button>
                                </div>
                              ))}
                            </div>
                          )}
                        </div>
                      )}
                      {formData.dropoff_location !== 'dr7_office' && (
                        <div>
                          <label className="text-[11px] text-theme-text-muted">Autisti RICONSEGNA (ritiro dal cliente)</label>
                          <select
                            className="w-full mt-1 px-2 py-1.5 rounded-md bg-theme-bg-primary border border-theme-border text-theme-text-primary text-sm focus:outline-none focus:border-dr7-gold"
                            value=""
                            onChange={(e) => {
                              const a = autisti.find(x => x.id === e.target.value)
                              if (a) setAutistiRiconsegna(prev => prev.some(p => p.id === a.id) ? prev : [...prev, a])
                            }}
                          >
                            <option value="">+ Aggiungi autista…</option>
                            {autisti.filter(a => !autistiRiconsegna.some(p => p.id === a.id)).map(a => <option key={a.id} value={a.id}>{a.full_name}{a.phone ? ` · ${numeroLeggibile(a.phone)}` : ''}</option>)}
                          </select>
                          {autistiRiconsegna.length > 0 && (
                            <div className="mt-2 space-y-1.5">
                              {autistiRiconsegna.map(a => (
                                <div key={a.id} className="flex items-center gap-2 rounded-md bg-theme-bg-tertiary/40 border border-theme-border px-2 py-1.5">
                                  <span className="flex-1 min-w-0 truncate text-xs text-theme-text-primary">{a.full_name}{a.phone ? ` · ${numeroLeggibile(a.phone)}` : ' · (no tel.)'}</span>
                                  <button type="button" title="Rimuovi autista" onClick={() => setAutistiRiconsegna(prev => prev.filter(p => p.id !== a.id))}
                                    className="shrink-0 px-1 text-base leading-none text-red-500 hover:text-red-400">×</button>
                                </div>
                              ))}
                            </div>
                          )}
                        </div>
                      )}
                    </div>
                  )}
                </div>
              )}

              {/* VEHICLE SELECTION - Now appears after dates */}
              <div className="md:col-span-2">
                {!formData.pickup_date || !formData.return_date ? (
                  <div className="p-4 bg-yellow-900/20 border border-yellow-600/50 rounded-lg">
                    <p className="text-yellow-400 text-sm">
                      Seleziona le date per vedere le disponibilità
                    </p>
                  </div>
                ) : (
                  <>
                    <Select
                      label={`${assetLabels.asset} (${vehiclesForDropdown.length} ${showAllVehicles ? 'totali' : 'disponibili'})`}
                      required
                      value={formData.vehicle_id}
                      onChange={async (e) => {
                        const v = e.target.value
                        // 05/10/2026 (direzione): l'avviso "slot non disponibile"
                        // parte SUBITO alla scelta del mezzo, non solo al Salva.
                        // Annulla = il mezzo non viene selezionato.
                        if (v && !editingId) {
                          const scelto = vehicles.find(x => x.id === v)
                          if (scelto) {
                            const esito = isVehicleAvailable(
                              scelto,
                              formData.pickup_date,
                              formData.return_date,
                              formData.pickup_time,
                              formData.return_time,
                              [...bookings, ...carWashBookings],
                              undefined
                            )
                            if (!esito.available) {
                              const dettaglio = esito.reason || 'Slot non disponibile'
                              if (!(await confermaSlotOccupato(dettaglio))) return
                              slotAvvisoAccettatoRef.current = dettaglio
                            }
                          }
                        }
                        setFormData(prev => ({ ...prev, vehicle_id: v }))
                      }}
                      options={[
                        { value: '', label: `Seleziona ${assetLabels.asset.toLowerCase()}...` },
                        ...vehiclesForDropdown.map((v: Vehicle) => {
                          let label = v.plate || v.targa ? `${v.display_name} (Targa: ${v.plate || v.targa})` : v.display_name
                          if (v.status === 'retired') label += ' [Archiviato]'
                          const earliestTime = vehicleEarliestTimes.get(v.id)
                          if (earliestTime && !showAllVehicles) {
                            const hours = earliestTime.getHours().toString().padStart(2, '0')
                            const minutes = earliestTime.getMinutes().toString().padStart(2, '0')
                            label += ` (disponibile dalle ${hours}:${minutes})`
                          }
                          return { value: v.id, label }
                        })
                      ]}
                    />
                    <label className="flex items-center gap-2 mt-2 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={showAllVehicles}
                        onChange={(e) => setShowAllVehicles(e.target.checked)}
                        className="w-4 h-4 rounded border-theme-border bg-theme-bg-tertiary text-amber-500 focus:ring-amber-500"
                      />
                      <span className="text-sm text-amber-400">Mostra tutte le disponibilità (ignora il calendario)</span>
                    </label>
                  </>
                )}
                {formData.pickup_date && formData.return_date && vehiclesForDropdown.length === 0 && !showAllVehicles && (
                  <p className="text-red-400 text-sm mt-2">
                    Nessuna disponibilità per le date selezionate. Usa la checkbox sopra per mostrare tutto.
                  </p>
                )}
              </div>
            </div>

            {/* ── Noleggio Mare: Conduzione, Patente Nautica, Passeggeri ──
                25/08/2026: questi tre blocchi vivevano nella vecchia
                MareBookingModal, che dal 14/08 non e' piu' montata da nessuna
                parte — quindi erano semplicemente spariti dal form del Mare.
                Rimessi qui con le STESSE chiavi in booking_details
                (con_skipper / patente_nautica / passengers), cosi' le
                prenotazioni salvate prima si riaprono complete. */}
            {isMare && sezioneForm('conduzione') && (
              <div className="md:col-span-2 p-4 rounded-lg border border-theme-border">
                <h4 className="text-theme-text-primary font-semibold mb-3">Conduzione</h4>
                <div className="flex gap-2">
                  {([true, false] as const).map(v => (
                    <button
                      key={String(v)}
                      type="button"
                      onClick={() => setFormData(prev => ({ ...prev, con_skipper: v }))}
                      className={`flex-1 px-3 py-2 rounded-lg text-sm font-semibold border transition-colors ${formData.con_skipper === v ? 'bg-dr7-gold text-white border-dr7-gold' : 'bg-theme-bg-tertiary text-theme-text-secondary border-theme-border hover:bg-theme-bg-hover'}`}
                    >
                      {v ? 'Con skipper' : 'Senza skipper'}
                    </button>
                  ))}
                </div>
              </div>
            )}

            {isMare && sezioneForm('patente') && !formData.con_skipper && (
              <div className="md:col-span-2 p-4 rounded-lg border border-theme-border">
                <h4 className="text-theme-text-primary font-semibold mb-2">Patente Nautica</h4>
                <p className="text-xs text-theme-text-muted">
                  Senza skipper conduce il cliente: la sua patente nautica è già in anagrafica, si gestisce dalla scheda cliente.
                </p>
                {clienteNautica && (
                  <div className="mt-2 text-xs text-theme-text-secondary">
                    <span className="font-semibold text-theme-text-primary font-mono">{clienteNautica.numero || '—'}</span>
                    {[clienteNautica.categoria, clienteNautica.limite, clienteNautica.abilitazione].filter(Boolean).length > 0 && (
                      <span> · {[clienteNautica.categoria, clienteNautica.limite, clienteNautica.abilitazione].filter(Boolean).join(' · ')}</span>
                    )}
                    {clienteNautica.scadenza && (
                      <span className={clienteNautica.scadenza < todayRomeYmd() ? 'ml-2 text-red-500 dark:text-red-400 font-semibold' : 'ml-2'}>
                        scade il {clienteNautica.scadenza.split('-').reverse().join('/')}
                        {clienteNautica.scadenza < todayRomeYmd() && ' — SCADUTA'}
                      </span>
                    )}
                  </div>
                )}
                {formData.customer_id && !clienteNautica && (
                  <p className="mt-2 text-xs text-theme-text-muted">Nessuna patente nautica in anagrafica per questo cliente.</p>
                )}
              </div>
            )}

            {isMare && sezioneForm('patente') && formData.con_skipper && (
              <div className="md:col-span-2 p-4 rounded-lg border border-theme-border">
                <h4 className="text-theme-text-primary font-semibold mb-3">Patente Nautica dello Skipper</h4>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  <Select
                    label="Tipo"
                    value={formData.patente_nautica.tipo}
                    onChange={(e) => setFormData(prev => ({ ...prev, patente_nautica: { ...prev.patente_nautica, tipo: e.target.value } }))}
                    options={[{ value: '', label: '— seleziona —' }, ...PATENTE_NAUTICA_TIPI.map(t => ({ value: t, label: t }))]}
                  />
                  <Input
                    label="Numero"
                    value={formData.patente_nautica.numero}
                    onChange={(e) => setFormData(prev => ({ ...prev, patente_nautica: { ...prev.patente_nautica, numero: e.target.value } }))}
                  />
                  <Input
                    label="Emessa da"
                    placeholder="Capitaneria / Motorizzazione"
                    value={formData.patente_nautica.emessa_da}
                    onChange={(e) => setFormData(prev => ({ ...prev, patente_nautica: { ...prev.patente_nautica, emessa_da: e.target.value } }))}
                  />
                  <div className="grid grid-cols-2 gap-3">
                    <Input
                      label="Rilascio"
                      type="date"
                      value={formData.patente_nautica.rilascio}
                      onChange={(e) => setFormData(prev => ({ ...prev, patente_nautica: { ...prev.patente_nautica, rilascio: e.target.value } }))}
                    />
                    <Input
                      label="Scadenza"
                      type="date"
                      value={formData.patente_nautica.scadenza}
                      onChange={(e) => setFormData(prev => ({ ...prev, patente_nautica: { ...prev.patente_nautica, scadenza: e.target.value } }))}
                    />
                  </div>
                </div>
                {formData.patente_nautica.scadenza && formData.patente_nautica.scadenza < todayRomeYmd() && (
                  <p className="mt-2 text-xs text-red-500 dark:text-red-400 font-semibold">
                    Patente nautica scaduta il {formData.patente_nautica.scadenza.split('-').reverse().join('/')}.
                  </p>
                )}
              </div>
            )}

            {isMare && sezioneForm('passeggeri') && (
              <div className="md:col-span-2 p-4 rounded-lg border border-theme-border">
                <div className="flex items-center justify-between mb-3">
                  <h4 className="text-theme-text-primary font-semibold">Passeggeri</h4>
                  <button
                    type="button"
                    onClick={() => setFormData(prev => ({ ...prev, passengers: [...prev.passengers, { name: '', phone: '' }] }))}
                    className="text-xs text-dr7-gold font-semibold hover:underline"
                  >
                    + Aggiungi passeggero
                  </button>
                </div>
                {formData.passengers.length === 0 ? (
                  <p className="text-xs text-theme-text-muted">
                    Nessun passeggero. Aggiungi nome e telefono di chi sale a bordo — servono solo per i messaggi, non creano un cliente in anagrafica.
                  </p>
                ) : (
                  <div className="space-y-2">
                    {formData.passengers.map((pass, i) => (
                      <div key={i} className="flex gap-2 items-end">
                        <div className="flex-1">
                          <Input
                            placeholder={`Passeggero ${i + 1} — nome e cognome`}
                            value={pass.name}
                            onChange={(e) => setFormData(prev => ({ ...prev, passengers: prev.passengers.map((x, j) => j === i ? { ...x, name: e.target.value } : x) }))}
                          />
                        </div>
                        <div className="w-[180px]">
                          <Input
                            type="tel"
                            placeholder="Telefono"
                            value={pass.phone}
                            onChange={(e) => setFormData(prev => ({ ...prev, passengers: prev.passengers.map((x, j) => j === i ? { ...x, phone: e.target.value } : x) }))}
                          />
                        </div>
                        <button
                          type="button"
                          onClick={() => setFormData(prev => ({ ...prev, passengers: prev.passengers.filter((_, j) => j !== i) }))}
                          className="text-red-500 dark:text-red-400 text-xl leading-none px-2 pb-2 shrink-0"
                          title="Rimuovi passeggero"
                        >
                          ×
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}

            {/* 17/09/2026 (direzione): i km subito dopo il veicolo. */}
            <div className="md:col-span-2 mb-4 p-4 rounded-lg border border-theme-border">
              <div className="grid grid-cols-1 gap-4">
                <div>
                  <Input
                    label="Sforo per KM (€)"
                    type="number"
                    step="0.01"
                    value={formData.km_overage_fee}
                    onChange={(e) => { const v = e.target.value; setFormData(prev => ({ ...prev, km_overage_fee: v })) }}
                    placeholder="es. 0.50"
                    disabled={formData.unlimited_km}
                  />
                  {formData.vehicle_id && !formData.unlimited_km && (() => {
                    // Mostra il default da Centralina Pro per la categoria del veicolo.
                    const sv = vehicles.find(v => v.id === formData.vehicle_id)
                    const cfgSforo = getSforoForCategory(sv, rentalConfig)
                    if (!cfgSforo || Number(cfgSforo) <= 0) return null
                    // BUG FIX 2026-05-16 (v2): legge la label da vehicle_categories
                    // con alias supercars↔exotic. Prima il fix v1 leggeva
                    // direttamente vehicle_categories[catId] ma convertProConfig
                    // scrive sotto chiave 'exotic' quando Pro id e' 'supercars'
                    // (mapping PRO_TO_DB_CATEGORY). Quindi per Lamborghini
                    // (category='supercars') la chiave era 'exotic' → label
                    // non trovata → si mostrava il raw id "supercars". Fix:
                    // alias come negli altri lookup category.
                    const _svCat = (sv?.category as string | undefined) || ''
                    const aliases = _svCat === 'supercars' ? ['supercars', 'exotic']
                      : _svCat === 'exotic' ? ['exotic', 'supercars']
                      : _svCat ? [_svCat] : []
                    let fromConfig = ''
                    for (const k of aliases) {
                      const found = rentalConfig?.vehicle_categories?.[k]?.label
                      if (found) { fromConfig = found; break }
                    }
                    const catLabel = fromConfig || _svCat
                    return (
                      <p className="text-xs text-amber-400 mt-1">Default Centralina ({catLabel}): €{cfgSforo}/km</p>
                    )
                  })()}
                </div>
                {/* 17/09/2026 (direzione): prima i pacchetti — KM Illimitati come
                    primo pacchetto — poi, sotto, il limite km. */}
                {/* 17/09/2026 (direzione): un solo titolo, sopra KM Illimitati, e le
                    card tutte di seguito: Illimitati e' un pacchetto come gli altri. */}
                <div className="space-y-2">
                <h4 className="text-xs font-semibold text-theme-text-muted uppercase tracking-wider">Pacchetti KM extra (cumulativi)</h4>
                {/* 17/09/2026 (direzione): KM Illimitati nella stessa forma dei
                    pacchetti, con il +. Stessa logica della vecchia casella. */}
                {(() => {
                  const selectedVehicle = vehicles.find(v => v.id === formData.vehicle_id)
                  const prezzo = selectedVehicle ? getUnlimitedKmPriceRes(selectedVehicle, customerTier?.tier) : null
                  const attivo = formData.unlimited_km
                  const imposta = (checked: boolean) => {
                    const sforo = getVehicleSforoOverride(rentalConfig, formData.vehicle_id) || getSforoForCategory(selectedVehicle, rentalConfig)
                    setFormData(prev => ({ ...prev, unlimited_km: checked, km_overage_fee: checked ? '0' : sforo }))
                  }
                  return (
                    <div
                      id="unlimited_km"
                      onClick={() => { if (!attivo) imposta(true) }}
                      className={`p-3 rounded-md border transition-colors ${attivo ? 'border-dr7-gold bg-dr7-gold/10' : 'border-theme-border hover:border-theme-text-muted cursor-pointer'}`}
                    >
                      <div className="flex justify-between items-center gap-3">
                        <div className="flex-1 min-w-0">
                          <div className="text-sm font-bold text-theme-text-primary">Pacchetto KM Illimitati</div>
                          {prezzo === 0 && <div className="text-xs text-theme-text-muted">Gia' inclusi per questa categoria</div>}
                        </div>
                        {attivo ? (
                          <div className="flex items-center gap-2">
                            <button type="button" onClick={(e) => { e.stopPropagation(); imposta(false) }}
                              className="w-7 h-7 rounded-full bg-theme-bg-tertiary border border-theme-border text-theme-text-primary font-bold">−</button>
                            <span className="text-sm font-bold text-theme-text-primary min-w-[1.5rem] text-center">1</span>
                            {prezzo != null && prezzo > 0 && <span className="text-sm font-bold text-dr7-gold ml-2">€{prezzo}/giorno</span>}
                          </div>
                        ) : (
                          <div className="flex items-center gap-2">
                            {prezzo != null && prezzo > 0 && <span className="text-sm font-bold text-dr7-gold">+€{prezzo}/giorno</span>}
                            <button type="button" onClick={(e) => { e.stopPropagation(); imposta(true) }}
                              className="w-7 h-7 rounded-full bg-dr7-gold !text-white font-bold">+</button>
                          </div>
                        )}
                      </div>
                    </div>
                  )
                })()}

                {/* === PACCHETTI KM (2026-05-16) ===
                    Pacchetti extra acquistabili per la categoria del veicolo
                    selezionato. Letti da rentalConfig.pacchetti_km (popolato da
                    convertProConfig). Mutuamente esclusivi con KM Illimitati.
                    Cliccando una card → seleziona/deseleziona il pacchetto. */}
                {(() => {
                  const selVeh = vehicles.find(v => v.id === formData.vehicle_id)
                  // eslint-disable-next-line @typescript-eslint/no-explicit-any
                  const pkgsByCat = (rentalConfig as any)?.pacchetti_km as Record<string, Array<{ id: string; km: number; sconto_pct: number; price: number; label: string }>> | undefined
                  if (!selVeh) {
                    return (
                      <div className="mt-2 p-3 rounded-md border border-dashed border-theme-border bg-theme-bg-tertiary/30 text-xs text-theme-text-muted">
                        Seleziona prima un veicolo per vedere i pacchetti KM disponibili.
                      </div>
                    )
                  }
                  const cat = String(selVeh.category || '').toLowerCase().trim()
                  if (!cat) return null
                  if (!pkgsByCat) {
                    return (
                      <div className="mt-2 p-3 rounded-md border border-dashed border-theme-border bg-theme-bg-tertiary/30 text-xs text-theme-text-muted">
                        Nessun pacchetto KM configurato. Vai in Centralina Pro {'>'} KM per aggiungerli.
                      </div>
                    )
                  }
                  const pkgs = resolvePacchetti(cat, pkgsByCat)
                  if (pkgs.length === 0) {
                    return (
                      <div className="mt-2 p-3 rounded-md border border-dashed border-theme-border bg-theme-bg-tertiary/30 text-xs text-theme-text-muted">
                        Nessun pacchetto KM per la categoria <b>{cat}</b>. Aggiungili da Centralina Pro {'>'} KM {'>'} {cat}.
                      </div>
                    )
                  }
                  return (
                    <div className="space-y-2">
                      {pkgs.map(pkg => {
                        // 2026-05-16: multi-select cumulativo. Ogni pacchetto ha
                        // qty indipendente in formData.km_packages.
                        const isDisabled = formData.unlimited_km
                        const isQtyBuyable = !!(pkg as { is_quantity_buyable?: boolean }).is_quantity_buyable
                        const maxQty = isQtyBuyable ? Math.max(1, Number((pkg as { max_quantity?: number }).max_quantity) || 2) : 1
                        const qty = formData.km_packages?.[pkg.id] || 0
                        const isSelected = qty > 0
                        const setQty = (q: number) => {
                          const clamped = Math.max(0, Math.min(maxQty, q))
                          setFormData(prev => {
                            const next = { ...(prev.km_packages || {}) }
                            if (clamped === 0) delete next[pkg.id]
                            else next[pkg.id] = clamped
                            return { ...prev, km_packages: next }
                          })
                        }
                        return (
                          <div key={pkg.id}
                            onClick={() => { if (!isSelected && !isDisabled) setQty(1) }}
                            className={`p-3 rounded-md border transition-colors ${
                              isDisabled ? 'opacity-50 cursor-not-allowed border-theme-border'
                              : isSelected ? 'border-dr7-gold bg-dr7-gold/10'
                              : 'border-theme-border hover:border-theme-text-muted cursor-pointer'
                            }`}
                          >
                            <div className="flex justify-between items-center gap-3">
                              <div className="flex-1 min-w-0">
                                <div className="text-sm font-bold text-theme-text-primary">{pkg.label} <span className="text-theme-text-muted font-normal">({pkg.km} km)</span></div>
                                {pkg.sconto_pct > 0 && (
                                  <div className="text-xs text-theme-text-muted">Sconto {pkg.sconto_pct}% sul sforo</div>
                                )}
                                {isQtyBuyable && !isSelected && (
                                  <div className="text-xs text-dr7-gold mt-0.5">+ Aggiungi più volte (max {maxQty})</div>
                                )}
                                {isSelected && qty > 1 && (
                                  <div className="text-xs text-dr7-gold font-medium">Totale: {qty * pkg.km} km — €{(pkg.price * qty).toFixed(2)}</div>
                                )}
                              </div>
                              {isSelected ? (
                                <div className="flex items-center gap-2">
                                  <button type="button" disabled={isDisabled} onClick={(e) => { e.stopPropagation(); setQty(qty - 1) }}
                                    className="w-7 h-7 rounded-full bg-theme-bg-tertiary border border-theme-border text-theme-text-primary font-bold disabled:opacity-50">−</button>
                                  <span className="text-sm font-bold text-theme-text-primary min-w-[1.5rem] text-center">{qty}</span>
                                  <button type="button" disabled={isDisabled || qty >= maxQty} onClick={(e) => { e.stopPropagation(); setQty(qty + 1) }}
                                    className="w-7 h-7 rounded-full bg-dr7-gold !text-white font-bold disabled:opacity-50">+</button>
                                  <span className="text-sm font-bold text-dr7-gold ml-2">€{(pkg.price * qty).toFixed(2)}</span>
                                </div>
                              ) : (
                                <div className="flex items-center gap-2">
                                  <span className="text-sm font-bold text-dr7-gold">+€{pkg.price.toFixed(2)}</span>
                                  <button type="button" disabled={isDisabled} onClick={(e) => { e.stopPropagation(); setQty(1) }}
                                    className="w-7 h-7 rounded-full bg-dr7-gold !text-white font-bold disabled:opacity-50">+</button>
                                </div>
                              )}
                            </div>
                          </div>
                        )
                      })}
                    </div>
                  )
                })()}
                </div>
                <div className="space-y-3">
                  <h4 className="text-sm font-semibold text-theme-text-secondary mb-2">LIMITE KM:</h4>
                  {/* Show computed KM included from config formula */}
                  {formData.pickup_date && formData.return_date && !formData.unlimited_km && (() => {
                    const pickup = new Date(formData.pickup_date)
                    const ret = new Date(formData.return_date)
                    const days = Math.max(1, Math.ceil((ret.getTime() - pickup.getTime()) / (1000 * 60 * 60 * 24)))
                    const selectedVeh = vehicles.find(v => v.id === formData.vehicle_id)
                    const cat = selectedVeh?.category || '_global'
                    const km = getKmIncluded(rentalConfig, days, cat)
                    if (km === 'unlimited') return <p className="text-xs text-green-400">KM illimitati inclusi per questa categoria</p>
                    return (
                      <div className="p-3 rounded-md border border-green-600/40 bg-green-900/10">
                        <span className="text-green-400 font-bold text-sm">{km} km inclusi</span>
                        <span className="text-theme-text-muted text-xs ml-2">({days} {days === 1 ? 'giorno' : 'giorni'})</span>
                      </div>
                    )
                  })()}
                  {/* 2026-05-28: rimosso preset hardcoded "100 Km / Giorno".
                      L'admin ha gia':
                      - "{km} km inclusi" sopra (auto-calcolato da Centralina)
                      - "Limite KM Personale" input sotto (override manuale)
                      - "KM Illimitati" checkbox (Illimitati)
                      Il pacchetto a 100 km fisso non e' piu' un'opzione valida. */}
                </div>

                {/* Manual KM Input - Fallback if not using presets */}
                <Input
                  label="Limite KM Personale"
                  type="number"
                  value={formData.km_limit}
                  onChange={(e) => { const v = e.target.value; kmLimitManualRef.current = true; setFormData(prev => ({ ...prev, km_limit: v })) }}
                  placeholder="es. 150 (Lascia vuoto se Illimitati)"
                  disabled={formData.unlimited_km}
                />
                {/* 15/12/2026 (direzione): casella spuntata di default = sul
                    contratto "Vedere quadro strumenti" e campi bloccati. */}
                {!isAltroBusiness && (
                  <div className="space-y-3">
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                      <Input
                        label="Km alla consegna"
                        value={formData.vedere_quadro_strumenti ? VEDERE_QUADRO : formData.km_consegna}
                        onChange={(e) => { const v = e.target.value; setFormData(prev => ({ ...prev, km_consegna: v })) }}
                        placeholder="es. 12500"
                        maxLength={30}
                        disabled={formData.vedere_quadro_strumenti}
                      />
                      <Input
                        label="Carburante alla riconsegna"
                        value={formData.vedere_quadro_strumenti ? VEDERE_QUADRO : formData.carburante_riconsegna}
                        onChange={(e) => { const v = e.target.value; setFormData(prev => ({ ...prev, carburante_riconsegna: v })) }}
                        placeholder="es. pieno, 8/8"
                        maxLength={30}
                        disabled={formData.vedere_quadro_strumenti}
                      />
                    </div>
                    <label className="flex items-center gap-2 cursor-pointer select-none">
                      <input
                        type="checkbox"
                        checked={formData.vedere_quadro_strumenti}
                        onChange={(e) => { const v = e.target.checked; setFormData(prev => ({ ...prev, vedere_quadro_strumenti: v })) }}
                        className="w-4 h-4 accent-dr7-gold"
                      />
                      <span className="text-theme-text-primary">Vedere quadro strumenti</span>
                    </label>
                  </div>
                )}
              </div>
            </div>

            {/* 17/09/2026 (direzione): servizi dopo i km, prima di cauzioni e assicurazioni. */}
            <div className="mb-4">
              {/* Experience Services & DR7 Flex */}
              {sezioneForm('servizi') && (
              <div className="md:col-span-2 p-4 rounded-lg border border-theme-border">
                {/* 17/09/2026 (direzione): lista lunga — si apre con la casella.
                    Aperta da sola se ci sono gia' servizi scelti, per non nasconderli. */}
                {(() => {
                  const scelti = Object.values(formData.experience_services || {}).filter(q => Number(q) > 0).length
                  const aperti = serviziExperienceAperti || scelti > 0
                  return (
                    <label className="flex items-center gap-2 cursor-pointer select-none">
                      <input
                        type="checkbox"
                        checked={aperti}
                        disabled={scelti > 0}
                        onChange={(e) => setServiziExperienceAperti(e.target.checked)}
                        className="w-4 h-4 accent-dr7-gold"
                      />
                      <span className="text-theme-text-primary font-semibold">Servizi Experience</span>
                      {scelti > 0 && <span className="text-xs text-theme-text-muted">({scelti} selezionati)</span>}
                    </label>
                  )
                })()}
                {(serviziExperienceAperti || Object.values(formData.experience_services || {}).some(q => Number(q) > 0)) && (
                <div className="grid grid-cols-1 md:grid-cols-2 gap-3 mt-3">
                  {(() => {
                    const tier = customerTier?.tier || 'TIER_1'
                    // 2026-07-18: leggi i servizi DINAMICAMENTE dalla Centralina
                    // Pro (rentalConfig.experience_services), mantenendo i
                    // DISATTIVATI con is_active così vengono mostrati GRIGI e non
                    // aggiungibili (non nascosti). Prima usava una lista hardcoded
                    // che ignorava del tutto l'on/off della Centralina Pro.
                    const raw = rentalConfig?.experience_services || []
                    const availableServices = (raw.length > 0
                      ? raw.map(s => ({ id: s.id, name: s.name, price: s.price, unit: s.unit as string, tierOnly: (s.tier_only ?? null) as string | null, is_active: s.is_active !== false }))
                      : getExperienceServicesForTier(tier).map(s => ({ id: s.id, name: s.name, price: s.price, unit: s.unit as string, tierOnly: ((s as { tierOnly?: string | null }).tierOnly ?? null), is_active: true }))
                    ).filter(s => s.unit !== 'per_km' && (!s.tierOnly || s.tierOnly === tier))
                    return availableServices.map(svc => {
                      const qty = formData.experience_services[svc.id] || 0
                      const unitLabel = svc.unit === 'per_day' ? '/giorno' : svc.unit === 'per_hour' ? '/ora' : svc.unit === 'per_item' ? '/unità' : ''
                      // Disattivato in Centralina Pro → grigio e non aggiungibile.
                      // Ma se è GIÀ presente sulla prenotazione (qty>0), lascialo
                      // gestibile per non corrompere prenotazioni esistenti.
                      const svcDisabled = svc.is_active === false && qty <= 0
                      return (
                        <div key={svc.id} className={`flex items-center justify-between p-2 rounded-md border ${svcDisabled ? 'opacity-50 border-theme-border' : qty > 0 ? 'border-dr7-gold bg-dr7-gold/5' : 'border-theme-border'}`}>
                          <div className="flex-1 min-w-0">
                            <span className="text-sm text-theme-text-primary">{svc.name}</span>
                            <span className="text-xs text-theme-text-muted ml-1">€{svc.price.toFixed(2)}{unitLabel}</span>
                            {svcDisabled && <span className="text-xs text-theme-text-muted ml-2">(Disattivato)</span>}
                          </div>
                          {svcDisabled ? (
                            <button type="button" disabled className="ml-2 px-3 py-1 rounded text-xs font-medium bg-theme-bg-tertiary text-theme-text-muted cursor-not-allowed opacity-60">Disattivato</button>
                          ) : (svc.unit === 'per_item' || svc.unit === 'per_hour') ? (
                            <div className="flex items-center gap-1 ml-2">
                              <button type="button" onClick={() => setFormData(prev => {
                                const es = { ...prev.experience_services }
                                if ((es[svc.id] || 0) > 0) es[svc.id] = (es[svc.id] || 0) - 1
                                if (es[svc.id] === 0) delete es[svc.id]
                                return { ...prev, experience_services: es }
                              })} className="w-6 h-6 rounded bg-theme-bg-tertiary text-theme-text-primary border border-theme-border text-sm">-</button>
                              <span className="w-6 text-center text-sm text-theme-text-primary">{qty}</span>
                              <button type="button" onClick={() => setFormData(prev => {
                                const es = { ...prev.experience_services }
                                es[svc.id] = (es[svc.id] || 0) + 1
                                return { ...prev, experience_services: es }
                              })} className="w-6 h-6 rounded bg-theme-bg-tertiary text-theme-text-primary border border-theme-border text-sm">+</button>
                            </div>
                          ) : (
                            <button type="button" onClick={() => setFormData(prev => {
                              const es = { ...prev.experience_services }
                              if (es[svc.id]) delete es[svc.id]
                              else es[svc.id] = 1
                              return { ...prev, experience_services: es }
                            })} className={`ml-2 px-3 py-1 rounded text-xs font-medium ${qty > 0 ? 'bg-dr7-gold text-white' : 'bg-theme-bg-tertiary text-theme-text-secondary border border-theme-border'}`}>
                              {qty > 0 ? 'Aggiunto' : 'Aggiungi'}
                            </button>
                          )}
                        </div>
                      )
                    })
                  })()}
                </div>
                )}
                {/* DR7 FLEX rimosso come addon dedicato — ora è un servizio
                    in EXPERIENCE_SERVICES via Centralina Pro. */}
              </div>
              )}
            </div>

            {/* Kasko & Deposit */}
            {/* 2026-08-14 (roadmap #11): Assicurazione, Km, Sforo e Cauzione
                sono concetti del Noleggio Terra. Una barca non fa chilometri e
                non si assicura come un'auto — e' anche il motivo per cui
                Centralina Pro nasconde quelle sezioni su Mare, Aria e Soggiorni.
                Mostrarle qui sarebbe stato peggio che ometterle: campi da
                compilare che non finiscono da nessuna parte. */}
            {!isAltroBusiness && (
            <div className="md:col-span-2  p-4 rounded-lg border border-theme-border">
              <h4 className="text-theme-text-primary font-semibold mb-3">Opzioni Noleggio & Cauzione</h4>
              {/* 17/09/2026 (direzione): una voce per riga, le opzioni cauzione sotto l'assicurazione. */}
              <div className="grid grid-cols-1 gap-4">
                <div>
                  <label className="block text-sm font-medium text-theme-text-secondary mb-1">Assicurazione</label>
                  <select
                    value={formData.insurance_option}
                    onChange={(e) => {
                      const newOption = e.target.value as KaskoTier;
                      setFormData(prev => ({
                        ...prev,
                        insurance_option: newOption,
                        // Auto-reset no_cauzione when switching to RCA (requires Kasko)
                        ...(isRcaInsurance(rentalConfig, newOption) && prev.deposit_status === 'no_cauzione' ? { deposit_status: 'da_incassare' as const } : {}),
                      }));
                    }}
                    className="w-full px-3 py-2 bg-theme-bg-tertiary border border-theme-border rounded-lg text-theme-text-primary"
                  >
                    {(() => {
                      const selectedVehicle = vehicles.find(v => v.id === formData.vehicle_id);
                      const activeTier = customerTier?.tier;
                      const filtered = getInsuranceOptions(selectedVehicle, activeTier, configOverlay, rentalConfig)
                      const currentId = formData.insurance_option
                      const hasCurrent = !!filtered.find(o => o.id === currentId)
                      // 2026-05-29: prima il fallback "(salvata in prenotazione)"
                      // veniva renderizzato anche quando esisteva un'opzione
                      // Centralina Pro con lo STESSO NOME (es. saved="KASKO_BASE"
                      // legacy + Pro "Kasko Base" = due righe doppie nel select).
                      // Adesso: se il nome legacy combacia con un'opzione Pro,
                      // niente ghost — il select mostra solo l'opzione reale,
                      // e mappiamo formData.insurance_option all'id Pro cosi'
                      // il prossimo Salva persiste il nuovo id (de-legacy).
                      const ghostLabelRaw = !hasCurrent && currentId
                        ? (getInsuranceNameById(rentalConfig as any, currentId) || null)
                        : null
                      const normalize = (s: string) => s.toLowerCase().replace(/[\s_-]+/g, '')
                      const matchedByName = ghostLabelRaw
                        ? filtered.find(o => normalize(o.label) === normalize(ghostLabelRaw))
                        : null
                      const ghostLabel = ghostLabelRaw && !matchedByName ? ghostLabelRaw : null
                      const selectValue = matchedByName ? matchedByName.id : currentId
                      // Se abbiamo un match di nome, allinea formData all'id
                      // canonico Pro (silenziosamente al render). Senza questo,
                      // il select mostra il nome Pro ma `formData.insurance_option`
                      // resta sul legacy id, e il Salva persiste il legacy.
                      if (matchedByName && matchedByName.id !== currentId) {
                        queueMicrotask(() => {
                          setFormData(prev => prev.insurance_option === currentId
                            ? { ...prev, insurance_option: matchedByName.id as KaskoTier }
                            : prev)
                        })
                      }
                      return (
                        <>
                          {ghostLabel && (
                            <option key={`__ghost__${currentId}`} value={currentId}>
                              {ghostLabel} (salvata in prenotazione)
                            </option>
                          )}
                          {filtered.map(opt => (
                            <option key={opt.id} value={opt.id} {...(opt.id === selectValue ? { 'data-selected-saved': '1' } : {})}>
                              {opt.label} {opt.pricePerDay > 0 ? `(€${opt.pricePerDay}/giorno)` : '(inclusa)'}
                            </option>
                          ))}
                        </>
                      )
                    })()}
                  </select>
                  {/* Accordo diverso con QUESTO cliente: prezzo e franchigie
                      valgono solo per questa prenotazione, il listino di
                      Centralina Pro non si tocca. */}
                  {formData.insurance_option && (
                    <div className="mt-1.5 flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => setKaskoDaModificare(true)}
                        className="text-[12px] text-dr7-gold hover:underline"
                      >
                        Modifica prezzo e franchigie
                      </button>
                      {modificaAttiva(formData.insurance_option, formData.kasko_una_volta) && (
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-amber-500/10 border border-amber-500/30 text-amber-500 text-[11px]">
                          modificata solo per questa volta
                        </span>
                      )}
                    </div>
                  )}
                  {isRcaInsurance(rentalConfig, formData.insurance_option) && (() => {
                    // L'importo e' la "Cauzione obbligatoria" dell'opzione in
                    // Centralina Pro (mandatory_deposit). Se li' non c'e',
                    // l'avviso non mostra nessuna cifra: mai 10.000/15.000
                    // scritti nel codice.
                    const obbligatoria = getInsuranceOptionById(rentalConfig, formData.insurance_option)?.mandatory_deposit || 0
                    return (
                      <p className="text-xs text-yellow-400 mt-1">
                        ⚠️ Senza Kasko{obbligatoria > 0 ? `: cauzione obbligatoria €${obbligatoria.toLocaleString('it-IT')}` : ''}
                      </p>
                    )
                  })()}
                </div>
                {/* 17/09/2026 (direzione): il menu resta sempre visibile; la
                    cauzione con veicolo si sceglie da qui (niente piu' caselle). */}
                {(
                  <>
                    <div>
                      <label className="block text-sm font-medium text-theme-text-secondary mb-1">
                        Opzione Cauzione · {customerTier?.tier === 'TIER_1' ? 'Fascia B' : 'Fascia A'} · {isResidenteSardegna ? 'Residente' : 'Non residente'}
                      </label>
                      {/* La residenza si imposta in alto (Residenza Cliente) —
                          incide su tutto, non solo sulla cauzione. */}
                      {depositOptionsForCurrentBooking.length === 0 ? (
                        <p className="text-xs text-amber-400 mb-2">
                          Nessuna opzione configurata in Centralina Pro per questa combinazione.
                          Configurale in Centralina Pro → Cauzioni o inserisci manualmente l'importo.
                        </p>
                      ) : (
                        <select
                          value={formData.deposit_option_id}
                          onChange={(e) => {
                            const optId = e.target.value
                            const opt = depositOptionsForCurrentBooking.find(o => o.id === optId)
                            const amount = Number(opt?.amount)
                            const isNoDep = opt ? isNoDepositOpt(opt) : false
                            // "Cauzione con veicolo": apre targa + proprietario.
                            const isVeicolo = opt ? isVehicleDepositOpt(opt) : false
                            setFormData(prev => ({
                              ...prev,
                              include_cauzione_veicoli: isVeicolo,
                              cauzione_auto: isVeicolo,
                              ...(!isVeicolo && prev.cauzione_auto && {
                                cauzione_targa: '', cauzione_targa_year: '', cauzione_targa_brand: '', cauzione_targa_model: '', cauzione_telaio: '',
                                cauzione_proprietario_tipo: 'guidatore' as const,
                                garante_customer_id: '', garante_nome: '', garante_cognome: '', garante_codice_fiscale: '',
                                garante_sesso: '', garante_indirizzo: '', garante_cap: '', garante_citta: '', garante_provincia: '',
                                garante_birth_date: '', garante_birth_place: '', garante_birth_provincia: '', garante_phone: '', garante_email: '',
                              }),
                              deposit_option_id: optId,
                              deposit: optId
                                ? (Number.isFinite(amount) ? String(amount) : '0')
                                : prev.deposit,
                              // Sync legacy deposit_status to keep downstream
                              // logic (ConfirmationSuccess, contract gen) working.
                              deposit_status: isNoDep ? 'no_cauzione' : (prev.deposit_status === 'no_cauzione' ? 'da_incassare' : prev.deposit_status),
                            }))
                          }}
                          className="w-full px-3 py-2 bg-theme-bg-tertiary border border-theme-border rounded-lg text-theme-text-primary"
                        >
                          <option value="">— Seleziona opzione —</option>
                          {depositOptionsForCurrentBooking.map((o, i) => {
                            const amt = Number(o.amount) || 0
                            const surcharge = Number(o.surcharge_per_day) || 0
                            const parts: string[] = []
                            if (amt > 0) parts.push(`€${amt.toLocaleString('it-IT')}`)
                            if (surcharge > 0) parts.push(`+ €${surcharge}/giorno`)
                            return (
                              <option key={(o.id || '') + ':' + i} value={o.id || ''}>
                                {o.label || o.id} {parts.length > 0 ? `(${parts.join(' ')})` : ''}
                              </option>
                            )
                          })}
                        </select>
                      )}
                      {selectedDepositOption && (
                        <p className="text-xs text-blue-400 mt-1">
                          {isVehicleDepositOpt(selectedDepositOption)
                            ? `Cauzione con veicolo${cauzioneVeicoliResolvedDaily > 0 ? ` · Supplemento €${cauzioneVeicoliResolvedDaily}/giorno aggiunto al totale` : ''} — inserisci la targa qui sotto`
                            : isNoDepositOpt(selectedDepositOption)
                            ? 'Senza cauzione'
                            : `Importo: €${Number(selectedDepositOption.amount || 0).toLocaleString('it-IT')}`}
                          {selectedDepositSurchargePerDay > 0 && ` · Supplemento €${selectedDepositSurchargePerDay}/giorno aggiunto al totale`}
                        </p>
                      )}
                    </div>
                    <Input
                      label="Cauzione (€)"
                      type="number"
                      value={formData.deposit}
                      onChange={(e) => { const v = e.target.value; setFormData(prev => ({ ...prev, deposit: v, deposit_option_id: '' })) }}
                    />
                    <div>
                      <label className="block text-sm font-medium text-theme-text-secondary mb-1">Stato Cauzione</label>
                      <select
                        value={formData.deposit_status}
                        onChange={(e) => {
                          const val = e.target.value as 'da_incassare' | 'incassata' | 'no_cauzione';
                          // When switching to "No Cauzione", realign deposit_option_id
                          // so the panel doesn't keep showing "Importo: €2.000" from
                          // the previously picked Card option. Prefer the explicit
                          // no_deposit option from Centralina if present; otherwise
                          // clear the option id entirely.
                          const noDepOpt = depositOptionsForCurrentBooking.find(o => isNoDepositOpt(o));
                          setFormData(prev => ({
                            ...prev,
                            deposit_status: val,
                            ...(val === 'no_cauzione'
                              ? { deposit: '0', deposit_option_id: noDepOpt?.id || '' }
                              : (prev.deposit_option_id && depositOptionsForCurrentBooking.find(o => o.id === prev.deposit_option_id && isNoDepositOpt(o))
                                  ? { deposit_option_id: '' }
                                  : {})),
                          }));
                        }}
                        className="w-full px-3 py-2 bg-theme-bg-tertiary border border-theme-border rounded-lg text-theme-text-primary"
                      >
                        <option value="da_incassare">Da incassare</option>
                        <option value="incassata">Incassata</option>
                        {/* 17/09/2026 (direzione): "No Cauzione" non si sceglie piu' qui
                            ma solo da Opzione Cauzione ("Nessuna cauzione"). Resta
                            visibile solo se e' gia' lo stato, per non mostrare un
                            valore diverso da quello salvato. */}
                        {formData.deposit_status === 'no_cauzione' && (
                          <option value="no_cauzione">No Cauzione (+€{CFG_NO_CAUZIONE_PER_DAY}/giorno)</option>
                        )}
                      </select>
                      {formData.deposit_status === 'no_cauzione' && !selectedDepositOption && (
                        <p className="text-xs text-blue-400 mt-1">Supplemento €{CFG_NO_CAUZIONE_PER_DAY}/giorno aggiunto al totale</p>
                      )}
                      {customerTier?.tier === 'TIER_1' && (
                        <p className="text-xs text-amber-400 mt-1">No Cauzione non disponibile per Fascia B</p>
                      )}
                      {customerTier?.tier === 'TIER_2' && isRcaInsurance(rentalConfig, formData.insurance_option) && (
                        <p className="text-xs text-amber-400 mt-1">No Cauzione richiede una Kasko attiva</p>
                      )}
                    </div>
                  </>
                )}
              </div>

              {/* Cauzione con veicolo: targa e proprietario. Si apre scegliendo
                  "Cauzione con veicolo" nel menu Opzione Cauzione (17/09/2026). */}
              <div className="mt-4">
                {formData.cauzione_auto && (
                  <div className="space-y-4 animate-fadeIn">
                    <CaricaLibretto customerId={formData.customer_id || null} onDati={applicaLibretto} />
                    {/* Targa Lookup */}
                    <div className="flex items-end gap-2">
                      <div className="flex-1">
                        <Input
                          label="Targa Veicolo Cauzione *"
                          value={formData.cauzione_targa}
                          onChange={(e) => setFormData(prev => ({ ...prev, cauzione_targa: e.target.value.toUpperCase(), cauzione_telaio: '' }))}
                          placeholder="es. AB123CD"
                        />
                      </div>
                      <button
                        type="button"
                        onClick={handleLookupCauzioneTarga}
                        disabled={targaLoading}
                        className="px-4 py-2 bg-dr7-gold text-white rounded-lg hover:bg-dr7-gold/80 disabled:opacity-50 mb-[2px]"
                      >
                        {targaLoading ? 'Cerca...' : 'Cerca'}
                      </button>
                    </div>

                    {/* Vehicle Info Display */}
                    {formData.cauzione_targa_brand && (
                      <div className="p-3 bg-green-900/20 border border-green-700 rounded-lg text-sm text-theme-text-primary">
                        <strong>{formData.cauzione_targa_brand} {formData.cauzione_targa_model}</strong> — Anno: {formData.cauzione_targa_year}
                      </div>
                    )}

                    <Input
                      label="Numero di telaio (stampato sul contratto)"
                      value={formData.cauzione_telaio}
                      onChange={(e) => setFormData(prev => ({ ...prev, cauzione_telaio: e.target.value.toUpperCase() }))}
                      placeholder="17 caratteri, campo E del libretto"
                    />

                    {/* Proprietario Tipo */}
                    <div>
                      <label className="block text-sm font-medium text-theme-text-secondary mb-2">Proprietario del veicolo</label>
                      <div className="flex items-center gap-4">
                        <label className="flex items-center gap-2 cursor-pointer">
                          <input
                            type="radio"
                            name="cauzione_proprietario_tipo"
                            value="guidatore"
                            checked={formData.cauzione_proprietario_tipo === 'guidatore'}
                            onChange={() => setFormData(prev => ({ ...prev, cauzione_proprietario_tipo: 'guidatore' }))}
                            className="text-dr7-gold focus:ring-dr7-gold"
                          />
                          <span className="text-sm text-theme-text-primary">Proprietario = 1° Guidatore</span>
                        </label>
                        <label className="flex items-center gap-2 cursor-pointer">
                          <input
                            type="radio"
                            name="cauzione_proprietario_tipo"
                            value="diverso"
                            checked={formData.cauzione_proprietario_tipo === 'diverso'}
                            onChange={() => setFormData(prev => ({ ...prev, cauzione_proprietario_tipo: 'diverso' }))}
                            className="text-dr7-gold focus:ring-dr7-gold"
                          />
                          <span className="text-sm text-theme-text-primary">Proprietario Diverso</span>
                        </label>
                      </div>
                    </div>

                    {/* Garante Form (only when diverso) */}
                    {formData.cauzione_proprietario_tipo === 'diverso' && (
                      <div className="space-y-4 p-4 border border-theme-border rounded-lg">
                        <h5 className="text-theme-text-primary font-semibold">Dati Proprietario / Garante</h5>
                        {/* Toggle between Select Customer and New */}
                        <div className="flex items-center gap-4 mb-4">
                          <button
                            type="button"
                            onClick={() => setNewGaranteMode(false)}
                            className={`px-4 py-2 rounded-full ${!newGaranteMode ? 'bg-dr7-gold text-white font-semibold' : 'bg-theme-bg-tertiary text-theme-text-secondary hover:bg-theme-bg-hover'}`}
                          >
                            Seleziona Cliente
                          </button>
                          <button
                            type="button"
                            onClick={() => setNewGaranteMode(true)}
                            className={`px-4 py-2 rounded-full ${newGaranteMode ? 'bg-dr7-gold text-white font-semibold' : 'bg-theme-bg-tertiary text-theme-text-secondary hover:bg-theme-bg-hover'}`}
                          >
                            Nuovo
                          </button>
                        </div>

                        {newGaranteMode ? (
                          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                            <Input label="Nome *" required value={formData.garante_nome} onChange={(e) => setFormData(prev => ({ ...prev, garante_nome: e.target.value }))} />
                            <Input label="Cognome *" required value={formData.garante_cognome} onChange={(e) => setFormData(prev => ({ ...prev, garante_cognome: e.target.value }))} />
                            <div>
                              <label className="block text-sm font-medium text-theme-text-primary mb-2">Codice Fiscale *</label>
                              <div className="flex gap-2">
                                <input
                                  required
                                  value={formData.garante_codice_fiscale}
                                  onChange={(e) => setFormData(prev => ({ ...prev, garante_codice_fiscale: e.target.value.toUpperCase() }))}
                                  className="flex-1 px-3 py-2 min-h-[44px] bg-theme-bg-primary border border-dr7-gold/30 rounded text-base sm:text-sm text-theme-text-primary focus:outline-none focus:border-dr7-gold transition-colors uppercase"
                                />
                                <CalcolaCFButton
                                  className="px-3 py-2 bg-dr7-gold hover:bg-dr7-gold/80 text-white text-xs font-medium rounded whitespace-nowrap transition-colors"
                                  config={{
                                    getCognome: () => formData.garante_cognome,
                                    getNome: () => formData.garante_nome,
                                    getDataNascita: () => formData.garante_birth_date,
                                    getSesso: () => formData.garante_sesso,
                                    getLuogoNascita: () => formData.garante_birth_place,
                                    getCodiceFiscale: () => formData.garante_codice_fiscale,
                                    setCodiceFiscale: (v) => setFormData(p => ({ ...p, garante_codice_fiscale: v })),
                                    setSesso: (v) => setFormData(p => ({ ...p, garante_sesso: v })),
                                    setDataNascita: (v) => setFormData(p => ({ ...p, garante_birth_date: v })),
                                    setLuogoNascita: (v) => setFormData(p => ({ ...p, garante_birth_place: v })),
                                    setProvinciaNascita: (v) => setFormData(p => ({ ...p, garante_birth_provincia: v })),
                                  }}
                                />
                              </div>
                            </div>
                            <Select label="Sesso" value={formData.garante_sesso} onChange={(e) => setFormData(prev => ({ ...prev, garante_sesso: e.target.value }))} options={[{ value: '', label: 'Seleziona...' }, { value: 'M', label: 'M' }, { value: 'F', label: 'F' }]} />
                            <Input label="Indirizzo" type="address" value={formData.garante_indirizzo} onChange={(e) => setFormData(prev => ({ ...prev, garante_indirizzo: e.target.value }))}
                              onAddressParts={(parti) => setFormData(prev => ({
                                ...prev,
                                garante_indirizzo: parti.street || prev.garante_indirizzo,
                                garante_cap: parti.zip || prev.garante_cap,
                                garante_citta: parti.city || prev.garante_citta,
                                garante_provincia: getProvinciaByCity(parti.city) || prev.garante_provincia,
                              }))} />
                            <Input label="CAP" value={formData.garante_cap} onChange={(e) => setFormData(prev => ({ ...prev, garante_cap: e.target.value }))} maxLength={5} />
                            <Input label="Città" value={formData.garante_citta} onChange={(e) => setFormData(prev => ({ ...prev, garante_citta: e.target.value }))} />
                            <Input label="Provincia" value={formData.garante_provincia} onChange={(e) => setFormData(prev => ({ ...prev, garante_provincia: e.target.value.toUpperCase() }))} maxLength={2} />
                            <Input label="Data di Nascita" type="date" value={formData.garante_birth_date} onChange={(e) => setFormData(prev => ({ ...prev, garante_birth_date: e.target.value }))} />
                            <Input label="Luogo di Nascita" value={formData.garante_birth_place} onChange={(e) => setFormData(prev => ({ ...prev, garante_birth_place: e.target.value }))} />
                            <Input label="Provincia di Nascita" value={formData.garante_birth_provincia} onChange={(e) => setFormData(prev => ({ ...prev, garante_birth_provincia: e.target.value.toUpperCase() }))} maxLength={2} />
                            <Input label="Telefono *" type="tel" value={formData.garante_phone} onChange={(e) => setFormData(prev => ({ ...prev, garante_phone: e.target.value }))} />
                            <Input label="Email" type="email" value={formData.garante_email} onChange={(e) => setFormData(prev => ({ ...prev, garante_email: e.target.value }))} />
                          </div>
                        ) : (
                          <div>
                            <label className="block text-sm font-medium text-theme-text-secondary mb-2">Cerca Cliente per Garante</label>
                            <CustomerAutocomplete
                              customers={customersPerRicerca}
                              selectedCustomerId={formData.garante_customer_id}
                              onSelectCustomer={(customerId) => setFormData(prev => ({ ...prev, garante_customer_id: customerId }))}
                              placeholder="Inizia a scrivere nome, email o telefono..."
                              required={false}
                            />
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                )}
              </div>
            </div>
            )}

            {/* Home Delivery / Pickup — UI rimossa per allinearsi a
                PreventiviTab: l'unica entry point e' selezionare
                "Consegna a domicilio" / "Ritiro a domicilio" nei dropdown
                Luogo Ritiro / Luogo Riconsegna, che gia' aprono il pannello
                indirizzo + fee dedicato (lines 7022+ / 7110+). Niente
                doppio checkbox confondente. Sezione Home Pickup sotto e'
                anche rimossa. */}

            {/* Home Pickup UI rimossa per allinearsi a PreventiviTab —
                vedi nota sopra. */}

            {/* Note */}
            <div className="md:col-span-2">
              <label className="block text-sm font-medium text-theme-text-secondary mb-1">Note (stampate sul contratto)</label>
              <textarea
                value={formData.notes}
                onChange={(e) => { const v = e.target.value; setFormData(prev => ({ ...prev, notes: v })) }}
                placeholder="Il cliente le legge e le firma sul contratto, pagina 2"
                rows={2}
                className="w-full px-3 py-2 bg-theme-bg-tertiary border border-theme-border-light rounded-lg text-theme-text-primary placeholder-theme-text-muted/50 focus:outline-none focus:ring-1 focus:ring-dr7-gold text-sm resize-none"
              />
            </div>

            {/* 17/09/2026 (direzione): tutto il pagamento in fondo, un campo per riga —
                importo totale, metodo, stato, conferma, importo pagato. */}
            <div className="mt-4 p-4 rounded-lg border border-theme-border space-y-4">
              <h4 className="text-theme-text-primary font-semibold">Pagamento</h4>
              {/* 04/11/2026: PREVENDITA del cliente valida per il veicolo scelto.
                  Usandola si scrive booking_details.prevendita_cliente_id: e' il
                  campo che fa scalare l'utilizzo al database. */}
              {!isAltroBusiness && formData.customer_id && formData.vehicle_id && (prevenditeCliente.length > 0 || prevenditaScelta) && (
                <div className="p-3 rounded-lg border border-emerald-500/50 bg-emerald-500/5 space-y-2">
                  <p className="text-xs font-bold uppercase tracking-wider text-emerald-700 dark:text-emerald-400">Prevendita del cliente</p>
                  {!prevenditaScelta && prevenditeCliente.map(pc => (
                    <div key={pc.id} className="flex flex-col sm:flex-row sm:items-center gap-2 justify-between">
                      <div className="text-xs text-theme-text-secondary">
                        {pc.km_inclusi >= 9999 ? 'Km illimitati' : pc.km_inclusi > 0 ? `${pc.km_inclusi} km inclusi` : 'Km di listino'}
                        {pc.assicurazione_inclusa ? ` · ${pc.assicurazione_inclusa}` : ''}
                        {pc.data_scadenza ? ` · scade il ${new Date(pc.data_scadenza).toLocaleDateString('it-IT', { timeZone: 'Europe/Rome', day: '2-digit', month: '2-digit', year: 'numeric' })}` : ''}
                      </div>
                      <button
                        type="button"
                        onClick={() => usaPrevenditaNelForm(pc)}
                        className="px-3 py-2 rounded-lg border border-emerald-500 text-sm font-semibold text-emerald-700 dark:text-emerald-300 hover:bg-emerald-500/10 transition-colors text-left"
                      >
                        Usa prevendita: {pc.nome} ({utilizziResidui(pc)} disponibili)
                      </button>
                    </div>
                  ))}
                  {prevenditaScelta && (
                    <div className="space-y-1">
                      <div className="flex items-center justify-between gap-2">
                        <p className="text-sm font-semibold text-theme-text-primary">
                          Prevendita in uso: {prevenditaScelta.nome} ({utilizziResidui(prevenditaScelta)} disponibili)
                        </p>
                        <button type="button" onClick={togliPrevenditaDalForm} className="text-xs underline text-theme-text-muted hover:text-theme-text-primary">
                          Non usare la prevendita
                        </button>
                      </div>
                      {prevenditaVerifica.ok === null && !prevenditaVerifica.errore && (
                        <p className="text-xs text-theme-text-muted">
                          {formData.pickup_date && formData.return_date ? 'Controllo della prevendita in corso...' : 'Scegli le date per controllare la prevendita.'}
                        </p>
                      )}
                      {prevenditaVerifica.errore && (
                        <p className="text-xs font-semibold text-red-600 dark:text-red-400">
                          {prevenditaVerifica.errore} — la prevendita non viene applicata: cambia le date o non usarla.
                        </p>
                      )}
                      {prevenditaVerifica.ok === true && (
                        <>
                          <p className="text-xs text-emerald-700 dark:text-emerald-400">
                            Noleggio e lavaggio a €0
                            {prevenditaScelta.assicurazione_inclusa ? `, ${prevenditaScelta.assicurazione_inclusa} compresa` : ''}
                            {prevenditaScelta.km_inclusi >= 9999 ? ', km illimitati compresi' : prevenditaScelta.km_inclusi > 0 ? `, ${prevenditaScelta.km_inclusi} km del pacchetto` : ''}
                            {prevenditaCopertura > 0 ? ` (valore ${formattaEuro(prevenditaCopertura)})` : ''}.
                            {' '}Gli extra si pagano normalmente. Minimo/massimo di Centralina Pro non applicati.
                          </p>
                          <p className="text-xs text-theme-text-muted">
                            {prevenditaVerifica.giaScalata
                              ? 'Utilizzo gia\' scalato per questa prenotazione.'
                              : 'L\'utilizzo si scala quando la prenotazione e\' Confermata o Pagata.'}
                            {eurToCents(formData.total_amount || '0') <= 0 ? ' Totale €0: verra\' salvata con metodo di pagamento "prevendita".' : ''}
                          </p>
                        </>
                      )}
                    </div>
                  )}
                </div>
              )}
              <Input
                label="Importo Totale (€)"
                type="number"
                step="0.01"
                required
                value={formData.total_amount}
                onChange={(e) => {
                  const newTotal = e.target.value
                  // 2026-05-18: admin sta digitando il totale a mano → blocca
                  // i recalc effects dall'overridarlo (consegna/ritiro/pacchetti
                  // non possono piu' modificare il totale dopo questa azione).
                  setTotalLock(true)
                  // 2026-08-03 BUG (direzione): scrivere qui il TOTALE cambiava
                  // anche l'IMPORTO PAGATO. Con stato "Pagato" l'acconto gia'
                  // incassato veniva riscritto col totale — e mentre si cancella
                  // il campo per ridigitarlo (newTotal = '') l'importo pagato
                  // spariva del tutto. Un campo modifica SOLO se stesso: il
                  // pagato si tocca dal suo campo o cambiando Stato Pagamento
                  // (che continua a precompilarlo).
                  setFormData(prev => ({ ...prev, total_amount: newTotal }))
                }}
              />
              {totalAmountManuallyOverriddenRef.current && (
                <p className="text-xs text-amber-400 mt-1">
                  Importo bloccato — modifiche a consegna/ritiro/pacchetti non lo cambieranno piu'.
                  <button type="button" className="ml-2 underline text-dr7-gold"
                    onClick={() => setTotalLock(false)}>
                    Sblocca ricalcolo automatico
                  </button>
                </p>
              )}
              {/* 17/09/2026 (direzione): Importo Pagato subito sotto Importo Totale. */}
              <div>
                <Input
                  label="Importo Pagato (€)"
                  type="number"
                  step="0.01"
                  required
                  value={formData.amount_paid}
                  onChange={(e) => {
                    // Simply update the amount_paid without auto-calculating payment_status
                    // The user controls payment_status via the dropdown above
                    const v = e.target.value
                    setFormData(prev => ({
                      ...prev,
                      amount_paid: v
                    }))
                  }}
                />
                {/* 2026-08-03: il totale non riscrive piu' il pagato (bug: cancellava
                    l'acconto). Se restano disallineati su "Pagato" lo si segnala —
                    avviso, mai un blocco. */}
                {formData.payment_status === 'paid'
                  && eurToCents(formData.amount_paid || '0') !== eurToCents(formData.total_amount || '0') && (
                  <p className="text-xs text-amber-400 mt-1">
                    Stato "Pagato" ma importo pagato diverso dal totale — correggilo qui se serve (il totale non lo aggiorna piu' da solo).
                  </p>
                )}
              </div>
              {/* 11/12/2026: pagamento a rate (acconto = Importo Pagato, resto a rate),
                  subito sotto Importo Pagato (direzione).
                  Prenotazione nuova: il piano si sceglie qui e si crea dopo il Salva. */}
              {(
                <PianoRateBox
                  key={editingId || `nuova-${rateBoxSessione}`}
                  bookingId={editingId || null}
                  onBozza={impostaBozzaRate}
                  onAcconto={(v: string) => {
                    // 11/12/2026: l'acconto del piano a rate e' l'Importo Pagato. Stato
                    // coerente da solo: niente = Da Saldare, meno del totale = Parziale.
                    // "Pagato" metteva Importo Pagato = Totale e il piano spariva.
                    setFormData(prev => {
                      const paid = eurToCents(v || '0')
                      const tot = eurToCents(prev.total_amount || '0')
                      return { ...prev, amount_paid: v || '0', payment_status: paid <= 0 ? 'pending' : paid >= tot ? 'paid' : 'partial' }
                    })
                  }}
                  customerId={formData.customer_id || null}
                  veicolo={!isAltroBusiness && formData.vehicle_id ? { id: formData.vehicle_id, targa: vehicles.find(v => v.id === formData.vehicle_id)?.plate || '' } : null}
                  kmConsegna={formData.vedere_quadro_strumenti ? '' : formData.km_consegna}
                  totaleEur={parseFloat(String(formData.total_amount || '0').replace(',', '.')) || 0}
                  pagatoEur={parseFloat(String(formData.amount_paid || '0').replace(',', '.')) || 0}
                />
              )}
              {/* Revenue Management — Prezzo Suggerito/Auto */}
              {(revenueSuggestion || revenueLoading) && (
                <div className={`border rounded-lg p-3 space-y-2 ${
                  revenueSuggestion?.mode === 'auto_apply'
                    ? 'border-green-500/40 bg-green-500/5'
                    : 'border-amber-500/40 bg-amber-500/5'
                }`}>
                  <div className="flex items-center justify-between">
                    <span className={`text-sm font-semibold ${
                      revenueSuggestion?.mode === 'auto_apply' ? 'text-green-400' : 'text-amber-400'
                    }`}>
                      {revenueLoading ? 'Calcolo prezzo...' :
                       revenueSuggestion?.mode === 'auto_apply' ? 'Prezzo Dinamico (Auto)' : 'Prezzo Suggerito'}
                    </span>
                    {revenueSuggestion && (
                      <div className="flex items-center gap-2">
                        {(() => {
                          const sv = vehicles.find(v => v.id === formData.vehicle_id)
                          const activeTier = customerTier?.tier || 'TIER_1'
                          const ko = sv ? getInsuranceOptions(sv, activeTier, configOverlay, rentalConfig) : []
                          const sk = ko.find(k => k.id === formData.insurance_option)
                          const insTotal = (sk?.pricePerDay || 0) * revenueSuggestion.rentalDays
                          const deliveryFees = (parseFloat(formData.delivery_fee || '0') || 0)
                            + (parseFloat(formData.pickup_fee || '0') || 0)
                          const dpSurchargePerDay = selectedDepositSurchargePerDay
                            || (formData.deposit_status === 'no_cauzione' ? CFG_NO_CAUZIONE_PER_DAY : 0)
                          const noCauzioneCost = dpSurchargePerDay * revenueSuggestion.rentalDays
                          const unlimitedKmCost = formData.unlimited_km
                            ? getUnlimitedKmPriceRes(sv, activeTier) * revenueSuggestion.rentalDays : 0
                          const secondDriverCost = formData.has_second_driver
                            ? (activeTier === 'TIER_2' ? CFG_SECOND_DRIVER.TIER_2 : CFG_SECOND_DRIVER.TIER_1) * revenueSuggestion.rentalDays : 0
                          const experienceCost = calculateExperienceCost(formData.experience_services, revenueSuggestion.rentalDays)
                          const flexCost = formData.dr7_flex && activeTier === 'TIER_2' ? CFG_DR7_FLEX_PER_DAY * revenueSuggestion.rentalDays : 0
                          // Pacchetti KM (multi-select cumulativo). Passthrough, fuori coefficiente.
                          const kmPackagesCost = (() => {
                            const kmPkgs = (formData.km_packages || {}) as Record<string, number>
                            if (!kmPkgs || Object.keys(kmPkgs).length === 0) return 0
                            // eslint-disable-next-line @typescript-eslint/no-explicit-any
                            const pkgsByCat = (rentalConfig as any)?.pacchetti_km as Record<string, Array<{ id: string; price: number }>> | undefined
                            const catPkgs = resolvePacchetti(sv?.category, pkgsByCat)
                            if (catPkgs.length === 0) return 0
                            let sum = 0
                            for (const pkg of catPkgs) {
                              const q = Number(kmPkgs[pkg.id]) || 0
                              if (q > 0) sum += Number(pkg.price || 0) * q
                            }
                            return Math.round(sum * 100) / 100
                          })()
                          // List price (no coefficients). Experience AND location
                          // fees (consegna + ritiro) excluded from the
                          // clamp-eligible subtotal — devono restare a listino,
                          // stesso trattamento dell'auto-fill (riga 981) e di
                          // Preventivi. Mostrare il coefficiente come applicato
                          // anche su consegna/ritiro confonde l'admin: lo sconto
                          // visualizzato non corrisponderebbe al totale salvato.
                          const listDailyRate = revenueSuggestion.selectedBaseRateEur || getDailyRateFromConfig(sv, revenueSuggestion.rentalDays)
                          const listRentalTotal = listDailyRate * revenueSuggestion.rentalDays
                          const listSubtotalNoExp = listRentalTotal + insTotal + CFG_LAVAGGIO_FEE + noCauzioneCost + unlimitedKmCost + secondDriverCost + flexCost
                          const listSubtotal = listSubtotalNoExp + experienceCost + deliveryFees + kmPackagesCost
                          const combinedCoeff = (revenueSuggestion.breakdown || []).reduce((acc: number, b: { coeff: number }) => acc * b.coeff, 1)
                          const rawAfterCoeffNoExp = listSubtotalNoExp * combinedCoeff
                          // Experience + location fees stay at LIST PRICE — no
                          // coefficient, no clamp. Min/Max clamp on the no-exp,
                          // no-fees subtotal only.
                          const minDaily = typeof revenueSuggestion.minPrice === 'number' ? revenueSuggestion.minPrice : null
                          const maxDaily = typeof revenueSuggestion.maxPrice === 'number' ? revenueSuggestion.maxPrice : null
                          const maxTotal = maxDaily != null ? maxDaily * revenueSuggestion.rentalDays : null
                          const minTotal = minDaily != null ? minDaily * revenueSuggestion.rentalDays : null
                          let clampedNoExp = rawAfterCoeffNoExp
                          let clampHit: 'min' | 'max' | null = null
                          // 19/09/2026: una sola clamp, tolleranza 0,50 EUR — cosi' il
                          // bandiera Max/Min mostra il limite che ha davvero tagliato.
                          if (maxTotal != null && clampedNoExp > maxTotal + 0.5) { clampedNoExp = maxTotal; clampHit = 'max' }
                          else if (minTotal != null && clampedNoExp < minTotal - 0.5) { clampedNoExp = minTotal; clampHit = 'min' }
                          const uncappedSubtotal = Math.round((rawAfterCoeffNoExp + experienceCost + deliveryFees + kmPackagesCost) * 100) / 100
                          const dynamicSubtotal = Math.round((clampedNoExp + experienceCost + deliveryFees + kmPackagesCost) * 100) / 100
                          const grandTotal = totaleConContanti(dynamicSubtotal, formData.payment_method, pctContanti)
                          const uncappedGrand = totaleConContanti(uncappedSubtotal, formData.payment_method, pctContanti)
                          const hasDiscount = Math.abs(combinedCoeff - 1) > 0.001
                          const discountPct = hasDiscount ? Math.round((1 - combinedCoeff) * 100) : 0
                          const listGrandTotal = totaleConContanti(listSubtotal, formData.payment_method, pctContanti)
                          return (
                            <>
                              {hasDiscount && (
                                <span className="text-sm text-theme-text-muted line-through">
                                  EUR {listGrandTotal.toFixed(2)}
                                </span>
                              )}
                              {clampHit && (
                                <span className="text-xs text-yellow-400" title={`Uncapped: EUR ${uncappedGrand.toFixed(2)} · Limite ${clampHit === 'max' ? 'Max' : 'Min'}: EUR ${(clampHit === 'max' ? maxDaily! : minDaily!).toFixed(2)}/g x ${revenueSuggestion.rentalDays}gg (escl. experience)`}>
                                  ⚠️ Limite {clampHit === 'max' ? 'Max' : 'Min'} raggiunto
                                </span>
                              )}
                              <span className={`text-lg font-bold ${
                                revenueSuggestion.mode === 'auto_apply' ? 'text-green-400' : 'text-amber-400'
                              }`}>
                                EUR {grandTotal.toFixed(2)}
                              </span>
                              {hasDiscount && (
                                <span className={`text-xs px-2 py-0.5 rounded-full font-medium ${discountPct > 0 ? 'bg-green-600/20 text-green-400' : 'bg-red-600/20 text-red-400'}`}>
                                  {discountPct > 0 ? `-${discountPct}%` : `+${Math.abs(discountPct)}%`}
                                </span>
                              )}
                              {revenueSuggestion.mode !== 'auto_apply' && !prevenditaApplicata && (
                                <button
                                  type="button"
                                  onClick={() => {
                                    setFormData(prev => ({ ...prev, total_amount: grandTotal.toFixed(2) }))
                                  }}
                                  className="text-xs px-2 py-1 bg-amber-500/20 hover:bg-amber-500/30 text-amber-300 rounded transition-colors"
                                >
                                  Applica
                                </button>
                              )}
                            </>
                          )
                        })()}
                      </div>
                    )}
                  </div>
                  {revenueSuggestion && (
                    <>
                      <div className="text-xs text-theme-text-muted">
                        EUR {centsToEurStr(Math.round(revenueSuggestion.finalDailyRateEur * 100))}/giorno x {revenueSuggestion.rentalDays} giorni
                        {/* 19/09/2026: "tariffa base" non diceva da dove arriva il prezzo.
                            E' il listino del mezzo (tab Veicoli), cioe' il ripiego di quando
                            in Centralina Pro > Prezzo Dinamico non c'e' un prezzo base per
                            quel veicolo ne' per la sua categoria. */}
                        {' '}({revenueSuggestion.selectedBaseRateSource === 'vehicle_override' ? 'prezzo base veicolo (Centralina Pro)' :
                              revenueSuggestion.selectedBaseRateSource === 'category_override' ? 'prezzo base categoria (Centralina Pro)' : 'listino del mezzo — nessun prezzo base in Centralina Pro'})
                        {revenueSuggestion.minHit && ' | Min raggiunto'}
                        {revenueSuggestion.maxHit && ' | Max raggiunto'}
                      </div>
                      <button
                        type="button"
                        onClick={() => setRevenueExpanded(!revenueExpanded)}
                        className="text-xs text-blue-400 hover:text-blue-300"
                      >
                        {revenueExpanded ? 'Nascondi dettagli' : 'Mostra dettagli'}
                      </button>
                      {revenueExpanded && (
                        <div className="space-y-1 pt-1 border-t border-theme-border">
                          <div className="flex justify-between text-xs">
                            <span className="text-theme-text-muted">Base selezionata</span>
                            <span className="text-theme-text-primary">EUR {revenueSuggestion.selectedBaseRateEur.toFixed(2)}/g</span>
                          </div>
                        {revenueSuggestion.breakdown.map((item, i) => (
                          <div key={i} className="flex justify-between text-xs">
                            <span className="text-theme-text-muted">{item.label} ({item.description})</span>
                            <span className={`font-mono ${item.coeff > 1 ? 'text-red-400' : item.coeff < 1 ? 'text-green-400' : 'text-theme-text-primary'}`}>
                              x{item.coeff.toFixed(2)}
                            </span>
                          </div>
                        ))}
                        {(() => {
                          const sv = vehicles.find(v => v.id === formData.vehicle_id)
                          const at = customerTier?.tier || 'TIER_1'
                          const ko = sv ? getInsuranceOptions(sv, at, configOverlay, rentalConfig) : []
                          const sk = ko.find(k => k.id === formData.insurance_option)
                          if (!sk || sk.pricePerDay === 0) return null
                          return (
                            <div className="flex justify-between text-xs pt-1 border-t border-theme-border/50">
                              <span className="text-theme-text-muted">Assicurazione ({sk.label})</span>
                              <span className="text-blue-400 font-mono">+EUR {(sk.pricePerDay * revenueSuggestion.rentalDays).toFixed(2)}</span>
                            </div>
                          )
                        })()}
                        {formData.deposit_status === 'no_cauzione' && (
                          <div className="flex justify-between text-xs pt-1 border-t border-theme-border/50">
                            <span className="text-theme-text-muted">No Cauzione (+€{CFG_NO_CAUZIONE_PER_DAY}/g)</span>
                            <span className="text-red-400 font-mono">+EUR {(CFG_NO_CAUZIONE_PER_DAY * revenueSuggestion.rentalDays).toFixed(2)}</span>
                          </div>
                        )}
                        {formData.unlimited_km && (() => {
                          const sv = vehicles.find(v => v.id === formData.vehicle_id)
                          if (!sv) return null
                          const at = customerTier?.tier || 'TIER_1'
                          const kmPrice = getUnlimitedKmPriceRes(sv, at)
                          if (kmPrice === 0) return null // Urban: KM already unlimited
                          return (
                            <div className="flex justify-between text-xs pt-1 border-t border-theme-border/50">
                              <span className="text-theme-text-muted">KM Illimitati (+€{kmPrice}/g)</span>
                              <span className="text-red-400 font-mono">+EUR {(kmPrice * revenueSuggestion.rentalDays).toFixed(2)}</span>
                            </div>
                          )
                        })()}
                        <div className="flex justify-between text-xs pt-1 border-t border-theme-border/50">
                          <span className="text-theme-text-muted">Lavaggio</span>
                          <span className="text-blue-400 font-mono">+EUR {CFG_LAVAGGIO_FEE.toFixed(2)}</span>
                        </div>
                        {(formData.delivery_enabled && parseFloat(formData.delivery_fee || '0') > 0) && (
                          <div className="flex justify-between text-xs pt-1 border-t border-theme-border/50">
                            <span className="text-theme-text-muted">Consegna ({formData.pickup_location === 'cagliari_airport' ? 'Aeroporto' : 'Domicilio'})</span>
                            <span className="text-blue-400 font-mono">+EUR {parseFloat(formData.delivery_fee).toFixed(2)}</span>
                          </div>
                        )}
                        {(formData.pickup_enabled && parseFloat(formData.pickup_fee || '0') > 0) && (
                          <div className="flex justify-between text-xs">
                            <span className="text-theme-text-muted">Ritiro ({formData.dropoff_location === 'cagliari_airport' ? 'Aeroporto' : 'Domicilio'})</span>
                            <span className="text-blue-400 font-mono">+EUR {parseFloat(formData.pickup_fee).toFixed(2)}</span>
                          </div>
                        )}
                        {isContanti(formData.payment_method) && pctContanti > 0 && (
                          <div className="flex justify-between text-xs pt-1 border-t border-theme-border/50">
                            <span className="text-theme-text-muted">Maggiorazione contanti</span>
                            <span className="text-red-400 font-mono">+{pctContanti}%</span>
                          </div>
                        )}
                        {/* 2026-05-27: mirror del riepilogo admin Preventivi.
                            Mostra quali voci sono entrate nel coefficiente e
                            quali sono rimaste a listino. Toggle gestiti da
                            Centralina Pro > Automazioni > Inclusione coeff. */}
                        {(() => {
                          const items: { label: string; on: boolean }[] = [
                            { label: 'Assicurazione',            on: coeffFlags.insurance },
                            { label: 'Lavaggio',                 on: coeffFlags.lavaggio },
                            { label: 'No Cauzione',              on: coeffFlags.no_cauzione },
                            { label: 'Cauzione veicoli',         on: coeffFlags.cauzione_veicoli },
                            { label: 'Secondo guidatore',        on: coeffFlags.second_driver },
                            { label: 'DR7 FLEX',                 on: coeffFlags.dr7_flex },
                            { label: 'KM illimitati',            on: coeffFlags.unlimited_km },
                            { label: 'Pacchetti KM',             on: coeffFlags.km_packages },
                            { label: 'Servizi Experience',       on: coeffFlags.experience },
                            { label: 'Consegna a domicilio',     on: coeffFlags.delivery },
                            { label: 'Ritiro a domicilio',       on: coeffFlags.pickup },
                          ]
                          const inList = items.filter(i => i.on).map(i => i.label)
                          const outList = items.filter(i => !i.on).map(i => i.label)
                          return (
                            <div className="pl-1 pt-2 mt-1 border-t border-theme-border/50 space-y-0.5">
                              <div className="text-[11px] text-theme-text-muted">
                                <span className="text-emerald-400">Incluse nel coefficiente:</span> Noleggio{inList.length > 0 ? `, ${inList.join(', ')}` : ''}
                              </div>
                              <div className="text-[11px] text-theme-text-muted">
                                <span className="text-rose-400">Escluse (a listino):</span> {outList.length > 0 ? outList.join(', ') : '—'}
                              </div>
                            </div>
                          )
                        })()}
                      </div>
                      )}
                    </>
                  )}
                </div>
              )}
              {(
                <Select
                  label="Metodo di Pagamento"
                  required
                  value={formData.payment_method}
                  onChange={(e) => {
                    const scelto = e.target.value
                    const method = bozzaRateRef.current ? metodoConRate(scelto) : scelto
                    if (method !== scelto) toast('Con il pagamento a rate il metodo resta "A rate". Per cambiarlo svuota prima le rate.', { duration: 6000, icon: '!' })
                    // 27/10/2026: lasciare il Credit Wallet su una prenotazione gia'
                    // addebitata fa restituire l'importo dal database al salvataggio.
                    // Runchina: l'operatore ha fatto anche un credito manuale e il
                    // cliente si e' trovato rimborsato due volte.
                    if (isCreditWallet(formData.payment_method) && !isCreditWallet(method) && giaAddebitatoWallet > 0
                        && !window.confirm(`Questa prenotazione ha gia' prelevato ${formattaEuro(giaAddebitatoWallet)} dal Credit Wallet.\n\nCambiando metodo di pagamento il sistema li RESTITUISCE DA SOLO al wallet del cliente al salvataggio (riga "Storno prenotazione").\n\nNON fare anche un credito manuale: il cliente riceverebbe i soldi due volte.\n\nContinuare?`)) {
                      return
                    }
                    // eslint-disable-next-line @typescript-eslint/no-explicit-any
                    const updates: any = { payment_method: method }
                    // 2026-05-22: auto-reset a pending SOLO se l'admin
                    // non ha gia' selezionato un payment_status esplicito
                    // diverso da pending. Cosi' "Pagato" + "Nexi Pay by
                    // Link" (es. cliente ha gia' pagato via link manualmente
                    // o via POS Nexi) NON forza il booking a pending.
                    // Match anche label "Nexi - Pay by Link" via matcher
                    // tollerante (era hardcoded a "Nexi Pay by Link" → mai matchava).
                    if (isNexiPayByLink(method)
                        && formData.payment_status !== 'paid'
                        && formData.payment_status !== 'partial') {
                      updates.payment_status = 'pending'
                      updates.status = 'pending'
                      updates.amount_paid = '0'
                    }
                    // 17/09/2026 (direzione): scegliere Credit Wallet NON
                    // segna pagato da solo. Per un attimo lo faceva — il
                    // database preleva solo dalle prenotazioni pagate — ma
                    // "Pagato" cambia lo stato della prenotazione e blocca la
                    // vettura: quando si mette il pagato lo decide chi sta
                    // davanti allo schermo, non il metodo scelto.
                    setFormData(prev => ({ ...prev, ...updates }))
                    // 17/09/2026 (direzione): scegliendo Credit Wallet parte subito
                    // la richiesta di autorizzazione al cliente, senza aspettare "Pagato".
                    if (isCreditWallet(method) && formData.customer_id) {
                      chiediAutorizzazioneWallet(method, { ...formData, ...updates })
                    }
                  }}
                  options={(() => {
                    const opts = paymentMethods.map(pm => ({ value: pm.label, label: pm.label }))
                    // 2026-06-01: dedup case/punctuation-insensitive. Prima
                    // un booking salvato come "Nexi Pay by Link" e una opzione
                    // curated "Nexi - Pay by Link" generavano DUE voci nel
                    // dropdown ("Nexi - Pay by Link" + "Nexi Pay by Link").
                    // Adesso confrontiamo le stringhe normalizzate (lowercase,
                    // niente spazi/punteggiatura) prima di aggiungere il legacy.
                    const norm = (s: string) => (s || '').toString().toLowerCase().replace(/[\s\-_]+/g, ' ').trim()
                    if (formData.payment_method && !opts.some(o => norm(o.value) === norm(formData.payment_method))) {
                      opts.push({ value: formData.payment_method, label: formData.payment_method })
                    }
                    return opts
                  })()}
                />
              )}
              {/* ── Credit Wallet: saldo del cliente e importo che verra' prelevato ──
                  L'addebito lo esegue il database al salvataggio. Questo riquadro
                  serve all'operatore per vedere, prima di salvare, da quale wallet
                  escono i soldi e quanto resta dopo. Se il credito non basta la
                  prenotazione non si salva: si cambia metodo di pagamento. */}
              {metodoEWallet && (() => {
                const dovuto = importoDovutoWallet({
                  metodo: formData.payment_method,
                  statoPagamento: formData.payment_status,
                  totaleEur: parseFloat(formData.total_amount || '0') || 0,
                  acconoEur: parseFloat(formData.amount_paid || '0') || 0,
                })
                if (!formData.customer_id) {
                  return (
                    <div className="rounded-lg border border-amber-500/40 bg-amber-500/5 p-3 text-sm text-amber-500 dark:text-amber-400">
                      Seleziona prima il cliente: l'addebito sul Credit Wallet ha bisogno di sapere a chi appartiene il credito.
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
                    insufficiente
                      ? 'border-red-500/40 bg-red-500/5'
                      : 'border-theme-border bg-theme-bg-tertiary'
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
                    {dovuto === 0 && (parseFloat(formData.total_amount || '0') || 0) > 0 && (
                      <div className="mt-2 rounded border border-amber-500/40 bg-amber-500/10 p-2 text-amber-700 dark:text-amber-300">
                        <p className="font-semibold">Il wallet NON viene toccato con questo stato.</p>
                        <p className="text-xs mt-0.5">Per prelevare {formattaEuro((parseFloat(formData.total_amount || '0') || 0))} metti lo stato su Pagato (o Parziale per un acconto).</p>
                        <button
                          type="button"
                          onClick={() => setFormData(prev => ({ ...prev, payment_status: 'paid', amount_paid: centsToEurStr(eurToCents(prev.total_amount || '0')), status: 'confirmed' }))}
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
                    {/* 17/09/2026 (direzione): il prelievo lo autorizza il cliente. */}
                    {!insufficiente && (() => {
                      const daAutorizzare = Math.round(((parseFloat(formData.total_amount || '0') || 0) - giaAddebitatoWallet) * 100) / 100
                      if (daAutorizzare <= 0) return null
                      const salvata = editingBookingRef.current?.booking_details?.wallet_autorizzazione_cliente
                      const ok = (!!autorizzazioneWallet
                        && (!autorizzazioneWallet.customerId || autorizzazioneWallet.customerId === formData.customer_id)
                        && autorizzazioneWallet.importo + 0.001 >= daAutorizzare)
                        || (!!salvata?.override_id && Number(salvata.importo) + 0.001 >= daAutorizzare
                          && (!salvata.customer_id || salvata.customer_id === formData.customer_id))
                      return ok ? (
                        <p className="pt-1 font-semibold text-green-600 dark:text-green-400">
                          Prelievo autorizzato dal cliente.
                        </p>
                      ) : (
                        <div className="pt-2 flex items-center justify-between gap-2">
                          <span className="text-amber-600 dark:text-amber-400 font-semibold">Serve l'autorizzazione del cliente</span>
                          <button
                            type="button"
                            onClick={() => { chiediAutorizzazioneWallet(formData.payment_method) }}
                            className="px-3 py-1.5 rounded-full bg-dr7-gold text-white text-xs font-semibold hover:opacity-90 transition-opacity"
                          >
                            Richiedi autorizzazione
                          </button>
                        </div>
                      )
                    })()}
                  </div>
                )
              })()}
              <Select
                label="Stato Pagamento"
                required
                value={formData.payment_status}
                onChange={(e) => {
                  const newStatus = e.target.value
                  let newAmountPaid = formData.amount_paid

                  // Auto-update amount_paid based on status
                  if (newStatus === 'paid') {
                    // 2026-05-30: total_amount È GIÀ il totale pieno (consegna/ritiro inclusi).
                    const fullTotalCents = eurToCents(formData.total_amount || '0')
                    newAmountPaid = centsToEurStr(fullTotalCents)
                  } else if (newStatus === 'unpaid') {
                    newAmountPaid = '0' // No payment
                  } else if (newStatus === 'partial') {
                    // 2026-05-28: switching to 'partial' from 'paid' kept the
                    // full amount_paid, making the system treat it as fully
                    // paid even though status said partial. Reset to 0 unless
                    // the existing amount is already a true partial (strictly
                    // less than total). Admin then types the partial amount.
                    const fullTotalCents = eurToCents(formData.total_amount || '0')
                    const currentPaidCents = eurToCents(formData.amount_paid || '0')
                    if (currentPaidCents >= fullTotalCents || currentPaidCents <= 0) {
                      newAmountPaid = '0'
                    }
                    // else: already a valid partial — preserve admin's input
                  }
                  // If 'pending' (Da Saldare), leave amount_paid as is (allows partial)

                  setFormData({
                    ...formData,
                    payment_status: newStatus,
                    amount_paid: newAmountPaid,
                    // Map payment status to booking status consistently
                    status: newStatus === 'paid' ? 'confirmed'
                      : (isNexiPayByLink(formData.payment_method) ? 'pending' : 'confirmed'),
                    payment_method: newStatus === 'unpaid' ? '' : formData.payment_method
                  })
                }}
                options={[
                  { value: 'pending', label: 'Da Saldare' },
                  { value: 'partial', label: 'Parziale' },
                  { value: 'paid', label: 'Pagato' }
                ]}
              />
              <Input
                label="Valuta"
                value={formData.currency}
                onChange={(e) => { const v = e.target.value; setFormData(prev => ({ ...prev, currency: v })) }}
              />
            </div>

            {/* Riepilogo Totale - shows breakdown with delivery/pickup fees + KM packages.
                2026-05-18: total_amount include GIA' consegna + ritiro + pacchetti
                (sommati dal recalc effect). Quindi il "Totale da saldare" e' SEMPLICEMENTE
                total_amount — non aggiungiamo piu' delivery/pickup sopra (bug double-count).
                Le righe Consegna/Ritiro/Pacchetti sono SOLO una decomposizione di total_amount,
                con "Noleggio base" = total_amount - tutti gli extra elencati. */}
            {(() => {
              const selVeh = vehicles.find(v => v.id === formData.vehicle_id)
              // eslint-disable-next-line @typescript-eslint/no-explicit-any
              const pkgsByCat = (rentalConfig as any)?.pacchetti_km as Record<string, Array<{ id: string; price: number; label?: string; km?: number }>> | undefined
              const catPkgs = pkgsByCat ? resolvePacchetti(selVeh?.category, pkgsByCat) : []
              const kmEntries: Array<{ id: string; qty: number; price: number; label: string; km?: number }> = []
              let kmPackagesCost = 0
              const kmMap = (formData.km_packages || {}) as Record<string, number>
              for (const [pkgId, q] of Object.entries(kmMap)) {
                const qty = Number(q) || 0
                if (qty <= 0) continue
                const pkg = catPkgs.find(p => p.id === pkgId)
                if (!pkg) continue
                const price = Number(pkg.price) || 0
                kmEntries.push({ id: pkgId, qty, price, label: (pkg as { label?: string }).label || pkgId, km: (pkg as { km?: number }).km })
                kmPackagesCost += price * qty
              }
              const showRiepilogo = formData.delivery_enabled || formData.pickup_enabled || kmEntries.length > 0
              if (!showRiepilogo) return null
              const totalAmountCents = eurToCents(formData.total_amount || '0')
              // Se il totale e' 0 (prenotazione gratuita, es. autista) il
              // riepilogo mostra 0 OVUNQUE: niente fee "fantasma" (consegna/
              // ritiro/pacchetti) sopra a un totale azzerato.
              const isFreeTotal = totalAmountCents === 0
              const deliveryCents = isFreeTotal ? 0 : (formData.delivery_enabled ? eurToCents(formData.delivery_fee || '0') : 0)
              const pickupCents = isFreeTotal ? 0 : (formData.pickup_enabled ? eurToCents(formData.pickup_fee || '0') : 0)
              const kmCostCents = isFreeTotal ? 0 : Math.round(kmPackagesCost * 100)
              // Noleggio base = total - tutti gli extra mostrati come righe sotto.
              const baseCents = Math.max(0, totalAmountCents - kmCostCents - deliveryCents - pickupCents)
              return (
                <div className="md:col-span-2 bg-theme-text-primary/5 rounded-lg p-4 border border-theme-border/50">
                  <h4 className="text-sm font-bold text-theme-text-muted uppercase tracking-wider mb-3">Riepilogo Totale</h4>
                  <div className="space-y-2 text-sm">
                    <div className="flex justify-between items-center">
                      <span className="text-theme-text-muted">Noleggio base</span>
                      <span className="font-mono text-theme-text-primary">€{centsToEurStr(baseCents)}</span>
                    </div>
                    {kmEntries.map(e => (
                      <div key={`riepilogo-km-${e.id}`} className="flex justify-between items-center">
                        <span className="text-theme-text-muted">
                          {e.label}{e.qty > 1 ? ` x${e.qty}` : ''}{typeof e.km === 'number' ? ` (${e.km * e.qty} km)` : ''}
                        </span>
                        <span className="font-mono text-theme-text-primary">€{centsToEurStr(Math.round(e.price * e.qty * 100))}</span>
                      </div>
                    ))}
                    {formData.delivery_enabled && (
                      <div className="flex justify-between items-center">
                        <span className="text-theme-text-muted">Consegna a domicilio</span>
                        <span className="font-mono text-theme-text-primary">€{centsToEurStr(deliveryCents)}</span>
                      </div>
                    )}
                    {formData.pickup_enabled && (
                      <div className="flex justify-between items-center">
                        <span className="text-theme-text-muted">Ritiro a domicilio</span>
                        <span className="font-mono text-theme-text-primary">€{centsToEurStr(pickupCents)}</span>
                      </div>
                    )}
                    <div className="border-t border-theme-border/50 pt-2 mt-2">
                      <div className="flex justify-between items-center">
                        <span className="font-bold text-dr7-gold">Totale da saldare</span>
                        <span className="font-mono text-xl font-bold text-dr7-gold">
                          €{centsToEurStr(totalAmountCents)}
                        </span>
                      </div>
                    </div>
                  </div>
                </div>
              )
            })()}

            {/* Conferma Prenotazione — non scade dopo 1h, visibile in rosso con nome cliente.
                17/09/2026 (direzione): di nuovo in fondo al modulo, sopra Salva. */}
            {formData.payment_status !== 'paid' && formData.payment_status !== 'completed' && formData.payment_status !== 'succeeded' && (
              <div className={`mt-4 flex items-start gap-2 p-3 rounded-lg border ${confirmBooking ? 'border-red-500 bg-red-900/10' : 'border-theme-border'}`}>
                <input
                  type="checkbox"
                  id="confirm_booking"
                  checked={confirmBooking}
                  onChange={(e) => setConfirmBooking(e.target.checked)}
                  className="w-4 h-4 mt-0.5 text-red-600 bg-theme-bg-tertiary border-theme-border-light rounded focus:ring-red-500"
                />
                <label htmlFor="confirm_booking" className="text-sm text-theme-text-secondary cursor-pointer">
                  <span className="font-semibold text-red-400">Conferma Prenotazione</span>
                  <span className="block text-xs text-theme-text-muted mt-0.5">La prenotazione NON scadrà dopo 1h. In calendario apparirà in rosso con il nome del cliente invece di "Da Saldare".</span>
                </label>
              </div>
            )}
            <div className="flex flex-wrap gap-3 mt-4">
              <Button type="submit" disabled={isSubmitting} className="flex-1 sm:flex-none">
                {isSubmitting ? 'Salvataggio...' : 'Salva'}
              </Button>
              <Button type="button" variant="secondary" className="flex-1 sm:flex-none" onClick={() => { setShowForm(false); setEditingId(null); setNewCustomerMode(false); setConfirmBooking(false); resetForm() }}>
                Annulla
              </Button>
            </div>
          </form>
        )}

        {/* 25/08/2026 — l'elenco si disegna quando il form e' chiuso.
            Con il form aperto restava sotto, montato: ogni casella spuntata
            ridisegnava tutte le prenotazioni in memoria (2500+ righe, il
            doppio contando le card mobile), e il form rispondeva in ritardo.
            Alla chiusura del form l'elenco torna identico a prima. */}
        {!showForm && (
          <>
          {/* Mobile Card View */}
          <div className="lg:hidden space-y-3">
            {bookingsVisibili.length === 0 && (
                <div className="rounded-lg border border-theme-border/30 p-8 text-center text-theme-text-muted">
                  {bookingSearchQuery ? `Nessuna prenotazione trovata per "${bookingSearchQuery}"` : 'Nessuna prenotazione trovata'}
                </div>
              )}

            {/* Display bookings as cards on mobile */}
            {bookingsPaginati.map((booking) => {
              const isCarWash = booking.service_type === 'car_wash'
              // 2026-06-04: riga "auto di cortesia" (shadow rental del Prime Wash).
              // Non è un noleggio pagato: badge dedicato, niente "Pagato".
              const isCourtesy = booking.booking_details?.is_courtesy_block === true
              return (
                <div
                  key={`booking-card-${booking.id}`}
                  className="rounded-lg p-4 cursor-pointer hover:bg-theme-text-primary/5 transition-colors border border-theme-border/30"
                  onClick={() => setSelectedBooking(booking)}
                >
                  <div className="flex justify-between items-start mb-3">
                    <div className="flex-1">
                      <div className="font-semibold text-theme-text-primary mb-1 flex items-center gap-1.5 flex-wrap">
                        <span>{booking.booking_details?.customer?.fullName || booking.customer_name || 'N/A'}</span>
                        <ClientStatusBadge
                          userId={booking.user_id}
                          clienteId={isCourtesy ? null : idClienteEmtn(booking)}
                          email={booking.customer_email || booking.booking_details?.customer?.email}
                        />
                      </div>
                      <div className="text-sm text-theme-text-muted"><NumeroTelefono valore={booking.customer_phone || booking.booking_details?.customer?.phone} vuoto="-" /></div>
                      {viewMode === 'uscite' && autistiDiUscita(booking).length > 0 && (
                        <div className="text-sm text-theme-text-primary mt-1">
                          <span className="text-theme-text-muted">Autista: </span>
                          {autistiDiUscita(booking).map(a => a.full_name || a.phone).join(', ')}
                        </div>
                      )}
                    </div>
                    {isCourtesy ? (
                      <span className="px-2 py-1 rounded-full text-xs font-bold whitespace-nowrap bg-sky-500/20 text-sky-300 border border-sky-500/40">
                        AUTO DI CORTESIA
                      </span>
                    ) : (
                    <span className={`px-2 py-1 rounded-full text-xs font-medium whitespace-nowrap ${booking.payment_status === 'completed' ||
                      booking.payment_status === 'paid' ||
                      booking.payment_status === 'succeeded' ||
                      (booking.booking_details?.amountPaid && booking.booking_details.amountPaid >= booking.price_total)
                      ? 'bg-green-900 text-green-300'
                      : booking.payment_status === 'partial'
                      ? 'bg-amber-900 text-amber-300'
                      : 'bg-red-900 text-red-300'
                      }`}>
                      {booking.payment_status === 'completed' ||
                        booking.payment_status === 'paid' ||
                        booking.payment_status === 'succeeded' ||
                        (booking.booking_details?.amountPaid && booking.booking_details.amountPaid >= booking.price_total)
                        ? <>Pagato{booking.payment_method && <span className="ml-1 opacity-70">· {booking.payment_method}</span>}</>
                        : booking.payment_status === 'partial'
                        ? `Parziale €${((booking.amount_paid || 0) / 100).toFixed(0)}`
                        : 'Non Pagato'}
                    </span>
                    )}
                  </div>

                  <div className="mb-2">
                    <div className="flex items-center gap-2 text-theme-text-primary">
                      {isCarWash ? (
                        <>
                          <span className="text-sm">{booking.service_name || 'Autolavaggio'}</span>
                        </>
                      ) : (
                        <>
                          <span className="text-sm">{booking.vehicle_name}</span>
                          {isCourtesy && (
                            <span className="text-[10px] font-bold px-1.5 py-0.5 rounded bg-sky-500/15 text-sky-300 border border-sky-500/30">
                              Cortesia
                            </span>
                          )}
                        </>
                      )}
                    </div>
                    {!isCarWash && booking.vehicle_plate && (
                      <div className="text-xs text-theme-text-muted mt-1">Targa: {booking.vehicle_plate}</div>
                    )}
                  </div>

                  <div className="text-xs text-theme-text-muted mb-2">
                    {isCarWash
                      ? `${booking.appointment_date ? new Date(booking.appointment_date).toLocaleDateString('it-IT', { day: '2-digit', month: '2-digit', year: 'numeric', timeZone: 'Europe/Rome' }) : '-'}${booking.appointment_time ? ` alle ${booking.appointment_time}` : ''}`
                      : `${booking.pickup_date ? new Date(typeof booking.pickup_date === 'number' ? booking.pickup_date * 1000 : booking.pickup_date).toLocaleString('it-IT', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Rome', hour12: false }) : '-'} → ${booking.dropoff_date ? new Date(typeof booking.dropoff_date === 'number' ? booking.dropoff_date * 1000 : booking.dropoff_date).toLocaleString('it-IT', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Rome', hour12: false }) : '-'}`
                    }
                  </div>

                  <div className="flex justify-between items-center mt-3 gap-2" onClick={(e) => e.stopPropagation()}>
                    <div className="text-lg font-bold text-theme-text-primary">
                      {canViewFinancials || userEmail === 'dubai.rent7.0srl@gmail.com' ? `€${(booking.price_total / 100).toFixed(2)}` : '***'}
                    </div>
                    {(() => {
                      const isPaid = booking.payment_status === 'paid' || booking.payment_status === 'completed' || booking.payment_status === 'succeeded'
                      const hasContract = !!(booking.booking_details?.contract_generated_at || booking.contract_url)
                      const sections: GestisciSection[] = [
                        {
                          title: 'Gestione',
                          actions: [
                            { label: 'Modifica', onClick: () => void apriModificaPrenotazione(booking) },
                            { label: 'Estendi', onClick: () => handleExtendBooking(booking), visible: !isCarWash },
                            { label: 'Segna rientrata', onClick: () => setRientroBooking(booking), visible: !isCarWash && mezzoFuoriPrimaDelRientro(booking) },
                            { label: 'Cancella', onClick: () => handleDeleteBooking(booking.id, 'booking') },
                          ],
                        },
                        {
                          title: 'Documenti',
                          actions: [
                            {
                              label: hasContract ? 'Visualizza Contratto' : (generatingContract ? 'Generazione...' : 'Genera Contratto'),
                              onClick: () => { if (booking.contract_url) { window.open(booking.contract_url, '_blank') } else { handleGenerateContract(booking) } },
                              disabled: !hasContract && generatingContract,
                            },
                            { label: 'Invia Contratto', onClick: () => handleResendContract(booking), visible: hasContract },
                            { label: 'Rinvia tokenizzazione carta (rate)', onClick: () => { void rinviaTokenizzazione(booking.id) }, visible: !!pianiRateAttivi[booking.id] },
                            { label: generatingInvoice ? 'Generazione...' : 'Genera Fattura', onClick: () => handleGenerateInvoice(booking), disabled: generatingInvoice },
                          ],
                        },
                        {
                          title: 'Pagamenti',
                          actions: [
                            {
                              label: booking.booking_details?.nexi_payment_link ? 'Rinvia Link Pagamento' : 'Genera Link Pagamento',
                              onClick: () => handleResendPaymentLink(booking),
                              // Stesso gate della tabella desktop: su una
                              // prenotazione annullata il link non si genera.
                              visible: booking.status !== 'cancelled' && !isPaid && isNexiPayByLink(booking.payment_method),
                            },
                          ],
                        },
                        {
                          title: 'Altro',
                          actions: [
                            {
                              label: booking.booking_details?.auto_pronta_sent_at ? '✓ Pronta inviata' : 'Pronta',
                              onClick: () => handleAutoPronta(booking),
                              disabled: autoProntaSending || !!booking.booking_details?.auto_pronta_sent_at,
                              // eslint-disable-next-line @typescript-eslint/no-explicit-any
                              visible: booking.status !== 'cancelled' && !['car_wash', 'mechanical'].includes(String((booking as any).service_type || '').toLowerCase()),
                            },
                            { label: 'Danni & Penali', onClick: () => { setSelectedBookingForDanniPenali(booking); setDanniPenaliInitialTab('danni'); setDanniPenaliModalOpen(true) } },
                          ],
                        },
                      ]
                      // eslint-disable-next-line @typescript-eslint/no-explicit-any
                      const svcMd = String((booking as any).service_type || '').toLowerCase()
                      const showAutoProntaMd = booking.status !== 'cancelled' && !['car_wash', 'mechanical'].includes(svcMd)
                      const autoProntaDoneMd = !!booking.booking_details?.auto_pronta_sent_at
                      const fotoInviataDoneMd = !!booking.booking_details?.foto_pre_consegna_inviata_at
                      const isUscitaMd = booking.service_type === USCITA_SERVICE_TYPE
                      return (
                        <div className="flex items-center gap-2">
                          {showAutoProntaMd && (
                            <button
                              onClick={() => handleAutoPronta(booking)}
                              disabled={autoProntaSending || autoProntaDoneMd}
                              title="Notifica WhatsApp al cliente: mezzo pronto al ritiro"
                              className={`px-2.5 py-1 rounded-full text-xs font-semibold whitespace-nowrap transition-colors disabled:opacity-60 ${
                                autoProntaDoneMd
                                  ? 'bg-green-600/20 text-green-700 dark:text-green-400 cursor-default'
                                  : 'bg-green-600 hover:bg-green-700 text-white'
                              }`}
                            >
                              {autoProntaDoneMd ? '✓ Pronta' : 'Pronta'}
                            </button>
                          )}
                          {showAutoProntaMd && !isUscitaMd && (
                            <button
                              onClick={() => handleFotoInviata(booking)}
                              disabled={fotoInviataSending || fotoInviataDoneMd}
                              title="Foto e video del mezzo mandati al cliente: invia il messaggio Check-in Digitale"
                              className={`px-2.5 py-1 rounded-full text-xs font-semibold whitespace-nowrap transition-colors disabled:opacity-60 ${
                                fotoInviataDoneMd
                                  ? 'bg-sky-600/20 text-sky-700 dark:text-sky-400 cursor-default'
                                  : 'bg-sky-600 hover:bg-sky-700 text-white'
                              }`}
                            >
                              {fotoInviataDoneMd ? 'Foto inviate' : 'Foto inviata'}
                            </button>
                          )}
                          {booking.status !== 'cancelled' && (() => {
                            const gadgetFatto = gadgetGiaInviato(booking)
                            return (
                              <button
                                onClick={() => handleGadget(booking)}
                                disabled={gadgetSending || gadgetFatto}
                                title="WhatsApp al cliente: gadget DR7 in omaggio in auto (una volta per cliente)"
                                className={`px-2.5 py-1 rounded-full text-xs font-semibold whitespace-nowrap transition-colors disabled:opacity-60 ${
                                  gadgetFatto
                                    ? 'bg-amber-600/20 text-amber-700 dark:text-amber-400 cursor-default'
                                    : 'bg-amber-600 hover:bg-amber-700 text-white'
                                }`}
                              >
                                {gadgetFatto ? 'Gadget inviato' : 'Gadget'}
                              </button>
                            )
                          })()}
                          <GestisciMenu sections={sections} size="md" />
                        </div>
                      )
                    })()}
                  </div>
                </div>
              )
            })}
          </div>

          {/* Desktop Table View */}
          <div className="hidden lg:block rounded-lg overflow-x-auto">
            <div className="overflow-x-auto overflow-y-visible custom-scrollbar">
              {/* 21/10/2026: tabella larga quanto lo schermo. La colonna Car aveva
                  w-full + nowrap: la tabella superava lo schermo e Azioni
                  (Pronta / Foto inviata / Gestisci) finiva tagliata. */}
              <table className="table-auto w-full">
                <thead className="sticky top-0 z-10">
                  <tr>
                    <th className="px-2 py-2.5 text-left text-sm font-semibold text-theme-text-secondary whitespace-nowrap">Nome</th>
                    <th className="px-2 py-2.5 text-left text-sm font-semibold text-theme-text-secondary whitespace-nowrap w-px">Stato</th>
                    <th className="px-2 py-2.5 text-left text-sm font-semibold text-theme-text-secondary whitespace-nowrap">Telefono</th>
                    {viewMode === 'uscite' && (
                      <th className="px-2 py-2.5 text-left text-sm font-semibold text-theme-text-secondary whitespace-nowrap">Autista</th>
                    )}
                    <th className="px-2 py-2.5 text-left text-sm font-semibold text-theme-text-secondary whitespace-nowrap">Car</th>
                    <th className="px-2 py-2.5 text-left text-sm font-semibold text-theme-text-secondary whitespace-nowrap">Data Inizio</th>
                    <th className="px-2 py-2.5 text-left text-sm font-semibold text-theme-text-secondary whitespace-nowrap">Data Fine</th>
                    <th className="px-2 py-2.5 text-left text-sm font-semibold text-theme-text-secondary whitespace-nowrap">Pagamento</th>
                    <th className="px-2 py-2.5 text-left text-sm font-semibold text-theme-text-secondary whitespace-nowrap">Totale</th>
                    <th className="px-2 py-2.5 text-right text-sm font-semibold text-theme-text-secondary whitespace-nowrap w-px">Azioni</th>
                  </tr>
                </thead>
                <tbody>
                  {/* Display bookings from bookings table (single source of truth) */}
                  {bookingsPaginati.map((booking) => {
                    const isCarWash = booking.service_type === 'car_wash'
                    const isCancelled = booking.status === 'cancelled' || booking.status === 'annullata'
                    const isCourtesy = booking.booking_details?.is_courtesy_block === true
                    return (
                      <tr
                        key={`booking-${booking.id}`}
                        className={`border-t border-theme-border cursor-pointer ${
                          isCancelled
                            // 05/10/2026 (direzione): stesso rosso del badge
                            // "Non Pagato"; testo chiaro forzato sulle celle
                            // perche' resti leggibile anche in tema chiaro.
                            ? 'bg-red-900 hover:bg-red-800 text-red-100 [&>td]:text-red-100!'
                            : 'hover:bg-theme-bg-tertiary/30'
                        }`}
                        title={isCancelled ? 'Prenotazione annullata' : undefined}
                        onClick={() => setSelectedBooking(booking)}
                      >
                        <td className="px-2 py-2 text-sm text-theme-text-primary max-w-[220px]" title={booking.booking_details?.customer?.fullName || booking.customer_name || 'N/A'}>
                          <span className="block truncate">{booking.booking_details?.customer?.fullName || booking.customer_name || 'N/A'}</span>
                        </td>
                        <td className="px-2 py-2 text-sm whitespace-nowrap w-px">
                          <span className="inline-flex items-center gap-1">
                            <ClientStatusBadge
                              userId={booking.user_id}
                              clienteId={isCourtesy ? null : idClienteEmtn(booking)}
                              email={booking.customer_email || booking.booking_details?.customer?.email}
                            />
                          </span>
                        </td>
                        <td className="px-2 py-2 text-sm text-theme-text-primary whitespace-nowrap">
                          <NumeroTelefono valore={booking.customer_phone || booking.booking_details?.customer?.phone} vuoto="-" />
                        </td>
                        {viewMode === 'uscite' && (
                          <td className="px-2 py-2 text-sm text-theme-text-primary whitespace-nowrap">
                            {(() => {
                              const drivers = autistiDiUscita(booking)
                              if (drivers.length === 0) return <span className="text-theme-text-muted">-</span>
                              return (
                                <div className="flex flex-col leading-tight">
                                  {drivers.map((a, i) => (
                                    <span key={`${booking.id}-aut-${i}`} className="flex flex-col">
                                      <span>{a.full_name || 'Autista'}</span>
                                      {a.phone && (
                                        <span className="text-xs text-theme-text-muted">
                                          <NumeroTelefono valore={a.phone} vuoto="-" />
                                        </span>
                                      )}
                                    </span>
                                  ))}
                                </div>
                              )
                            })()}
                          </td>
                        )}
                        <td className="px-2 py-2 text-sm text-theme-text-primary min-w-[140px]">
                          {/* 05/10/2026 (direzione): scritta grande CANCELLATA nello
                              spazio libero della riga, solo se annullata. */}
                          <div className="flex items-center justify-between gap-4">
                          {isCarWash ? (
                            <span className="flex items-center gap-2">
                              <span>{booking.service_name || 'Autolavaggio'}</span>
                            </span>
                          ) : (
                            <div className="flex flex-col">
                              <span className="flex items-center gap-2">
                                <span>{booking.vehicle_name}</span>
                                {isCourtesy && (
                                  <span className="text-[10px] font-bold px-1.5 py-0.5 rounded bg-sky-500/15 text-sky-300 border border-sky-500/30">
                                    Cortesia
                                  </span>
                                )}
                              </span>
                              {booking.vehicle_plate && (
                                <span className="text-xs text-theme-text-muted">Targa: {booking.vehicle_plate}</span>
                              )}
                            </div>
                          )}
                          {isCancelled && (
                            <span className="text-2xl font-extrabold tracking-[0.3em] text-white pr-4 select-none">
                              CANCELLATA
                            </span>
                          )}
                          </div>
                        </td>
                        <td className="px-2 py-2 text-sm text-theme-text-primary whitespace-nowrap">
                          {(() => {
                            // 2026-08-25: data e ora su due righe -- la colonna
                            // occupava ~140px in linea e spingeva "Azioni" fuori
                            // dallo schermo (bottone Gestisci tagliato).
                            if (isCarWash) {
                              if (!booking.appointment_date) return '-'
                              return (
                                <div className="flex flex-col leading-tight">
                                  <span>{new Date(booking.appointment_date).toLocaleDateString('it-IT', { day: '2-digit', month: '2-digit', year: 'numeric', timeZone: 'Europe/Rome' })}</span>
                                  {booking.appointment_time && <span className="text-xs text-theme-text-muted">{booking.appointment_time}</span>}
                                </div>
                              )
                            }
                            if (!booking.pickup_date) return '-'
                            const d = new Date(typeof booking.pickup_date === 'number' ? booking.pickup_date * 1000 : booking.pickup_date)
                            return (
                              <div className="flex flex-col leading-tight">
                                <span>{d.toLocaleDateString('it-IT', { day: '2-digit', month: '2-digit', year: 'numeric', timeZone: 'Europe/Rome' })}</span>
                                <span className="text-xs text-theme-text-muted">{d.toLocaleTimeString('it-IT', { hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Rome', hour12: false })}</span>
                              </div>
                            )
                          })()}
                        </td>
                        <td className="px-2 py-2 text-sm text-theme-text-primary whitespace-nowrap">
                          {(() => {
                            if (isCarWash) {
                              if (!booking.appointment_date || !booking.appointment_time) return '-'
                              return (
                                <div className="flex flex-col leading-tight">
                                  <span>{new Date(booking.appointment_date).toLocaleDateString('it-IT', { day: '2-digit', month: '2-digit', year: 'numeric', timeZone: 'Europe/Rome' })}</span>
                                  <span className="text-xs text-theme-text-muted">{calculateCarWashEndTime(booking.appointment_date, booking.appointment_time, booking.price_total)}</span>
                                </div>
                              )
                            }
                            if (!booking.dropoff_date) return '-'
                            const d = new Date(typeof booking.dropoff_date === 'number' ? booking.dropoff_date * 1000 : booking.dropoff_date)
                            return (
                              <div className="flex flex-col leading-tight">
                                <span>{d.toLocaleDateString('it-IT', { day: '2-digit', month: '2-digit', year: 'numeric', timeZone: 'Europe/Rome' })}</span>
                                <span className="text-xs text-theme-text-muted">{d.toLocaleTimeString('it-IT', { hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Rome', hour12: false })}</span>
                              </div>
                            )
                          })()}
                        </td>
                        <td className="px-2 py-2 text-sm whitespace-nowrap">
                          {isCourtesy ? (
                            <span className="px-2 py-1 rounded-full text-xs font-bold whitespace-nowrap bg-sky-500/20 text-sky-300 border border-sky-500/40">
                              AUTO DI CORTESIA
                            </span>
                          ) : (
                          <span className={`px-2 py-1 rounded-full text-xs font-medium whitespace-nowrap ${booking.payment_status === 'completed' ||
                            booking.payment_status === 'paid' ||
                            booking.payment_status === 'succeeded' ||
                            (booking.booking_details?.amountPaid && booking.booking_details.amountPaid >= booking.price_total)
                            ? 'bg-green-900 text-green-300'
                            : booking.payment_status === 'partial'
                            ? 'bg-amber-900 text-amber-300'
                            : 'bg-red-900 text-red-300'
                            }`}>
                            {booking.payment_status === 'completed' ||
                              booking.payment_status === 'paid' ||
                              booking.payment_status === 'succeeded' ||
                              (booking.booking_details?.amountPaid && booking.booking_details.amountPaid >= booking.price_total)
                              ? 'Pagato'
                              : booking.payment_status === 'partial'
                              ? `Parziale €${((booking.amount_paid || 0) / 100).toFixed(0)}`
                              : 'Non Pagato'}
                          </span>
                          )}
                        </td>
                        <td className="px-2 py-2 text-sm text-theme-text-primary whitespace-nowrap">
                          {canViewFinancials || userEmail === 'dubai.rent7.0srl@gmail.com' ? `€${(booking.price_total / 100).toFixed(2)}` : '***'}
                        </td>
                        <td className="px-2 py-2 text-sm w-px whitespace-nowrap" onClick={(e) => e.stopPropagation()}>
                          {(() => {
                            const isPaid = booking.payment_status === 'paid' || booking.payment_status === 'completed' || booking.payment_status === 'succeeded'
                            const sections: GestisciSection[] = [
                              {
                                title: 'Gestione',
                                actions: [
                                  { label: 'Modifica', onClick: () => void apriModificaPrenotazione(booking), visible: booking.status !== 'cancelled' },
                                  { label: 'Estendi', onClick: () => handleExtendBooking(booking), visible: booking.status !== 'cancelled' && !isCarWash },
                                  { label: 'Segna rientrata', onClick: () => setRientroBooking(booking), visible: !isCarWash && mezzoFuoriPrimaDelRientro(booking) },
                                  { label: 'Cancella', onClick: () => handleDeleteBooking(booking.id, 'booking'), visible: booking.status !== 'cancelled' },
                                ],
                              },
                              {
                                title: 'Documenti',
                                actions: [
                                  {
                                    label: booking.contract_url ? 'Visualizza Contratto' : (generatingContract ? 'Generazione...' : 'Genera Contratto'),
                                    onClick: () => { if (booking.contract_url) { window.open(booking.contract_url, '_blank') } else { handleGenerateContract(booking) } },
                                    disabled: !booking.contract_url && generatingContract,
                                    visible: booking.status !== 'cancelled',
                                  },
                                  {
                                    label: 'Invia Contratto',
                                    onClick: () => handleResendContract(booking),
                                    visible: booking.status !== 'cancelled' && !!booking.contract_url,
                                  },
                                  {
                                    label: 'Rinvia tokenizzazione carta (rate)',
                                    onClick: () => { void rinviaTokenizzazione(booking.id) },
                                    visible: booking.status !== 'cancelled' && !!pianiRateAttivi[booking.id],
                                  },
                                  {
                                    label: generatingInvoice ? 'Generazione...' : 'Genera Fattura',
                                    onClick: () => handleGenerateInvoice(booking),
                                    disabled: generatingInvoice,
                                    visible: booking.status !== 'cancelled',
                                  },
                                ],
                              },
                              {
                                title: 'Pagamenti',
                                actions: [
                                  {
                                    label: booking.booking_details?.nexi_payment_link ? 'Rinvia Link Pagamento' : 'Genera Link Pagamento',
                                    onClick: () => handleResendPaymentLink(booking),
                                    visible: booking.status !== 'cancelled' && !isPaid && isNexiPayByLink(booking.payment_method),
                                  },
                                ],
                              },
                              {
                                title: 'Altro',
                                actions: [
                                  {
                                    label: booking.booking_details?.auto_pronta_sent_at ? '✓ Pronta inviata' : 'Pronta',
                                    onClick: () => handleAutoPronta(booking),
                                    disabled: autoProntaSending || !!booking.booking_details?.auto_pronta_sent_at,
                                    // eslint-disable-next-line @typescript-eslint/no-explicit-any
                                    visible: booking.status !== 'cancelled' && !['car_wash', 'mechanical'].includes(String((booking as any).service_type || '').toLowerCase()),
                                  },
                                  {
                                    label: 'Danni & Penali',
                                    onClick: () => { setSelectedBookingForDanniPenali(booking); setDanniPenaliInitialTab('danni'); setDanniPenaliModalOpen(true) },
                                  },
                                ],
                              },
                            ]
                            // eslint-disable-next-line @typescript-eslint/no-explicit-any
                            const svc = String((booking as any).service_type || '').toLowerCase()
                            const showAutoPronta = booking.status !== 'cancelled' && !['car_wash', 'mechanical'].includes(svc)
                            const autoProntaDone = !!booking.booking_details?.auto_pronta_sent_at
                            const fotoInviataDone = !!booking.booking_details?.foto_pre_consegna_inviata_at
                            const isUscitaRow = booking.service_type === USCITA_SERVICE_TYPE
                            return (
                              <div className="flex items-center justify-end gap-1.5">
                                {showAutoPronta && (
                                  <button
                                    onClick={() => handleAutoPronta(booking)}
                                    disabled={autoProntaSending || autoProntaDone}
                                    title="Notifica WhatsApp al cliente: mezzo pronto al ritiro"
                                    className={`px-2 py-1 rounded-full text-xs font-semibold whitespace-nowrap transition-colors disabled:opacity-60 ${
                                      autoProntaDone
                                        ? 'bg-green-600/20 text-green-700 dark:text-green-400 cursor-default'
                                        : 'bg-green-600 hover:bg-green-700 text-white'
                                    }`}
                                  >
                                    {autoProntaDone ? '✓ Pronta' : 'Pronta'}
                                  </button>
                                )}
                                {showAutoPronta && !isUscitaRow && (
                                  <button
                                    onClick={() => handleFotoInviata(booking)}
                                    disabled={fotoInviataSending || fotoInviataDone}
                                    title="Foto e video del mezzo mandati al cliente: invia il messaggio Check-in Digitale"
                                    className={`px-2 py-1 rounded-full text-xs font-semibold whitespace-nowrap transition-colors disabled:opacity-60 ${
                                      fotoInviataDone
                                        ? 'bg-sky-600/20 text-sky-700 dark:text-sky-400 cursor-default'
                                        : 'bg-sky-600 hover:bg-sky-700 text-white'
                                    }`}
                                  >
                                    {fotoInviataDone ? 'Foto inviate' : 'Foto inviata'}
                                  </button>
                                )}
                                {booking.status !== 'cancelled' && (() => {
                            const gadgetFatto = gadgetGiaInviato(booking)
                            return (
                              <button
                                onClick={() => handleGadget(booking)}
                                disabled={gadgetSending || gadgetFatto}
                                title="WhatsApp al cliente: gadget DR7 in omaggio in auto (una volta per cliente)"
                                className={`px-2 py-1 rounded-full text-xs font-semibold whitespace-nowrap transition-colors disabled:opacity-60 ${
                                  gadgetFatto
                                    ? 'bg-amber-600/20 text-amber-700 dark:text-amber-400 cursor-default'
                                    : 'bg-amber-600 hover:bg-amber-700 text-white'
                                }`}
                              >
                                {gadgetFatto ? 'Gadget inviato' : 'Gadget'}
                              </button>
                            )
                          })()}
                          <GestisciMenu sections={sections} size="sm" />
                              </div>
                            )
                          })()}
                        </td>
                      </tr>
                    )
                  })}

                  {bookingsVisibili.length === 0 && (
                      <tr>
                        <td colSpan={viewMode === 'uscite' ? 9 : 8} className="px-4 py-8 text-center text-theme-text-muted">
                          {bookingSearchQuery ? `Nessuna prenotazione trovata per "${bookingSearchQuery}"` : 'Nessuna prenotazione trovata'}
                        </td>
                      </tr>
                    )}
                </tbody>
              </table>
            </div>
          </div>

          {/* Barra pagine: vale sia per le card mobile sia per la tabella. */}
          <Paginazione
            pagina={bookingsPagina}
            totale={bookingsVisibili.length}
            perPagina={BOOKINGS_PER_PAGINA}
            onChange={(p) => { setBookingsPagina(p); window.scrollTo({ top: 0, behavior: 'smooth' }) }}
            etichetta={viewMode === 'uscite' ? 'uscite' : 'prenotazioni'}
          />

          </>
        )}

      {/* ── Credito Wallet insufficiente: blocco esplicito ──────────────────
          15/09/2026 (direzione): una prenotazione col Credit Wallet non si
          salva se il cliente non ha copertura. Non e' un OTP: un OTP con il
          toggle spento si auto-approva in silenzio, ed e' cosi' che era
          passata una prenotazione senza credito. Qui si esce e basta: si
          cambia metodo di pagamento. */}
      {autWallet.modale}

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
              <Button type="button" onClick={() => setWalletInsufficiente(null)}>Ho capito</Button>
            </div>
          </div>
        </div>
      )}

        {/* Detail Modal - Mobile Optimized */}
        {selectedBooking && (
          <div className="fixed inset-0 bg-theme-bg-primary backdrop-blur-sm flex items-end sm:items-center justify-center z-50 p-0 sm:p-4">
            <div className="w-full sm:max-w-2xl bg-theme-bg-secondary sm:rounded-lg max-h-[90vh] flex flex-col overflow-hidden border border-theme-border/30">
              {/* Modal Header */}
              <div className="flex-shrink-0  p-4 border-b border-theme-border flex justify-between items-center">
                <div>
                  <h3 className="text-lg sm:text-xl font-bold text-dr7-gold">Dettagli Prenotazione</h3>
                  <p className="text-xs text-theme-text-muted mt-0.5 font-mono tracking-wide">
                    Codice: DR7-{String(selectedBooking.id || '').substring(0, 8).toUpperCase()}
                  </p>
                </div>
                <button
                  onClick={() => setSelectedBooking(null)}
                  className="text-theme-text-muted hover:text-theme-text-primary text-2xl leading-none min-w-[44px] min-h-[44px] flex items-center justify-center"
                >
                  ×
                </button>
              </div>

              {/* Modal Content */}
              <div className="flex-1 overflow-y-auto p-4 sm:p-6 space-y-4">
                {/* 2026-06-04: banner auto di cortesia (shadow rental Prime Wash) */}
                {selectedBooking.booking_details?.is_courtesy_block === true && (
                  <div className="flex items-center gap-2 p-3 rounded-lg bg-sky-500/10 border border-sky-500/40">
                    <span className="text-xs font-bold px-2 py-0.5 rounded-full bg-sky-500/20 text-sky-300 border border-sky-500/40">
                      AUTO DI CORTESIA
                    </span>
                    <span className="text-xs text-theme-text-secondary">
                      Blocco veicolo collegato a un lavaggio Lavaggio & Meccanica — nessun pagamento dovuto.
                    </span>
                  </div>
                )}
                {/* 26/09/2026 — prenotazione fatta con una promozione del sito */}
                {selectedBooking.booking_details?.promo_id && (
                  <div className="flex flex-wrap items-center gap-2 p-3 rounded-lg bg-dr7-gold/10 border border-dr7-gold/40">
                    <span className="text-xs font-bold px-2 py-0.5 rounded-full bg-dr7-gold/20 text-dr7-gold border border-dr7-gold/40">
                      PROMO
                    </span>
                    <span className="text-xs text-theme-text-secondary">
                      {selectedBooking.booking_details?.promo_titolo || 'Promozione'}
                      {selectedBooking.booking_details?.promo_prezzo_giorno != null
                        ? ` · € ${Number(selectedBooking.booking_details.promo_prezzo_giorno).toLocaleString('it-IT', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}/giorno`
                        : ''}
                    </span>
                  </div>
                )}
                {/* Customer Info */}
                <div className=" p-4 rounded-lg">
                  <h4 className="font-semibold text-theme-text-primary mb-3 flex items-center gap-2">
                    Cliente
                  </h4>
                  <div className="space-y-2 text-sm">
                    <div><span className="text-theme-text-muted">Nome:</span> <span className="text-theme-text-primary">{selectedBooking.booking_details?.customer?.fullName || selectedBooking.customer_name || 'N/A'}</span></div>
                    <div className="flex items-center justify-between">
                      <div>
                        <span className="text-theme-text-muted">Telefono:</span> <span className="text-theme-text-primary">{selectedBooking.customer_phone || selectedBooking.booking_details?.customer?.phone || '-'}</span>
                      </div>
                      {(selectedBooking.customer_phone || selectedBooking.booking_details?.customer?.phone) && (
                        <a
                          href={`tel:${selectedBooking.customer_phone || selectedBooking.booking_details?.customer?.phone}`}
                          className="px-3 py-1 bg-green-600/30 hover:bg-green-600/50 rounded-full text-theme-text-primary rounded-full text-xs font-medium transition-colors"
                        >
                          Chiama
                        </a>
                      )}
                    </div>
                  </div>
                </div>

                {/* Service Info */}
                <div className=" p-4 rounded-lg">
                  <h4 className="font-semibold text-theme-text-primary mb-3 flex items-center gap-2">
                    Car
                  </h4>
                  <div className="space-y-2 text-sm">
                    {selectedBooking.service_type === 'car_wash' ? (
                      <>
                        <div><span className="text-theme-text-muted">Tipo:</span> <span className="text-theme-text-primary">{selectedBooking.service_name || 'Autolavaggio'}</span></div>
                        <div><span className="text-theme-text-muted">Data:</span> <span className="text-theme-text-primary">{selectedBooking.appointment_date ? new Date(selectedBooking.appointment_date).toLocaleDateString('it-IT', { dateStyle: 'full' }) : '-'}</span></div>
                        <div><span className="text-theme-text-muted">Ora:</span> <span className="text-theme-text-primary">{selectedBooking.appointment_time || '-'}</span></div>
                        {selectedBooking.booking_details?.additionalService && (
                          <div><span className="text-theme-text-muted">Servizio Aggiuntivo:</span> <span className="text-theme-text-primary">{selectedBooking.booking_details.additionalService}</span></div>
                        )}
                      </>
                    ) : (
                      <>
                        <div><span className="text-theme-text-muted">Veicolo:</span> <span className="text-theme-text-primary">{selectedBooking.vehicle_name || '-'}</span></div>
                        {selectedBooking.vehicle_plate && (
                          <div><span className="text-theme-text-muted">Targa:</span> <span className="text-theme-text-primary">{selectedBooking.vehicle_plate}</span></div>
                        )}
                        <div><span className="text-theme-text-muted">Ritiro:</span> <span className="text-theme-text-primary">{selectedBooking.pickup_date ? new Date(typeof selectedBooking.pickup_date === 'number' ? selectedBooking.pickup_date * 1000 : selectedBooking.pickup_date).toLocaleString('it-IT', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false }) : '-'}</span></div>
                        <div><span className="text-theme-text-muted">Luogo Ritiro:</span> <span className="text-theme-text-primary">{(() => {
                          // Sulle uscite `pickup_location` e' l'ID della tendina
                          // ('domicilio', 'dr7_office', id di Centralina Pro):
                          // qui va il nome in chiaro con l'indirizzo vero.
                          if (selectedBooking.service_type !== USCITA_SERVICE_TYPE) return selectedBooking.pickup_location || '-'
                          const u = selectedBooking.booking_details?.uscita
                          const l = luogoUscita(u?.pickup?.place || selectedBooking.pickup_location, u?.pickup?.address, rentalConfig?.pickup_locations)
                          return l.address && l.address !== '—' ? `${l.name} — ${l.address}` : l.name
                        })()}</span></div>
                        <div><span className="text-theme-text-muted">Riconsegna:</span> <span className="text-theme-text-primary">{selectedBooking.dropoff_date ? new Date(typeof selectedBooking.dropoff_date === 'number' ? selectedBooking.dropoff_date * 1000 : selectedBooking.dropoff_date).toLocaleString('it-IT', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false }) : '-'}</span></div>
                        <div><span className="text-theme-text-muted">Luogo Riconsegna:</span> <span className="text-theme-text-primary">{(() => {
                          if (selectedBooking.service_type !== USCITA_SERVICE_TYPE) return selectedBooking.dropoff_location || '-'
                          const u = selectedBooking.booking_details?.uscita
                          const l = luogoUscita(u?.dropoff?.place || selectedBooking.dropoff_location, u?.dropoff?.address, rentalConfig?.pickup_locations)
                          return l.address && l.address !== '—' ? `${l.name} — ${l.address}` : l.name
                        })()}</span></div>
                        {/* 04/09/2026: assicurazione, cauzione, KM, FLEX e consegna
                            a domicilio sono campi del NOLEGGIO. Su un'uscita
                            straordinaria non esistono e la scheda inventava
                            "Kasko Base" / "KM Illimitati": i dati veri
                            dell'uscita stanno nel riquadro qui sotto. */}
                        {selectedBooking.service_type !== USCITA_SERVICE_TYPE && (
                          <>
                        <div><span className="text-theme-text-muted">Assicurazione:</span> <span className="text-dr7-gold">{(() => {
                          // Solo Centralina Pro: se l'id salvato non c'e' piu'
                          // in Centralina non si inventa un nome.
                          const rawId = selectedBooking.booking_details?.insuranceOption || ''
                          return getInsuranceNameById(rentalConfig, rawId) || '—'
                        })()}</span></div>
                        <div><span className="text-theme-text-muted">Cauzione:</span> <span className="text-theme-text-primary">{
                          // 2026-05-29: rimosso label hardcoded "+30%" — il
                          // valore reale viene da Centralina Pro (puo' essere
                          // un fisso, %, o per-day). Mostriamo solo l'importo
                          // effettivo salvato sul booking, niente percentuale
                          // inventata.
                          selectedBooking.booking_details?.depositOption === 'no_deposit'
                            ? `Senza cauzione (+€${Number(selectedBooking.booking_details?.noDepositSurcharge || 0).toFixed(2)})`
                            : (selectedBooking.deposit_amount || selectedBooking.booking_details?.deposit)
                              ? `€${selectedBooking.deposit_amount || selectedBooking.booking_details?.deposit}`
                              : 'N/A'
                        }</span></div>
                        {!isAltroBusiness && (
                          <>
                        <div><span className="text-theme-text-muted">Territorio consentito:</span> <span className="text-theme-text-primary">{territorioContratto(selectedBooking.booking_details, selectedBooking.created_at, territorioPredefinito) || 'Non indicato'}</span></div>
                        <div><span className="text-theme-text-muted">Km alla consegna:</span> <span className="text-theme-text-primary">{quadroContratto(selectedBooking.booking_details).km}</span></div>
                        <div><span className="text-theme-text-muted">Carburante alla riconsegna:</span> <span className="text-theme-text-primary">{quadroContratto(selectedBooking.booking_details).carburante}</span></div>
                          </>
                        )}
                        <div><span className="text-theme-text-muted">KM:</span> <span className="text-theme-text-primary">{(() => {
                          const bd = selectedBooking.booking_details as Record<string, unknown> | undefined;
                          const isUnlimitedFlag = bd?.unlimited_km === true
                            || bd?.km_limit === 'Illimitati'
                            || (bd?.kmPackage as { type?: string } | undefined)?.type === 'unlimited'
                            || Number((bd?.kmPackage as { includedKm?: number } | undefined)?.includedKm) >= 9999;
                          if (isUnlimitedFlag) return 'KM Illimitati';
                          const rawLimit = bd?.km_limit as string | number | undefined;
                          const perDayMatch = typeof rawLimit === 'string' ? rawLimit.match(/^(\d+)\/giorno$/) : null;
                          if (perDayMatch && selectedBooking.pickup_date && selectedBooking.dropoff_date) {
                            const kmPerDay = parseInt(perDayMatch[1]);
                            const days = Math.ceil((new Date(selectedBooking.dropoff_date).getTime() - new Date(selectedBooking.pickup_date).getTime()) / (1000 * 60 * 60 * 24));
                            return `${kmPerDay * days} Km (${kmPerDay}/g x ${days}gg)`;
                          }
                          const numLimit = typeof rawLimit === 'string' ? parseInt(rawLimit, 10) : (typeof rawLimit === 'number' ? rawLimit : NaN);
                          if (Number.isFinite(numLimit) && numLimit > 0) return `${numLimit} km`;
                          const pkgKm = Number((bd?.kmPackage as { includedKm?: number } | undefined)?.includedKm);
                          if (Number.isFinite(pkgKm) && pkgKm > 0) return `${pkgKm} km`;
                          const pkgsTotal = Array.isArray(bd?.km_packages)
                            ? (bd?.km_packages as Array<{ total_km?: number }>).reduce((s, p) => s + (Number(p?.total_km) || 0), 0)
                            : 0;
                          if (pkgsTotal > 0) return `${pkgsTotal} km`;
                          return rawLimit ? `${rawLimit} km` : 'KM Illimitati';
                        })()}</span></div>
                        {(() => {
                          const bd = selectedBooking.booking_details as Record<string, unknown> | undefined;
                          const hasFlex = bd?.dr7_flex === true
                            || (bd?.extras_detail as { flex?: boolean } | undefined)?.flex === true;
                          if (!hasFlex) return null;
                          const flexCost = Number(bd?.flex_cost) || 0;
                          return (
                            <div className="mt-2 pt-2 border-t border-theme-border/30 flex items-center gap-2">
                              <span className="px-2 py-0.5 rounded-full text-[10px] font-bold uppercase tracking-wide bg-dr7-gold/20 text-dr7-gold border border-dr7-gold/40">
                                DR7 FLEX
                              </span>
                              {flexCost > 0 && (
                                <span className="text-xs text-theme-text-muted">€{flexCost.toFixed(2)}</span>
                              )}
                              <span className="text-xs text-theme-text-muted">4 condizioni FLEX attive</span>
                            </div>
                          );
                        })()}
                        {(selectedBooking.delivery_enabled || selectedBooking.booking_details?.delivery_enabled) && (
                          <div className="mt-2 pt-2 border-t border-theme-border/30">
                            <span className="text-theme-text-muted">Consegna a domicilio:</span>
                            <span className="text-theme-text-primary ml-1">
                              {(() => { const addr = selectedBooking.delivery_address || selectedBooking.booking_details?.delivery_address; return addr ? `${addr.street}, ${addr.city}` : 'Si' })()}
                              {' '}(€{((selectedBooking.delivery_fee || 0) / 100).toFixed(2)})
                            </span>
                          </div>
                        )}
                        {(selectedBooking.pickup_enabled || selectedBooking.booking_details?.pickup_enabled) && (
                          <div>
                            <span className="text-theme-text-muted">Ritiro a domicilio:</span>
                            <span className="text-theme-text-primary ml-1">
                              {(() => { const addr = selectedBooking.pickup_address || selectedBooking.booking_details?.pickup_address; return addr ? `${addr.street}, ${addr.city}` : 'Si' })()}
                              {' '}(€{((selectedBooking.pickup_fee || 0) / 100).toFixed(2)})
                            </span>
                          </div>
                        )}
                          </>
                        )}
                      </>
                    )}
                  </div>
                </div>

                {/* Dettaglio Uscita Straordinaria — 04/09/2026.
                    La scheda mostrava solo i campi comuni alle prenotazioni:
                    autisti, indirizzi esatti, motivazioni, servizi extra e note
                    restavano invisibili anche se salvati sulla riga. */}
                {selectedBooking.service_type === USCITA_SERVICE_TYPE && (() => {
                  const u = selectedBooking.booking_details?.uscita
                  if (!u) return null
                  const autisti = Array.isArray(u.autisti) ? u.autisti : []
                  const partenza = luogoUscita(u.pickup?.place, u.pickup?.address, rentalConfig?.pickup_locations)
                  const rientro = luogoUscita(u.dropoff?.place, u.dropoff?.address, rentalConfig?.pickup_locations)
                  const dataOra = (d?: string, t?: string) => {
                    if (!d) return '-'
                    const [y, m, g] = String(d).split('-')
                    const data = y && m && g ? `${g}/${m}/${y}` : String(d)
                    return t ? `${data} alle ${t}` : data
                  }
                  const servizi = Array.isArray(u.servizi_extra) ? u.servizi_extra : []
                  const collegata = u.linked_booking_id
                    ? bookings.find(b => b.id === u.linked_booking_id)
                    : null
                  const riga = (label: string, valore: React.ReactNode) => (
                    <div className="flex gap-2">
                      <span className="text-theme-text-muted shrink-0">{label}:</span>
                      <span className="text-theme-text-primary">{valore}</span>
                    </div>
                  )
                  return (
                    <div className="p-4 rounded-lg border border-emerald-500/30 bg-emerald-500/5">
                      <h4 className="font-semibold text-theme-text-primary mb-3">Uscita Straordinaria</h4>
                      <div className="space-y-2 text-sm">
                        {riga('Titolo', u.title || '-')}
                        {riga('Stato', u.stato || '-')}
                        {riga('Motivazione', Array.isArray(u.motivazioni) && u.motivazioni.length > 0 ? u.motivazioni.join(', ') : '-')}

                        <div className="pt-2 mt-1 border-t border-theme-border/30">
                          <div className="text-theme-text-muted mb-1">Autisti</div>
                          {autisti.length === 0 ? (
                            <div className="text-theme-text-primary">Nessun autista assegnato</div>
                          ) : (
                            <div className="space-y-1">
                              {autisti.map((a: { id?: string; full_name?: string; phone?: string }, i: number) => {
                                // Ogni autista puo' guidare un mezzo diverso da
                                // quello della card (vehicle_to_drive).
                                const guidaId = (u.vehicle_to_drive || {})[a.id || '']
                                const guida = guidaId ? vehicles.find(v => v.id === guidaId) : null
                                return (
                                  <div key={`uscita-aut-${i}`} className="flex flex-wrap items-center gap-x-2">
                                    <span className="text-theme-text-primary">{a.full_name || 'Autista'}</span>
                                    {a.phone && (
                                      <span className="text-theme-text-muted">
                                        <NumeroTelefono valore={a.phone} vuoto="-" />
                                      </span>
                                    )}
                                    {guida && (
                                      <span className="text-xs text-theme-text-muted">
                                        guida: {guida.display_name}{guida.plate ? ` (${guida.plate})` : ''}
                                      </span>
                                    )}
                                  </div>
                                )
                              })}
                            </div>
                          )}
                        </div>

                        <div className="pt-2 mt-1 border-t border-theme-border/30 space-y-1">
                          <div className="text-theme-text-muted">Partenza</div>
                          {riga('Quando', dataOra(u.pickup?.date, u.pickup?.time))}
                          {riga('Luogo', partenza.name)}
                          {riga('Indirizzo', partenza.address)}
                        </div>

                        <div className="pt-2 mt-1 border-t border-theme-border/30 space-y-1">
                          <div className="text-theme-text-muted">Rientro</div>
                          {riga('Quando', dataOra(u.dropoff?.date, u.dropoff?.time))}
                          {riga('Luogo', rientro.name)}
                          {riga('Indirizzo', rientro.address)}
                        </div>

                        {u.linked_booking_id && (
                          <div className="pt-2 mt-1 border-t border-theme-border/30 space-y-1">
                            <div className="text-theme-text-muted">Prenotazione collegata</div>
                            {collegata ? (
                              <>
                                {riga('Codice', `DR7-${String(collegata.id).substring(0, 8).toUpperCase()}`)}
                                {riga('Cliente', collegata.booking_details?.customer?.fullName || collegata.customer_name || '-')}
                                {riga('Telefono', <NumeroTelefono valore={collegata.customer_phone || collegata.booking_details?.customer?.phone} vuoto="-" />)}
                                {riga('Veicolo', [collegata.vehicle_name, collegata.vehicle_plate].filter(Boolean).join(' · ') || '-')}
                              </>
                            ) : (
                              // La prenotazione collegata puo' stare fuori dal
                              // periodo caricato: si mostra almeno il codice.
                              riga('Codice', `DR7-${String(u.linked_booking_id).substring(0, 8).toUpperCase()}`)
                            )}
                          </div>
                        )}

                        {servizi.length > 0 && (
                          <div className="pt-2 mt-1 border-t border-theme-border/30 space-y-1">
                            <div className="text-theme-text-muted">Servizi extra</div>
                            {servizi.map((sv: { name?: string; quantity?: number; price?: string; stato?: string; note_operative?: string }, i: number) => (
                              <div key={`uscita-svc-${i}`} className="text-theme-text-primary">
                                {sv.name || 'Servizio'}
                                {sv.quantity && sv.quantity > 1 ? ` x${sv.quantity}` : ''}
                                {sv.price ? ` · €${sv.price}` : ''}
                                {sv.stato ? ` · ${sv.stato}` : ''}
                                {sv.note_operative ? ` · ${sv.note_operative}` : ''}
                              </div>
                            ))}
                          </div>
                        )}

                        <div className="pt-2 mt-1 border-t border-theme-border/30 space-y-1">
                          {riga('Pagamento previsto', [u.payment?.state, u.payment?.amount ? `€${u.payment.amount}` : '', u.payment?.method].filter(Boolean).join(' · ') || '-')}
                          {u.payment?.notes && riga('Note pagamento', u.payment.notes)}
                          {riga('Cauzione prevista', [u.cauzione?.state, u.cauzione?.amount ? `€${u.cauzione.amount}` : '', u.cauzione?.method].filter(Boolean).join(' · ') || '-')}
                          {u.cauzione?.notes && riga('Note cauzione', u.cauzione.notes)}
                        </div>

                        {(u.note_operative || u.note_integrative) && (
                          <div className="pt-2 mt-1 border-t border-theme-border/30 space-y-1">
                            {u.note_operative && riga('Note operative', u.note_operative)}
                            {u.note_integrative && riga('Note integrative', u.note_integrative)}
                          </div>
                        )}
                      </div>
                    </div>
                  )
                })()}

                {/* Payment Info */}
                <div className=" p-4 rounded-lg">
                  <h4 className="font-semibold text-theme-text-primary mb-3 flex items-center gap-2">
                    Pagamento
                  </h4>
                  <div className="space-y-3 text-sm">
                    <div className="flex justify-between items-center">
                      <span className="text-theme-text-muted">Importo:</span>
                      <span className="text-theme-text-primary font-bold text-xl">
                        {canViewFinancials || userEmail === 'dubai.rent7.0srl@gmail.com' ? `€${(selectedBooking.price_total / 100).toFixed(2)}` : '***'}
                      </span>
                    </div>
                    <div className="flex justify-between items-center">
                      <span className="text-theme-text-muted">Stato:</span>
                      <span className={`px-3 py-1.5 rounded text-sm font-medium ${selectedBooking.payment_status === 'completed' ||
                        selectedBooking.payment_status === 'paid' ||
                        selectedBooking.payment_status === 'succeeded' ||
                        (selectedBooking.booking_details?.amountPaid && selectedBooking.booking_details.amountPaid >= selectedBooking.price_total)
                        ? 'bg-green-900 text-green-300'
                        : selectedBooking.payment_status === 'partial'
                          ? 'bg-amber-900 text-amber-300'
                          : (selectedBooking.payment_status === 'pending' || selectedBooking.payment_status === 'unpaid' || selectedBooking.status === 'pending')
                          ? 'bg-yellow-900 text-yellow-300'
                          : selectedBooking.payment_status === 'expired'
                            ? 'bg-orange-900 text-orange-300'
                            : 'bg-red-900 text-red-300'
                        }`}>
                        {selectedBooking.payment_status === 'completed' ||
                          selectedBooking.payment_status === 'paid' ||
                          selectedBooking.payment_status === 'succeeded' ||
                          (selectedBooking.booking_details?.amountPaid && selectedBooking.booking_details.amountPaid >= selectedBooking.price_total)
                          ? <>Pagato{selectedBooking.payment_method && <span className="ml-1 opacity-70">· {selectedBooking.payment_method}</span>}</>
                          : selectedBooking.payment_status === 'partial'
                            ? `Parziale €${((selectedBooking.amount_paid || 0) / 100).toFixed(0)}`
                          : (selectedBooking.payment_status === 'pending' || selectedBooking.payment_status === 'unpaid' || selectedBooking.status === 'pending')
                            ? 'Da Saldare'
                            : selectedBooking.payment_status === 'expired'
                              ? 'Scaduto'
                              : 'Non Pagato'}
                      </span>
                    </div>
                  </div>
                </div>

                {/* Notes */}
                {selectedBooking.booking_details?.notes && (
                  <div className=" p-4 rounded-lg">
                    <h4 className="font-semibold text-theme-text-primary mb-3 flex items-center gap-2">
                      Note
                    </h4>
                    <p className="text-sm text-theme-text-secondary">{selectedBooking.booking_details.notes}</p>
                  </div>
                )}

                {/* Action Buttons */}
                <div className="flex flex-col sm:flex-row gap-3 pt-4">
                  {selectedBooking.status !== 'cancelled' && (
                    <button
                      onClick={() => selectedBooking.contract_url ? window.open(selectedBooking.contract_url, '_blank') : handleGenerateContract(selectedBooking)}
                      disabled={!selectedBooking.contract_url && generatingContract}
                      className="flex-1 px-4 py-3 bg-green-600/30 hover:bg-green-600/50 rounded-full text-theme-text-primary transition-colors font-medium disabled:opacity-50"
                    >
                      {!selectedBooking.contract_url && generatingContract ? 'Generazione in corso...' : selectedBooking.contract_url ? 'Scarica Contratto' : 'Genera Contratto'}
                    </button>
                  )}
                  {selectedBooking.contract_url && (
                    <button
                      onClick={() => handleResendContract(selectedBooking)}
                      className="flex-1 px-4 py-3 bg-orange-600/30 hover:bg-orange-600/50 rounded-full text-theme-text-primary transition-colors font-medium"
                    >
                      Invia Contratto
                    </button>
                  )}
                  {selectedBooking.status !== 'cancelled' && (
                    <button
                      onClick={() => handleAutoPronta(selectedBooking)}
                      disabled={autoProntaSending || !!selectedBooking.booking_details?.auto_pronta_sent_at}
                      className={`flex-1 px-4 py-3 rounded-full transition-colors font-medium disabled:opacity-60 ${
                        selectedBooking.booking_details?.auto_pronta_sent_at
                          ? 'bg-green-600/20 text-green-600 dark:text-green-400 cursor-default'
                          : 'bg-green-600 hover:bg-green-700 text-white'
                      }`}
                    >
                      {selectedBooking.booking_details?.auto_pronta_sent_at ? '✓ Pronta inviata' : autoProntaSending ? 'Invio…' : 'Pronta'}
                    </button>
                  )}
                  {selectedBooking.status !== 'cancelled'
                    && selectedBooking.service_type !== USCITA_SERVICE_TYPE
                    // eslint-disable-next-line @typescript-eslint/no-explicit-any
                    && !['car_wash', 'mechanical'].includes(String((selectedBooking as any).service_type || '').toLowerCase()) && (
                    <button
                      onClick={() => handleFotoInviata(selectedBooking)}
                      disabled={fotoInviataSending || !!selectedBooking.booking_details?.foto_pre_consegna_inviata_at}
                      className={`flex-1 px-4 py-3 rounded-full transition-colors font-medium disabled:opacity-60 ${
                        selectedBooking.booking_details?.foto_pre_consegna_inviata_at
                          ? 'bg-sky-600/20 text-sky-600 dark:text-sky-400 cursor-default'
                          : 'bg-sky-600 hover:bg-sky-700 text-white'
                      }`}
                    >
                      {selectedBooking.booking_details?.foto_pre_consegna_inviata_at ? 'Foto inviate' : fotoInviataSending ? 'Invio…' : 'Foto inviata'}
                    </button>
                  )}
                  {/* Pre-Auth Cauzione disabled — Nexi capture not reliable via API */}
                  {selectedBooking.status !== 'cancelled' && (
                    <button
                      onClick={() => {
                        handleDeleteBooking(selectedBooking.id, 'booking')
                        setSelectedBooking(null)
                      }}
                      className="flex-1 px-4 py-3 bg-red-600/30 hover:bg-red-600/50 rounded-full text-theme-text-primary rounded-full transition-colors font-medium"
                    >
                      Cancella Prenotazione
                    </button>
                  )}
                  <button
                    onClick={() => setSelectedBooking(null)}
                    className="flex-1 px-4 py-3 bg-theme-bg-tertiary hover:bg-theme-bg-hover text-theme-text-primary rounded-full transition-colors font-medium"
                  >
                    Chiudi
                  </button>
                </div>
              </div>
            </div>
          </div>
        )}

        {/* Kasko modificata per questa volta: prezzo e franchigie concordati */}
        {kaskoDaModificare && (() => {
          const veicolo = vehicles.find(v => v.id === formData.vehicle_id)
          const opzioni = getInsuranceOptions(veicolo, customerTier?.tier, configOverlay, rentalConfig)
          const scelta = opzioni.find(o => o.id === formData.insurance_option)
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          const proOpt = rentalConfig ? (getInsuranceOptionById(rentalConfig as any, formData.insurance_option) as any) : null
          return (
            <ModificaKaskoModal
              opzioneId={String(formData.insurance_option)}
              opzioneNome={scelta?.label || proOpt?.name || String(formData.insurance_option)}
              prezzoListino={scelta?.pricePerDay ?? proOpt?.daily_price ?? 0}
              franchigiaListino={proOpt?.deductible_fixed ?? ''}
              scopertoListino={proOpt?.deductible_percent ?? ''}
              valore={modificaAttiva(formData.insurance_option, formData.kasko_una_volta) ? formData.kasko_una_volta : null}
              onClose={() => setKaskoDaModificare(false)}
              onSalva={(v) => { setFormData(prev => ({ ...prev, kasko_una_volta: v })); setKaskoDaModificare(false) }}
            />
          )
        })()}

        {/* Missing Fields Modal - Shows only the missing fields */}
        {garantiDaChiamare && (
          <TelefonoGaranteModal
            garanti={garantiDaChiamare}
            onAnnulla={() => setGarantiDaChiamare(null)}
            onConferma={campi => {
              setGarantiDaChiamare(null)
              setFormData(prev => ({ ...prev, ...campi }))
              setRiprendiSalva(true)
            }}
          />
        )}
        {showMissingDataModal && tempCustomerData && (tempCustomerData.id || currentValidationBooking?.user_id) && (
          <MissingFieldsModal
            isOpen={showMissingDataModal}
            customerId={tempCustomerData.id || currentValidationBooking?.user_id}
            customerData={tempCustomerData}
            missingFields={missingFields}
            contesto={validationContext === 'contract' ? 'contratto' : validationContext === 'invoice' ? 'fattura' : 'prenotazione'}
            onProsegui={contrattoDaGenerareComunque ? () => {
              const richiesta = contrattoDaGenerareComunque
              setShowMissingDataModal(false)
              setContrattoDaGenerareComunque(null)
              handleGenerateContract(richiesta.booking, true, { ...(richiesta.opts || {}), ignoraDatiMancanti: true })
            } : undefined}
            onClose={() => { setShowMissingDataModal(false); setContrattoDaGenerareComunque(null) }}
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            onSave={async (updatedData: any) => {
              try {
                logger.log('[ReservationsTab] Missing fields saved:', updatedData)

                const resolvedCustomerId = updatedData.id

                // If in booking context, update form to use this customer
                if (validationContext === 'booking') {
                  logger.log('[ReservationsTab] Resuming booking with customer:', resolvedCustomerId)
                  setFormData(prev => ({ ...prev, customer_id: resolvedCustomerId }))
                  setNewCustomerMode(false)
                }

                // Reload data to refresh customer list
                await loadData()
                const optsContratto = contrattoDaGenerareComunque?.opts
                setShowMissingDataModal(false)
                setContrattoDaGenerareComunque(null)

                // If in booking context, automatically continue with booking submission
                if (validationContext === 'booking') {
                  logger.log('[ReservationsTab] Auto-resuming booking submission...')
                  // Use setTimeout to ensure state updates have propagated
                  setTimeout(() => {
                    processBookingSubmission(true, resolvedCustomerId)
                  }, 100)
                }
                // If in contract/invoice context, retry generation
                else if (validationContext === 'contract' && currentValidationBooking) {
                  logger.log('[ReservationsTab] Retrying contract generation...')
                  setTimeout(() => {
                    handleGenerateContract(currentValidationBooking, true, optsContratto)
                  }, 100)
                } else if (validationContext === 'invoice' && currentValidationBooking) {
                  logger.log('[ReservationsTab] Retrying invoice generation...')
                  setTimeout(() => {
                    handleGenerateInvoice(currentValidationBooking)
                  }, 100)
                }
              } catch (error: unknown) {
                const _errMsg = error instanceof Error ? error.message : String(error)
                console.error('[ReservationsTab] Error after saving missing fields:', error)
                alert(`Errore: ${_errMsg}`)
              }
            }}
          />
        )}




        {/* ===== EXTEND BOOKING MODAL ===== */}
        {showExtendModal && extendingBooking && (
          <div className="fixed inset-0 bg-theme-overlay backdrop-blur-sm flex items-end sm:items-center justify-center z-50 p-0 sm:p-4" onClick={() => setShowExtendModal(false)}>
            <div className="bg-theme-bg-secondary sm:rounded-lg p-4 sm:p-6 w-full sm:max-w-md max-h-[90vh] overflow-y-auto shadow-xl border border-theme-border/50" onClick={(e) => e.stopPropagation()}>
              <h3 className="text-xl font-bold mb-4 text-purple-400">Estendi Prenotazione</h3>

              {/* Current Booking Info */}
              <div className="bg-theme-bg-secondary/50 rounded-lg p-3 mb-4">
                <div className="text-sm text-theme-text-muted">Cliente</div>
                <div className="text-theme-text-primary font-medium">{extendingBooking.customer_name || extendingBooking.booking_details?.customer?.fullName || 'N/A'}</div>
                <div className="text-sm text-theme-text-muted mt-2">Veicolo</div>
                <div className="text-theme-text-primary font-medium">{extendingBooking.vehicle_name || 'N/A'}</div>
                <div className="text-sm text-theme-text-muted mt-2">Riconsegna Attuale</div>
                <div className="text-theme-text-primary font-medium">
                  {new Date(extendingBooking.dropoff_date).toLocaleString('it-IT', {
                    day: '2-digit',
                    month: '2-digit',
                    year: 'numeric',
                    hour: '2-digit',
                    minute: '2-digit',
                    timeZone: 'Europe/Rome'
                  })}
                </div>
              </div>

              {/* Extension Form */}
              <div className="space-y-4">
                <div>
                  <label className="block text-sm font-medium text-theme-text-secondary mb-1">Nuova Data Riconsegna</label>
                  <EuropeanDateInput
                    value={extendData.new_return_date}
                    onChange={(__v: string) => setExtendData({ ...extendData, new_return_date: __v })}
                    className="w-full px-3 py-2 bg-theme-bg-secondary border border-theme-border rounded-lg text-theme-text-primary focus:outline-none focus:border-purple-500"
                  />
                </div>

                <div>
                  <label className="block text-sm font-medium text-theme-text-secondary mb-1">Nuovo Orario Riconsegna</label>
                  <select
                    value={extendData.new_return_time}
                    onChange={(e) => setExtendData({ ...extendData, new_return_time: e.target.value })}
                    className="w-full px-3 py-2 bg-theme-bg-secondary border border-theme-border rounded-lg text-theme-text-primary focus:outline-none focus:border-purple-500"
                  >
                    {TIME_OPTIONS.map(opt => (
                      <option key={opt.value} value={opt.value}>{opt.label}</option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block text-sm font-medium text-theme-text-secondary mb-1">Importo Aggiuntivo (€)</label>
                  <MoneyInput
                    min="0"
                    value={extendData.additional_amount}
                    onChange={(__v: string) => setExtendData({ ...extendData, additional_amount: __v })}
                    className="w-full px-3 py-2 bg-theme-bg-secondary border border-theme-border rounded-lg text-theme-text-primary focus:outline-none focus:border-purple-500"
                    placeholder="0.00"
                  />
                </div>

                {/* KM Extension */}
                <div className="bg-theme-bg-secondary/50 rounded-lg p-3 space-y-3">
                  <div className="flex items-center justify-between">
                    <span className="text-sm font-medium text-theme-text-secondary">
                      Km attuali: <span className="text-theme-text-primary font-bold">
                        {extendingBooking.booking_details?.unlimited_km || extendingBooking.booking_details?.km_limit === 'Illimitati'
                          ? 'Illimitati'
                          : `${extendingBooking.booking_details?.km_limit || '0'} Km`}
                      </span>
                    </span>
                  </div>
                  <label className="flex items-center gap-2 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={extendData.extension_unlimited_km}
                      onChange={(e) => setExtendData({ ...extendData, extension_unlimited_km: e.target.checked, extension_km_added: '' })}
                      className="w-4 h-4 accent-purple-500"
                    />
                    <span className="text-sm font-medium text-theme-text-secondary">Km Illimitati</span>
                  </label>
                  {!extendData.extension_unlimited_km && (
                    <div>
                      <label className="block text-sm font-medium text-theme-text-secondary mb-1">Km da Aggiungere</label>
                      <input
                        type="number"
                        min="0"
                        step="10"
                        value={extendData.extension_km_added}
                        onChange={(e) => setExtendData({ ...extendData, extension_km_added: e.target.value })}
                        className="w-full px-3 py-2 bg-theme-bg-secondary border border-theme-border rounded-lg text-theme-text-primary focus:outline-none focus:border-purple-500"
                        placeholder="es. 100"
                      />
                      {extendData.extension_km_added && parseInt(extendData.extension_km_added) > 0 && (
                        <p className="text-xs text-purple-400 mt-1">
                          Nuovo totale: {parseInt(String(extendingBooking.booking_details?.km_limit || '0')) + parseInt(extendData.extension_km_added)} Km
                        </p>
                      )}
                    </div>
                  )}
                </div>

                <div>
                  <label className="block text-sm font-medium text-theme-text-secondary mb-1">Stato Pagamento Estensione</label>
                  <select
                    value={extendData.extension_payment_status}
                    onChange={(e) => setExtendData({ ...extendData, extension_payment_status: e.target.value as 'paid' | 'pending' | 'nexi_pay_by_link' })}
                    className="w-full px-3 py-2 bg-theme-bg-secondary border border-theme-border rounded-lg text-theme-text-primary focus:outline-none focus:border-purple-500"
                  >
                    <option value="pending">Da Saldare</option>
                    <option value="nexi_pay_by_link">Nexi Pay by Link</option>
                    <option value="paid">Pagato</option>
                  </select>
                </div>

                {extendData.extension_payment_status === 'paid' && (
                  <div>
                    <label className="block text-sm font-medium text-theme-text-secondary mb-1">Metodo Pagamento Estensione</label>
                    <select
                      value={extendData.extension_payment_method}
                      onChange={(e) => {
                        setExtendData({ ...extendData, extension_payment_method: e.target.value })
                        // 17/09/2026 (direzione): Credit Wallet -> codice al cliente subito.
                        const supplemento = eurToCents(extendData.additional_amount || '0') / 100
                        if (extendingBooking && isCreditWallet(e.target.value) && supplemento > 0) {
                          autWallet.chiediSeWallet(e.target.value, {
                            cliente: {
                              userId: extendingBooking.user_id || null,
                              email: extendingBooking.customer_email || extendingBooking.booking_details?.customer?.email || null,
                            },
                            customerName: extendingBooking.customer_name || undefined,
                            totaleEur: supplemento,
                          })
                        }
                      }}
                      className="w-full px-3 py-2 bg-theme-bg-secondary border border-theme-border rounded-lg text-theme-text-primary focus:outline-none focus:border-purple-500"
                    >
                      <option value="">-- Seleziona --</option>
                      {paymentMethods.map(pm => (
                        <option key={pm.key} value={pm.label}>{pm.label}</option>
                      ))}
                      {extendData.extension_payment_method && !paymentMethods.some(pm => pm.label === extendData.extension_payment_method) && (
                        <option value={extendData.extension_payment_method}>{extendData.extension_payment_method}</option>
                      )}
                    </select>
                  </div>
                )}

                {extendData.extension_payment_status === 'nexi_pay_by_link' && (
                  <div>
                    <label className="block text-sm font-medium text-theme-text-secondary mb-1">Validità Link</label>
                    <select
                      value={extendData.link_expiration_hours}
                      onChange={(e) => setExtendData({ ...extendData, link_expiration_hours: e.target.value })}
                      className="w-full px-3 py-2 bg-theme-bg-secondary border border-theme-border rounded-lg text-theme-text-primary focus:outline-none focus:border-purple-500"
                    >
                      <option value="1">1 ora</option>
                      <option value="12">12 ore</option>
                      <option value="24">24 ore</option>
                    </select>
                  </div>
                )}

                <div>
                  <label className="block text-sm font-medium text-theme-text-secondary mb-1">Note (opzionale)</label>
                  <textarea
                    value={extendData.notes}
                    onChange={(e) => setExtendData({ ...extendData, notes: e.target.value })}
                    className="w-full px-3 py-2 bg-theme-bg-secondary border border-theme-border rounded-lg text-theme-text-primary focus:outline-none focus:border-purple-500 resize-none"
                    rows={2}
                    placeholder="Motivo estensione..."
                  />
                </div>

                {/* Conferma: come nel noleggio normale. Se spuntata, il contratto
                    RICONDOTTO (gia firmato, nuove date) parte SUBITO anche se
                    l'estensione e' ancora Da Saldare — il cliente ha gia l'auto. */}
                <label className="flex items-start gap-2 cursor-pointer rounded-lg border border-purple-500/30 bg-purple-500/5 p-3">
                  <input
                    type="checkbox"
                    checked={extendData.conferma}
                    onChange={(e) => setExtendData({ ...extendData, conferma: e.target.checked })}
                    className="w-4 h-4 accent-purple-500 mt-0.5"
                  />
                  <span className="text-sm text-theme-text-secondary">
                    <span className="font-semibold text-theme-text-primary">Conferma</span> — invia subito il contratto aggiornato (gia firmato, nuove date) anche se l'estensione non e' ancora pagata.
                  </span>
                </label>
              </div>

              {/* Actions */}
              <div className="flex flex-wrap gap-3 justify-end mt-6">
                <button
                  type="button"
                  onClick={() => { setShowExtendModal(false); setExtendingBooking(null); }}
                  className="flex-1 sm:flex-none px-4 py-3 min-h-[44px] bg-theme-bg-tertiary hover:bg-theme-bg-hover text-theme-text-primary rounded-lg transition-colors"
                >
                  Annulla
                </button>
                <button
                  type="button"
                  onClick={handleConfirmExtend}
                  disabled={isExtending || !extendData.new_return_date}
                  className="flex-1 sm:flex-none px-4 py-3 min-h-[44px] bg-purple-600 hover:bg-purple-700 text-white rounded-lg transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
                >
                  {isExtending ? 'Estensione...' : 'Conferma Estensione'}
                </button>
              </div>
            </div>
          </div>
        )}

      </div >
    </>
  )
}

/**
 * Premium dashboard header per Prenotazioni Noleggio.
 * 4 KPI calcolate dal solo state `bookings` (nessuna nuova fetch):
 *   - Prenotazioni Totali (count rentals)
 *   - Noleggi Attivi (active/confirmed, non-cancelled, non-completed)
 *   - Fatturato MENSILE: usa prorateRevenueForMonth (stessa formula di
 *     Report Noleggio) cosi' i numeri qui combaciano con quelli del
 *     report. Include credit_wallet (gate per status, non per payment).
 *   - Scadenze (rientri oggi/scaduti ancora aperti, max 3gg passato)
 * Visivo only — non tocca query/filtri/tabella/form.
 */
function ReservationsDashboardHeader({
  bookings,
  onNewBooking,
  onNewUscita,
  onAllertaMeteo,
  onAllertaMeteoTest,
  meteo,
  meteoLoading,
  meteoAuto,
  onMeteoRefresh,
  onMeteoToggleAuto,
  meteoCittaOpen,
  onMeteoCittaOpen,
  meteoCittaQuery,
  onMeteoCittaQuery,
  meteoCittaResults,
  meteoCittaBusy,
  onMeteoCittaSelect,
  viewMode = 'bookings',
  serviceType = 'rental',
}: {
  bookings: Booking[]
  onNewBooking: () => void
  onNewUscita: () => void
  onAllertaMeteo: () => void
  onAllertaMeteoTest: () => void
  meteo?: MeteoLive | null
  meteoLoading?: boolean
  meteoAuto?: boolean | null
  onMeteoRefresh?: () => void
  onMeteoToggleAuto?: () => void
  meteoCittaOpen?: boolean
  onMeteoCittaOpen?: (v: boolean) => void
  meteoCittaQuery?: string
  onMeteoCittaQuery?: (v: string) => void
  meteoCittaResults?: MeteoCitta[]
  meteoCittaBusy?: boolean
  onMeteoCittaSelect?: (loc: MeteoCitta) => void
  viewMode?: 'bookings' | 'uscite'
  serviceType?: string
}) {
  const isUscite = viewMode === 'uscite'
  // Default al mese corrente in Europe/Rome.
  const nowRome = new Date()
  const [selMonth, setSelMonth] = useState<{ year: number; month: number }>({
    year: nowRome.getFullYear(),
    month: nowRome.getMonth() + 1,
  })

  // 2026-05-22: leggi il fatturato CANONICO dal monthly-report endpoint
  // (stesso source di Report Noleggio + Calendario), cosi' i tre numeri
  // combaciano sempre. Local prorate resta come fallback se l'endpoint
  // non risponde.
  const [canonicalFatturato, setCanonicalFatturato] = useState<number | null>(null)
  const [canonicalBookings, setCanonicalBookings] = useState<number | null>(null)
  useEffect(() => {
    let cancelled = false
    // 2026-08-14: NIENTE fatturato sulle Uscite Straordinarie. monthly-report
    // e' l'endpoint del Noleggio Terra: sulla tab Uscite del Mare mostrava i
    // 49.352 € e le 48 auto di Terra, cioe' il fatturato di un ALTRO business.
    // E comunque un'uscita straordinaria e' un movimento interno, escluso per
    // definizione da fatture e report: un fatturato qui non esiste, nemmeno
    // quello giusto.
    if (isUscite) { setCanonicalFatturato(null); setCanonicalBookings(null); return }
    ;(async () => {
      try {
        const yyyymm = `${selMonth.year}-${String(selMonth.month).padStart(2, '0')}`
        // Il business va passato: senza, la dashboard del Mare chiedeva il
        // report di Terra e mostrava il fatturato delle auto.
        const bizParam = serviceType && serviceType !== 'rental' ? `&business=${encodeURIComponent(serviceType)}` : ''
        const res = await authFetch(`/.netlify/functions/monthly-report?type=vehicles&month=${yyyymm}${bizParam}`)
        if (!res.ok) {
          if (!cancelled) { setCanonicalFatturato(null); setCanonicalBookings(null) }
          return
        }
        const json = await res.json()
        if (!cancelled) {
          setCanonicalFatturato(typeof json.totalRevenue === 'number' ? json.totalRevenue : null)
          setCanonicalBookings(typeof json.totalBookingsFound === 'number' ? json.totalBookingsFound : null)
        }
      } catch {
        if (!cancelled) { setCanonicalFatturato(null); setCanonicalBookings(null) }
      }
    })()
    return () => { cancelled = true }
  }, [selMonth.year, selMonth.month, isUscite, serviceType])

  // Contatori delle Uscite Straordinarie, calcolati sulle sole righe gia'
  // filtrate per business dal caricamento: nessun numero di un altro business
  // puo' entrare qui.
  const uscitaStats = useMemo(() => {
    if (!isUscite) return { totali: 0, inCorso: 0, programmate: 0, completate: 0 }
    const inizioMese = new Date(selMonth.year, selMonth.month - 1, 1).getTime()
    const fineMese = new Date(selMonth.year, selMonth.month, 1).getTime()
    const nelMese = bookings.filter(b => {
      const raw = b.pickup_date || b.created_at
      if (!raw) return false
      const t = new Date(raw).getTime()
      return t >= inizioMese && t < fineMese
    })
    const conta = (s: string) => nelMese.filter(b => b.status === s).length
    return {
      totali: nelMese.length,
      inCorso: conta('active'),
      programmate: conta('pending'),
      completate: conta('completed') + nelMese.filter(b => b.status === 'completata').length,
    }
  }, [bookings, isUscite, selMonth.year, selMonth.month])

  const stats = useMemo(() => {
    const now = Date.now()
    const in24h = now + 24 * 60 * 60 * 1000
    // Scadenze: 2026-05-22 finestra stretta a 24h nel passato (prima era 3gg).
    // Oltre 24h da dropoff = quasi certo status "stale" (cliente ha riconsegnato
    // ma admin non ha messo completed); contarli come "in ritardo" gonfia il KPI
    // con falsi positivi. 24h tiene solo i veri ritardi attuali.
    const grace1d = now - 24 * 60 * 60 * 1000

    const daysInSelMonth = new Date(selMonth.year, selMonth.month, 0).getDate()
    let revenueCents = 0
    // 2026-05-22: tutti i KPI in modalita' UNIQUE.
    // - total: booking unici (per id) attivi nel mese
    // - active: VEICOLI unici fuori in questo momento (non righe booking)
    // - scadenze: VEICOLI unici con rientro imminente / in ritardo
    // Se piu' righe booking puntano allo stesso veicolo (duplicati, errori),
    // contano una sola volta.
    const seenBookingIds = new Set<string>()
    const totalBookingIds = new Set<string>()
    const activeVehicles = new Set<string>()
    const ritardoVehicles = new Set<string>()
    const imminentiVehicles = new Set<string>()
    const activeStatuses = new Set(['confirmed', 'confermata', 'in_corso', 'active'])

    for (const b of bookings) {
      if (b.service_type && b.service_type !== 'rental') continue

      const bookingId = String(b.id || `${b.pickup_date}|${b.dropoff_date}|${b.vehicle_id || b.vehicle_plate}`)
      if (seenBookingIds.has(bookingId)) continue
      seenBookingIds.add(bookingId)

      const mLike = b as unknown as MonthlyBookingLike
      const reportable = isReportableRentalBooking(mLike)

      if (reportable && b.pickup_date && b.dropoff_date) {
        const overlap = getOccupiedDaysInMonth(
          b.pickup_date,
          b.dropoff_date,
          selMonth.year,
          selMonth.month,
          daysInSelMonth,
        )
        if (overlap > 0) totalBookingIds.add(bookingId)
      }

      if (reportable) {
        revenueCents += prorateRevenueForMonth(
          mLike,
          selMonth.year,
          selMonth.month,
          daysInSelMonth,
        ) * 100
      }

      const status = String(b.status || '').toLowerCase()
      if (reportable && activeStatuses.has(status)) {
        const pickupMs = b.pickup_date ? new Date(b.pickup_date).getTime() : NaN
        const dropoffMs = b.dropoff_date ? new Date(b.dropoff_date).getTime() : NaN
        const vehicleKey = String(b.vehicle_id || b.vehicle_plate || b.id || '')
        if (vehicleKey) {
          if (Number.isFinite(pickupMs) && Number.isFinite(dropoffMs) && pickupMs <= now && dropoffMs >= now) {
            activeVehicles.add(vehicleKey)
          }
          if (Number.isFinite(dropoffMs)) {
            if (dropoffMs < now && dropoffMs >= grace1d) {
              ritardoVehicles.add(vehicleKey)
            } else if (dropoffMs >= now && dropoffMs <= in24h) {
              imminentiVehicles.add(vehicleKey)
            }
          }
        }
      }
    }
    const total = totalBookingIds.size
    const active = activeVehicles.size
    const scadenzeInRitardo = ritardoVehicles.size
    const scadenzeImminenti = imminentiVehicles.size
    return {
      total,
      active,
      revenueEuro: revenueCents / 100,
      scadenzeInRitardo,
      scadenzeImminenti,
      scadenze: scadenzeInRitardo + scadenzeImminenti,
    }
  }, [bookings, selMonth])

  // Time series per i tre grafici del mese selezionato. Stessi filtri di
  // Report Noleggio. Tutti i metodi di pagamento inclusi (anche wallet)
  // perche' il gate e' per status, non per payment_status.
  const timeSeries = useMemo(() => {
    const daysInMonth = new Date(selMonth.year, selMonth.month, 0).getDate()
    const dailyRevenue: number[] = new Array(daysInMonth).fill(0)
    const dailyNewBookings: number[] = new Array(daysInMonth).fill(0)
    // Per "Auto noleggiate per giorno" usiamo set di vehicle_id per
    // contare auto distinte fuori in ciascun giorno (no double count se
    // un'auto ha due booking nello stesso giorno).
    const dailyVehicleSets: Set<string>[] = Array.from({ length: daysInMonth }, () => new Set<string>())

    for (const b of bookings) {
      if (b.service_type && b.service_type !== 'rental') continue
      const mLike = b as unknown as MonthlyBookingLike
      if (!isReportableRentalBooking(mLike)) continue
      if (!b.pickup_date || !b.dropoff_date) continue

      // Revenue per giorno = price_total / totalDays, distribuito sui
      // giorni occupati nel mese.
      const sTotalDays = (() => {
        const a = b.pickup_date.substring(0, 10).split('-').map(Number)
        const c = b.dropoff_date.substring(0, 10).split('-').map(Number)
        const aMs = Date.UTC(a[0], a[1] - 1, a[2])
        const cMs = Date.UTC(c[0], c[1] - 1, c[2])
        const diff = Math.round((cMs - aMs) / 86400000)
        return Math.max(1, diff)
      })()
      const totalCents = Number(b.price_total) || 0
      const perDayEur = (totalCents / 100) / sTotalDays

      const [pY, pM, pD] = b.pickup_date.substring(0, 10).split('-').map(Number)
      const [dY, dM, dD] = b.dropoff_date.substring(0, 10).split('-').map(Number)
      const pickupMs = Date.UTC(pY, pM - 1, pD)
      const dropoffMs = Date.UTC(dY, dM - 1, dD)
      const vehicleKey = String(b.vehicle_id || b.vehicle_plate || b.id)

      for (let day = 1; day <= daysInMonth; day++) {
        const dayMs = Date.UTC(selMonth.year, selMonth.month - 1, day)
        // Stessa regola del report: pickup day incluso, dropoff day escluso.
        // Same-day bookings (pickup === dropoff): incluso il pickup day.
        const sameDay = pickupMs === dropoffMs
        const occupies = sameDay
          ? dayMs === pickupMs
          : dayMs >= pickupMs && dayMs < dropoffMs
        if (occupies) {
          dailyRevenue[day - 1] += perDayEur
          dailyVehicleSets[day - 1].add(vehicleKey)
        }
      }

      // Nuova prenotazione: si conta nel giorno in cui e' stata creata
      // (booked_at se presente, altrimenti created_at).
      const bookedRaw = (b as { booked_at?: string }).booked_at || b.created_at
      if (bookedRaw) {
        const bd = new Date(bookedRaw)
        if (bd.getFullYear() === selMonth.year && bd.getMonth() + 1 === selMonth.month) {
          dailyNewBookings[bd.getDate() - 1]++
        }
      }
    }

    // 2026-05-22: auto UNICHE del mese (non somma auto-giorni).
    // La somma giornaliera dà numeri assurdi (es. 129 auto in flotta di ~12).
    const monthlyUniqueVehicles = new Set<string>()
    for (const set of dailyVehicleSets) {
      for (const v of set) monthlyUniqueVehicles.add(v)
    }
    return {
      daysInMonth,
      dailyRevenue,
      dailyNewBookings,
      dailyVehicles: dailyVehicleSets.map(s => s.size),
      monthlyUniqueVehicles: monthlyUniqueVehicles.size,
    }
  }, [bookings, selMonth])

  const fmtEur = (n: number) => n.toLocaleString('it-IT', { style: 'currency', currency: 'EUR', maximumFractionDigits: 0 })
  const monthsIt = ['Gennaio','Febbraio','Marzo','Aprile','Maggio','Giugno','Luglio','Agosto','Settembre','Ottobre','Novembre','Dicembre']
  const selMonthLabel = monthsIt[selMonth.month - 1]

  return (
    <div className="space-y-4 mb-2">
      {/* Title row */}
      <div className="flex flex-col lg:flex-row lg:items-end lg:justify-between gap-3">
        <div>
          <h2 className="text-2xl sm:text-3xl font-semibold text-theme-text-primary tracking-tight">
            {isUscite ? 'Uscite Straordinarie' : 'Prenotazioni Noleggio'}
            <span className="inline-block ml-2 w-2 h-2 rounded-full bg-green-500 align-middle animate-pulse" title="Real-time" />
          </h2>
          <p className="text-sm text-theme-text-muted mt-1">{isUscite ? 'Gestisci e monitora le uscite straordinarie con autista' : 'Gestisci e monitora tutte le prenotazioni'}</p>
        </div>
        {/* 2026-08-24: gap ridotto (era gap-2/sm:gap-3) — con i tre controlli
            meteo la riga sfondava lo schermo e "Test Meteo" restava tagliato. */}
        <div className="flex flex-wrap items-center gap-1.5 justify-end">
          <a
            href="?tab=calendar"
            className="inline-flex items-center gap-2 px-3 py-2.5 rounded-xl border border-theme-border bg-theme-bg-secondary hover:bg-theme-bg-hover text-theme-text-primary text-sm font-medium transition-colors"
          >
            <svg className="w-4 h-4 text-dr7-gold" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={2}>
              <rect x="3" y="4" width="18" height="18" rx="2" />
              <path strokeLinecap="round" d="M3 10h18M8 2v4M16 2v4" />
            </svg>
            <span className="hidden sm:inline">Calendario Giornaliero</span>
            <span className="sm:hidden">Calendario</span>
          </a>
          {!isUscite && (
            <Button onClick={onNewBooking} className="text-sm">
              <span className="hidden sm:inline">+ Nuova Prenotazione</span>
              <span className="sm:hidden">+ Nuova</span>
            </Button>
          )}
          {isUscite && (
            <Button onClick={onNewUscita} variant="secondary" className="text-sm border border-emerald-500/50 text-emerald-600 dark:text-emerald-400 hover:bg-emerald-500/10">
              <span className="hidden sm:inline">+ Uscita Straordinaria</span>
              <span className="sm:hidden">+ Uscita</span>
            </Button>
          )}
          {/* 2026-08-22: meteo live accanto al bottone. Ambre = allerta prevista,
              neutro = sereno. Cliccabile per rileggere Open-Meteo su richiesta —
              nessun polling: a decidere gli invii e' il cron, ogni ora. */}
          <button
            type="button"
            onClick={onMeteoRefresh}
            disabled={meteoLoading}
            title={meteo?.available
              ? `${meteo.luogo || 'Cagliari'} — ora: ${meteo.labelNow}. Prossime ${meteo.soglie?.oreAvanti ?? 3} ore: ${meteo.label}.`
                + (meteo.valutazione ? ` Livello ${meteo.valutazione.livelloLabel || meteo.valutazione.livello}: ${meteo.valutazione.motivo || ''}` : '')
                + ' Clicca per aggiornare.'
              : 'Meteo non disponibile — clicca per riprovare'}
            className={`inline-flex items-center gap-1.5 px-2.5 h-9 rounded-lg border text-xs font-medium transition-colors disabled:opacity-50 ${
              // Ambra quando la previsione supera la soglia CONFIGURATA per
              // questo business (Centralina Pro > Allerta Meteo), non piu' la
              // vecchia regola fissa pioggia/vento.
              meteo?.available && meteo.valutazione?.supera
                ? 'border-amber-500/50 bg-amber-500/10 text-amber-700 dark:text-amber-400'
                : 'border-theme-border text-theme-text-secondary hover:bg-theme-bg-hover'
            }`}
          >
            <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={2}>
              <path strokeLinecap="round" strokeLinejoin="round" d="M3 15a4 4 0 004 4h9a5 5 0 10-.1-9.999A5.002 5.002 0 007 12a4 4 0 00-4 3z" />
            </svg>
            {meteoLoading
              ? 'Meteo...'
              : meteo?.available
                ? <span className="hidden sm:inline">{meteo.label}</span>
                : <span className="hidden sm:inline">Meteo n/d</span>}
          </button>
          {/* Selettore citta' (2026-08-22): il meteo non e' piu' fisso su Cagliari.
              La citta' scelta vale sia per il bottone manuale sia per il cron
              automatico — e' salvata in centralina_pro_config. */}
          <div className="relative">
            <button
              type="button"
              onClick={() => onMeteoCittaOpen?.(!meteoCittaOpen)}
              title="Cambia la citta' su cui si basa l'allerta meteo"
              className="inline-flex items-center gap-1.5 px-2.5 h-9 rounded-lg border border-theme-border text-xs font-medium text-theme-text-secondary hover:bg-theme-bg-hover transition-colors"
            >
              <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={2}>
                <path strokeLinecap="round" strokeLinejoin="round" d="M17.657 16.657L13.414 20.9a2 2 0 01-2.827 0l-4.244-4.243a8 8 0 1111.314 0z" />
                <path strokeLinecap="round" strokeLinejoin="round" d="M15 11a3 3 0 11-6 0 3 3 0 016 0z" />
              </svg>
              {meteo?.location?.name || meteo?.luogo || 'Citta'}
            </button>
            {meteoCittaOpen && (
              <div className="absolute right-0 top-full mt-1 z-50 w-64 rounded-lg border border-theme-border bg-theme-bg-secondary shadow-xl p-2">
                <input
                  autoFocus
                  type="text"
                  value={meteoCittaQuery || ''}
                  onChange={e => onMeteoCittaQuery?.(e.target.value)}
                  placeholder="Olbia, Cagliari, Alghero..."
                  className="w-full px-2.5 h-8 rounded-md border border-theme-border bg-theme-bg-primary text-xs text-theme-text-primary placeholder:text-theme-text-muted focus:outline-none focus:ring-1 focus:ring-dr7-gold"
                />
                <div className="mt-1.5 max-h-56 overflow-y-auto">
                  {meteoCittaBusy && (
                    <div className="px-2 py-2 text-xs text-theme-text-muted">Ricerca...</div>
                  )}
                  {!meteoCittaBusy && (meteoCittaQuery || '').trim().length >= 2 && (meteoCittaResults || []).length === 0 && (
                    <div className="px-2 py-2 text-xs text-theme-text-muted">Nessuna citta' trovata</div>
                  )}
                  {(meteoCittaResults || []).map(r => (
                    <button
                      key={`${r.name}-${r.lat}-${r.lon}`}
                      type="button"
                      onClick={() => onMeteoCittaSelect?.(r)}
                      disabled={meteoCittaBusy}
                      className="w-full text-left px-2 py-1.5 rounded-md text-xs text-theme-text-primary hover:bg-theme-bg-hover transition-colors disabled:opacity-50"
                    >
                      {r.label || r.name}
                    </button>
                  ))}
                </div>
              </div>
            )}
          </div>
          {/* 31/08/2026: l'interruttore vale per il business della tab aperta —
              accendere il Mare non accende piu' anche Terra. Le soglie stanno
              in Centralina Pro > Allerta Meteo. */}
          <button
            type="button"
            onClick={onMeteoToggleAuto}
            title={meteoAuto
              ? 'Automatico ATTIVO: il sistema invia da solo quando la previsione supera la soglia di questo business. Clicca per passare a manuale.'
              : 'Manuale: l\'allerta parte solo quando la invii tu. Clicca per attivare l\'automatico.'}
            className={`inline-flex items-center gap-1.5 px-2.5 h-9 rounded-lg border text-xs font-semibold transition-colors ${
              meteoAuto
                ? 'border-emerald-500/50 bg-emerald-500/10 text-emerald-700 dark:text-emerald-400'
                : 'border-theme-border text-theme-text-secondary hover:bg-theme-bg-hover'
            }`}
          >
            <span className={`w-1.5 h-1.5 rounded-full ${meteoAuto ? 'bg-emerald-500' : 'bg-gray-400'}`} />
            {meteoAuto ? 'Auto ON' : 'Auto OFF'}
          </button>
          <Button onClick={onAllertaMeteo} variant="secondary" className="text-sm border border-amber-500/50 text-amber-600 dark:text-amber-400 hover:bg-amber-500/10">
            <svg className="w-4 h-4 mr-1.5 inline-block align-[-2px]" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={2}>
              <path strokeLinecap="round" strokeLinejoin="round" d="M12 9v4m0 4h.01M10.29 3.86l-8.45 14.6A2 2 0 003.58 21h16.84a2 2 0 001.73-2.54l-8.45-14.6a2 2 0 00-3.46 0z" />
            </svg>
            <span className="hidden sm:inline">Allerta Meteo</span>
            <span className="sm:hidden">Meteo</span>
          </Button>
          <Button onClick={onAllertaMeteoTest} variant="secondary" className="text-sm border border-theme-border text-theme-text-secondary hover:bg-theme-bg-hover">
            <span className="hidden sm:inline">Test Meteo</span>
            <span className="sm:hidden">Test</span>
          </Button>
        </div>
      </div>

      {/* KPI cards — sulle Uscite Straordinarie si contano le uscite, non si
          mostra un fatturato: sono movimenti interni, esclusi da fatture e
          report, e l'endpoint del fatturato e' quello del Noleggio Terra. */}
      {isUscite ? (
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
          <KpiCard
            label={`Uscite ${selMonthLabel}`}
            value={uscitaStats.totali.toLocaleString('it-IT')}
            icon={(
              <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={2}>
                <rect x="3" y="4" width="18" height="18" rx="2" />
                <path strokeLinecap="round" d="M3 10h18M8 2v4M16 2v4" />
              </svg>
            )}
            accent="cyan"
            hint="uscite registrate nel mese"
          />
          <KpiCard
            label="In Corso"
            value={uscitaStats.inCorso.toLocaleString('it-IT')}
            icon={(
              <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={2}>
                <circle cx="12" cy="12" r="9" />
                <path strokeLinecap="round" strokeLinejoin="round" d="M12 7v5l3 2" />
              </svg>
            )}
            accent="blue"
            hint="fuori in questo momento"
          />
          <KpiCard
            label="Programmate"
            value={uscitaStats.programmate.toLocaleString('it-IT')}
            icon={(
              <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={2}>
                <path strokeLinecap="round" strokeLinejoin="round" d="M8 7V3m8 4V3M3 11h18M5 5h14a2 2 0 012 2v12a2 2 0 01-2 2H5a2 2 0 01-2-2V7a2 2 0 012-2z" />
              </svg>
            )}
            accent="amber"
            hint="non ancora partite"
          />
          <KpiCard
            label="Completate"
            value={uscitaStats.completate.toLocaleString('it-IT')}
            icon={(
              <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={2}>
                <path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" />
              </svg>
            )}
            accent="cyan"
            hint="rientrate nel mese"
          />
        </div>
      ) : (
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <KpiCard
          label={`Prenotazioni ${selMonthLabel}`}
          value={(canonicalBookings !== null ? canonicalBookings : stats.total).toLocaleString('it-IT')}
          icon={(
            <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={2}>
              <rect x="3" y="4" width="18" height="18" rx="2" />
              <path strokeLinecap="round" d="M3 10h18M8 2v4M16 2v4" />
            </svg>
          )}
          accent="cyan"
          hint="auto noleggiate nel mese"
        />
        <KpiCard
          label="Noleggi Attivi"
          value={stats.active.toLocaleString('it-IT')}
          icon={(
            <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={2}>
              <circle cx="12" cy="8" r="4" />
              <path strokeLinecap="round" strokeLinejoin="round" d="M4 21c0-4 4-6 8-6s8 2 8 6" />
            </svg>
          )}
          accent="blue"
          hint="auto fuori in questo momento"
        />
        <FatturatoMonthCard
          value={fmtEur(canonicalFatturato !== null ? canonicalFatturato : stats.revenueEuro)}
          monthLabel={selMonthLabel}
          year={selMonth.year}
          month={selMonth.month}
          onChange={(y, m) => setSelMonth({ year: y, month: m })}
        />
        <KpiCard
          label="Scadenze"
          value={stats.scadenze.toLocaleString('it-IT')}
          icon={(
            <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={2}>
              <path strokeLinecap="round" strokeLinejoin="round" d="M12 9v4m0 4h.01M10.29 3.86l-8.45 14.6A2 2 0 003.58 21h16.84a2 2 0 001.73-2.54l-8.45-14.6a2 2 0 00-3.46 0z" />
            </svg>
          )}
          accent="amber"
          hint={
            stats.scadenze === 0
              ? 'nessun rientro imminente'
              : `${stats.scadenzeInRitardo} in ritardo · ${stats.scadenzeImminenti} entro 24h`
          }
        />
      </div>
      )}

      {/* Time series — tre grafici allineati al picker di mese. Fatturato,
          Nuove Prenotazioni e Auto Fuori sono grandezze del noleggio: sulle
          Uscite Straordinarie non hanno senso e mostravano i dati di Terra. */}
      {!isUscite && (
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-3">
        <TimeSeriesChart
          title={`Fatturato ${selMonthLabel}`}
          values={timeSeries.dailyRevenue}
          daysInMonth={timeSeries.daysInMonth}
          monthIndex={selMonth.month - 1}
          year={selMonth.year}
          accent="emerald"
          format={(v) => fmtEur(v)}
          formatAxis={(v) => v >= 1000 ? `€${Math.round(v / 1000)}K` : `€${Math.round(v)}`}
          ariaLabel="Fatturato giornaliero del mese"
          totalOverride={canonicalFatturato !== null ? canonicalFatturato : undefined}
        />
        <TimeSeriesChart
          title={`Nuove Prenotazioni ${selMonthLabel}`}
          values={timeSeries.dailyNewBookings}
          daysInMonth={timeSeries.daysInMonth}
          monthIndex={selMonth.month - 1}
          year={selMonth.year}
          accent="cyan"
          format={(v) => `${Math.round(v)} prenotazioni`}
          formatAxis={(v) => `${Math.round(v)}`}
          ariaLabel="Nuove prenotazioni create per giorno"
        />
        <TimeSeriesChart
          title={`Auto Fuori ${selMonthLabel}`}
          values={timeSeries.dailyVehicles}
          daysInMonth={timeSeries.daysInMonth}
          monthIndex={selMonth.month - 1}
          year={selMonth.year}
          accent="amber"
          format={(v) => `${Math.round(v)} auto`}
          formatAxis={(v) => `${Math.round(v)}`}
          ariaLabel="Auto distinte fuori per giorno"
          totalOverride={timeSeries.monthlyUniqueVehicles}
          totalLabel={`${timeSeries.monthlyUniqueVehicles} auto distinte`}
        />
      </div>
      )}
    </div>
  )
}

/**
 * Pure-SVG line+area chart. Niente librerie esterne. Hover su un punto
 * mostra il tooltip con valore + data. Asse Y auto-scalato sul max della
 * serie (con padding del 15% per non tagliare il picco). Asse X mostra
 * 5 giorni equidistanti.
 */
function TimeSeriesChart({
  title,
  values,
  daysInMonth,
  monthIndex,
  year,
  accent,
  format,
  formatAxis,
  ariaLabel,
  totalOverride,
  totalLabel: totalLabelOverride,
}: {
  title: string
  values: number[]
  daysInMonth: number
  monthIndex: number
  year: number
  accent: 'emerald' | 'cyan' | 'amber'
  format: (v: number) => string
  formatAxis: (v: number) => string
  ariaLabel: string
  totalOverride?: number
  totalLabel?: string
}) {
  const [hover, setHover] = useState<number | null>(null)
  const accentMap = {
    emerald: { stroke: '#10b981', fill: 'url(#g-emerald)', text: 'text-emerald-400', glow: 'shadow-emerald-500/10' },
    cyan:    { stroke: '#06b6d4', fill: 'url(#g-cyan)',    text: 'text-cyan-400',    glow: 'shadow-cyan-500/10' },
    amber:   { stroke: '#f59e0b', fill: 'url(#g-amber)',   text: 'text-amber-400',   glow: 'shadow-amber-500/10' },
  } as const
  const c = accentMap[accent]

  const W = 320
  const H = 140
  const padL = 40
  const padR = 12
  const padT = 14
  const padB = 26
  const innerW = W - padL - padR
  const innerH = H - padT - padB

  const max = Math.max(1, ...values) * 1.15
  const x = (i: number) => padL + (daysInMonth <= 1 ? 0 : (i / (daysInMonth - 1)) * innerW)
  const y = (v: number) => padT + (innerH - (v / max) * innerH)

  const points = values.map((v, i) => `${x(i)},${y(v)}`).join(' ')
  const areaPath = `M ${x(0)},${padT + innerH} L ${values.map((v, i) => `${x(i)},${y(v)}`).join(' L ')} L ${x(values.length - 1)},${padT + innerH} Z`

  // X-axis labels: 5 punti equidistanti
  const xTicks = [0, Math.floor(daysInMonth * 0.25) - 1, Math.floor(daysInMonth * 0.5) - 1, Math.floor(daysInMonth * 0.75) - 1, daysInMonth - 1]
    .filter((v, i, arr) => v >= 0 && arr.indexOf(v) === i)
  const monthShort = ['gen','feb','mar','apr','mag','giu','lug','ago','set','ott','nov','dic'][monthIndex]

  // 2026-05-22: totalOverride permette di sostituire il default
  // (sommare values) con un valore semanticamente piu' corretto, es. auto
  // uniche del mese invece di somma auto-giorni.
  const total = typeof totalOverride === 'number' ? totalOverride : values.reduce((a, b) => a + b, 0)
  const totalLabel = totalLabelOverride ?? format(total)

  return (
    <div className="relative rounded-2xl border border-theme-border bg-theme-bg-secondary p-4 overflow-hidden">
      <div className="flex items-center justify-between mb-2">
        <div className="text-[10px] uppercase tracking-[0.16em] font-semibold text-theme-text-muted truncate">{title}</div>
        <div className={`text-xs font-semibold ${c.text}`}>{totalLabel}</div>
      </div>
      <div className="relative">
        <svg
          viewBox={`0 0 ${W} ${H}`}
          preserveAspectRatio="none"
          width="100%"
          height={H}
          role="img"
          aria-label={ariaLabel}
          onMouseLeave={() => setHover(null)}
        >
          <defs>
            <linearGradient id="g-emerald" x1="0" x2="0" y1="0" y2="1">
              <stop offset="0%" stopColor="#10b981" stopOpacity="0.35" />
              <stop offset="100%" stopColor="#10b981" stopOpacity="0" />
            </linearGradient>
            <linearGradient id="g-cyan" x1="0" x2="0" y1="0" y2="1">
              <stop offset="0%" stopColor="#06b6d4" stopOpacity="0.35" />
              <stop offset="100%" stopColor="#06b6d4" stopOpacity="0" />
            </linearGradient>
            <linearGradient id="g-amber" x1="0" x2="0" y1="0" y2="1">
              <stop offset="0%" stopColor="#f59e0b" stopOpacity="0.35" />
              <stop offset="100%" stopColor="#f59e0b" stopOpacity="0" />
            </linearGradient>
          </defs>

          {/* y-axis grid (4 lines) */}
          {[0, 0.25, 0.5, 0.75, 1].map((p, i) => {
            const yPos = padT + innerH * (1 - p)
            const label = formatAxis(max * p)
            return (
              <g key={i}>
                <line x1={padL} x2={padL + innerW} y1={yPos} y2={yPos} stroke="currentColor" strokeOpacity="0.08" strokeWidth="1" />
                <text x={padL - 6} y={yPos + 3} fontSize="9" textAnchor="end" fill="currentColor" opacity="0.4">{label}</text>
              </g>
            )
          })}

          {/* area + line */}
          {values.length > 1 && (
            <>
              <path d={areaPath} fill={c.fill} />
              <polyline points={points} fill="none" stroke={c.stroke} strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" />
            </>
          )}

          {/* hover hit-areas (invisible) */}
          {values.map((_, i) => (
            <rect
              key={i}
              x={x(i) - (innerW / daysInMonth) / 2}
              y={padT}
              width={innerW / Math.max(1, daysInMonth)}
              height={innerH}
              fill="transparent"
              onMouseEnter={() => setHover(i)}
            />
          ))}

          {/* hover indicator */}
          {hover !== null && (
            <g>
              <line x1={x(hover)} x2={x(hover)} y1={padT} y2={padT + innerH} stroke={c.stroke} strokeOpacity="0.4" strokeDasharray="2 3" />
              <circle cx={x(hover)} cy={y(values[hover])} r="3.5" fill={c.stroke} stroke="var(--color-theme-bg-secondary, #111)" strokeWidth="2" />
            </g>
          )}

          {/* x-axis labels */}
          {xTicks.map(t => (
            <text key={t} x={x(t)} y={H - 8} fontSize="9" textAnchor="middle" fill="currentColor" opacity="0.4">
              {t + 1} {monthShort}
            </text>
          ))}
        </svg>

        {/* hover tooltip (HTML overlay) */}
        {hover !== null && (
          <div
            className="absolute pointer-events-none px-2.5 py-1.5 rounded-md bg-theme-bg-primary border border-theme-border text-[10px] shadow-lg whitespace-nowrap"
            style={{
              left: `${(x(hover) / W) * 100}%`,
              top: `${(y(values[hover]) / H) * 100}%`,
              transform: 'translate(-50%, calc(-100% - 8px))',
            }}
          >
            <div className="text-theme-text-muted">{hover + 1} {monthShort} {year}</div>
            <div className={`font-bold ${c.text}`}>{format(values[hover])}</div>
          </div>
        )}
      </div>
    </div>
  )
}

/**
 * Card Fatturato. 2026-05-22: rimosso il dropdown squadrato; restano
 * solo frecce ‹ › pulite per cambiare mese (la fattura del mese
 * selezionato viene mostrata anche cambiando in mesi diversi).
 */
function FatturatoMonthCard({
  value,
  monthLabel,
  year,
  month,
  onChange,
}: {
  value: string
  monthLabel: string
  year: number
  month: number
  onChange: (year: number, month: number) => void
}) {
  const currentYear = new Date().getFullYear()
  const yearSuffix = year !== currentYear ? ` ${year}` : ''
  return (
    <div className="relative rounded-2xl border border-theme-border bg-theme-bg-secondary px-4 py-3.5 overflow-hidden">
      <div className="flex items-center justify-between gap-2">
        <span className="text-[10px] uppercase tracking-[0.16em] font-semibold text-theme-text-muted truncate">
          Fatturato {monthLabel}{yearSuffix}
        </span>
        <span className="inline-flex items-center justify-center w-7 h-7 rounded-lg bg-emerald-500/10 text-emerald-400 font-bold text-sm">€</span>
      </div>
      <div className="mt-2 text-2xl sm:text-[28px] font-bold text-theme-text-primary leading-tight tabular-nums">{value}</div>
      <div className="mt-1.5 flex items-center justify-between gap-2 text-[11px] text-theme-text-muted">
        <button
          type="button"
          onClick={() => {
            const m = month === 1 ? 12 : month - 1
            const y = month === 1 ? year - 1 : year
            onChange(y, m)
          }}
          className="hover:text-dr7-gold transition-colors px-1"
          aria-label="Mese precedente"
          title="Mese precedente"
        >‹</button>
        <span className="font-medium text-theme-text-secondary">{monthLabel} {year}</span>
        <button
          type="button"
          onClick={() => {
            const m = month === 12 ? 1 : month + 1
            const y = month === 12 ? year + 1 : year
            onChange(y, m)
          }}
          className="hover:text-dr7-gold transition-colors px-1"
          aria-label="Mese successivo"
          title="Mese successivo"
        >›</button>
      </div>
    </div>
  )
}

function KpiCard({
  label,
  value,
  icon,
  accent,
  hint,
}: {
  label: string
  value: string
  icon: React.ReactNode
  accent: 'cyan' | 'blue' | 'green' | 'amber'
  hint?: string
}) {
  // Mappa accent -> classi Tailwind. Le pillole icona usano bg/text del
  // colore; il bordo della card resta neutro per non rumore visivo.
  const accentMap: Record<string, { bg: string; text: string; hintText: string }> = {
    cyan:  { bg: 'bg-cyan-500/10',    text: 'text-cyan-400',    hintText: 'text-theme-text-muted' },
    blue:  { bg: 'bg-blue-500/10',    text: 'text-blue-400',    hintText: 'text-theme-text-muted' },
    green: { bg: 'bg-emerald-500/10', text: 'text-emerald-400', hintText: 'text-theme-text-muted' },
    amber: { bg: 'bg-amber-500/10',   text: 'text-amber-400',   hintText: 'text-amber-400' },
  }
  const c = accentMap[accent]
  return (
    <div className="relative rounded-2xl border border-theme-border bg-theme-bg-secondary px-4 py-3.5 overflow-hidden">
      <div className="flex items-center justify-between">
        <span className="text-[10px] uppercase tracking-[0.16em] font-semibold text-theme-text-muted">{label}</span>
        <span className={`inline-flex items-center justify-center w-7 h-7 rounded-lg ${c.bg} ${c.text}`}>{icon}</span>
      </div>
      <div className="mt-2 text-2xl sm:text-[28px] font-bold text-theme-text-primary leading-tight tabular-nums">{value}</div>
      {hint && <div className={`mt-1 text-[11px] ${c.hintText} font-medium`}>{hint}</div>}
    </div>
  )
}
