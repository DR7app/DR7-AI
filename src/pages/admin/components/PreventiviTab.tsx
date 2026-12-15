import { useState, useEffect, useMemo, useRef } from 'react'
import GestisciMenu from './GestisciMenu'
import { useStatoTab, statoPronto } from '../../../utils/statoTab'
import { ScheletroTabella } from '../../../components/Scheletro'
import toast from 'react-hot-toast'
import ModificaKaskoModal from '../../../components/ModificaKaskoModal'
import { getInsuranceOptionById } from '../../../utils/configLookup'
import { leggiKaskoUnaVolta, modificaAttiva, prezzoKaskoDelGiorno, type KaskoUnaVolta } from '../../../utils/kaskoUnaVolta'
import { useLimitationOverride } from '../../../hooks/useLimitationOverride'
import { supabase } from '../../../supabaseClient'
import { authFetch } from '../../../utils/authFetch'
import { romeDateFromParts, romeIsoFromParts } from '../../../utils/timezoneUtils'
import { loadBusinessConfig, businessRowForServiceType } from '../../../utils/businessConfigClient'
import { appendPreventivoEvent } from '../../../utils/preventivoEvents'
import { useRentalConfig } from '../../../hooks/useRentalConfig'
import { buildConfigOverlay } from '../../../utils/configOverlay'
import { getKmIncluded, getInsuranceOptions, getUnlimitedKmPrice, getDeliveryPricePerKmForCategory } from '../../../utils/configLookup'
import { costoTragitto, eCostoCalcolato, ricalcolaCosto, tariffaSalvata } from '../../../utils/costoTragitto'
import { resolvePacchetti } from '../../../utils/pacchettiResolver'
import { giorniDiAddebitoDaCampi } from '../../../utils/giorniAddebito'
import type { RentalConfig } from '../../../types/rentalConfig'
import Input from './Input'
import Select from './Select'
import AddressAutocomplete from './AddressAutocomplete'
import { kmFromDR7Office } from '../../../utils/dr7Distance'
import ItinerarioTappe from './ItinerarioTappe'
import { formattaDurata, itinerarioVuoto, type ItinerarioValore } from '../../../utils/itinerario'
import { isNexiPayByLink } from '../../../utils/paymentMethodMatchers'
import { percentualeContanti, totaleConContanti } from '../../../utils/maggiorazioneContanti'
import PreventivoRejectModal, { openPreventivoRejectModal } from './PreventivoRejectModal'
import PreventivoAcceptModal, { openPreventivoAcceptModal, type SecondoGuidatoreArgs, type GaranteArgs } from './PreventivoAcceptModal'
import Button from './Button'
import CustomerAutocomplete from './CustomerAutocomplete'
import LimitationOverrideModal from '../../../components/LimitationOverrideModal'
import { isOtpRequired } from '../../../utils/otpConfigCache'
import ClientStatusBadge from '../../../components/ClientStatusBadge'
import DateRangeFilter from '../../../components/DateRangeFilter'
import { useAdminRole } from '../../../hooks/useAdminRole'
import { toBusiness, BUSINESS_LABELS, BUSINESS_ASSET_LABELS, type Business } from '../../../utils/businessScope'
import { uscitaUsaFlottaAuto } from '../../../utils/uscitaStraordinaria'
import { classifyDriverTier, calculateAge, calculateLicenseYears } from '../../../utils/tierClassification'
import { isVehicleAvailable, type Vehicle as AvailabilityVehicle, type Booking as AvailabilityBooking } from '../../../utils/vehicleAvailability'
import { confermaSlotOccupato } from '../../../utils/confermaSlotOccupato'
import { logAdminAction } from '../../../utils/logAdminAction'
import { buildBookingContext } from '../../../utils/adminLogHelpers'
import { getHolidayForDate, isSunday as isSundayDate } from '../../../data/italianHolidays'
import {
  getOfficeMinuteRangesForDate,
  isWithinOfficeHoursForDate,
} from '../../../utils/noleggioHours'
import EuropeanDateInput from '../../../components/EuropeanDateInput'
import Miniatura from '../../../components/Miniatura'
import BarraRicerca from '../../../components/admin/BarraRicerca'
import { cifreTelefono, compattaTesto } from '../../../utils/ricerca'

// ─── Time slots ─────────────────────────────────────────────────────────────
//
// Preventivi historically only offered office-hour slots (pickup 10:30-12:30 +
// 15:30-18:30, return 09:00-12:30 + 14:00-17:30). The picker now exposes the
// FULL day in 15-minute steps so the admin can choose any time, but slots
// that fall outside office hours, on a Sunday, on an Italian holiday, or
// that conflict with another booking on the same vehicle are flagged red.
// Selecting a flagged slot triggers the existing OTP override modal.
//
// Office windows are kept here (single source of truth) so future tweaks
// don't have to chase multiple files.
//
//   Mon–Fri: 09:00–13:00 + 15:00–19:00 (pickup AND return)
//   Saturday: TODO_SATURDAY — currently mirrors Mon–Fri until the
//             customer-supplied window arrives
//   Sunday: closed (handled by classifyDay)

// Rental schedule comes from Centralina Pro > Orari Noleggio
// (utils/noleggioHours). Defaults match the legacy hardcoded values:
//   PICKUP  Mon-Fri: 10:30-12:30 / 16:30-18:30, Sat 10:30-16:30
//   RETURN  Mon-Fri: 09:00-11:00 / 15:00-17:00, Sat 09:00-15:00
function getOfficeHoursForDate(dateStr: string, kind: 'pickup' | 'return' = 'pickup'): [number, number][] | null {
  const ranges = getOfficeMinuteRangesForDate(dateStr, kind)
  return ranges.length === 0 ? null : ranges
}

function genAllDaySlots(): { value: string; label: string }[] {
  const s: { value: string; label: string }[] = []
  for (let m = 0; m < 24*60; m += 15) {
    const t = `${Math.floor(m / 60).toString().padStart(2, '0')}:${(m % 60).toString().padStart(2, '0')}`
    s.push({ value: t, label: t })
  }
  return s
}
const ALL_DAY_SLOTS = genAllDaySlots()

// Style applied to flagged (exceptional) <option> entries. Native <option>
// styling is limited but color/backgroundColor are honored on Chrome/Edge/
// Firefox desktop. Safari/iOS fall back to plain text — UX still works
// because the OTP modal triggers on selection regardless.
const FLAGGED_OPTION_STYLE: React.CSSProperties = { color: 'white', backgroundColor: '#dc2626', fontWeight: 600 }
const NORMAL_OPTION_STYLE: React.CSSProperties = { color: 'black', backgroundColor: 'white' }

interface DayClassification {
  type: 'open' | 'sunday' | 'holiday'
  label?: string
}
function classifyDay(dateStr: string): DayClassification {
  if (!dateStr) return { type: 'open' }
  // Parse YYYY-MM-DD as a local date (avoid UTC offset off-by-one)
  const [y, mo, d] = dateStr.split('-').map(Number)
  if (!y || !mo || !d) return { type: 'open' }
  const date = new Date(y, mo - 1, d)
  if (isSundayDate(date)) return { type: 'sunday', label: 'Domenica (chiusura)' }
  const holiday = getHolidayForDate(date)
  if (holiday) return { type: 'holiday', label: `Festività: ${holiday.name}` }
  return { type: 'open' }
}

function buildTimeOptions(
  dateStr: string,
  kind: 'pickup' | 'return',
): { value: string; label: string; style: React.CSSProperties; flagged: boolean }[] {
  const day = classifyDay(dateStr)
  const isClosedDay = day.type !== 'open'
  return ALL_DAY_SLOTS.map(s => {
    const inHours = isWithinOfficeHoursForDate(dateStr, s.value, kind)
    const flagged = isClosedDay || !inHours
    return {
      value: s.value,
      // Loud label so admins notice even when browsers strip <option>
      // CSS (Safari/iOS).
      label: flagged ? `🔴 ${s.label}  FUORI ORARIO` : s.label,
      style: flagged ? FLAGGED_OPTION_STYLE : NORMAL_OPTION_STYLE,
      flagged,
    }
  })
}

function formatRanges(ranges: [number, number][]): string {
  const fmt = (m: number) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`
  return ranges.map(([a, b]) => `${fmt(a)}–${fmt(b)}`).join(' / ')
}

function describeException(dateStr: string, time: string, kind: 'pickup' | 'return'): string | null {
  const day = classifyDay(dateStr)
  if (day.type === 'sunday') return 'Domenica — sede chiusa'
  if (day.type === 'holiday') return day.label || 'Giorno festivo'
  if (!isWithinOfficeHoursForDate(dateStr, time, kind)) {
    const ranges = getOfficeHoursForDate(dateStr, kind) || []
    const hoursLabel = formatRanges(ranges)
    return kind === 'pickup'
      ? `Orario di ritiro fuori dagli orari ufficio (${hoursLabel})`
      : `Orario di riconsegna fuori dagli orari ufficio (${hoursLabel})`
  }
  return null
}

// ─── Types ──────────────────────────────────────────────────────────────────

interface Vehicle {
  id: string
  display_name: string
  plate: string | null
  status: string
  daily_rate: number
  category: string | null
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  metadata: Record<string, any> | null
}

interface Preventivo {
  id: string
  vehicle_id: string
  vehicle_name: string
  vehicle_plate: string | null
  vehicle_category: string | null
  vehicle_model_year: number | null
  vehicle_cv: number | null
  vehicle_0_100: number | null
  pickup_date: string
  dropoff_date: string
  rental_days: number
  base_daily_rate: number
  maggiorazione_pct: number
  daily_rate_after_markup: number | null
  insurance_option: string | null
  insurance_daily_price: number
  insurance_total: number
  lavaggio_fee: number
  no_cauzione_daily: number
  no_cauzione_total: number
  unlimited_km_daily: number
  unlimited_km_total: number
  // 2026-05-23: km_limit + unlimited_km esistono come colonne sul DB
  // (vedi save line 1656). Tipizzati qui cosi' la conversion in booking
  // puo' preservare il km esatto che il cliente ha visto sul preventivo.
  km_limit?: number | null
  unlimited_km?: boolean | null
  second_driver_daily: number
  second_driver_total: number
  subtotal: number
  sconto: number
  sconto_note: string | null
  total_final: number
  // 2026-07-18: Reparto Cauzione — importo (EURO) scelto nel preventivo, colonna
  // preventivi.deposit_amount. Slitta in prenotazione alla conversione/accettazione.
  deposit_amount?: number | null
  // Le due colonne pesanti NON arrivano con la lista (vedi COLONNE_LISTA).
  // `undefined` = non ancora caricate; `null` = caricate e vuote. Chi le legge
  // deve prima passare da `assicuraDettaglio()`.
  pricing_trace?: Record<string, unknown> | null
  extras_detail?: Record<string, unknown> | null
  customer_phone: string | null
  customer_name: string | null
  driver_tier: string | null
  status: string
  motivo_rifiuto?: string | null
  motivo_rifiuto_note?: string | null
  booking_id: string | null
  whatsapp_sent_at: string | null
  whatsapp_message_id: string | null
  sent_by: string | null
  source: string | null
  created_by: string | null
  created_at: string
  updated_at: string
  expires_at: string | null
  customer_id: string | null
}

/**
 * Colonne che la LISTA preventivi si porta a casa (02/09/2026 — velocita').
 *
 * `select('*')` scaricava 2,95 MB per 774 preventivi, e il 52% erano DUE sole
 * colonne JSONB che la lista non guarda mai: `pricing_trace` (37,6% del
 * payload) ed `extras_detail` (14,2%). La terza esclusa, `events`, non e'
 * nemmeno nell'interfaccia Preventivo: la legge e riscrive una riga per volta
 * `utils/preventivoEvents.ts`.
 *
 * Quelle due servono davvero solo quando si apre UN preventivo (Modifica,
 * Accetta, messaggio WhatsApp): li' le prende `assicuraDettaglio()`, che
 * rilegge la riga intera e la rimette nella cache di stato.
 *
 * SE AGGIUNGI UNA COLONNA a `preventivi` e la lista deve vederla, va aggiunta
 * anche qui: PostgREST restituisce solo cio' che e' elencato.
 */
const COLONNE_LISTA = [
  'base_daily_rate,booking_id,created_at,created_by,customer_id',
  'customer_name,customer_phone,daily_rate,daily_rate_after_markup',
  'delivery_address,delivery_city,delivery_enabled,delivery_fee',
  'delivery_notes,delivery_province,delivery_street,delivery_zip',
  'deposit_amount,driver_tier,dropoff_date,dropoff_location,expires_at',
  'fascia,id,insurance_daily,insurance_daily_price,insurance_option',
  'insurance_total,km_limit,km_overage_fee,lavaggio_fee,maggiorazione_pct',
  'motivo_rifiuto,motivo_rifiuto_note,no_cauzione,no_cauzione_daily',
  'no_cauzione_total,notes,pdf_url,pickup_address,pickup_city,pickup_date',
  'pickup_enabled,pickup_fee,pickup_location,pickup_notes,pickup_province',
  'pickup_street,pickup_zip,rental_days,sconto,sconto_note,second_driver',
  'second_driver_daily,second_driver_total,sent_by,service_type,source',
  'status,subtotal,total_amount,total_final,unlimited_km',
  'unlimited_km_daily,unlimited_km_total,updated_at,valid_until',
  'vehicle_0_100,vehicle_category,vehicle_cv,vehicle_id,vehicle_model_year',
  'vehicle_name,vehicle_plate,whatsapp_message_id,whatsapp_sent_at',
].join(',')

/** Le colonne pesanti, prese una riga per volta da `assicuraDettaglio()`. */
const COLONNE_DETTAGLIO = 'id,pricing_trace,extras_detail'

interface InsuranceOpt {
  id: string
  label: string
  pricePerDay: number
}

type DriverTier = 'TIER_1' | 'TIER_2'

interface Props {
  onConvertToBooking?: (data: {
    vehicleId: string
    pickupDate: Date
    fromPreventivo: Record<string, unknown>
  }) => void
  /**
   * 2026-08-24 (direzione): "anche il Preventivo deve essere come quello di
   * Noleggio Terra, per Mare e Aria". E' la stessa scheda: cambia il
   * business di cui mostra e crea i preventivi, e da dove prende i mezzi
   * (flotta auto su Terra, `noleggio_catalog` sugli altri).
   * 'rental' (default) | 'boat_rental' | 'heli_rental' | 'stay_rental'
   */
  serviceType?: string
}

// ─── Helpers ────────────────────────────────────────────────────────────────

function formatEur(n: number): string {
  return n.toFixed(2).replace('.', ',')
}

function getInsuranceOptionsForVehicle(
  vehicle: Vehicle | undefined,
  tier: DriverTier,
  overlay: ReturnType<typeof buildConfigOverlay>,
  rentalConfig: RentalConfig | null
): InsuranceOpt[] {
  if (!vehicle) return tier === 'TIER_2' ? overlay.insuranceTier2 : overlay.insuranceTier1

  // Use vehicle category to look up from config
  const category = vehicle.category || 'exotic'
  if (rentalConfig) {
    const opts = getInsuranceOptions(rentalConfig, category, tier)
    if (opts.length > 0) {
      return opts.map(o => ({ id: o.id, label: o.name, pricePerDay: o.daily_price }))
    }
  }

  // Fallback to overlay
  if (category === 'urban') return overlay.urbanInsurance
  if (category === 'aziendali') return overlay.utilitaireInsurance
  return tier === 'TIER_2' ? overlay.insuranceTier2 : overlay.insuranceTier1
}

function getUnlimitedKmPriceForVehicle(vehicle: Vehicle | undefined, tier: DriverTier, rentalConfig: RentalConfig | null, overlay: ReturnType<typeof buildConfigOverlay>): number {
  if (!vehicle) return tier === 'TIER_2' ? overlay.unlimitedKmTier2 : overlay.unlimitedKmTier1

  const category = vehicle.category || 'exotic'
  if (rentalConfig) {
    return getUnlimitedKmPrice(rentalConfig, category, tier)
  }

  return tier === 'TIER_2' ? overlay.unlimitedKmTier2 : overlay.unlimitedKmTier1
}

// Resolve KM inclusi for a (vehicle category, days) pair.
// Prefers Centralina Pro (source of truth post-April 2026), falls back to
// legacy rental_config. Guarantees a finite number or 'unlimited' — never NaN.
function resolveKmIncluded(
  vehCategory: string | null | undefined,
  rentalDays: number,
  proKm: Array<Record<string, unknown>> | null,
  rentalConfig: RentalConfig | null,
): number | 'unlimited' {
  if (!Number.isFinite(rentalDays) || rentalDays < 1) return 0

  // BUG FIX 2026-05-16: usa la categoria REALE del veicolo (qualunque id
  // l'admin abbia in Centralina Pro), con alias storico supercars<->exotic.
  // Prima il codice mappava tutto a 3 chiavi legacy ('supercars'/'aziendali'/
  // 'urban'), quindi Suv Luxury, Flotta Aziendale, Moto, ecc. leggevano i km
  // della Urban (= sbagliato). Stesso pattern del fix sui depositi.
  const cat = String(vehCategory || '').toLowerCase().trim()
  const aliases: string[] = cat === 'supercars' ? ['supercars', 'exotic']
    : cat === 'exotic' ? ['exotic', 'supercars']
    : cat ? [cat] : []
  let proEntry: { table?: Record<string, number | string>; extraPerDay?: number | string } | undefined
  for (const key of aliases) {
    const found = (proKm || []).find(k => (k as { id?: string })?.id === key) as
      | { table?: Record<string, number | string>; extraPerDay?: number | string }
      | undefined
    if (found) { proEntry = found; break }
  }

  if (proEntry) {
    const rawTable = proEntry.table || {}
    const table: Record<number, number> = {}
    for (const [k, v] of Object.entries(rawTable)) {
      const nk = Number(k)
      const nv = typeof v === 'number' ? v : Number(v)
      if (Number.isFinite(nk) && Number.isFinite(nv)) table[nk] = nv
    }
    const extraPerDay = (() => {
      const v = typeof proEntry.extraPerDay === 'number' ? proEntry.extraPerDay : Number(proEntry.extraPerDay)
      return Number.isFinite(v) ? v : 0
    })()
    const tableDays = Object.keys(table).map(Number).filter(n => Number.isFinite(n))
    const hasLimits = tableDays.length > 0 && Object.values(table).some(v => v > 0)

    if (!hasLimits && extraPerDay === 0) {
      return 'unlimited'
    }
    if (hasLimits) {
      const maxDay = Math.max(...tableDays)
      const result = rentalDays <= maxDay
        ? (table[rentalDays] ?? table[maxDay] ?? 0)
        : ((table[maxDay] ?? 0) + (rentalDays - maxDay) * extraPerDay)
      return Number.isFinite(result) ? result : 0
    }
  }

  // Legacy fallback (Centralina Unica) — also guard against NaN leaks
  if (rentalConfig) {
    const r = getKmIncluded(rentalConfig, rentalDays, vehCategory || 'exotic')
    if (r === 'unlimited') return 'unlimited'
    return Number.isFinite(r as number) ? (r as number) : 0
  }
  return 0
}

// km-quote map: { [serviceId]: { km: number; pricePerKm: number } } — used
// only for services whose unit is 'per_km' (operator types both values at
// quote time). Cost = km × pricePerKm.
type KmQuoteMap = Record<string, { km: number; pricePerKm: number }>

function calculateExperienceCost(
  services: Record<string, number>,
  rentalDays: number,
  allServices: { id: string; name: string; price: number; unit: string }[],
  kmQuotes: KmQuoteMap = {},
): number {
  let total = 0
  // Standard services (per_day / per_hour / per_item / flat) — keyed by qty.
  for (const [id, qty] of Object.entries(services)) {
    if (qty <= 0) continue
    const svc = allServices.find(s => s.id === id)
    if (!svc) continue
    if (svc.unit === 'per_day') total += svc.price * rentalDays * qty
    else if (svc.unit === 'per_hour') total += svc.price * qty
    else if (svc.unit === 'per_item') total += svc.price * qty
    else if (svc.unit === 'flat') total += svc.price * qty
  }
  // Per-km services — keyed in a separate map by { km, pricePerKm }.
  for (const [id, q] of Object.entries(kmQuotes)) {
    if (!q || q.km <= 0 || q.pricePerKm <= 0) continue
    const svc = allServices.find(s => s.id === id)
    if (!svc || svc.unit !== 'per_km') continue
    total += q.km * q.pricePerKm
  }
  return Math.round(total * 100) / 100
}

const UNIT_LABELS: Record<string, string> = {
  per_day: '/giorno',
  per_hour: '/ora',
  per_item: '/unita',
  flat: 'fisso',
  per_km: '/km',
}

function renderWhatsAppHtml(text: string): string {
  const escaped = text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
  // WhatsApp-style formatting: *bold*, _italic_, ~strike~, `mono`
  return escaped
    .replace(/\*([^*\n]+?)\*/g, '<strong>$1</strong>')
    .replace(/(^|\s)_([^_\n]+?)_(?=\s|$|[.,!?:;)])/g, '$1<em>$2</em>')
    .replace(/~([^~\n]+?)~/g, '<s>$1</s>')
    .replace(/`([^`\n]+?)`/g, '<code>$1</code>')
}

// LOCATIONS is now built dynamically inside the component from
// configOverlay.pickupLocations. The two built-ins (DR7 office, domicilio)
// stay hardcoded because their fee semantics differ — office is always
// free, domicilio is admin-typed per booking.
type LocationOption = { value: string; label: string; fee: number }

const STATUS_LABELS: Record<string, string> = {
  bozza: 'Bozza',
  inviato: 'Inviato',
  accettato: 'Accettato',
  rifiutato: 'Rifiutato',
  scaduto: 'Scaduto',
}

// ─── Component ──────────────────────────────────────────────────────────────

// WhatsApp di reportistica boss — usato per gli alert "preventivo creato".
// Sorgente: centralina_pro_config.config.notifications.boss_whatsapp_phone
// (modificabile da Gestione OTP). Fallback hardcoded per recovery.
const BOSS_PHONE_FALLBACK = '393472817258'
async function getBossPhone(): Promise<string> {
  try {
    const { data } = await supabase
      .from('centralina_pro_config')
      .select('config')
      .eq('id', 'main')
      .maybeSingle()
    const cfg = (data?.config || {}) as Record<string, unknown>
    const notif = (cfg.notifications || {}) as Record<string, unknown>
    const v = notif.boss_whatsapp_phone
    if (typeof v === 'string' && v.trim().length > 0) return v.trim().replace(/[\s+-]/g, '')
  } catch { /* fallback */ }
  return BOSS_PHONE_FALLBACK
}

// eslint-disable-next-line @typescript-eslint/no-unused-vars
export default function PreventiviTab({ onConvertToBooking: _onConvertToBooking, serviceType = 'rental' }: Props) {
  const biz: Business = toBusiness(serviceType)
  // I business dedicati (Mare, Aria, Soggiorni) lavorano su `noleggio_catalog`
  // invece che sulla flotta auto: stessa distinzione di ReservationsTab.
  const isAltroBusiness = !uscitaUsaFlottaAuto(serviceType)
  const assetLabels = BUSINESS_ASSET_LABELS[biz]
  // 2026-08-10 (roadmap #43): gate OTP per la CONVERSIONE preventivo ->
  // prenotazione. Volutamente separato dal flusso OTP interno di questa tab
  // (trippedCodes/motivazioni), che governa il SALVATAGGIO del preventivo:
  // sono due azioni diverse e non vanno mescolate.
  const convOverride = useLimitationOverride()
  // 2026-08-10 (roadmap #43): le opzioni disattivate in Centralina Pro per la
  // fascia erano caselle GRIGIE e basta — nessun modo di procedere, nemmeno
  // per la direzione. "Avviso sempre, blocco mai": ora si clicca, si viene
  // avvisati e si prosegue con autorizzazione OTP.
  const gateDisabledOption = (code: string, label: string, apply: () => void) => {
    if (convOverride.hasOverride(code)) { apply(); return }
    toast.error(`"${label}" e' disattivata in Centralina Pro per questa fascia: per usarla serve l'autorizzazione della direzione.`, { duration: 9000 })
    convOverride.requestOverride(code, `Applicare "${label}" su un preventivo, benche' disattivata in Centralina Pro per la fascia del cliente.`)
  }
  const { adminEmail, hasRole, hasPermission, permissions, loading: adminRoleLoading } = useAdminRole()
  // Collaboratore = ha solo `reservations-preventivi`, NON `reservations`.
  // Per coerenza con "non puo' vedere le prenotazioni di altri", restringe
  // anche la lista preventivi ai propri (created_by = adminEmail).
  // Direzione / developer / operatori con `reservations` vedono tutto.
  const isPreventivoOnly = !hasPermission('reservations') && hasPermission('reservations-preventivi')
  // Solo la direzione cancella. Stesso predicato della RLS
  // (dr7_can_delete_preventivi): niente developer, niente superadmin.
  const puoEliminare = hasRole('direzione')
  // La colonna delle spunte esiste solo per chi puo' cancellare: per tutti
  // gli altri la griglia resta identica a prima. Le due classi sono scritte
  // per esteso perche' Tailwind non genera i valori arbitrari costruiti a
  // runtime.
  const colonneListaPreventivi = puoEliminare
    ? 'grid-cols-[32px_2.4fr_2.2fr_1.6fr_0.8fr_1.1fr_1.1fr_136px]'
    : 'grid-cols-[2.4fr_2.2fr_1.6fr_0.8fr_1.1fr_1.1fr_136px]'
  // Hide-key esplicito: admin puo' spuntare "Nascondi richieste no cauzione"
  // nella modale invito per togliere il subtab anche a chi non e' collaboratore.
  const hideRichiesteNoCauzione = Array.isArray(permissions) && permissions.includes('hide:richieste-no-cauzione')
  // 2026-05-20: template-only mode. Collaboratori (es. Nicola Frongia) che
  // devono solo COPIARE il template da inviare al proprio cliente — niente
  // selezione cliente, niente invio diretto, niente accesso alle anagrafiche.
  // Cliccano "Invia" sul preventivo, vedono il preview formattato + bottone
  // Copia, poi incollano nella loro chat WhatsApp manualmente.
  const isPreventivoTemplateOnly = Array.isArray(permissions) && permissions.includes('preventivo-template-only')
  // Storica: solo Valerio. Ora gestita tramite `role:preventivi-admin`
  // (failsafe valerio/ilenia). Conserva la stessa semantica della whitelist.
  const isValerio = hasRole('preventivi-admin')
  const [view, setView] = useState<'list' | 'form'>('list')
  const [editingId, setEditingId] = useState<string | null>(null)
  const [kaskoDaModificare, setKaskoDaModificare] = useState(false)
  // Pagination for the list view (10/page, matches the redesign screenshot).
  const [listPage, setListPage] = useState(1)
  const LIST_PAGE_SIZE = 10
  // Side detail panel (clicking a row opens it on the left; icon buttons keep
  // working via stopPropagation).
  const [selectedRowId, setSelectedRowId] = useState<string | null>(null)
  // No Cauzione subtab — own filter / pagination / row selection state to
  // mirror the executive look of the main Preventivi list.
  const [ncSubFilter, setNcSubFilter] = useState<'all' | 'pending' | 'approved' | 'rejected'>('all')
  const [ncPage, setNcPage] = useState(1)
  const [ncSelectedId, setNcSelectedId] = useState<string | null>(null)
  const [preventivi, setPreventivi] = useStatoTab<Preventivo[]>(`preventivi:${serviceType}`, [])
  // Snapshot dei valori inviati dal cliente quando il preventivo arriva
  // dal sito (source='website*'). Usato per mostrare un pannello
  // read-only "Richiesta dal cliente" durante la Modifica cosi'
  // l'admin vede a colpo d'occhio cosa il cliente aveva chiesto
  // (veicolo, date, extra, totale visto) prima di toccare il form.
  const editingPreventivo = useMemo(
    () => editingId ? preventivi.find(p => p.id === editingId) || null : null,
    [editingId, preventivi]
  )
  const [vehicles, setVehicles] = useState<Vehicle[]>([])
  const [loading, setLoading] = useState(() => !statoPronto(`preventivi:${serviceType}`))
  const [saving, setSaving] = useState(false)
  const [sendingWhatsapp, setSendingWhatsapp] = useState(false)
  const [selectedPreventivo, setSelectedPreventivo] = useState<Preventivo | null>(null)
  const [previewMessage, setPreviewMessage] = useState<string>('')
  // Default OFF — admin opts in per-message. The block only renders if the
  // template contains {coefficienti} or {coefficiente_combinato} AND the
  // checkbox is checked.
  const [includeCoefficienti, setIncludeCoefficienti] = useState<boolean>(false)
  const [statusFilter, setStatusFilter] = useState<string>('all')
  // Chi l'ha fatto: il cliente da dr7.app o qualcuno in ufficio.
  const [origineFiltro, setOrigineFiltro] = useState<'tutte' | 'sito' | 'gestionale'>('tutte')
  // ─── Eliminazione preventivi (02/09/2026) ───────────────────────────────
  // Prima non esisteva alcun modo di cancellare: 776 righe accumulate, di cui
  // 426 scadute, senza pulizia possibile. Tre strade, un solo flusso di
  // conferma: cestino sulla riga, "Elimina selezionati" (checkbox) e pulizia
  // in blocco di quello che il filtro sta mostrando.
  //
  // Cancellare non si annulla: si passa SEMPRE da una conferma esplicita e
  // dall'OTP direzionale (codice `preventivo_elimina`, spegnibile da Gestione
  // OTP). Override separato da convOverride di proposito — quello governa la
  // conversione in prenotazione, e i due audit non vanno mescolati.
  // RLS gemella: supabase/migrations/20260902_preventivi_eliminazione.sql.
  const elimOverride = useLimitationOverride()
  const [selezionatiElim, setSelezionatiElim] = useState<Set<string>>(new Set())
  const [confermaElim, setConfermaElim] = useState<{ ids: string[]; titolo: string; dettaglio: string } | null>(null)
  const [eliminando, setEliminando] = useState(false)
  // Lock sincrono: la modale OTP puo' far ripartire l'eliminazione dallo
  // useEffect mentre il click di conferma e' ancora in volo.
  const eliminandoRef = useRef(false)
  const [searchQuery, setSearchQuery] = useState<string>('')
  // Filtro per data esatta di creazione (YYYY-MM-DD, Europe/Rome).
  // Vuoto = nessun filtro per data.
  const [dateFilter, setDateFilter] = useState<string>('')
  // 2026-06-01: filtro periodo Da/A — sostituisce/affianca dateFilter (singolo).
  // Quando entrambi sono settati, il range vince (piu' espressivo).
  const [dateRange, setDateRange] = useState<{ from: string; to: string }>({ from: '', to: '' })
  // Modal "Rifiutato" — stato isolato dentro PreventivoRejectModal e aperto
  // tramite CustomEvent su window, così aprirlo NON ri-renderizza l'intera
  // lista preventivi (era il motivo dei 15 sec di apertura).
  const [whatsappPhone, setWhatsappPhone] = useState('')
  const [showPhoneModal, setShowPhoneModal] = useState(false)
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const [customers, setCustomers] = useState<any[]>([])
  const [selectedCustomerId, setSelectedCustomerId] = useState('')
  const [tierReason, setTierReason] = useState<string>('')
  // No Cauzione requests (from bookings table)
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const [noCauzioneRequests, setNoCauzioneRequests] = useState<any[]>([])
  const [noCauzioneLoading, setNoCauzioneLoading] = useState(false)
  const [processingId, setProcessingId] = useState<string | null>(null)
  const [sortField, setSortField] = useState<'created_at' | 'pickup_date' | 'total_final' | 'rental_days'>('created_at')
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('desc')

  // ─── La lista la fa il server (02/09/2026 — velocita') ───────────────────
  //
  // Terra ha 774 preventivi e la tab se li portava a casa TUTTI a ogni
  // apertura: 1,47 MB per disegnarne dieci. E c'era il tetto di PostgREST a
  // 1000 righe dietro l'angolo. Ora ricerca, stato, giorno, periodo,
  // ordinamento e pagina li applica il database: arrivano dieci righe per
  // volta (49 KB ogni 25, ~20 KB ogni 10).
  //
  // I sei riquadri in cima contano SEMPRE tutto il business, non la pagina:
  // per quelli parte una lettura a parte della sola colonna `status`
  // (~20 KB), che e' l'unica cosa che serve per contarli.
  const [totalePreventivi, setTotalePreventivi] = useStatoTab<number>(`preventivi:${serviceType}:totale`, 0)
  const [conteggiStato, setConteggiStato] = useStatoTab<Record<string, number>>(`preventivi:${serviceType}:conteggi`, {})
  // La ricerca aspetta che si smetta di digitare: una query per parola cercata,
  // non una per tasto premuto.
  const [ricerca, setRicerca] = useState('')

  // No-Cauzione OTP override (when client is Fascia B and admin is not Valerio)
  const draftSessionIdRef = useRef<string>(crypto.randomUUID())
  const [noCauzioneOverrideId, setNoCauzioneOverrideId] = useState<string | null>(null)

  // Slot-unavailable OTP override (same-car buffer OR 15-min cross-vehicle gap)
  const [slotOverrideId, setSlotOverrideId] = useState<string | null>(null)
  // Holds the `send` flag from the operator's Salva click while an OTP modal
  // is open. Cleared on cancel (X) or once the resume effect re-runs
  // handleSave with fresh override IDs.
  const pendingSaveRef = useRef<{ send: boolean } | null>(null)
  const [slotUnavailableWarning, setSlotUnavailableWarning] = useState<string>('')

  // Out-of-office-hours OTP override (admin picked a slot outside the
  // rental schedule). One approval per draft session — flipping back
  // and forth between flagged/in-window slots doesn't re-prompt.
  const [outOfHoursOverrideId, setOutOfHoursOverrideId] = useState<string | null>(null)
  const slotCheckTimerRef = useRef<number | null>(null)
  // Dettaglio del conflitto slot gia' accettato alla scelta del mezzo:
  // al Salva non si richiede di nuovo.
  const slotAvvisoAccettatoRef = useRef<string | null>(null)

  // Combined OTP modal: when più gate scattano insieme (es. No Cauzione +
  // Fuori orario), apriamo UNA sola modal con TUTTE le motivazioni. La
  // direzione riceve UNA sola email che elenca tutti i motivi reali della
  // richiesta. All'approvazione marchiamo come autorizzati tutti i gate
  // tripped (con lo stesso overrideId) così il resume non ri-prompta.
  type TrippedCode = 'out_of_hours' | 'no_cauzione' | 'slot'
  const [combinedOtpOpen, setCombinedOtpOpen] = useState(false)
  const [combinedOtpMotivazioni, setCombinedOtpMotivazioni] = useState<string[]>([])
  const [combinedOtpTripped, setCombinedOtpTripped] = useState<TrippedCode[]>([])

  // Centralina config
  const { config: rentalConfig } = useRentalConfig(serviceType)
  const configOverlay = useMemo(() => buildConfigOverlay(rentalConfig), [rentalConfig])

  // 2026-07-18: rimosse le consegne preimpostate (aeroporti). Restano solo
  // Ufficio DR7 e Domicilio (indirizzo custom). Il domicilio comunica con la
  // Centralina Pro tramite delivery.price_per_km (tariffa €/km per categoria).
  const LOCATIONS: LocationOption[] = useMemo(() => [
    { value: 'dr7_office', label: 'DR7 — Viale Marconi 229, Cagliari', fee: 0 },
    { value: 'domicilio', label: 'Domicilio (indirizzo custom)', fee: 0 },
  ], [])

  // ─── Form State ─────────────────────────────────────────────────────────

  const [form, setForm] = useState({
    vehicle_id: '',
    pickup_date: '',
    pickup_time: '10:30',
    return_date: '',
    return_time: '09:00', // default: pickup 10:30 − 1h30 = 09:00
    driver_tier: 'TIER_2' as DriverTier,
    residente_sardegna: true,
    maggiorazione_pct: String(configOverlay.maggiorazionePct),
    insurance_option: '',
    // Accordo valido solo per questo preventivo (prezzo/franchigie Kasko).
    kasko_una_volta: null as KaskoUnaVolta | null,
    // Extras
    include_lavaggio: true,
    include_no_cauzione: false,
    include_unlimited_km: false,
    include_second_driver: false,
    include_dr7_flex: false,
    include_cauzione_veicoli: false,
    // 2026-07-18: Reparto Cauzione — opzione deposito scelta dalla Centralina
    // Pro (per categoria × fascia × residenza). L'importo (raw €) viene salvato
    // su preventivi.deposit_amount e slitta automaticamente in prenotazione.
    deposit_option_id: '' as string,
    // 2026-05-16 legacy single-select (compat). I nuovi flussi usano
    // km_packages sotto (multi-select cumulativo).
    km_package_id: '' as string,
    km_package_qty: 1 as number,
    // 2026-05-16 multi-select cumulativo. Map pkgId → qty. Esclusivo
    // con include_unlimited_km.
    km_packages: {} as Record<string, number>,
    // Delivery / Pickup
    pickup_location: 'dr7_office',
    dropoff_location: 'dr7_office',
    delivery_fee: '0',
    pickup_fee: '0',
    delivery_address: '',
    pickup_address: '',
    // Distanza dall'ufficio DR7 al domicilio, calcolata automaticamente
    // quando si seleziona un suggerimento Nominatim. Usata per moltiplicare
    // delivery.price_per_km della Centralina Pro (default €3/km).
    delivery_km: 0,
    pickup_km: 0,
    // Tariffa €/km con cui e' stato calcolato il costo (null = scritto a mano)
    // e veicolo del preventivo riaperto: finche' non cambia, il prezzo gia'
    // proposto al cliente resta quello.
    delivery_tariffa: null as number | null,
    pickup_tariffa: null as number | null,
    veicolo_salvato: '',
    // Experience services: id → quantity
    experience_services: {} as Record<string, number>,
    // Per-km services: id → { km, pricePerKm } typed by the operator at quote time
    experience_km_quotes: {} as KmQuoteMap,
    // 02/09/2026 — Itinerario a tappe: punto 1 → punto 2 → punto 3, con
    // indirizzo per ogni tappa. Km su strada e tempo li calcola il router
    // OSRM; il costo e' km × tariffa (quella della consegna a domicilio in
    // Centralina Pro, correggibile a mano). Passthrough a listino come
    // consegna e ritiro: nessun coefficiente, nessuna clamp.
    itinerario: itinerarioVuoto() as ItinerarioValore,
    // Discount
    sconto: '',
    sconto_note: 'valido solo 24h',
    // Vehicle specs (auto-filled from vehicle, editable)
    model_year: '',
    cv: '',
    acceleration_0_100: '',
  })

  // Computed values
  const selectedVehicle = useMemo(
    () => vehicles.find(v => v.id === form.vehicle_id),
    [vehicles, form.vehicle_id]
  )

  // 19/09/2026 (direzione): stessa formula di contratto, fattura e sito —
  // giorni di calendario + grace ritardo riconsegna. Prima qui c'era
  // `ceil(ore / 24)`: il preventivo poteva dire 2 giorni dove la fattura ne
  // contava 3, e ogni voce (kasko, km, cauzione) seguiva il numero sbagliato.
  const rentalDays = useMemo(
    () => giorniDiAddebitoDaCampi(form.pickup_date, form.pickup_time, form.return_date, form.return_time),
    [form.pickup_date, form.return_date, form.pickup_time, form.return_time]
  )

  const insuranceOptions = useMemo(
    () => getInsuranceOptionsForVehicle(selectedVehicle, form.driver_tier, configOverlay, rentalConfig),
    [selectedVehicle, form.driver_tier, configOverlay]
  )

  // 2026-07-18: legge i servizi RAW dalla Centralina Pro (rentalConfig
  // .experience_services) MANTENENDO quelli disattivati con il flag is_active,
  // così il catalogo può mostrarli GRIGI/disabilitati invece di farli sparire.
  // Dinamico: ogni modifica in Centralina Pro si riflette qui.
  // 2026-05-27: i servizi "per_km" restano nascosti nel form Preventivi.
  const availableExperienceServices = useMemo(() => {
    const raw = rentalConfig?.experience_services || []
    const source = raw.length > 0
      ? raw.map(s => ({ id: s.id, name: s.name, price: s.price, unit: s.unit, tierOnly: s.tier_only, is_active: s.is_active !== false }))
      // Fallback quando la config non è ancora caricata: overlay (solo attivi).
      : configOverlay.experienceServices.map(s => ({ id: s.id, name: s.name, price: s.price, unit: s.unit, tierOnly: (s as { tierOnly?: string | null }).tierOnly ?? null, is_active: true }))
    return source.filter(s => {
      if (s.unit === 'per_km') return false
      if (s.tierOnly && s.tierOnly !== form.driver_tier) return false
      // DR7 FLEX ha già il suo toggle dedicato: nascondi l'eventuale doppione a catalogo.
      const n = (s.name || '').toLowerCase()
      if (n.includes('dr7') && n.includes('flex')) return false
      return true
    })
  }, [rentalConfig, configOverlay.experienceServices, form.driver_tier])

  // Draft strings per-service for the "Numero KM" + "Prezzo per KM" inputs.
  // Held SEPARATELY from form.experience_km_quotes (which is numeric) so the
  // user can type partial values like "0", "0.", "0," without the controlled
  // input clearing itself before they finish typing the decimals.
  // Key shape: `${svc.id}|km` and `${svc.id}|price`.
  const [kmInputDrafts, setKmInputDrafts] = useState<Record<string, string>>({})

  // Auto-check availability whenever vehicle/date/time changes.
  // The OTP modal is NOT opened here anymore — only a red warning is shown.
  // Authorization is requested only when the operator presses Salva.
  useEffect(() => {
    if (slotCheckTimerRef.current) {
      window.clearTimeout(slotCheckTimerRef.current)
    }
    // Skip if form is incomplete
    if (!form.vehicle_id || !form.pickup_date || !form.return_date || !form.pickup_time || !form.return_time) {
      setSlotUnavailableWarning('')
      return
    }
    // Skip if override already granted for this session
    if (slotOverrideId) {
      setSlotUnavailableWarning('')
      return
    }
    slotCheckTimerRef.current = window.setTimeout(async () => {
      // Day/hour exception checks run BEFORE the vehicle availability lookup —
      // they don't need the booking window data. Out-of-hours / Sunday /
      // holiday on either pickup or return is shown as a warning here; the
      // OTP gate fires at Salva time.
      const pickupExc = describeException(form.pickup_date, form.pickup_time, 'pickup')
      const returnExc = describeException(form.return_date, form.return_time, 'return')
      if (pickupExc || returnExc) {
        const reason = [
          pickupExc ? `Ritiro: ${pickupExc}` : null,
          returnExc ? `Riconsegna: ${returnExc}` : null,
        ].filter(Boolean).join(' · ')
        setSlotUnavailableWarning(reason)
        return
      }

      if (!selectedVehicle) return
      const windowStart = romeDateFromParts(form.pickup_date)
      const windowEnd = romeDateFromParts(form.return_date, '23:59', 59)
      windowStart.setDate(windowStart.getDate() - 1)
      windowEnd.setDate(windowEnd.getDate() + 1)
      const { data: windowBookings } = await supabase
        .from('bookings')
        .select('id,vehicle_id,vehicle_plate,vehicle_name,customer_name,pickup_date,dropoff_date,status,service_type,payment_method,payment_status')
        .lt('pickup_date', windowEnd.toISOString())
        .gt('dropoff_date', windowStart.toISOString())
      const availVehicle: AvailabilityVehicle = {
        id: selectedVehicle.id,
        display_name: selectedVehicle.display_name,
        plate: selectedVehicle.plate,
        status: (selectedVehicle.status === 'available' || selectedVehicle.status === 'rented' || selectedVehicle.status === 'maintenance' || selectedVehicle.status === 'retired')
          ? selectedVehicle.status
          : 'available',
        daily_rate: selectedVehicle.daily_rate,
        category: (selectedVehicle.category as AvailabilityVehicle['category']) || undefined,
        metadata: selectedVehicle.metadata,
        created_at: '',
        updated_at: '',
      }
      const result = isVehicleAvailable(
        availVehicle,
        form.pickup_date,
        form.return_date,
        form.pickup_time,
        form.return_time,
        (windowBookings || []) as AvailabilityBooking[],
      )
      if (!result.available) {
        const reason = result.reason || 'Slot non disponibile'
        setSlotUnavailableWarning(reason)
      } else {
        setSlotUnavailableWarning('')
      }
    }, 400)
    return () => {
      if (slotCheckTimerRef.current) window.clearTimeout(slotCheckTimerRef.current)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [form.vehicle_id, form.pickup_date, form.return_date, form.pickup_time, form.return_time, slotOverrideId])

  // ── Direct read of Centralina Pro (deposits + servizi + km) ──
  // Centralina Pro is the source of truth for all extras: noCauzione
  // surcharge, Lavaggio fee, Secondo Guidatore, DR7 FLEX, Km Illimitati.
  // The legacy `rental_config` (Centralina Unica) is kept only as a
  // fallback for installations that haven't migrated yet. Subscribe to
  // realtime updates so a price change in CentralinaProTab propagates
  // into open Preventivi forms without a reload.
  const [proDeposits, setProDeposits] = useState<Record<string, unknown> | null>(null)
  const [proServizi, setProServizi] = useState<{
    lavaggio?: { fee?: number | string; mandatory?: boolean }
    second_driver?: Record<string, number | string>
    second_driver_billing?: 'flat' | 'per_day'  // 2026-05-23: toggle
    dr7_flex?: { daily_price?: number | string; refund_percent?: number | string; tier_restriction?: string }
  } | null>(null)
  const [proKm, setProKm] = useState<Array<{
    id?: string
    label?: string
    extraPerDay?: number | string
    sforo?: number | string
    unlimitedPerDay?: number | string
    unlimitedMode?: 'all_tiers' | 'per_fascia'
    unlimitedByFascia?: Record<string, number | string>
  }> | null>(null)
  // Toggle Automazioni: per ogni extra, incluso nel coefficiente dinamico?
  // Default: KM Illimitati escluso (a listino), tutti gli altri inclusi.
  // Direzione li flippa da Centralina Pro > Automazioni > Inclusione coefficiente.
  type CoeffFlags = {
    unlimited_km: boolean
    insurance: boolean
    lavaggio: boolean
    no_cauzione: boolean
    second_driver: boolean
    dr7_flex: boolean
    cauzione_veicoli: boolean
    // 2026-05-27: nuovi toggle per voci prima hardcoded come sempre-escluse.
    km_packages: boolean
    experience: boolean
    delivery: boolean
    pickup: boolean
    // 2026-05-27: maggiorazione preventivo. ON = % applicata su afterRevenue
    // (post-coefficiente, comportamento storico). OFF = applicata su
    // listSubtotalNoExp (pre-coefficiente, % garantita di markup).
    maggiorazione: boolean
  }
  // 19/09/2026 (direzione): maggiorazione contanti da Centralina Pro. Il
  // preventivo la ignorava del tutto — convertito in contanti nasceva senza,
  // mentre la stessa prenotazione creata a mano la prendeva.
  const [pctContanti, setPctContanti] = useState<number>(percentualeContanti(undefined))
  const [coeffFlags, setCoeffFlags] = useState<CoeffFlags>({
    unlimited_km: false,
    insurance: true,
    lavaggio: true,
    no_cauzione: true,
    second_driver: true,
    dr7_flex: true,
    cauzione_veicoli: true,
    km_packages: false,
    experience: false,
    delivery: false,
    pickup: false,
    maggiorazione: true,
  })
  useEffect(() => {
    let cancelled = false
    const applyConfig = (cfg: Record<string, unknown> | undefined) => {
      const c = (cfg || {}) as {
        deposits?: Record<string, unknown>
        servizi?: typeof proServizi
        km?: typeof proKm
        automations?: {
          coefficient_unlimited_km?: boolean
          coefficient_insurance?: boolean
          coefficient_lavaggio?: boolean
          coefficient_no_cauzione?: boolean
          coefficient_second_driver?: boolean
          coefficient_dr7_flex?: boolean
          coefficient_cauzione_veicoli?: boolean
          coefficient_km_packages?: boolean
          coefficient_experience?: boolean
          coefficient_delivery?: boolean
          coefficient_pickup?: boolean
          coefficient_maggiorazione?: boolean
          contanti_surcharge_pct?: number | ''
        }
      }
      setProDeposits(c.deposits || null)
      setProServizi(c.servizi || null)
      setProKm(c.km || null)
      const a = c.automations || {}
      setPctContanti(percentualeContanti(a))
      setCoeffFlags({
        unlimited_km:     !!a.coefficient_unlimited_km,
        insurance:        a.coefficient_insurance !== false,
        lavaggio:         a.coefficient_lavaggio !== false,
        no_cauzione:      a.coefficient_no_cauzione !== false,
        second_driver:    a.coefficient_second_driver !== false,
        dr7_flex:         a.coefficient_dr7_flex !== false,
        cauzione_veicoli: a.coefficient_cauzione_veicoli !== false,
        km_packages:      !!a.coefficient_km_packages,
        experience:       !!a.coefficient_experience,
        delivery:         !!a.coefficient_delivery,
        pickup:           !!a.coefficient_pickup,
        maggiorazione:    a.coefficient_maggiorazione !== false,
      })
    }
    // 2026-08-25: la Centralina ha una riga per business. Questa lettura
    // chiedeva sempre `main`, quindi cauzioni, servizi, pacchetti km e
    // coefficienti del Mare (o dell'Aria, o dei Soggiorni) si salvavano e non
    // si applicavano MAI: il preventivo usava i numeri del Noleggio Terra.
    // Le sezioni del business vincono, quelle non impostate ereditano da main.
    const carica = async () => {
      const { business, main } = await loadBusinessConfig(serviceType)
      if (cancelled) return
      const cfgMain = (main || {}) as Record<string, unknown>
      const cfgBiz = (business || {}) as Record<string, unknown>
      applyConfig({ ...cfgMain, ...cfgBiz })
    }
    void carica()
    // Realtime su ENTRAMBE le righe: cambiando la config del business (o
    // quella d'azienda da cui eredita) il preventivo aperto si aggiorna.
    // Si rilegge invece di usare il payload, cosi' la fusione resta una sola.
    const channel = supabase
      .channel('preventivi-pro-config')
      .on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'centralina_pro_config' }, (payload) => {
        const id = (payload.new as { id?: string } | undefined)?.id
        if (id === 'main' || id === businessRowForServiceType(serviceType)) void carica()
      })
      .subscribe()
    return () => { cancelled = true; supabase.removeChannel(channel) }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [serviceType])

  // Map vehicle DB category → Pro km/deposits category key. Reused by
  // both the deposits lookup and the km-unlimited lookup so they stay in
  // lockstep.
  const proCategoryKey = useMemo(() => {
    // BUG FIX 2026-05-16: usa la categoria REALE (qualunque id custom
    // l'admin ha in Centralina Pro). Prima ogni categoria non-legacy
    // (Hypercar=urban OK, ma Suv Luxury=kwtcdhvs, Flotta=supercar_elit,
    // Moto=hypercar_elit) finiva forzata a 'urban' e leggeva i pacchetti
    // km / km illimitati / deposits della Urban — sbagliato.
    return String(selectedVehicle?.category || '').toLowerCase().trim() || 'urban'
  }, [selectedVehicle])

  // 2026-05-29: tariffa consegna domicilio per CATEGORIA del veicolo.
  // Letta da Centralina Pro > Servizi > Consegna a Domicilio. Quando manca
  // sia il valore per la categoria sia il fallback flat, il rate e' null
  // e l'UI mostra un warning; il fee calcolato cade a 0 (l'admin puo'
  // digitare manualmente, l'OTP gate scatta al Salva se necessario).
  const deliveryRateForVehicle = useMemo(
    () => getDeliveryPricePerKmForCategory(rentalConfig, proCategoryKey),
    [rentalConfig, proCategoryKey]
  )
  const deliveryRateMissing = deliveryRateForVehicle == null

  // 15/12/2026 (direzione): cambiando veicolo (o tariffa in Centralina) il
  // costo gia' calcolato segue la nuova tariffa. Vedi utils/costoTragitto.ts.
  const veicoloTariffa = selectedVehicle?.id || ''
  useEffect(() => {
    if (!veicoloTariffa || deliveryRateForVehicle == null) return
    setForm(prev => {
      if (prev.vehicle_id !== veicoloTariffa) return prev
      // Preventivo riaperto, stesso veicolo: resta il prezzo gia' proposto.
      if (prev.veicolo_salvato === veicoloTariffa) return prev
      const consegna = ricalcolaCosto(prev.delivery_fee, prev.delivery_km, prev.delivery_tariffa, deliveryRateForVehicle)
      const ritiro = ricalcolaCosto(prev.pickup_fee, prev.pickup_km, prev.pickup_tariffa, deliveryRateForVehicle)
      if (consegna == null && ritiro == null && !prev.veicolo_salvato) return prev
      return {
        ...prev,
        // Il veicolo e' cambiato: da qui in poi il prezzo segue sempre.
        veicolo_salvato: '',
        ...(consegna != null ? { delivery_fee: consegna, delivery_tariffa: deliveryRateForVehicle } : {}),
        ...(ritiro != null ? { pickup_fee: ritiro, pickup_tariffa: deliveryRateForVehicle } : {}),
      }
    })
  }, [veicoloTariffa, deliveryRateForVehicle])

  // 02/09/2026 — l'etichetta della categoria del mezzo scelto, mostrata nel
  // blocco Itinerario accanto alla tariffa: l'id da solo non si legge
  // ("scooter" si chiama "Urban" a video, [[categorie_id_diversi_dalle_etichette]]),
  // e senza etichetta non si capisce da quale categoria arrivano gli €/km.
  const categoriaLabel = useMemo(() => {
    const cats = rentalConfig?.vehicle_categories as Record<string, { label?: string }> | undefined
    if (!cats) return ''
    // Stesso alias del lookup tariffa: 'exotic' e 'supercars' sono la stessa
    // categoria ([[category_alias_supercars_exotic]]).
    const chiavi = proCategoryKey === 'exotic' ? ['exotic', 'supercars']
      : proCategoryKey === 'supercars' ? ['supercars', 'exotic']
      : [proCategoryKey]
    for (const k of chiavi) {
      const l = cats[k]?.label
      if (l) return l
    }
    return ''
  }, [rentalConfig, proCategoryKey])

  // Pro-resolved extras with safe fallbacks. Each falls back to the
  // legacy Centralina Unica overlay (keeps the form working until the
  // operator finishes migrating). When the operator changes a price
  // in Centralina Pro the realtime subscription fires applyConfig and
  // these useMemos recompute automatically.
  const proLavaggioFee = useMemo(() => {
    const v = Number(proServizi?.lavaggio?.fee)
    return Number.isFinite(v) && v > 0 ? v : (configOverlay.lavaggioFee || 0)
  }, [proServizi, configOverlay.lavaggioFee])

  const proSecondDriverDaily = useMemo(() => {
    const fascia = form.driver_tier === 'TIER_1' ? 'B' : 'A'
    const v = Number(proServizi?.second_driver?.[fascia])
    if (Number.isFinite(v) && v > 0) return v
    return form.driver_tier === 'TIER_2' ? configOverlay.secondDriverTier2 : configOverlay.secondDriverTier1
  }, [proServizi, form.driver_tier, configOverlay.secondDriverTier1, configOverlay.secondDriverTier2])

  const proDr7FlexDaily = useMemo(() => {
    const v = Number(proServizi?.dr7_flex?.daily_price)
    return Number.isFinite(v) && v > 0 ? v : (configOverlay.dr7FlexPerDay || 0)
  }, [proServizi, configOverlay.dr7FlexPerDay])

  const proUnlimitedKmDaily = useMemo(() => {
    const fascia = form.driver_tier === 'TIER_1' ? 'B' : 'A'
    const entry = (proKm || []).find(k => k.id === proCategoryKey)
    // 2026-05-15: rispetta toggle ON/OFF dalla Centralina Pro. Se
    // unlimitedKm_enabled === false l'opzione Km Illimitati non e'
    // disponibile per questa categoria → ritorna 0 invece di leggere
    // il prezzo. Default true per backwards compat.
    const unlimitedEnabled = (entry as { unlimitedKm_enabled?: boolean } | undefined)?.unlimitedKm_enabled !== false
    if (entry && unlimitedEnabled) {
      if (entry.unlimitedMode === 'per_fascia') {
        const v = Number(entry.unlimitedByFascia?.[fascia])
        if (Number.isFinite(v) && v > 0) return v
      }
      const v = Number(entry.unlimitedPerDay)
      if (Number.isFinite(v) && v > 0) return v
    }
    if (!unlimitedEnabled) return 0
    return getUnlimitedKmPriceForVehicle(selectedVehicle, form.driver_tier, rentalConfig, configOverlay)
  }, [proKm, proCategoryKey, form.driver_tier, selectedVehicle, rentalConfig, configOverlay])

  // 2026-07-20: Km Illimitati DISPONIBILE solo se acceso in Centralina Pro per
  // la categoria (unlimitedKm_enabled !== false). Se spento -> checkbox grigia e
  // NON selezionabile (come No Cauzione), non "disponibile a 0€".
  const unlimitedKmAvailable = useMemo(() => {
    const entry = (proKm || []).find(k => k.id === proCategoryKey)
    return (entry as { unlimitedKm_enabled?: boolean } | undefined)?.unlimitedKm_enabled !== false
  }, [proKm, proCategoryKey])

  const noCauzioneResolvedDaily = useMemo(() => {
    const fallback = configOverlay.noCauzionePerDay || 0
    if (!proDeposits) return fallback

    // Detect new (per-category) vs old (per-fascia at root) shape.
    const firstVal = Object.values(proDeposits)[0] as Record<string, unknown> | undefined
    const isOld = !!firstVal && typeof firstVal === 'object'
      && ('residente' in firstVal || 'non_residente' in firstVal)

    // BUG FIX 2026-05-16: usa la categoria REALE con alias supercars<->exotic.
    // Prima ogni categoria custom finiva forzata a 'urban' → No Cauzione
    // letto dalla Urban anche per Suv Luxury / Flotta Aziendale / Moto.
    const vehCat = String(selectedVehicle?.category || '').toLowerCase().trim()
    const aliases: string[] = vehCat === 'supercars' ? ['supercars', 'exotic']
      : vehCat === 'exotic' ? ['exotic', 'supercars']
      : vehCat ? [vehCat] : []

    // TIER_1 = Fascia B (younger / less experienced), TIER_2 = Fascia A.
    const fasciaKey = form.driver_tier === 'TIER_1' ? 'B' : 'A'
    const residencyKey = form.residente_sardegna ? 'residente' : 'non_residente'

    let opts: { id?: string; label?: string; surcharge_per_day?: number | string; is_active?: boolean }[] = []
    if (isOld) {
      const fasciaCfg = (proDeposits[fasciaKey] as { residente?: unknown; non_residente?: unknown } | undefined)
      opts = (fasciaCfg?.[residencyKey] as typeof opts) || []
    } else {
      let catCfg: Record<string, { residente?: unknown; non_residente?: unknown }> | undefined
      for (const key of aliases) {
        const candidate = proDeposits[key] as Record<string, { residente?: unknown; non_residente?: unknown }> | undefined
        if (candidate) { catCfg = candidate; break }
      }
      const fasciaCfg = catCfg?.[fasciaKey]
      opts = (fasciaCfg?.[residencyKey] as typeof opts) || []
    }
    // 2026-05-15: rispetta toggle ON/OFF (is_active) della Centralina Pro.
    opts = opts.filter(o => o.is_active !== false)

    // Match the "no cauzione" option in either of two ways:
    //   1. id === 'no_deposit' — the canonical key set by the seed configs
    //   2. label matches /nessuna cauzione|no cauzione/i — covers options
    //      the operator added via "Aggiungi opzione" in Centralina Pro
    //      (those get a random uid() as id, NOT 'no_deposit', so id-only
    //      matching silently falls through to 0 even when the surcharge
    //      is configured).
    const isNoDepositOpt = (o: { id?: string; label?: string }) => {
      if (o.id === 'no_deposit') return true
      const label = String(o.label || '').toLowerCase().trim()
      return /nessuna\s+cauzione|no\s+cauzione|^no_deposit$/i.test(label)
    }
    const fromPro = opts.find(isNoDepositOpt)?.surcharge_per_day
    const num = Number(fromPro)
    if (Number.isFinite(num) && num > 0) return num
    return fallback
  }, [proDeposits, selectedVehicle, form.driver_tier, form.residente_sardegna, configOverlay.noCauzionePerDay])

  // Cauzione Veicolo (id canonico 'vehicle_deposit'): legge il €/giorno PER
  // CATEGORIA dalla Centralina Pro (proDeposits), come fa noCauzione. Prima era
  // hardcoded a €20/giorno indipendentemente dalla categoria. Stessa
  // risoluzione categoria/fascia/residenza + alias supercars<->exotic.
  const cauzioneVeicoliResolvedDaily = useMemo(() => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const fallback = (configOverlay as any).cauzioneVeicoliPerDay ?? 20
    if (!proDeposits) return fallback

    const firstVal = Object.values(proDeposits)[0] as Record<string, unknown> | undefined
    const isOld = !!firstVal && typeof firstVal === 'object'
      && ('residente' in firstVal || 'non_residente' in firstVal)

    const vehCat = String(selectedVehicle?.category || '').toLowerCase().trim()
    const aliases: string[] = vehCat === 'supercars' ? ['supercars', 'exotic']
      : vehCat === 'exotic' ? ['exotic', 'supercars']
      : vehCat ? [vehCat] : []

    const fasciaKey = form.driver_tier === 'TIER_1' ? 'B' : 'A'
    const residencyKey = form.residente_sardegna ? 'residente' : 'non_residente'

    let opts: { id?: string; label?: string; surcharge_per_day?: number | string; is_active?: boolean }[] = []
    if (isOld) {
      const fasciaCfg = (proDeposits[fasciaKey] as { residente?: unknown; non_residente?: unknown } | undefined)
      opts = (fasciaCfg?.[residencyKey] as typeof opts) || []
    } else {
      let catCfg: Record<string, { residente?: unknown; non_residente?: unknown }> | undefined
      for (const key of aliases) {
        const candidate = proDeposits[key] as Record<string, { residente?: unknown; non_residente?: unknown }> | undefined
        if (candidate) { catCfg = candidate; break }
      }
      const fasciaCfg = catCfg?.[fasciaKey]
      opts = (fasciaCfg?.[residencyKey] as typeof opts) || []
    }
    opts = opts.filter(o => o.is_active !== false)

    // Match per id canonico 'vehicle_deposit' (o label "Cauzione con veicolo/
    // auto", "deposito veicolo", "vehicle deposit" per opzioni aggiunte a mano).
    const isVehicleDepositOpt = (o: { id?: string; label?: string }) => {
      if (o.id === 'vehicle_deposit') return true
      const label = String(o.label || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/\s+/g, ' ').trim()
      return /cauzione (con )?(veicolo|auto|macchina)|deposito (con )?(veicolo|auto)|vehicle deposit/.test(label)
    }
    const opt = opts.find(isVehicleDepositOpt)
    if (opt) {
      const num = Number(opt.surcharge_per_day)
      // Rispetta il valore configurato (anche 0): se l'opzione esiste è la
      // sorgente di verità per quella categoria.
      if (Number.isFinite(num) && num >= 0) return num
    }
    return fallback
  }, [proDeposits, selectedVehicle, form.driver_tier, form.residente_sardegna, configOverlay])

  // ── Reparto Cauzione (2026-07-18) ─────────────────────────────────────────
  // Stessa logica della prenotazione (ReservationsTab): le opzioni cauzione
  // vengono dalla Centralina Pro per categoria × fascia × residenza. L'admin
  // sceglie un'opzione; il suo `amount` (raw €) diventa preventivi.deposit_amount
  // e slitta automaticamente in prenotazione (ConvertPreventivoModal).
  type PrevDepositOption = { id?: string; label?: string; amount?: number | string; surcharge_per_day?: number | string; is_active?: boolean }
  const depositOptionsForPreventivo = useMemo<PrevDepositOption[]>(() => {
    if (!proDeposits) return []
    const firstVal = Object.values(proDeposits)[0] as Record<string, unknown> | undefined
    const isOld = !!firstVal && typeof firstVal === 'object'
      && ('residente' in firstVal || 'non_residente' in firstVal)

    const vehCat = String(selectedVehicle?.category || '').toLowerCase().trim()
    const fasciaKey = form.driver_tier === 'TIER_1' ? 'B' : 'A'
    const residencyKey = form.residente_sardegna ? 'residente' : 'non_residente'
    const filterActive = (o: PrevDepositOption[]) => o.filter(x => x.is_active !== false)

    if (isOld) {
      const fasciaCfg = (proDeposits[fasciaKey] as { residente?: unknown; non_residente?: unknown } | undefined)
      return filterActive((fasciaCfg?.[residencyKey] as PrevDepositOption[]) || [])
    }
    // Stesse alias del booking form (supercars<->exotic, aziendali<->furgone,
    // urban<->utilitaria) + fallback case-insensitive sulle chiavi reali.
    const aliases: string[] = (vehCat === 'supercars' || vehCat === 'supercar')
      ? ['supercars', 'supercar', 'exotic']
      : vehCat === 'exotic' ? ['exotic', 'supercars', 'supercar']
      : (vehCat === 'aziendali' || vehCat === 'furgone') ? ['aziendali', 'furgone']
      : (vehCat === 'urban' || vehCat === 'utilitaria') ? ['urban', 'utilitaria']
      : vehCat ? [vehCat] : []
    let catCfg: Record<string, { residente?: unknown; non_residente?: unknown }> | undefined
    for (const key of aliases) {
      const candidate = proDeposits[key] as Record<string, { residente?: unknown; non_residente?: unknown }> | undefined
      if (candidate) { catCfg = candidate; break }
    }
    if (!catCfg && vehCat) {
      const match = Object.keys(proDeposits).find(k => String(k).toLowerCase().trim() === vehCat)
      if (match) catCfg = proDeposits[match] as Record<string, { residente?: unknown; non_residente?: unknown }> | undefined
    }
    const fasciaCfg = catCfg?.[fasciaKey]
    return filterActive(((fasciaCfg?.[residencyKey] as PrevDepositOption[]) || []).slice())
  }, [proDeposits, selectedVehicle, form.driver_tier, form.residente_sardegna])

  // 2026-07-20: la TENDINA cauzione mostra SOLO importi cauzione reali. "Nessuna
  // cauzione" e "Cauzione con veicolo" NON vanno qui (comparivano a €0 e
  // duplicavano i loro quadratini dedicati sotto): restano come checkbox.
  const depositDropdownOptions = useMemo<PrevDepositOption[]>(() => {
    const isNoDep = (o: PrevDepositOption) => o.id === 'no_deposit' || /nessuna\s+cauzione|no\s+cauzione|^no_deposit$/i.test(String(o.label || '').toLowerCase().trim())
    const isVehDep = (o: PrevDepositOption) => o.id === 'vehicle_deposit' || /cauzione (con )?(veicolo|auto|macchina)|deposito (con )?(veicolo|auto)|vehicle deposit/.test(String(o.label || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/\s+/g, ' ').trim())
    return depositOptionsForPreventivo.filter(o => !isNoDep(o) && !isVehDep(o))
  }, [depositOptionsForPreventivo])

  const selectedDepositOption = useMemo<PrevDepositOption | null>(() => {
    if (!form.deposit_option_id) return null
    return depositOptionsForPreventivo.find(o => o.id === form.deposit_option_id) || null
  }, [depositOptionsForPreventivo, form.deposit_option_id])

  // Importo cauzione (raw €) da salvare su preventivi.deposit_amount.
  const selectedDepositAmount = useMemo(() => {
    const v = Number(selectedDepositOption?.amount)
    return Number.isFinite(v) && v >= 0 ? v : 0
  }, [selectedDepositOption])

  // ── Disponibilità extra da Centralina Pro (2026-07-18) ────────────────────
  // Se un'opzione è DISATTIVATA in Centralina Pro per la fascia/residenza
  // corrente, l'extra corrispondente va mostrato GRIGIO e non selezionabile
  // nel preventivo (non nascosto). depositOptionsForPreventivo è già filtrato
  // per categoria × fascia × residenza + is_active, quindi basta cercare
  // l'opzione: se manca, l'extra è disattivato per QUESTA fascia.
  const noCauzioneAvailable = useMemo(() => {
    const isNoDepositOpt = (o: { id?: string; label?: string }) => {
      if (o.id === 'no_deposit') return true
      const label = String(o.label || '').toLowerCase().trim()
      return /nessuna\s+cauzione|no\s+cauzione|^no_deposit$/i.test(label)
    }
    return depositOptionsForPreventivo.some(isNoDepositOpt)
  }, [depositOptionsForPreventivo])

  const cauzioneVeicoloAvailable = useMemo(() => {
    const isVehicleDepositOpt = (o: { id?: string; label?: string }) => {
      if (o.id === 'vehicle_deposit') return true
      const label = String(o.label || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/\s+/g, ' ').trim()
      return /cauzione (con )?(veicolo|auto|macchina)|deposito (con )?(veicolo|auto)|vehicle deposit/.test(label)
    }
    return depositOptionsForPreventivo.some(isVehicleDepositOpt)
  }, [depositOptionsForPreventivo])

  // Se un extra viene disattivato in Centralina Pro (o cambia fascia/residenza
  // e non è più disponibile), togli la spunta così NON viene incluso nel
  // prezzo del preventivo. La UI lo mostra comunque grigio/disabilitato.
  useEffect(() => {
    if (!noCauzioneAvailable && form.include_no_cauzione) {
      setForm(prev => ({ ...prev, include_no_cauzione: false }))
    }
  }, [noCauzioneAvailable, form.include_no_cauzione])
  useEffect(() => {
    if (!cauzioneVeicoloAvailable && form.include_cauzione_veicoli) {
      setForm(prev => ({ ...prev, include_cauzione_veicoli: false }))
    }
  }, [cauzioneVeicoloAvailable, form.include_cauzione_veicoli])
  // Km Illimitati spenti in Centralina Pro: togli la spunta (no prezzo fantasma).
  useEffect(() => {
    if (!unlimitedKmAvailable && form.include_unlimited_km) {
      setForm(prev => ({ ...prev, include_unlimited_km: false }))
    }
  }, [unlimitedKmAvailable, form.include_unlimited_km])
  // Servizi experience disattivati in Centralina Pro: rimuovi la selezione così
  // non entrano nel prezzo (restano visibili grigi nel catalogo).
  useEffect(() => {
    const inactiveIds = availableExperienceServices.filter(s => s.is_active === false).map(s => s.id)
    if (inactiveIds.length === 0) return
    setForm(prev => {
      let changed = false
      const es = { ...prev.experience_services }
      for (const id of inactiveIds) { if (es[id]) { delete es[id]; changed = true } }
      return changed ? { ...prev, experience_services: es } : prev
    })
  }, [availableExperienceServices])

  // Revenue pricing
  const [revenueData, setRevenueData] = useState<{
    finalDailyRateEur: number
    finalTotalEur: number
    selectedBaseRateEur?: number
    rentalDays: number
    breakdown: { label: string; coeff: number; description: string }[]
    mode: string
    enabled: boolean
    minPrice?: number | null
    maxPrice?: number | null
    minHit?: boolean
    maxHit?: boolean
  } | null>(null)
  const [revenueLoading, setRevenueLoading] = useState(false)

  // Fetch revenue price when vehicle/dates change
  useEffect(() => {
    if (!form.vehicle_id || !form.pickup_date || !form.return_date) {
      setRevenueData(null)
      return
    }
    const pickup = `${form.pickup_date}T${form.pickup_time}`
    const dropoff = `${form.return_date}T${form.return_time}`

    let cancelled = false
    setRevenueLoading(true)
    fetch('/.netlify/functions/calculate-dynamic-price', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ vehicle_id: form.vehicle_id, pickup_date: pickup, dropoff_date: dropoff })
    })
      .then(r => r.json())
      .then(data => {
        if (cancelled) return
        if (data.enabled && data.finalTotalEur) {
          setRevenueData(data)
        } else {
          setRevenueData(null)
        }
      })
      .catch(() => { if (!cancelled) setRevenueData(null) })
      .finally(() => { if (!cancelled) setRevenueLoading(false) })

    return () => { cancelled = true }
  }, [form.vehicle_id, form.pickup_date, form.return_date, form.pickup_time, form.return_time])

  // Auto-fill vehicle specs when vehicle changes
  useEffect(() => {
    if (!selectedVehicle) return
    const meta = selectedVehicle.metadata || {}
    setForm(prev => ({
      ...prev,
      model_year: meta.model_year?.toString() || prev.model_year,
      cv: meta.cv?.toString() || prev.cv,
      acceleration_0_100: meta.acceleration_0_100?.toString() || prev.acceleration_0_100,
    }))
  }, [selectedVehicle])

  // ─── Pricing Calculation ────────────────────────────────────────────────

  const pricing = useMemo(() => {
    // Modifica: ricalcola SEMPRE in base ai valori correnti del form. Il vecchio
    // "Prezzo congelato" snapshot e' stato rimosso 2026-05-19 — bloccava
    // l'aggiornamento del totale quando si modificava un preventivo.
    // Base rate: per-vehicle from Prezzo Dinamico > category tariffe
    let listDailyRate = 0

    // Priority 1: per-vehicle price from dynamic engine (Centralina Pro Prezzi Base per Veicolo)
    if (revenueData?.enabled && revenueData.selectedBaseRateEur) {
      listDailyRate = revenueData.selectedBaseRateEur
    }
    // Priority 2: category tariffe from Centralina Pro
    else if (rentalConfig && selectedVehicle && rentalDays >= 1) {
      const category = selectedVehicle.category || 'exotic'
      const dayRates = rentalConfig.rental_day_rates?.[category]
      if (dayRates) {
        const table = dayRates.flat || dayRates.resident || dayRates.non_resident
        if (table) {
          const directTotal = table[String(rentalDays)]
          if (directTotal) {
            listDailyRate = Math.round(directTotal / rentalDays * 100) / 100
          } else {
            const maxDay = Math.max(...Object.keys(table).map(Number).filter(n => !isNaN(n)))
            if (maxDay > 0 && table[String(maxDay)]) {
              const lastTotal = table[String(maxDay)]
              const avgPerDay = lastTotal / maxDay
              const extraDays = rentalDays - maxDay
              const total = lastTotal + extraDays * avgPerDay
              listDailyRate = Math.round(total / rentalDays * 100) / 100
            }
          }
        }
      }
    }
    // Priority 3 (2026-08-24): Mare/Aria/Soggiorni. Non hanno ne' prezzo
    // dinamico per veicolo ne' tariffe per categoria: la tariffa e' quella
    // scritta a catalogo sul mezzo (`price_per_day`, in centesimi). Senza
    // questo il preventivo di una barca nasceva a 0,00 EUR.
    if (listDailyRate === 0 && isAltroBusiness && selectedVehicle?.daily_rate) {
      listDailyRate = Math.round(Number(selectedVehicle.daily_rate)) / 100
    }
    const maggiorazione = parseFloat(form.maggiorazione_pct) || 0

    // Base prices at list rate
    const listRentalTotal = Math.round(listDailyRate * rentalDays * 100) / 100

    const selectedIns = insuranceOptions.find(i => i.id === form.insurance_option)
    const insuranceDailyPrice = prezzoKaskoDelGiorno(
      selectedIns?.pricePerDay ?? 0,
      form.insurance_option,
      form.kasko_una_volta,
    )
    const insuranceTotal = Math.round(insuranceDailyPrice * rentalDays * 100) / 100

    const lavaggioFee = form.include_lavaggio ? proLavaggioFee : 0

    const noCauzioneDaily = form.include_no_cauzione ? noCauzioneResolvedDaily : 0
    const noCauzioneTotal = Math.round(noCauzioneDaily * rentalDays * 100) / 100

    const unlimitedKmDaily = form.include_unlimited_km ? proUnlimitedKmDaily : 0
    const unlimitedKmTotal = Math.round(unlimitedKmDaily * rentalDays * 100) / 100

    // 2026-05-23: Secondo guidatore — modalita' di fatturazione admin-editabile
    // da Centralina Pro > Servizi (campo second_driver_billing).
    // 'flat' (default) = una tantum (valore × 1)
    // 'per_day' = legacy (valore × giorni di noleggio)
    const secondDriverDaily = form.include_second_driver ? proSecondDriverDaily : 0
    const secondDriverIsFlat = (proServizi?.second_driver_billing || 'flat') === 'flat'
    const secondDriverTotal = secondDriverIsFlat
      ? secondDriverDaily
      : Math.round(secondDriverDaily * rentalDays * 100) / 100

    const dr7FlexDaily = form.include_dr7_flex ? proDr7FlexDaily : 0
    const dr7FlexTotal = Math.round(dr7FlexDaily * rentalDays * 100) / 100

    // Cauzione Veicolo: €/giorno PER CATEGORIA dalla Centralina Pro
    // (cauzioneVeicoliResolvedDaily), non più hardcoded a €20.
    const cauzioneVeicoliDaily = form.include_cauzione_veicoli ? cauzioneVeicoliResolvedDaily : 0
    const cauzioneVeicoliTotal = Math.round(cauzioneVeicoliDaily * rentalDays * 100) / 100

    const deliveryFee = parseFloat(form.delivery_fee) || 0
    const pickupFee = parseFloat(form.pickup_fee) || 0

    const experienceCost = calculateExperienceCost(form.experience_services, rentalDays, configOverlay.experienceServices, form.experience_km_quotes)

    // Itinerario a tappe: km su strada × tariffa €/km. Come consegna e
    // ritiro, passa A LISTINO — nessun coefficiente e nessuna clamp: il
    // costo del trasporto e' quello che paghiamo davvero.
    const itinerarioCost = Math.round((Number(form.itinerario?.costo) || 0) * 100) / 100
    const itinerarioKm = Number(form.itinerario?.km) || 0
    const itinerarioMinuti = Number(form.itinerario?.minuti) || 0

    // Pacchetti KM (multi-select cumulativo). Letti da rentalConfig.pacchetti_km
    // con alias supercars<->exotic. Trattati come passthrough (no coefficiente),
    // come experienceCost / location fees.
    const kmPackagesTotal = (() => {
      const kmPkgs = (form.km_packages || {}) as Record<string, number>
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
    // Total Km contributed by selected packages (used for "Totale KM" recap line).
    const kmPackagesKm = (() => {
      const kmPkgs = (form.km_packages || {}) as Record<string, number>
      if (!kmPkgs || Object.keys(kmPkgs).length === 0) return 0
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const pkgsByCat = (rentalConfig as any)?.pacchetti_km as Record<string, Array<{ id: string; price: number; km?: number }>> | undefined
      const catPkgs = resolvePacchetti(selectedVehicle?.category, pkgsByCat) as Array<{ id: string; price: number; km?: number }>
      if (catPkgs.length === 0) return 0
      let sum = 0
      for (const pkg of catPkgs) {
        const q = Number(kmPkgs[pkg.id]) || 0
        if (q > 0) sum += (Number(pkg.km) || 0) * q
      }
      return Math.round(sum)
    })()

    // Product of revenue coefficients.
    const revenueCoeff = revenueData?.enabled
      ? (revenueData.breakdown || []).reduce((acc, b) => acc * b.coeff, 1)
      : 1

    // List totals split by whether they're subject to the min/max clamp.
    // 2026-05-27: TUTTI gli extra ora hanno un toggle in Centralina Pro >
    // Automazioni > Inclusione coefficiente (anche experience, consegna,
    // ritiro, pacchetti km che prima erano hardcoded come sempre-escluse).
    // Default: rental + assicurazione + lavaggio + cauzioni + secondo guid
    // + dr7 flex inclusi nel coefficiente; km/experience/consegna/ritiro
    // esclusi (a listino). Direzione li flippa da Centralina Pro.
    const pick = (amount: number, on: boolean) => ({ inCoeff: on ? amount : 0, atList: on ? 0 : amount })
    const splitUnlimitedKm    = pick(unlimitedKmTotal,    coeffFlags.unlimited_km)
    const splitInsurance      = pick(insuranceTotal,      coeffFlags.insurance)
    const splitLavaggio       = pick(lavaggioFee,         coeffFlags.lavaggio)
    const splitNoCauzione     = pick(noCauzioneTotal,     coeffFlags.no_cauzione)
    const splitSecondDriver   = pick(secondDriverTotal,   coeffFlags.second_driver)
    const splitDr7Flex        = pick(dr7FlexTotal,        coeffFlags.dr7_flex)
    const splitCauzioneVeic   = pick(cauzioneVeicoliTotal, coeffFlags.cauzione_veicoli)
    // 2026-05-27: pacchetti KM ora con toggle proprio (prima condivideva
    // unlimited_km).
    const splitKmPackages     = pick(kmPackagesTotal,     coeffFlags.km_packages)
    // 2026-05-27: experience, consegna, ritiro ora toggle-driven.
    const splitExperience     = pick(experienceCost,      coeffFlags.experience)
    const splitDelivery       = pick(deliveryFee,         coeffFlags.delivery)
    const splitPickup         = pick(pickupFee,           coeffFlags.pickup)
    const extrasInCoeff = splitInsurance.inCoeff + splitLavaggio.inCoeff + splitNoCauzione.inCoeff + splitUnlimitedKm.inCoeff + splitSecondDriver.inCoeff + splitDr7Flex.inCoeff + splitCauzioneVeic.inCoeff + splitKmPackages.inCoeff + splitExperience.inCoeff + splitDelivery.inCoeff + splitPickup.inCoeff
    const extrasAtList  = splitInsurance.atList  + splitLavaggio.atList  + splitNoCauzione.atList  + splitUnlimitedKm.atList  + splitSecondDriver.atList  + splitDr7Flex.atList  + splitCauzioneVeic.atList  + splitKmPackages.atList  + splitExperience.atList  + splitDelivery.atList  + splitPickup.atList + itinerarioCost
    const listSubtotalNoExp = listRentalTotal + extrasInCoeff
    const listSubtotal = listSubtotalNoExp + extrasAtList

    // Apply revenue coefficients ONLY to the clamp-eligible portion.
    // Experience + location fees stay at LIST PRICE — no coefficient, no
    // clamp — so the price stamped on the preventivo matches the cost the
    // experience provider / transport actually charges us.
    const rawAfterRevenueNoExp = listSubtotalNoExp * revenueCoeff
    const experienceAfterCoeff = Math.round(experienceCost * 100) / 100

    // Clamp the clamp-eligible portion (rental + standard extras) against the
    // per-vehicle daily max/min from Centralina Pro. 800 €/g × 3 giorni =
    // 2400 € max for (rental + insurance + lavaggio + ecc.); experience and
    // location fees are added ON TOP afterwards.
    const minDaily = revenueData?.enabled && typeof revenueData.minPrice === 'number' ? revenueData.minPrice : null
    const maxDaily = revenueData?.enabled && typeof revenueData.maxPrice === 'number' ? revenueData.maxPrice : null
    const maxTotal = maxDaily != null ? maxDaily * rentalDays : null
    const minTotal = minDaily != null ? minDaily * rentalDays : null
    // BUG FIX 2026-05-15: la clamp min/max al livello subtotale e' stata
    // RIMOSSA. Era duplicata: il dynamic-pricing engine fa gia' la clamp
    // sulla daily rate del veicolo (in calculate-dynamic-price.ts /
    // FIX 2026-05-15 (v3): clamp min/max riattivata con ELSE-IF cosi' UNA
    // sola clamp fa fire per render, label corretta. Prima entrambe giravano
    // in sequenza: max abbassava sotto min, poi min rialzava e clampHit
    // finiva 'min' con label sbagliata. Adesso: max O min, mai entrambe,
    // label sempre corretta. Tolerance 0.5 EUR per evitare banner per
    // arrotondamenti.
    let afterRevenueTotalNoExp = rawAfterRevenueNoExp
    let clampHit: 'min' | 'max' | null = null
    if (maxTotal != null && afterRevenueTotalNoExp > maxTotal + 0.5) {
      afterRevenueTotalNoExp = maxTotal
      clampHit = 'max'
    } else if (minTotal != null && afterRevenueTotalNoExp < minTotal - 0.5) {
      afterRevenueTotalNoExp = minTotal
      clampHit = 'min'
    }
    // 19/09/2026: stesso arrotondamento della prenotazione (01/06/2026) — la
    // tariffa post-coefficiente si arrotonda ai centesimi PER GIORNO, non solo
    // sul totale. Arrotondare solo alla fine perdeva 1 cent (624,9975/g x 2 =
    // 1249,99 invece di 1250,00) e il preventivo chiudeva un centesimo sotto
    // la prenotazione identica.
    {
      const _rd = rentalDays || 1
      afterRevenueTotalNoExp = (Math.round((afterRevenueTotalNoExp / _rd) * 100) / 100) * _rd
    }

    // Real (uncapped) subtotal for display purposes — this is the "Subtotale"
    // line the admin sees, reflecting what the engine would ask for without
    // limits. The clamp lines below show how it's been capped.
    // 2026-05-27: rimossi experienceAfterCoeff + locationFees qui —
    // experience, consegna, ritiro ora hanno toggle propri e sono gia'
    // dentro extrasInCoeff/extrasAtList via splitExperience/Delivery/Pickup.
    // Aggiungerli di nuovo qui li raddoppierebbe (stesso bug del km
    // packages risolto il 2026-05-27).
    const subtotalDisplay = Math.round((rawAfterRevenueNoExp + extrasAtList) * 100) / 100
    const subtotalClamped = Math.round((afterRevenueTotalNoExp + extrasAtList) * 100) / 100
    // Keep the legacy `afterRevenue` alias = the clamped subtotal used for all
    // downstream math (markup, sconto, totale finale).
    const afterRevenue = subtotalClamped

    // Apply maggiorazione on top.
    // 2026-05-27: toggle Centralina Pro > Automazioni > Maggiorazione Preventivo:
    //   ON  (default) = markup calcolato su afterRevenue (post-coefficiente),
    //                   quindi segue lo sconto/aumento dinamico. Comportamento
    //                   storico.
    //   OFF           = markup calcolato su listSubtotalNoExp (PRE-coefficiente),
    //                   passa intero — il coefficiente non lo tocca. Utile
    //                   quando direzione vuole un % di markup fisso garantito.
    const markupBase = coeffFlags.maggiorazione ? afterRevenue : listSubtotalNoExp
    const maggiorazioneAmount = Math.round(markupBase * (maggiorazione / 100) * 100) / 100
    const subtotal = Math.round((afterRevenue + maggiorazioneAmount) * 100) / 100

    // Daily rate for display: derived from the clamped total so "€X/giorno ×
    // N giorni" always adds up to the subtotal (before markup).
    const dailyFromClamped = rentalDays > 0 ? afterRevenue / rentalDays : 0
    const markupMultiplierForDisplay = afterRevenue > 0 ? subtotal / afterRevenue : 1
    const dailyAfterCoeff = Math.round(dailyFromClamped * markupMultiplierForDisplay * 100) / 100
    const rentalTotal = Math.round(listDailyRate * rentalDays * 100) / 100

    const desiredFinal = parseFloat(form.sconto) || 0
    const sconto = desiredFinal > 0 && desiredFinal < subtotal ? Math.round((subtotal - desiredFinal) * 100) / 100 : 0
    const totalFinal = sconto > 0 ? desiredFinal : subtotal

    return {
      baseDailyRate: listDailyRate,
      maggiorazione,
      dailyAfterMarkup: dailyAfterCoeff,
      rentalTotal,
      insuranceDailyPrice,
      insuranceTotal,
      lavaggioFee,
      noCauzioneDaily,
      noCauzioneTotal,
      unlimitedKmDaily,
      unlimitedKmTotal,
      secondDriverDaily,
      secondDriverTotal,
      dr7FlexDaily,
      dr7FlexTotal,
      cauzioneVeicoliDaily,
      cauzioneVeicoliTotal,
      deliveryFee,
      pickupFee,
      experienceCost,
      experienceAfterCoeff,
      itinerarioCost,
      itinerarioKm,
      itinerarioMinuti,
      kmPackagesTotal,
      kmPackagesKm,
      listSubtotal,
      // Subtotale a cui il coefficiente si applica davvero: esclude
      // experience e location fees (consegna + ritiro) — quelli passano
      // a listino. Il riepilogo usa questo valore per mostrare lo
      // sconto effettivo del coefficiente, evitando che la riga
      // "Coefficiente combinato" simuli uno sconto sull'intero subtotale
      // (che in realtà non viene applicato sulle fee).
      listSubtotalNoExp,
      revenueCoeff,
      revenueBreakdown: revenueData?.breakdown || [],
      // Uncapped subtotal — what the admin sees as "Subtotale" in the riepilogo.
      subtotalDisplay,
      // Clamped version (used by maggiorazione / sconto / totale finale).
      afterRevenue,
      clampHit,
      clampLimitDaily: clampHit === 'max' ? maxDaily : clampHit === 'min' ? minDaily : null,
      clampLimitTotal: clampHit === 'max' ? maxTotal : clampHit === 'min' ? minTotal : null,
      maggiorazioneAmount,
      subtotal,
      sconto,
      totalFinal,
      // 2026-08-28: la spunta "Km Illimitati" VINCE sui km di categoria.
      // Prima kmIncluded guardava solo la tabella km della categoria: con
      // l'opzione selezionata il riepilogo continuava a scrivere "300 Km" e,
      // al salvataggio, km_limit finiva a 300 con unlimited_km = false —
      // quindi anche il preventivo WhatsApp partiva con i km limitati
      // mentre il cliente stava pagando gli illimitati.
      kmIncluded: form.include_unlimited_km
        ? ('unlimited' as const)
        : resolveKmIncluded(selectedVehicle?.category, rentalDays, proKm, rentalConfig),
      sforo: (configOverlay as any).sforoKm ?? (configOverlay as any).sforo_km ?? 0,
    }
  }, [form, rentalDays, revenueData, selectedVehicle, insuranceOptions, configOverlay, rentalConfig, noCauzioneResolvedDaily, proLavaggioFee, proSecondDriverDaily, proDr7FlexDaily, proUnlimitedKmDaily, proKm, editingId, coeffFlags])

  // ─── Data Loading ─────────────────────────────────────────────────────────

  // 02/09/2026 — la richiesta della lista parte al montaggio, non dopo.
  //
  // Misurato all'apertura della tab: dei ~1,5 s prima di vedere le righe,
  // 1,0 s se ne andava PRIMA che la query partisse — si aspettava che
  // `useAdminRole` avesse finito (auth/v1/user, poi `admins`) solo per sapere
  // se restringere l'elenco a `created_by = adminEmail`. Ma quel filtro
  // riguarda i soli collaboratori "preventivi-only": per tutti gli altri la
  // query e' identica a prima, e stava ferma ad aspettare una risposta che
  // non l'avrebbe cambiata.
  //
  // Ora parte subito, in parallelo al giro del ruolo. Quando il ruolo arriva:
  //  - utente normale  -> si usa il risultato gia' pronto;
  //  - collaboratore   -> quel risultato si BUTTA e si rifa' la query
  //                       filtrata. Non viene mai disegnato: `setPreventivi`
  //                       avviene solo nel ramo giusto, quindi il bug del
  //                       20/05 (il collaboratore vedeva tutti i preventivi)
  //                       non puo' tornare.
  // Sulla RLS non cambia niente: la policy su `preventivi` e' gia'
  // `authenticated`, il filtro e' una scelta di prodotto, non un permesso.
  const prefetchRef = useRef<Promise<{ righe: Preventivo[]; totale: number }> | null>(null)
  useEffect(() => {
    setLoading(true)
    // Prima pagina, nessun filtro: e' quello che si vede aprendo la tab.
    prefetchRef.current = queryPreventivi({
      soloDi: null, stato: 'all', giorno: '', da: '', a: '', cerca: '',
      ordine: 'created_at', verso: 'desc', pagina: 1,
    })
    // il prefetch non deve morire non gestito se il ramo che lo consuma
    // decide di buttarlo via
    prefetchRef.current.catch(() => {})
    loadVehicles()
    loadNoCauzioneRequests()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // Il ruolo decide COSA si mostra: finche' non e' risolto non si disegna
  // niente. Per i collaboratori `hasPermission` e' ottimisticamente true, e
  // partire da li' voleva dire mostrare TUTTI i preventivi (bug del 20/05).
  // Rigira anche a ogni cambio account / refresh del role hook.
  useEffect(() => {
    if (adminRoleLoading) return
    // 02/09/2026 — l'elenco prima, l'anagrafica dopo.
    //
    // `loadCustomers` scaricava l'anagrafica INTERA (5 MB: 88 colonne per
    // ogni cliente) insieme ai preventivi, e il browser doveva leggerla tutta
    // prima di poter disegnare qualsiasi cosa. Ma quei clienti servono solo
    // al form "Nuovo preventivo", non alla lista. Ora partono i preventivi, e
    // l'anagrafica ridotta (`fields=picker`) parte quando la lista e' gia' a
    // schermo: il form la trova pronta molto prima che qualcuno lo apra.
    loadPreventivi().finally(() => { void loadCustomers() })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [adminRoleLoading, isPreventivoOnly, adminEmail,
      statusFilter, origineFiltro, dateFilter, dateRange.from, dateRange.to, ricerca,
      sortField, sortDir, listPage])

  // I preventivi spediti e scaduti si segnano una volta all'apertura. Se
  // qualcosa e' cambiato la pagina si rilegge, senno' non si tocca niente.
  const scadutiFattiRef = useRef(false)
  useEffect(() => {
    if (adminRoleLoading || scadutiFattiRef.current) return
    scadutiFattiRef.current = true
    const soloDi = isPreventivoOnly && adminEmail ? adminEmail : null
    void segnaScaduti(soloDi).then(cambiati => { if (cambiati > 0) void loadPreventivi() })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [adminRoleLoading, isPreventivoOnly, adminEmail])

  // La ricerca aspetta 300 ms: una query per parola cercata, non una per tasto.
  useEffect(() => {
    const attesa = setTimeout(() => setRicerca(searchQuery.trim()), 300)
    return () => clearTimeout(attesa)
  }, [searchQuery])

  // Cambiare filtro, ricerca o ordinamento riporta alla prima pagina.
  useEffect(() => {
    setListPage(1)
  }, [ricerca, statusFilter, origineFiltro, dateFilter, dateRange.from, dateRange.to, sortField, sortDir])

  async function loadCustomers() {
    try {
      // Use Netlify function (service role, bypasses RLS)
      // `fields=picker`: le 17 colonne che servono a scegliere un cliente.
      // La riga intera ne ha 88 e pesava 5 MB.
      const res = await authFetch('/.netlify/functions/list-customers?fields=picker')
      if (!res.ok) {
        console.error('[PreventiviTab] list-customers failed:', res.status)
        return
      }
      const json = await res.json()
      const raw = json.customers || json.data || json || []
      const mapped = raw.map((c: any) => {
        let fullName = ''
        if (c.tipo_cliente === 'azienda') {
          fullName = c.denominazione || `${c.nome || ''} ${c.cognome || ''}`.trim() || c.email || 'Azienda'
        } else {
          fullName = `${c.nome || ''} ${c.cognome || ''}`.trim() || c.denominazione || c.email || c.telefono || 'Cliente senza nome'
        }
        return {
          id: c.id,
          full_name: fullName,
          email: c.email || null,
          phone: c.telefono || null,
          scadenza_patente: c.scadenza_patente || null,
          data_nascita: c.data_nascita || null,
          data_rilascio_patente: c.data_rilascio_patente || c.metadata?.patente?.rilascio || c.patente_data_rilascio || null,
        }
      })
      console.log(`[PreventiviTab] Loaded ${mapped.length} customers`)
      setCustomers(mapped)
    } catch (e) {
      console.error('[PreventiviTab] loadCustomers error:', e)
    }
  }

  /**
   * Il pezzo di query comune a tutte le letture della lista: business e,
   * per i collaboratori, i soli preventivi che hanno scritto loro.
   *
   * Terra e' tutto cio' che non e' di un altro business, NULL compreso:
   * `not.in` da solo scarterebbe i NULL, quindi va in OR con `is.null`.
   * E' la stessa regola di `toBusiness`, scritta in SQL.
   */
  const ALTRI_BUSINESS = 'boat_rental,heli_rental,stay_rental,car_wash,mechanical,mechanical_service'
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  function filtriBase(query: any, soloDi: string | null) {
    query = biz === 'rental'
      ? query.or(`service_type.is.null,service_type.not.in.(${ALTRI_BUSINESS})`)
      : query.eq('service_type', serviceType)
    if (soloDi) {
      query = query.eq('created_by', soloDi)
      // Niente vecchi preventivi gia' chiusi: la lista del collaboratore
      // resta sui preventivi attivi (bozza / inviato / accettato).
      query = query.not('status', 'in', '(scaduto,rifiutato)')
    }
    return query
  }

  /** I campi su cui cerca la barra di ricerca. Tutti testo. */
  const CAMPI_RICERCA = [
    'customer_name', 'customer_phone', 'vehicle_name', 'vehicle_plate',
    'vehicle_category', 'insurance_option', 'driver_tier', 'sconto_note',
    'motivo_rifiuto', 'motivo_rifiuto_note', 'status',
  ]
  /**
   * Le parole cercate diventano filtri SQL: AND fra le parole, OR fra i campi
   * (come prima in memoria). Virgole e parentesi spezzerebbero la sintassi di
   * PostgREST, quindi si tolgono.
   */
  function parole(testo: string): string[] {
    return testo.toLowerCase().replace(/[,()*%\\"']/g, ' ').split(/\s+/).filter(Boolean)
  }

  /**
   * Le condizioni OR di una parola. Oltre al testo cosi' com'e':
   *  - telefono: le sole cifre (senza +39/0039), con un jolly fra una cifra e
   *    l'altra, cosi' "3471234567" trova anche "+39 347 123 4567";
   *  - targa: lettere e cifre con un jolly fra l'una e l'altra, cosi'
   *    "ab123cd" trova anche "AB 123 CD" o "AB-123-CD".
   */
  function condizioniParola(parola: string): string[] {
    const condizioni = CAMPI_RICERCA.map(c => `${c}.ilike.*${parola}*`)
    const cifre = cifreTelefono(parola)
    if (cifre.length >= 6) {
      condizioni.push(`customer_phone.ilike.*${cifre.split('').join('*')}*`)
    }
    const compatta = compattaTesto(parola)
    if (compatta.length >= 4 && /[a-z]/.test(compatta) && /\d/.test(compatta)) {
      condizioni.push(`vehicle_plate.ilike.*${compatta.split('').join('*')}*`)
    }
    return condizioni
  }

  /** Mezzanotte di Roma, in UTC: il filtro e' su `created_at`, salvato in UTC. */
  function inizioGiornoRoma(giorno: string): string {
    return romeIsoFromParts(giorno, '00:00')
  }
  function inizioGiornoDopoRoma(giorno: string): string {
    const d = new Date(`${giorno}T12:00:00Z`)
    d.setUTCDate(d.getUTCDate() + 1)
    return romeIsoFromParts(d.toISOString().slice(0, 10), '00:00')
  }

  /**
   * La pagina di lista chiesta al server: filtri, ordinamento, dieci righe e
   * il totale che serve alla paginazione.
   *
   * Sta fuori da `loadPreventivi` perche' il prefetch al montaggio la chiama
   * prima che il ruolo sia noto: la decisione su `soloDi` arriva dopo.
   */
  interface FiltriLista {
    soloDi: string | null
    stato: string
    /** 'sito' = fatto dal cliente su dr7.app; 'gestionale' = fatto in ufficio. */
    origine?: 'tutte' | 'sito' | 'gestionale'
    giorno: string
    da: string
    a: string
    cerca: string
    ordine: 'created_at' | 'pickup_date' | 'total_final' | 'rental_days'
    verso: 'asc' | 'desc'
    pagina: number
    /** Righe per pagina. Default: quelle a schermo. */
    perPagina?: number
  }

  async function queryPreventivi(f: FiltriLista): Promise<{ righe: Preventivo[]; totale: number }> {
    let query = filtriBase(
      supabase.from('preventivi').select(COLONNE_LISTA, { count: 'exact' }),
      f.soloDi,
    )
    if (f.stato && f.stato !== 'all' && f.stato !== '__no_cauzione__') {
      query = query.eq('status', f.stato)
    }
    // Origine: i preventivi del sito hanno source 'website' / 'website_no_cauzione'.
    if (f.origine === 'sito') query = query.like('source', 'website%')
    if (f.origine === 'gestionale') query = query.or('source.is.null,source.not.like.website%')
    // Giorno esatto e periodo Da/A: entrambi su `created_at`, letto in
    // Europe/Rome. Convivono, come prima in memoria.
    if (f.giorno) {
      query = query.gte('created_at', inizioGiornoRoma(f.giorno))
                   .lt('created_at', inizioGiornoDopoRoma(f.giorno))
    }
    if (f.da) query = query.gte('created_at', inizioGiornoRoma(f.da))
    if (f.a) query = query.lt('created_at', inizioGiornoDopoRoma(f.a))
    // Ricerca multi-parola: OGNI parola deve comparire in almeno un campo.
    // Filtri ripetuti si sommano in AND, quindi una `or(...)` per parola.
    for (const parola of parole(f.cerca)) {
      query = query.or(condizioniParola(parola).join(','))
    }
    // `id` come secondo criterio: senza un ordine univoco due righe con lo
    // stesso valore possono scambiarsi fra una pagina e l'altra, e una riga
    // compare due volte mentre un'altra non compare mai.
    query = query.order(f.ordine, { ascending: f.verso === 'asc' }).order('id', { ascending: true })
    const quante = f.perPagina ?? LIST_PAGE_SIZE
    const da = (Math.max(1, f.pagina) - 1) * quante
    query = query.range(da, da + quante - 1)
    const { data, error, count } = await query
    if (error) throw error
    // Cast: con una select scritta a mano supabase-js non sa dedurre la
    // forma della riga (le colonne sono una stringa, non un literal type).
    return { righe: (data || []) as unknown as Preventivo[], totale: count ?? 0 }
  }

  /**
   * I sei riquadri in cima contano tutto il business, non la pagina: si legge
   * la sola colonna `status` di tutte le righe (~20 KB su 774 preventivi) e si
   * contano qui. Filtri di ricerca e periodo NON entrano: i riquadri sono la
   * fotografia dell'insieme, come prima.
   */
  async function caricaConteggi(soloDi: string | null) {
    const BLOCCO = 1000
    const conta: Record<string, number> = {}
    // PostgREST manda al massimo 1000 righe: senza pagine, superati i mille
    // preventivi i riquadri comincerebbero a mentire.
    for (let da = 0; da < 50_000; da += BLOCCO) {
      const { data, error } = await filtriBase(
        supabase.from('preventivi').select('status').order('id', { ascending: true }),
        soloDi,
      ).range(da, da + BLOCCO - 1)
      if (error) throw error
      const righe = (data || []) as { status: string | null }[]
      for (const r of righe) {
        const k = r.status || 'bozza'
        conta[k] = (conta[k] || 0) + 1
      }
      if (righe.length < BLOCCO) break
    }
    setConteggiStato(conta)
  }

  /** I filtri che l'utente sta guardando, nella forma che vuole la query. */
  function filtriCorrenti(): FiltriLista {
    return {
      soloDi: isPreventivoOnly && adminEmail ? adminEmail : null,
      stato: statusFilter,
      // Senza questa riga "Elimina risultati" ed "Esporta" avrebbero preso
      // anche i preventivi che il filtro origine sta nascondendo.
      origine: origineFiltro,
      giorno: dateFilter,
      da: dateRange.from,
      a: dateRange.to,
      cerca: ricerca,
      ordine: sortField,
      verso: sortDir,
      pagina: 1,
    }
  }

  /**
   * TUTTE le righe che i filtri stanno selezionando, non solo la pagina.
   * Serve a due bottoni soli — "Elimina risultati" ed "Esporta" — e si paga
   * quando si clicca, non quando si apre la tab. Si pagina perche' PostgREST
   * manda al massimo 1000 righe per volta.
   */
  async function queryTuttiFiltrati(): Promise<Preventivo[]> {
    const base = filtriCorrenti()
    const BLOCCO = 1000
    const tutte: Preventivo[] = []
    for (let pagina = 1; pagina <= 50; pagina++) {
      const { righe } = await queryPreventivi({ ...base, pagina, perPagina: BLOCCO })
      tutte.push(...righe)
      if (righe.length < BLOCCO) break
    }
    return tutte
  }

  /**
   * I preventivi spediti e scaduti diventano `scaduto`. Prima lo faceva la
   * lista, riga per riga, su quello che aveva in memoria: con le pagine
   * vedrebbe solo dieci righe. Ora e' una UPDATE sola, sul business, e vale
   * per tutto l'archivio.
   */
  async function segnaScaduti(soloDi: string | null): Promise<number> {
    let q = filtriBase(
      supabase.from('preventivi').update({ status: 'scaduto' }),
      soloDi,
    )
    q = q.eq('status', 'inviato').lt('expires_at', new Date().toISOString())
    const { data, error } = await q.select('id')
    if (error) {
      console.error('[PreventiviTab] scaduti non aggiornati:', error)
      return 0
    }
    return (data || []).length
  }

  /**
   * Ogni caricamento ha un numero: se nel frattempo si e' cambiata pagina,
   * ricerca o filtro, la risposta vecchia che arriva dopo viene buttata.
   */
  const richiestaRef = useRef(0)

  async function loadPreventivi() {
    const mia = ++richiestaRef.current
    setLoading(true)
    try {
      const soloDi = isPreventivoOnly && adminEmail ? adminEmail : null
      const f: FiltriLista = {
        soloDi,
        stato: statusFilter,
        origine: origineFiltro,
        giorno: dateFilter,
        da: dateRange.from,
        a: dateRange.to,
        cerca: ricerca,
        ordine: sortField,
        verso: sortDir,
        pagina: listPage,
      }
      // Il prefetch partito al montaggio vale solo per la prima pagina senza
      // filtri: per un collaboratore, o se si e' gia' cercato qualcosa, si
      // rifa' la query e quello si butta.
      const usaPrefetch = !soloDi && prefetchRef.current
        && f.stato === 'all' && !f.giorno && !f.da && !f.a && !f.cerca
        && f.ordine === 'created_at' && f.verso === 'desc' && f.pagina === 1
      const pronto = usaPrefetch ? prefetchRef.current : null
      prefetchRef.current = null
      const { righe, totale } = pronto ? await pronto : await queryPreventivi(f)
      if (mia !== richiestaRef.current) return
      setPreventivi(righe)
      setTotalePreventivi(totale)
      // I riquadri in cima non dipendono dai filtri, ma dopo ogni scrittura
      // devono essere giusti: 20 KB, si rileggono insieme alla pagina.
      void caricaConteggi(soloDi).catch(() => {})
    } catch (error) {
      if (mia !== richiestaRef.current) return
      console.error('Failed to load preventivi:', error)
      toast.error('Errore caricamento preventivi')
    } finally {
      if (mia === richiestaRef.current) setLoading(false)
    }
  }

  /**
   * Rilegge le colonne pesanti di UN preventivo e le rimette nella cache di
   * stato (02/09/2026 — velocita').
   *
   * La lista non scarica `pricing_trace` ed `extras_detail`: sono il 52% del
   * payload e servono solo quando si apre un preventivo. Le tre porte che le
   * usano — Modifica, Accetta, messaggio WhatsApp — passano tutte da qui.
   *
   * Torna la riga completa, oppure `null` se la lettura fallisce: in quel caso
   * il chiamante NON deve proseguire, perche' senza `extras_detail` il form si
   * riempirebbe con gli extra spenti (residenza, lavaggio, km illimitati...)
   * e salvarlo cancellerebbe le scelte del cliente.
   */
  async function assicuraDettaglio(p: Preventivo): Promise<Preventivo | null> {
    if (p.pricing_trace !== undefined && p.extras_detail !== undefined) return p
    try {
      const { data, error } = await supabase
        .from('preventivi')
        .select(COLONNE_DETTAGLIO)
        .eq('id', p.id)
        .single()
      if (error) throw error
      const completo: Preventivo = {
        ...p,
        pricing_trace: (data?.pricing_trace ?? null) as Record<string, unknown> | null,
        extras_detail: (data?.extras_detail ?? null) as Record<string, unknown> | null,
      }
      // In cache: `confirmAccept` e il pannello "Richiesta dal cliente"
      // rileggono il preventivo da `preventivi`, non da qui.
      setPreventivi(prev => prev.map(x => (x.id === completo.id ? completo : x)))
      return completo
    } catch (err) {
      console.error('[PreventiviTab] dettaglio preventivo non caricato:', err)
      toast.error('Impossibile caricare il dettaglio del preventivo. Riprova.')
      return null
    }
  }

  async function loadNoCauzioneRequests() {
    // Su Mare/Aria/Soggiorni la sezione non esiste: nessuna query.
    if (isAltroBusiness) { setNoCauzioneRequests([]); return }
    setNoCauzioneLoading(true)
    try {
      const { data } = await supabase
        .from('bookings')
        .select('*')
        .contains('booking_details', { no_cauzione_request: true })
        .order('created_at', { ascending: false })
      setNoCauzioneRequests(data || [])
    } catch (err) {
      console.error('Failed to load no cauzione requests:', err)
    } finally {
      setNoCauzioneLoading(false)
    }
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  async function handleApproveNoCauzione(booking: any) {
    setProcessingId(booking.id)
    try {
      const custName = booking.customer_name || booking.booking_details?.customer?.fullName || 'Cliente'
      const custEmail = booking.customer_email || booking.booking_details?.customer?.email || ''
      const custPhone = booking.customer_phone || booking.booking_details?.customer?.phone || ''
      const bookingRef = booking.id.substring(0, 8).toUpperCase()
      const totalEur = booking.price_total / 100

      const linkRes = await fetch('/.netlify/functions/nexi-pay-by-link', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          bookingId: booking.id, amount: totalEur, customerEmail: custEmail, customerName: custName,
          description: `Prenotazione #${bookingRef} - ${booking.vehicle_name || 'Veicolo'}`,
          expirationHours: 24, paymentPurpose: 'booking',
        })
      })
      const linkData = await linkRes.json()
      if (!linkRes.ok || !linkData.paymentUrl) { toast.error('Errore generazione link: ' + (linkData.error || 'Riprova')); return }

      await supabase.from('bookings').update({
        // payment_link_expires_at: senza, l'annullamento automatico contava
        // un'ora dalla richiesta e chiudeva la prenotazione appena approvata.
        booking_details: { ...booking.booking_details, no_cauzione_status: 'approved', nexi_payment_link: linkData.paymentUrl, nexi_order_id: linkData.orderId, no_cauzione_approved_at: new Date().toISOString(), payment_link_expires_at: new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString() },
        payment_status: 'pending',
      }).eq('id', booking.id)

      if (custPhone) {
        const pickupIso = booking.pickup_date || booking.booking_details?.pickup_date || ''
        const dropoffIso = booking.dropoff_date || booking.booking_details?.dropoff_date || ''
        const fmtDate = (iso: string) => {
          if (!iso) return ''
          try {
            return new Date(iso).toLocaleString('it-IT', { timeZone: 'Europe/Rome', day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' })
          } catch { return iso }
        }
        const rentalPeriod = pickupIso && dropoffIso ? `${fmtDate(pickupIso)} - ${fmtDate(dropoffIso)}` : ''
        const resp = await fetch('/.netlify/functions/send-whatsapp-notification', {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            customPhone: custPhone,
            // BUG FIX 2026-05-13: legacy key + service_type → resolver via handled_events.
            templateKey: 'no_cauzione_approved',
            booking: { service_type: 'rental' },
            templateVars: {
              '{customer_name}': custName.split(' ')[0],
              '{vehicle_name}': booking.vehicle_name || 'Veicolo',
              '{rental_period}': rentalPeriod,
              '{link}': linkData.paymentUrl,
              '{total}': `€${totalEur.toFixed(2)}`,
            },
          })
        })
        const respJson = await resp.json().catch(() => ({}))
        if (respJson?.skipped) {
          toast.error('Template per "no_cauzione_approved" non configurato in Messaggi di Sistema Pro')
        }
      }
      toast.success('Approvata! Link di pagamento inviato.')
      await loadNoCauzioneRequests()
    } catch (err: any) { toast.error('Errore: ' + (err.message || 'Riprova')) }
    finally { setProcessingId(null) }
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  async function handleRejectNoCauzione(booking: any) {
    setProcessingId(booking.id)
    try {
      const custName = booking.customer_name || booking.booking_details?.customer?.fullName || 'Cliente'
      const custPhone = booking.customer_phone || booking.booking_details?.customer?.phone || ''
      const CHARSET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'
      let code = 'DR7-5%-'
      for (let i = 0; i < 4; i++) code += CHARSET[Math.floor(Math.random() * CHARSET.length)]

      await supabase.from('discount_codes').insert({
        code, scope: 'noleggio', value_type: 'percentage', value_amount: 5,
        valid_from: new Date().toISOString(), valid_until: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString(),
        single_use: true, status: 'active',
        notes: `Rifiuto no cauzione - ${custName} - Booking ${booking.id.substring(0, 8)}`,
      })

      await supabase.from('bookings').update({
        status: 'cancelled',
        booking_details: { ...booking.booking_details, no_cauzione_status: 'rejected', rejection_discount_code: code },
      }).eq('id', booking.id)

      logAdminAction('cancel_booking', 'booking', booking.id, {
        ...buildBookingContext(booking),
        reason: 'Rifiuto No Cauzione',
        discount_code: code,
      })

      if (custPhone) {
        const resp = await fetch('/.netlify/functions/send-whatsapp-notification', {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            customPhone: custPhone,
            // BUG FIX 2026-05-13: legacy key + service_type → resolver via handled_events.
            templateKey: 'no_cauzione_rejected',
            booking: { service_type: 'rental' },
            templateVars: {
              '{customer_name}': custName.split(' ')[0],
              '{vehicle_name}': booking.vehicle_name || 'Veicolo',
              '{reason}': `Codice sconto 5%: ${code}`,
            },
          })
        })
        const respJson = await resp.json().catch(() => ({}))
        if (respJson?.skipped) {
          toast.error('Template per "no_cauzione_rejected" non configurato in Messaggi di Sistema Pro')
        }
      }
      toast.success(`Rifiutata. Codice sconto ${code} inviato.`)
      await loadNoCauzioneRequests()
    } catch (err: any) { toast.error('Errore: ' + (err.message || 'Riprova')) }
    finally { setProcessingId(null) }
  }

  async function loadVehicles() {
    // Load ALL vehicles (including unavailable) — preventivo is a quote, not a booking.
    // 2026-08-24: su Mare/Aria/Soggiorni i mezzi sono quelli del catalogo del
    // business (barche, elicotteri, alloggi), normalizzati nella stessa forma
    // della flotta cosi' il resto del form non cambia. `daily_rate` in
    // CENTESIMI, come su `vehicles`.
    if (isAltroBusiness) {
      const { data } = await supabase
        .from('noleggio_catalog')
        .select('id, name, price_per_day, capacity, image_url, is_active')
        .eq('service_type', serviceType)
        .order('sort_order', { ascending: true })
        .order('name', { ascending: true })
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const mapped = ((data || []) as any[])
        .filter(c => c.is_active !== false)
        .map(c => ({
          id: c.id,
          display_name: c.name,
          plate: null,
          category: null,
          status: 'available',
          daily_rate: Number(c.price_per_day) || 0,
          metadata: c.image_url ? { image: c.image_url } : null,
        }))
      setVehicles(mapped)
      return
    }
    const { data } = await supabase
      .from('vehicles')
      .select('*')
      .neq('status', 'retired')
      .order('display_name')
    setVehicles(data || [])
  }

  // Snapshot del preventivo allegato all'email OTP a direzione: cosi' la
  // direzione vede chi/cosa/quando/quanto prima di autorizzare. Usato per
  // tutte le modal OTP del preventivo (No Cauzione, slot, fuori orario).
  const otpDetails = useMemo<Array<{ label: string; value: string }>>(() => {
    const cust = customers.find((c: any) => c.id === selectedCustomerId)
    const fmtDate = (d: string, t: string) => {
      if (!d) return ''
      const [y, mo, da] = d.split('-')
      return y && mo && da ? `${da}/${mo}/${y} ${t || ''}`.trim() : `${d} ${t || ''}`.trim()
    }
    const tierLabel = form.driver_tier === 'TIER_1' ? 'Fascia B' : form.driver_tier === 'TIER_2' ? 'Fascia A' : ''
    const clienteValue = cust?.full_name || ''

    // Costruiamo righe solo con valore non vuoto — labels in italiano.
    const push = (label: string, value: string | number | null | undefined) => {
      if (value == null) return
      const s = String(value).trim()
      if (!s) return
      rows.push({ label, value: s })
    }
    const rows: Array<{ label: string; value: string }> = []
    push('Operazione', editingId ? 'Modifica preventivo' : 'Nuovo preventivo')
    if (editingId) push('Preventivo', String(editingId).slice(0, 8))
    push('Cliente', clienteValue)
    push('Telefono', cust?.phone)
    push('Veicolo', selectedVehicle ? `${selectedVehicle.display_name}${selectedVehicle.plate ? ` (${selectedVehicle.plate})` : ''}` : '')
    push('Ritiro', fmtDate(form.pickup_date, form.pickup_time))
    push('Riconsegna', fmtDate(form.return_date, form.return_time))
    push('Giorni', rentalDays > 0 ? rentalDays : null)

    // Fascia cliente — solo se il gate No Cauzione e' tra quelli scattati.
    if (combinedOtpTripped.includes('no_cauzione')) {
      push('Fascia cliente', tierLabel)
      push('Residente Sardegna', form.residente_sardegna ? 'Sì' : 'No')
      push('No Cauzione', form.include_no_cauzione ? 'Sì' : 'No')
    }

    // Importo preventivo se calcolato.
    if (pricing.totalFinal > 0) push('Importo preventivo', formatEur(pricing.totalFinal))

    // Motivazioni esplicite, una riga per gate scattato. Il valore include
    // il dettaglio reale (slot in conflitto, finestra fuori orario, ecc.)
    // così la direzione vede ESATTAMENTE cosa sta autorizzando.
    combinedOtpTripped.forEach((code, i) => {
      const msg = combinedOtpMotivazioni[i] || ''
      if (code === 'out_of_hours') push('Motivo orario', msg)
      else if (code === 'slot') push('Motivo slot', msg)
      else if (code === 'no_cauzione') push('Motivo cauzione', msg)
    })

    return rows
  }, [customers, selectedCustomerId, selectedVehicle, form, editingId, rentalDays, pricing.totalFinal, combinedOtpMotivazioni, combinedOtpTripped])

  // ─── Resume Save after OTP approval ─────────────────────────────────────
  // When an OTP gate trips during Salva, pendingSaveRef is set and the
  // matching modal is shown. Approving the OTP updates the corresponding
  // override id state; this effect notices the new id and resumes the save
  // automatically with the same `send` flag the operator originally used.
  useEffect(() => {
    if (!pendingSaveRef.current) return
    if (combinedOtpOpen) return
    const { send } = pendingSaveRef.current
    pendingSaveRef.current = null
    handleSave(send)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [outOfHoursOverrideId, noCauzioneOverrideId, slotOverrideId])

  // ─── Save Preventivo ───────────────────────────────────────────────────────

  async function handleSave(sendAfterSave: boolean = false) {
    if (!form.vehicle_id || !form.pickup_date || !form.return_date) {
      toast.error(`Seleziona ${assetLabels.asset.toLowerCase()} e date`)
      return
    }
    if (rentalDays < 1) {
      toast.error('Date non valide')
      return
    }
    if (sendAfterSave) {
      const cust = customers.find((c: any) => c.id === selectedCustomerId)
      if (!cust?.phone) {
        toast.error('Seleziona un cliente con numero di telefono')
        return
      }
    }

    // OTP gates — fire ONLY at Salva. Tutte e tre le condizioni vengono
    // valutate insieme; se più di una scatta apriamo UNA sola modal
    // combinata con TUTTE le motivazioni, così la direzione riceve UNA
    // email che elenca tutti i motivi reali della richiesta.
    const motivazioni: string[] = []
    const trippedCodes: TrippedCode[] = []

    // 1) Out-of-office hours on pickup or return.
    if (!outOfHoursOverrideId) {
      const pickupExc = describeException(form.pickup_date, form.pickup_time, 'pickup')
      const returnExc = describeException(form.return_date, form.return_time, 'return')
      if (pickupExc || returnExc) {
        const parts: string[] = []
        if (pickupExc) parts.push(`Ritiro: ${pickupExc}`)
        if (returnExc) parts.push(`Riconsegna: ${returnExc}`)
        motivazioni.push(`Fuori orario standard — ${parts.join(' · ')}`)
        trippedCodes.push('out_of_hours')
      }
    }

    // 2) No Cauzione for Fascia B requires direzione OTP (unless the
    //    operator is Valerio himself).
    if (form.include_no_cauzione && isFasciaB && !isValerio && !noCauzioneOverrideId) {
      motivazioni.push(`No Cauzione richiesta per cliente Fascia B (residente: ${form.residente_sardegna ? 'sì' : 'no'})`)
      trippedCodes.push('no_cauzione')
    }

    // 3) Availability guard: a preventivo reserves the slot just like a booking.
    // Blocks same-car 75-min buffer AND the 15-min cross-vehicle handover gap.
    // If blocked, the admin can override via a director OTP.
    let slotConflictReason: string | null = null
    if (selectedVehicle && !slotOverrideId) {
      const windowStart = romeDateFromParts(form.pickup_date)
      const windowEnd = romeDateFromParts(form.return_date, '23:59', 59)
      windowStart.setDate(windowStart.getDate() - 1)
      windowEnd.setDate(windowEnd.getDate() + 1)
      const { data: windowBookings } = await supabase
        .from('bookings')
        .select('id,vehicle_id,vehicle_plate,vehicle_name,customer_name,pickup_date,dropoff_date,status,service_type,payment_method,payment_status')
        .lt('pickup_date', windowEnd.toISOString())
        .gt('dropoff_date', windowStart.toISOString())
      const availVehicle: AvailabilityVehicle = {
        id: selectedVehicle.id,
        display_name: selectedVehicle.display_name,
        plate: selectedVehicle.plate,
        status: (selectedVehicle.status === 'available' || selectedVehicle.status === 'rented' || selectedVehicle.status === 'maintenance' || selectedVehicle.status === 'retired')
          ? selectedVehicle.status
          : 'available',
        daily_rate: selectedVehicle.daily_rate,
        category: (selectedVehicle.category as AvailabilityVehicle['category']) || undefined,
        metadata: selectedVehicle.metadata,
        created_at: '',
        updated_at: '',
      }
      const result = isVehicleAvailable(
        availVehicle,
        form.pickup_date,
        form.return_date,
        form.pickup_time,
        form.return_time,
        (windowBookings || []) as AvailabilityBooking[],
      )
      if (!result.available) {
        // Stesso conflitto gia' accettato alla scelta del mezzo: niente secondo popup.
        const dettaglioSlot = result.reason || 'Slot non disponibile'
        if (slotAvvisoAccettatoRef.current !== dettaglioSlot && !(await confermaSlotOccupato(dettaglioSlot))) return
        slotConflictReason = result.reason || 'Slot non disponibile'
        motivazioni.push(`Slot non disponibile — ${slotConflictReason}`)
        trippedCodes.push('slot')
      }
    }

    // 2026-05-27: per-operator bypass. Se l'operatore loggato ha il tag
    // role:bypass-otp (toggle "OTP DISABILITATO" in OperatoriTab), saltiamo
    // TUTTI i gate qui — niente modal, niente email a direzione, override
    // ids sintetici settati cosi' il save procede subito. Stessa semantica
    // del bypass globale di useLimitationOverride, ma applicato al custom
    // OTP flow di PreventiviTab (che non passa per requestOverride).
    const operatorBypassesOtp = permissions.includes('role:bypass-otp')
    // 2026-05-27 DIAGNOSTIC: log ogni decisione del save per debug.
    // Da rimuovere dopo verifica direzione.
    /* eslint-disable no-console */
    const pickupExcCheck = describeException(form.pickup_date, form.pickup_time, 'pickup')
    const returnExcCheck = describeException(form.return_date, form.return_time, 'return')
    console.log('[OTP] adminEmail =', adminEmail)
    console.log('[OTP] permissions =', JSON.stringify(permissions))
    console.log('[OTP] operatorBypassesOtp =', operatorBypassesOtp)
    console.log('[OTP] isValerio =', isValerio)
    console.log('[OTP] pickup =', form.pickup_date, form.pickup_time, '→ describeException =', pickupExcCheck)
    console.log('[OTP] return =', form.return_date, form.return_time, '→ describeException =', returnExcCheck)
    console.log('[OTP] outOfHoursOverrideId =', JSON.stringify(outOfHoursOverrideId))
    console.log('[OTP] noCauzioneOverrideId =', JSON.stringify(noCauzioneOverrideId))
    console.log('[OTP] slotOverrideId =', JSON.stringify(slotOverrideId))
    console.log('[OTP] trippedCodes BEFORE filter =', JSON.stringify(trippedCodes))
    console.log('[OTP] motivazioni BEFORE filter =', JSON.stringify(motivazioni))
    console.log('[OTP] isOtpRequired(out_of_office_hours) =', isOtpRequired('out_of_office_hours'))
    /* eslint-enable no-console */

    // Filtro per Gestione OTP: se un codice è disattivato in
    // system_otp_overrides (is_required=false) lo bypassiamo SILENZIOSAMENTE
    // qui — niente modal, niente email a direzione, override id sintetico
    // assegnato così il save procede subito. Disattivare un OTP nel tab
    // Gestione OTP deve realmente disattivarlo per i preventivi.
    const TRIP_CODE_TO_DB: Record<TrippedCode, string> = {
      out_of_hours: 'out_of_office_hours',
      no_cauzione: 'tier1_no_cauzione',
      slot: 'slot_unavailable',
    }
    const filteredMotivazioni: string[] = []
    const filteredTripped: TrippedCode[] = []
    trippedCodes.forEach((code, i) => {
      const dbCode = TRIP_CODE_TO_DB[code]
      // Bypass per-operatore: salta sempre (no modal) se il toggle e' OFF
      // (= tag role:bypass-otp presente) per questo admin.
      if (operatorBypassesOtp) {
        const bypassId = `bypass_role_${dbCode}_${Date.now()}_${i}`
        if (code === 'out_of_hours') setOutOfHoursOverrideId(bypassId)
        if (code === 'no_cauzione') setNoCauzioneOverrideId(bypassId)
        if (code === 'slot') {
          setSlotOverrideId(bypassId)
          setSlotUnavailableWarning('')
        }
        return
      }
      if (!isOtpRequired(dbCode)) {
        // Auto-bypass: marca l'override id locale e non includere nel modal
        const bypassId = `bypass_${dbCode}_${Date.now()}_${i}`
        if (code === 'out_of_hours') setOutOfHoursOverrideId(bypassId)
        if (code === 'no_cauzione') setNoCauzioneOverrideId(bypassId)
        if (code === 'slot') {
          setSlotOverrideId(bypassId)
          setSlotUnavailableWarning('')
        }
        return
      }
      filteredMotivazioni.push(motivazioni[i])
      filteredTripped.push(code)
    })

    // Se almeno UN gate richiede ancora OTP apriamo la modal combinata con
    // tutte le motivazioni rimaste. La direzione riceve UNA sola email con
    // l'elenco completo. I gate disattivati (filtrati sopra) vengono
    // bypassati senza coinvolgere la direzione.
    if (filteredMotivazioni.length > 0) {
      setCombinedOtpMotivazioni(filteredMotivazioni)
      setCombinedOtpTripped(filteredTripped)
      pendingSaveRef.current = { send: sendAfterSave }
      setCombinedOtpOpen(true)
      return
    }

    // Tutti i gate sono OK (verificati o bypassati): se abbiamo settato un
    // override id sintetico tramite bypass dobbiamo lasciare React fare il
    // commit dello stato, poi il resume effect ri-esegue handleSave. Questo
    // path scatta solo quando NON abbiamo aperto la modal.
    if (trippedCodes.length > 0) {
      pendingSaveRef.current = { send: sendAfterSave }
      return
    }

    // All gates cleared — clear any pending save marker and persist.
    pendingSaveRef.current = null
    setSaving(true)
    try {
      const pickup = romeIsoFromParts(form.pickup_date, form.pickup_time)
      const dropoff = romeIsoFromParts(form.return_date, form.return_time)

      // 2026-05-20: km_limit deve riflettere il VERO totale visibile
      // nel recap (base + pacchetti). Prima il campo non veniva mai
      // scritto da PreventiviTab → restava il valore inseirto da
      // create-website-preventivo o da save precedente, spesso sbagliato
      // (es. customer cambia date o categoria veicolo dopo aver salvato).
      // Calcolo qui = stesso visibile in UI (riga "Totale KM" del recap).
      const computedKmLimit = pricing.kmIncluded === 'unlimited'
        ? 9999
        : (Number(pricing.kmIncluded) || 0) + (pricing.kmPackagesKm ?? 0)

      const record = {
        // 2026-08-24: `preventivi.vehicle_id` riferisce `vehicles` (flotta
        // auto). Su Mare/Aria/Soggiorni il mezzo viene da `noleggio_catalog`:
        // la colonna resta NULL e l'id vive in extras_detail.asset_id.
        vehicle_id: isAltroBusiness ? null : form.vehicle_id,
        // Business del preventivo: senza, un preventivo del Mare comparirebbe
        // nell'elenco del Noleggio Terra.
        service_type: biz,
        vehicle_name: selectedVehicle?.display_name || '',
        vehicle_plate: selectedVehicle?.plate || null,
        vehicle_category: selectedVehicle?.category || null,
        vehicle_model_year: form.model_year ? parseInt(form.model_year) : null,
        vehicle_cv: form.cv ? parseInt(form.cv) : null,
        vehicle_0_100: form.acceleration_0_100 ? parseFloat(form.acceleration_0_100) : null,
        pickup_date: pickup,
        dropoff_date: dropoff,
        rental_days: rentalDays,
        km_limit: computedKmLimit,
        unlimited_km: pricing.kmIncluded === 'unlimited',
        base_daily_rate: pricing.baseDailyRate,
        maggiorazione_pct: pricing.maggiorazione,
        daily_rate_after_markup: pricing.dailyAfterMarkup,
        insurance_option: form.insurance_option || null,
        insurance_daily_price: pricing.insuranceDailyPrice,
        insurance_total: pricing.insuranceTotal,
        lavaggio_fee: pricing.lavaggioFee,
        no_cauzione_daily: pricing.noCauzioneDaily,
        no_cauzione_total: pricing.noCauzioneTotal,
        unlimited_km_daily: pricing.unlimitedKmDaily,
        unlimited_km_total: pricing.unlimitedKmTotal,
        second_driver_daily: pricing.secondDriverDaily,
        second_driver_total: pricing.secondDriverTotal,
        subtotal: pricing.subtotal,
        sconto: pricing.sconto,
        sconto_note: form.sconto_note || null,
        total_final: pricing.totalFinal,
        // 2026-07-18: Reparto Cauzione — importo (raw €) scelto dalle opzioni
        // Centralina Pro. Slitta automaticamente in prenotazione alla conversione.
        deposit_amount: selectedDepositAmount,
        driver_tier: form.driver_tier,
        pricing_trace: revenueData || null,
        extras_detail: {
          // Mezzo del catalogo (Mare/Aria/Soggiorni): unico posto dove
          // l'id sopravvive, visto che vehicle_id resta NULL.
          asset_id: isAltroBusiness ? (form.vehicle_id || null) : null,
          residente_sardegna: form.residente_sardegna,
          // Prezzo/franchigie Kasko concordati per questo preventivo: se
          // l'opzione e' cambiata dopo, l'accordo non vale piu'.
          kasko_una_volta: modificaAttiva(form.insurance_option, form.kasko_una_volta)
            ? form.kasko_una_volta
            : null,
          include_lavaggio: form.include_lavaggio,
          include_no_cauzione: form.include_no_cauzione,
          include_unlimited_km: form.include_unlimited_km,
          include_second_driver: form.include_second_driver,
          include_dr7_flex: form.include_dr7_flex,
          dr7_flex_daily: pricing.dr7FlexDaily,
          dr7_flex_total: pricing.dr7FlexTotal,
          include_cauzione_veicoli: form.include_cauzione_veicoli,
          cauzione_veicoli_daily: pricing.cauzioneVeicoliDaily,
          cauzione_veicoli_total: pricing.cauzioneVeicoliTotal,
          // 2026-07-18: opzione cauzione scelta (per re-load esatto del preventivo).
          deposit_option_id: form.deposit_option_id || null,
          deposit_option_label: selectedDepositOption?.label || null,
          deposit_amount: selectedDepositAmount,
          delivery_fee: pricing.deliveryFee,
          pickup_fee: pricing.pickupFee,
          pickup_location: form.pickup_location,
          dropoff_location: form.dropoff_location,
          delivery_address: form.delivery_address,
          pickup_address: form.pickup_address,
          delivery_km: form.delivery_km,
          pickup_km: form.pickup_km,
          delivery_tariffa: eCostoCalcolato(form.delivery_fee, form.delivery_km, form.delivery_tariffa) ? form.delivery_tariffa : null,
          pickup_tariffa: eCostoCalcolato(form.pickup_fee, form.pickup_km, form.pickup_tariffa) ? form.pickup_tariffa : null,
          experience_services: form.experience_services,
          experience_km_quotes: form.experience_km_quotes,
          // 2026-05-16: pacchetti KM cumulativi (multi-select). Persistiti
          // sul preventivo cosi' al RE-LOAD vediamo lo stesso stato + al
          // SEND WhatsApp/email il template {km_package} li elenca.
          km_packages: form.km_packages,
          km_packages_total: pricing.kmPackagesTotal,
          experience_cost: pricing.experienceCost,
          // Itinerario completo (tappe con coordinate, tratte, km, minuti,
          // tariffa e costo): serve al re-load esatto del preventivo e a
          // ricostruire il percorso in conversione a prenotazione.
          itinerario: form.itinerario,
          itinerario_km: pricing.itinerarioKm,
          itinerario_minuti: pricing.itinerarioMinuti,
          itinerario_cost: pricing.itinerarioCost,
        },
        status: 'bozza',
        created_by: adminEmail || (await supabase.auth.getUser()).data.user?.email || null,
      }

      console.log('[PreventiviTab] Saving preventivo with created_by:', record.created_by, 'editing:', editingId)

      const salva = async (body: Record<string, unknown>) => {
        if (editingId) {
          // Update existing preventivo (don't overwrite created_by/status)
          const { created_by: _cb, status: _st, ...updateRecord } = body as Record<string, unknown>
          void _cb; void _st
          return await supabase
            .from('preventivi')
            .update({ ...updateRecord, updated_at: new Date().toISOString() })
            .eq('id', editingId)
            .select()
            .single()
        }
        return await supabase.from('preventivi').insert([body]).select().single()
      }
      let { data, error } = await salva(record)
      // La colonna `service_type` arriva con la migration 20260824. Finche' il
      // database e' indietro NON si blocca il salvataggio: si salva senza e si
      // avvisa. ([[feedback_migrazione_manuale_serve_fallback]])
      if (error && /service_type/i.test(error.message || '')) {
        const { service_type: _st2, ...senzaBusiness } = record
        void _st2
        const retry = await salva(senzaBusiness)
        data = retry.data; error = retry.error
        if (!error && isAltroBusiness) {
          toast('Salvato, ma i preventivi non sono ancora separati per business: esegui la migration 20260824_preventivi_service_type.sql', { icon: '!', duration: 9000 })
        }
      }

      if (error) throw error
      toast.success(editingId ? 'Preventivo aggiornato!' : 'Preventivo salvato!')

      // Audit log
      const logDetails = {
        number: data?.id ? data.id.substring(0, 8) : null,
        customer: data?.customer_name || customers.find((c: any) => c.id === selectedCustomerId)?.full_name || null,
        phone: data?.customer_phone || customers.find((c: any) => c.id === selectedCustomerId)?.phone || null,
        vehicle: data?.vehicle_name || null,
        plate: data?.vehicle_plate || null,
        pickup_date: data?.pickup_date || null,
        dropoff_date: data?.dropoff_date || null,
        total: data?.total_final || null,
        rental_days: data?.rental_days || null,
      }
      logAdminAction(
        editingId ? 'preventivo_updated' : 'preventivo_created',
        'preventivo',
        data?.id || editingId || undefined,
        logDetails,
      )

      if (editingId) {
        setPreventivi(prev => prev.map(p => p.id === editingId ? data : p))
      } else {
        setPreventivi(prev => [data, ...prev])
      }
      const wasEditing = !!editingId
      setView('list')
      setEditingId(null)
      resetForm()

      // Send WhatsApp after save OR update — whenever the admin clicked the
      // "...e invia" CTA and the selected customer has a phone. Previously
      // this only fired on create; the edit flow silently skipped the send.
      void wasEditing // kept for readability / future diverging logic
      if (sendAfterSave && data) {
        const cust = customers.find((c: any) => c.id === selectedCustomerId)
        if (cust?.phone) {
          await handleSendWhatsApp(data, cust.phone)
        }
      }
    } catch (error: unknown) {
      console.error('Failed to save preventivo:', error)
      toast.error('Errore salvataggio preventivo')
    } finally {
      setSaving(false)
    }
  }

  async function handleEdit(pRiga: Preventivo) {
    // `extras_detail` non arriva con la lista: senza, ogni extra risulterebbe
    // spento e il primo salvataggio li cancellerebbe. Vedi assicuraDettaglio().
    const p = await assicuraDettaglio(pRiga)
    if (!p) return
    // Extract time from ISO dates (in Europe/Rome)
    const pickupDate = new Date(p.pickup_date)
    const dropoffDate = new Date(p.dropoff_date)
    const pickupDateStr = pickupDate.toLocaleDateString('en-CA', { timeZone: 'Europe/Rome' })
    const pickupTimeStr = pickupDate.toLocaleTimeString('it-IT', { hour: '2-digit', minute: '2-digit', hour12: false, timeZone: 'Europe/Rome' })
    const returnDateStr = dropoffDate.toLocaleDateString('en-CA', { timeZone: 'Europe/Rome' })
    const returnTimeStr = dropoffDate.toLocaleTimeString('it-IT', { hour: '2-digit', minute: '2-digit', hour12: false, timeZone: 'Europe/Rome' })

    const extras = (p.extras_detail || {}) as Record<string, any>

    setForm({
      vehicle_id: p.vehicle_id || '',
      pickup_date: pickupDateStr,
      pickup_time: pickupTimeStr,
      return_date: returnDateStr,
      return_time: returnTimeStr,
      driver_tier: (p.driver_tier as DriverTier) || 'TIER_2',
      residente_sardegna: extras.residente_sardegna !== undefined ? !!extras.residente_sardegna : true,
      maggiorazione_pct: String(p.maggiorazione_pct || 0),
      insurance_option: p.insurance_option || '',
      kasko_una_volta: leggiKaskoUnaVolta((p.extras_detail as Record<string, unknown> | null)?.kasko_una_volta),
      include_lavaggio: !!extras.include_lavaggio || p.lavaggio_fee > 0,
      include_no_cauzione: !!extras.include_no_cauzione || p.no_cauzione_total > 0,
      include_unlimited_km: !!extras.include_unlimited_km || p.unlimited_km_total > 0,
      include_second_driver: !!extras.include_second_driver || p.second_driver_total > 0,
      include_dr7_flex: !!extras.include_dr7_flex,
      include_cauzione_veicoli: !!extras.include_cauzione_veicoli || Number(extras.cauzione_veicoli_total || 0) > 0,
      deposit_option_id: typeof extras.deposit_option_id === 'string' ? extras.deposit_option_id : '',
      km_package_id: typeof extras.km_package_id === 'string' ? extras.km_package_id : '',
      km_package_qty: Number.isFinite(Number(extras.km_package_qty)) && Number(extras.km_package_qty) > 0 ? Number(extras.km_package_qty) : 1,
      // 2026-05-16: restore multi-select pacchetti
      // Accetta entrambe le chiavi (snake_case e camelCase): i preventivi
      // creati dal sito prima del 2026-05-16 erano salvati con kmPackages,
      // dopo con km_packages. Restituiamo il primo non-vuoto.
      km_packages: (() => {
        const snake = extras.km_packages && typeof extras.km_packages === 'object' ? extras.km_packages as Record<string, number> : null
        if (snake && Object.keys(snake).length > 0) return snake
        const camel = (extras as { kmPackages?: unknown }).kmPackages && typeof (extras as { kmPackages?: unknown }).kmPackages === 'object'
          ? (extras as { kmPackages: Record<string, number> }).kmPackages : null
        return camel && Object.keys(camel).length > 0 ? camel : {}
      })(),
      pickup_location: extras.pickup_location || 'dr7_office',
      dropoff_location: extras.dropoff_location || 'dr7_office',
      delivery_fee: String(extras.delivery_fee || 0),
      pickup_fee: String(extras.pickup_fee || 0),
      delivery_address: extras.delivery_address || '',
      pickup_address: extras.pickup_address || '',
      delivery_km: Number(extras.delivery_km) || 0,
      pickup_km: Number(extras.pickup_km) || 0,
      delivery_tariffa: tariffaSalvata(extras.delivery_tariffa, Number(extras.delivery_fee) || 0, Number(extras.delivery_km) || 0, rentalConfig.delivery?.by_category),
      pickup_tariffa: tariffaSalvata(extras.pickup_tariffa, Number(extras.pickup_fee) || 0, Number(extras.pickup_km) || 0, rentalConfig.delivery?.by_category),
      veicolo_salvato: p.vehicle_id || '',
      experience_services: extras.experience_services || {},
      experience_km_quotes: (extras.experience_km_quotes || {}) as KmQuoteMap,
      // Preventivi salvati prima dell'itinerario non hanno la chiave: si
      // riparte da vuoto invece di rompere il form.
      itinerario: (extras.itinerario && typeof extras.itinerario === 'object'
        ? { ...itinerarioVuoto(), ...(extras.itinerario as ItinerarioValore) }
        : itinerarioVuoto()),
      sconto: p.sconto > 0 ? String(p.total_final) : '',
      sconto_note: p.sconto_note || 'valido solo 24h',
      model_year: p.vehicle_model_year ? String(p.vehicle_model_year) : '',
      cv: p.vehicle_cv ? String(p.vehicle_cv) : '',
      acceleration_0_100: p.vehicle_0_100 ? String(p.vehicle_0_100) : '',
    })
    setEditingId(p.id)
    setView('form')
  }

  function resetForm() {
    setForm({
      vehicle_id: '',
      pickup_date: '',
      pickup_time: '10:30',
      return_date: '',
      return_time: '09:00', // default: pickup 10:30 − 1h30 = 09:00
      driver_tier: 'TIER_2',
      kasko_una_volta: null,
      residente_sardegna: true,
      maggiorazione_pct: String(configOverlay.maggiorazionePct),
      insurance_option: '',
      include_lavaggio: true,
      include_no_cauzione: false,
      include_unlimited_km: false,
      include_second_driver: false,
      include_dr7_flex: false,
      include_cauzione_veicoli: false,
      deposit_option_id: '',
      km_package_id: '',
      km_package_qty: 1,
      pickup_location: 'dr7_office',
      dropoff_location: 'dr7_office',
      delivery_fee: '0',
      pickup_fee: '0',
      delivery_address: '',
      pickup_address: '',
      delivery_km: 0,
      pickup_km: 0,
      delivery_tariffa: null,
      pickup_tariffa: null,
      veicolo_salvato: '',
      experience_services: {},
      experience_km_quotes: {},
      itinerario: itinerarioVuoto(),
      sconto: '',
      sconto_note: 'valido solo 24h',
      model_year: '',
      cv: '',
      acceleration_0_100: '',
      km_packages: {},
    })
    setRevenueData(null)
    // Reset No-Cauzione approval when form is reset
    setNoCauzioneOverrideId(null)
    // Reset slot-availability override
    setSlotOverrideId(null)
    setSlotUnavailableWarning('')
    // Reset out-of-hours override
    setOutOfHoursOverrideId(null)
    // Close any combined OTP modal still open from a previous session
    setCombinedOtpOpen(false)
    setCombinedOtpMotivazioni([])
    setCombinedOtpTripped([])
    pendingSaveRef.current = null
    draftSessionIdRef.current = crypto.randomUUID()
  }

  // ─── No-Cauzione guard ────────────────────────────────────────────────────
  // Fascia B + non-Valerio still needs OTP, but the modal is opened only at
  // Salva — checking the box mid-form must not interrupt the operator.

  const isFasciaB = form.driver_tier === 'TIER_1'

  function handleNoCauzioneToggle(nextChecked: boolean) {
    if (!nextChecked) {
      setForm(prev => ({ ...prev, include_no_cauzione: false }))
      setNoCauzioneOverrideId(null)
      return
    }
    setForm(prev => ({ ...prev, include_no_cauzione: true }))
  }

  // ─── WhatsApp Send ──────────────────────────────────────────────────────

  /** Build a coefficienti-only message: just the breakdown lines + the
   *  combined multiplier, no pricing/specs/discount. Used when the admin
   *  ticks "Invia SOLO i coefficienti" — the client asked for the math. */
  function buildCoefficientiOnlyMessage(p: Preventivo): string {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const trace = (p.pricing_trace || {}) as any
    const traceBreakdown: { label: string; coeff: number; description?: string }[] =
      Array.isArray(trace.breakdown) ? trace.breakdown : []
    if (!trace.enabled || traceBreakdown.length === 0) return ''
    const combined = traceBreakdown.reduce((acc, b) => acc * (Number(b?.coeff) || 1), 1)
    const fmtCoeff = (n: number) => {
      const s = n.toFixed(4).replace('.', ',').replace(/,?0+$/, '')
      return `x${s || '1'}`
    }
    const lines = traceBreakdown.map(b => {
      const cleanLabel = String(b.label || '').replace(/^Coefficienti\s+/i, '')
      const desc = b.description ? ` (${b.description})` : ''
      return `- ${cleanLabel}${desc}: ${fmtCoeff(Number(b.coeff) || 1)}`
    })
    const header = `*Coefficienti applicati ${p.vehicle_name ? '— ' + p.vehicle_name : ''}*`.trim()
    let msg = `${header}\n\n${lines.join('\n')}\n\n*Coefficiente combinato:* ${fmtCoeff(combined)}`
    const footer = rentalConfig?.preventivi?.whatsapp_footer
    if (footer) msg += `\n\n${footer}`
    return msg
  }

  async function formatWhatsAppMessage(pRiga: Preventivo, opts?: { includeCoefficienti?: boolean; coefficientiOnly?: boolean }): Promise<string> {
    // Il messaggio elenca gli extra (`extras_detail`) e i coefficienti
    // Centralina (`pricing_trace`): entrambi restano fuori dalla lista.
    // Se il dettaglio non si carica si va avanti con quello che c'e' — un
    // messaggio senza la riga dei coefficienti e' meglio di nessun messaggio.
    const p = (await assicuraDettaglio(pRiga)) || pRiga
    // "Solo coefficienti" short-circuits the template loader entirely.
    if (opts?.coefficientiOnly) {
      return buildCoefficientiOnlyMessage(p)
    }
    const optIncludeCoefficienti = opts?.includeCoefficienti ?? false
    // Due template gestiti dall'admin in Messaggi di Sistema Pro, identificati
    // per LABEL (non per key) perché creati tramite "Aggiungi template" e
    // quindi salvati sotto chiavi pro_custom_<slug>_<timestamp>:
    //   sconto > 0  → label "Preventivo WhatsApp"
    //   sconto = 0  → label "Preventivo senza sconto"
    // Nessun fallback: se il template non esiste o è disattivato, torniamo
    // '' e il chiamante mostra un toast d'errore col nome esatto del template.
    const hasSconto = (p.sconto || 0) > 0
    const targetLabel = hasSconto ? 'Preventivo WhatsApp' : 'Preventivo senza sconto'

    try {
      // Scope: SOLO righe visibili in Messaggi di Sistema Pro (key pro_%),
      // così escludiamo i seed legacy (preventivo_whatsapp, ecc.) che hanno
      // la stessa label ma non sono editabili dall'admin. Match per label
      // case-insensitive perché gli admin spesso riciclano entry del catalogo
      // (es. pro_promemoria_checkout rinominato "Preventivo senza sconto").
      const { data: rows } = await supabase
        .from('system_messages')
        .select('message_body, is_enabled, updated_at')
        .ilike('label', targetLabel)
        .like('message_key', 'pro_%')
        .order('updated_at', { ascending: false })
      const tpl = (rows || []).find(r => r.is_enabled !== false && r.message_body) || null

      if (tpl?.is_enabled && tpl.message_body) {
        // Resolve insurance options and user-intent flags from the preventivo
        // itself (not from the form), because this function is called from the
        // list where the form may be empty or on a different vehicle.
        const pVehicle = vehicles.find(v => v.id === p.vehicle_id)
        const pInsOpts = getInsuranceOptionsForVehicle(
          pVehicle,
          (p.driver_tier as DriverTier) || 'TIER_2',
          configOverlay,
          rentalConfig
        )
        const extras = p.extras_detail as Record<string, unknown> | null
        const pickedUnlimitedKm = !!extras?.include_unlimited_km || p.unlimited_km_total > 0
        // Itinerario a tappe salvato sul preventivo (vuoto sui preventivi
        // creati prima del 02/09/2026).
        const itinerarioSalvato = (extras?.itinerario && typeof extras.itinerario === 'object'
          ? extras.itinerario
          : {}) as Partial<ItinerarioValore>
        // Resolve full customer record (email + phone) by customer_id when present.
        // Falls back to whatever is denormalized on the preventivo row.
        const pCustomer = p.customer_id
          ? customers.find((c) => c.id === p.customer_id)
          : null
        const customerEmail = (pCustomer?.email as string) || ''
        const customerPhone = (pCustomer?.phone as string) || p.customer_phone || ''
        const customerFirstName = (p.customer_name || '').trim().split(/\s+/)[0] || ''

        // Vehicle specs fallback: preventivi creati senza compilare i campi
        // (cv / 0-100 / anno) hanno NULL su quelle colonne. Cadiamo allora
        // su vehicle.metadata.* della tabella vehicles, dove VehiclesTab
        // memorizza i dati tecnici. Tutti i nuovi preventivi vengono salvati
        // con i campi compilati, ma la fallback copre le righe storiche.
        const meta = (pVehicle?.metadata || {}) as { cv?: unknown; model_year?: unknown; acceleration_0_100?: unknown }
        const metaCv = meta.cv != null ? Number(meta.cv) : null
        const metaYear = meta.model_year != null ? Number(meta.model_year) : null
        const metaZeroToHundred = meta.acceleration_0_100 != null ? Number(meta.acceleration_0_100) : null
        const cv = p.vehicle_cv ?? (Number.isFinite(metaCv) ? metaCv : null)
        const modelYear = p.vehicle_model_year ?? (Number.isFinite(metaYear) ? metaYear : null)
        const zeroToHundred = p.vehicle_0_100 ?? (Number.isFinite(metaZeroToHundred) ? metaZeroToHundred : null)

        // Build variables for substitution
        const specs = [
          p.vehicle_name,
          modelYear ? `my ${modelYear}` : '',
          cv ? `${cv}cv` : '',
          zeroToHundred ? `0-100 ${String(zeroToHundred).replace('.', ',')}s` : '',
        ].filter(Boolean).join(' ')

        // Nome dell'assicurazione: solo Centralina Pro. Se la Centralina non
        // conosce l'id salvato, la riga resta vuota — niente "Kasko" generico.
        const resolveInsLabel = () =>
          pInsOpts.find(i => i.id === p.insurance_option)?.label
          || (rentalConfig ? getInsuranceOptionById(rentalConfig, p.insurance_option || '')?.name : null)
          || ''

        // Build each pricing line independently so the template can reference
        // them one at a time (e.g. {rental_line}, {km_line}, ...) and skip
        // anything it doesn't want. Each is empty when not applicable, so an
        // unused line collapses cleanly. The legacy {pricing_lines} placeholder
        // joins all non-empty lines with \n for templates that still use it.
        const giornoLabel = p.rental_days === 1 ? 'giorno' : 'giorni'
        // 2026-05-23: formato semplificato — solo "N giorno/i = TOT", senza il
        // "/giorno" intermedio. Richiesta utente: meno confuso da leggere su WhatsApp.
        const lineRental = `${p.rental_days} ${giornoLabel} = ${formatEur((p.base_daily_rate) * p.rental_days)}`
        const lineInsurance = (p.insurance_option && p.insurance_total >= 0)
          ? `${resolveInsLabel()} = ${formatEur(p.insurance_total)}` : ''
        const lineLavaggio = p.lavaggio_fee > 0 ? `Lavaggio Finale = ${formatEur(p.lavaggio_fee)}` : ''
        const lineNoCauzione = p.no_cauzione_total > 0 ? `No cauzione = ${formatEur(p.no_cauzione_total)}` : ''
        const lineKm = (() => {
          if (pickedUnlimitedKm) {
            return p.unlimited_km_total > 0
              ? `Km illimitati = ${formatEur(p.unlimited_km_total)}`
              : `Km illimitati = Incluso`
          }
          // Checkbox NON spuntato = nessuna riga km, ne' "Km Illimitati"
          // ne' "Km inclusi". L'utente vuole che la riga compaia SOLO
          // quando ha esplicitamente scelto km illimitati.
          return ''
        })()
        // 2026-05-23: Solo "Secondo guidatore = €X" — niente suffisso
        // (una tantum / al giorno) nella riga WhatsApp, su richiesta utente.
        const lineSecondDriver = p.second_driver_total > 0
          ? `Secondo guidatore = ${formatEur(p.second_driver_total)}` : ''
        const lineDr7Flex = (extras?.dr7_flex_total && Number(extras.dr7_flex_total) > 0)
          ? `DR7 Flex = ${formatEur(Number(extras.dr7_flex_total))}` : ''
        const lineCauzioneVeicoli = (extras?.cauzione_veicoli_total && Number(extras.cauzione_veicoli_total) > 0)
          ? `Cauzione veicolo di proprietà = ${formatEur(Number(extras.cauzione_veicoli_total))}` : ''
        const lineDelivery = (extras?.delivery_fee && Number(extras.delivery_fee) > 0)
          ? `Consegna = ${formatEur(Number(extras.delivery_fee))}` : ''
        const linePickup = (extras?.pickup_fee && Number(extras.pickup_fee) > 0)
          ? `Ritiro = ${formatEur(Number(extras.pickup_fee))}` : ''
        // Servizi experience: una riga PER servizio col SUO nome reale (es.
        // "GUIDA LIBERA = 50,00"), non più un generico "Servizi experience = totale".
        // I per_km sono mostrati nella sezione KM, quindi qui si escludono.
        const lineExperience = (() => {
          const sel = (extras?.experience_services || {}) as Record<string, number>
          const cat = configOverlay.experienceServices || []
          const days = Number(p.rental_days || 1)
          const parts: string[] = []
          for (const [id, qtyRaw] of Object.entries(sel)) {
            const qty = Number(qtyRaw) || 0
            if (qty <= 0) continue
            const svc = cat.find(s => s.id === id)
            if (!svc || svc.unit === 'per_km') continue
            const cost = Math.round((svc.unit === 'per_day' ? svc.price * days * qty : svc.price * qty) * 100) / 100
            if (cost <= 0) continue
            const nm = qty > 1 ? `${svc.name} × ${qty}` : svc.name
            parts.push(`${nm} = ${formatEur(cost)}`)
          }
          return parts.join('\n')
        })()

        // {km_package} -> riepilogo del/i servizio/i Servizi Extra con unit
      const lineKmPackage = (() => {
          const lines: string[] = []
          // 2026-05-16: Pacchetti KM cumulativi (nuovo schema). Letti da
          // extras.km_packages = { pkgId: qty } + lookup categoria su
          // rentalConfig.pacchetti_km. Una riga per pacchetto, formato:
          // "<NomeServizio> <km> Km = <importo>" (× N quando qty > 1).
          const kmPkgs = (extras?.km_packages || {}) as Record<string, number>
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          const pkgsByCat = (rentalConfig as any)?.pacchetti_km as Record<string, Array<{ id: string; km: number; sconto_pct: number; price: number; label: string; is_quantity_buyable?: boolean; max_quantity?: number }>> | undefined
          const catPkgs = resolvePacchetti(p.vehicle_category, pkgsByCat)
          for (const pkg of catPkgs) {
            const qty = kmPkgs[pkg.id] || 0
            if (qty <= 0) continue
            const cap = pkg.is_quantity_buyable ? Math.max(1, Number(pkg.max_quantity) || 2) : 1
            const q = Math.max(0, Math.min(cap, qty))
            if (q <= 0) continue
            const totalPrice = Math.round(pkg.price * q * 100) / 100
            // 2026-05-28: la label del pacchetto include gia' i km
            // (default `Pacchetto ${km} km` in convertProConfig.ts) — non
            // riappenderli o WhatsApp mostra "Pacchetto 200 km 200 Km".
            const labelStr = q > 1 ? `${pkg.label} × ${q}` : pkg.label
            lines.push(`${labelStr} = ${formatEur(totalPrice)}`)
          }
          // Legacy: experience_km_quotes (Servizi Extra al km, vecchio
          // catalogo). Mantenuto per backward-compat.
          const quotes = (extras?.experience_km_quotes || {}) as Record<string, { km?: number; pricePerKm?: number }>
          for (const [id, q] of Object.entries(quotes)) {
            const km = Number(q?.km || 0)
            const ppk = Number(q?.pricePerKm || 0)
            if (km <= 0 || ppk <= 0) continue
            const total = Math.round(km * ppk * 100) / 100
            const svc = (configOverlay.experienceServices || []).find(s => s.id === id)
            const label = svc?.name || 'Pacchetto KM'
            lines.push(`${label} ${km} Km = ${formatEur(total)}`)
          }
          return lines.join('\n')
      })()

        // 16/10/2026: le righe del Riepilogo Preventivo che mancavano nel
        // messaggio (itinerario, pacchetti km, Km totali, cauzione), nello
        // stesso ordine. Km totali = p.km_limit (base + pacchetti, salvato
        // come nel Riepilogo; 9999 = illimitati). La cauzione e' quella
        // scelta nel preventivo, informativa: non entra nel totale.
        const lineItinerario = Number(itinerarioSalvato.costo) > 0
          ? `Itinerario${Number(itinerarioSalvato.km) > 0 ? ` (${Number(itinerarioSalvato.km)} km)` : ''} = ${formatEur(Number(itinerarioSalvato.costo))}`
          : ''
        const kmTotali = (() => {
          const n = Number(p.km_limit)
          if (pickedUnlimitedKm || p.unlimited_km || n >= 9999) return 'Illimitati'
          return Number.isFinite(n) && n > 0 ? `${n}km` : ''
        })()
        const lineKmTotali = kmTotali ? `Km totali = ${kmTotali}` : ''
        const importoCauzione = p.no_cauzione_total > 0 ? 0 : Number(p.deposit_amount) || 0
        // Formato voluto da Ophelie (16/10): "Cauzione = 1000", senza
        // tipo di cauzione ne' decimali; "Km totali = 180km".
        const cauzioneStr = Number.isInteger(importoCauzione) ? String(importoCauzione) : importoCauzione.toFixed(2).replace('.', ',')
        const lineCauzione = importoCauzione > 0 ? `Cauzione = ${cauzioneStr}` : ''

        const pricingLines = [
          lineRental, lineInsurance, lineLavaggio, lineNoCauzione, lineKm,
          lineSecondDriver, lineDr7Flex, lineCauzioneVeicoli,
          lineDelivery, linePickup, lineExperience,
          lineItinerario, lineKmPackage, lineKmTotali, lineCauzione,
        ].filter(Boolean).join('\n')

        // Sconto split in pezzi atomici cosi' il template puo' comporre la
        // riga come preferisce (es. "Sconto 15% (€285) valido 24h: €1.290").
        const scontoAmount = Number(p.sconto || 0)
        const scontoPre = Number(p.subtotal || 0)
        const scontoPost = Number(p.total_final || p.subtotal || 0)
        const scontoPerc = scontoAmount > 0 && scontoPre > 0
          ? Math.round((scontoAmount / scontoPre) * 100)
          : 0
        const scontoNote = (p.sconto_note || '').trim()

        let discountLine = ''
        if (scontoAmount > 0) discountLine = `sconto ${scontoNote} ${formatEur(scontoPost)}`.replace(/\s+/g, ' ').trim()

        // Coefficienti Centralina Pro: leggiamo dal pricing_trace salvato al
        // momento della creazione del preventivo. Mostriamo TUTTI i coefficienti
        // (anche quelli neutri = x1) e il moltiplicatore combinato risultante.
        const trace = (p.pricing_trace || {}) as {
          enabled?: boolean
          breakdown?: { label: string; coeff: number; description?: string }[]
        }
        const traceBreakdown = Array.isArray(trace.breakdown) ? trace.breakdown : []
        const combinedCoeff = traceBreakdown.reduce((acc, b) => acc * (Number(b?.coeff) || 1), 1)
        const fmtCoeff = (n: number) => {
          const s = n.toFixed(4).replace('.', ',').replace(/,?0+$/, '')
          return `x${s || '1'}`
        }
        let coefficientiBlock = ''
        // Admin opt-in: only render the coefficienti block when the checkbox
        // in the send modal is ticked. Default OFF — most clients don't want
        // to see the internal pricing math.
        if (optIncludeCoefficienti && trace.enabled && traceBreakdown.length > 0) {
          const lines = traceBreakdown.map(b => {
            const cleanLabel = String(b.label || '').replace(/^Coefficienti\s+/i, '')
            const desc = b.description ? ` (${b.description})` : ''
            return `- ${cleanLabel}${desc}: ${fmtCoeff(Number(b.coeff) || 1)}`
          })
          coefficientiBlock = `Coefficienti applicati:\n${lines.join('\n')}\nCoefficiente combinato: ${fmtCoeff(combinedCoeff)}`
        }
        const coefficienteCombinatoStr = (optIncludeCoefficienti && trace.enabled) ? fmtCoeff(combinedCoeff) : ''

        const vars: Record<string, string> = {
          vehicle_specs: specs,
          vehicle_name: p.vehicle_name || '',
          // Anno modello in formato compatto "MY2024" (vuoto se mancante).
          vehicle_year: modelYear ? `MY${modelYear}` : '',
          // Specs senza nome veicolo: "440 CV • 0-100 km/h in 3,9s".
          vehicle_specs_short: [
            cv ? `${cv} CV` : '',
            zeroToHundred ? `0-100 km/h in ${String(zeroToHundred).replace('.', ',')}s` : '',
          ].filter(Boolean).join(' • '),
          rental_days: String(p.rental_days),
          daily_rate: formatEur(p.base_daily_rate),
          rental_total: formatEur((p.base_daily_rate) * p.rental_days),
          // Per-line placeholders — usali al posto di {pricing_lines} per
          // controllare quali voci appaiono nel messaggio. Vuoto se la voce
          // non si applica (es. lavaggio non incluso).
          rental_line: lineRental,
          insurance_line: lineInsurance,
          lavaggio_line: lineLavaggio,
          no_cauzione_line: lineNoCauzione,
          km_line: lineKm,
          second_driver_line: lineSecondDriver,
          // 2026-05-23: placeholder granulari per il secondo guidatore,
          // cosi' l'admin puo' comporre la riga come preferisce. Tutti
          // VUOTI quando second_driver_total = 0 → la riga collassa.
          second_driver_total: p.second_driver_total > 0 ? formatEur(p.second_driver_total) : '',
          second_driver_daily: p.second_driver_total > 0 ? formatEur(p.second_driver_daily) : '',
          dr7_flex_line: lineDr7Flex,
          'cauzione_veicolo_di_proprietà_line': lineCauzioneVeicoli,
          cauzione_veicoli_line: lineCauzioneVeicoli, // alias legacy: vecchi template che usano ancora {cauzione_veicoli_line}
          delivery_line: lineDelivery,
          pickup_line: linePickup,
          experience_line: lineExperience,
          itinerario_line: lineItinerario,
          km_totali_line: lineKmTotali,
          km_totali: kmTotali,
          cauzione_line: lineCauzione,
          cauzione: importoCauzione > 0 ? cauzioneStr : '',
          pricing_lines: pricingLines,
          // Subtotale listino: somma di tutte le voci a prezzo di listino,
          // PRIMA dell'applicazione dei coefficienti della Centralina Pro.
          // Usare in Messaggi di Sistema Pro come placeholder {subtotal_listino}.
          subtotal_listino: formatEur(
            (p.base_daily_rate || 0) * (p.rental_days || 1)
            + Number(p.insurance_total || 0)
            + Number(p.lavaggio_fee || 0)
            + Number(p.no_cauzione_total || 0)
            + Number(p.unlimited_km_total || 0)
            + Number(p.second_driver_total || 0)
            + Number(extras?.dr7_flex_total || 0)
            + Number(extras?.cauzione_veicoli_total || 0)
            + Number(extras?.delivery_fee || 0)
            + Number(extras?.pickup_fee || 0)
            + Number(extras?.experience_cost || 0)
          ),
          subtotal: formatEur(p.subtotal),
          // FEATURE 2026-05-16: quando il coefficient dinamico abbassa il
          // totale sotto il subtotale listino E non c'e' uno sconto manuale,
          // mostriamo il SUBTOTALE (listino) come "totale" al cliente.
          // Nasconde la riduzione coefficient — il cliente vede listino pieno.
          // Se c'e' sconto manuale (admin l'ha messo apposta), invariato.
          total: formatEur(
            (() => {
              const tot = Number(p.total_final || p.subtotal || 0)
              const sub = Number(p.subtotal || 0)
              const coefLowered = !hasSconto && tot > 0 && sub > 0 && tot < sub
              return coefLowered ? sub : (p.total_final || p.subtotal)
            })()
          ),
          // Sconto — variabili granulari (admin compone la riga nel template).
          // {sconto} resta la riga pronta come prima per retrocompatibilita'.
          // {sconto_post} e' SEMPRE valorizzato (anche senza sconto) cosi'
          // lo stesso template puo' funzionare in entrambi gli scenari:
          // con sconto = "prezzo dopo sconto", senza sconto = "prezzo
          // finale". Le altre {sconto_*} restano vuote senza sconto, cosi'
          // una riga tipo "Sconto X% (Y) Z: W" collassa naturalmente.
          sconto: discountLine,
          sconto_line: discountLine,
          sconto_amount: scontoAmount > 0 ? formatEur(scontoAmount) : '',
          sconto_perc: scontoPerc > 0 ? `${scontoPerc}%` : '',
          sconto_note: scontoNote,
          sconto_pre: scontoAmount > 0 ? formatEur(scontoPre) : '',
          sconto_post: formatEur(scontoPost),
          // {sconto_prezzo}: come {sconto_post} (prezzo finale dopo sconto)
          // ma VUOTO quando non c'e' sconto. Utile per template che mostrano
          // solo il numero senza la parola "sconto" o la nota, e devono
          // sparire del tutto senza sconto.
          sconto_prezzo: scontoAmount > 0 ? formatEur(scontoPost) : '',
          // Alias non-"sconto" — usali nei template "Preventivo senza sconto"
          // per evitare la parola "sconto" nel nome variabile.
          // Stesso swap del 'total' qui sopra: se il coefficient dinamico ha
          // abbassato il prezzo e non c'e' sconto manuale, prezzo_finale e
          // prezzo mostrano il LISTINO (subtotale) invece del totale post-coef.
          prezzo_finale: formatEur(
            (() => {
              const tot = Number(scontoPost || 0)
              const sub = Number(p.subtotal || 0)
              const coefLowered = !hasSconto && tot > 0 && sub > 0 && tot < sub
              return coefLowered ? sub : scontoPost
            })()
          ),
          prezzo: formatEur(
            (() => {
              const tot = Number(scontoPost || 0)
              const sub = Number(p.subtotal || 0)
              const coefLowered = !hasSconto && tot > 0 && sub > 0 && tot < sub
              return coefLowered ? sub : scontoPost
            })()
          ),
          prezzo_listino: formatEur(scontoPre || scontoPost),
          // Centralina Pro: blocco multilinea con tutti i coefficienti
          // applicati al preventivo + il moltiplicatore combinato.
          coefficienti: coefficientiBlock,
          // Solo il moltiplicatore combinato (es. "x1,2143"), per template
          // che vogliono una riga sintetica.
          coefficiente_combinato: coefficienteCombinatoStr,
          customer_name: p.customer_name || '',
          // Pickup / dropoff date-time — Europe/Rome, split into date and time slots
          // so the Pro template placeholders {pickup_date}, {pickup_time},
          // {dropoff_date}, {dropoff_time} all resolve.
          pickup_date: p.pickup_date
            ? new Date(p.pickup_date).toLocaleDateString('it-IT', { day: '2-digit', month: '2-digit', year: 'numeric', timeZone: 'Europe/Rome' })
            : '',
          pickup_time: p.pickup_date
            ? new Date(p.pickup_date).toLocaleTimeString('it-IT', { hour: '2-digit', minute: '2-digit', hour12: false, timeZone: 'Europe/Rome' })
            : '',
          dropoff_date: p.dropoff_date
            ? new Date(p.dropoff_date).toLocaleDateString('it-IT', { day: '2-digit', month: '2-digit', year: 'numeric', timeZone: 'Europe/Rome' })
            : '',
          dropoff_time: p.dropoff_date
            ? new Date(p.dropoff_date).toLocaleTimeString('it-IT', { hour: '2-digit', minute: '2-digit', hour12: false, timeZone: 'Europe/Rome' })
            : '',
          // 2026-07-10 FIX: {km_info} usciva VUOTO per i noleggi a km
          // fissi (checkbox Km Illimitati non spuntato) → nel WhatsApp la
          // riga "• {km_info}" appariva vuota. Ora, se non e' unlimited,
          // mostriamo i km INCLUSI reali del preventivo (p.km_limit =
          // kmIncluded + pacchetti, calcolato al salvataggio).
          km_info: (() => {
              if (pickedUnlimitedKm) return 'Illimitati'
              const n = Number(p.km_limit)
              return Number.isFinite(n) && n > 0 ? `${n} Km inclusi` : ''
          })(),
          // {km_illimitati} -> "Km Illimitati = X,XX" (stesso formato delle
          // altre voci: "Lavaggio Finale = 9,90", "No cauzione = 49,00").
          // Mostrata SOLO se l'utente ha esplicitamente spuntato Km
          // Illimitati (pickedUnlimitedKm). Niente checkbox = niente riga,
          // anche se la categoria del veicolo ha default 'unlimited'.
          km_illimitati: (() => {
              if (!pickedUnlimitedKm) return ''
              const cost = Number(p.unlimited_km_total || 0)
              return cost > 0 ? `Km Illimitati = ${formatEur(cost)}` : 'Km Illimitati = Incluso'
          })(),
          unlimited_km: (() => {
              if (!pickedUnlimitedKm) return ''
              const cost = Number(p.unlimited_km_total || 0)
              return cost > 0 ? `Km Illimitati = ${formatEur(cost)}` : 'Km Illimitati = Incluso'
          })(),
          // Importo grezzo, senza label: per template che vogliono mostrare
          // l'importo separatamente dalla label.
          km_illimitati_importo: (pickedUnlimitedKm && Number(p.unlimited_km_total || 0) > 0)
              ? formatEur(Number(p.unlimited_km_total || 0))
              : '',
          // {km_package} -> riepilogo del/i servizio/i Servizi Extra con unit
          // "al km (quota manuale)" che l'operatore ha quotato in questo
          // preventivo. Formato coerente con le altre voci della legenda
          // ("Lavaggio Finale = 9,90", "Km Illimitati = 500,00", ecc.):
          // "<NomeServizio> <km> Km = <importo>".
          // Vuoto se nessun servizio al-km e' stato configurato — la riga
          // collassa automaticamente come per le altre voci opzionali.
          km_package: lineKmPackage,
          // {itinerario} -> il percorso a tappe, una riga per tappa piu' la
          // riga finale con km, tempo e costo. Vuoto se il preventivo non ha
          // un itinerario: la riga del template collassa da sola.
          itinerario: (() => {
            const it = itinerarioSalvato
            const tappe = Array.isArray(it.tappe) ? it.tappe.filter(t => (t?.indirizzo || '').trim()) : []
            if (tappe.length < 2) return ''
            const righe = tappe.map((t, i) => `${i + 1}. ${t.indirizzo}`)
            const km = Number(it.km) || 0
            const minuti = Number(it.minuti) || 0
            const costo = Number(it.costo) || 0
            const coda: string[] = []
            if (km > 0) coda.push(`${km} km`)
            if (minuti > 0) coda.push(formattaDurata(minuti))
            if (costo > 0) coda.push(formatEur(costo))
            if (coda.length > 0) righe.push(`Totale: ${coda.join(' · ')}`)
            return righe.join('\n')
          })(),
          itinerario_km: Number(itinerarioSalvato.km) > 0 ? `${Number(itinerarioSalvato.km)} km` : '',
          itinerario_tempo: Number(itinerarioSalvato.minuti) > 0 ? formattaDurata(Number(itinerarioSalvato.minuti)) : '',
          itinerario_costo: Number(itinerarioSalvato.costo) > 0 ? formatEur(Number(itinerarioSalvato.costo)) : '',
          // Luogo di ritiro/riconsegna — se "domicilio" usa l'indirizzo custom,
          // altrimenti usa la label dell'ufficio/aeroporto.
          // pickup_location  → dove il cliente ritira (consegna a casa = delivery_address)
          // dropoff_location → dove il cliente riconsegna (ritiriamo a casa = pickup_address)
          pickup_location: (() => {
            const loc = String(extras?.pickup_location || 'dr7_office')
            if (loc === 'domicilio') return String(extras?.delivery_address || 'Domicilio')
            return LOCATIONS.find(l => l.value === loc)?.label || loc
          })(),
          dropoff_location: (() => {
            const loc = String(extras?.dropoff_location || 'dr7_office')
            if (loc === 'domicilio') return String(extras?.pickup_address || 'Domicilio')
            return LOCATIONS.find(l => l.value === loc)?.label || loc
          })(),
          // Cliente — variabili "common" del catalogo Messaggi di Sistema Pro.
          nome: customerFirstName,
          cliente: p.customer_name || '',
          customer_email: customerEmail,
          customer_phone: customerPhone,
          // Veicolo & Servizio — alias documentati nella legenda common.
          // 2026-05-25: live-join fallback su `vehicles.plate` (via pVehicle)
          // perche' preventivi creati prima di assegnare la targa al
          // veicolo nel tab Veicoli hanno preventivi.vehicle_plate = NULL.
          // Senza fallback il placeholder collassava e il template si
          // svuotava sulla riga "{vehicle_name} {plate}".
          plate: p.vehicle_plate || pVehicle?.plate || '',
          targa: p.vehicle_plate || pVehicle?.plate || '',
          // Preventivi noleggio non hanno un service_name (riservato a lavaggio/meccanica).
          service_name: '',
          servizio: '',
          // Booking ref — preventivi usano l'id breve (8 char) come prefisso DR7.
          booking_id: p.id ? `DR7-${String(p.id).substring(0, 8).toUpperCase()}` : '',
          booking_ref: p.id ? `DR7-${String(p.id).substring(0, 8).toUpperCase()}` : '',
          bookingRef: p.id ? `DR7-${String(p.id).substring(0, 8).toUpperCase()}` : '',
          // Date (calendar style) — preventivi noleggio non hanno un singolo
          // appuntamento; lasciamo le date/orario di ritiro come default
          // sensato per i template che usano {date}/{time}.
          date: p.pickup_date
            ? new Date(p.pickup_date).toLocaleDateString('it-IT', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Europe/Rome' })
            : '',
          time: p.pickup_date
            ? new Date(p.pickup_date).toLocaleTimeString('it-IT', { hour: '2-digit', minute: '2-digit', hour12: false, timeZone: 'Europe/Rome' })
            : '',
          // Assicurazione — nome leggibile (es. "Kasko Black"). La riga formattata
          // resta {insurance_line}.
          insurance: resolveInsLabel(),
          // Preventivi noleggio non hanno notes operative — vuoto per default
          // (admin puo' sovrascrivere via system_message_variables se serve).
          notes: '',
          note: '',
          nota: '',
          // Stato pagamento / cauzione — non applicabili a un preventivo
          // (nessun pagamento ricevuto ancora), si lasciano vuoti cosi'
          // la riga collassa se presente nel template.
          payment_status: '',
          pagamento: '',
          payment_info: '',
          deposit: '',
        }

        // CUSTOM VARIABLES — pre-load enabled rows da system_message_variables
        // e mergea PRIMA delle vars locali (locali vincono in caso di collisione).
        // Cosi' {address_main} / {promo_ferragosto} / qualunque variabile custom
        // definita dall'admin funziona anche nei preventivi (non solo nei
        // template inviati via send-whatsapp-notification).
        let allVars: Record<string, string> = {}
        try {
          const { data: customVars } = await supabase
            .from('system_message_variables')
            .select('key, value, is_enabled')
            .eq('is_enabled', true)
          if (Array.isArray(customVars)) {
            for (const row of customVars) {
              const k = String((row as { key?: unknown }).key || '').trim()
              const v = String((row as { value?: unknown }).value ?? '')
              if (k) allVars[k] = v
            }
          }
        } catch (e) {
          console.error('[PreventiviTab] custom vars load failed (non-fatal):', e)
        }
        // Vars locali del preventivo vincono
        allVars = { ...allVars, ...vars }

        let msg = tpl.message_body
        for (const [k, v] of Object.entries(allVars)) {
          const value = v || ''
          // Se la variabile e' VUOTA e occupa una riga da sola (eventualmente
          // con bullet "•", "-", "*" o whitespace circostante), rimuovi la
          // riga intera + il bullet residuo. Esempi che vengono strippati:
          //   "{km_illimitati}"
          //   "  {km_illimitati}  "
          //   "• {km_illimitati}"
          //   "- {km_illimitati}"
          //   "*{km_illimitati}*"
          if (value === '') {
            msg = msg.replace(new RegExp(`^[ \\t]*[•\\-\\*]?[ \\t]*\\*?\\{${k}\\}\\*?[ \\t]*\\n?`, 'gm'), '')
          }
          // Substitution standard per gli altri pattern (inline o leftover).
          msg = msg.replace(new RegExp(`\\{${k}\\}`, 'g'), value)
        }
        // Safety net: any placeholder still in the message wasn't built and
        // wasn't defined in system_message_variables. Strip the entire line
        // when it stands alone (same logic as the per-var empty-line cleanup),
        // otherwise replace the leftover `{key}` inline with an empty string.
        // Prevents future legenda additions from rendering as literal "{key}".
        msg = msg
          .replace(/^[ \t]*[•\-\*]?[ \t]*\*?\{[a-zA-Z0-9_]+\}\*?[ \t]*\n?/gm, '')
          .replace(/\{[a-zA-Z0-9_]+\}/g, '')

        // Clean up: collapse 3+ newlines into 2 (preserva paragraph breaks)
        msg = msg.replace(/\n{3,}/g, '\n\n').trim()

        const footer = rentalConfig?.preventivi?.whatsapp_footer
        if (footer) msg += `\n\n${footer}`

        return msg
      }
    } catch (err) {
      console.error('[PreventiviTab] Errore lettura template preventivo:', err)
    }

    // Template mancante/disabilitato: nessun fallback hardcoded.
    return ''
  }

  async function handleSendWhatsApp(preventivo: Preventivo, phone: string, messageOverride?: string) {
    setSendingWhatsapp(true)
    try {
      const message = messageOverride && messageOverride.trim()
        ? messageOverride
        : await formatWhatsAppMessage(preventivo)

      if (!message.trim()) {
        toast.error('Messaggio vuoto: compila "Conferma Preventivo Inviato" in Messaggi di Sistema Pro')
        return
      }

      const response = await fetch('/.netlify/functions/send-whatsapp-notification', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ customPhone: phone, customMessage: message, skipHeader: true })
      })

      const result = await response.json()
      if (!response.ok) throw new Error(result.message || 'Errore invio WhatsApp')

      // Coefficienti-only flow: do NOT change the preventivo status,
      // do NOT touch expires_at — it's a follow-up note, not the
      // preventivo itself going out.
      const isCoefficientiOnly = includeCoefficienti
      const selectedCust = customers.find((c: any) => c.id === selectedCustomerId)

      if (isCoefficientiOnly) {
        appendPreventivoEvent(preventivo.id, 'coefficienti_inviati', { detail: `${phone} - ${selectedCust?.full_name || preventivo.customer_name || ''}` })
        logAdminAction('preventivo_coefficienti_sent', 'preventivo', preventivo.id, {
          number: preventivo.id.substring(0, 8),
          customer: selectedCust?.full_name || preventivo.customer_name || null,
          phone,
          vehicle: preventivo.vehicle_name,
        })
        toast.success('Coefficienti inviati al cliente')
      } else {
        const expiryHours = configOverlay.defaultExpiryHours || 24
        const expiresAt = new Date(Date.now() + expiryHours * 60 * 60 * 1000).toISOString()

        await supabase
          .from('preventivi')
          .update({
            status: 'inviato',
            customer_phone: phone,
            customer_name: selectedCust?.full_name || preventivo.customer_name || null,
            customer_id: selectedCustomerId || preventivo.customer_id || null,
            sent_by: adminEmail || null,
            whatsapp_sent_at: new Date().toISOString(),
            whatsapp_message_id: result.messageId || null,
            expires_at: expiresAt,
          })
          .eq('id', preventivo.id)

        appendPreventivoEvent(preventivo.id, 'preventivo_inviato', { detail: `${phone} - ${selectedCust?.full_name || ''}` })
        logAdminAction('preventivo_sent', 'preventivo', preventivo.id, {
          number: preventivo.id.substring(0, 8),
          customer: selectedCust?.full_name || preventivo.customer_name || null,
          phone,
          vehicle: preventivo.vehicle_name,
          plate: preventivo.vehicle_plate,
          total: preventivo.total_final,
          rental_days: preventivo.rental_days,
        })
        toast.success('Preventivo inviato via WhatsApp!')
      }

      setShowPhoneModal(false)
      setWhatsappPhone('')
      setSelectedCustomerId('')
      setIncludeCoefficienti(false)
      loadPreventivi()
    } catch (error: unknown) {
      console.error('WhatsApp send error:', error)
      toast.error('Errore invio WhatsApp')
    } finally {
      setSendingWhatsapp(false)
    }
  }

  // ─── Accept (was: Convert to Booking) ──────────────────────────────────
  // Old flow navigated to a separate booking form. Now: opens a small modal
  // (PreventivoAcceptModal) that collects customer + payment method and
  // creates the booking inline. No-cauzione preventivi from non-Valerio
  // admins are still gated to a WhatsApp approval request.

  function gateNoCauzioneApproval(preventivo: Preventivo): boolean {
    if (preventivo.source !== 'website_no_cauzione') return false
    if (isValerio) return false
    const msg = `*RICHIESTA APPROVAZIONE NO CAUZIONE*\n\n`
      + `*Admin:* ${adminEmail}\n`
      + `*Cliente:* ${preventivo.customer_name || 'N/A'}\n`
      + `*Telefono:* ${preventivo.customer_phone || 'N/A'}\n`
      + `*Veicolo:* ${preventivo.vehicle_name}\n`
      + `*Totale:* €${(preventivo.total_final || 0).toFixed(2)}\n\n`
      + `Approva o rifiuta dal pannello admin > Preventivi.`

    // Fire-and-forget: look up the admin-configured boss phone, then send.
    getBossPhone().then(bossPhone => {
      fetch('/.netlify/functions/send-whatsapp-notification', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ customPhone: bossPhone, customMessage: msg }),
      }).catch(() => {})
    })

    toast.success('Richiesta approvazione inviata a Valerio')
    return true
  }

  async function handleRejectNoCauzionePreventivo(preventivo: Preventivo) {
    // Generate 5% discount code
    const code = `DR7-5%-${Math.random().toString(36).substring(2, 8).toUpperCase()}`
    const customerName = preventivo.customer_name || 'Cliente'
    const firstName = customerName.split(' ')[0]

    // Create the discount code in the database so it actually works at checkout
    const validUntil = new Date()
    validUntil.setDate(validUntil.getDate() + 7) // valid for 7 days
    await supabase.from('discount_codes').insert({
      code,
      code_type: 'codice_sconto',
      scope: ['tutti'],
      value_type: 'percentage',
      value_amount: 5,
      valid_from: new Date().toISOString(),
      valid_until: validUntil.toISOString(),
      single_use: true,
      message: `Sconto 5% per rifiuto no cauzione — ${customerName}`,
      status: 'active',
    })

    // Update status
    await supabase.from('preventivi').update({ status: 'rifiutato' }).eq('id', preventivo.id)

    // Send rejection WhatsApp to customer
    if (preventivo.customer_phone) {
      const subtotal = Number(preventivo.subtotal || preventivo.total_final || 0)
      const totalAfter = Math.max(0, subtotal * 0.95)
      const eur = (n: number) => `€${n.toFixed(2)}`
      fetch('/.netlify/functions/send-whatsapp-notification', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          customPhone: preventivo.customer_phone,
          // BUG FIX 2026-05-13: legacy key + service_type → resolver via handled_events.
          templateKey: 'quote_discount_offered',
          booking: { service_type: 'rental' },
          templateVars: {
            '{customer_name}': firstName,
            '{vehicle_name}': preventivo.vehicle_name || 'Veicolo',
            '{discount_percent}': '5',
            '{total_before}': eur(subtotal),
            '{total_after}': eur(totalAfter),
            '{link}': code,
          },
        }),
      })
        .then(r => r.json().catch(() => ({})))
        .then((respJson: any) => {
          if (respJson?.skipped) {
            toast.error('Template per "quote_discount_offered" non configurato in Messaggi di Sistema Pro')
          }
        })
        .catch(() => {})
    }

    appendPreventivoEvent(preventivo.id, 'no_cauzione_rifiutato', { detail: `discount_code: ${code}` })
    logAdminAction('preventivo_rejected', 'preventivo', preventivo.id, {
      number: preventivo.id.substring(0, 8),
      customer: preventivo.customer_name,
      phone: preventivo.customer_phone,
      vehicle: preventivo.vehicle_name,
      reason: 'no_cauzione non disponibile',
      discount_code: code,
    })
    toast.success(`Rifiutato — codice sconto ${code} inviato al cliente`)
    loadPreventivi()
  }

  function openRejectModal(p: Preventivo) {
    // No setState here → no re-render of the 121+ row list. The modal listens
    // to a window CustomEvent and opens itself via its own internal state.
    openPreventivoRejectModal({ id: p.id, vehicle_name: p.vehicle_name })
  }

  async function openAcceptModal(pRiga: Preventivo) {
    // `confirmAccept` ripesca il preventivo da `preventivi` e ne legge
    // `extras_detail` (asset, pacchetti km, indirizzi): va idratato prima,
    // altrimenti la prenotazione nasce senza quei dati.
    const p = await assicuraDettaglio(pRiga)
    if (!p) return
    if (gateNoCauzioneApproval(p)) return
    // 2026-05-20: template-only mode (Nicola Frongia & simili) — niente
    // selezione cliente / metodo pagamento. "Accetta" segna solo lo stato
    // a 'accettato' senza creare il booking. Direzione poi finalizza.
    if (isPreventivoTemplateOnly) {
      acceptPreventivoSimple(p.id)
      return
    }
    openPreventivoAcceptModal({
      id: p.id,
      vehicle_name: p.vehicle_name,
      pickup_date: p.pickup_date,
      dropoff_date: p.dropoff_date,
      total_final: p.total_final ?? null,
      customer_phone: p.customer_phone ?? null,
    })
  }

  async function acceptPreventivoSimple(preventivoId: string) {
    try {
      const { error } = await supabase
        .from('preventivi')
        .update({ status: 'accettato', updated_at: new Date().toISOString() })
        .eq('id', preventivoId)
      if (error) throw error
      appendPreventivoEvent(preventivoId, 'preventivo_accettato_template_only', { detail: 'collaboratore template-only' })
      toast.success('Preventivo segnato come accettato')
      await loadPreventivi()
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err)
      toast.error('Errore: ' + msg)
    }
  }

  async function confirmAccept(args: {
    preventivo: { id: string; vehicle_name: string; pickup_date: string; dropoff_date: string; total_final: number | null }
    customer_id: string
    payment_method: string
    payment_status: 'pending' | 'paid'
    amount_paid_eur: number
    confirm_booking: boolean
    second_driver?: SecondoGuidatoreArgs | null
    guarantors?: GaranteArgs[]
    // 17/09/2026: autorizzazione del cliente al prelievo Credit Wallet,
    // gia' nel formato di booking_details (vuota se il metodo non e' il wallet).
    wallet_booking_details?: Record<string, unknown>
  }) {
    const { preventivo, customer_id, payment_method, payment_status, amount_paid_eur, confirm_booking } = args
    const secondoGuidatore = args.second_driver || null
    const garanti = (args.guarantors || []).filter(g => (g.nome_cognome || '').trim() !== '')

    const p = preventivi.find(x => x.id === preventivo.id)
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const c = customers.find((x: any) => x.id === customer_id)
    if (!p || !c) {
      throw new Error('Preventivo o cliente non trovato in cache')
    }

    const customerName = c.full_name || `${c.nome || ''} ${c.cognome || ''}`.trim() || c.ragione_sociale || 'Cliente'
    const customerEmail = c.email || ''
    const customerPhone = c.telefono || c.phone || p.customer_phone || ''

    // bookings.price_total stores cents (INTEGER); convert from euros.
    // BUG FIX 2026-05-18: usa total_final || subtotal come fallback per
    // proteggersi da preventivi vecchi/abbozzati dove total_final e' null.
    // Prima la conversione salvava price_total = 0 → la fattura post-pagamento
    // veniva generata a 0 EUR (anche se il cliente aveva effettivamente
    // pagato il link Nexi col totale corretto).
    const eurToCents = (eur: number) => Math.round((eur || 0) * 100)
    // 19/09/2026: il metodo di pagamento si sceglie QUI, non sul preventivo:
    // la maggiorazione contanti si applica al momento della conversione, con
    // la stessa funzione usata dalle prenotazioni.
    const totalCents = eurToCents(
      totaleConContanti(p.total_final || (p as { subtotal?: number }).subtotal || 0, payment_method, pctContanti)
    )
    // 2026-08-10 (roadmap #43, "avviso sempre, blocco mai"): un preventivo a
    // 0 EUR non e' sempre un errore — esiste il preventivo di cortesia o
    // l'omaggio deciso dalla direzione. Prima era un muro; ora si avvisa e si
    // procede con autorizzazione OTP.
    if (totalCents <= 0 && !convOverride.hasOverride('preventivo_converti_totale_zero')) {
      toast.error('Totale del preventivo a 0 EUR: convertirlo richiede l\'autorizzazione della direzione.', { duration: 9000 })
      convOverride.requestOverride(
        'preventivo_converti_totale_zero',
        `Convertire in prenotazione il preventivo di ${(p as { customer_name?: string }).customer_name || 'cliente'} con totale 0 EUR: la prenotazione nascerebbe senza importo da incassare.`
      )
      return
    }
    // 2026-05-18: payment_status "paid" e' una delle TRE varianti pagate
    // (paid | completed | succeeded). Wallet usa 'succeeded', Nexi usa
    // 'completed', "Segna pagato" usa 'paid'. Senza questa tripletta i
    // preventivi convertiti via wallet/nexi non risultavano pagati nel
    // booking creato → fattura/contratto trigger gates fallivano.
    const PAID_STATUSES = ['paid', 'completed', 'succeeded'] as const
    const isPaid = (PAID_STATUSES as readonly string[]).includes(String(payment_status))
    const paidCents = isPaid ? totalCents : eurToCents(amount_paid_eur)

    // 2026-05-23: preserva il km che il cliente ha visto sul preventivo.
    // Il preventivo ha km_limit + unlimited_km gia' calcolati dalla
    // pagina Preventivi (line 1641-1643, include pacchetti KM extra).
    // Se non e' presente sul row, fallback a 0 — meglio che ricalcolare
    // con la config corrente (che potrebbe essere cambiata dal momento
    // del quote).
    const preventivoKmLimit = p.unlimited_km
      ? 'Illimitati'
      : (typeof p.km_limit === 'number' && p.km_limit > 0 ? p.km_limit : 0)
    const preventivoUnlimited = !!p.unlimited_km || (p.unlimited_km_total || 0) > 0

    // Luogo ritiro/riconsegna — se il preventivo non ha un indirizzo, default
    // all'ufficio DR7 (Viale Marconi 229, Cagliari). 'domicilio' usa l'indirizzo
    // custom. Stessa logica del messaggio preventivo (vedi ~riga 2456).
    const pExtras = (p.extras_detail || {}) as Record<string, unknown>
    const resolvePreventivoLoc = (locId: unknown, customAddr: unknown): string => {
      const loc = String(locId || 'dr7_office')
      if (loc === 'domicilio') return String(customAddr || 'Domicilio')
      return LOCATIONS.find(l => l.value === loc)?.label || loc
    }
    const pickupLocationLabel = resolvePreventivoLoc(pExtras.pickup_location, pExtras.delivery_address)
    const dropoffLocationLabel = resolvePreventivoLoc(pExtras.dropoff_location, pExtras.pickup_address)

    const bookingPayload = {
      // user_id satisfies the bookings_user_or_guest_check constraint
      // (existing ConvertPreventivoModal does the same).
      user_id: customer_id,
      // Come alla creazione: su Mare/Aria/Soggiorni la colonna resta NULL
      // (riferisce la flotta auto) e l'id del mezzo va in booking_details.
      vehicle_id: isAltroBusiness ? null : p.vehicle_id,
      vehicle_name: p.vehicle_name,
      vehicle_plate: p.vehicle_plate,
      pickup_date: p.pickup_date,
      dropoff_date: p.dropoff_date,
      pickup_location: pickupLocationLabel,
      dropoff_location: dropoffLocationLabel,
      price_total: totalCents,
      currency: 'EUR',
      // "Conferma Prenotazione" (red box) → status 'confirmed' anche se Da
      // Saldare: in calendario appare in rosso col nome cliente e il cron
      // cancel-unpaid-nexi-bookings (filtra status='pending') la ignora.
      status: (isPaid || confirm_booking) ? 'confirmed' : 'pending',
      payment_status,
      payment_method,
      amount_paid: paidCents,
      // 2026-07-18: porta la CAUZIONE scelta nel preventivo (Reparto Cauzione)
      // sulla prenotazione. deposit_amount è in EURO come nelle prenotazioni
      // create da ReservationsTab (parseFloat, non centesimi). Se No Cauzione,
      // resta 0.
      deposit_amount: (p.no_cauzione_total || 0) > 0 ? 0 : (Number(p.deposit_amount) || 0),
      // La prenotazione nasce nel business del preventivo: convertendo un
      // preventivo del Mare deve finire fra le prenotazioni del Mare.
      service_type: biz === 'rental' ? 'rental' : biz,
      vehicle_type: biz === 'boat_rental' ? 'boat' : biz === 'heli_rental' ? 'helicopter' : biz === 'stay_rental' ? 'stay' : 'car',
      booking_source: 'admin',
      // 2026-05-23: NON aggiungere km_limit/unlimited_km al top-level
      // della insert su bookings — quelle colonne NON esistono nello
      // schema (PostgREST: "Could not find the 'km_limit' column of
      // 'bookings' in the schema cache"). Il dato resta dentro
      // booking_details (vedi qui sotto), che e' la source of truth
      // per ReservationsTab / generate-contract / generate-invoice.
      customer_name: customerName,
      customer_email: customerEmail,
      customer_phone: customerPhone,
      booking_details: {
        ...(args.wallet_booking_details || {}),
        from_preventivo: p.id,
        source: 'admin_preventivo_accept',
        // Mezzo del catalogo: il calendario e i report lo cercano qui.
        ...(isAltroBusiness
          ? { vehicle_id: (p.extras_detail as Record<string, unknown> | null)?.asset_id || p.vehicle_id || null }
          : {}),
        // Segna la conferma manuale (red box) così la regola anti-duplicato
        // della conferma noleggio funziona come in ReservationsTab e la
        // booking resta confermata in calendario.
        manually_confirmed: !!confirm_booking || isPaid,
        customer: {
          fullName: customerName,
          email: customerEmail,
          phone: customerPhone,
          id: customer_id,
          customerId: customer_id,
        },
        amountPaid: paidCents,
        insurance_option: p.insurance_option,
        rental_days: p.rental_days,
        km_limit: preventivoKmLimit,
        unlimited_km: preventivoUnlimited,
        // Preserva i pacchetti km eventualmente selezionati al quote
        km_packages: (p.extras_detail as { km_packages?: Record<string, number> } | null)?.km_packages || undefined,
        // Itinerario a tappe quotato: segue la prenotazione, cosi' il percorso
        // (tappe, km, tempo, costo) non si perde alla conversione.
        itinerario: (pExtras.itinerario && typeof pExtras.itinerario === 'object') ? pExtras.itinerario : undefined,
        no_cauzione: (p.no_cauzione_total || 0) > 0,
        // L'accordo sulla Kasko preso in fase di preventivo segue la
        // prenotazione: il contratto stampera' quei numeri, non il listino.
        kasko_una_volta: pExtras.kasko_una_volta || null,
        include_lavaggio: (p.lavaggio_fee || 0) > 0,
        driver_tier: p.driver_tier,
        // 2026-05-18: persist No Cauzione fields so contract gen
        // (signature-complete.ts) and WhatsApp notifications
        // (send-whatsapp-notification.ts) can display the surcharge
        // — both read booking_details.depositOption + noDepositSurcharge.
        depositOption: (p.no_cauzione_total || 0) > 0 ? 'no_deposit' : null,
        noDepositSurcharge: Number(p.no_cauzione_total) || 0,
        no_cauzione_surcharge_per_day: Number(p.no_cauzione_daily) || 0,
        deposit_status: (p.no_cauzione_total || 0) > 0 ? 'no_cauzione' : 'da_incassare',
        // 2026-07-18: importo cauzione (EURO) dal Reparto Cauzione del preventivo.
        // Letto da ReservationsTab (Cauzione:) e da contratto/fattura.
        deposit: (p.no_cauzione_total || 0) > 0 ? 0 : (Number(p.deposit_amount) || 0),
        // 09/09/2026: secondo guidatore e garanti scelti alla conversione.
        // Stessa forma di ReservationsTab, cosi' generate-contract riempie i
        // campi SecondDriver*/garante_N_* e signature-init crea un link di
        // firma per ognuno senza altro codice.
        second_driver: secondoGuidatore ? {
          customer_id: secondoGuidatore.customer_id || null,
          name: secondoGuidatore.name,
          surname: secondoGuidatore.surname,
          codice_fiscale: secondoGuidatore.codice_fiscale,
          sesso: secondoGuidatore.sesso,
          indirizzo: secondoGuidatore.indirizzo,
          cap: secondoGuidatore.cap,
          citta: secondoGuidatore.citta,
          provincia: secondoGuidatore.provincia,
          birth_date: secondoGuidatore.birth_date || null,
          birth_place: secondoGuidatore.birth_place,
          birth_provincia: secondoGuidatore.birth_provincia,
          phone: secondoGuidatore.phone,
          email: secondoGuidatore.email,
          license_type: secondoGuidatore.license_type,
          license_number: secondoGuidatore.license_number,
          license_issued_by: secondoGuidatore.license_issued_by,
          license_issue_date: secondoGuidatore.license_issue_date || null,
          license_expiry: secondoGuidatore.license_expiry || null,
        } : null,
        garante_count: garanti.length,
        guarantors: garanti.map((g, i) => ({
          index: i + 1,
          [`garante_${i + 1}_nome_cognome`]: g.nome_cognome,
          [`garante_${i + 1}_codice_fiscale`]: g.codice_fiscale,
          [`garante_${i + 1}_sesso`]: g.sesso,
          [`garante_${i + 1}_indirizzo`]: g.indirizzo,
          [`garante_${i + 1}_cap`]: g.cap,
          [`garante_${i + 1}_citta`]: g.citta,
          [`garante_${i + 1}_provincia`]: g.provincia,
          [`garante_${i + 1}_data_nascita`]: g.data_nascita || null,
          [`garante_${i + 1}_citta_nascita`]: g.citta_nascita,
          [`garante_${i + 1}_provincia_nascita`]: g.provincia_nascita,
          [`garante_${i + 1}_telefono`]: g.telefono,
          [`garante_${i + 1}_email`]: g.email,
        })),
      },
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
      booked_at: new Date().toISOString(),
    }

    const { data: inserted, error: insertErr } = await supabase
      .from('bookings')
      .insert(bookingPayload)
      .select('id')
      .single()
    if (insertErr) throw new Error(`Creazione prenotazione fallita: ${insertErr.message}`)

    const preventivoUpdate: Record<string, unknown> = {
      status: 'accettato',
      booking_id: inserted?.id,
      customer_name: customerName,
      updated_at: new Date().toISOString(),
    }
    let { error: updErr } = await supabase
      .from('preventivi')
      .update({ ...preventivoUpdate, customer_id })
      .eq('id', p.id)
    if (updErr && /customer_id/i.test(updErr.message)) {
      const retry = await supabase.from('preventivi').update(preventivoUpdate).eq('id', p.id)
      updErr = retry.error
    }
    if (updErr) {
      console.warn('[Preventivi] Booking creato ma update preventivo fallito:', updErr.message)
    }

    appendPreventivoEvent(p.id, 'preventivo_convertito', { detail: inserted?.id || '' })
    logAdminAction('preventivo_accepted', 'preventivo', p.id, {
      booking_id: inserted?.id,
      vehicle: p.vehicle_name,
      customer: customerName,
      payment_method,
      payment_status,
      amount_paid_eur,
      total: p.total_final,
    })

    // If admin chose Pay by Link Nexi, generate it and send to customer via
    // WhatsApp using the same flow as ReservationsTab "Da saldare".
    // BUG FIX 2026-05-18: usa il matcher tollerante invece dello literal
    // "Pay by Link Nexi" che mai matchava il label reale ("Nexi - Pay by
    // Link" da Centralina Pro). Risultato: nessun link generato quando
    // l'admin convertiva un preventivo selezionando Nexi pay-by-link.
    if (isNexiPayByLink(payment_method) && payment_status === 'pending' && inserted?.id) {
      try {
        const totalEur = p.total_final ?? 0
        const remainingEur = Math.max(0, totalEur - amount_paid_eur)
        if (remainingEur <= 0) {
          toast('Totale gia\' coperto: nessun link generato.')
        } else {
          const linkRes = await authFetch('/.netlify/functions/nexi-pay-by-link', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              bookingId: inserted.id,
              amount: remainingEur,
              customerEmail,
              customerName,
              description: `Noleggio DR7 - ${p.vehicle_name} - ${customerName}`,
              expirationHours: 1,
            }),
          })
          const linkData = await linkRes.json().catch(() => ({} as Record<string, unknown>))

          if (linkRes.ok && (linkData as { paymentUrl?: string }).paymentUrl) {
            const paymentUrl = (linkData as { paymentUrl: string }).paymentUrl
            const orderId = (linkData as { orderId?: string }).orderId
            const expiresAt = (linkData as { expiresAt?: string }).expiresAt
            // Update booking_details with link info (same shape as ReservationsTab)
            await supabase.from('bookings').update({
              booking_details: {
                ...bookingPayload.booking_details,
                nexi_payment_link: paymentUrl,
                nexi_order_id: orderId || null,
                payment_link_expires_at: expiresAt || null,
                payment_link_created_at: new Date().toISOString(),
              }
            }).eq('id', inserted.id)

            if (!customerPhone) {
              toast(`Link generato ma cliente senza numero: ${paymentUrl}`, { duration: 12000 })
            } else {
              const waRes = await fetch('/.netlify/functions/send-whatsapp-notification', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                  customPhone: customerPhone,
                  // 2026-05-23: era 'payment_link_customer' SENZA booking
                  // context. Risultato: il resolver non trovava nessun
                  // pro_* con handled_events corretti + service_type
                  // ranking, e tornava skipped. ReservationsTab (linea
                  // 5730) passa esattamente lo stesso shape e funziona,
                  // quindi qui replichiamo: booking con service_type +
                  // templateKey legacy che il resolver alias-a a
                  // pro_richiesta_pagamento.
                  booking: {
                    id: inserted.id,
                    service_type: 'car_rental',
                  },
                  templateKey: 'payment_link_customer',
                  templateVars: {
                    '{customer_name}': customerName,
                    '{nome}': customerName.split(' ')[0] || 'Cliente',
                    '{booking_id}': inserted.id.substring(0, 8).toUpperCase(),
                    '{booking_ref}': inserted.id.substring(0, 8).toUpperCase(),
                    '{total}': remainingEur.toFixed(2),
                    '{amount}': remainingEur.toFixed(2),
                    '{importo}': remainingEur.toFixed(2),
                    '{payment_link}': paymentUrl,
                    '{link}': paymentUrl,
                    '{expiry}': '1 ora',
                  }
                })
              })
              const waJson = await waRes.json().catch(() => ({} as Record<string, unknown>))
              const skipped = (waJson as { skipped?: boolean }).skipped
              if (skipped) {
                toast.error('Link creato ma template "pro_richiesta_pagamento" mancante o disattivato in Messaggi di Sistema Pro — non inviato.', { duration: 10000 })
              } else if (!waRes.ok) {
                toast.error(`Link creato ma invio WhatsApp fallito: ${(waJson as { message?: string }).message || waRes.status}`, { duration: 10000 })
              } else {
                toast.success('Pay by Link generato e inviato al cliente via WhatsApp')
              }
            }
          } else {
            const errMsg = (linkData as { error?: string; message?: string }).error || (linkData as { message?: string }).message || `HTTP ${linkRes.status}`
            toast.error('Errore generazione Pay by Link: ' + errMsg, { duration: 10000 })
          }
        }
      } catch (linkErr: unknown) {
        const msg = linkErr instanceof Error ? linkErr.message : String(linkErr)
        toast.error('Errore Pay by Link: ' + msg, { duration: 10000 })
      }
    }

    // ─── "Conferma": invia tutto come una prenotazione ──────────────────────
    // Stessa pipeline di ReservationsTab quando "Conferma Prenotazione" è
    // spuntata (o l'accettazione è già Pagata): conferma WhatsApp al cliente,
    // notifica admin, contratto PDF + link di firma, e fattura + DR7 Privilege
    // se pagata. Per Da Saldare + Nexi il link di pagamento è già partito sopra
    // (dual message conferma + link).
    if ((confirm_booking || isPaid) && inserted?.id) {
      const bookingId = inserted.id
      const ref = bookingId.substring(0, 8).toUpperCase()
      const firstName = customerName.split(' ')[0] || 'Cliente'
      const fmtDate = (iso: string) => { try { return new Date(iso).toLocaleDateString('it-IT', { timeZone: 'Europe/Rome' }) } catch { return iso } }
      const fmtTime = (iso: string) => { try { return new Date(iso).toLocaleTimeString('it-IT', { hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Rome' }) } catch { return '' } }
      const payStatusLabel = isPaid ? 'Pagato' : 'Da saldare'
      const templateVars: Record<string, string> = {
        '{customer_name}': customerName,
        '{nome}': firstName,
        '{booking_id}': ref,
        '{booking_ref}': ref,
        '{vehicle_name}': p.vehicle_name || '',
        '{plate}': p.vehicle_plate || '',
        '{pickup_date}': fmtDate(p.pickup_date),
        '{pickup_time}': fmtTime(p.pickup_date),
        '{dropoff_date}': fmtDate(p.dropoff_date),
        '{dropoff_time}': fmtTime(p.dropoff_date),
        '{pickup_location}': pickupLocationLabel,
        '{dropoff_location}': dropoffLocationLabel,
        '{insurance}': (rentalConfig ? getInsuranceOptionById(rentalConfig, p.insurance_option || '')?.name : null) || '',
        '{km_info}': preventivoUnlimited ? 'Illimitati' : (preventivoKmLimit && preventivoKmLimit !== 'Illimitati' ? `${preventivoKmLimit} km` : 'Illimitati'),
        '{total}': (p.total_final ?? totalCents / 100).toFixed(2),
        '{payment_method}': payment_method,
        '{payment_status}': payStatusLabel,
        '{payment_info}': payment_method ? `${payment_method} · ${payStatusLabel}` : payStatusLabel,
        '{pagamento}': payment_method ? `${payment_method} · ${payStatusLabel}` : payStatusLabel,
        '{deposit}': '€0',
        '{notes}': '',
        '{payment_link}': '',
        '{link}': '',
        '{expiry}': '1 ora',
      }

      // 1) Conferma WhatsApp — rental_new_customer (pagato) oppure
      //    booking_confirmed_da_saldare (da saldare), come ReservationsTab.
      //    09/09/2026: la conferma va a TUTTI quelli che stanno sul contratto
      //    (intestatario, secondo guidatore, garanti), non solo al cliente.
      //    Doppioni tolti sul numero normalizzato: spesso il garante lascia lo
      //    stesso telefono del guidatore.
      {
        const tplKey = isPaid ? 'rental_new_customer' : 'booking_confirmed_da_saldare'
        const destinatari: string[] = []
        const visti = new Set<string>()
        const aggiungi = (tel: string | null | undefined) => {
          const pulito = String(tel || '').replace(/\D/g, '')
          if (pulito.length < 8 || visti.has(pulito)) return
          visti.add(pulito)
          destinatari.push(String(tel))
        }
        aggiungi(customerPhone)
        aggiungi(secondoGuidatore?.phone)
        garanti.forEach(g => aggiungi(g.telefono))
        for (const tel of destinatari) {
          fetch('/.netlify/functions/send-whatsapp-notification', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              customPhone: tel,
              booking: {
                id: bookingId,
                service_type: 'car_rental',
                vehicle_name: p.vehicle_name,
                vehicle_plate: p.vehicle_plate,
                pickup_location: pickupLocationLabel,
                dropoff_location: dropoffLocationLabel,
                price_total: totalCents,
              },
              templateKey: tplKey,
              templateVars,
            }),
          }).catch(() => {})
        }
      }

      // 2) Notifica admin (opt-in → admin_whatsapp_phone server-side)
      fetch('/.netlify/functions/send-whatsapp-notification', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          notifyAdmin: true,
          booking: {
            id: bookingId,
            service_type: 'car_rental',
            isEdit: false,
            customer_name: customerName,
            customer_email: customerEmail,
            customer_phone: customerPhone,
            vehicle_name: p.vehicle_name,
            pickup_date: p.pickup_date,
            dropoff_date: p.dropoff_date,
            pickup_location: pickupLocationLabel,
            dropoff_location: dropoffLocationLabel,
            price_total: totalCents,
            payment_status,
            payment_method,
          },
        }),
      }).catch(() => {})

      // 3) Contratto PDF + link di firma
      try {
        const cRes = await authFetch('/.netlify/functions/generate-contract', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          // Scheda cliente incompleta: il server non stampa un contratto a
          // meta' e dice cosa manca. Qui la prenotazione e' gia' creata, quindi
          // si avvisa e si rimanda a Prenotazioni, dove la scheda si completa.
          body: JSON.stringify({ bookingId, verificaDati: true }),
        })
        if (cRes.status === 422) {
          const d = await cRes.json().catch(() => ({} as { error?: string }))
          toast.error(
            `Prenotazione creata, contratto NON generato. ${d.error || 'Dati cliente mancanti.'} Completa la scheda da Prenotazioni e rigenera.`,
            { duration: 14000 },
          )
        } else if (cRes.ok) {
          const { data: contractRow } = await supabase
            .from('contracts')
            .select('id')
            .eq('booking_id', bookingId)
            .order('created_at', { ascending: false })
            .limit(1)
            .maybeSingle()
          if (contractRow?.id) {
            await fetch('/.netlify/functions/signature-init', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ contractId: contractRow.id, bookingId }),
            }).catch(() => {})
          }
        } else {
          console.warn('[Preventivi] generate-contract non ok:', cRes.status)
        }
      } catch (cErr) {
        console.error('[Preventivi] contratto/firma fallito:', cErr)
      }

      // 4) Fattura + DR7 Privilege — solo se pagata
      if (isPaid) {
        authFetch('/.netlify/functions/generate-invoice-from-booking', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ bookingId, includeIVA: true }),
        }).catch(() => {})
        authFetch('/.netlify/functions/trigger-dr7-privilege', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ bookingId, kind: 'noleggio' }),
        }).catch(() => {})
      }
    }

    loadPreventivi()
    toast.success(`Prenotazione creata · ${customerName}`)
  }

  async function confirmReject(args: { preventivo: { id: string; vehicle_name: string }; motivo: 'cauzione' | 'prezzo'; note: string }) {
    const updates: Record<string, unknown> = {
      status: 'rifiutato',
      motivo_rifiuto: args.motivo,
    }
    if (args.note.trim()) updates.motivo_rifiuto_note = args.note.trim()
    const { error } = await supabase.from('preventivi').update(updates).eq('id', args.preventivo.id)
    if (error) {
      toast.error(`Errore: ${error.message}`)
      return
    }
    loadPreventivi()
    toast.success(`Preventivo rifiutato (motivo: ${args.motivo})`)
  }

  const toggleSort = (field: typeof sortField) => {
    if (sortField === field) setSortDir(d => d === 'asc' ? 'desc' : 'asc')
    else { setSortField(field); setSortDir('desc') }
  }
  const sortArrow = (field: typeof sortField) => sortField === field ? (sortDir === 'asc' ? ' ▲' : ' ▼') : ''

  // Il filtro non sta piu' qui: stato, giorno, periodo, ricerca e
  // ordinamento li applica il database (`queryPreventivi`). Quello che c'e'
  // in `preventivi` E' gia' la pagina da disegnare.

  // ─── Eliminazione: selezione, conferma, esecuzione ──────────────────────
  const ELIM_OTP_CODE = 'preventivo_elimina'

  // La selezione vive sulle righe visibili. Se l'admin cambia filtro o
  // ricerca, le spunte rimaste fuori schermo verrebbero cancellate senza che
  // nessuno le veda piu': si purgano.
  // Cambiare filtro o ricerca cambia l'insieme sotto le spunte: si azzerano,
  // senno' si cancellerebbero righe che nessuno vede piu'. Cambiare PAGINA
  // invece le conserva: la selezione attraversa le pagine.
  useEffect(() => {
    setSelezionatiElim(prev => (prev.size === 0 ? prev : new Set()))
  }, [ricerca, statusFilter, dateFilter, dateRange.from, dateRange.to])

  const toggleSelezioneElim = (id: string) => {
    setSelezionatiElim(prev => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id); else next.add(id)
      return next
    })
  }

  /** Apre la conferma. Nessuna cancellazione parte da qui. */
  const chiediEliminazione = (ids: string[], titolo: string, dettaglio: string) => {
    if (ids.length === 0) return
    setConfermaElim({ ids, titolo, dettaglio })
  }

  /** Riepilogo mostrato nella conferma e spedito nella mail OTP alla direzione. */
  const rigaRiepilogoElim = (p: Preventivo) =>
    `${p.vehicle_name}${p.vehicle_plate ? ` (${p.vehicle_plate})` : ''} — ${p.customer_name || p.customer_phone || 'senza cliente'} — ${STATUS_LABELS[p.status] || p.status} — € ${formatEur(p.total_final || p.subtotal)}`

  /**
   * Cancellazione definitiva. Chiamata dal bottone di conferma e ri-chiamata
   * dallo useEffect qui sotto quando l'OTP viene approvato (la modale non
   * riprende da sola il flusso interrotto).
   */
  async function eseguiEliminazione() {
    const target = confermaElim
    if (!target || eliminandoRef.current) return

    if (!elimOverride.hasOverride(ELIM_OTP_CODE)) {
      // requestOverride ritorna true quando il gate e' bypassato (direzione,
      // toggle role:bypass-otp, o OTP disattivato in Gestione OTP): in quel
      // caso si prosegue subito. Se ritorna false ha aperto la modale e
      // bisogna fermarsi qui: ci ripensa lo useEffect dopo l'approvazione.
      const bypassato = elimOverride.requestOverride(
        ELIM_OTP_CODE,
        target.ids.length === 1
          ? 'Eliminazione definitiva di un preventivo.'
          : `Eliminazione definitiva di ${target.ids.length} preventivi.`,
        { audit: `preventivo_elimina_${target.ids.length}_${Date.now()}` }
      )
      if (!bypassato) return
    }

    eliminandoRef.current = true
    setEliminando(true)
    try {
      // A chunk di 100: l'id list finisce nell'URL della DELETE PostgREST e
      // 400+ uuid sfondano il limite di lunghezza della request.
      const chunks: string[][] = []
      for (let i = 0; i < target.ids.length; i += 100) chunks.push(target.ids.slice(i, i + 100))
      const eliminati: string[] = []
      for (const chunk of chunks) {
        const { error } = await supabase.from('preventivi').delete().in('id', chunk)
        if (error) {
          // Parziale: quello che e' passato e' passato, si aggiorna la lista
          // con i chunk andati a buon fine e si dice quanti ne restano.
          if (eliminati.length > 0) {
            const rimossi = new Set(eliminati)
            setPreventivi(prev => prev.filter(p => !rimossi.has(p.id)))
            setSelezionatiElim(prev => new Set([...prev].filter(id => !rimossi.has(id))))
          }
          throw error
        }
        eliminati.push(...chunk)
      }

      const rimossi = new Set(eliminati)
      const snapshot = preventivi.filter(p => rimossi.has(p.id))
      setPreventivi(prev => prev.filter(p => !rimossi.has(p.id)))
      setSelezionatiElim(prev => new Set([...prev].filter(id => !rimossi.has(id))))
      if (selectedRowId && rimossi.has(selectedRowId)) setSelectedRowId(null)
      setListPage(1)

      logAdminAction('delete_preventivi', 'preventivo', eliminati[0] || 'bulk', {
        count: eliminati.length,
        ids: eliminati,
        contesto: target.titolo,
        righe: snapshot.map(rigaRiepilogoElim),
        admin_email: adminEmail || 'unknown',
      })
      await elimOverride.consumeAllOverrides(eliminati[0])

      toast.success(eliminati.length === 1 ? 'Preventivo eliminato' : `${eliminati.length} preventivi eliminati`)
      setConfermaElim(null)
    } catch (e) {
      console.error('[PreventiviTab] eliminazione fallita:', e)
      const msg = (e as { message?: string })?.message || ''
      toast.error(
        /policy|permission|row-level/i.test(msg)
          ? "Eliminazione rifiutata dal database: serve un account di direzione."
          : `Errore eliminazione: ${msg || 'riprova'}`,
        { duration: 9000 }
      )
    } finally {
      eliminandoRef.current = false
      setEliminando(false)
    }
  }

  // Ripresa dopo l'OTP: la modale approva e si chiude, ma il flusso era
  // stato interrotto a meta'. Qui riparte da solo, senza far ri-cliccare.
  useEffect(() => {
    if (!confermaElim) return
    if (!elimOverride.overrideCodes.has(ELIM_OTP_CODE)) return
    if (eliminandoRef.current) return
    void eseguiEliminazione()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [elimOverride.overrideCodes, confermaElim])

  /**
   * La pagina che va davvero a schermo (02/09/2026).
   *
   * La tabella grande era gia' paginata, ma le card per telefono (`sm:hidden`)
   * ridisegnavano l'elenco INTERO: nascoste dal CSS, presenti nel DOM. Ora le
   * due viste mostrano le stesse dieci righe.
   */
  const totalePagine = Math.max(1, Math.ceil(totalePreventivi / LIST_PAGE_SIZE))
  const paginaSicura = Math.min(listPage, totalePagine)
  const righePagina = preventivi

  // Cancellando righe le pagine possono diventare meno: se si resta su una
  // pagina che non esiste piu' il server risponde vuoto e la lista sembra
  // sparita. Si torna sull'ultima pagina buona.
  useEffect(() => {
    if (listPage > totalePagine) setListPage(totalePagine)
  }, [listPage, totalePagine])

  // ─── RENDER ─────────────────────────────────────────────────────────────

  // ═══ LIST VIEW ═══
  if (view === 'list') {
    return (
      <div className="space-y-2">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
          <h2 className="text-lg font-bold text-theme-text-primary">Preventivi</h2>
          <Button onClick={() => { resetForm(); setEditingId(null); setView('form') }}>+ Nuovo Preventivo</Button>
        </div>

        {/* Search box + filtro per data esatta di creazione */}
        <div className="flex flex-col sm:flex-row gap-2">
          <BarraRicerca
            className="flex-1 min-w-0"
            value={searchQuery}
            onChange={setSearchQuery}
            placeholder="Cerca nome, telefono, modello (es. Huracan), targa, categoria..."
          />
          <div className="flex items-center gap-2">
            <label htmlFor="preventivi-date-filter" className="text-xs text-theme-text-muted whitespace-nowrap">Data:</label>
            <EuropeanDateInput
              id="preventivi-date-filter"
              value={dateFilter}
              onChange={(__v: string) => setDateFilter(__v)}
              className="bg-theme-bg-secondary border border-theme-border rounded-lg px-3 py-2 text-sm text-theme-text-primary focus:outline-none focus:ring-2 focus:ring-dr7-gold/40"
              title="Mostra solo i preventivi creati in questo giorno (Europe/Rome)"
            />
            {dateFilter && (
              <button
                type="button"
                onClick={() => setDateFilter('')}
                className="text-xs text-theme-text-muted hover:text-theme-text-primary px-2"
                aria-label="Pulisci data"
              >
                ×
              </button>
            )}
          </div>
        </div>
        {/* 2026-06-01: filtro periodo Da/A — created_at in Europe/Rome */}
        <div className="mb-4">
          <DateRangeFilter value={dateRange} onChange={setDateRange} />
        </div>
        {/* Subtab Switch — nascosto per collaboratori (hanno solo
            `reservations-preventivi`) e quando admin ha spuntato
            `hide:richieste-no-cauzione` per quell'operatore. */}
        {/* 2026-08-24: "Richieste No Cauzione" nasce dalle prenotazioni del
            Noleggio Terra (cauzione auto). Su Mare, Aria e Soggiorni non
            esiste: mostrarla vorrebbe dire far comparire dati di Terra
            dentro un altro business. */}
        {!isAltroBusiness && !isPreventivoOnly && !hideRichiesteNoCauzione && (() => {
          const pendingCount = noCauzioneRequests.filter((b: any) => b.booking_details?.no_cauzione_status === 'pending').length
          return (
            <div className="flex gap-1 bg-theme-bg-tertiary rounded-lg p-0.5">
              <button onClick={() => setStatusFilter('all')} className={`flex-1 py-1.5 px-3 rounded-md text-[12px] font-semibold transition-colors ${statusFilter !== '__no_cauzione__' ? 'bg-dr7-gold text-white' : 'text-theme-text-muted hover:text-theme-text-primary'}`}>
                Preventivi <span className="opacity-70 font-mono ml-0.5">({totalePreventivi})</span>
              </button>
              <button onClick={() => setStatusFilter('__no_cauzione__')} className={`flex-1 py-1.5 px-3 rounded-md text-[12px] font-semibold transition-colors relative ${statusFilter === '__no_cauzione__' ? 'bg-dr7-gold text-white' : 'text-theme-text-muted hover:text-theme-text-primary'}`}>
                Richieste No Cauzione
                {pendingCount > 0 && <span className="ml-1.5 px-1.5 py-0.5 text-[10px] rounded-full bg-red-500 text-white font-bold">{pendingCount}</span>}
              </button>
            </div>
          )
        })()}

        {/* ═══ NO CAUZIONE SUBTAB ═══ */}
        {statusFilter === '__no_cauzione__' && (() => {
          const ncStatusOf = (b: any) => (b.booking_details?.no_cauzione_status || 'pending') as 'pending' | 'approved' | 'rejected'
          const ncFiltered = noCauzioneRequests.filter((b: any) =>
            ncSubFilter === 'all' ? true : ncStatusOf(b) === ncSubFilter
          )
          const ncTotal = noCauzioneRequests.length
          const ncPending = noCauzioneRequests.filter((b: any) => ncStatusOf(b) === 'pending').length
          const ncApproved = noCauzioneRequests.filter((b: any) => ncStatusOf(b) === 'approved').length
          const ncRejected = noCauzioneRequests.filter((b: any) => ncStatusOf(b) === 'rejected').length
          const pct = (n: number) => ncTotal > 0 ? `${(n / ncTotal * 100).toFixed(1).replace('.', ',')}% del totale` : '—'

          const ncPages = Math.max(1, Math.ceil(ncFiltered.length / LIST_PAGE_SIZE))
          const ncSafePage = Math.min(ncPage, ncPages)
          const ncRows = ncFiltered.slice((ncSafePage - 1) * LIST_PAGE_SIZE, ncSafePage * LIST_PAGE_SIZE)

          const initials = (name?: string | null) => {
            if (!name) return '??'
            const parts = name.trim().split(/\s+/).filter(Boolean)
            if (parts.length >= 2) return (parts[0][0] + parts[1][0]).toUpperCase()
            return name.slice(0, 2).toUpperCase()
          }
          const avatarPalettes = [
            'bg-rose-500/20 text-rose-300 ring-rose-500/40',
            'bg-amber-500/20 text-amber-300 ring-amber-500/40',
            'bg-blue-500/20 text-blue-300 ring-blue-500/40',
            'bg-emerald-500/20 text-emerald-300 ring-emerald-500/40',
            'bg-purple-500/20 text-purple-300 ring-purple-500/40',
            'bg-cyan-500/20 text-cyan-300 ring-cyan-500/40',
          ]
          const colorFor = (key: string) => {
            let h = 0
            for (let i = 0; i < key.length; i++) h = (h * 31 + key.charCodeAt(i)) | 0
            return avatarPalettes[Math.abs(h) % avatarPalettes.length]
          }
          const vehicleById = new Map(vehicles.map(v => [v.id, v]))
          const vehicleByName = new Map(vehicles.map(v => [v.display_name?.toLowerCase()?.trim() || '', v]))
          const resolveVehicle = (b: any) => {
            const vid = b.vehicle_id || b.booking_details?.vehicle_id || b.booking_details?.vehicle?.id
            if (vid && vehicleById.has(vid)) return vehicleById.get(vid)
            const vname = (b.vehicle_name || b.booking_details?.vehicle?.makeModel || '').toLowerCase().trim()
            return vname ? vehicleByName.get(vname) : undefined
          }
          const toneFor = (s: 'pending' | 'approved' | 'rejected') => {
            if (s === 'pending')  return { bg: 'bg-amber-500/15 text-amber-300 ring-amber-500/40', label: 'In attesa', sub: 'Da approvare', subColor: 'text-amber-300/80' }
            if (s === 'approved') return { bg: 'bg-emerald-500/15 text-emerald-300 ring-emerald-500/40', label: 'Approvata', sub: 'Cauzione esonerata', subColor: 'text-emerald-300/80' }
            return { bg: 'bg-rose-500/15 text-rose-300 ring-rose-500/40', label: 'Rifiutata', sub: 'Con sconto 5%', subColor: 'text-rose-300/80' }
          }

          const ncKpiCards: { key: 'all' | 'pending' | 'approved' | 'rejected'; label: string; value: number; sub: string; tone: string; iconBg: string; iconColor: string; ring: string; svg: React.ReactNode }[] = [
            { key: 'all', label: 'Tutte le Richieste', value: ncTotal, sub: 'Totale dal sito', tone: 'text-cyan-300', iconBg: 'bg-cyan-500/15', iconColor: 'text-cyan-300', ring: 'ring-cyan-500/30',
              svg: <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.8} d="M9 5H7a2 2 0 00-2 2v12a2 2 0 002 2h10a2 2 0 002-2V7a2 2 0 00-2-2h-2M9 5a2 2 0 002 2h2a2 2 0 002-2M9 5a2 2 0 012-2h2a2 2 0 012 2"/> },
            { key: 'pending', label: 'In Attesa', value: ncPending, sub: pct(ncPending), tone: 'text-amber-300', iconBg: 'bg-amber-500/15', iconColor: 'text-amber-300', ring: 'ring-amber-500/30',
              svg: <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.8} d="M12 8v4l3 3m6-3a9 9 0 11-18 0 9 9 0 0118 0z"/> },
            { key: 'approved', label: 'Approvate', value: ncApproved, sub: pct(ncApproved), tone: 'text-emerald-300', iconBg: 'bg-emerald-500/15', iconColor: 'text-emerald-300', ring: 'ring-emerald-500/30',
              svg: <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.2} d="M5 13l4 4L19 7"/> },
            { key: 'rejected', label: 'Rifiutate', value: ncRejected, sub: pct(ncRejected), tone: 'text-rose-300', iconBg: 'bg-rose-500/15', iconColor: 'text-rose-300', ring: 'ring-rose-500/30',
              svg: <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.2} d="M6 18L18 6M6 6l12 12"/> },
          ]

          const ncSel: any = ncSelectedId ? noCauzioneRequests.find((b: any) => b.id === ncSelectedId) : null

          return (
            <div className="space-y-2">
              {/* Panoramica */}
              <div className="grid grid-cols-2 md:grid-cols-4 gap-1.5">
                {ncKpiCards.map(c => {
                  const active = ncSubFilter === c.key
                  return (
                    <button
                      key={c.key}
                      type="button"
                      onClick={() => { setNcSubFilter(c.key); setNcPage(1) }}
                      className={`relative overflow-hidden text-left rounded-lg px-2.5 py-1.5 ring-1 transition-all bg-gradient-to-b from-theme-bg-secondary to-theme-bg-secondary/40 backdrop-blur-sm ${
                        active ? `${c.ring} ring-2 shadow-[0_0_18px_-10px_rgba(34,211,238,0.4)]` : `ring-theme-border ${c.ring.replace('/30', '/10')}`
                      }`}
                    >
                      <div className={`absolute -top-4 -right-4 w-14 h-14 ${c.iconBg} rounded-full blur-2xl pointer-events-none opacity-50`}/>
                      <div className="relative flex items-center gap-2">
                        <div className={`grid w-6 h-6 place-items-center rounded-md ring-1 ${c.iconBg} ${c.iconColor} ${c.ring} shrink-0`}>
                          <svg className="w-3 h-3" fill="none" stroke="currentColor" viewBox="0 0 24 24">{c.svg}</svg>
                        </div>
                        <div className="min-w-0 flex-1">
                          <p className={`text-[9px] uppercase tracking-[0.12em] font-bold ${c.tone} truncate leading-none`}>{c.label}</p>
                          <p className="text-base font-bold text-theme-text-primary tabular-nums leading-tight">{c.value}</p>
                        </div>
                      </div>
                      <p className="text-[9px] text-theme-text-muted/80 font-mono truncate relative mt-0.5">{c.sub}</p>
                    </button>
                  )
                })}
              </div>

              {/* Filter pills */}
              <div className="flex flex-wrap items-center gap-2 pt-1">
                {(['all', 'pending', 'approved', 'rejected'] as const).map(s => {
                  const count = s === 'all' ? ncTotal : s === 'pending' ? ncPending : s === 'approved' ? ncApproved : ncRejected
                  const labelMap = { all: 'Tutte', pending: 'In attesa', approved: 'Approvate', rejected: 'Rifiutate' }
                  const active = ncSubFilter === s
                  return (
                    <button
                      key={s}
                      onClick={() => { setNcSubFilter(s); setNcPage(1) }}
                      className={`px-3 py-1.5 rounded-lg text-[12px] font-semibold transition-colors ring-1 ${
                        active
                          ? 'bg-cyan-500/15 text-cyan-200 ring-cyan-500/40'
                          : 'bg-theme-bg-tertiary text-theme-text-muted ring-transparent hover:text-theme-text-primary hover:ring-theme-border'
                      }`}
                    >
                      {labelMap[s]} <span className="opacity-60 font-mono ml-1">({count})</span>
                    </button>
                  )
                })}
              </div>

              {/* List + side panel */}
              {noCauzioneLoading ? (
                <div className="flex items-center justify-center py-12"><div className="animate-spin rounded-full h-8 w-8 border-b-2 border-dr7-gold"></div></div>
              ) : ncFiltered.length === 0 ? (
                <p className="text-theme-text-muted text-center py-8">Nessuna richiesta No Cauzione</p>
              ) : (
                <div className={ncSelectedId ? 'lg:flex lg:gap-3 lg:items-start' : ''}>
                  {/* Side panel */}
                  {ncSel && (() => {
                    const status = ncStatusOf(ncSel)
                    const t = toneFor(status)
                    const v = resolveVehicle(ncSel)
                    const img = (v?.metadata && (v.metadata.image as string | undefined)) || null
                    const custName = ncSel.customer_name || ncSel.booking_details?.customer?.fullName || 'N/A'
                    const custPhone = ncSel.customer_phone || ncSel.booking_details?.customer?.phone || ''
                    const custEmail = ncSel.customer_email || ncSel.booking_details?.customer?.email || ''
                    const totalEur = (ncSel.price_total / 100).toFixed(2)
                    return (
                      <aside className="lg:w-[340px] lg:flex-shrink-0 lg:sticky lg:top-4 mb-3 lg:mb-0">
                        <div className="rounded-2xl bg-theme-bg-secondary/60 ring-1 ring-theme-border overflow-hidden">
                          <div className="relative h-32 bg-gradient-to-br from-theme-bg-tertiary to-theme-bg-secondary">
                            {img ? (
                              <img src={img} alt={ncSel.vehicle_name} className="w-full h-full object-cover" onError={(e) => { (e.currentTarget as HTMLImageElement).style.display = 'none' }}/>
                            ) : (
                              <div className="w-full h-full grid place-items-center text-theme-text-muted">
                                <svg className="w-12 h-12 opacity-30" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.2} d="M3 13l1-3a4 4 0 014-3h8a4 4 0 014 3l1 3v5a1 1 0 01-1 1h-2a1 1 0 01-1-1v-1H7v1a1 1 0 01-1 1H4a1 1 0 01-1-1v-5z"/></svg>
                              </div>
                            )}
                            <div className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/70 to-transparent p-3">
                              <div className="flex items-center gap-1.5 flex-wrap mb-0.5">
                                <span className="px-1.5 py-0.5 rounded text-[9px] font-bold uppercase bg-orange-600 text-white">No Cauzione</span>
                                <span className="px-1.5 py-0.5 rounded text-[9px] font-bold uppercase bg-blue-500/30 text-blue-200 ring-1 ring-blue-500/40">SITO</span>
                              </div>
                              <p className="text-sm font-bold text-white truncate drop-shadow">{ncSel.vehicle_name}</p>
                              {ncSel.vehicle_plate && <p className="text-[10px] font-mono text-white/80">{ncSel.vehicle_plate}</p>}
                            </div>
                            <button type="button" onClick={() => setNcSelectedId(null)} title="Chiudi" className="absolute top-2 right-2 grid w-7 h-7 place-items-center rounded-full bg-black/60 backdrop-blur text-white hover:bg-black/80 transition-colors">
                              <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.2} d="M6 18L18 6M6 6l12 12"/></svg>
                            </button>
                          </div>

                          <div className="p-3 space-y-3 max-h-[calc(100vh-280px)] overflow-y-auto">
                            <div className="flex items-center justify-between">
                              <span className={`px-2 py-1 rounded-md text-[10px] font-bold uppercase tracking-wider ring-1 ${t.bg}`}>{t.label}</span>
                              <span className="text-[10px] text-theme-text-muted font-mono">#{String(ncSel.id).slice(0, 8)}</span>
                            </div>

                            <div className="flex items-center gap-2.5 p-2.5 rounded-lg bg-theme-bg-tertiary/40 ring-1 ring-theme-border">
                              <div className={`grid w-9 h-9 place-items-center rounded-full text-[11px] font-bold ring-1 shrink-0 ${colorFor(custName || custPhone || ncSel.id)}`}>
                                {initials(custName)}
                              </div>
                              <div className="min-w-0 flex-1">
                                <p className="text-[12px] font-semibold text-theme-text-primary truncate">{custName}</p>
                                {custPhone && <p className="text-[10px] font-mono text-theme-text-muted truncate">{custPhone}</p>}
                                {custEmail && <p className="text-[10px] text-theme-text-muted truncate">{custEmail}</p>}
                              </div>
                            </div>

                            <div className="grid grid-cols-2 gap-2">
                              <div className="p-2.5 rounded-lg bg-theme-bg-tertiary/40 ring-1 ring-theme-border">
                                <p className="text-[9px] uppercase tracking-wider text-theme-text-muted font-bold">Pickup</p>
                                <p className="text-[12px] font-semibold text-theme-text-primary mt-0.5">
                                  {ncSel.pickup_date ? new Date(ncSel.pickup_date).toLocaleDateString('it-IT', { day: '2-digit', month: '2-digit', year: 'numeric', timeZone: 'Europe/Rome' }) : '—'}
                                </p>
                              </div>
                              <div className="p-2.5 rounded-lg bg-theme-bg-tertiary/40 ring-1 ring-theme-border">
                                <p className="text-[9px] uppercase tracking-wider text-theme-text-muted font-bold">Dropoff</p>
                                <p className="text-[12px] font-semibold text-theme-text-primary mt-0.5">
                                  {ncSel.dropoff_date ? new Date(ncSel.dropoff_date).toLocaleDateString('it-IT', { day: '2-digit', month: '2-digit', year: 'numeric', timeZone: 'Europe/Rome' }) : '—'}
                                </p>
                              </div>
                            </div>

                            <div className="p-2.5 rounded-lg bg-theme-bg-tertiary/40 ring-1 ring-theme-border">
                              <div className="flex items-center justify-between">
                                <span className="text-[10px] uppercase tracking-wider text-cyan-300 font-bold">Totale richiesta</span>
                                <span className="font-mono text-base text-cyan-300 font-bold tabular-nums">€ {totalEur}</span>
                              </div>
                              <p className="text-[10px] text-theme-text-muted mt-0.5">Cauzione esonerata se approvata</p>
                            </div>

                            {ncSel.booking_details?.rejection_discount_code && (
                              <div className="p-2.5 rounded-lg bg-rose-500/10 ring-1 ring-rose-500/30">
                                <p className="text-[9px] uppercase tracking-wider text-rose-300 font-bold">Codice sconto generato</p>
                                <p className="text-[12px] font-mono text-rose-200 mt-0.5">{ncSel.booking_details.rejection_discount_code}</p>
                              </div>
                            )}

                            <div className="text-[10px] text-theme-text-muted/80">
                              Richiesta {ncSel.created_at ? new Date(ncSel.created_at).toLocaleString('it-IT', { timeZone: 'Europe/Rome', day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : ''}
                            </div>
                          </div>

                          {status === 'pending' && (
                            <div className="p-2.5 border-t border-theme-border bg-theme-bg-primary/40 grid grid-cols-2 gap-2">
                              <button
                                type="button"
                                onClick={() => handleApproveNoCauzione(ncSel)}
                                disabled={processingId === ncSel.id}
                                className="flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg text-[11px] font-bold text-emerald-200 bg-emerald-500/15 ring-1 ring-emerald-500/40 hover:bg-emerald-500/25 transition-colors disabled:opacity-50"
                              >
                                <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.2} d="M5 13l4 4L19 7"/></svg>
                                {processingId === ncSel.id ? '…' : 'Approva'}
                              </button>
                              <button
                                type="button"
                                onClick={() => handleRejectNoCauzione(ncSel)}
                                disabled={processingId === ncSel.id}
                                className="flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg text-[11px] font-bold text-rose-200 bg-rose-500/10 ring-1 ring-rose-500/30 hover:bg-rose-500/20 transition-colors disabled:opacity-50"
                              >
                                <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.2} d="M6 18L18 6M6 6l12 12"/></svg>
                                {processingId === ncSel.id ? '…' : 'Rifiuta'}
                              </button>
                            </div>
                          )}
                        </div>
                      </aside>
                    )
                  })()}

                  {/* Executive table */}
                  <div className={`bg-theme-bg-secondary/40 rounded-2xl ring-1 ring-theme-border overflow-hidden ${ncSelectedId ? 'lg:flex-1 lg:min-w-0' : 'w-full'}`}>
                    <div className="grid grid-cols-[2.4fr_2.2fr_1.6fr_1.1fr_1.1fr_72px] gap-2 px-4 py-3 border-b border-theme-border text-[10px] font-bold uppercase tracking-[0.14em] text-theme-text-muted">
                      <span>Veicolo</span>
                      <span>Cliente</span>
                      <span>Data Noleggio</span>
                      <span className="text-right">Totale</span>
                      <span>Stato</span>
                      <span className="text-right">Azioni</span>
                    </div>

                    <div className="divide-y divide-theme-border/50">
                      {ncRows.map((b: any) => {
                        const status = ncStatusOf(b)
                        const t = toneFor(status)
                        const v = resolveVehicle(b)
                        const img = (v?.metadata && (v.metadata.image as string | undefined)) || null
                        const custName = b.customer_name || b.booking_details?.customer?.fullName || 'N/A'
                        const custPhone = b.customer_phone || b.booking_details?.customer?.phone || ''
                        const totalEur = (b.price_total / 100).toFixed(2)
                        return (
                          <div
                            key={b.id}
                            onClick={() => setNcSelectedId(prev => prev === b.id ? null : b.id)}
                            className={`grid grid-cols-[2.4fr_2.2fr_1.6fr_1.1fr_1.1fr_72px] gap-2 px-4 py-3 items-center cursor-pointer transition-colors ${
                              ncSelectedId === b.id
                                ? 'bg-cyan-500/10 ring-1 ring-inset ring-cyan-500/40'
                                : 'hover:bg-theme-bg-tertiary/30'
                            }`}
                          >
                            {/* Veicolo */}
                            <div className="flex items-center gap-2.5 min-w-0">
                              <div className="relative shrink-0">
                                {img ? (
                                  <Miniatura src={img} alt={b.vehicle_name} larghezza={112} className="w-14 h-10 rounded-md object-cover ring-1 ring-theme-border bg-theme-bg-tertiary"/>
                                ) : (
                                  <div className="w-14 h-10 rounded-md ring-1 ring-theme-border bg-gradient-to-br from-theme-bg-tertiary to-theme-bg-secondary grid place-items-center text-theme-text-muted">
                                    <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M3 13l1-3a4 4 0 014-3h8a4 4 0 014 3l1 3v5a1 1 0 01-1 1h-2a1 1 0 01-1-1v-1H7v1a1 1 0 01-1 1H4a1 1 0 01-1-1v-5z"/></svg>
                                  </div>
                                )}
                              </div>
                              <div className="min-w-0">
                                <div className="flex items-center gap-1.5 flex-wrap">
                                  <span className="text-[13px] font-bold text-theme-text-primary truncate max-w-[180px]">{b.vehicle_name}</span>
                                  <span className="px-1.5 py-0.5 rounded text-[9px] font-bold uppercase bg-orange-600 text-white">No Cauzione</span>
                                </div>
                                {b.vehicle_plate && <div className="text-[10px] font-mono text-theme-text-muted truncate">{b.vehicle_plate}</div>}
                                <div className="text-[9px] text-theme-text-muted/70 truncate">
                                  Richiesta {b.created_at ? new Date(b.created_at).toLocaleDateString('it-IT', { day: '2-digit', month: '2-digit', year: '2-digit', timeZone: 'Europe/Rome' }) : '—'}
                                </div>
                              </div>
                            </div>

                            {/* Cliente */}
                            <div className="flex items-center gap-2.5 min-w-0">
                              <div className={`grid w-8 h-8 place-items-center rounded-full ring-1 text-[10px] font-bold shrink-0 ${colorFor(custName || custPhone || b.id)}`}>
                                {initials(custName)}
                              </div>
                              <div className="min-w-0">
                                <div className="text-[12px] font-semibold text-theme-text-primary truncate">{custName}</div>
                                {custPhone && <div className="text-[10px] font-mono text-theme-text-muted truncate">{custPhone}</div>}
                              </div>
                            </div>

                            {/* Date */}
                            <div className="text-[11px] text-theme-text-secondary leading-tight">
                              <div className="font-medium">{b.pickup_date ? new Date(b.pickup_date).toLocaleDateString('it-IT', { day: '2-digit', month: '2-digit', year: 'numeric', timeZone: 'Europe/Rome' }) : '—'}</div>
                              <div className="text-theme-text-muted">{b.dropoff_date ? new Date(b.dropoff_date).toLocaleDateString('it-IT', { day: '2-digit', month: '2-digit', year: 'numeric', timeZone: 'Europe/Rome' }) : '—'}</div>
                            </div>

                            {/* Totale */}
                            <div className="text-right">
                              <div className="text-[13px] font-bold text-theme-text-primary tabular-nums">€ {totalEur}</div>
                              <div className="text-[9px] text-theme-text-muted">cauzione esclusa</div>
                            </div>

                            {/* Stato */}
                            <div className="min-w-0">
                              <span className={`inline-block px-2 py-0.5 rounded-md text-[10px] font-bold uppercase tracking-wider ring-1 ${t.bg}`}>{t.label}</span>
                              <div className={`text-[10px] mt-0.5 truncate ${t.subColor}`}>{t.sub}</div>
                            </div>

                            {/* Azioni */}
                            <div className="flex items-center justify-end gap-0.5" onClick={(e) => e.stopPropagation()}>
                              {status === 'pending' && (
                                <>
                                  <button
                                    type="button"
                                    onClick={() => handleApproveNoCauzione(b)}
                                    disabled={processingId === b.id}
                                    title="Approva"
                                    className="grid w-7 h-7 place-items-center rounded-md text-theme-text-muted hover:text-emerald-300 hover:bg-emerald-500/10 transition-colors disabled:opacity-50"
                                  >
                                    <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.2} d="M5 13l4 4L19 7"/></svg>
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => handleRejectNoCauzione(b)}
                                    disabled={processingId === b.id}
                                    title="Rifiuta"
                                    className="grid w-7 h-7 place-items-center rounded-md text-theme-text-muted hover:text-rose-300 hover:bg-rose-500/10 transition-colors disabled:opacity-50"
                                  >
                                    <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.2} d="M6 18L18 6M6 6l12 12"/></svg>
                                  </button>
                                </>
                              )}
                              {status !== 'pending' && (
                                <button
                                  type="button"
                                  onClick={() => setNcSelectedId(b.id)}
                                  title="Visualizza dettagli"
                                  className="grid w-7 h-7 place-items-center rounded-md text-theme-text-muted hover:text-cyan-300 hover:bg-cyan-500/10 transition-colors"
                                >
                                  <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.8} d="M15 12a3 3 0 11-6 0 3 3 0 016 0z"/><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.8} d="M2.458 12C3.732 7.943 7.523 5 12 5c4.478 0 8.268 2.943 9.542 7-1.274 4.057-5.064 7-9.542 7-4.477 0-8.268-2.943-9.542-7z"/></svg>
                                </button>
                              )}
                            </div>
                          </div>
                        )
                      })}
                    </div>

                    {/* Pagination */}
                    <div className="flex items-center justify-between px-4 py-3 border-t border-theme-border text-[11px] text-theme-text-muted">
                      <span>Mostra <strong className="text-theme-text-primary font-mono">{ncRows.length}</strong> di <strong className="text-theme-text-primary font-mono">{ncFiltered.length}</strong> risultati per pagina</span>
                      <div className="flex items-center gap-1">
                        <button onClick={() => setNcPage(1)} disabled={ncSafePage === 1} className="w-7 h-7 grid place-items-center rounded-md text-theme-text-secondary hover:bg-theme-bg-tertiary disabled:opacity-30">«</button>
                        <button onClick={() => setNcPage(p => Math.max(1, p - 1))} disabled={ncSafePage === 1} className="w-7 h-7 grid place-items-center rounded-md text-theme-text-secondary hover:bg-theme-bg-tertiary disabled:opacity-30">‹</button>
                        {Array.from({ length: Math.min(5, ncPages) }, (_, i) => {
                          let n = i + 1
                          if (ncPages > 5) {
                            if (ncSafePage <= 3) n = i + 1
                            else if (ncSafePage >= ncPages - 2) n = ncPages - 4 + i
                            else n = ncSafePage - 2 + i
                          }
                          return (
                            <button key={n} onClick={() => setNcPage(n)} className={`w-7 h-7 grid place-items-center rounded-md text-[11px] font-semibold ${n === ncSafePage ? 'bg-cyan-500/20 text-cyan-200 ring-1 ring-cyan-500/40' : 'text-theme-text-secondary hover:bg-theme-bg-tertiary'}`}>{n}</button>
                          )
                        })}
                        {ncPages > 5 && ncSafePage < ncPages - 2 && <span className="text-theme-text-muted px-1">…</span>}
                        {ncPages > 5 && ncSafePage < ncPages - 2 && (
                          <button onClick={() => setNcPage(ncPages)} className="w-7 h-7 grid place-items-center rounded-md text-[11px] font-semibold text-theme-text-secondary hover:bg-theme-bg-tertiary">{ncPages}</button>
                        )}
                        <button onClick={() => setNcPage(p => Math.min(ncPages, p + 1))} disabled={ncSafePage === ncPages} className="w-7 h-7 grid place-items-center rounded-md text-theme-text-secondary hover:bg-theme-bg-tertiary disabled:opacity-30">›</button>
                        <button onClick={() => setNcPage(ncPages)} disabled={ncSafePage === ncPages} className="w-7 h-7 grid place-items-center rounded-md text-theme-text-secondary hover:bg-theme-bg-tertiary disabled:opacity-30">»</button>
                      </div>
                    </div>
                  </div>
                </div>
              )}
            </div>
          )
        })()}

        {/* ═══ PREVENTIVI LIST ═══ */}
        {statusFilter !== '__no_cauzione__' && <>

        {/* ─── Panoramica Preventivi: section title + 6 KPI cards ─── */}
        {(() => {
          // Conteggi dell'INTERO business, letti dal server (`caricaConteggi`):
          // la pagina a schermo ne ha dieci, i riquadri contano tutto.
          const total = Object.values(conteggiStato).reduce((a, b) => a + b, 0)
          const bozzaCount = conteggiStato.bozza || 0
          const inviatoCount = conteggiStato.inviato || 0
          const accettatoCount = conteggiStato.accettato || 0
          const rifiutatoCount = conteggiStato.rifiutato || 0
          const scadutoCount = conteggiStato.scaduto || 0
          const pct = (n: number) => total > 0 ? `${(n / total * 100).toFixed(1).replace('.', ',')}% del totale` : '—'
          type KpiKey = 'all' | 'bozza' | 'inviato' | 'accettato' | 'rifiutato' | 'scaduto'
          const cards: { key: KpiKey; label: string; value: number; sub: string; tone: string; iconBg: string; iconColor: string; ring: string; svg: React.ReactNode }[] = [
            { key: 'all', label: 'Tutti i Preventivi', value: total, sub: 'Totale', tone: 'text-cyan-300', iconBg: 'bg-cyan-500/15', iconColor: 'text-cyan-300', ring: 'ring-cyan-500/30',
              svg: <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.8} d="M9 5H7a2 2 0 00-2 2v12a2 2 0 002 2h10a2 2 0 002-2V7a2 2 0 00-2-2h-2M9 5a2 2 0 002 2h2a2 2 0 002-2M9 5a2 2 0 012-2h2a2 2 0 012 2"/> },
            { key: 'bozza', label: 'Bozza', value: bozzaCount, sub: pct(bozzaCount), tone: 'text-slate-300', iconBg: 'bg-slate-500/15', iconColor: 'text-slate-300', ring: 'ring-slate-500/30',
              svg: <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.8} d="M11 5H6a2 2 0 00-2 2v11a2 2 0 002 2h11a2 2 0 002-2v-5m-1.414-9.414a2 2 0 112.828 2.828L11.828 15H9v-2.828l8.586-8.586z"/> },
            { key: 'inviato', label: 'Inviati', value: inviatoCount, sub: pct(inviatoCount), tone: 'text-blue-300', iconBg: 'bg-blue-500/15', iconColor: 'text-blue-300', ring: 'ring-blue-500/30',
              svg: <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.8} d="M12 19l9 2-9-18-9 18 9-2zm0 0v-8"/> },
            { key: 'accettato', label: 'Accettati', value: accettatoCount, sub: pct(accettatoCount), tone: 'text-emerald-300', iconBg: 'bg-emerald-500/15', iconColor: 'text-emerald-300', ring: 'ring-emerald-500/30',
              svg: <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.2} d="M5 13l4 4L19 7"/> },
            { key: 'rifiutato', label: 'Rifiutati', value: rifiutatoCount, sub: pct(rifiutatoCount), tone: 'text-rose-300', iconBg: 'bg-rose-500/15', iconColor: 'text-rose-300', ring: 'ring-rose-500/30',
              svg: <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.2} d="M6 18L18 6M6 6l12 12"/> },
            { key: 'scaduto', label: 'Scaduti', value: scadutoCount, sub: pct(scadutoCount), tone: 'text-amber-300', iconBg: 'bg-amber-500/15', iconColor: 'text-amber-300', ring: 'ring-amber-500/30',
              svg: <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.8} d="M12 8v4l3 3m6-3a9 9 0 11-18 0 9 9 0 0118 0z"/> },
          ]
          return (
            <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-6 gap-1.5">
              {cards.map(c => {
                const active = statusFilter === c.key
                return (
                  <button
                    key={c.key}
                    type="button"
                    onClick={() => { setStatusFilter(c.key); setListPage(1) }}
                    className={`relative overflow-hidden text-left rounded-lg px-2.5 py-1.5 ring-1 transition-all bg-gradient-to-b from-theme-bg-secondary to-theme-bg-secondary/40 backdrop-blur-sm ${
                      active
                        ? `${c.ring} ring-2 shadow-[0_0_18px_-10px_rgba(34,211,238,0.4)]`
                        : `ring-theme-border ${c.ring.replace('/30', '/10')}`
                    }`}
                  >
                    <div className={`absolute -top-4 -right-4 w-14 h-14 ${c.iconBg} rounded-full blur-2xl pointer-events-none opacity-50`}/>
                    <div className="relative flex items-center gap-2">
                      <div className={`grid w-6 h-6 place-items-center rounded-md ring-1 ${c.iconBg} ${c.iconColor} ${c.ring} shrink-0`}>
                        <svg className="w-3 h-3" fill="none" stroke="currentColor" viewBox="0 0 24 24">{c.svg}</svg>
                      </div>
                      <div className="min-w-0 flex-1">
                        <p className={`text-[9px] uppercase tracking-[0.12em] font-bold ${c.tone} truncate leading-none`}>{c.label}</p>
                        <p className="text-base font-bold text-theme-text-primary tabular-nums leading-tight">{c.value}</p>
                      </div>
                    </div>
                    <p className="text-[9px] text-theme-text-muted/80 font-mono truncate relative mt-0.5">{c.sub}</p>
                  </button>
                )
              })}
            </div>
          )
        })()}

        {/* Filter pills + actions row */}
        <div className="flex flex-wrap items-center gap-1.5">
          {(['all', 'bozza', 'inviato', 'accettato', 'rifiutato', 'scaduto'] as const).map(s => {
            const count = s === 'all' ? preventivi.length : preventivi.filter(p => p.status === s).length
            const active = statusFilter === s
            return (
              <button
                key={s}
                onClick={() => { setStatusFilter(s); setListPage(1) }}
                className={`px-3 py-1.5 rounded-lg text-[12px] font-semibold transition-colors ring-1 ${
                  active
                    ? 'bg-cyan-500/15 text-cyan-200 ring-cyan-500/40'
                    : 'bg-theme-bg-tertiary text-theme-text-muted ring-transparent hover:text-theme-text-primary hover:ring-theme-border'
                }`}
              >
                {s === 'all' ? 'Tutti' : STATUS_LABELS[s]} <span className="opacity-60 font-mono ml-1">({count})</span>
              </button>
            )
          })}
          {/* Da dove arriva il preventivo. I preventivi fatti dal cliente su
              dr7.app portano source 'website'; quelli fatti in ufficio no. */}
          <span className="mx-1 h-5 w-px bg-theme-border" aria-hidden />
          {([['tutte', 'Tutte le origini'], ['sito', 'Dal sito'], ['gestionale', 'Dal gestionale']] as const).map(([val, etichetta]) => (
            <button
              key={val}
              onClick={() => { setOrigineFiltro(val); setListPage(1) }}
              className={`px-3 py-1.5 rounded-lg text-[12px] font-semibold transition-colors ring-1 ${
                origineFiltro === val
                  ? 'bg-blue-500/15 text-blue-200 ring-blue-500/40'
                  : 'bg-theme-bg-tertiary text-theme-text-muted ring-transparent hover:text-theme-text-primary hover:ring-theme-border'
              }`}
            >
              {etichetta}
            </button>
          ))}
          <div className="ml-auto flex items-center gap-2">
            {/* Pulizia in blocco: cancella esattamente quello che il filtro
                sta mostrando (stato + ricerca + periodo), non "tutti". */}
            {puoEliminare && totalePreventivi > 0 && (() => {
              const etichettaStato = statusFilter !== 'all' ? (STATUS_LABELS[statusFilter] || statusFilter).toLowerCase() : null
              return (
                <button
                  type="button"
                  onClick={async () => {
                    // Gli id di TUTTI i risultati, non della sola pagina: si
                    // leggono ora, al clic, non tenendo l'archivio in memoria.
                    const tutti = await queryTuttiFiltrati()
                    chiediEliminazione(
                      tutti.map(p => p.id),
                      etichettaStato ? `Elimina i preventivi in stato "${STATUS_LABELS[statusFilter] || statusFilter}"` : 'Elimina i preventivi filtrati',
                      etichettaStato
                        ? `Vengono eliminati i ${tutti.length} preventivi attualmente visibili in stato "${STATUS_LABELS[statusFilter] || statusFilter}" (filtri di ricerca e periodo inclusi).`
                        : `Vengono eliminati i ${tutti.length} preventivi attualmente visibili con i filtri applicati.`,
                    )
                  }}
                  className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-[12px] font-semibold text-rose-200 bg-rose-500/10 ring-1 ring-rose-500/30 hover:bg-rose-500/20 transition-colors"
                  title="Elimina tutti i preventivi mostrati dai filtri correnti"
                >
                  <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.8} d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16"/></svg>
                  {etichettaStato ? `Elimina ${etichettaStato}` : 'Elimina risultati'} <span className="opacity-70 font-mono">({totalePreventivi})</span>
                </button>
              )
            })()}
            <button
              type="button"
              className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-[12px] font-semibold text-theme-text-secondary bg-theme-bg-tertiary ring-1 ring-transparent hover:ring-theme-border hover:text-theme-text-primary transition-colors"
            >
              <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M3 4a1 1 0 011-1h16a1 1 0 011 1v2.586a1 1 0 01-.293.707l-6.414 6.414a1 1 0 00-.293.707V17l-4 4v-6.586a1 1 0 00-.293-.707L3.293 7.293A1 1 0 013 6.586V4z"/></svg>
              Filtri
            </button>
            <button
              type="button"
              onClick={async () => {
                // Esportazione dei risultati filtrati: le righe si leggono al
                // clic (la lista a schermo e' solo la pagina corrente).
                const daEsportare = await queryTuttiFiltrati()
                const rows = [['Veicolo', 'Targa', 'Cliente', 'Telefono', 'Pickup', 'Dropoff', 'Giorni', 'Subtotale', 'Totale', 'Stato']]
                daEsportare.forEach(p => rows.push([
                  p.vehicle_name, p.vehicle_plate || '',
                  p.customer_name || '', p.customer_phone || '',
                  p.pickup_date, p.dropoff_date, String(p.rental_days),
                  String(p.subtotal), String(p.total_final || p.subtotal),
                  STATUS_LABELS[p.status] || p.status,
                ]))
                const csv = rows.map(r => r.map(c => `"${(c || '').replace(/"/g, '""')}"`).join(',')).join('\n')
                const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' })
                const url = URL.createObjectURL(blob)
                const a = document.createElement('a')
                a.href = url
                a.download = `preventivi-${new Date().toISOString().slice(0, 10)}.csv`
                a.click()
                URL.revokeObjectURL(url)
              }}
              className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-[12px] font-semibold text-cyan-200 bg-cyan-500/10 ring-1 ring-cyan-500/30 hover:bg-cyan-500/20 transition-colors"
            >
              <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-4l-4 4m0 0l-4-4m4 4V4"/></svg>
              Esporta
            </button>
          </div>
        </div>

        {loading ? (
          <ScheletroTabella righe={LIST_PAGE_SIZE} colonne={7} />
        ) : preventivi.length === 0 ? (
          <p className="text-theme-text-muted text-center py-8">Nessun preventivo</p>
        ) : (
          <div className={selectedRowId ? 'lg:flex lg:gap-3 lg:items-start' : ''}>
            {/* ─── Side details panel (left) — opens on row click ─── */}
            {selectedRowId && (() => {
              const sel = preventivi.find(p => p.id === selectedRowId)
              if (!sel) return null
              const v = vehicles.find(x => x.id === sel.vehicle_id)
              const img = (v?.metadata && (v.metadata.image as string | undefined)) || null
              const tone: Record<string, string> = {
                bozza:     'bg-slate-500/15 text-slate-300 ring-slate-500/40',
                inviato:   'bg-blue-500/15 text-blue-300 ring-blue-500/40',
                accettato: 'bg-emerald-500/15 text-emerald-300 ring-emerald-500/40',
                rifiutato: 'bg-rose-500/15 text-rose-300 ring-rose-500/40',
                scaduto:   'bg-amber-500/15 text-amber-300 ring-amber-500/40',
              }
              const canEdit = sel.status === 'bozza' || sel.status === 'inviato' || sel.status === 'accettato'
              const canSend = sel.status === 'bozza' || sel.status === 'inviato'
              const canAccept = (sel.source?.startsWith('website') && sel.status !== 'rifiutato') || sel.status === 'bozza' || sel.status === 'inviato'
              const canReject = canSend || sel.status === 'accettato' || sel.status === 'scaduto'
              const isNoCauzione = sel.source === 'website_no_cauzione'
              const openSend = async () => {
                setSelectedPreventivo(sel)
                setWhatsappPhone(sel.customer_phone || '')
                setPreviewMessage('')
                setIncludeCoefficienti(false)
                const preview = await formatWhatsAppMessage(sel, { includeCoefficienti: false })
                if (!preview) {
                  const which = (sel.sconto || 0) > 0 ? '"Preventivo WhatsApp"' : '"Preventivo senza sconto"'
                  toast.error(`Template ${which} vuoto o disattivato in Messaggi di Sistema Pro. Compilalo prima di inviare.`)
                  return
                }
                setPreviewMessage(preview)
                setShowPhoneModal(true)
              }
              const initials = (name?: string | null) => {
                if (!name) return '??'
                const parts = name.trim().split(/\s+/).filter(Boolean)
                if (parts.length >= 2) return (parts[0][0] + parts[1][0]).toUpperCase()
                return name.slice(0, 2).toUpperCase()
              }
              return (
                <aside className="lg:w-[340px] lg:flex-shrink-0 lg:sticky lg:top-4 mb-3 lg:mb-0">
                  <div className="rounded-2xl bg-theme-bg-secondary/60 ring-1 ring-theme-border overflow-hidden">
                    {/* Header with vehicle image as hero */}
                    <div className="relative h-32 bg-gradient-to-br from-theme-bg-tertiary to-theme-bg-secondary">
                      {img ? (
                        <img src={img} alt={sel.vehicle_name} className="w-full h-full object-cover" onError={(e) => { (e.currentTarget as HTMLImageElement).style.display = 'none' }}/>
                      ) : (
                        <div className="w-full h-full grid place-items-center text-theme-text-muted">
                          <svg className="w-12 h-12 opacity-30" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.2} d="M3 13l1-3a4 4 0 014-3h8a4 4 0 014 3l1 3v5a1 1 0 01-1 1h-2a1 1 0 01-1-1v-1H7v1a1 1 0 01-1 1H4a1 1 0 01-1-1v-5z"/></svg>
                        </div>
                      )}
                      <div className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/70 to-transparent p-3">
                        <div className="flex items-center gap-1.5 flex-wrap mb-0.5">
                          {isNoCauzione && <span className="px-1.5 py-0.5 rounded text-[9px] font-bold uppercase bg-orange-600 text-white">No Cauzione</span>}
                          {sel.source === 'website' && <span className="px-1.5 py-0.5 rounded text-[9px] font-bold uppercase bg-blue-500/30 text-blue-200 ring-1 ring-blue-500/40">SITO</span>}
                        </div>
                        <p className="text-sm font-bold text-white truncate drop-shadow">{sel.vehicle_name}</p>
                        {sel.vehicle_plate && <p className="text-[10px] font-mono text-white/80">{sel.vehicle_plate}</p>}
                      </div>
                      <button
                        type="button"
                        onClick={() => setSelectedRowId(null)}
                        title="Chiudi"
                        className="absolute top-2 right-2 grid w-7 h-7 place-items-center rounded-full bg-black/60 backdrop-blur text-white hover:bg-black/80 transition-colors"
                      >
                        <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.2} d="M6 18L18 6M6 6l12 12"/></svg>
                      </button>
                    </div>

                    {/* Body */}
                    <div className="p-3 space-y-3 max-h-[calc(100vh-280px)] overflow-y-auto">
                      {/* Status */}
                      <div className="flex items-center justify-between">
                        <span className={`px-2 py-1 rounded-md text-[10px] font-bold uppercase tracking-wider ring-1 ${tone[sel.status] || 'bg-gray-500/15 text-gray-300 ring-gray-500/40'}`}>
                          {STATUS_LABELS[sel.status] || sel.status}
                        </span>
                        <span className="text-[10px] text-theme-text-muted font-mono">
                          #{sel.id.slice(0, 8)}
                        </span>
                      </div>

                      {/* Customer */}
                      {(sel.customer_name || sel.customer_phone) && (
                        <div className="flex items-center gap-2.5 p-2.5 rounded-lg bg-theme-bg-tertiary/40 ring-1 ring-theme-border">
                          <div className="grid w-9 h-9 place-items-center rounded-full text-[11px] font-bold bg-cyan-500/20 text-cyan-300 ring-1 ring-cyan-500/40 shrink-0">
                            {initials(sel.customer_name || sel.customer_phone)}
                          </div>
                          <div className="min-w-0 flex-1">
                            <p className="text-[12px] font-semibold text-theme-text-primary truncate">{sel.customer_name || '—'}</p>
                            {sel.customer_phone && <p className="text-[10px] font-mono text-theme-text-muted truncate">{sel.customer_phone}</p>}
                          </div>
                          <ClientStatusBadge phone={sel.customer_phone} clienteId={sel.customer_id} />
                        </div>
                      )}

                      {/* Date + duration */}
                      <div className="grid grid-cols-2 gap-2">
                        <div className="p-2.5 rounded-lg bg-theme-bg-tertiary/40 ring-1 ring-theme-border">
                          <p className="text-[9px] uppercase tracking-wider text-theme-text-muted font-bold">Pickup</p>
                          <p className="text-[12px] font-semibold text-theme-text-primary mt-0.5">
                            {new Date(sel.pickup_date).toLocaleDateString('it-IT', { day: '2-digit', month: '2-digit', year: 'numeric', timeZone: 'Europe/Rome' })}
                          </p>
                        </div>
                        <div className="p-2.5 rounded-lg bg-theme-bg-tertiary/40 ring-1 ring-theme-border">
                          <p className="text-[9px] uppercase tracking-wider text-theme-text-muted font-bold">Dropoff</p>
                          <p className="text-[12px] font-semibold text-theme-text-primary mt-0.5">
                            {new Date(sel.dropoff_date).toLocaleDateString('it-IT', { day: '2-digit', month: '2-digit', year: 'numeric', timeZone: 'Europe/Rome' })}
                          </p>
                        </div>
                      </div>

                      {/* Price breakdown */}
                      <div className="p-2.5 rounded-lg bg-theme-bg-tertiary/40 ring-1 ring-theme-border space-y-1.5">
                        <div className="flex items-center justify-between text-[11px]">
                          <span className="text-theme-text-muted">Durata</span>
                          <span className="font-mono text-theme-text-primary tabular-nums">{sel.rental_days}gg × €{formatEur(sel.base_daily_rate)}/g</span>
                        </div>
                        {(() => {
                          // 2026-08-28: illimitati anche a costo 0 (inclusi nel prezzo):
                          // il flag salvato vale quanto l'importo.
                          const isUnlimited = !!sel.unlimited_km || (sel.unlimited_km_total || 0) > 0
                          let kmLabel = ''
                          if (isUnlimited) kmLabel = 'Illimitati'
                          else {
                            const km = resolveKmIncluded(sel.vehicle_category, sel.rental_days, proKm, rentalConfig)
                            if (km === 'unlimited') kmLabel = 'Illimitati'
                            else if (typeof km === 'number' && km > 0) kmLabel = `${km.toLocaleString('it-IT')} km`
                          }
                          if (!kmLabel) return null
                          return (
                            <div className="flex items-center justify-between text-[11px]">
                              <span className="text-theme-text-muted">Km inclusi</span>
                              <span className={`font-mono tabular-nums ${kmLabel === 'Illimitati' ? 'text-emerald-300' : 'text-theme-text-primary'}`}>{kmLabel}</span>
                            </div>
                          )
                        })()}
                        {sel.insurance_total > 0 && (
                          <div className="flex items-center justify-between text-[11px]">
                            <span className="text-theme-text-muted">Assicurazione</span>
                            <span className="font-mono text-theme-text-primary tabular-nums">€{formatEur(sel.insurance_total)}</span>
                          </div>
                        )}
                        {sel.lavaggio_fee > 0 && (
                          <div className="flex items-center justify-between text-[11px]">
                            <span className="text-theme-text-muted">Lavaggio</span>
                            <span className="font-mono text-theme-text-primary tabular-nums">€{formatEur(sel.lavaggio_fee)}</span>
                          </div>
                        )}
                        {sel.no_cauzione_total > 0 && (
                          <div className="flex items-center justify-between text-[11px]">
                            <span className="text-theme-text-muted">No Cauzione</span>
                            <span className="font-mono text-theme-text-primary tabular-nums">€{formatEur(sel.no_cauzione_total)}</span>
                          </div>
                        )}
                        {sel.unlimited_km_total > 0 && (
                          <div className="flex items-center justify-between text-[11px]">
                            <span className="text-theme-text-muted">Km illimitati</span>
                            <span className="font-mono text-theme-text-primary tabular-nums">€{formatEur(sel.unlimited_km_total)}</span>
                          </div>
                        )}
                        {sel.second_driver_total > 0 && (
                          <div className="flex items-center justify-between text-[11px]">
                            <span className="text-theme-text-muted">2° guidatore</span>
                            <span className="font-mono text-theme-text-primary tabular-nums">€{formatEur(sel.second_driver_total)}</span>
                          </div>
                        )}
                        <div className="flex items-center justify-between text-[11px] pt-1.5 border-t border-theme-border/60">
                          <span className="text-theme-text-muted">Subtotale</span>
                          <span className="font-mono text-theme-text-primary tabular-nums">€{formatEur(sel.subtotal)}</span>
                        </div>
                        {sel.sconto > 0 && (
                          <div className="flex items-center justify-between text-[11px]">
                            <span className="text-emerald-300">Sconto applicato</span>
                            <span className="font-mono text-emerald-300 tabular-nums">−€{formatEur(sel.subtotal - sel.total_final)}</span>
                          </div>
                        )}
                        <div className="flex items-center justify-between pt-1.5 border-t border-theme-border/60">
                          <span className="text-[10px] uppercase tracking-wider text-cyan-300 font-bold">Totale</span>
                          <span className="font-mono text-base text-cyan-300 font-bold tabular-nums">€ {formatEur(sel.total_final || sel.subtotal)}</span>
                        </div>
                      </div>

                      {/* Motivo rifiuto */}
                      {sel.status === 'rifiutato' && sel.motivo_rifiuto && (
                        <div className="p-2.5 rounded-lg bg-rose-500/10 ring-1 ring-rose-500/30">
                          <p className="text-[9px] uppercase tracking-wider text-rose-300 font-bold">Motivo rifiuto</p>
                          <p className="text-[11px] text-theme-text-secondary mt-0.5">{sel.motivo_rifiuto}</p>
                          {sel.motivo_rifiuto_note && <p className="text-[10px] text-theme-text-muted mt-1">{sel.motivo_rifiuto_note}</p>}
                        </div>
                      )}

                      {/* Created / sent meta */}
                      <div className="text-[10px] text-theme-text-muted/80 space-y-0.5">
                        <div>Creato {sel.created_by ? `da ${sel.created_by} ` : ''}il {new Date(sel.created_at).toLocaleString('it-IT', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Rome' })}</div>
                        {sel.whatsapp_sent_at && (
                          <div className="text-emerald-400/80">Inviato {sel.sent_by ? `da ${sel.sent_by} ` : ''}· {new Date(sel.whatsapp_sent_at).toLocaleString('it-IT', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Rome' })}</div>
                        )}
                      </div>
                    </div>

                    {/* Footer actions */}
                    <div className="p-2.5 border-t border-theme-border bg-theme-bg-primary/40 grid grid-cols-2 gap-2">
                      {canEdit && (
                        <button
                          type="button"
                          onClick={() => handleEdit(sel)}
                          className="flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg text-[11px] font-bold text-blue-200 bg-blue-500/10 ring-1 ring-blue-500/30 hover:bg-blue-500/20 transition-colors"
                        >
                          <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.8} d="M11 5H6a2 2 0 00-2 2v11a2 2 0 002 2h11a2 2 0 002-2v-5m-1.414-9.414a2 2 0 112.828 2.828L11.828 15H9v-2.828l8.586-8.586z"/></svg>
                          Modifica
                        </button>
                      )}
                      {canSend && (
                        <button
                          type="button"
                          onClick={openSend}
                          className="flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg text-[11px] font-bold text-emerald-200 bg-emerald-500/10 ring-1 ring-emerald-500/30 hover:bg-emerald-500/20 transition-colors"
                        >
                          <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.8} d="M3 8l7.89 5.26a2 2 0 002.22 0L21 8M5 19h14a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2 2v10a2 2 0 002 2z"/></svg>
                          {sel.status === 'bozza' ? 'Invia' : 'Reinvia'}
                        </button>
                      )}
                      {canAccept && (
                        <button
                          type="button"
                          onClick={() => openAcceptModal(sel)}
                          className="flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg text-[11px] font-bold text-emerald-200 bg-emerald-500/15 ring-1 ring-emerald-500/40 hover:bg-emerald-500/25 transition-colors"
                        >
                          <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.2} d="M5 13l4 4L19 7"/></svg>
                          Accetta
                        </button>
                      )}
                      {canReject && (
                        <button
                          type="button"
                          onClick={() => isNoCauzione ? handleRejectNoCauzionePreventivo(sel) : openRejectModal(sel)}
                          className="flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg text-[11px] font-bold text-rose-200 bg-rose-500/10 ring-1 ring-rose-500/30 hover:bg-rose-500/20 transition-colors"
                        >
                          <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.2} d="M6 18L18 6M6 6l12 12"/></svg>
                          {isNoCauzione ? 'Rifiuta +5%' : 'Rifiuta'}
                        </button>
                      )}
                    </div>
                  </div>
                </aside>
              )
            })()}

            {/* List card (right) */}
            <div className={`hidden sm:block bg-theme-bg-secondary/40 rounded-2xl ring-1 ring-theme-border overflow-hidden ${selectedRowId ? 'lg:flex-1 lg:min-w-0' : ''}`}>
            {/* Barra selezione — compare solo quando c'e' qualcosa di spuntato */}
            {puoEliminare && selezionatiElim.size > 0 && (
              <div className="flex items-center gap-3 px-4 py-2.5 border-b border-rose-500/30 bg-rose-500/10">
                <span className="text-[12px] font-semibold text-rose-100">
                  {selezionatiElim.size} {selezionatiElim.size === 1 ? 'preventivo selezionato' : 'preventivi selezionati'}
                </span>
                <button
                  type="button"
                  onClick={() => chiediEliminazione(
                    [...selezionatiElim],
                    'Elimina i preventivi selezionati',
                    `Vengono eliminati i ${selezionatiElim.size} preventivi spuntati nella lista.`
                  )}
                  className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-[12px] font-bold text-rose-100 bg-rose-500/20 ring-1 ring-rose-500/40 hover:bg-rose-500/30 transition-colors"
                >
                  <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.8} d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16"/></svg>
                  Elimina selezionati ({selezionatiElim.size})
                </button>
                <button
                  type="button"
                  onClick={() => setSelezionatiElim(new Set())}
                  className="ml-auto text-[11px] font-semibold text-theme-text-muted hover:text-theme-text-primary transition-colors"
                >
                  Deseleziona tutto
                </button>
              </div>
            )}

            {/* Header row */}
            <div className={`grid ${colonneListaPreventivi} gap-2 px-4 py-3 border-b border-theme-border text-[10px] font-bold uppercase tracking-[0.14em] text-theme-text-muted`}>
              {puoEliminare && (
                <span className="flex items-center justify-center">
                  <input
                    type="checkbox"
                    aria-label="Seleziona tutti i preventivi della pagina"
                    title="Seleziona tutta la pagina"
                    checked={righePagina.length > 0 && righePagina.every(p => selezionatiElim.has(p.id))}
                    onChange={(e) => {
                      const idsPagina = righePagina.map(p => p.id)
                      setSelezionatiElim(prev => {
                        const next = new Set(prev)
                        if (e.target.checked) idsPagina.forEach(id => next.add(id))
                        else idsPagina.forEach(id => next.delete(id))
                        return next
                      })
                    }}
                    className="w-3.5 h-3.5 accent-rose-500 cursor-pointer"
                  />
                </span>
              )}
              <button onClick={() => toggleSort('created_at')} className="text-left hover:text-theme-text-primary cursor-pointer">Preventivo{sortArrow('created_at')}</button>
              <span>Cliente</span>
              <button onClick={() => toggleSort('pickup_date')} className="text-left hover:text-theme-text-primary cursor-pointer">Data Noleggio{sortArrow('pickup_date')}</button>
              <button onClick={() => toggleSort('rental_days')} className="text-left hover:text-theme-text-primary cursor-pointer">Durata{sortArrow('rental_days')}</button>
              <button onClick={() => toggleSort('total_final')} className="text-right hover:text-theme-text-primary cursor-pointer">Totale{sortArrow('total_final')}</button>
              <span>Stato</span>
              <span className="text-right">Azioni</span>
            </div>

            {/* Pagination slice */}
            {(() => {
              const totalPages = totalePagine
              const safePage = paginaSicura
              const pageRows = righePagina
              const vehicleById = new Map(vehicles.map(v => [v.id, v]))

              const initials = (name?: string | null) => {
                if (!name) return '??'
                const parts = name.trim().split(/\s+/).filter(Boolean)
                if (parts.length >= 2) return (parts[0][0] + parts[1][0]).toUpperCase()
                return name.slice(0, 2).toUpperCase()
              }
              const avatarPalettes = [
                'bg-rose-500/20 text-rose-300 ring-rose-500/40',
                'bg-amber-500/20 text-amber-300 ring-amber-500/40',
                'bg-blue-500/20 text-blue-300 ring-blue-500/40',
                'bg-emerald-500/20 text-emerald-300 ring-emerald-500/40',
                'bg-purple-500/20 text-purple-300 ring-purple-500/40',
                'bg-cyan-500/20 text-cyan-300 ring-cyan-500/40',
                'bg-orange-500/20 text-orange-300 ring-orange-500/40',
              ]
              const colorFor = (key: string) => {
                let h = 0
                for (let i = 0; i < key.length; i++) h = (h * 31 + key.charCodeAt(i)) | 0
                return avatarPalettes[Math.abs(h) % avatarPalettes.length]
              }

              const statusBadgeFor = (p: Preventivo) => {
                switch (p.status) {
                  case 'bozza':     return { bg: 'bg-slate-500/15 text-slate-300 ring-slate-500/40', sub: 'In attesa', subColor: 'text-slate-400' }
                  case 'inviato':   return { bg: 'bg-blue-500/15 text-blue-300 ring-blue-500/40', sub: 'In attesa risposta', subColor: 'text-blue-300/80' }
                  case 'accettato': return { bg: 'bg-emerald-500/15 text-emerald-300 ring-emerald-500/40', sub: p.booking_id ? 'Confermata' : 'Convertibile', subColor: 'text-emerald-300/80' }
                  case 'rifiutato': return { bg: 'bg-rose-500/15 text-rose-300 ring-rose-500/40', sub: 'Non accettata', subColor: 'text-rose-300/80' }
                  case 'scaduto':   return { bg: 'bg-amber-500/15 text-amber-300 ring-amber-500/40', sub: 'Nessuna risposta', subColor: 'text-amber-300/80' }
                  default:          return { bg: 'bg-gray-500/15 text-gray-300 ring-gray-500/40', sub: '', subColor: 'text-theme-text-muted' }
                }
              }

              return (
                <>
                  <div className="divide-y divide-theme-border/50">
                    {pageRows.map(p => {
                      const v = vehicleById.get(p.vehicle_id)
                      const img = (v?.metadata && (v.metadata.image as string | undefined)) || null
                      const sb = statusBadgeFor(p)
                      const canEdit = p.status === 'bozza' || p.status === 'inviato' || p.status === 'accettato'
                      const canSend = p.status === 'bozza' || p.status === 'inviato'
                      const canAccept = (p.source?.startsWith('website') && p.status !== 'rifiutato') || p.status === 'bozza' || p.status === 'inviato'
                      const canReject = canSend || p.status === 'accettato' || p.status === 'scaduto'
                      const isNoCauzione = p.source === 'website_no_cauzione'

                      const openSendModal = async () => {
                        setSelectedPreventivo(p)
                        setWhatsappPhone(p.customer_phone || '')
                        setPreviewMessage('')
                        setIncludeCoefficienti(false)
                        const preview = await formatWhatsAppMessage(p, { includeCoefficienti: false })
                        if (!preview) {
                          const which = (p.sconto || 0) > 0 ? '"Preventivo WhatsApp"' : '"Preventivo senza sconto"'
                          toast.error(`Template ${which} vuoto o disattivato in Messaggi di Sistema Pro. Compilalo prima di inviare.`)
                          return
                        }
                        setPreviewMessage(preview)
                        setShowPhoneModal(true)
                      }

                      return (
                        <div
                          key={p.id}
                          onClick={() => setSelectedRowId(prev => prev === p.id ? null : p.id)}
                          className={`grid ${colonneListaPreventivi} gap-2 px-4 py-3 items-center cursor-pointer transition-colors ${
                            selezionatiElim.has(p.id)
                              ? 'bg-rose-500/10 ring-1 ring-inset ring-rose-500/30'
                              : selectedRowId === p.id
                                ? 'bg-cyan-500/10 ring-1 ring-inset ring-cyan-500/40'
                                : 'hover:bg-theme-bg-tertiary/30'
                          }`}
                        >
                          {/* Spunta selezione — solo direzione */}
                          {puoEliminare && (
                            <span className="flex items-center justify-center" onClick={(e) => e.stopPropagation()}>
                              <input
                                type="checkbox"
                                aria-label={`Seleziona preventivo ${p.vehicle_name}`}
                                checked={selezionatiElim.has(p.id)}
                                onChange={() => toggleSelezioneElim(p.id)}
                                className="w-3.5 h-3.5 accent-rose-500 cursor-pointer"
                              />
                            </span>
                          )}

                          {/* Preventivo (vehicle image + name + plate + badge) */}
                          <div className="flex items-center gap-2.5 min-w-0">
                            <div className="relative shrink-0">
                              {img ? (
                                <Miniatura
                                  src={img} alt={p.vehicle_name} larghezza={112}
                                  className="w-14 h-10 rounded-md object-cover ring-1 ring-theme-border bg-theme-bg-tertiary"
                                />
                              ) : (
                                <div className="w-14 h-10 rounded-md ring-1 ring-theme-border bg-gradient-to-br from-theme-bg-tertiary to-theme-bg-secondary grid place-items-center text-theme-text-muted">
                                  <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M3 13l1-3a4 4 0 014-3h8a4 4 0 014 3l1 3v5a1 1 0 01-1 1h-2a1 1 0 01-1-1v-1H7v1a1 1 0 01-1 1H4a1 1 0 01-1-1v-5z"/></svg>
                                </div>
                              )}
                            </div>
                            <div className="min-w-0">
                              <div className="flex items-center gap-1.5 flex-wrap">
                                <span className="text-[13px] font-bold text-theme-text-primary truncate max-w-[180px]">{p.vehicle_name}</span>
                                {isNoCauzione && <span className="px-1.5 py-0.5 rounded text-[9px] font-bold uppercase bg-orange-600 text-white">No Cauzione</span>}
                                {/* Ogni preventivo nato su dr7.app porta il bollino,
                                    anche quelli "no cauzione": prima solo
                                    source === 'website' lo mostrava e meta' dei
                                    preventivi del sito sembravano fatti in ufficio. */}
                                {p.source?.startsWith('website') && <span className="px-1.5 py-0.5 rounded text-[9px] font-bold uppercase bg-blue-500/20 text-blue-300 ring-1 ring-blue-500/40">SITO</span>}
                              </div>
                              {p.vehicle_plate && <div className="text-[10px] font-mono text-theme-text-muted truncate">{p.vehicle_plate}</div>}
                              <div className="text-[9px] text-theme-text-muted/70 truncate">
                                Creato {new Date(p.created_at).toLocaleDateString('it-IT', { day: '2-digit', month: '2-digit', year: '2-digit', timeZone: 'Europe/Rome' })}
                              </div>
                            </div>
                          </div>

                          {/* Cliente (avatar + name + email + phone) */}
                          <div className="flex items-center gap-2.5 min-w-0">
                            {p.customer_name || p.customer_phone ? (
                              <>
                                <div className={`grid w-8 h-8 place-items-center rounded-full ring-1 text-[10px] font-bold shrink-0 ${colorFor(p.customer_name || p.customer_phone || p.id)}`}>
                                  {initials(p.customer_name || p.customer_phone)}
                                </div>
                                <div className="min-w-0">
                                  <div className="text-[12px] font-semibold text-theme-text-primary truncate flex items-center gap-1.5">
                                    {p.customer_name || '—'}
                                    <ClientStatusBadge phone={p.customer_phone} clienteId={p.customer_id} />
                                  </div>
                                  {p.customer_phone && <div className="text-[10px] font-mono text-theme-text-muted truncate">{p.customer_phone}</div>}
                                </div>
                              </>
                            ) : (
                              <span className="text-[11px] text-theme-text-muted italic">Nessun cliente</span>
                            )}
                          </div>

                          {/* Date noleggio */}
                          <div className="text-[11px] text-theme-text-secondary leading-tight">
                            <div className="font-medium">{new Date(p.pickup_date).toLocaleDateString('it-IT', { day: '2-digit', month: '2-digit', year: 'numeric', timeZone: 'Europe/Rome' })}</div>
                            <div className="text-theme-text-muted">{new Date(p.dropoff_date).toLocaleDateString('it-IT', { day: '2-digit', month: '2-digit', year: 'numeric', timeZone: 'Europe/Rome' })}</div>
                          </div>

                          {/* Durata */}
                          <div className="text-[12px] font-mono text-theme-text-primary tabular-nums">{p.rental_days}gg</div>

                          {/* Totale */}
                          <div className="text-right">
                            <div className="text-[13px] font-bold text-theme-text-primary tabular-nums">€ {formatEur(p.total_final || p.subtotal)}</div>
                            <div className="text-[9px] text-theme-text-muted">IVA inclusa</div>
                          </div>

                          {/* Stato */}
                          <div className="min-w-0">
                            <span className={`inline-block px-2 py-0.5 rounded-md text-[10px] font-bold uppercase tracking-wider ring-1 ${sb.bg}`}>
                              {STATUS_LABELS[p.status] || p.status}
                            </span>
                            {sb.sub && <div className={`text-[10px] mt-0.5 truncate ${sb.subColor}`}>{sb.sub}</div>}
                          </div>

                          {/* Azioni — compact icon buttons */}
                          <div className="flex items-center justify-end gap-0.5" onClick={(e) => e.stopPropagation()}>
                            <button
                              type="button"
                              onClick={() => setSelectedRowId(prev => prev === p.id ? null : p.id)}
                              title={selectedRowId === p.id ? 'Chiudi dettagli' : 'Visualizza dettagli'}
                              className={`grid w-7 h-7 place-items-center rounded-md transition-colors ${
                                selectedRowId === p.id
                                  ? 'text-cyan-300 bg-cyan-500/15'
                                  : 'text-theme-text-muted hover:text-cyan-300 hover:bg-cyan-500/10'
                              }`}
                            >
                              <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.8} d="M15 12a3 3 0 11-6 0 3 3 0 016 0z"/><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.8} d="M2.458 12C3.732 7.943 7.523 5 12 5c4.478 0 8.268 2.943 9.542 7-1.274 4.057-5.064 7-9.542 7-4.477 0-8.268-2.943-9.542-7z"/></svg>
                            </button>
                            {/* 14/10/2026: le icone Modifica / Invia / Accetta /
                                Rifiuta / Motivo / Elimina stanno in Gestisci,
                                come in Prenotazioni. Stessi handler e stesse
                                condizioni di prima. */}
                            <GestisciMenu sections={[
                              { title: 'Gestione', actions: [
                                { label: 'Modifica', visible: canEdit, onClick: () => handleEdit(p) },
                                { label: p.status === 'bozza' ? 'Invia preventivo' : 'Reinvia', visible: canSend, onClick: openSendModal },
                              ] },
                              { title: 'Esito', actions: [
                                { label: 'Accetta', visible: canAccept, onClick: () => openAcceptModal(p) },
                                { label: isNoCauzione ? 'Rifiuta + Sconto 5%' : 'Rifiuta', visible: canReject, onClick: () => isNoCauzione ? handleRejectNoCauzionePreventivo(p) : openRejectModal(p) },
                                { label: p.motivo_rifiuto ? `Motivo: ${p.motivo_rifiuto}` : 'Imposta motivo rifiuto', visible: p.status === 'rifiutato', onClick: () => openRejectModal(p) },
                              ] },
                              { title: 'Altro', actions: [
                                { label: 'Elimina preventivo', visible: puoEliminare, onClick: () => chiediEliminazione(
                                  [p.id],
                                  'Elimina preventivo',
                                  rigaRiepilogoElim(p)
                                ) },
                              ] },
                            ]} />
                          </div>
                        </div>
                      )
                    })}
                  </div>

                  {/* Pagination footer */}
                  <div className="flex items-center justify-between px-4 py-3 border-t border-theme-border text-[11px] text-theme-text-muted">
                    <div className="flex items-center gap-2">
                      <span>Mostra <strong className="text-theme-text-primary font-mono">{pageRows.length}</strong> di <strong className="text-theme-text-primary font-mono">{totalePreventivi}</strong> risultati</span>
                    </div>
                    <div className="flex items-center gap-1">
                      <button
                        onClick={() => setListPage(1)}
                        disabled={safePage === 1}
                        className="w-7 h-7 grid place-items-center rounded-md text-theme-text-secondary hover:bg-theme-bg-tertiary disabled:opacity-30"
                      >«</button>
                      <button
                        onClick={() => setListPage(p => Math.max(1, p - 1))}
                        disabled={safePage === 1}
                        className="w-7 h-7 grid place-items-center rounded-md text-theme-text-secondary hover:bg-theme-bg-tertiary disabled:opacity-30"
                      >‹</button>
                      {Array.from({ length: Math.min(5, totalPages) }, (_, i) => {
                        let n = i + 1
                        if (totalPages > 5) {
                          if (safePage <= 3) n = i + 1
                          else if (safePage >= totalPages - 2) n = totalPages - 4 + i
                          else n = safePage - 2 + i
                        }
                        return (
                          <button
                            key={n}
                            onClick={() => setListPage(n)}
                            className={`w-7 h-7 grid place-items-center rounded-md text-[11px] font-semibold ${
                              n === safePage
                                ? 'bg-cyan-500/20 text-cyan-200 ring-1 ring-cyan-500/40'
                                : 'text-theme-text-secondary hover:bg-theme-bg-tertiary'
                            }`}
                          >{n}</button>
                        )
                      })}
                      {totalPages > 5 && safePage < totalPages - 2 && <span className="text-theme-text-muted px-1">…</span>}
                      {totalPages > 5 && safePage < totalPages - 2 && (
                        <button
                          onClick={() => setListPage(totalPages)}
                          className="w-7 h-7 grid place-items-center rounded-md text-[11px] font-semibold text-theme-text-secondary hover:bg-theme-bg-tertiary"
                        >{totalPages}</button>
                      )}
                      <button
                        onClick={() => setListPage(p => Math.min(totalPages, p + 1))}
                        disabled={safePage === totalPages}
                        className="w-7 h-7 grid place-items-center rounded-md text-theme-text-secondary hover:bg-theme-bg-tertiary disabled:opacity-30"
                      >›</button>
                      <button
                        onClick={() => setListPage(totalPages)}
                        disabled={safePage === totalPages}
                        className="w-7 h-7 grid place-items-center rounded-md text-theme-text-secondary hover:bg-theme-bg-tertiary disabled:opacity-30"
                      >»</button>
                    </div>
                  </div>
                </>
              )
            })()}

            {/* 02/09/2026 — qui c'era una SECONDA tabella, `className="hidden"`,
                che ridisegnava tutti i preventivi filtrati. Non si vedeva mai
                (display:none la toglie anche ai lettori di schermo) ma il
                browser la costruiva per intero: con 1.400 preventivi erano
                decine di migliaia di nodi a ogni apertura della tab. */}
          </div>
          </div>
        )}

        {/* Mobile list — iOS-style grouped cards (< 640px). Reuses the same
            filtered array; keeps desktop table above untouched. Every action
            the desktop Azioni column exposes is mirrored as a pill button in
            the card footer so admins can Modifica / Invia / Converti /
            Rifiutato without a desktop. */}
        {!loading && preventivi.length > 0 && (
          <div className="sm:hidden space-y-2">
            {righePagina.map(p => {
              const statusTone: Record<string, string> = {
                bozza: 'bg-gray-500/15 text-gray-400',
                inviato: 'bg-blue-500/15 text-blue-400',
                accettato: 'bg-green-500/15 text-green-500',
                rifiutato: 'bg-red-500/15 text-red-400',
                scaduto: 'bg-amber-500/15 text-amber-500',
              }
              const canEdit = p.status === 'bozza' || p.status === 'inviato' || p.status === 'accettato'
              const canSend = p.status === 'bozza' || p.status === 'inviato'
              const canConvert = p.status === 'bozza' || p.status === 'inviato'
              const canReject = p.status === 'bozza' || p.status === 'inviato' || p.status === 'accettato' || p.status === 'scaduto'
              const canEditMotivo = p.status === 'rifiutato'
              return (
                <div
                  key={p.id}
                  className="bg-theme-bg-tertiary/60 rounded-2xl p-4 border border-theme-border/60"
                >
                  <div className="flex items-start justify-between gap-3 mb-2">
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="text-[15px] font-semibold text-theme-text-primary truncate">{p.vehicle_name}</span>
                        {p.source === 'website_no_cauzione' && (
                          <span className="px-1.5 py-0.5 rounded-full text-[9px] font-bold bg-orange-600 text-white uppercase tracking-wide">No Cauzione</span>
                        )}
                        {p.source === 'website' && (
                          <span className="px-1.5 py-0.5 text-[9px] font-bold rounded bg-blue-500/20 text-blue-400">SITO</span>
                        )}
                      </div>
                      {p.customer_name && (
                        <div className="text-[12px] text-theme-text-muted truncate flex items-center gap-1.5 flex-wrap">
                          <span className="truncate">{p.customer_name}{p.customer_phone ? ` · ${p.customer_phone}` : ''}</span>
                          <ClientStatusBadge phone={p.customer_phone} clienteId={p.customer_id} />
                        </div>
                      )}
                      {!p.customer_name && p.customer_phone && <div className="text-[12px] text-theme-text-muted">{p.customer_phone}</div>}
                    </div>
                    <span className={`shrink-0 px-2 py-0.5 rounded-full text-[10px] font-semibold uppercase tracking-wide ${statusTone[p.status] || 'bg-gray-500/15 text-gray-400'}`}>
                      {STATUS_LABELS[p.status] || p.status}
                    </span>
                  </div>

                  <div className="grid grid-cols-[1fr_auto] gap-y-1 gap-x-3 text-[12px]">
                    <span className="text-theme-text-muted">Noleggio</span>
                    <span className="text-theme-text-primary tabular-nums">
                      {new Date(p.pickup_date).toLocaleDateString('it-IT', { day: '2-digit', month: '2-digit', timeZone: 'Europe/Rome' })}
                      {' → '}
                      {new Date(p.dropoff_date).toLocaleDateString('it-IT', { day: '2-digit', month: '2-digit', timeZone: 'Europe/Rome' })}
                      <span className="text-theme-text-muted ml-1">· {p.rental_days}gg</span>
                    </span>
                    <span className="text-theme-text-muted">Subtotale</span>
                    <span className="text-theme-text-primary tabular-nums">{formatEur(p.subtotal)}</span>
                    <span className="text-theme-text-muted">{p.sconto > 0 ? 'Scontato' : 'Totale'}</span>
                    <span className="text-dr7-gold font-semibold tabular-nums">{formatEur(p.total_final)}</span>
                  </div>

                  {/* Action row — mirrors the desktop Azioni column, gated by
                      the same status rules. Wraps onto a second row when
                      needed so every button stays a full 44pt tap target. */}
                  {/* Always render the action row — "Invia coefficienti" lives
                      here regardless of other gates so it's reachable on every
                      preventivo (bozza/inviato/accettato/rifiutato/scaduto). */}
                  {(
                    <div className="flex justify-end mt-3 pt-3 border-t border-theme-border/40">
                      {/* 14/10/2026: stesse azioni di prima, tutte in Gestisci. */}
                      <GestisciMenu size="md" sections={[
                        { title: 'Gestione', actions: [
                          { label: 'Modifica', visible: canEdit, onClick: () => handleEdit(p) },
                          { label: 'Invia', visible: canSend, onClick: async () => {
                            setSelectedPreventivo(p)
                            setWhatsappPhone(p.customer_phone || '')
                            setPreviewMessage('')
                            setIncludeCoefficienti(false)
                            const preview = await formatWhatsAppMessage(p, { includeCoefficienti: false })
                            if (!preview) {
                              const which = (p.sconto || 0) > 0 ? '"Preventivo WhatsApp"' : '"Preventivo senza sconto"'
                              toast.error(`Template ${which} vuoto o disattivato in Messaggi di Sistema Pro. Compilalo prima di inviare.`)
                              return
                            }
                            setPreviewMessage(preview)
                            setShowPhoneModal(true)
                          } },
                          // 2026-05-20: bottone "Invia coefficienti" rimosso
                          // completamente (anche dalla view card mobile).
                        ] },
                        { title: 'Esito', actions: [
                          { label: 'Accetta', visible: canConvert, onClick: () => openAcceptModal(p) },
                          { label: 'Rifiuta', visible: canReject, onClick: () => openRejectModal(p) },
                          { label: p.motivo_rifiuto ? `Motivo: ${p.motivo_rifiuto}` : 'Imposta motivo', visible: canEditMotivo, onClick: () => openRejectModal(p) },
                        ] },
                        { title: 'Altro', actions: [
                          { label: 'Elimina', visible: puoEliminare, onClick: () => chiediEliminazione([p.id], 'Elimina preventivo', rigaRiepilogoElim(p)) },
                        ] },
                      ]} />
                    </div>
                  )}
                </div>
              )
            })}
          </div>
        )}
        </>}

        {/* Phone Modal — iOS-style sheet on mobile, centred card on desktop.
            Structure: sticky header + scrollable body + sticky action bar so
            the action buttons are always reachable even when the preview is
            very long. */}
        {showPhoneModal && selectedPreventivo && (
          <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/60">
            <div className="bg-theme-bg-secondary w-full sm:max-w-md sm:mx-4 sm:rounded-2xl rounded-t-2xl flex flex-col max-h-[92vh] sm:max-h-[85vh]">
              {/* Sticky header */}
              <div className="shrink-0 px-5 pt-4 pb-3 border-b border-theme-border flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <h3 className="text-[17px] font-semibold text-theme-text-primary">
                    {isPreventivoTemplateOnly ? 'Template Preventivo' : 'Invia Preventivo via WhatsApp'}
                  </h3>
                  <p className="text-[12px] text-theme-text-muted truncate">{selectedPreventivo.vehicle_name} · {formatEur(selectedPreventivo.total_final)}</p>
                </div>
                <button
                  type="button"
                  aria-label="Chiudi"
                  onClick={() => { setShowPhoneModal(false); setWhatsappPhone('') }}
                  className="shrink-0 w-8 h-8 rounded-full bg-theme-bg-tertiary text-theme-text-muted flex items-center justify-center text-[18px] leading-none active:opacity-60"
                >
                  ×
                </button>
              </div>

              {/* Scrollable body — all form content lives here */}
              <div className="flex-1 overflow-y-auto overscroll-contain px-5 py-4 space-y-4">
                {isPreventivoTemplateOnly ? (
                  /* 2026-05-20: template-only mode (Nicola Frongia & simili).
                     Nessuna ricerca cliente, nessun campo telefono, nessun
                     invio diretto. Solo preview formattato + bottone Copia
                     da incollare manualmente nella propria chat WhatsApp. */
                  <div>
                    <p className="text-[12px] text-theme-text-muted mb-2">
                      Copia il messaggio qui sotto e incollalo nella tua chat WhatsApp con il cliente.
                    </p>
                    <label className="block text-sm font-medium text-theme-text-secondary mb-1">Anteprima formattata</label>
                    <div
                      className="w-full bg-theme-bg-primary rounded p-3 text-xs text-theme-text-primary whitespace-pre-wrap break-words border border-theme-border/50"
                      dangerouslySetInnerHTML={{ __html: renderWhatsAppHtml(previewMessage) }}
                    />
                  </div>
                ) : (
                  <>
                    <div>
                      <label className="block text-sm font-medium text-theme-text-secondary mb-1">Cerca Cliente</label>
                      <CustomerAutocomplete
                        customers={customers}
                        selectedCustomerId={selectedCustomerId}
                        onSelectCustomer={(id) => {
                          setSelectedCustomerId(id)
                          const c = customers.find((c: any) => c.id === id)
                          if (c?.phone) setWhatsappPhone(c.phone)
                        }}
                        placeholder="Nome, email o telefono..."
                        required={false}
                      />
                    </div>

                    <Input
                      label="Numero di Telefono"
                      type="tel"
                      value={whatsappPhone}
                      onChange={(e) => setWhatsappPhone(e.target.value)}
                      placeholder="393xxxxxxxxx"
                    />

                    <div>
                      <label className="block text-sm font-medium text-theme-text-secondary mb-1">Messaggio (modificabile prima dell'invio)</label>
                      <textarea
                        value={previewMessage}
                        onChange={(e) => setPreviewMessage(e.target.value)}
                        rows={10}
                        className="w-full bg-theme-bg-primary rounded p-3 text-xs text-theme-text-primary whitespace-pre-wrap font-mono focus:outline-none focus:ring-1 focus:ring-dr7-gold resize-y"
                      />
                      <p className="text-[11px] text-theme-text-muted mt-1">
                        Template caricato da {(selectedPreventivo.sconto || 0) > 0 ? '"Preventivo WhatsApp"' : '"Preventivo senza sconto"'} in Messaggi di Sistema Pro.
                      </p>

                      <label className="block text-sm font-medium text-theme-text-secondary mt-3 mb-1">Anteprima formattata</label>
                      <div
                        className="w-full bg-theme-bg-primary rounded p-3 text-xs text-theme-text-primary whitespace-pre-wrap break-words"
                        dangerouslySetInnerHTML={{ __html: renderWhatsAppHtml(previewMessage) }}
                      />
                    </div>
                  </>
                )}
              </div>

              {/* Sticky action bar — always reachable */}
              <div className="shrink-0 px-5 py-3 border-t border-theme-border bg-theme-bg-secondary flex flex-col-reverse sm:flex-row sm:justify-end gap-2 sm:gap-3 pb-[calc(0.75rem+env(safe-area-inset-bottom))]">
                <Button variant="secondary" className="w-full sm:w-auto" onClick={() => { setShowPhoneModal(false); setWhatsappPhone('') }}>
                  {isPreventivoTemplateOnly ? 'Chiudi' : 'Annulla'}
                </Button>
                {isPreventivoTemplateOnly ? (
                  <Button
                    className="w-full sm:w-auto"
                    disabled={!previewMessage.trim()}
                    onClick={() => {
                      navigator.clipboard.writeText(previewMessage)
                      toast.success('Messaggio copiato — incollalo nella tua chat WhatsApp')
                    }}
                  >
                    Copia messaggio
                  </Button>
                ) : (
                  <Button
                    className="w-full sm:w-auto"
                    disabled={!whatsappPhone.trim() || !previewMessage.trim() || sendingWhatsapp}
                    onClick={() => handleSendWhatsApp(selectedPreventivo, whatsappPhone.trim(), previewMessage)}
                  >
                    {sendingWhatsapp ? 'Invio...' : 'Invia WhatsApp'}
                  </Button>
                )}
              </div>
            </div>
          </div>
        )}

        {/* Modal motivo rifiuto — mounted in list view so CustomEvent listener
            is active when user clicks "Rifiutato" from this view */}
        <PreventivoRejectModal onConfirm={confirmReject} />
        <PreventivoAcceptModal onConfirm={confirmAccept} customers={customers} />
      </div>
    )
  }

  // ═══ FORM VIEW (Nuovo / Modifica Preventivo) ═══
  return (
    // Desktop layout unchanged. Mobile: sticky top nav + inline action row
    // at the end of the form (no fixed bottom bar — too fragile across
    // different webview/drawer layouts).
    <div className="space-y-6">
      {/* Mobile iOS-style nav bar (< 640px) */}
      <div className="sm:hidden sticky top-0 -mx-4 px-4 py-3 bg-theme-bg-primary/90 backdrop-blur-md border-b border-theme-border z-30 flex items-center justify-between">
        <button
          type="button"
          onClick={() => { setView('list'); setEditingId(null); resetForm() }}
          className="flex items-center gap-1 text-[15px] text-dr7-gold active:opacity-60"
        >
          <svg width="11" height="18" viewBox="0 0 11 18" fill="none" aria-hidden="true">
            <path d="M10 1L2 9L10 17" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"/>
          </svg>
          <span>Lista</span>
        </button>
        <div className="text-[17px] font-semibold text-theme-text-primary truncate">
          {editingId ? 'Modifica' : 'Nuovo Preventivo'}
        </div>
        <div className="w-[60px]" aria-hidden="true" />
      </div>

      {/* Desktop header (≥ 640px) */}
      <div className="hidden sm:flex items-center justify-between">
        <h2 className="text-2xl font-bold text-theme-text-primary">{editingId ? 'Modifica Preventivo' : 'Nuovo Preventivo'} — {BUSINESS_LABELS[biz]}</h2>
        <Button variant="secondary" onClick={() => { setView('list'); setEditingId(null); resetForm() }}>Torna alla Lista</Button>
      </div>

      {/* Pannello "Richiesta dal cliente" — sempre visibile quando il
          preventivo arriva dal sito. Mostra i valori originali che il
          cliente ha visto/inserito. Read-only: per modificare si usa
          il form sotto (le modifiche ricalcolano il totale in tempo
          reale grazie alla rimozione del prezzo congelato). */}
      {editingId && editingPreventivo && editingPreventivo.source?.startsWith('website') && (
        (() => {
          const p = editingPreventivo
          const ex = (p.extras_detail || {}) as Record<string, any>
          const pickupDate = new Date(p.pickup_date)
          const dropoffDate = new Date(p.dropoff_date)
          const requested: string[] = []
          if (p.insurance_option) requested.push(`Assicurazione: ${p.insurance_option}`)
          if (p.unlimited_km_total > 0 || ex.include_unlimited_km) requested.push('KM Illimitati')
          if (p.no_cauzione_total > 0 || ex.include_no_cauzione) requested.push('Senza Cauzione')
          if (p.second_driver_total > 0 || ex.include_second_driver) requested.push('2° Conducente')
          if (p.lavaggio_fee > 0 || ex.include_lavaggio) requested.push('Lavaggio')
          if (ex.include_dr7_flex) requested.push('DR7 Flex')
          if (ex.km_packages && typeof ex.km_packages === 'object' && Object.keys(ex.km_packages).length > 0) {
            const labels = Object.entries(ex.km_packages as Record<string, number>).map(([k, qty]) => `${k} ×${qty}`)
            requested.push(`Pacchetti KM: ${labels.join(', ')}`)
          }
          const isNoCauzione = p.source === 'website_no_cauzione'
          return (
            <div className={`rounded-xl border px-4 py-3 ${isNoCauzione ? 'border-orange-400/40 bg-orange-500/5' : 'border-blue-400/40 bg-blue-500/5'}`}>
              <div className="flex items-center justify-between flex-wrap gap-2 mb-2">
                <div className={`text-sm font-semibold ${isNoCauzione ? 'text-orange-300' : 'text-blue-300'}`}>
                  Richiesta dal cliente {isNoCauzione && '· Senza Cauzione'}
                </div>
                <div className="text-[11px] text-theme-text-muted">
                  Ricevuto il {new Date(p.created_at).toLocaleString('it-IT', { day: '2-digit', month: '2-digit', year: '2-digit', hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Rome' })}
                </div>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-x-4 gap-y-1 text-[12px]">
                <div><span className="text-theme-text-muted">Cliente:</span> <span className="text-theme-text-primary font-medium">{p.customer_name || '—'}</span></div>
                <div><span className="text-theme-text-muted">Telefono:</span> <span className="text-theme-text-primary">{p.customer_phone || '—'}</span></div>
                <div><span className="text-theme-text-muted">Fascia:</span> <span className="text-theme-text-primary">{p.driver_tier === 'TIER_2' ? 'A' : p.driver_tier === 'TIER_1' ? 'B' : '—'}</span></div>
                <div><span className="text-theme-text-muted">Veicolo:</span> <span className="text-theme-text-primary">{p.vehicle_name}</span></div>
                <div><span className="text-theme-text-muted">Ritiro:</span> <span className="text-theme-text-primary">{pickupDate.toLocaleDateString('it-IT', { timeZone: 'Europe/Rome' })} {pickupDate.toLocaleTimeString('it-IT', { hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Rome' })}</span></div>
                <div><span className="text-theme-text-muted">Riconsegna:</span> <span className="text-theme-text-primary">{dropoffDate.toLocaleDateString('it-IT', { timeZone: 'Europe/Rome' })} {dropoffDate.toLocaleTimeString('it-IT', { hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Rome' })}</span></div>
                <div><span className="text-theme-text-muted">Giorni:</span> <span className="text-theme-text-primary">{p.rental_days}</span></div>
                {ex.pickup_location && <div><span className="text-theme-text-muted">Ritiro:</span> <span className="text-theme-text-primary">{String(ex.pickup_location)}</span></div>}
                {ex.dropoff_location && <div><span className="text-theme-text-muted">Riconsegna:</span> <span className="text-theme-text-primary">{String(ex.dropoff_location)}</span></div>}
              </div>
              {requested.length > 0 && (
                <div className="mt-2 pt-2 border-t border-theme-border/50 text-[12px]">
                  <span className="text-theme-text-muted">Extra richiesti: </span>
                  <span className="text-theme-text-primary">{requested.join(' · ')}</span>
                </div>
              )}
              <div className="mt-2 pt-2 border-t border-theme-border/50 flex items-center justify-between flex-wrap gap-2 text-[12px]">
                <div>
                  <span className="text-theme-text-muted">Totale visto dal cliente: </span>
                  <span className="text-theme-text-primary font-bold tabular-nums">{formatEur(p.total_final || p.subtotal || 0)}</span>
                  {p.sconto > 0 && <span className="ml-2 text-[11px] text-green-400">(sconto: {formatEur(p.sconto)})</span>}
                </div>
                <div className="text-theme-text-muted/70 italic text-[11px]">
                  Modifica i campi sotto — il totale si ricalcola in tempo reale.
                </div>
              </div>
            </div>
          )
        })()
      )}

      {/* Vehicle + Fascia/Customer combined dropdown */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        <Select
          label={`${assetLabels.asset} *`}
          value={form.vehicle_id}
          onChange={(e) => {
            const newId = e.target.value
            const v = vehicles.find(x => x.id === newId)
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            const m = (v?.metadata || {}) as any
            // Auto-popola le specs dalla scheda veicolo (Veicoli > metadata)
            // cosi' i placeholder {vehicle_year}/{vehicle_specs_short}/{vehicle_specs}
            // sono sempre pieni nel preventivo. Se l'admin vuole ridefinirli,
            // puo' editare i campi a mano sotto.
            setForm(prev => ({
              ...prev,
              vehicle_id: newId,
              insurance_option: '',
              model_year: m.model_year != null ? String(m.model_year) : prev.model_year,
              cv: m.cv != null ? String(m.cv) : prev.cv,
              acceleration_0_100: m.acceleration_0_100 != null ? String(m.acceleration_0_100) : prev.acceleration_0_100,
            }))
            // 05/10/2026 (direzione): avviso "slot non disponibile" SUBITO
            // alla scelta del mezzo, non solo al Salva. Annulla = mezzo tolto.
            if (v && form.pickup_date && form.return_date && !slotOverrideId) {
              void (async () => {
                const windowStart = romeDateFromParts(form.pickup_date)
                const windowEnd = romeDateFromParts(form.return_date, '23:59', 59)
                windowStart.setDate(windowStart.getDate() - 1)
                windowEnd.setDate(windowEnd.getDate() + 1)
                const { data: windowBookings } = await supabase
                  .from('bookings')
                  .select('id,vehicle_id,vehicle_plate,vehicle_name,customer_name,pickup_date,dropoff_date,status,service_type,payment_method,payment_status')
                  .lt('pickup_date', windowEnd.toISOString())
                  .gt('dropoff_date', windowStart.toISOString())
                const esito = isVehicleAvailable(
                  {
                    id: v.id,
                    display_name: v.display_name,
                    plate: v.plate,
                    status: (v.status === 'available' || v.status === 'rented' || v.status === 'maintenance' || v.status === 'retired')
                      ? v.status
                      : 'available',
                    daily_rate: v.daily_rate,
                    category: (v.category as AvailabilityVehicle['category']) || undefined,
                    metadata: v.metadata,
                    created_at: '',
                    updated_at: '',
                  },
                  form.pickup_date,
                  form.return_date,
                  form.pickup_time,
                  form.return_time,
                  (windowBookings || []) as AvailabilityBooking[],
                )
                if (esito.available) return
                const dettaglio = esito.reason || 'Slot non disponibile'
                if (await confermaSlotOccupato(dettaglio)) {
                  slotAvvisoAccettatoRef.current = dettaglio
                } else {
                  setForm(prev => prev.vehicle_id === newId ? { ...prev, vehicle_id: '' } : prev)
                }
              })()
            }
          }}
          options={[
            { value: '', label: `Seleziona ${assetLabels.asset.toLowerCase()}...` },
            ...vehicles.map(v => ({ value: v.id, label: `${v.display_name}${v.plate ? ` (${v.plate})` : ''}${v.status === 'maintenance' ? ' [Manutenzione]' : ''}` }))
          ]}
        />
        <div>
          <label className="block text-sm font-medium text-theme-text-secondary mb-2">Fascia Cliente</label>
          <Select
            value={form.driver_tier}
            onChange={(e) => setForm(prev => ({ ...prev, driver_tier: e.target.value as DriverTier, insurance_option: '' }))}
            options={[
              { value: 'TIER_2', label: 'Fascia A (26-69, patente 5+ anni)' },
              { value: 'TIER_1', label: 'Fascia B (21-25 o patente 3-4 anni)' },
            ]}
          />
          <div className="mt-2 flex gap-2">
            {([true, false] as const).map(val => (
              <button
                key={String(val)}
                type="button"
                onClick={() => setForm(prev => ({ ...prev, residente_sardegna: val }))}
                className={`flex-1 py-2 rounded-lg text-xs font-medium transition-all ${
                  form.residente_sardegna === val
                    ? 'bg-dr7-gold text-white'
                    : 'bg-theme-bg-tertiary text-theme-text-muted border border-theme-border hover:border-theme-text-muted'
                }`}
              >
                {val ? 'Residente Sardegna' : 'Non Residente'}
              </button>
            ))}
          </div>
          <div className="mt-2">
            <CustomerAutocomplete
              customers={customers}
              selectedCustomerId={selectedCustomerId}
              onSelectCustomer={(id) => {
                setSelectedCustomerId(id)
                if (!id) { setTierReason(''); return }
                const c = customers.find((x: any) => x.id === id)
                if (!c?.data_nascita || !c?.data_rilascio_patente) {
                  setTierReason('Dati mancanti — imposta fascia manualmente')
                  return
                }
                try {
                  const age = calculateAge(c.data_nascita)
                  const licYears = calculateLicenseYears(c.data_rilascio_patente)
                  const tier = classifyDriverTier(age, licYears)
                  if (tier.tier === 'BLOCKED') {
                    setTierReason(`⚠️ Cliente non idoneo: ${tier.reason}`)
                    return
                  }
                  setForm(prev => ({ ...prev, driver_tier: tier.tier as DriverTier, insurance_option: '' }))
                  const fasciaLabel = tier.tier === 'TIER_2' ? 'A' : 'B'
                  setTierReason(`✓ Fascia ${fasciaLabel} auto (età ${age}, patente ${licYears} anni)`)
                } catch {
                  setTierReason('')
                }
              }}
              placeholder="Cerca cliente per auto-impostare Fascia..."
              required={false}
            />
            {tierReason && (
              <div className={`mt-1 text-xs ${tierReason.startsWith('⚠️') ? 'text-red-400' : tierReason.includes('mancanti') ? 'text-amber-400' : 'text-green-400'}`}>
                {tierReason}
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Vehicle Specs */}
      {selectedVehicle && (
        <div className="grid grid-cols-1 md:grid-cols-3 gap-4 p-4 bg-theme-bg-tertiary/50 border border-theme-border rounded-lg">
          <p className="col-span-full text-sm text-theme-text-muted font-semibold">
            Scheda Tecnica (visibile nel preventivo WhatsApp)
          </p>
          <Input label="Anno Modello" type="number" value={form.model_year} onChange={(e) => setForm(prev => ({ ...prev, model_year: e.target.value }))} placeholder="2025" />
          <Input label="Cavalli (CV)" type="number" value={form.cv} onChange={(e) => setForm(prev => ({ ...prev, cv: e.target.value }))} placeholder="400" />
          <Input label="0-100 km/h (s)" type="number" step="0.1" value={form.acceleration_0_100} onChange={(e) => setForm(prev => ({ ...prev, acceleration_0_100: e.target.value }))} placeholder="3.8" />
        </div>
      )}

      {/* Dates */}
      <div className={`grid grid-cols-1 sm:grid-cols-2 md:grid-cols-4 gap-3 sm:gap-4 ${slotUnavailableWarning ? 'p-3 rounded-lg border-2 border-red-500/60 bg-red-500/5' : ''}`}>
        <Input label="Data Ritiro *" type="date" value={form.pickup_date} onChange={(e) => {
          const newPickup = e.target.value
          // Auto-advance return date to the day after pickup unless the
          // admin already configured a longer rental (return strictly
          // after the new pickup date).
          let nextReturn = ''
          if (newPickup) {
            const d = new Date(newPickup + 'T12:00:00')
            d.setDate(d.getDate() + 1)
            nextReturn = d.toISOString().split('T')[0]
          }
          setForm(prev => {
            const currentReturn = prev.return_date
            const keepCurrent = currentReturn && currentReturn > newPickup
            return {
              ...prev,
              pickup_date: newPickup,
              return_date: keepCurrent ? currentReturn : nextReturn,
            }
          })
        }} />
        <Select label="Ora Ritiro" value={form.pickup_time} onChange={(e) => {
          const newPickupTime = e.target.value
          const [h, m] = newPickupTime.split(':').map(Number)
          const d = new Date(); d.setHours(h, m, 0); d.setMinutes(d.getMinutes() - 90)
          const autoReturn = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
          setForm(prev => ({ ...prev, pickup_time: newPickupTime, return_time: autoReturn }))
        }} options={buildTimeOptions(form.pickup_date, 'pickup')} />
        <Input label="Data Riconsegna *" type="date" value={form.return_date} onChange={(e) => setForm(prev => ({ ...prev, return_date: e.target.value }))} />
        <Select label="Ora Riconsegna (auto: ritiro -1h30)" value={form.return_time} onChange={(e) => {
          const v = e.target.value
          setForm(prev => ({ ...prev, return_time: v }))
        }} options={buildTimeOptions(form.return_date, 'return')} />
      </div>

      {slotUnavailableWarning && (
        <div className="flex items-start gap-2 p-3 rounded-lg bg-red-500/10 border border-red-500/30">
          <span className="text-red-400 text-lg leading-none">⚠</span>
          <div className="flex-1">
            <p className="text-sm text-red-300 font-medium">Slot non disponibile</p>
            <p className="text-xs text-red-300/80 mt-1">{slotUnavailableWarning}</p>
            {!slotOverrideId && (
              <p className="mt-2 text-xs text-red-300/80 italic">L'autorizzazione direzionale verrà richiesta al Salva.</p>
            )}
          </div>
        </div>
      )}

      {slotOverrideId && (
        <div className="p-2 rounded-lg bg-amber-500/10 border border-amber-500/30 text-xs text-amber-300">
          ✓ Autorizzazione concessa per questo slot — puoi procedere con il salvataggio.
        </div>
      )}

      {rentalDays > 0 && (
        <p className="text-sm text-theme-text-muted">
          Durata: <strong className="text-theme-text-primary">{rentalDays} giorn{rentalDays === 1 ? 'o' : 'i'}</strong>
        </p>
      )}

      {/* Pickup / Dropoff Locations */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        <div className="space-y-2">
          <Select
            label="Luogo Ritiro"
            value={form.pickup_location}
            onChange={(e) => {
              const loc = LOCATIONS.find(l => l.value === e.target.value)
              setForm(prev => ({
                ...prev,
                pickup_location: e.target.value,
                delivery_fee: loc && e.target.value !== 'domicilio' ? String(loc.fee) : prev.delivery_fee,
                delivery_address: '',
                delivery_km: e.target.value !== 'domicilio' ? 0 : prev.delivery_km,
              }))
            }}
            options={LOCATIONS.map(l => ({ value: l.value, label: l.label }))}
          />
          {form.pickup_location === 'domicilio' && (
            <div className="space-y-2">
              <AddressAutocomplete
                label="Indirizzo consegna (basta la città)"
                value={form.delivery_address}
                onChange={(v) => setForm(prev => ({ ...prev, delivery_address: v }))}
                placeholder="Es. Cagliari oppure Via Roma 15, Cagliari"
                onSelectParts={(parts) => {
                  const km = (parts.lat != null && parts.lon != null)
                    ? kmFromDR7Office({ lat: parts.lat, lon: parts.lon })
                    : 0
                  const rate = deliveryRateForVehicle ?? 0
                  const fee = km * rate
                  // BUG FIX 2026-05-18: rispetta il prezzo manuale digitato
                  // dall'admin (storico — vedi nota 2026-05-29 sotto).
                  // 2026-05-29: il guard "keepManual = currentFee > 0" bloccava
                  // QUALSIASI ricalcolo appena delivery_fee era != 0, quindi
                  // cambiando indirizzo restava il vecchio prezzo (bug "prezzo
                  // hardcoded / falso, non calcola dall'indirizzo"). Selezionare
                  // un indirizzo dai suggerimenti e' un segnale esplicito di
                  // "ricalcola dalla distanza": sovrascriviamo sempre col valore
                  // km×tariffa. L'admin puo' comunque correggere a mano il campo
                  // Costo dopo. Se la tariffa categoria non e' configurata
                  // (rate 0 → fee 0) lasciamo il valore precedente per non
                  // azzerare un prezzo manuale.
                  setForm(prev => ({
                    ...prev,
                    delivery_address: parts.full,
                    delivery_km: km,
                    delivery_fee: fee > 0 ? fee.toFixed(2) : prev.delivery_fee,
                    delivery_tariffa: fee > 0 ? rate : null,
                  }))
                }}
              />
              {deliveryRateMissing && (
                <div className="text-[11px] text-amber-400 bg-amber-500/10 border border-amber-500/30 rounded px-2 py-1">
                  Prezzo consegna domicilio non configurato per la categoria "{proCategoryKey}". Configura in Centralina Pro &gt; Servizi &gt; Consegna a Domicilio oppure inserisci il costo manualmente.
                </div>
              )}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                <div className="bg-theme-bg-tertiary/40 border border-theme-border rounded px-3 py-2">
                  <div className="text-[10px] uppercase tracking-wider text-theme-text-muted">Distanza dall'ufficio</div>
                  <div className="font-semibold text-sm text-theme-text-primary tabular-nums">
                    {form.delivery_km > 0 ? `${form.delivery_km} km` : '—'}
                  </div>
                  <div className="text-[10px] text-theme-text-muted mt-0.5">
                    {form.delivery_km > 0 && deliveryRateForVehicle != null
                      ? `${form.delivery_km} km × €${deliveryRateForVehicle.toFixed(2)}/km`
                      : form.delivery_km > 0
                        ? `${form.delivery_km} km (prezzo non configurato)`
                        : 'Seleziona un indirizzo dai suggerimenti'}
                  </div>
                </div>
                <Input
                  label="Costo consegna (€)"
                  type="number"
                  value={form.delivery_fee}
                  onChange={(e) => setForm(prev => ({ ...prev, delivery_fee: e.target.value }))}
                  placeholder="0"
                />
              </div>
              {costoTragitto(form.delivery_km, deliveryRateForVehicle) > 0 && !eCostoCalcolato(form.delivery_fee, form.delivery_km, deliveryRateForVehicle) && (
                <button
                  type="button"
                  onClick={() => setForm(prev => ({
                    ...prev,
                    delivery_fee: costoTragitto(prev.delivery_km, deliveryRateForVehicle).toFixed(2),
                    delivery_tariffa: deliveryRateForVehicle,
                  }))}
                  className="text-left text-[11px] text-amber-400 underline"
                >
                  Da Centralina sono {formatEur(costoTragitto(form.delivery_km, deliveryRateForVehicle))}: usa questo prezzo
                </button>
              )}
            </div>
          )}
        </div>
        <div className="space-y-2">
          <Select
            label="Luogo Riconsegna"
            value={form.dropoff_location}
            onChange={(e) => {
              const loc = LOCATIONS.find(l => l.value === e.target.value)
              setForm(prev => ({
                ...prev,
                dropoff_location: e.target.value,
                pickup_fee: loc && e.target.value !== 'domicilio' ? String(loc.fee) : prev.pickup_fee,
                pickup_address: '',
                pickup_km: e.target.value !== 'domicilio' ? 0 : prev.pickup_km,
              }))
            }}
            options={LOCATIONS.map(l => ({ value: l.value, label: l.label }))}
          />
          {form.dropoff_location === 'domicilio' && (
            <div className="space-y-2">
              <AddressAutocomplete
                label="Indirizzo ritiro (basta la città)"
                value={form.pickup_address}
                onChange={(v) => setForm(prev => ({ ...prev, pickup_address: v }))}
                placeholder="Es. Cagliari oppure Via Roma 15, Cagliari"
                onSelectParts={(parts) => {
                  const km = (parts.lat != null && parts.lon != null)
                    ? kmFromDR7Office({ lat: parts.lat, lon: parts.lon })
                    : 0
                  const rate = deliveryRateForVehicle ?? 0
                  const fee = km * rate
                  // BUG FIX 2026-05-18: rispetta il prezzo manuale digitato
                  // dall'admin (stesso fix di delivery_fee).
                  // 2026-05-29: vedi nota in delivery_fee — selezionare un
                  // indirizzo ricalcola sempre il costo da km×tariffa; se la
                  // tariffa categoria non e' configurata teniamo il valore
                  // precedente per non azzerare un prezzo manuale.
                  setForm(prev => ({
                    ...prev,
                    pickup_address: parts.full,
                    pickup_km: km,
                    pickup_fee: fee > 0 ? fee.toFixed(2) : prev.pickup_fee,
                    pickup_tariffa: fee > 0 ? rate : null,
                  }))
                }}
              />
              {deliveryRateMissing && (
                <div className="text-[11px] text-amber-400 bg-amber-500/10 border border-amber-500/30 rounded px-2 py-1">
                  Prezzo consegna domicilio non configurato per la categoria "{proCategoryKey}". Configura in Centralina Pro &gt; Servizi &gt; Consegna a Domicilio oppure inserisci il costo manualmente.
                </div>
              )}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                <div className="bg-theme-bg-tertiary/40 border border-theme-border rounded px-3 py-2">
                  <div className="text-[10px] uppercase tracking-wider text-theme-text-muted">Distanza dall'ufficio</div>
                  <div className="font-semibold text-sm text-theme-text-primary tabular-nums">
                    {form.pickup_km > 0 ? `${form.pickup_km} km` : '—'}
                  </div>
                  <div className="text-[10px] text-theme-text-muted mt-0.5">
                    {form.pickup_km > 0 && deliveryRateForVehicle != null
                      ? `${form.pickup_km} km × €${deliveryRateForVehicle.toFixed(2)}/km`
                      : form.pickup_km > 0
                        ? `${form.pickup_km} km (prezzo non configurato)`
                        : 'Seleziona un indirizzo dai suggerimenti'}
                  </div>
                </div>
                <Input
                  label="Costo ritiro (€)"
                  type="number"
                  value={form.pickup_fee}
                  onChange={(e) => setForm(prev => ({ ...prev, pickup_fee: e.target.value }))}
                  placeholder="0"
                />
              </div>
              {costoTragitto(form.pickup_km, deliveryRateForVehicle) > 0 && !eCostoCalcolato(form.pickup_fee, form.pickup_km, deliveryRateForVehicle) && (
                <button
                  type="button"
                  onClick={() => setForm(prev => ({
                    ...prev,
                    pickup_fee: costoTragitto(prev.pickup_km, deliveryRateForVehicle).toFixed(2),
                    pickup_tariffa: deliveryRateForVehicle,
                  }))}
                  className="text-left text-[11px] text-amber-400 underline"
                >
                  Da Centralina sono {formatEur(costoTragitto(form.pickup_km, deliveryRateForVehicle))}: usa questo prezzo
                </button>
              )}
            </div>
          )}
        </div>
      </div>

      {/* Itinerario a tappe (02/09/2026) — indipendente da consegna/ritiro:
          serve quando il preventivo copre un percorso a piu' punti. */}
      <ItinerarioTappe
        valore={form.itinerario}
        onChange={(v) => setForm(prev => ({ ...prev, itinerario: v }))}
        tariffaCentralina={deliveryRateForVehicle}
        categoriaLabel={selectedVehicle ? categoriaLabel : ''}
      />

      {/* Revenue Pricing Info */}
      {revenueLoading && (
        <p className="text-sm text-theme-text-muted animate-pulse">Calcolo prezzo revenue management...</p>
      )}

      {/* Maggiorazione */}
      <Input
        label="Maggiorazione Preventivo (%)"
        type="number"
        step="0.1"
        value={form.maggiorazione_pct}
        onChange={(e) => setForm(prev => ({ ...prev, maggiorazione_pct: e.target.value }))}
        placeholder="0"
      />

      {/* 2026-08-24 (direzione): assicurazione, cauzione, km e lavaggio sono
          concetti del Noleggio Terra. Una barca non fa chilometri e non si
          assicura come un'auto — e' lo stesso motivo per cui non compaiono
          nel form delle Prenotazioni di Mare, Aria e Soggiorni. Mostrarle
          qui sarebbe peggio che ometterle: campi da compilare che non
          finiscono da nessuna parte. I Servizi restano, per tutti. */}
      {!isAltroBusiness && (<>
      {/* Insurance — 2026-05-22: convertito da dropdown a lista di radio
          card visibili sempre. Prima era un Select e veniva saltato spesso
          (l'operatore non lo apriva e il preventivo partiva senza assicurazione).
          'Nessuna assicurazione' rimossa: ogni preventivo deve avere copertura. */}
      {insuranceOptions.length > 0 && (
        <div className="space-y-2">
          <div className="flex items-center justify-between">
            <p className="text-sm font-semibold text-theme-text-primary">Assicurazione</p>
            {!form.insurance_option && (
              <span className="text-[11px] text-amber-400 font-medium">⚠ Seleziona un'assicurazione</span>
            )}
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
            {insuranceOptions.map(i => {
              const checked = form.insurance_option === i.id
              return (
                <label key={i.id} className={`flex items-center gap-3 cursor-pointer p-2 rounded-lg border transition-colors ${checked ? 'border-dr7-gold/60 bg-dr7-gold/5' : 'border-theme-border/50 hover:bg-theme-bg-tertiary/30'}`}>
                  <input
                    type="radio"
                    name="insurance_option"
                    checked={checked}
                    onChange={() => setForm(prev => ({ ...prev, insurance_option: i.id }))}
                    className="w-4 h-4 accent-dr7-gold"
                  />
                  <span className="text-sm text-theme-text-primary">
                    {i.label} <span className="text-theme-text-muted">({formatEur(i.pricePerDay)}/giorno)</span>
                  </span>
                </label>
              )
            })}
          </div>
          {/* Accordo diverso con questo cliente: vale solo per questo
              preventivo (e per la prenotazione che ne nasce). */}
          {form.insurance_option && (
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setKaskoDaModificare(true)}
                className="text-[12px] text-dr7-gold hover:underline"
              >
                Modifica prezzo e franchigie
              </button>
              {modificaAttiva(form.insurance_option, form.kasko_una_volta) && (
                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-amber-500/10 border border-amber-500/30 text-amber-500 text-[11px]">
                  modificata solo per questa volta
                </span>
              )}
            </div>
          )}
          {kaskoDaModificare && (() => {
            const scelta = insuranceOptions.find(i => i.id === form.insurance_option)
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            const proOpt = rentalConfig ? (getInsuranceOptionById(rentalConfig as any, form.insurance_option) as any) : null
            return (
              <ModificaKaskoModal
                opzioneId={String(form.insurance_option)}
                opzioneNome={scelta?.label || proOpt?.name || String(form.insurance_option)}
                prezzoListino={scelta?.pricePerDay ?? proOpt?.daily_price ?? 0}
                franchigiaListino={proOpt?.deductible_fixed ?? ''}
                scopertoListino={proOpt?.deductible_percent ?? ''}
                valore={modificaAttiva(form.insurance_option, form.kasko_una_volta) ? form.kasko_una_volta : null}
                onClose={() => setKaskoDaModificare(false)}
                onSalva={(v) => { setForm(prev => ({ ...prev, kasko_una_volta: v })); setKaskoDaModificare(false) }}
              />
            )
          })()}
        </div>
      )}

      {/* Reparto Cauzione (2026-07-18) — opzioni dalla Centralina Pro per
          categoria × fascia × residenza. L'importo scelto slitta in prenotazione. */}
      <div className="space-y-2">
        <p className="text-sm font-semibold text-theme-text-primary">Cauzione</p>
        <select
          value={form.deposit_option_id}
          onChange={(e) => setForm(prev => ({ ...prev, deposit_option_id: e.target.value }))}
          disabled={!form.vehicle_id || depositDropdownOptions.length === 0}
          className="w-full px-3 py-2 rounded-lg bg-theme-bg-tertiary border border-theme-border text-theme-text-primary text-sm disabled:opacity-50"
        >
          <option value="">— Seleziona cauzione —</option>
          {depositDropdownOptions.map((o) => (
            <option key={o.id} value={o.id}>
              {o.label} — {formatEur(Number(o.amount) || 0)}
            </option>
          ))}
        </select>
        {!form.vehicle_id && (
          <p className="text-xs text-theme-text-muted">Seleziona prima un veicolo per vedere le cauzioni disponibili.</p>
        )}
        {form.vehicle_id && depositDropdownOptions.length === 0 && (
          <p className="text-xs text-amber-400">Nessuna cauzione configurata in Centralina Pro per questa categoria / fascia / residenza.</p>
        )}
        {selectedDepositOption && (
          <p className="text-xs text-theme-text-secondary">
            Cauzione selezionata: <span className="font-semibold text-theme-text-primary">{formatEur(selectedDepositAmount)}</span> — slitta automaticamente in prenotazione.
          </p>
        )}
      </div>

      {/* Extras Toggles */}
      <div className="space-y-3">
        <p className="text-sm font-semibold text-theme-text-primary">Extra</p>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
          <label className="flex items-center gap-3 cursor-pointer p-2 rounded-lg border border-theme-border/50 hover:bg-theme-bg-tertiary/30">
            <input type="checkbox" checked={form.include_lavaggio} onChange={(e) => setForm(prev => ({ ...prev, include_lavaggio: e.target.checked }))} className="w-4 h-4 accent-dr7-gold" />
            <span className="text-sm text-theme-text-primary">Lavaggio ({formatEur(proLavaggioFee)})</span>
          </label>
          <label className={`flex items-center gap-3 p-2 rounded-lg border border-theme-border/50 ${noCauzioneAvailable ? 'cursor-pointer hover:bg-theme-bg-tertiary/30' : 'cursor-pointer opacity-70 hover:bg-theme-bg-tertiary/20'}`}>
            <input type="checkbox" checked={form.include_no_cauzione && (noCauzioneAvailable || convOverride.hasOverride('preventivo_no_cauzione_disattivata'))} onChange={(e) => { const v = e.target.checked; if (!noCauzioneAvailable) { gateDisabledOption('preventivo_no_cauzione_disattivata', 'No Cauzione', () => handleNoCauzioneToggle(v)); return } handleNoCauzioneToggle(v) }} className="w-4 h-4 accent-dr7-gold" />
            <span className="text-sm text-theme-text-primary">
              No Cauzione ({formatEur(noCauzioneResolvedDaily)}/giorno)
              {!noCauzioneAvailable && (
                <span className="ml-2 text-xs text-amber-400">(Disattivato in Centralina Pro → richiede autorizzazione)</span>
              )}
              {noCauzioneAvailable && isFasciaB && !isValerio && (
                <span className="ml-2 text-xs text-amber-400">(Fascia B → richiede autorizzazione)</span>
              )}
            </span>
          </label>
          <label className={`flex items-center gap-3 p-2 rounded-lg border border-theme-border/50 ${cauzioneVeicoloAvailable ? 'cursor-pointer hover:bg-theme-bg-tertiary/30' : 'cursor-pointer opacity-70 hover:bg-theme-bg-tertiary/20'}`}>
            <input type="checkbox" checked={form.include_cauzione_veicoli && (cauzioneVeicoloAvailable || convOverride.hasOverride('preventivo_cauzione_veicolo_disattivata'))} onChange={(e) => { const v = e.target.checked; const set = () => setForm(prev => ({ ...prev, include_cauzione_veicoli: v })); if (!cauzioneVeicoloAvailable) { gateDisabledOption('preventivo_cauzione_veicolo_disattivata', 'Cauzione Veicolo di proprieta\'', set); return } set() }} className="w-4 h-4 accent-dr7-gold" />
            <span className="text-sm text-theme-text-primary">
              Cauzione Veicolo di proprietà ({formatEur(cauzioneVeicoliResolvedDaily)}/giorno)
              {!cauzioneVeicoloAvailable && (
                <span className="ml-2 text-xs text-amber-400">(Disattivato in Centralina Pro → richiede autorizzazione)</span>
              )}
            </span>
          </label>
          <label className={`flex items-center gap-3 p-2 rounded-lg border border-theme-border/50 ${unlimitedKmAvailable ? 'cursor-pointer hover:bg-theme-bg-tertiary/30' : 'cursor-pointer opacity-70 hover:bg-theme-bg-tertiary/20'}`}>
            <input type="checkbox" checked={form.include_unlimited_km && (unlimitedKmAvailable || convOverride.hasOverride('preventivo_km_illimitati_disattivati'))} onChange={(e) => { const v = e.target.checked; const set = () => setForm(prev => ({ ...prev, include_unlimited_km: v, ...(v ? { km_package_id: '' } : {}) })); if (!unlimitedKmAvailable) { gateDisabledOption('preventivo_km_illimitati_disattivati', 'Km Illimitati', set); return } set() }} className="w-4 h-4 accent-dr7-gold" />
            <span className="text-sm text-theme-text-primary">
              Km Illimitati ({formatEur(proUnlimitedKmDaily)}/giorno)
              {!unlimitedKmAvailable && (
                <span className="ml-2 text-xs text-amber-400">(Disattivato in Centralina Pro → richiede autorizzazione)</span>
              )}
            </span>
          </label>
          {/* === PACCHETTI KM (2026-05-16) === per la categoria del veicolo
              selezionato nel preventivo. Letti da rentalConfig.pacchetti_km
              (popolato in convertProConfig). Mutuamente esclusivo con
              include_unlimited_km. */}
          {(() => {
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            const pkgsByCat = (rentalConfig as any)?.pacchetti_km as Record<string, Array<{ id: string; km: number; sconto_pct: number; price: number; label: string }>> | undefined
            const pkgs = resolvePacchetti(selectedVehicle?.category, pkgsByCat)
            if (pkgs.length === 0) return null
            return (
              <div className="ml-1 mt-1 space-y-1">
                <div className="text-[11px] font-semibold text-theme-text-muted uppercase tracking-wider">Pacchetti KM extra (opzionale)</div>
                {pkgs.map(pkg => {
                  // 2026-05-16: multi-select cumulativo (form.km_packages).
                  const isDisabled = form.include_unlimited_km
                  const isQtyBuyable = !!(pkg as { is_quantity_buyable?: boolean }).is_quantity_buyable
                  const maxQty = isQtyBuyable ? Math.max(1, Number((pkg as { max_quantity?: number }).max_quantity) || 2) : 1
                  const qty = form.km_packages?.[pkg.id] || 0
                  const isSelected = qty > 0
                  const setQty = (q: number) => {
                    const clamped = Math.max(0, Math.min(maxQty, q))
                    setForm(prev => {
                      const next = { ...(prev.km_packages || {}) }
                      if (clamped === 0) delete next[pkg.id]
                      else next[pkg.id] = clamped
                      return { ...prev, km_packages: next }
                    })
                  }
                  return (
                    <div key={pkg.id} className={`flex items-center gap-3 p-2 rounded-lg border ${
                      isDisabled ? 'opacity-50 cursor-not-allowed border-theme-border/30'
                      : isSelected ? 'border-dr7-gold bg-dr7-gold/10'
                      : 'border-theme-border/50 hover:bg-theme-bg-tertiary/30 cursor-pointer'
                    }`}
                    onClick={() => { if (!isSelected && !isDisabled) setQty(1) }}>
                      <span className="text-sm text-theme-text-primary flex-1">
                        {pkg.label} ({pkg.km} km) {pkg.sconto_pct > 0 && <span className="text-xs text-theme-text-muted">— sconto {pkg.sconto_pct}%</span>}
                        {isQtyBuyable && !isSelected && <span className="block text-xs text-dr7-gold">+ Aggiungi più volte (max {maxQty})</span>}
                        {isSelected && qty > 1 && <span className="block text-xs text-dr7-gold mt-0.5">Totale: {qty * pkg.km} km · {formatEur(pkg.price * qty)}</span>}
                      </span>
                      {isSelected ? (
                        <div className="flex items-center gap-1.5">
                          <button type="button" disabled={isDisabled} onClick={(e) => { e.stopPropagation(); setQty(qty - 1) }}
                            className="w-6 h-6 rounded-full bg-theme-bg-tertiary border border-theme-border text-theme-text-primary font-bold text-xs disabled:opacity-50">−</button>
                          <span className="text-sm font-bold text-theme-text-primary min-w-[1.25rem] text-center">{qty}</span>
                          <button type="button" disabled={isDisabled || qty >= maxQty} onClick={(e) => { e.stopPropagation(); setQty(qty + 1) }}
                            className="w-6 h-6 rounded-full bg-dr7-gold !text-white font-bold text-xs disabled:opacity-50">+</button>
                          <span className="text-sm font-bold text-dr7-gold ml-1.5">{formatEur(pkg.price * qty)}</span>
                        </div>
                      ) : (
                        <div className="flex items-center gap-1.5">
                          <span className="text-sm font-bold text-dr7-gold">{formatEur(pkg.price)}</span>
                          <button type="button" disabled={isDisabled} onClick={(e) => { e.stopPropagation(); setQty(1) }}
                            className="w-6 h-6 rounded-full bg-dr7-gold !text-white font-bold text-xs disabled:opacity-50">+</button>
                        </div>
                      )}
                    </div>
                  )
                })}
              </div>
            )
          })()}
        </div>
      </div>

      </>)}

      {/* Servizi Experience — design UNICO: stessa card "Aggiungi" per tutti
          (Secondo Guidatore + DR7 FLEX inclusi, niente più checkbox/stepper misti). */}
      <div className="space-y-3">
        <p className="text-sm font-semibold text-theme-text-primary">Servizi Experience</p>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
          {/* Secondo Guidatore */}
          <div className={`flex items-center justify-between gap-3 p-2 rounded-lg border transition-colors ${form.include_second_driver ? 'border-dr7-gold/50 bg-dr7-gold/5' : 'border-theme-border/50 hover:bg-theme-bg-tertiary/30'}`}>
            <div className="flex-1 min-w-0">
              <span className="text-sm text-theme-text-primary">Secondo Guidatore</span>
              <span className="text-xs text-theme-text-muted ml-2">{formatEur(proSecondDriverDaily)}/giorno</span>
            </div>
            <button
              onClick={() => setForm(prev => ({ ...prev, include_second_driver: !prev.include_second_driver }))}
              className={`px-3 py-1 text-xs rounded ${form.include_second_driver ? 'bg-dr7-gold text-white' : 'bg-theme-bg-tertiary text-theme-text-muted hover:bg-theme-bg-hover'}`}
            >{form.include_second_driver ? 'Aggiunto' : 'Aggiungi'}</button>
          </div>
          {/* DR7 FLEX — Cancellazione Premium (unico, niente doppione a catalogo) */}
          <div className={`flex items-center justify-between gap-3 p-2 rounded-lg border transition-colors ${form.include_dr7_flex ? 'border-dr7-gold/50 bg-dr7-gold/5' : 'border-theme-border/50 hover:bg-theme-bg-tertiary/30'}`}>
            <div className="flex-1 min-w-0">
              <span className="text-sm text-theme-text-primary">DR7 FLEX — Cancellazione Premium</span>
              <span className="text-xs text-theme-text-muted ml-2">{formatEur(proDr7FlexDaily)}/giorno</span>
            </div>
            <button
              onClick={() => setForm(prev => ({ ...prev, include_dr7_flex: !prev.include_dr7_flex }))}
              className={`px-3 py-1 text-xs rounded ${form.include_dr7_flex ? 'bg-dr7-gold text-white' : 'bg-theme-bg-tertiary text-theme-text-muted hover:bg-theme-bg-hover'}`}
            >{form.include_dr7_flex ? 'Aggiunto' : 'Aggiungi'}</button>
          </div>
          {/* Catalogo experience — stessa card */}
            {availableExperienceServices.map(svc => {
              const qty = form.experience_services[svc.id] || 0
              const isQuantity = svc.unit === 'per_item' || svc.unit === 'per_hour'
              const isPerKm = svc.unit === 'per_km'

              // Per-km service: two free-text inputs (km + €/km), no qty stepper.
              if (isPerKm) {
                const quote = form.experience_km_quotes[svc.id] || { km: 0, pricePerKm: 0 }
                const isActive = quote.km > 0 && quote.pricePerKm > 0
                const total = Math.round(quote.km * quote.pricePerKm * 100) / 100
                return (
                  <div
                    key={svc.id}
                    className={`p-3 rounded-lg border transition-colors col-span-1 md:col-span-2 ${
                      isActive ? 'border-dr7-gold/50 bg-dr7-gold/5' : 'border-theme-border/50 hover:bg-theme-bg-tertiary/30'
                    }`}
                  >
                    <div className="flex items-center justify-between mb-2 gap-3">
                      <div className="flex-1 min-w-0">
                        <span className="text-sm text-theme-text-primary">{svc.name}</span>
                        <span className="text-xs text-theme-text-muted ml-2">(prezzo al km manuale)</span>
                      </div>
                      {isActive && (
                        <span className="text-sm text-dr7-gold font-semibold whitespace-nowrap">
                          {quote.km} km × {formatEur(quote.pricePerKm)} = {formatEur(total)}
                        </span>
                      )}
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                      <Input
                        label="Numero KM"
                        type="number"
                        step="1"
                        min="0"
                        value={
                          kmInputDrafts[`${svc.id}|km`] !== undefined
                            ? kmInputDrafts[`${svc.id}|km`]
                            : (quote.km > 0 ? String(quote.km) : '')
                        }
                        onChange={(e) => {
                          const raw = e.target.value
                          setKmInputDrafts(prev => ({ ...prev, [`${svc.id}|km`]: raw }))
                          const km = Math.max(0, parseInt(raw, 10) || 0)
                          setForm(prev => {
                            const next = { ...prev.experience_km_quotes }
                            if (km > 0) next[svc.id] = { ...(next[svc.id] || { pricePerKm: 0 }), km }
                            else if (next[svc.id]) next[svc.id] = { ...next[svc.id], km: 0 }
                            return { ...prev, experience_km_quotes: next }
                          })
                        }}
                        placeholder="es. 200"
                      />
                      <Input
                        label="Prezzo per KM (€)"
                        type="number"
                        step="0.01"
                        min="0"
                        value={
                          kmInputDrafts[`${svc.id}|price`] !== undefined
                            ? kmInputDrafts[`${svc.id}|price`]
                            : (quote.pricePerKm > 0 ? String(quote.pricePerKm) : '')
                        }
                        onChange={(e) => {
                          // Mantieni la STRINGA digitata in kmInputDrafts (anche
                          // "0", "0.", "0,") cosi' il campo non si svuota mentre
                          // l'utente sta digitando "0.50". Lo state numerico
                          // experience_km_quotes mirror la parsed value ma non
                          // pilota piu' la visualizzazione del campo.
                          const raw = e.target.value
                          setKmInputDrafts(prev => ({ ...prev, [`${svc.id}|price`]: raw }))
                          const cleaned = raw.replace(',', '.')
                          const parsed = parseFloat(cleaned)
                          const pricePerKm = isNaN(parsed) ? 0 : Math.max(0, parsed)
                          setForm(prev => {
                            const next = { ...prev.experience_km_quotes }
                            if (pricePerKm > 0) next[svc.id] = { ...(next[svc.id] || { km: 0 }), pricePerKm }
                            else if (next[svc.id]) next[svc.id] = { ...next[svc.id], pricePerKm: 0 }
                            return { ...prev, experience_km_quotes: next }
                          })
                        }}
                        placeholder="es. 0.50"
                      />
                    </div>
                  </div>
                )
              }

              // 2026-07-18: servizio DISATTIVATO in Centralina Pro → grigio +
              // non aggiungibile (non nascosto). Dinamico da rentalConfig.
              const svcDisabled = svc.is_active === false
              return (
                <div
                  key={svc.id}
                  className={`flex items-center justify-between gap-3 p-2 rounded-lg border transition-colors ${
                    svcDisabled ? 'opacity-50 cursor-not-allowed border-theme-border/50'
                      : qty > 0 ? 'border-dr7-gold/50 bg-dr7-gold/5' : 'border-theme-border/50 hover:bg-theme-bg-tertiary/30'
                  }`}
                >
                  <div className="flex-1 min-w-0">
                    <span className="text-sm text-theme-text-primary">{svc.name}</span>
                    <span className="text-xs text-theme-text-muted ml-2">
                      {formatEur(svc.price)}{UNIT_LABELS[svc.unit] || ''}
                    </span>
                    {svcDisabled && (
                      <span className="text-xs text-theme-text-muted ml-2">(Disattivato in Centralina Pro)</span>
                    )}
                  </div>
                  {svcDisabled ? (
                    <button disabled className="px-3 py-1 text-xs rounded bg-theme-bg-tertiary text-theme-text-muted cursor-not-allowed opacity-60">Disattivato</button>
                  ) : qty <= 0 ? (
                    /* Stato a riposo: SEMPRE "Aggiungi" (design unico) */
                    <button
                      onClick={() => setForm(prev => ({ ...prev, experience_services: { ...prev.experience_services, [svc.id]: 1 } }))}
                      className="px-3 py-1 text-xs rounded bg-theme-bg-tertiary text-theme-text-muted hover:bg-theme-bg-hover"
                    >Aggiungi</button>
                  ) : isQuantity ? (
                    /* Aggiunto + a quantità: stepper - n + */
                    <div className="flex items-center gap-1">
                      <button
                        onClick={() => setForm(prev => {
                          const svcs = { ...prev.experience_services }
                          if (qty <= 1) delete svcs[svc.id]; else svcs[svc.id] = qty - 1
                          return { ...prev, experience_services: svcs }
                        })}
                        className="w-7 h-7 rounded bg-theme-bg-tertiary text-theme-text-primary text-sm hover:bg-theme-bg-hover"
                      >-</button>
                      <span className="w-6 text-center text-sm text-theme-text-primary">{qty}</span>
                      <button
                        onClick={() => setForm(prev => ({ ...prev, experience_services: { ...prev.experience_services, [svc.id]: qty + 1 } }))}
                        className="w-7 h-7 rounded bg-theme-bg-tertiary text-theme-text-primary text-sm hover:bg-theme-bg-hover"
                      >+</button>
                    </div>
                  ) : (
                    /* Aggiunto + singolo: "Aggiunto" (clic per rimuovere) */
                    <button
                      onClick={() => setForm(prev => {
                        const svcs = { ...prev.experience_services }
                        delete svcs[svc.id]
                        return { ...prev, experience_services: svcs }
                      })}
                      className="px-3 py-1 text-xs rounded bg-dr7-gold text-white"
                    >Aggiunto</button>
                  )}
                </div>
              )
            })}
          </div>
        </div>

      {/* Pricing Summary */}
      <div className="p-4 bg-theme-bg-tertiary border border-theme-border rounded-lg space-y-2">
        <p className="font-bold text-theme-text-primary text-lg">Riepilogo Preventivo</p>

        <div className="flex justify-between text-sm text-theme-text-primary">
          <span>{rentalDays}gg x {formatEur(pricing.baseDailyRate)}/giorno</span>
          <span>{formatEur(Math.round(pricing.baseDailyRate * rentalDays * 100) / 100)}</span>
        </div>

        {pricing.insuranceTotal > 0 && (
          <div className="flex justify-between text-sm text-theme-text-muted">
            <span>Assicurazione ({insuranceOptions.find(i => i.id === form.insurance_option)?.label})</span>
            <span>{formatEur(pricing.insuranceTotal)}</span>
          </div>
        )}
        {pricing.lavaggioFee > 0 && (
          <div className="flex justify-between text-sm text-theme-text-muted">
            <span>Lavaggio</span>
            <span>{formatEur(pricing.lavaggioFee)}</span>
          </div>
        )}
        {pricing.noCauzioneTotal > 0 && (
          <div className="flex justify-between text-sm text-theme-text-muted">
            <span>No Cauzione ({rentalDays}gg x {formatEur(pricing.noCauzioneDaily)})</span>
            <span>{formatEur(pricing.noCauzioneTotal)}</span>
          </div>
        )}
        {pricing.unlimitedKmTotal > 0 && (
          <div className="flex justify-between text-sm text-theme-text-muted">
            <span>Km Illimitati ({rentalDays}gg x {formatEur(pricing.unlimitedKmDaily)})</span>
            <span>{formatEur(pricing.unlimitedKmTotal)}</span>
          </div>
        )}
        {pricing.secondDriverTotal > 0 && (
          <div className="flex justify-between text-sm text-theme-text-muted">
            <span>Secondo Guidatore ({rentalDays}gg x {formatEur(pricing.secondDriverDaily)})</span>
            <span>{formatEur(pricing.secondDriverTotal)}</span>
          </div>
        )}
        {pricing.dr7FlexTotal > 0 && (
          <div className="flex justify-between text-sm text-theme-text-muted">
            <span>DR7 FLEX ({rentalDays}gg x {formatEur(pricing.dr7FlexDaily)})</span>
            <span>{formatEur(pricing.dr7FlexTotal)}</span>
          </div>
        )}
        {pricing.cauzioneVeicoliTotal > 0 && (
          <div className="flex justify-between text-sm text-theme-text-muted">
            <span>Cauzione Veicolo ({rentalDays}gg x {formatEur(pricing.cauzioneVeicoliDaily)})</span>
            <span>{formatEur(pricing.cauzioneVeicoliTotal)}</span>
          </div>
        )}
        {pricing.deliveryFee > 0 && (
          <div className="flex justify-between text-sm text-theme-text-muted">
            <span>Consegna ({LOCATIONS.find(l => l.value === form.pickup_location)?.label || 'Domicilio'})</span>
            <span>{formatEur(pricing.deliveryFee)}</span>
          </div>
        )}
        {pricing.pickupFee > 0 && (
          <div className="flex justify-between text-sm text-theme-text-muted">
            <span>Ritiro ({LOCATIONS.find(l => l.value === form.dropoff_location)?.label || 'Domicilio'})</span>
            <span>{formatEur(pricing.pickupFee)}</span>
          </div>
        )}
        {pricing.experienceCost > 0 && (
          <div className="flex justify-between text-sm text-theme-text-muted">
            <span>Servizi Experience</span>
            <span>{formatEur(pricing.experienceCost)}</span>
          </div>
        )}
        {pricing.itinerarioCost > 0 && (
          <div className="flex justify-between text-sm text-theme-text-muted">
            <span>
              Itinerario ({pricing.itinerarioKm} km
              {pricing.itinerarioMinuti > 0 ? ` · ${formattaDurata(pricing.itinerarioMinuti)}` : ''})
            </span>
            <span>{formatEur(pricing.itinerarioCost)}</span>
          </div>
        )}
        {(pricing.kmPackagesTotal ?? 0) > 0 && (
          <div className="text-sm text-theme-text-muted">
            <div className="flex justify-between">
              <span>Pacchetti KM extra</span>
              <span>{formatEur(pricing.kmPackagesTotal ?? 0)}</span>
            </div>
            {/* 14/10/2026: quale pacchetto, non solo l'importo. Stessa
                lettura di kmPackagesTotal (form.km_packages + categoria). */}
            {(() => {
              const kmPkgs = (form.km_packages || {}) as Record<string, number>
              // eslint-disable-next-line @typescript-eslint/no-explicit-any
              const pkgsByCat = (rentalConfig as any)?.pacchetti_km as Record<string, Array<{ id: string; km: number; price: number; label: string }>> | undefined
              return resolvePacchetti(selectedVehicle?.category, pkgsByCat)
                .filter(pkg => (Number(kmPkgs[pkg.id]) || 0) > 0)
                .map(pkg => {
                  const q = Number(kmPkgs[pkg.id]) || 0
                  return (
                    <div key={pkg.id} className="flex justify-between text-xs pl-2">
                      <span>{pkg.label}{q > 1 ? ` × ${q}` : ''} · +{((Number(pkg.km) || 0) * q).toLocaleString('it-IT')} Km</span>
                      <span>{formatEur(Math.round(Number(pkg.price || 0) * q * 100) / 100)}</span>
                    </div>
                  )
                })
            })()}
          </div>
        )}
        {/* 14/10/2026: Km totali e cauzione subito sotto ai pacchetti, cosi'
            si leggono senza scendere in fondo al riepilogo. La cauzione e'
            informativa: non entra nel totale. */}
        <div className="flex justify-between text-sm text-theme-text-primary font-semibold">
          <span>Km totali</span>
          <span>{pricing.kmIncluded === 'unlimited' ? 'Illimitati' : `${((Number(pricing.kmIncluded) || 0) + (pricing.kmPackagesKm ?? 0)).toLocaleString('it-IT')} Km`}</span>
        </div>
        <div className="flex justify-between text-sm text-theme-text-primary font-semibold">
          <span>Cauzione{selectedDepositOption?.label ? ` (${selectedDepositOption.label})` : ''}</span>
          <span>{selectedDepositOption ? formatEur(selectedDepositAmount) : <span className="font-normal text-theme-text-muted">Non selezionata</span>}</span>
        </div>

        {/* Revenue coefficients applied to total. Lo sconto mostrato qui
            è calcolato sul subtotale "no experience / no location fees"
            perché il coefficiente NON viene applicato a consegna/ritiro
            né ai Servizi Experience — passano a listino. Mostrare la
            differenza sull'intero listino sarebbe fuorviante: l'admin
            vedrebbe uno sconto più grande di quello effettivamente
            applicato al Subtotale qui sotto. */}
        {pricing.revenueBreakdown.length > 0 && pricing.revenueCoeff !== 1 && (
          <>
            <div className="border-t border-theme-border pt-2 flex justify-between text-sm text-theme-text-muted">
              <span>Subtotale Listino</span>
              <span>{formatEur(pricing.listSubtotal)}</span>
            </div>
            {pricing.revenueBreakdown.map((b, i) => (
              <div key={i} className="flex justify-between text-xs text-theme-text-muted pl-2">
                <span>{b.label}: x{b.coeff.toFixed(2)} ({b.description})</span>
              </div>
            ))}
            <div className="flex justify-between text-xs text-dr7-gold pl-2">
              <span>Coefficiente combinato: x{pricing.revenueCoeff.toFixed(4)}</span>
              <span>{pricing.revenueCoeff < 1 ? `-${formatEur(pricing.listSubtotalNoExp - pricing.listSubtotalNoExp * pricing.revenueCoeff)}` : `+${formatEur(pricing.listSubtotalNoExp * pricing.revenueCoeff - pricing.listSubtotalNoExp)}`}</span>
            </div>
            {/* 2026-05-27: mostra ESATTAMENTE cosa e' escluso dal coefficiente.
                Sempre escluse: consegna, ritiro, experience services (per design).
                Toggle Centralina Pro > Automazioni > Inclusione coefficiente:
                ON  = la voce entra nel calcolo (× coefficiente)
                OFF = la voce esce dal calcolo (sempre a listino)
                Cosi' direzione vede subito se il toggle funziona davvero. */}
            {(() => {
              // 2026-05-27: tutti gli extra ora toggle-driven. Niente piu'
              // hardcode di "Consegna/Ritiro/Experience" sempre fuori.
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
                // 2026-05-27: maggiorazione preventivo (solo qui in admin).
                ...(pricing.maggiorazione > 0
                  ? [{ label: 'Maggiorazione preventivo', on: coeffFlags.maggiorazione }]
                  : []),
              ]
              const inList = items.filter(i => i.on).map(i => i.label)
              const outList = items.filter(i => !i.on).map(i => i.label)
              return (
                <div className="pl-2 space-y-0.5">
                  <div className="text-[11px] text-theme-text-muted">
                    <span className="text-emerald-400">Incluse nel coefficiente:</span> Noleggio{inList.length > 0 ? `, ${inList.join(', ')}` : ''}
                  </div>
                  <div className="text-[11px] text-theme-text-muted">
                    <span className="text-rose-400">Escluse (a listino):</span> {outList.length > 0 ? outList.join(', ') : '—'}
                  </div>
                </div>
              )
            })()}
          </>
        )}

        <div className="border-t border-theme-border pt-2 flex justify-between text-theme-text-primary font-semibold">
          <span>Subtotale</span>
          <span>{formatEur(pricing.subtotalDisplay)}</span>
        </div>

        {/* Min/Max clamp indicator — shown only when the uncapped subtotal was
            clipped by the per-vehicle daily limits (Prezzi Base in Centralina). */}
        {pricing.clampHit && (
          <>
            <div className="flex justify-between text-sm text-yellow-500 font-medium">
              <span>
                ⚠️ Limite {pricing.clampHit === 'max' ? 'Max' : 'Min'} Raggiunto
                {pricing.clampLimitDaily != null && (
                  <span className="text-theme-text-muted font-normal"> ({formatEur(pricing.clampLimitDaily)}/g × {rentalDays}gg, escl. experience)</span>
                )}
              </span>
            </div>
            <div className="flex justify-between text-theme-text-primary font-semibold">
              <span>Nuovo totale</span>
              <span>{formatEur(pricing.afterRevenue)}</span>
            </div>
          </>
        )}

        {pricing.maggiorazione > 0 && (
          <div className="flex justify-between text-sm text-dr7-gold">
            <span>
              Maggiorazione preventivo (+{pricing.maggiorazione}%)
              <span className="text-[10px] text-theme-text-muted ml-1">
                {coeffFlags.maggiorazione ? '(segue coefficiente)' : '(fissa su listino)'}
              </span>
            </span>
            <span>+{formatEur(pricing.maggiorazioneAmount)}</span>
          </div>
        )}

        {/* Sconto */}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-2">
          <Input label="Prezzo Finale Desiderato (€)" type="number" step="0.01" value={form.sconto} onChange={(e) => setForm(prev => ({ ...prev, sconto: e.target.value }))} placeholder="Lascia vuoto per nessuno sconto" />
          <Input label="Nota sconto" value={form.sconto_note} onChange={(e) => setForm(prev => ({ ...prev, sconto_note: e.target.value }))} placeholder="valido solo 24h" />
        </div>

        {pricing.sconto > 0 && (
          <div className="flex justify-between text-sm text-red-400">
            <span>Sconto {form.sconto_note && `(${form.sconto_note})`}</span>
            <span>-{formatEur(pricing.sconto)}</span>
          </div>
        )}

        {/* KM inclusi */}
        <div className="flex justify-between text-sm text-theme-text-muted">
          <span>KM Inclusi</span>
          <span>{pricing.kmIncluded === 'unlimited' ? 'Illimitati' : `${pricing.kmIncluded} Km`}</span>
        </div>
        {(pricing.kmPackagesKm ?? 0) > 0 && (
          <div className="flex justify-between text-sm text-theme-text-muted">
            <span>Pacchetti KM</span>
            <span>+{pricing.kmPackagesKm} Km</span>
          </div>
        )}
        <div className="flex justify-between text-sm text-theme-text-muted">
          <span>Sforo KM</span>
          <span>{formatEur(pricing.sforo)}/km</span>
        </div>
        {/* Totale KM = inclusi + pacchetti acquistati. Illimitati passa attraverso. */}
        {pricing.kmIncluded !== 'unlimited' && (
          <div className="flex justify-between text-sm text-theme-text-primary font-semibold">
            <span>Totale KM</span>
            <span>{(Number(pricing.kmIncluded) || 0) + (pricing.kmPackagesKm ?? 0)} Km</span>
          </div>
        )}

        <div className="border-t border-dr7-gold/50 pt-2 flex justify-between text-xl font-bold text-dr7-gold">
          <span>TOTALE FINALE</span>
          <span>{formatEur(pricing.totalFinal)}</span>
        </div>
      </div>

      {/* Actions — inline, responsive. Mobile (< 640px): stacked full-width,
          primary on top. Desktop (≥ 640px): right-aligned row, Annulla left.
          Both new and edit flows offer a "save + send via WhatsApp" CTA when
          a customer with a phone is selected. */}
      <div className="flex flex-col sm:flex-row sm:gap-3 sm:justify-end gap-2 pt-2">
        <Button
          disabled={
            saving ||
            sendingWhatsapp ||
            !form.vehicle_id ||
            rentalDays < 1 ||
            !selectedCustomerId ||
            !customers.find((c: any) => c.id === selectedCustomerId)?.phone
          }
          onClick={() => handleSave(true)}
          className="w-full sm:w-auto order-1"
          title={
            !selectedCustomerId
              ? 'Seleziona un cliente sopra (campo Fascia)'
              : !customers.find((c: any) => c.id === selectedCustomerId)?.phone
                ? 'Il cliente selezionato non ha un numero di telefono'
                : ''
          }
        >
          {saving || sendingWhatsapp ? 'Invio...' : (editingId ? 'Aggiorna e invia' : 'Salva e invia')}
        </Button>
        <Button
          disabled={saving || !form.vehicle_id || rentalDays < 1}
          onClick={() => handleSave(false)}
          className="w-full sm:w-auto order-2"
        >
          {saving ? 'Salvataggio...' : (editingId ? 'Aggiorna Preventivo' : 'Salva Preventivo')}
        </Button>
        <Button
          variant="secondary"
          onClick={() => { setView('list'); setEditingId(null); resetForm() }}
          className="w-full sm:w-auto order-3 sm:-order-1"
        >
          Annulla
        </Button>
      </div>

      {/* OTP combinata — opened ONLY at Salva. Se più gate scattano insieme
          (Fuori orario + No Cauzione + Slot) la modal mostra TUTTE le
          motivazioni e la direzione riceve UNA sola email con l'elenco
          completo. La limitationCode dell'email rispecchia il primo gate
          scattato (per coerenza con il log) ma il messaggio combina tutti
          i motivi. All'approvazione marchiamo come autorizzati TUTTI i
          gate tripped con lo stesso overrideId, così il resume non chiede
          una seconda OTP. */}
      <LimitationOverrideModal
        isOpen={combinedOtpOpen}
        limitationCode={(() => {
          // Codici canonici allineati a system_otp_overrides — così
          // disattivando una riga in Gestione OTP la modal/log mostrano
          // lo stesso identificativo.
          if (combinedOtpTripped.includes('out_of_hours')) return 'out_of_office_hours'
          if (combinedOtpTripped.includes('no_cauzione')) return 'tier1_no_cauzione'
          if (combinedOtpTripped.includes('slot')) return 'slot_unavailable'
          return 'preventivo_save'
        })()}
        limitationMessage={
          combinedOtpMotivazioni.length === 0
            ? 'Autorizzazione richiesta'
            : combinedOtpMotivazioni.length === 1
              ? combinedOtpMotivazioni[0]
              : `${combinedOtpMotivazioni.length} condizioni richiedono autorizzazione`
        }
        details={otpDetails}
        showNotes
        draftSessionId={draftSessionIdRef.current}
        flowType="preventivo"
        onCancel={() => {
          // X = back to the form, save NOT performed. Form values stay intact.
          setCombinedOtpOpen(false)
          setCombinedOtpMotivazioni([])
          setCombinedOtpTripped([])
          pendingSaveRef.current = null
        }}
        onOverrideApproved={(overrideId) => {
          // Marchiamo come approvati tutti i gate scattati con lo stesso
          // overrideId. Il resume effect riprende handleSave e tutti e tre
          // i gate vedono il proprio override id valorizzato.
          if (combinedOtpTripped.includes('out_of_hours')) setOutOfHoursOverrideId(overrideId)
          if (combinedOtpTripped.includes('no_cauzione')) setNoCauzioneOverrideId(overrideId)
          if (combinedOtpTripped.includes('slot')) {
            setSlotOverrideId(overrideId)
            setSlotUnavailableWarning('')
          }
          setCombinedOtpOpen(false)
          setCombinedOtpMotivazioni([])
          setCombinedOtpTripped([])
        }}
      />

      {/* Modal motivo rifiuto — listens to window CustomEvent, owns its own
          state, renders via portal at document.body. Click "Rifiutato" sulle
          righe non causa re-render della lista. */}
      <PreventivoRejectModal onConfirm={confirmReject} />
      <PreventivoAcceptModal onConfirm={confirmAccept} customers={customers} />
      {/* ─── Conferma eliminazione (02/09/2026) ────────────────────────────
          Unico punto di conferma per i tre modi di cancellare: cestino sulla
          riga, selezione multipla, pulizia per stato. Elenca sempre COSA sta
          per sparire — con 400+ righe filtrate, "sei sicuro?" da solo non
          basta a capire cosa si sta buttando. */}
      {confermaElim && (() => {
        const righe = preventivi.filter(p => confermaElim.ids.includes(p.id))
        const anteprima = righe.slice(0, 8)
        const resto = righe.length - anteprima.length
        return (
          <div className="fixed inset-0 z-[70] flex items-center justify-center bg-black/50 p-4">
            <div className="w-full max-w-lg rounded-2xl bg-theme-bg-secondary ring-1 ring-theme-border shadow-2xl overflow-hidden">
              <div className="flex items-start gap-3 px-5 py-4 border-b border-theme-border">
                <div className="grid w-9 h-9 shrink-0 place-items-center rounded-lg bg-rose-500/15 text-rose-400 ring-1 ring-rose-500/30">
                  <svg className="w-4.5 h-4.5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.8} d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16"/></svg>
                </div>
                <div className="min-w-0">
                  <h3 className="text-[15px] font-bold text-theme-text-primary">{confermaElim.titolo}</h3>
                  <p className="text-[12px] text-theme-text-muted mt-0.5">{confermaElim.dettaglio}</p>
                </div>
              </div>

              <div className="px-5 py-4 space-y-3">
                <div className="rounded-lg bg-rose-500/10 ring-1 ring-rose-500/25 px-3 py-2.5">
                  <p className="text-[12px] font-semibold text-rose-200">
                    {confermaElim.ids.length === 1
                      ? 'Il preventivo viene cancellato definitivamente.'
                      : `${confermaElim.ids.length} preventivi vengono cancellati definitivamente.`}
                  </p>
                  <p className="text-[11px] text-rose-200/70 mt-0.5">
                    Operazione non annullabile: spariscono dalla lista, dai conteggi di stato e dai report.
                  </p>
                </div>

                {/* Preventivi gia' diventati prenotazione: la prenotazione
                    vive per conto suo, cancellare qui non la tocca. Va detto,
                    o sembra che si stia cancellando anche il noleggio. */}
                {righe.some(p => p.booking_id) && (
                  <div className="rounded-lg bg-amber-500/10 ring-1 ring-amber-500/25 px-3 py-2.5">
                    <p className="text-[11px] text-amber-200">
                      {righe.filter(p => p.booking_id).length === 1
                        ? '1 preventivo e gia convertito in prenotazione: la prenotazione resta, sparisce solo il preventivo.'
                        : `${righe.filter(p => p.booking_id).length} preventivi sono gia convertiti in prenotazione: le prenotazioni restano, spariscono solo i preventivi.`}
                    </p>
                  </div>
                )}

                {righe.length > 0 && (
                  <div className="max-h-48 overflow-y-auto rounded-lg ring-1 ring-theme-border divide-y divide-theme-border/50">
                    {anteprima.map(p => (
                      <div key={p.id} className="px-3 py-2 text-[11px] text-theme-text-secondary">
                        {rigaRiepilogoElim(p)}
                      </div>
                    ))}
                    {resto > 0 && (
                      <div className="px-3 py-2 text-[11px] font-semibold text-theme-text-muted">
                        …e altri {resto}
                      </div>
                    )}
                  </div>
                )}
              </div>

              <div className="flex items-center justify-end gap-2 px-5 py-4 border-t border-theme-border">
                <button
                  type="button"
                  disabled={eliminando}
                  onClick={() => { setConfermaElim(null); elimOverride.cancelLimitation() }}
                  className="px-4 py-2 rounded-lg text-[13px] font-semibold text-theme-text-secondary bg-theme-bg-tertiary hover:text-theme-text-primary transition-colors disabled:opacity-50"
                >
                  Annulla
                </button>
                <button
                  type="button"
                  disabled={eliminando}
                  onClick={() => { void eseguiEliminazione() }}
                  className="px-4 py-2 rounded-lg text-[13px] font-bold text-white bg-rose-600 hover:bg-rose-500 transition-colors disabled:opacity-60"
                >
                  {eliminando ? 'Eliminazione…' : 'Elimina definitivamente'}
                </button>
              </div>
            </div>
          </div>
        )
      })()}

      <LimitationOverrideModal
        isOpen={elimOverride.limitationState.isOpen}
        limitationCode={elimOverride.limitationState.limitationCode}
        limitationMessage={elimOverride.limitationState.limitationMessage}
        actionContext={elimOverride.limitationState.actionContext}
        draftSessionId={elimOverride.draftSessionId}
        flowType={elimOverride.flowType}
        showNotes
        details={confermaElim ? {
          operation: {
            Azione: 'Eliminazione definitiva di preventivi',
            Quantita: String(confermaElim.ids.length),
            Contesto: confermaElim.titolo,
            Richiesta: adminEmail || 'sconosciuto',
          },
          meta: {
            Preventivi: preventivi
              .filter(p => confermaElim.ids.includes(p.id))
              .slice(0, 10)
              .map(rigaRiepilogoElim)
              .join(' · ') + (confermaElim.ids.length > 10 ? ` · …e altri ${confermaElim.ids.length - 10}` : ''),
          },
        } : undefined}
        onClose={elimOverride.closeLimitation}
        onCancel={() => { elimOverride.cancelLimitation(); setConfermaElim(null) }}
        onOverrideApproved={elimOverride.handleOverrideApproved}
      />

      <LimitationOverrideModal
        isOpen={convOverride.limitationState.isOpen}
        limitationCode={convOverride.limitationState.limitationCode}
        limitationMessage={convOverride.limitationState.limitationMessage}
        actionContext={convOverride.limitationState.actionContext}
        draftSessionId={convOverride.draftSessionId}
        flowType={convOverride.flowType}
        showNotes
        onClose={convOverride.closeLimitation}
        onCancel={convOverride.cancelLimitation}
        onOverrideApproved={convOverride.handleOverrideApproved}
      />
    </div>
  )
}
