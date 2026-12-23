import { Fragment, Suspense, useEffect, useId, useMemo, useRef, useState } from 'react'
import { ScheletroTabella } from '../../../components/Scheletro'
import { CONTRATTO_VOCI as VOCI, CONTRATTO_DEFAULT as VOCI_DEFAULT, type ContrattoAzione } from '../../../utils/contrattoModifiche'
import { INVIO_CONTRATTO_DEFAULT, OPZIONI_QUANDO, OPZIONI_VALIDITA, normalizzaInvioContratto, type InvioContrattoConfig } from '../../../utils/invioContratto'
import toast from 'react-hot-toast'
import { supabase } from '../../../supabaseClient'
import { logAdminAction } from '../../../utils/logAdminAction'
import AddressAutocomplete from './AddressAutocomplete'
import { kmFromDR7Office } from '../../../utils/dr7Distance'
import { invalidatePaymentMethodsCache } from '../../../hooks/usePaymentMethods'
import { invalidateClubTiersCache } from '../../../utils/dr7ClubTiers'
import { reloadAutoInvoiceConfig } from '../../../utils/paymentMethodAutoInvoice'
import { svuotaCacheBusinessConfig } from '../../../utils/businessConfigClient'
import { useAdminRole } from '../../../hooks/useAdminRole'
// Cataloghi per business (roadmap 15): riuso dei componenti catalogo esistenti,
// nessuna duplicazione. Renderizzati nella sezione "Catalogo" della Centralina
// in base al business attivo.
import TerraCatalogTab from './TerraCatalogTab'
import CarWashCatalogTab from './CarWashCatalogTab'
import NoleggioServiceTab from './NoleggioServiceTab'
import ClientStatusConfigSection from './ClientStatusConfigSection'
import AutistiConfigSection from './AutistiConfigSection'
import EuropeanDateInput from '../../../components/EuropeanDateInput'
import MoneyInput from '../../../components/MoneyInput'
import AlarmInventoryModal from '../../../components/admin/AlarmInventoryModal'
import AllarmiApertiPanel from '../../../components/admin/AllarmiApertiPanel'
import { useVehicleAlarm } from '../../../contexts/VehicleAlarmContext'
import CargosVeicoliSection from './CargosVeicoliSection'
import PagamentoRateSection from './PagamentoRateSection'
import ModelloContratto from './ModelloContratto'
import { erroreModelloNoleggio, fileContrattoNoleggio } from '../../../utils/modelliContratto'
import TerritorioSection from './TerritorioSection'
import CompleannoSection from './CompleannoSection'
import TimbraturaSedeSection from './TimbraturaSedeSection'
import NotificheSitoSection from './NotificheSitoSection'
import TemaSitoSection from './TemaSitoSection'
import FusoOrarioSection from './FusoOrarioSection'
import NumeroNoCauzioneSection from './NumeroNoCauzioneSection'
import NumeriScadenzeVeicoliSection from './NumeriScadenzeVeicoliSection'
import CauzioneScadenzaConfig, { type CauzioneScadenzaHandle } from './CauzioneScadenzaConfig'
import DailyCalendarCategoriesConfig from './DailyCalendarCategoriesConfig'
import FidelityLavaggioSection from './FidelityLavaggioSection'
import EmtnSoglieSection from './EmtnSoglieSection'
import MulteConfigSection from './MulteConfigSection'
import GestioneMailPecSection from './GestioneMailPecSection'
import MeteoConfigSection from './MeteoConfigSection'
// 15/09/2026 (direzione): l'onglet "Sito" non e' piu' una tab a se', vive
// dentro la Centralina come ogni altra configurazione. Caricato pigro: e' il
// componente piu' grande del gestionale e aprire la Centralina non deve
// scaricarlo finche' non si apre la sezione.
import lazyWithRetry from '../../../utils/lazyWithRetry'
import { percorsoStorage } from '../../../utils/percorsoStorage'
import { isVoceSforoKm } from '../../../utils/sforoKmContratto'
import { OPZIONI_PREAVVISO_ORE, etichettaPreavviso } from '../../../utils/preavvisoServizi'
const SitoSection = lazyWithRetry(() => import('./SitoTab'))
// 05/10/2026 (direzione): Gestione OTP non e' piu' nel menu laterale, vive
// qui (stesso componente, nessuna copia) insieme ai popup di avviso e ai suoni.
const GestioneOtpSection = lazyWithRetry(() => import('./GestioneOtpTab'))

type FleetVehicle = {
  id: string
  display_name: string
  daily_rate: number | null
  category: string | null
  plate: string | null
}

// A period over which a specific day_type (prefestivo, ponte, evento,
// festività…) applies. Inclusive on both ends. A 1-day entry is simply
// start_date === end_date.
type SpecialPeriod = {
  start_date: string  // YYYY-MM-DD
  end_date: string    // YYYY-MM-DD
  day_type_key: string
}

// Per-vehicle monthly revenue targets → coefficient, with MULTIPLE thresholds.
// Each tier: reach `min_revenue` € in the current month → multiply the daily rate
// by `coeff`. When several tiers are reached, the one with the highest `min_revenue`
// wins. Empty fields mean the tier isn't fully configured (engine ignores it).
type VehicleRevenueTier = {
  min_revenue: number | ''
  coeff: number | ''
}
type VehicleRevenueTarget = {
  tiers: VehicleRevenueTier[]
}

type VistaAllarmi = 'aperti' | 'config'
type SectionId = 'categorie-fascia' | 'p2' | 'p3' | 'p4' | 'p5' | 'p6' | 'p7' | 'p8' | 'p9' | 'p10' | 'p11' | 'p12' | 'catalogo' | 'status-clienti' | 'autisti' | 'allarmi' | 'contratto-modifica' | 'calendario-giornaliero' | 'gestione-multe' | 'gestione-mail-pec' | 'meteo' | 'sito' | 'gestione-otp' | 'fidelity-lavaggio' | 'emtn' | 'cargos' | 'pagamento-rate' | 'territorio' | 'compleanno' | 'timbratura-sede' | 'fuso-orario' | 'notifiche-sito' | 'tema-sito'

// Days of the week for opening-hours configs (lavaggio, future noleggio).
type DayKey = 'mon' | 'tue' | 'wed' | 'thu' | 'fri' | 'sat' | 'sun'
const DAY_KEYS: DayKey[] = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun']
const DAY_LABELS: Record<DayKey, string> = {
  mon: 'Lunedì', tue: 'Martedì', wed: 'Mercoledì', thu: 'Giovedì',
  fri: 'Venerdì', sat: 'Sabato', sun: 'Domenica',
}

interface TimeWindow { start: string; end: string }
interface DayHours { is_open: boolean; windows: TimeWindow[] }
type WeekHours = Record<DayKey, DayHours>

type Category = {
  id: string
  label: string
  vat_rate?: number | ''
  /**
   * Nome del file PDF nel bucket `templates` da usare come contratto per
   * questa categoria. Vuoto = master_contract.pdf. Un contratto di noleggio
   * auto, uno di una barca e uno di un soggiorno hanno clausole diverse.
   */
  contract_template?: string
}
type Fascia = {
  id: string
  label: string
  description: string
  min_age: number | ''
  max_age: number | ''
  min_license_years: number | ''
}

export const SECTIONS: { id: SectionId; title: string }[] = [
  { id: 'categorie-fascia', title: 'Categorie & Fascia' },
  { id: 'p2', title: 'Assicurazioni' },
  { id: 'p3', title: 'Km & Sforo' },
  { id: 'p4', title: 'Cauzioni' },
  { id: 'contratto-modifica', title: 'Contratto & Modifiche' },
  { id: 'p5', title: 'Servizi' },
  { id: 'p6', title: 'Prezzo Dinamico' },
  { id: 'p7', title: 'Preventivi' },
  { id: 'p8', title: 'Danni & Penali' },
  { id: 'p9', title: 'Fiscale' },
  { id: 'p10', title: 'DR7 Club' },
  { id: 'p11', title: 'Automazioni' },
  { id: 'fidelity-lavaggio', title: 'Fidelity Lavaggio' },
  { id: 'emtn', title: 'EMTN' },
  { id: 'cargos', title: 'Cargos' },
  { id: 'pagamento-rate', title: 'Pagamento a rate' },
  { id: 'territorio', title: 'Territorio consentito' },
  { id: 'meteo', title: 'Allerta Meteo' },
  { id: 'p12', title: 'Orari' },
  { id: 'calendario-giornaliero', title: 'Calendario Giornaliero' },
  { id: 'gestione-multe', title: 'Gestione Multe' },
  { id: 'gestione-mail-pec', title: 'Gestione PEC & Email' },
  { id: 'allarmi', title: 'Allarmi' },
  { id: 'catalogo', title: 'Catalogo' },
  { id: 'status-clienti', title: 'Status Clienti' },
  { id: 'compleanno', title: 'Auguri di compleanno' },
  { id: 'timbratura-sede', title: 'Timbratura in sede' },
  { id: 'fuso-orario', title: 'Fuso orario' },
  { id: 'autisti', title: 'Autisti' },
  { id: 'sito', title: 'Sito' },
  { id: 'notifiche-sito', title: 'Notifiche sito' },
  { id: 'tema-sito', title: 'Tema del sito (feste)' },
  { id: 'gestione-otp', title: 'Gestione OTP' },
  // 'Marketing' rimossa: ora vive in admin > Marketing > Social Links.
  // Il campo `marketing` resta nel snapshot per preservarlo durante save.
]

const INITIAL_CATEGORIES: Category[] = [
  { id: 'supercars', label: 'Supercars' },
  { id: 'urban', label: 'Urban' },
  { id: 'aziendali', label: 'Aziendali' },
]

type ServiceUnit = 'per_day' | 'per_hour' | 'per_item' | 'flat' | 'per_km'

const UNIT_LABELS: Record<ServiceUnit, string> = {
  per_day: 'al giorno',
  per_hour: 'all\u2019ora',
  per_item: 'cad.',
  flat: 'una tantum',
  per_km: 'al km (quota manuale)',
}

type ExperienceService = {
  id: string
  name: string
  price: number | ''
  unit: ServiceUnit
  is_active: boolean
  /** Quando true il servizio compare SOLO in admin (utile per voci che
   *  l'operatore aggiunge a mano alle prenotazioni e che non devono
   *  essere selezionabili nel wizard del sito — es. Pacchetto KM Extra). */
  admin_only?: boolean
  tier_only: string // '' = all fasce, otherwise fascia.id
  /** 19/11/2026: ore minime prima del ritiro per poterlo prenotare sul sito. 0/assente = nessun limite. */
  preavviso_ore?: number
}

type PickupLocation = {
  id: string
  label: string
  km: number | ''
  is_active: boolean
}

type ServiziConfig = {
  // Section titles (editable from admin) — fall back to defaults when missing
  experience_title?: string
  experience_subtitle?: string
  dr7_flex_title?: string
  lavaggio_title?: string
  delivery_title?: string
  second_driver_title?: string
  // 2026-05-23: modalita' di fatturazione del secondo guidatore.
  // 'flat' = una tantum (default nuovo, valore applicato 1 sola volta)
  // 'per_day' = legacy (valore × giorni di noleggio)
  second_driver_billing?: 'flat' | 'per_day'
  pickup_locations_title?: string
  experience: ExperienceService[]
  dr7_flex: {
    enabled?: boolean // false = entire block hidden everywhere (admin + website)
    daily_price: number | ''
    refund_percent: number | ''
    tier_restriction: string // '' = all fasce, otherwise fascia.id
    description: string
  }
  lavaggio: { fee: number | ''; mandatory: boolean }
  /**
   * Consegna a domicilio. `price_per_km` resta come "Tariffa di
   * default" usata quando manca un valore per la categoria. `by_category`
   * mappa `categoryId → €/km` ed e' la sorgente di verita' per il
   * calcolo. Le categorie sono lette dinamicamente da `categories`.
   */
  /** preavviso_ore (19/11/2026): ore minime prima del ritiro/riconsegna per la consegna o il ritiro a domicilio. */
  delivery: { price_per_km: number | ''; by_category?: Record<string, number | ''>; preavviso_ore?: number }
  second_driver: Record<string, number | ''> // keyed by fascia.id
  /**
   * Pickup locations the admin can pick from when creating a preventivo or
   * reservation. Fee is computed as `km × delivery.price_per_km` — admin
   * sets only the km value, the rate is shared with delivery.
   */
  pickup_locations: PickupLocation[]
}

const INITIAL_SERVIZI: ServiziConfig = {
  experience: [
    { id: 'bouquet', name: 'Bouquet di rose', price: 7.9, unit: 'per_item', is_active: true, tier_only: '' },
    { id: 'wedding', name: 'Allestimento matrimonio interno/esterno', price: 150, unit: 'flat', is_active: true, tier_only: '' },
    { id: 'personal_driver', name: 'Autista personale', price: 150, unit: 'per_hour', is_active: true, tier_only: '' },
    { id: 'restaurant', name: 'Prenotazione ristorante', price: 10, unit: 'flat', is_active: true, tier_only: '' },
    { id: 'video_drone', name: 'Video Maker + Drone shooting', price: 200, unit: 'per_hour', is_active: true, tier_only: '' },
    { id: 'premium_24h', name: 'Assistenza premium 24h dedicata', price: 19.9, unit: 'per_day', is_active: true, tier_only: '' },
    { id: 'vehicle_replacement', name: 'Sostituzione immediata veicolo', price: 19.9, unit: 'per_day', is_active: true, tier_only: 'A' },
    { id: 'chauffeur_vip', name: 'Noleggio con autista + itinerario VIP', price: 189, unit: 'per_hour', is_active: true, tier_only: '' },
  ],
  dr7_flex: {
    enabled: true,
    daily_price: 19.9,
    refund_percent: 90,
    tier_restriction: 'A',
    description: 'Cancella fino al giorno del noleggio',
  },
  lavaggio: { fee: 9.9, mandatory: true },
  delivery: { price_per_km: 3, by_category: {} },
  second_driver: { A: 10, B: 20 },
  second_driver_billing: 'flat',
  pickup_locations: [
    { id: 'cagliari_airport', label: 'Aeroporto Cagliari Elmas', km: 9, is_active: true },
    { id: 'alghero_airport', label: 'Aeroporto Alghero Fertilia', km: 250, is_active: true },
    { id: 'olbia_airport', label: 'Aeroporto Olbia Costa Smeralda', km: 280, is_active: true },
  ],
}

// ========== PREZZO DINAMICO (Punto 6) types ==========

type TariffaMode = 'unica' | 'per_residenza'

type TariffaGiornaliera = {
  id: string
  label: string
  mode: TariffaMode
  days: string[]
  unica: Record<string, number | ''>
  residente: Record<string, number | ''>
  non_residente: Record<string, number | ''>
  extraPerDay: number | ''
}

type CoefficientRow = {
  id: string
  min: number | ''
  max: number | ''
  coeff: number | ''
  label: string
}

type DynamicMode = 'disabled' | 'suggestion' | 'auto_apply'
type OperatingMode = 'auto' | 'riempimento' | 'equilibrio' | 'protezione'

// A named-bucket coefficient — key → multiplier, no numeric range.
// Used for things like day-of-week, season tiers, promo levels.
type NamedCoeff = { key: string; label: string; coeff: number | '' }

// Per-window target occupancy (days-ahead → expected % occupancy)
type OccupancyTargets = {
  d30plus: number | ''
  d15_29: number | ''
  d7_14: number | ''
  d3_6: number | ''
  d0_2: number | ''
}

type DynamicPricingConfig = {
  enabled: boolean
  mode: DynamicMode
  base_prices: Record<string, number | ''>
  min_prices: Record<string, number | ''>
  max_prices: Record<string, number | ''>

  // Range-based coefficients (min/max/coeff/label)
  occupation_coefficients: CoefficientRow[]
  advance_coefficients: CoefficientRow[]
  duration_coefficients: CoefficientRow[]
  calendar_gap_coefficients: CoefficientRow[]

  // Named-bucket coefficients (tier/key → multiplier)
  season_coefficients: NamedCoeff[]
  day_type_coefficients: NamedCoeff[]
  vehicle_occupation_coefficients: NamedCoeff[]
  promo_push_coefficients: NamedCoeff[]

  // Admin controls
  active_promo_level: string // key from promo_push_coefficients, '' = none
  operating_mode: OperatingMode
  // Phase strategy (reshaped based on rental counts)
  phase_strategy_enabled: boolean
  phase1_max_rentals: number | ''
  phase2_max_rentals: number | ''

  // Month → season tier mapping (1..12 → season key)
  season_by_month: Record<string, string>
  // Date ranges admin marks as a specific day_type (prefestivo / ponte / evento /
  // festività). A single-day mark is just start_date === end_date. Legacy
  // `special_dates: Record<date, key>` is migrated into 1-day periods on load.
  special_periods: SpecialPeriod[]

  // Per-vehicle monthly revenue targets → coefficient (keyed by vehicle.id).
  // When vehicle's current-month revenue reaches min_revenue, coeff multiplies
  // the daily rate. Works ALONGSIDE the global promo_push_coefficients.
  vehicle_revenue_targets: Record<string, VehicleRevenueTarget>

  // Occupancy targets per vehicle class per advance window
  occupancy_targets: {
    utilitarie: OccupancyTargets
    suv_premium: OccupancyTargets
    luxury: OccupancyTargets
  }
}

type PrezzoDinamicoConfig = {
  tariffe: TariffaGiornaliera[]
  dynamic: DynamicPricingConfig
}

const INITIAL_TARIFFE: TariffaGiornaliera[] = [
  {
    id: 'supercars',
    label: 'Supercars',
    mode: 'per_residenza',
    days: ['1', '2', '3', '4', '5', '6', '7'],
    unica: {},
    residente: { '1': 349, '2': 698, '3': 980, '4': 1290, '5': 1590, '6': 1890, '7': 2290 },
    non_residente: { '1': 449, '2': 898, '3': 1280, '4': 1690, '5': 2100, '6': 2590, '7': 2890 },
    extraPerDay: 289,
  },
  {
    id: 'urban',
    label: 'Urban',
    mode: 'unica',
    days: ['1', '2', '3', '4', '5', '6', '7'],
    unica: { '1': 39, '2': 78, '3': 109, '4': 129, '5': 149, '6': 179, '7': 199 },
    residente: {},
    non_residente: {},
    extraPerDay: 29,
  },
  {
    id: 'aziendali',
    label: 'Aziendali',
    mode: 'unica',
    days: ['1', '2', '3', '4', '5', '6', '7'],
    unica: { '1': 139, '2': 278, '3': 389, '4': 490, '5': 590, '6': 649, '7': 689 },
    residente: {},
    non_residente: {},
    extraPerDay: 99,
  },
]

const INITIAL_PREZZO_DINAMICO: PrezzoDinamicoConfig = {
  tariffe: INITIAL_TARIFFE,
  dynamic: {
    enabled: true,
    mode: 'suggestion',
    base_prices: { supercars: '', urban: '', aziendali: '' },
    min_prices: { supercars: 289, urban: 29, aziendali: 99 },
    max_prices: { supercars: 699, urban: 249, aziendali: 799 },

    // 5. Occupazione Categoria — 7 bands (motore principale)
    occupation_coefficients: [
      { id: uid(), min: 0, max: 15, coeff: 0.78, label: '0–15% (vuoto)' },
      { id: uid(), min: 16, max: 30, coeff: 0.86, label: '16–30%' },
      { id: uid(), min: 31, max: 45, coeff: 0.93, label: '31–45%' },
      { id: uid(), min: 46, max: 60, coeff: 1.00, label: '46–60% (target)' },
      { id: uid(), min: 61, max: 75, coeff: 1.08, label: '61–75%' },
      { id: uid(), min: 76, max: 90, coeff: 1.18, label: '76–90%' },
      { id: uid(), min: 91, max: 100, coeff: 1.30, label: '91–100% (pieno)' },
    ],

    // 3. Anticipo — 7 bands (premia chi prenota prima / monetizza last minute)
    advance_coefficients: [
      { id: uid(), min: 30, max: 999, coeff: 0.90, label: '30+ giorni' },
      { id: uid(), min: 21, max: 30, coeff: 0.95, label: '21–29 giorni' },
      { id: uid(), min: 14, max: 21, coeff: 0.98, label: '14–20 giorni' },
      { id: uid(), min: 7, max: 14, coeff: 1.00, label: '7–13 giorni' },
      { id: uid(), min: 3, max: 7, coeff: 1.07, label: '3–6 giorni' },
      { id: uid(), min: 1, max: 3, coeff: 1.15, label: '1–2 giorni' },
      { id: uid(), min: 0, max: 1, coeff: 1.22, label: 'Stesso giorno' },
    ],

    // 4. Durata Noleggio — 7 bands (incentiva noleggi più lunghi)
    duration_coefficients: [
      { id: uid(), min: 1, max: 2, coeff: 1.00, label: '1 giorno' },
      { id: uid(), min: 2, max: 3, coeff: 0.95, label: '2 giorni' },
      { id: uid(), min: 3, max: 4, coeff: 0.91, label: '3 giorni' },
      { id: uid(), min: 4, max: 5, coeff: 0.88, label: '4 giorni' },
      { id: uid(), min: 5, max: 6, coeff: 0.85, label: '5 giorni' },
      { id: uid(), min: 6, max: 8, coeff: 0.82, label: '6–7 giorni' },
      { id: uid(), min: 8, max: 15, coeff: 0.76, label: '8–14 giorni' },
    ],

    // 7. Gap Calendario — 5 bands (vendi giorni isolati a sconto, lavora tutti i giorni)
    calendar_gap_coefficients: [
      { id: uid(), min: 1, max: 2, coeff: 0.65, label: 'Gap 1 giorno' },
      { id: uid(), min: 2, max: 3, coeff: 0.75, label: 'Gap 2 giorni' },
      { id: uid(), min: 3, max: 4, coeff: 0.85, label: 'Gap 3 giorni' },
      { id: uid(), min: 4, max: 6, coeff: 0.92, label: 'Gap 4–5 giorni' },
      { id: uid(), min: 999, max: 9999, coeff: 1.00, label: 'Nessun gap' },
    ],

    // 1. Stagione — 5 named tiers (contesto generale dell'anno)
    season_coefficients: [
      { key: 'bassissima', label: 'Bassissima stagione', coeff: 0.75 },
      { key: 'bassa', label: 'Bassa stagione', coeff: 0.88 },
      { key: 'media', label: 'Media stagione', coeff: 1.00 },
      { key: 'alta', label: 'Alta stagione', coeff: 1.22 },
      { key: 'altissima', label: 'Altissima stagione', coeff: 1.45 },
    ],

    // 2. Tipo Giorno — weekday + special day tiers
    day_type_coefficients: [
      { key: 'monday', label: 'Lunedì', coeff: 0.95 },
      { key: 'tuesday', label: 'Martedì', coeff: 0.95 },
      { key: 'wednesday', label: 'Mercoledì', coeff: 0.95 },
      { key: 'thursday', label: 'Giovedì', coeff: 1.00 },
      { key: 'friday', label: 'Venerdì', coeff: 1.08 },
      { key: 'saturday', label: 'Sabato', coeff: 1.15 },
      { key: 'sunday', label: 'Domenica', coeff: 1.10 },
      { key: 'prefestivo', label: 'Prefestivo', coeff: 1.18 },
      { key: 'ponte', label: 'Ponte', coeff: 1.20 },
      { key: 'evento_speciale', label: 'Evento speciale', coeff: 1.30 },
      { key: 'evento_top', label: 'Evento top', coeff: 1.45 },
      { key: 'festivita_debole', label: 'Festività debole', coeff: 1.10 },
      { key: 'festivita_media', label: 'Festività media', coeff: 1.18 },
      { key: 'festivita_forte', label: 'Festività forte', coeff: 1.30 },
    ],

    // 6. Occupazione Veicolo — 3 tiers (correzione singolo mezzo vs categoria)
    vehicle_occupation_coefficients: [
      { key: 'sotto', label: 'Veicolo fermo rispetto alla categoria', coeff: 0.92 },
      { key: 'allineato', label: 'Veicolo allineato', coeff: 1.00 },
      { key: 'richiesto', label: 'Veicolo molto richiesto', coeff: 1.08 },
    ],

    // 8. Spinta Direzionale — promo levels (solo quando serve)
    promo_push_coefficients: [
      { key: 'soft', label: 'Promo soft', coeff: 0.95 },
      { key: 'medium', label: 'Promo media', coeff: 0.90 },
      { key: 'strong', label: 'Promo forte', coeff: 0.82 },
      { key: 'empty_slot', label: 'Svuota slot', coeff: 0.72 },
    ],

    active_promo_level: '',         // '' = nessuna promo attiva
    operating_mode: 'auto',
    phase_strategy_enabled: false,
    phase1_max_rentals: 15,
    phase2_max_rentals: 25,

    // Default month → season mapping (admin can remap from UI)
    // Sardinia default: estate alta, dic/gen alta (natalizio), resto media/bassa
    season_by_month: {
      '1': 'bassa', '2': 'bassissima', '3': 'bassa', '4': 'media',
      '5': 'media', '6': 'alta', '7': 'altissima', '8': 'altissima',
      '9': 'alta', '10': 'bassa', '11': 'bassissima', '12': 'alta',
    },
    special_periods: [],

    // Empty by default — rows auto-appear in the UI from the fleet table;
    // admin fills min_revenue + coeff per vehicle.
    vehicle_revenue_targets: {},

    // 9. Target occupazione per finestra temporale per classe
    occupancy_targets: {
      utilitarie:  { d30plus: 15, d15_29: 30, d7_14: 50, d3_6: 70, d0_2: 85 },
      suv_premium: { d30plus: 10, d15_29: 25, d7_14: 45, d3_6: 60, d0_2: 75 },
      luxury:      { d30plus: 8,  d15_29: 18, d7_14: 30, d3_6: 45, d0_2: 60 },
    },
  },
}

type PreventivoMessage = {
  key: string
  label: string
  description: string
  body: string
  is_enabled: boolean
}

type PreventiviConfig = {
  maggiorazione_pct: number | ''
  scadenza_default_ore: number | ''
  messaggi: PreventivoMessage[]
}

const INITIAL_PREVENTIVI: PreventiviConfig = {
  maggiorazione_pct: 10,
  scadenza_default_ore: 24,
  messaggi: [
    {
      // DEPRECATED: The real body now lives EXCLUSIVELY in Messaggi di Sistema Pro
      // under the key `pro_conferma_preventivo` (mapped from legacy `preventivo_whatsapp`
      // via netlify/functions/utils/messageTemplates.ts). This Centralina slot is kept
      // for backwards compatibility with existing saved configs but is no longer read
      // as a template source. Body defaults to empty.
      key: 'preventivo_whatsapp',
      label: 'Invio preventivo (WhatsApp cliente) — GESTITO IN MESSAGGI DI SISTEMA PRO',
      description: 'Il testo del preventivo WhatsApp si modifica in Messaggi di Sistema Pro → Conferma Preventivo Inviato',
      body: '',
      is_enabled: true,
    },
    {
      key: 'admin_new_website_quote',
      label: 'Nuovo preventivo dal sito (admin)',
      description: 'Notifica admin quando arriva un preventivo dal sito',
      body: 'Nuovo preventivo da {{cliente}}\nVeicolo: {{veicolo}}\nPeriodo: {{pickup}} → {{dropoff}}\nTotale: €{{totale}}',
      is_enabled: true,
    },
    {
      key: 'admin_no_cauzione_request',
      label: 'Richiesta No Cauzione (admin)',
      description: 'Notifica admin per richiesta "nessuna cauzione"',
      body: 'Richiesta No Cauzione da {{cliente}}\nTelefono: {{telefono}}\nVeicolo: {{veicolo}}',
      is_enabled: true,
    },
  ],
}

// === Fiscale ===
// `payment_methods`: lista dei metodi di pagamento accettati, con per
// ognuno il flag `auto_invoice` (= se le prenotazioni segnate pagate con
// questo metodo devono generare automaticamente una fattura). Letta dai
// flussi "segna pagato" prima di chiamare generate-invoice-from-booking.
//
// Es: contante = auto_invoice ON, wallet credit = OFF (gia' fatturato a
// monte alla ricarica).

type FiscalPaymentMethod = {
  key: string
  label: string
  auto_invoice: boolean
  // 2026-05-21: is_enabled controlla se il metodo appare nei dropdown
  // (booking, preventivo, lavaggio, ecc.). I metodi disabilitati restano
  // in DB come riferimento storico ma non sono selezionabili.
  // Default true se non specificato (backwards compat).
  is_enabled?: boolean
}

// 2026-08-12 (roadmap #33): l'aliquota per TIPOLOGIA DI VOCE.
// Prima esisteva solo `vat_rate` (l'aliquota generale, 22%) e lo 0% di danni
// e penali era CABLATO nel codice delle funzioni fattura: in Centralina si
// vedeva una sola aliquota e non c'era modo di cambiare le altre. La
// direzione deve poter decidere l'aliquota di ogni tipologia senza toccare il
// codice — comprese quelle oggi a 0.
type VoiceVatRate = {
  /** Chiave stabile della tipologia — usata dalle funzioni fattura. */
  key: string
  label: string
  /** Aliquota IVA in percentuale. 0 e' un valore VALIDO e voluto qui. */
  rate: number | ''
}

// Le etichette di default cambiano da business a business, le CHIAVI no.
// Sul Mare "Noleggio" e' una barca, sull'Aria un elicottero: il nome mostrato
// deve dirlo, ma la riga deve restare la stessa tipologia di voce in fattura,
// altrimenti le fatture di quel business smetterebbero di trovarla.
// Vale solo finche' il business non ha una sua lista salvata: appena la
// direzione modifica qualcosa, comanda quella.
const VOICE_LABELS_BY_BUSINESS: Partial<Record<BusinessId, Record<string, string>>> = {
  mare: {
    noleggio: 'Noleggio barca',
    estensione: 'Estensione noleggio barca',
    servizi: 'Servizi di bordo ed extra',
    danni: 'Danni all\u2019imbarcazione',
  },
  aria: {
    noleggio: 'Volo / noleggio elicottero',
    estensione: 'Estensione volo',
    servizi: 'Servizi a bordo ed extra',
    danni: 'Danni al velivolo',
  },
  soggiorni: {
    noleggio: 'Soggiorno',
    estensione: 'Prolungamento soggiorno',
    servizi: 'Servizi della struttura ed extra',
    danni: 'Danni alla struttura',
  },
  lavaggio: {
    noleggio: 'Auto di cortesia',
    estensione: 'Prolungamento auto di cortesia',
    servizi: 'Extra Care e servizi aggiuntivi',
  },
}

const DEFAULT_VOICE_VAT_RATES: VoiceVatRate[] = [
  { key: 'noleggio',   label: 'Noleggio',                 rate: 22 },
  { key: 'servizi',    label: 'Servizi ed extra',         rate: 22 },
  { key: 'estensione', label: 'Estensione noleggio',      rate: 22 },
  { key: 'lavaggio',   label: 'Lavaggio',                 rate: 22 },
  { key: 'meccanica',  label: 'Meccanica',                rate: 22 },
  { key: 'penali',     label: 'Penali',                   rate: 0  },
  { key: 'danni',      label: 'Danni',                    rate: 0  },
  { key: 'cauzione',   label: 'Cauzione',                 rate: 0  },
]

/** Default della lista con le etichette del business selezionato. */
function defaultVoiceRatesFor(businessId: BusinessId): VoiceVatRate[] {
  const overrides = VOICE_LABELS_BY_BUSINESS[businessId]
  if (!overrides) return DEFAULT_VOICE_VAT_RATES
  return DEFAULT_VOICE_VAT_RATES.map(v => overrides[v.key] ? { ...v, label: overrides[v.key] } : v)
}

type FiscalConfig = {
  /** Aliquota generale: vale per le tipologie senza voce dedicata. */
  vat_rate: number | ''
  /** Aliquota per tipologia di voce (roadmap #33). */
  voice_vat_rates?: VoiceVatRate[]
  payment_methods: FiscalPaymentMethod[]
}

// Lista completa di TUTTI i metodi di pagamento che esistevano nei vari
// dropdown del sistema (operativi + codici SDI completi). La direzione li
// vede tutti in Fiscale: puo' rimuovere quelli che non usa, modificare
// label/key, aggiungere nuovi metodi (es. Carta Punti) senza dev.
const DEFAULT_PAYMENT_METHODS: FiscalPaymentMethod[] = [
  // Quotidiani
  { key: 'contanti',                label: 'Contanti',                         auto_invoice: true  },
  { key: 'bancomat',                label: 'Carta di Credito / bancomat',      auto_invoice: true  },
  { key: 'nexi_pay_by_link',        label: 'Nexi - Pay by Link',               auto_invoice: true  },
  { key: 'bonifico',                label: 'Bonifico',                         auto_invoice: true  },
  { key: 'bonifico_bancario',       label: 'Bonifico bancario',                auto_invoice: true  },
  { key: 'credit_wallet',           label: 'Credit Wallet',                    auto_invoice: false },
  { key: 'carta_punti',             label: 'Carta Punti',                      auto_invoice: false },
  { key: 'paypal',                  label: 'Paypal',                           auto_invoice: true  },
  { key: 'assegno',                 label: 'Assegno',                          auto_invoice: true  },
  { key: 'assegno_circolare',       label: 'Assegno circolare',                auto_invoice: true  },
  // Domiciliazioni / addebiti
  { key: 'riba',                    label: 'RIBA',                             auto_invoice: true  },
  { key: 'rid',                     label: 'RID',                              auto_invoice: true  },
  { key: 'rid_utenze',              label: 'RID utenze',                       auto_invoice: true  },
  { key: 'rib_veloce',              label: 'RIB veloce',                       auto_invoice: true  },
  { key: 'sepa_direct_debit',       label: 'SEPA Direct Debit',                auto_invoice: true  },
  { key: 'sepa_direct_debit_core',  label: 'SEPA Direct Debit CORE',           auto_invoice: true  },
  { key: 'sepa_direct_debit_b2b',   label: 'SEPA Direct Debit B2B',            auto_invoice: true  },
  { key: 'domiciliazione_bancaria', label: 'Domiciliazione bancaria',          auto_invoice: true  },
  { key: 'domiciliazione_postale',  label: 'Domiciliazione postale',           auto_invoice: true  },
  // Pubblica amministrazione / fiscali
  { key: 'pagopa',                  label: 'PagoPA',                           auto_invoice: true  },
  { key: 'bollettino_postale',      label: 'Bollettino postale',               auto_invoice: true  },
  { key: 'bollettino_bancario',     label: 'Bollettino bancario',              auto_invoice: true  },
  { key: 'contanti_tesoreria',      label: 'Contanti presso tesoreria',        auto_invoice: true  },
  { key: 'vaglia_cambiario',        label: 'Vaglia cambiario',                 auto_invoice: true  },
  { key: 'quietanza_erario',        label: 'Quietanza erario',                 auto_invoice: true  },
  { key: 'giroconto_contabilita',   label: 'Giroconto su conti di contabilità', auto_invoice: true },
  { key: 'trattenuta_riscosse',     label: 'Trattenuta su somme già riscosse', auto_invoice: true  },
]

const INITIAL_FISCAL: FiscalConfig = {
  vat_rate: 22,
  // Lasciato indefinito di proposito: e' la sezione a proporre la lista con
  // le etichette del business aperto (defaultVoiceRatesFor). Seminandolo qui
  // con i nomi di Terra, ogni business nuovo sarebbe partito con "Noleggio"
  // anche sul Mare, senza modo di distinguerlo da una scelta della direzione.
  voice_vat_rates: undefined,
  payment_methods: DEFAULT_PAYMENT_METHODS,
}

// === Automazioni ===
// Parametri operativi configurabili: buffer post-noleggio, ecc.
// Le logiche di disponibilita' (sito + admin) leggono da qui invece
// di usare valori hardcoded.

type AutomationsConfig = {
  rental_buffer_minutes: number | ''
  cross_vehicle_gap_minutes: number | ''
  pre_pickup_carwash_buffer_minutes: number | ''
  late_return_grace_minutes: number | ''
  /** Maggiorazione applicata al totale quando il pagamento e' in contanti.
   *  Fino al 19/09/2026 era 20% scritto in duro dentro ReservationsTab. */
  contanti_surcharge_pct?: number | ''
  /** 22/10/2026: prevendite sul sito. Assente = acceso. Il database li legge
   *  (prevendite_opzioni_pagamento) e blocca anche chi chiama le funzioni
   *  direttamente. */
  prevendite_wallet_attivo?: boolean
  prevendite_codice_sconto_attivo?: boolean
  /** Periodi in cui le prenotazioni LAVAGGIO sono BLOCCATE: il sito non
   *  permette di prenotare in quelle date. Vuoto = nessun blocco. */
  carwash_block_ranges?: { from: string; to: string; message?: string; weekdays?: number[] }[]
  /** Lista regole di cancellazione, valutate per `daysUntilPickup` discendente.
   *  Vince la prima regola attiva con `min_days_notice <= daysUntilPickup`. */
  cancellation_rules: CancellationRule[]
  /** Quali extra sono inclusi nel calcolo del coefficiente dinamico Centralina
   *  Pro. true = l'importo dell'extra viene moltiplicato dal coefficiente;
   *  false = sold a prezzo di listino (coefficiente saltato per quell'extra).
   *  Direzione puo' switchare da Automazioni > Inclusione Coefficiente. */
  coefficient_unlimited_km?: boolean
  coefficient_insurance?: boolean
  coefficient_lavaggio?: boolean
  coefficient_no_cauzione?: boolean
  coefficient_second_driver?: boolean
  coefficient_dr7_flex?: boolean
  coefficient_cauzione_veicoli?: boolean
  // 2026-05-27: nuovi toggle per coprire TUTTE le voci che entrano
  // nel prezzo dinamico. Prima erano hardcoded come "sempre escluse".
  // Default false per mantenere il comportamento storico (a listino).
  coefficient_km_packages?: boolean
  coefficient_experience?: boolean
  coefficient_delivery?: boolean
  coefficient_pickup?: boolean
  // Maggiorazione preventivo: ON (default, storico) = % calcolata su
  // afterRevenue (segue coefficiente). OFF = % calcolata su listino
  // pre-coefficiente (markup fisso garantito).
  coefficient_maggiorazione?: boolean
}

type CancellationAppliesTo = 'all' | 'rental' | 'carwash'
type CancellationRequiresService = 'none' | 'dr7_flex' | 'prime_flex' | 'elite'

type CancellationRule = {
  id: string
  label: string
  /** Tipo di prenotazione su cui applica la regola: tutto / solo noleggio / solo lavaggio. */
  applies_to: CancellationAppliesTo
  /** Condizione opzionale: la regola si applica solo se il cliente ha quel
   *  servizio o status (DR7 Flex purchased, Prime Flex purchased, Elite member).
   *  'none' = nessuna condizione richiesta (regola standard). */
  requires_service: CancellationRequiresService
  /** Min giorni di preavviso al pickup per applicare questa regola. */
  min_days_notice: number | ''
  /** % rimborsata (penale = 100 − questo). */
  refund_pct: number | ''
  /** Dove va il rimborso:
   *   - 'wallet': accreditato automaticamente sul DR7 Wallet del cliente
   *   - 'card':   da rimborsare manualmente sulla carta originale via Nexi
   *               terminale (admin gestisce — cancellazione lascia un task)
   */
  refund_method: 'wallet' | 'card'
  is_active: boolean
}

const INITIAL_AUTOMATIONS: AutomationsConfig = {
  rental_buffer_minutes: 90,
  cross_vehicle_gap_minutes: 15,
  pre_pickup_carwash_buffer_minutes: 90,
  late_return_grace_minutes: 90,
  contanti_surcharge_pct: 20,
  carwash_block_ranges: [],
  cancellation_rules: [
    { id: 'standard',   label: 'Cancellazione standard',  applies_to: 'all',     requires_service: 'none',       min_days_notice: 5, refund_pct: 90, refund_method: 'wallet', is_active: true },
    { id: 'dr7_flex',   label: 'DR7 Flex (noleggio)',     applies_to: 'rental',  requires_service: 'dr7_flex',   min_days_notice: 0, refund_pct: 90, refund_method: 'wallet', is_active: true },
    { id: 'prime_flex', label: 'DR7 Flex (lavaggio)',   applies_to: 'carwash', requires_service: 'prime_flex', min_days_notice: 0, refund_pct: 90, refund_method: 'wallet', is_active: true },
    { id: 'elite',      label: 'Elite Member',            applies_to: 'all',     requires_service: 'elite',      min_days_notice: 0, refund_pct: 90, refund_method: 'wallet', is_active: true },
  ],
  // Default: KM Illimitati ESCLUSO dal coefficiente (venduto a listino).
  // Tutti gli altri extras restano dentro al coefficiente (comportamento
  // storico) finche' direzione non li switcha da Automazioni.
  coefficient_unlimited_km: false,
  coefficient_insurance: true,
  coefficient_lavaggio: true,
  coefficient_no_cauzione: true,
  coefficient_second_driver: true,
  coefficient_dr7_flex: true,
  coefficient_cauzione_veicoli: true,
  // Default escluse (comportamento storico = sempre a listino).
  coefficient_km_packages: false,
  coefficient_experience: false,
  coefficient_delivery: false,
  coefficient_pickup: false,
  coefficient_maggiorazione: true,
}

// === Orari Lavaggio ===
// Calendario settimanale del lavaggio. Sito + admin generano gli slot
// disponibili da qui. Per ogni giorno: aperto/chiuso + lista finestre
// (start/end). Granularità slot configurabile (default 5 min).

// 2026-07-17: blocchi/chiusure straordinarie lavaggio (letti da entrambi admin
// e sito via lavaggioHours.ts). Un blocco sottrae una fascia (o l'intera
// giornata) alle finestre, per un intervallo di date + giorni della settimana.
type LavaggioBlock = {
  id: string
  from: string       // 'YYYY-MM-DD'
  to: string         // 'YYYY-MM-DD'
  weekdays: number[] // 0=Dom..6=Sab; vuoto = ogni giorno
  start: string      // 'HH:MM'; vuoto (con end vuoto) = intera giornata
  end: string        // 'HH:MM'
  note?: string
  active: boolean
}
type LavaggioHoursConfig = {
  hours: WeekHours
  slot_minutes: number | ''
  blocks?: LavaggioBlock[]
}

// Giorni settimana (n = JS getDay(): 0=Dom..6=Sab) per i blocchi lavaggio.
const LAV_WEEKDAYS: { n: number; l: string }[] = [
  { n: 1, l: 'Lun' }, { n: 2, l: 'Mar' }, { n: 3, l: 'Mer' }, { n: 4, l: 'Gio' },
  { n: 5, l: 'Ven' }, { n: 6, l: 'Sab' }, { n: 0, l: 'Dom' },
]

const INITIAL_LAVAGGIO_HOURS: LavaggioHoursConfig = {
  slot_minutes: 5,
  hours: {
    mon: { is_open: true, windows: [{ start: '09:00', end: '13:00' }, { start: '15:00', end: '19:00' }] },
    tue: { is_open: true, windows: [{ start: '09:00', end: '13:00' }, { start: '15:00', end: '19:00' }] },
    wed: { is_open: true, windows: [{ start: '09:00', end: '13:00' }, { start: '15:00', end: '19:00' }] },
    thu: { is_open: true, windows: [{ start: '09:00', end: '13:00' }, { start: '15:00', end: '19:00' }] },
    fri: { is_open: true, windows: [{ start: '09:00', end: '13:00' }, { start: '15:00', end: '19:00' }] },
    sat: { is_open: true, windows: [{ start: '09:00', end: '17:00' }] },
    sun: { is_open: false, windows: [] },
  },
}

// === Orari Noleggio ===
// Calendario settimanale di pickup + return per il noleggio auto.
// Pickup: orari in cui il cliente puo' ritirare il veicolo.
// Return: orari in cui il cliente puo' riconsegnare il veicolo.
// Granularita' slot condivisa (default 15 min).

type NoleggioHoursConfig = {
  hours_pickup: WeekHours
  hours_return: WeekHours
  slot_minutes: number | ''
}

const INITIAL_NOLEGGIO_PICKUP_WEEKDAY: DayHours = { is_open: true, windows: [{ start: '10:30', end: '12:30' }, { start: '16:30', end: '18:30' }] }
const INITIAL_NOLEGGIO_PICKUP_SAT: DayHours = { is_open: true, windows: [{ start: '10:30', end: '16:30' }] }
const INITIAL_NOLEGGIO_RETURN_WEEKDAY: DayHours = { is_open: true, windows: [{ start: '09:00', end: '11:00' }, { start: '15:00', end: '17:00' }] }
const INITIAL_NOLEGGIO_RETURN_SAT: DayHours = { is_open: true, windows: [{ start: '09:00', end: '15:00' }] }
const INITIAL_NOLEGGIO_CLOSED: DayHours = { is_open: false, windows: [] }

const INITIAL_NOLEGGIO_HOURS: NoleggioHoursConfig = {
  slot_minutes: 15,
  hours_pickup: {
    mon: INITIAL_NOLEGGIO_PICKUP_WEEKDAY,
    tue: INITIAL_NOLEGGIO_PICKUP_WEEKDAY,
    wed: INITIAL_NOLEGGIO_PICKUP_WEEKDAY,
    thu: INITIAL_NOLEGGIO_PICKUP_WEEKDAY,
    fri: INITIAL_NOLEGGIO_PICKUP_WEEKDAY,
    sat: INITIAL_NOLEGGIO_PICKUP_SAT,
    sun: INITIAL_NOLEGGIO_CLOSED,
  },
  hours_return: {
    mon: INITIAL_NOLEGGIO_RETURN_WEEKDAY,
    tue: INITIAL_NOLEGGIO_RETURN_WEEKDAY,
    wed: INITIAL_NOLEGGIO_RETURN_WEEKDAY,
    thu: INITIAL_NOLEGGIO_RETURN_WEEKDAY,
    fri: INITIAL_NOLEGGIO_RETURN_WEEKDAY,
    sat: INITIAL_NOLEGGIO_RETURN_SAT,
    sun: INITIAL_NOLEGGIO_CLOSED,
  },
}

// === Marketing ===
// Link a sito, Google review, social. Letti dai template recensioni e
// dai messaggi WhatsApp/email come variabili sostituibili.

type MarketingConfig = {
  website_url: string
  google_review_link: string
  instagram_url: string
  facebook_url: string
}

const INITIAL_MARKETING: MarketingConfig = {
  website_url: 'https://dr7.app',
  google_review_link: 'https://g.page/r/CQwgJt7OYpsfEBM/review',
  instagram_url: 'https://instagram.com/dr7empire',
  facebook_url: 'https://facebook.com/dr7empire',
}

// === DR7 Club ===

type DR7ClubTier = {
  id: string
  label: string
  min_annual_spend: number | ''
  rate_pct: number | ''
  is_active: boolean
}

type DR7ClubConfig = {
  tiers: DR7ClubTier[]
}

const INITIAL_DR7_CLUB: DR7ClubConfig = {
  tiers: [
    { id: 'access',    label: 'Access',    min_annual_spend: 0,     rate_pct: 2, is_active: true },
    { id: 'black',     label: 'Black',     min_annual_spend: 3000,  rate_pct: 3, is_active: true },
    { id: 'signature', label: 'Signature', min_annual_spend: 10000, rate_pct: 4, is_active: true },
  ],
}

type DepositOption = {
  id: string
  label: string
  amount: number | ''
  surcharge_per_day: number | ''
  // 2026-05-15: ON/OFF toggle. Default true per backwards compat.
  is_active?: boolean
}

type DepositFasciaConfig = {
  residente: DepositOption[]
  non_residente: DepositOption[]
}

// New shape: deposits[category][fascia] = { residente, non_residente }
// Categories are dynamic: keyed by Category.id (any string). When the admin
// adds a new category in "Categorie & Fascia", deposits/penali/danni get
// an empty entry for it automatically — see the categories useEffect.
// Old shape (deposits[fascia] = ...) is auto-migrated by migrateDeposits()
// at load time so existing saved configs keep working.
type DepositsCategoryKey = string
type DepositsByFascia = Record<string, DepositFasciaConfig> // keyed by fascia.id
type DepositsConfig = Record<DepositsCategoryKey, DepositsByFascia>

// Default seed for sections that need a starting tab when no categories
// exist yet. The actual list of categories shown in the UI comes from the
// live `categories` array (CentralinaProTab state).
const DEFAULT_DEPOSIT_CATEGORIES: { id: DepositsCategoryKey; label: string }[] = [
  { id: 'supercars', label: 'Supercars' },
  { id: 'urban', label: 'Urban' },
  { id: 'aziendali', label: 'Aziendali' },
]

const INITIAL_DEPOSITS: DepositsConfig = {
  // High-value supercars — keep the historical config the business has
  // been using since this section was first introduced.
  supercars: {
    B: {
      residente: [
        { id: 'vehicle_deposit', label: 'Cauzione con veicolo', amount: 0, surcharge_per_day: 20 },
        { id: 'credit_card', label: 'Carta di credito', amount: 2000, surcharge_per_day: 0 },
        { id: 'cash_prepaid', label: 'Contanti o prepagata', amount: 4999, surcharge_per_day: 0 },
      ],
      non_residente: [
        { id: 'credit_card', label: 'Carta di credito', amount: 5000, surcharge_per_day: 0 },
        { id: 'vehicle_deposit', label: 'Cauzione con veicolo', amount: 0, surcharge_per_day: 20 },
      ],
    },
    A: {
      residente: [
        { id: 'no_deposit', label: 'Nessuna cauzione', amount: 0, surcharge_per_day: 49 },
        { id: 'vehicle_deposit', label: 'Cauzione con veicolo', amount: 0, surcharge_per_day: 20 },
        { id: 'credit_card', label: 'Carta di credito', amount: 1000, surcharge_per_day: 0 },
        { id: 'cash_prepaid', label: 'Contanti o prepagata', amount: 4999, surcharge_per_day: 0 },
      ],
      non_residente: [
        { id: 'credit_card', label: 'Carta di credito', amount: 3500, surcharge_per_day: 0 },
        { id: 'vehicle_deposit', label: 'Cauzione con veicolo', amount: 0, surcharge_per_day: 20 },
      ],
    },
  },
  // Low-value city cars (Fiat Panda etc.) — smaller deposits, simpler set.
  urban: {
    B: {
      residente: [
        { id: 'credit_card', label: 'Carta di credito', amount: 500, surcharge_per_day: 0 },
        { id: 'cash_prepaid', label: 'Contanti o prepagata', amount: 800, surcharge_per_day: 0 },
      ],
      non_residente: [
        { id: 'credit_card', label: 'Carta di credito', amount: 800, surcharge_per_day: 0 },
      ],
    },
    A: {
      residente: [
        { id: 'credit_card', label: 'Carta di credito', amount: 300, surcharge_per_day: 0 },
        { id: 'cash_prepaid', label: 'Contanti o prepagata', amount: 500, surcharge_per_day: 0 },
      ],
      non_residente: [
        { id: 'credit_card', label: 'Carta di credito', amount: 500, surcharge_per_day: 0 },
      ],
    },
  },
  // Commercial vehicles (Fiat Ducato Maxi etc.) — mid-tier.
  aziendali: {
    B: {
      residente: [
        { id: 'credit_card', label: 'Carta di credito', amount: 1500, surcharge_per_day: 0 },
        { id: 'cash_prepaid', label: 'Contanti o prepagata', amount: 2000, surcharge_per_day: 0 },
      ],
      non_residente: [
        { id: 'credit_card', label: 'Carta di credito', amount: 2000, surcharge_per_day: 0 },
        { id: 'vehicle_deposit', label: 'Cauzione con veicolo', amount: 0, surcharge_per_day: 20 },
      ],
    },
    A: {
      residente: [
        { id: 'vehicle_deposit', label: 'Cauzione con veicolo', amount: 0, surcharge_per_day: 20 },
        { id: 'credit_card', label: 'Carta di credito', amount: 800, surcharge_per_day: 0 },
        { id: 'cash_prepaid', label: 'Contanti o prepagata', amount: 1500, surcharge_per_day: 0 },
      ],
      non_residente: [
        { id: 'credit_card', label: 'Carta di credito', amount: 1500, surcharge_per_day: 0 },
        { id: 'vehicle_deposit', label: 'Cauzione con veicolo', amount: 0, surcharge_per_day: 20 },
      ],
    },
  },
}

// Convert legacy single-fascia-keyed deposits to the new category-keyed shape.
// Detection: old shape's outer values have `residente`/`non_residente`;
// new shape's outer values are themselves objects whose values have those keys.
// Map a free-form deposit option label to its canonical id. Returns null when
// the label doesn't match any known type (custom options keep their uid).
// BUG FIX 2026-05-15: matching ora resistente a spazi multipli, accenti, e
// sinonimi naturali ("Cauzione con auto"/"deposito veicolo"/"Carta" da sola).
// Prima molti label naturali tipo "Cauzione con auto" finivano con uid random
// e il sito non li riconosceva come l'opzione standard vehicle_deposit.
function canonicalDepositId(label?: string): string | null {
  const l = String(label || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '') // strip accents
    .replace(/\s+/g, ' ')             // collapse multi-spaces
    .trim()
  if (!l) return null
  if (l === 'nessuna cauzione' || l === 'no cauzione' || l === 'senza cauzione' || l === 'no deposit' || l === 'no_deposit') return 'no_deposit'
  if (
    l === 'cauzione con veicolo' || l === 'cauzione veicolo' || l === 'vehicle deposit'
    || l === 'cauzione con auto' || l === 'cauzione auto' || l === 'cauzione con macchina' || l === 'cauzione macchina'
    || l === 'deposito veicolo' || l === 'deposito con veicolo' || l === 'deposito auto'
  ) return 'vehicle_deposit'
  if (
    l === 'carta di credito' || l === 'carta di debito o credito' || l === 'carta di debito' || l === 'credit card'
    || l === 'carta' || l === 'bancomat' || l === 'pos' || l === 'carta debito' || l === 'carta credito'
  ) return 'credit_card'
  if (
    l === 'contanti o prepagata' || l === 'contanti' || l === 'prepagata' || l === 'cash' || l === 'cash prepaid'
    || l === 'contanti e prepagata' || l === 'prepagata o contanti' || l === 'denaro contante'
  ) return 'cash_prepaid'
  return null
}

// Walk every deposit option and re-canonicalize its id from its label, so
// admin-added entries (which start with a random uid()) become recognizable
// to the website and Preventivi code as soon as they're saved.
// BUG FIX 2026-05-15: anche
//  (a) coerce amount/surcharge_per_day '' → 0, cosi' il sito non legge stringhe vuote
//  (b) droppa righe completamente vuote (label vuota + amount vuoto + surcharge vuoto)
//      che erano orphan create da quando l'admin lasciava la riga vuota e salvava.
function canonicalizeDepositIds(byFascia: DepositsByFascia): DepositsByFascia {
  const out: DepositsByFascia = {}
  for (const [fid, fcfg] of Object.entries(byFascia || {})) {
    const fix = (arr?: DepositOption[]) => {
      const result: DepositOption[] = []
      // BUG FIX 2026-05-15: dedup ids ALL'INTERNO della stessa lista.
      // Prima due righe con label simili ("Carta di credito" + "Carta di
      // debito o credito") venivano entrambe canonicalizzate a id
      // 'credit_card', risultando in due chiavi React identiche → React
      // le trattava come la stessa entry e modificare una modificava
      // entrambe. Ora se la canonicalizzazione produce un id gia' usato
      // in questa lista, manteniamo l'id originale (uid random), cosi'
      // restano due entry distinte editabili indipendentemente.
      const usedIds = new Set<string>()
      for (const o of (arr || [])) {
        const label = String(o.label || '').trim()
        const amt = o.amount === '' || o.amount == null ? 0 : Number(o.amount)
        const sur = o.surcharge_per_day === '' || o.surcharge_per_day == null ? 0 : Number(o.surcharge_per_day)
        // Droppa solo le righe TOTALMENTE vuote
        if (label === '' && amt === 0 && sur === 0) continue
        const c = canonicalDepositId(o.label)
        // Pick id: canonical se non duplicato, altrimenti id originale,
        // altrimenti mint fresco (caso patologico in cui anche l'originale
        // collide — preserva l'unicita' a tutti i costi).
        let id = c && !usedIds.has(c) ? c : (o.id && !usedIds.has(o.id) ? o.id : uid())
        // Edge: id originale ancora duplicato (puo' succedere in dati
        // gia' corrotti caricati da Supabase) → freschiamo.
        while (usedIds.has(id)) id = uid()
        usedIds.add(id)
        result.push({ ...o, id, amount: amt, surcharge_per_day: sur })
      }
      return result
    }
    out[fid] = { residente: fix(fcfg?.residente), non_residente: fix(fcfg?.non_residente) }
  }
  return out
}

function migrateDeposits(raw: unknown): DepositsConfig {
  if (!raw || typeof raw !== 'object') return INITIAL_DEPOSITS
  const obj = raw as Record<string, unknown>
  const firstVal = Object.values(obj)[0] as Record<string, unknown> | undefined
  const isOld = !!firstVal && typeof firstVal === 'object'
    && ('residente' in firstVal || 'non_residente' in firstVal)
  if (isOld) {
    // Old shape: preserve the existing config under SUPERCARS (the most
    // common use case it was built around) and use the distinct INITIAL
    // defaults for urban + aziendali — otherwise all three tabs would
    // show identical content and the admin couldn't tell them apart.
    const old = obj as DepositsByFascia
    return {
      supercars: canonicalizeDepositIds(old),
      urban: INITIAL_DEPOSITS.urban,
      aziendali: INITIAL_DEPOSITS.aziendali,
    }
  }
  // New shape — preserve EVERY category that exists in raw (operator-added
  // categories included), then fill in any default-category that's still
  // missing from the initials. Previously this function hardcoded the 3
  // default ids and silently dropped deposits for any custom category on
  // every page load.
  const out: DepositsConfig = {}
  for (const [catId, catData] of Object.entries(obj)) {
    if (!catData || typeof catData !== 'object') continue
    out[catId] = canonicalizeDepositIds(catData as DepositsByFascia)
  }
  for (const [catId, defaults] of Object.entries(INITIAL_DEPOSITS)) {
    if (!out[catId]) out[catId] = defaults
  }
  return out
}

type KmConfig = {
  id: string
  label: string
  table: Record<string, number | ''>
  extraPerDay: number | ''
  sforo: number | ''
  unlimitedPerDay: number | ''
  // Optional per-fascia pricing for Km illimitati. When unlimitedMode='per_fascia'
  // the engine prefers unlimitedByFascia[driverTier] over unlimitedPerDay.
  // Backward-compatible default: 'all_tiers' → use the single unlimitedPerDay.
  unlimitedMode?: 'all_tiers' | 'per_fascia'
  unlimitedByFascia?: Record<string, number | ''>
  // 2026-05-15: ON/OFF toggle. Default true. Quando false l'opzione
  // "Km illimitati" non appare nei nuovi booking/preventivi per
  // questa categoria, indipendentemente dal prezzo configurato.
  unlimitedKm_enabled?: boolean
  /** 2026-05-16: Pacchetti KM acquistabili dal cliente come opzione
   *  additiva (non sostituisce il sforo). Ciascun pacchetto definisce
   *  quanti km extra inclusi (km) e uno sconto % sul sforo della
   *  categoria. Prezzo finale = km × sforo × (1 - sconto%/100). Se il
   *  cliente eccede la quota del pacchetto + i km inclusi, paga
   *  comunque il sforo €/km sul resto. */
  pacchetti?: PacchettoKm[]
}

type PacchettoKm = {
  /** Stable id (uid generato all'aggiunta). */
  id: string
  /** Quantita' km extra del pacchetto (es. 100, 200, 500). */
  km: number | ''
  /** Sconto % rispetto al prezzo "km × sforo" pieno. */
  sconto_pct: number | ''
  /** Toggle ON/OFF: nascosto dal wizard del sito quando false. */
  is_active: boolean
  /** Etichetta libera opzionale. Quando vuota: "Pacchetto {km} km". */
  label?: string
  /** 2026-05-16: se true, il cliente puo' acquistare il pacchetto piu'
   *  volte (selettore con + e quantita'). Se false (default) → si/no
   *  toggle. Usato per i pacchetti grandi che possono essere sommati
   *  (es. due Pacchetti 300 km per 600 km totali). */
  is_quantity_buyable?: boolean
  /** 2026-05-16: limite massimo di quantita' acquistabile quando
   *  is_quantity_buyable=true. Default 10 se non specificato. */
  max_quantity?: number | ''
}

const INITIAL_KM: KmConfig[] = [
  {
    id: 'supercars',
    label: 'Supercars',
    table: { '1': 100, '2': 180, '3': 240, '4': 280, '5': 300 },
    extraPerDay: 60,
    sforo: 0.89,
    unlimitedPerDay: 189,
    unlimitedMode: 'per_fascia',
    unlimitedByFascia: { A: 189, B: 289 },
  },
  {
    id: 'urban',
    label: 'Urban',
    table: { '1': '', '2': '', '3': '', '4': '', '5': '' },
    extraPerDay: 0,
    sforo: 0.30,
    unlimitedPerDay: 0,
    unlimitedMode: 'all_tiers',
    unlimitedByFascia: { A: 0, B: 0 },
  },
  {
    id: 'aziendali',
    label: 'Aziendali',
    table: { '1': 200, '2': 350, '3': 500, '4': 600, '5': 700 },
    extraPerDay: 100,
    sforo: 0.49,
    unlimitedPerDay: 0,
    unlimitedMode: 'all_tiers',
    unlimitedByFascia: { A: 0, B: 0 },
  },
]

// ─── Penali (Punto 8) ─────────────────────────────────────────────────────
// One list per vehicle category. Each item has a stable `id` that the
// PenaltyModal already uses (e.g. 'fermo_incidente', 'fumo'). The initial
// values mirror the hardcoded arrays previously baked into PenaltyModal.tsx
// so existing behaviour is preserved on first load.
type PenaliCategoryKey = string
type PenaliItem = {
  id: string
  label: string
  amount: number | ''
  description: string
  enabled?: boolean
}

type PenaliConfig = Record<PenaliCategoryKey, PenaliItem[]>

// Default seed only — the active list comes from the live `categories` array
// passed to PenaliSection / DanniSection.
const DEFAULT_PENALI_CATEGORIES: { id: PenaliCategoryKey; label: string }[] = [
  { id: 'supercars', label: 'Supercars' },
  { id: 'urban', label: 'Urban' },
  { id: 'aziendali', label: 'Aziendali' },
]

const INITIAL_PENALI: PenaliConfig = {
  supercars: [
    { id: 'fermo_incidente', label: 'Fermo veicolo incidente/danni', amount: 350, description: '€/giorno', enabled: true },
    { id: 'fermo_alto_valore', label: 'Fermo veicolo (auto > €200k)', amount: 700, description: '€/giorno', enabled: true },
    { id: 'fumo', label: "Fumo nell'auto", amount: 50, description: 'Odore/cenere', enabled: true },
    { id: 'foro_sigaretta', label: 'Foro da sigaretta', amount: 50, description: 'Per foro', enabled: true },
    { id: 'guidatore_non_indicato', label: 'Guidatore non nel contratto', amount: 200, description: 'Violazione contratto', enabled: true },
    { id: 'carburante_8', label: 'Carburante mancante (8 tacche)', amount: 25, description: 'Quadro 8 tacche', enabled: true },
    { id: 'carburante_4', label: 'Carburante mancante (4 tacche)', amount: 50, description: 'Quadro 4 tacche', enabled: true },
    { id: 'gonfia_ripara', label: 'Bomboletta gonfia e ripara', amount: 100, description: 'Per pneumatico', enabled: true },
    { id: 'sporco', label: 'Veicolo sporco', amount: 30, description: 'Interni/rifiuti', enabled: true },
    { id: 'igienizzazione', label: 'Igienizzazione straordinaria', amount: 100, description: 'Pulizia profonda', enabled: true },
    { id: 'controlli_elettronici', label: 'Controlli elettronici disattivati', amount: 100, description: 'ESP/stabilita', enabled: true },
    { id: 'multe', label: 'Multe e sanzioni', amount: 0, description: '100% a carico cliente', enabled: true },
    { id: 'assenza_intestatario', label: 'Assenza intestatario', amount: 150, description: 'Consegna/ritiro', enabled: true },
    { id: 'ritardo_checkout_base', label: 'Ritardo check-out (> 30 min)', amount: 50, description: 'Base minima', enabled: true },
    { id: 'ritardo_checkout_minuto', label: 'Ritardo check-out (per min)', amount: 0.5, description: 'Oltre i 30 min', enabled: true },
    { id: 'pista', label: 'Utilizzo in pista', amount: 5000, description: 'Kasko non attiva', enabled: true },
    { id: 'cani', label: 'Cani / pelo di cane', amount: 100, description: 'Non tollerato', enabled: true },
    { id: 'subnoleggio', label: 'Subnoleggio non autorizzato', amount: 1000, description: 'Violazione grave', enabled: true },
    { id: 'neopatentati', label: 'Guida neopatentati', amount: 0, description: 'Responsabilita TOTALE', enabled: true },
    { id: 'patente_mancante', label: 'Mancata esibizione patente', amount: 0, description: 'Perdita prenotazione', enabled: true },
    { id: 'ritardo_riconsegna', label: 'Ritardo riconsegna (> 22h30)', amount: 0, description: 'Max = tariffa giornaliera', enabled: true },
  ],
  urban: [
    { id: 'fermo_utilitarie', label: 'Fermo veicolo (Utilitarie)', amount: 30, description: '€/giorno', enabled: true },
    { id: 'fumo', label: "Fumo nell'auto", amount: 50, description: 'Odore/cenere', enabled: true },
    { id: 'foro_sigaretta', label: 'Foro da sigaretta', amount: 50, description: 'Per foro', enabled: true },
    { id: 'guidatore_non_indicato', label: 'Guidatore non nel contratto', amount: 200, description: 'Violazione contratto', enabled: true },
    { id: 'carburante_8', label: 'Carburante mancante (8 tacche)', amount: 15, description: 'Quadro 8 tacche', enabled: true },
    { id: 'carburante_4', label: 'Carburante mancante (4 tacche)', amount: 30, description: 'Quadro 4 tacche', enabled: true },
    { id: 'gonfia_ripara', label: 'Bomboletta gonfia e ripara', amount: 100, description: 'Per pneumatico', enabled: true },
    { id: 'sporco', label: 'Veicolo sporco', amount: 30, description: 'Interni/rifiuti', enabled: true },
    { id: 'igienizzazione', label: 'Igienizzazione straordinaria', amount: 100, description: 'Pulizia profonda', enabled: true },
    { id: 'multe', label: 'Multe e sanzioni', amount: 0, description: '100% a carico cliente', enabled: true },
    { id: 'assenza_intestatario', label: 'Assenza intestatario', amount: 150, description: 'Consegna/ritiro', enabled: true },
    { id: 'ritardo_checkout_base', label: 'Ritardo check-out (> 30 min)', amount: 20, description: 'Base minima', enabled: true },
    { id: 'ritardo_checkout_minuto', label: 'Ritardo check-out (per min)', amount: 0.5, description: 'Oltre i 30 min', enabled: true },
    { id: 'neopatentati', label: 'Guida neopatentati', amount: 0, description: 'Responsabilita TOTALE', enabled: true },
    { id: 'cani', label: 'Cani / pelo di cane', amount: 100, description: 'Non tollerato', enabled: true },
    { id: 'subnoleggio', label: 'Subnoleggio non autorizzato', amount: 1000, description: 'Violazione grave', enabled: true },
    { id: 'ritardo_riconsegna', label: 'Ritardo riconsegna (> 22h30)', amount: 0, description: 'Max = tariffa giornaliera', enabled: true },
  ],
  aziendali: [
    { id: 'fermo_furgoni', label: 'Fermo veicolo (Furgoni/NCC)', amount: 100, description: '€/giorno', enabled: true },
    { id: 'fumo', label: "Fumo nell'auto", amount: 50, description: 'Odore/cenere', enabled: true },
    { id: 'foro_sigaretta', label: 'Foro da sigaretta', amount: 50, description: 'Per foro', enabled: true },
    { id: 'guidatore_non_indicato', label: 'Guidatore non nel contratto', amount: 200, description: 'Violazione contratto', enabled: true },
    { id: 'carburante_8', label: 'Carburante mancante (8 tacche)', amount: 15, description: 'Quadro 8 tacche', enabled: true },
    { id: 'carburante_4', label: 'Carburante mancante (4 tacche)', amount: 30, description: 'Quadro 4 tacche', enabled: true },
    { id: 'gonfia_ripara', label: 'Bomboletta gonfia e ripara', amount: 100, description: 'Per pneumatico', enabled: true },
    { id: 'sporco', label: 'Veicolo sporco', amount: 30, description: 'Interni/rifiuti', enabled: true },
    { id: 'igienizzazione', label: 'Igienizzazione straordinaria', amount: 100, description: 'Pulizia profonda', enabled: true },
    { id: 'multe', label: 'Multe e sanzioni', amount: 0, description: '100% a carico cliente', enabled: true },
    { id: 'assenza_intestatario', label: 'Assenza intestatario', amount: 150, description: 'Consegna/ritiro', enabled: true },
    { id: 'ritardo_checkout_base', label: 'Ritardo check-out (> 30 min)', amount: 20, description: 'Base minima', enabled: true },
    { id: 'ritardo_checkout_minuto', label: 'Ritardo check-out (per min)', amount: 0.5, description: 'Oltre i 30 min', enabled: true },
    { id: 'cani', label: 'Cani / pelo di cane', amount: 100, description: 'Non tollerato', enabled: true },
    { id: 'subnoleggio', label: 'Subnoleggio non autorizzato', amount: 1000, description: 'Violazione grave', enabled: true },
    { id: 'ritardo_riconsegna', label: 'Ritardo riconsegna (> 22h30)', amount: 0, description: 'Max = tariffa giornaliera', enabled: true },
  ],
}

// 09/09/2026 — questa funzione teneva SOLO supercars, urban e aziendali e
// buttava via tutte le altre categorie a ogni caricamento della pagina. Le
// liste di Urban, Flotta Aziendale, Moto e Scooter erano scritte nel database
// ma la Centralina le mostrava vuote, e al primo Salva le riscriveva vuote
// davvero. Stesso difetto, stessa cura di migrateDeposits: si tiene TUTTO
// quello che c'e' nella riga e si aggiungono solo le tre storiche se mancano.
function migratePenali(raw: unknown): PenaliConfig {
  if (!raw || typeof raw !== 'object') return INITIAL_PENALI
  const obj = raw as Record<string, unknown>
  const out: PenaliConfig = {}
  for (const [catId, items] of Object.entries(obj)) {
    if (Array.isArray(items)) out[catId] = items as PenaliItem[]
  }
  for (const [catId, defaults] of Object.entries(INITIAL_PENALI)) {
    if (!out[catId]) out[catId] = defaults
  }
  return out
}

// Danni use the same per-category list shape as Penali. No defaults shipped —
// admins populate this from scratch with the damage types they bill most often.
type DanniConfig = PenaliConfig
const INITIAL_DANNI: DanniConfig = {
  supercars: [],
  urban: [],
  aziendali: [],
}
function migrateDanni(raw: unknown): DanniConfig {
  if (!raw || typeof raw !== 'object') return INITIAL_DANNI
  const obj = raw as Record<string, unknown>
  const out: DanniConfig = {}
  for (const [catId, items] of Object.entries(obj)) {
    if (Array.isArray(items)) out[catId] = items as PenaliItem[]
  }
  for (const catId of Object.keys(INITIAL_DANNI)) {
    if (!out[catId]) out[catId] = []
  }
  return out
}

const INITIAL_FASCE: Fascia[] = [
  {
    id: 'A',
    label: 'Fascia A',
    description: 'Conducente esperto',
    min_age: 26,
    max_age: 69,
    min_license_years: 5,
  },
  {
    id: 'B',
    label: 'Fascia B',
    description: 'Conducente giovane o patente recente',
    min_age: 21,
    max_age: 25,
    min_license_years: 3,
  },
]

function uid() {
  return Math.random().toString(36).slice(2, 10)
}

// ─── DYNAMIC SYNC HELPERS ───
// Keep an array of {id,label,...} aligned with a master list of categories
function syncByCategory<T extends { id: string; label?: string }>(
  arr: T[],
  master: { id: string; label: string }[],
  makeBlank: (cat: { id: string; label: string }) => T
): T[] {
  const byId = new Map(arr.map((x) => [x.id, x]))
  return master.map((m) => {
    const existing = byId.get(m.id)
    if (existing) {
      // Update label if it changed
      return existing.label !== undefined ? ({ ...existing, label: m.label } as T) : existing
    }
    return makeBlank(m)
  })
}

// Keep a Record's keys aligned with a master list of ids
function syncRecord<V>(rec: Record<string, V>, ids: string[], blank: V): Record<string, V> {
  const next: Record<string, V> = {}
  ids.forEach((id) => {
    next[id] = rec[id] !== undefined ? rec[id] : blank
  })
  return next
}

const blankInsurance = (cat: { id: string; label: string }): InsuranceCategoryConfig => ({
  id: cat.id,
  label: cat.label,
  mode: 'all_tiers',
  byFascia: {},
  all: [],
})

const blankKm = (cat: { id: string; label: string }): KmConfig => ({
  id: cat.id,
  label: cat.label,
  table: { '1': '', '2': '', '3': '', '4': '', '5': '' },
  extraPerDay: 0,
  sforo: 0,
  unlimitedPerDay: 0,
})

const blankTariffa = (cat: { id: string; label: string }): TariffaGiornaliera => ({
  id: cat.id,
  label: cat.label,
  mode: 'unica',
  days: ['1', '2', '3', '4', '5', '6', '7'],
  unica: {},
  residente: {},
  non_residente: {},
  extraPerDay: 0,
})

const STORAGE_KEY = 'centralina_pro_v2'

/**
 * DATI LOCATORE: chi affitta, cioe' DR7.
 *
 * Sul modello uniforme queste caselle sono vuote (prima erano stampate dentro
 * il PDF) e il contratto le riempie a ogni stampa. Stanno qui e non nel codice
 * perche' un cambio di sede o di numero non deve passare da un deploy.
 */
export type LocatoreConfig = {
  ragione_sociale?: string
  partita_iva?: string
  sede_legale?: string
  telefono?: string
  email?: string
  /** Immagine stampata nel riquadro in testa alla prima pagina. */
  logo_url?: string
}

export const LOCATORE_DEFAULT: Required<LocatoreConfig> = {
  ragione_sociale: 'DR7 S.p.A.',
  partita_iva: '04104640927',
  sede_legale: 'Via del Fangario 25, 09122 Cagliari (CA)',
  telefono: '+39 345 790 5205',
  email: 'info@dr7.app',
  logo_url: 'https://dr7.app/DR7logo1.png',
}

/**
 * Firma del contratto su DR7 Trust (dr7trust.com/firma/...).
 * - otp_attivo: true = il cliente riceve un codice e firma inserendolo;
 *   false = firma premendo il pulsante "Firma il Contratto".
 * - otp_canale: dove parte il codice. Se quel canale non puo' partire
 *   (niente telefono / niente email) DR7 Trust prova l'altro.
 * - gps_obbligatorio (25/09/2026): true = senza posizione del dispositivo
 *   autorizzata non si firma. false (default) = chi rifiuta la posizione
 *   firma lo stesso e l'audit trail scrive "GPS NON AUTORIZZATO DAL CLIENTE".
 * Letto da DR7 Trust (utils/firmaConfig.ts) sulla riga del business della
 * prenotazione, con ricaduta su `main` voce per voce.
 */
export type FirmaConfig = {
  otp_attivo: boolean
  otp_canale: 'whatsapp' | 'email'
  gps_obbligatorio: boolean
}

export const FIRMA_DEFAULT: FirmaConfig = { otp_attivo: true, otp_canale: 'whatsapp', gps_obbligatorio: false }

type PersistedSnapshot = {
  categories: Category[]
  fasce: Fascia[]
  insurance: InsuranceCategoryConfig[]
  km: KmConfig[]
  deposits: DepositsConfig
  servizi: ServiziConfig
  prezzoDinamico: PrezzoDinamicoConfig
  preventivi: PreventiviConfig
  penali?: PenaliConfig
  danni?: DanniConfig
  fiscal?: FiscalConfig
  dr7_club?: DR7ClubConfig
  automations?: AutomationsConfig
  marketing?: MarketingConfig
  lavaggio_hours?: LavaggioHoursConfig
  noleggio_hours?: NoleggioHoursConfig
  // Sezioni disattivate per questo business (id sezione). Permette di spegnere
  // cio' che non si applica (es. Mare non ha "Assicurazioni"/"Fascia patente").
  sezioni_off?: string[]
  contratto_modifica?: Record<string, string>
  /** Dati di DR7 stampati sul contratto (sezione DATI LOCATORE + logo). */
  locatore?: LocatoreConfig
  /** Firma su DR7 Trust: con OTP (WhatsApp o email) o con il pulsante. */
  firma?: FirmaConfig
  /** Quando parte il link di firma rispetto al ritiro e quanto resta valido. */
  invio_contratto?: InvioContrattoConfig
}

// Supabase singleton row: centralina_pro_config (id='main', config jsonb).
// localStorage is kept as a fast-path cache + offline fallback.
function loadPersisted(): PersistedSnapshot | null {
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    if (!raw) return null
    return JSON.parse(raw) as PersistedSnapshot
  } catch {
    return null
  }
}

// ─── Multi-business: una riga di config per business ─────────────────────────
// Terra resta su id='main' (INVARIATO: il sito e tutto l'esistente leggono di
// qui). Gli altri business hanno righe dedicate (business_*), che NON toccano
// 'main'. Cosi' aggiungere business non rompe nulla di gia' presente.
export type BusinessId = 'terra' | 'mare' | 'aria' | 'soggiorni' | 'lavaggio'
export const BUSINESSES: { id: BusinessId; label: string; row: string }[] = [
  { id: 'terra',     label: 'Noleggio Terra',        row: 'main' },
  { id: 'mare',      label: 'Noleggio Mare',         row: 'business_mare' },
  { id: 'aria',      label: 'Noleggio Aria',         row: 'business_aria' },
  { id: 'soggiorni', label: 'Soggiorni & Ospitalità', row: 'business_soggiorni' },
  { id: 'lavaggio',  label: 'Lavaggio & Meccanica',  row: 'business_lavaggio' },
]
// 2026-08-10 (roadmap #13): sezioni STRUTTURALMENTE non pertinenti a un
// business. La direzione ha chiesto di "rimuovere l'assicurazione dalle
// barche": finora l'unico modo era che un operatore spegnesse a mano il
// toggle (sezioni_off), quindi su ogni installazione nuova l'assicurazione
// ricompariva sul Mare. Km & Sforo idem: una barca non fa chilometri.
// Diverso da `sezioni_off`, che resta la scelta REVERSIBILE dell'operatore.
/**
 * 26/08/2026 — ogni business mostra TUTTE le sezioni.
 *
 * Prima un elenco (SECTIONS_HIDDEN_BY_BUSINESS) le nascondeva: Gestione Multe
 * e Gestione PEC & Email sparivano da Mare, Aria, Soggiorni e Lavaggio. La
 * richiesta della direzione e' l'opposto: la centralina e' la stessa ovunque e
 * si accende o si spegne sezione per sezione con il toggle ON/OFF, che vive
 * nella riga del business (`sezioni_off`). Le sezioni realmente globali
 * portano il GlobaleBadge, cosi' si vede subito che valgono per tutti.
 */
function sectionsForBusiness(_id: BusinessId): { id: SectionId; title: string }[] {
  void _id
  return SECTIONS
}

function businessRow(id: BusinessId): string {
  return BUSINESSES.find(b => b.id === id)?.row || 'main'
}

/**
 * Config di partenza di un business MAI configurato: nessuna eredita' da Terra.
 * Le voci elencate qui restano vuote di proposito — sono quelle legate alle
 * categorie (che su Mare/Aria/Soggiorni non sono quelle delle auto). Le altre
 * sezioni non compaiono: applyRemoteSnapshot le porta ai valori di partenza,
 * non a quelli di Terra. Terra ('main') non passa mai di qui.
 */
function snapshotVuoto(id: BusinessId): PersistedSnapshot {
  if (id === 'terra') return { categories: INITIAL_CATEGORIES } as unknown as PersistedSnapshot
  return {
    categories: [],
    insurance: [],
    km: [],
    deposits: {},
    penali: {},
    danni: {},
  } as unknown as PersistedSnapshot
}

async function loadPersistedFromSupabase(rowId: string = 'main'): Promise<PersistedSnapshot | null> {
  try {
    const { data, error } = await supabase
      .from('centralina_pro_config')
      .select('config')
      .eq('id', rowId)
      .maybeSingle()
    if (error || !data) return null
    const cfg = data.config as Partial<PersistedSnapshot> | null
    if (!cfg || Object.keys(cfg).length === 0) return null
    return cfg as PersistedSnapshot
  } catch {
    return null
  }
}

async function savePersisted(snap: PersistedSnapshot, rowId: string = 'main') {
  // Cache locale solo per il business principale (Terra/'main'): la cache legacy
  // e' single-business, non deve mescolare config di business diversi.
  if (rowId === 'main') {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(snap))
    } catch { /* ignore quota / private mode errors */ }
  }
  // Then persist to Supabase so the website + other admins see it.
  // 2026-08-05: read-modify-write. La riga contiene anche chiavi che NON stanno
  // in questo snapshot (booking_form_off e booking_mode scritte dagli
  // Interruttori ON/OFF): l'upsert secco della sola snapshot le cancellava a
  // ogni salvataggio della Centralina.
  // 09/10/2026: una lettura fallita NON vuol dire riga assente. Il 08/10 la
  // lettura e' andata a vuoto e il salvataggio ha riscritto la riga col solo
  // snapshot: site_copy (tutto il CMS del sito), notifications, cargos,
  // multe_config... cancellati. Se la lettura fallisce non si scrive nulla.
  let existing: Record<string, unknown> = {}
  const { data: rigaAttuale, error: erroreLettura } = await supabase
    .from('centralina_pro_config')
    .select('config')
    .eq('id', rowId)
    .maybeSingle()
  if (erroreLettura) {
    console.error('[CentralinaPro] lettura prima del salvataggio fallita:', erroreLettura)
    toast.error('Salvataggio annullato: impossibile rileggere la configurazione. Riprova.')
    return
  }
  if (rigaAttuale?.config && typeof rigaAttuale.config === 'object') existing = rigaAttuale.config as Record<string, unknown>
  // Use upsert so a missing row is created, not silently ignored.
  const { error } = await supabase
    .from('centralina_pro_config')
    .upsert({ id: rowId, config: { ...existing, ...snap } }, { onConflict: 'id' })
  if (error) {
    console.error('[CentralinaPro] failed to save to Supabase:', error)
    toast.error(`Salvataggio DB fallito: ${error.message}`)
  }
  // La config e' tenuta un minuto in memoria dalle altre tab: dopo un
  // salvataggio la si butta, altrimenti chi cambia pagina subito vedrebbe
  // ancora i valori vecchi.
  svuotaCacheBusinessConfig()
}

// Accept both the legacy single-tier shape ({ min_revenue, coeff }) and the new
// tiered shape ({ tiers: [...] }), normalising everything to the tiered form.
// Returns undefined when the input is not a recognisable object, letting the
// caller fall back to the default.
function migrateVehicleRevenueTargets(raw: unknown): Record<string, VehicleRevenueTarget> | undefined {
  if (!raw || typeof raw !== 'object') return undefined
  const out: Record<string, VehicleRevenueTarget> = {}
  for (const [vid, value] of Object.entries(raw as Record<string, unknown>)) {
    if (!value || typeof value !== 'object') continue
    const obj = value as Record<string, unknown>
    if (Array.isArray(obj.tiers)) {
      const tiers = (obj.tiers as Array<Record<string, unknown>>)
        .map((t) => ({
          min_revenue: (typeof t?.min_revenue === 'number' ? t.min_revenue : '') as number | '',
          coeff: (typeof t?.coeff === 'number' ? t.coeff : '') as number | '',
        }))
      out[vid] = { tiers }
    } else if ('min_revenue' in obj || 'coeff' in obj) {
      out[vid] = {
        tiers: [{
          min_revenue: (typeof obj.min_revenue === 'number' ? obj.min_revenue : '') as number | '',
          coeff: (typeof obj.coeff === 'number' ? obj.coeff : '') as number | '',
        }],
      }
    }
  }
  return out
}

// Accept either the new array-of-periods shape, the legacy flat
// { [YYYY-MM-DD]: tier_key } map, or both (merged). Returns undefined when
// nothing recognisable is present so the caller can fall back to the default.
function migrateSpecialPeriods(
  rawPeriods: unknown,
  rawDates: unknown,
): SpecialPeriod[] | undefined {
  const out: SpecialPeriod[] = []
  if (Array.isArray(rawPeriods)) {
    for (const p of rawPeriods as Array<Record<string, unknown>>) {
      if (!p || typeof p !== 'object') continue
      const start = typeof p.start_date === 'string' ? p.start_date : ''
      const end   = typeof p.end_date   === 'string' ? p.end_date   : start
      const key   = typeof p.day_type_key === 'string' ? p.day_type_key : ''
      if (start) out.push({ start_date: start, end_date: end || start, day_type_key: key })
    }
  }
  if (rawDates && typeof rawDates === 'object' && !Array.isArray(rawDates)) {
    for (const [d, k] of Object.entries(rawDates as Record<string, unknown>)) {
      if (!d || typeof k !== 'string') continue
      out.push({ start_date: d, end_date: d, day_type_key: k })
    }
  }
  if (out.length === 0 && !Array.isArray(rawPeriods) && !rawDates) return undefined
  // Stable order: by start date ascending.
  return out.sort((a, b) => a.start_date.localeCompare(b.start_date))
}

function pick<T>(persisted: PersistedSnapshot | null, key: keyof PersistedSnapshot, fallback: T): T {
  if (persisted && persisted[key] !== undefined && persisted[key] !== null) {
    return persisted[key] as unknown as T
  }
  return fallback
}

/**
 * Merge a persisted PrezzoDinamicoConfig with the current defaults.
 * New fields added after a user saved their config would otherwise land as
 * `undefined`, crashing the UI on `.map()` calls. We deep-merge `dynamic`
 * field-by-field so any missing key gets the default value.
 */
function mergePrezzoDinamico(saved: Partial<PrezzoDinamicoConfig> | null | undefined): PrezzoDinamicoConfig {
  if (!saved) return INITIAL_PREZZO_DINAMICO
  const defaultDyn = INITIAL_PREZZO_DINAMICO.dynamic
  const savedDyn = (saved.dynamic || {}) as Partial<DynamicPricingConfig>
  return {
    tariffe: saved.tariffe ?? INITIAL_PREZZO_DINAMICO.tariffe,
    dynamic: {
      enabled: savedDyn.enabled ?? defaultDyn.enabled,
      mode: savedDyn.mode ?? defaultDyn.mode,
      base_prices: savedDyn.base_prices ?? defaultDyn.base_prices,
      min_prices: savedDyn.min_prices ?? defaultDyn.min_prices,
      max_prices: savedDyn.max_prices ?? defaultDyn.max_prices,
      occupation_coefficients: savedDyn.occupation_coefficients ?? defaultDyn.occupation_coefficients,
      advance_coefficients: savedDyn.advance_coefficients ?? defaultDyn.advance_coefficients,
      duration_coefficients: savedDyn.duration_coefficients ?? defaultDyn.duration_coefficients,
      calendar_gap_coefficients: savedDyn.calendar_gap_coefficients ?? defaultDyn.calendar_gap_coefficients,
      season_coefficients: savedDyn.season_coefficients ?? defaultDyn.season_coefficients,
      day_type_coefficients: savedDyn.day_type_coefficients ?? defaultDyn.day_type_coefficients,
      vehicle_occupation_coefficients: savedDyn.vehicle_occupation_coefficients ?? defaultDyn.vehicle_occupation_coefficients,
      promo_push_coefficients: savedDyn.promo_push_coefficients ?? defaultDyn.promo_push_coefficients,
      active_promo_level: savedDyn.active_promo_level ?? defaultDyn.active_promo_level,
      operating_mode: savedDyn.operating_mode ?? defaultDyn.operating_mode,
      phase_strategy_enabled: savedDyn.phase_strategy_enabled ?? defaultDyn.phase_strategy_enabled,
      phase1_max_rentals: savedDyn.phase1_max_rentals ?? defaultDyn.phase1_max_rentals,
      phase2_max_rentals: savedDyn.phase2_max_rentals ?? defaultDyn.phase2_max_rentals,
      season_by_month: savedDyn.season_by_month ?? defaultDyn.season_by_month,
      // Legacy `special_dates` may still exist in persisted configs — read it
      // via an index lookup so TypeScript doesn't complain, and let the
      // migration helper fold it into the new `special_periods` array.
      special_periods: migrateSpecialPeriods(
        savedDyn.special_periods,
        (savedDyn as Record<string, unknown>).special_dates,
      ) ?? defaultDyn.special_periods,
      vehicle_revenue_targets: migrateVehicleRevenueTargets(savedDyn.vehicle_revenue_targets) ?? defaultDyn.vehicle_revenue_targets,
      occupancy_targets: savedDyn.occupancy_targets ?? defaultDyn.occupancy_targets,
    },
  }
}

export { CONTRATTO_VOCI, CONTRATTO_DEFAULT } from '../../../utils/contrattoModifiche'
export type { ContrattoAzione } from '../../../utils/contrattoModifiche'

// ── Contratto & Modifiche ────────────────────────────────────────────────────
// 2026-08-20 (richiesta direzione): finora QUALSIASI modifica a una prenotazione
// gia' firmata riconduceva il contratto (firma originale ristampata sulle nuove
// condizioni, nessuna nuova firma). Comodo per uno spostamento d'orario, ma
// sbagliato quando cambia la VETTURA: il cliente si ritroverebbe firmatario di
// un contratto per un mezzo che non ha mai accettato.
// Qui si decide voce per voce: RIFIRMA (parte un nuovo link di firma) oppure
// RICONDOTTO (si rimanda il contratto gia' firmato, aggiornato).
// 2026-08-21 (richiesta direzione): sette voci in piu' — estensione, garanti,
// assicurazioni, cauzione, servizi extra, km, metodo di pagamento. I default
// seguono lo stesso principio delle prime cinque: si RIFIRMA quando cambia CHI
// firma o COSA ha accettato in termini di responsabilita' (veicolo, guidatore,
// garanti, copertura assicurativa); si RICONDUCE quando cambiano importi,
// date o condizioni gia' coperte dalla clausola di riconduzione.
function ContrattoModificheSection({ regole, setRegole, locatore, setLocatore, firma, setFirma, invioContratto, setInvioContratto, businessId, readOnly }: {
  businessId: BusinessId
  readOnly: boolean
  regole: Record<string, ContrattoAzione>
  setRegole: (r: Record<string, ContrattoAzione>) => void
  locatore: Required<LocatoreConfig>
  setLocatore: (l: Required<LocatoreConfig>) => void
  firma: FirmaConfig
  setFirma: (f: FirmaConfig) => void
  invioContratto: InvioContrattoConfig
  setInvioContratto: (c: InvioContrattoConfig) => void
}) {
  const [logoInCaricamento, setLogoInCaricamento] = useState(false)

  /**
   * Carica il logo nel bucket `templates`, accanto al modello del contratto,
   * e salva l'indirizzo pubblico. Nome fisso: il file nuovo sostituisce il
   * vecchio, cosi' non si accumulano loghi orfani. Il `?v=` in coda serve a
   * far vedere subito il logo nuovo invece di quello in cache.
   */
  async function caricaLogo(file: File) {
    if (!file.type.includes('png')) {
      toast.error('Il logo deve essere un PNG')
      return
    }
    if (file.size > 2 * 1024 * 1024) {
      toast.error('Logo troppo grande: massimo 2 MB')
      return
    }
    setLogoInCaricamento(true)
    try {
      // 26/09/2026 — percorso passato da percorsoStorage: un nome con accenti o spazi
      // faceva rifiutare il file allo storage (incidente firma "Huracán").
      const nome = percorsoStorage('logo_contratto.png')
      const { error } = await supabase.storage
        .from('templates')
        .upload(nome, file, { contentType: 'image/png', upsert: true, cacheControl: '0' })
      if (error) throw error
      const pubblico = supabase.storage.from('templates').getPublicUrl(nome).data.publicUrl
      setLocatore({ ...locatore, logo_url: `${pubblico}?v=${Date.now()}` })
      toast.success('Logo caricato — ricordati di salvare')
    } catch (e) {
      toast.error('Caricamento fallito: ' + (e instanceof Error ? e.message : String(e)))
    } finally {
      setLogoInCaricamento(false)
    }
  }

  const campoLoc = (k: keyof LocatoreConfig, etichetta: string, segnaposto?: string) => (
    <label className="block">
      <span className="block text-[11px] font-medium uppercase tracking-wide text-theme-text-muted mb-1">{etichetta}</span>
      <input
        type="text"
        value={locatore[k] ?? ''}
        placeholder={segnaposto || LOCATORE_DEFAULT[k]}
        onChange={(e) => setLocatore({ ...locatore, [k]: e.target.value })}
        className="w-full bg-theme-bg-secondary border border-theme-border rounded-lg px-3 py-2 text-[13px] text-theme-text-primary placeholder:text-theme-text-muted focus:outline-none focus:ring-2 focus:ring-[#007aff]/40"
      />
    </label>
  )
  const scelta = (attivo: boolean, titolo: string, testo: string, onClick: () => void) => (
    <button
      type="button"
      onClick={onClick}
      className={`text-left rounded-lg border px-3 py-2.5 transition-colors ${attivo ? 'border-[#007aff] bg-[#007aff]/10' : 'border-theme-border bg-theme-bg-secondary hover:bg-theme-bg-tertiary'}`}
    >
      <span className="block text-[13px] font-semibold text-theme-text-primary">{titolo}</span>
      <span className="block text-[12px] text-theme-text-muted mt-0.5">{testo}</span>
    </button>
  )
  return (
    <div className="space-y-4">
      {/* 15/12/2026 (direzione): il modello del contratto si carica qui, non
          piu' dalla tab Contratti. Il Lavaggio non ha un contratto suo. */}
      {businessId !== 'lavaggio' && (
        <div className="rounded-xl border border-theme-border bg-theme-bg-primary p-4 space-y-3">
          <div>
            <h3 className="text-lg font-semibold text-theme-text-primary">Contratto di noleggio</h3>
            <p className="text-sm text-theme-text-muted mt-1">
              Il modello PDF di tutti i contratti di {BUSINESSES.find(b => b.id === businessId)?.label || 'questo business'}. La nuova versione vale subito, senza Salva.
            </p>
          </div>
          <ModelloContratto titolo="Modello del contratto" nota="PDF con i campi da compilare."
            file={fileContrattoNoleggio(businessId)} controlla={erroreModelloNoleggio} readOnly={readOnly} />
        </div>
      )}
      {/* ── Firma del contratto ────────────────────────────────────────
          Come firma il cliente sulla pagina DR7 Trust che riceve via link:
          con il codice OTP o con il solo pulsante. DR7 Trust rilegge questa
          scelta anche al momento della firma, quindi vale subito. */}
      <div className="rounded-xl border border-theme-border bg-theme-bg-primary p-4 space-y-4">
        <div>
          <h3 className="text-lg font-semibold text-theme-text-primary">Firma del contratto</h3>
          <p className="text-sm text-theme-text-muted mt-1">
            Come il cliente firma il contratto sulla pagina <strong>DR7 Trust</strong>. Vale anche per i link gia'
            inviati e non ancora firmati.
          </p>
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
          {scelta(firma.otp_attivo, 'Con codice OTP', 'Il cliente riceve un codice a 6 cifre e firma inserendolo.',
            () => setFirma({ ...firma, otp_attivo: true }))}
          {scelta(!firma.otp_attivo, 'Senza OTP', 'Il cliente firma premendo il pulsante "Firma il Contratto".',
            () => setFirma({ ...firma, otp_attivo: false }))}
        </div>
        {firma.otp_attivo && (
          <div>
            <span className="block text-[11px] font-medium uppercase tracking-wide text-theme-text-muted mb-1">Invio del codice OTP</span>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              {scelta(firma.otp_canale === 'whatsapp', 'WhatsApp', 'Il codice parte sul numero del cliente.',
                () => setFirma({ ...firma, otp_canale: 'whatsapp' }))}
              {scelta(firma.otp_canale === 'email', 'Email', "Il codice parte all'email del cliente.",
                () => setFirma({ ...firma, otp_canale: 'email' }))}
            </div>
            <p className="text-[12px] text-theme-text-muted mt-2">
              Se il cliente non ha {firma.otp_canale === 'whatsapp' ? 'un numero di telefono' : "un'email"} o l'invio
              non parte, il codice viene mandato {firma.otp_canale === 'whatsapp' ? 'via email' : 'via WhatsApp'} per non
              bloccare la firma.
            </p>
          </div>
        )}
        <div>
          <span className="block text-[11px] font-medium uppercase tracking-wide text-theme-text-muted mb-1">Posizione del dispositivo (GPS)</span>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
            {scelta(!firma.gps_obbligatorio, 'Facoltativa', 'Viene chiesta al cliente; se la rifiuta firma lo stesso e l\'audit trail lo registra.',
              () => setFirma({ ...firma, gps_obbligatorio: false }))}
            {scelta(firma.gps_obbligatorio, 'Obbligatoria', 'Senza posizione autorizzata il cliente non puo\' firmare.',
              () => setFirma({ ...firma, gps_obbligatorio: true }))}
          </div>
        </div>
      </div>

      {/* ── Invio contratto (15/10/2026) ───────────────────────────────
          Quando parte il link di firma rispetto al ritiro e per quanto resta
          valido. Lo applica signature-init sugli invii automatici; i
          programmati li manda contratti-programmati-cron. */}
      <div className="rounded-xl border border-theme-border bg-theme-bg-primary p-4 space-y-4">
        <div>
          <h3 className="text-lg font-semibold text-theme-text-primary">Invio contratto</h3>
          <p className="text-sm text-theme-text-muted mt-1">
            Quando il cliente riceve su WhatsApp il link per firmare, rispetto all&apos;orario del ritiro. Vale per gli
            invii automatici (salvataggio, pagamento, sito). <strong>Rinvia contratto</strong> e gli invii dalla tab
            Contratti partono sempre subito.
          </p>
        </div>
        <div>
          <span className="block text-[11px] font-medium uppercase tracking-wide text-theme-text-muted mb-1">Quando inviarlo</span>
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
            {OPZIONI_QUANDO.map(o => (
              <button
                key={o.value}
                type="button"
                onClick={() => setInvioContratto({ ...invioContratto, quando: o.value })}
                className={`text-left rounded-lg border px-3 py-2 text-[13px] font-semibold transition-colors ${invioContratto.quando === o.value ? 'border-[#007aff] bg-[#007aff]/10 text-theme-text-primary' : 'border-theme-border bg-theme-bg-secondary text-theme-text-secondary hover:bg-theme-bg-tertiary'}`}
              >
                {o.label}
              </button>
            ))}
          </div>
          <p className="text-[12px] text-theme-text-muted mt-2">
            Se la prenotazione arriva quando l&apos;orario scelto e&apos; gia&apos; passato, il link parte subito.
          </p>
        </div>
        <div>
          <span className="block text-[11px] font-medium uppercase tracking-wide text-theme-text-muted mb-1">Validita&apos; del link</span>
          <div className="grid grid-cols-2 sm:grid-cols-5 gap-2">
            {OPZIONI_VALIDITA.map(o => (
              <button
                key={o.value}
                type="button"
                onClick={() => setInvioContratto({ ...invioContratto, validita_ore: o.value })}
                className={`text-left rounded-lg border px-3 py-2 text-[13px] font-semibold transition-colors ${invioContratto.validita_ore === o.value ? 'border-[#007aff] bg-[#007aff]/10 text-theme-text-primary' : 'border-theme-border bg-theme-bg-secondary text-theme-text-secondary hover:bg-theme-bg-tertiary'}`}
              >
                {o.label}
              </button>
            ))}
          </div>
          <p className="text-[12px] text-theme-text-muted mt-2">
            Ore contate dall&apos;invio. &quot;Fino all&apos;orario del ritiro&quot; lascia comunque almeno 2 ore per firmare.
          </p>
        </div>
      </div>

      {/* ── Dati del locatore ──────────────────────────────────────────
          Quello che il contratto stampa di DR7: la sezione DATI LOCATORE in
          testa alla seconda pagina e il logo nel riquadro della prima. Prima
          erano disegnati dentro il PDF, quindi cambiarli voleva dire rifare il
          modello. */}
      <div className="rounded-xl border border-theme-border bg-theme-bg-primary p-4 space-y-4">
        <div>
          <h3 className="text-lg font-semibold text-theme-text-primary">Dati del locatore</h3>
          <p className="text-sm text-theme-text-muted mt-1">
            I dati di <strong>DR7</strong>: la sezione <strong>LOCATORE</strong> della seconda pagina del contratto e
            il logo in testa alla prima si compilano da soli a ogni stampa con quello che scrivi qui. Lasciando un
            campo vuoto vale il valore predefinito mostrato in grigio.
          </p>
          <p className="text-sm text-theme-text-muted mt-1">
            Non sono i <strong>DATI AZIENDALI</strong> della prima pagina: quelli sono dell'azienda che noleggia e
            arrivano dalla sua scheda cliente, una prenotazione per volta.
          </p>
        </div>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          {campoLoc('ragione_sociale', 'Ragione sociale')}
          {campoLoc('email', 'E-mail aziendale')}
          {campoLoc('sede_legale', 'Sede legale')}
          {campoLoc('telefono', 'Telefono')}
          {campoLoc('partita_iva', 'Codice fiscale / partita IVA')}
        </div>

        {/* Il logo si carica, non si scrive: un indirizzo da incollare era una
            trappola (basta un file spostato e il contratto esce senza logo). */}
        <div className="rounded-lg border border-theme-border bg-theme-bg-secondary p-3 flex flex-wrap items-center gap-4">
          <div className="flex items-center gap-3">
            <span className="text-[11px] uppercase tracking-wide text-theme-text-muted">Logo del contratto</span>
            <img
              src={locatore.logo_url || LOCATORE_DEFAULT.logo_url}
              alt="Logo del contratto"
              className="h-12 w-auto object-contain bg-black/80 rounded px-2 py-1"
              onError={(e) => { (e.currentTarget as HTMLImageElement).style.opacity = '0.25' }}
            />
          </div>
          <label className={`px-3 py-2 rounded-lg text-[12px] font-semibold cursor-pointer transition-colors ${logoInCaricamento ? 'bg-theme-bg-tertiary text-theme-text-muted' : 'bg-[#007aff] text-white hover:bg-[#0069d9]'}`}>
            {logoInCaricamento ? 'Caricamento...' : 'Carica logo'}
            <input
              type="file"
              accept="image/png"
              className="hidden"
              disabled={logoInCaricamento}
              onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) caricaLogo(f) }}
            />
          </label>
          {locatore.logo_url && locatore.logo_url !== LOCATORE_DEFAULT.logo_url && (
            <button
              type="button"
              onClick={() => setLocatore({ ...locatore, logo_url: '' })}
              className="text-[12px] text-theme-text-secondary hover:text-theme-text-primary underline"
            >
              Torna al logo predefinito
            </button>
          )}
          <span className="text-[11px] text-theme-text-muted">
            PNG, sfondo trasparente. Entra nel riquadro in testa alla prima pagina rispettandone le proporzioni.
          </span>
        </div>
      </div>

      <div>
        <h3 className="text-lg font-semibold text-theme-text-primary">Contratto & Modifiche</h3>
        <p className="text-sm text-theme-text-muted mt-1">
          Quando si modifica una prenotazione <strong>gia&apos; firmata</strong>, per ogni voce si decide
          cosa succede al contratto. <strong>Rifirma</strong>: al cliente arriva un nuovo link e deve
          firmare di nuovo. <strong>Ricondotto</strong>: il contratto aggiornato gli viene rimandato
          gia&apos; firmato, senza chiedergli niente.
        </p>
      </div>

      <div className="rounded-xl border border-amber-500/30 bg-amber-500/5 px-4 py-3 text-[12px] text-theme-text-secondary">
        Se una modifica tocca <strong>piu&apos;</strong> voci, basta che UNA sia impostata su Rifirma
        perche&apos; il contratto vada rifirmato. La regola piu&apos; severa vince.
      </div>

      <div className="space-y-2">
        {VOCI.map(v => {
          const val = regole[v.key] || VOCI_DEFAULT[v.key] || 'ricondotto'
          return (
            <div key={v.key} className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-theme-border bg-theme-bg-primary px-4 py-3">
              <div className="min-w-0">
                <div className="text-[13px] font-semibold text-theme-text-primary">{v.label}</div>
                <div className="text-[11px] text-theme-text-muted mt-0.5">{v.hint}</div>
              </div>
              <div className="flex items-center gap-1 shrink-0">
                {(['rifirma', 'ricondotto'] as ContrattoAzione[]).map(opt => (
                  <button
                    key={opt}
                    type="button"
                    onClick={() => setRegole({ ...regole, [v.key]: opt })}
                    className={`px-3 py-1.5 rounded-lg text-[12px] font-semibold transition-colors ${
                      val === opt
                        ? (opt === 'rifirma' ? 'bg-rose-600 text-white' : 'bg-emerald-600 text-white')
                        : 'bg-theme-bg-tertiary text-theme-text-secondary hover:text-theme-text-primary'
                    }`}
                  >
                    {opt === 'rifirma' ? 'Rifirma' : 'Ricondotto'}
                  </button>
                ))}
              </div>
            </div>
          )
        })}
      </div>
    </div>
  )
}

export default function CentralinaProTab() {
  // Modalita' "View Cauzioni Readonly" per collaboratori esterni che devono
  // SOLO visualizzare le cauzioni di Supercar / Hypercar / Exotic Cars.
  // Triggerata dal permesso 'view-cauzioni-readonly' nelle permissions[]
  // dell'admin. Letto direttamente da permissions (no bypass) cosi'
  // anche direzione/developer puo' essere messa in modalita' view se serve.
  const { permissions: _cpPerms } = useAdminRole()
  const isCauzioniViewOnly = Array.isArray(_cpPerms) && _cpPerms.includes('view-cauzioni-readonly')
  // Le 3 categorie che il collaboratore puo' vedere. Matching su LABEL
  // (case-insensitive) per essere robusti: gli id in centralina_pro_config
  // possono essere quelli nuovi (exotic_cars/hypercar/supercar dopo Path B)
  // o quelli legacy (supercars/urban/aziendali pre-migrazione). La label
  // resta "Exotic Cars" / "Hypercar" / "Supercar" in entrambi i casi.
  const CAUZIONI_VIEW_ALLOWED_LABELS = useMemo(() => new Set([
    'exotic cars', 'hypercar', 'supercar',
  ]), [])

  const [section, setSection] = useState<SectionId>(isCauzioniViewOnly ? 'p4' : 'categorie-fascia')
  // Allarmi: lavoro di oggi (aperti) oppure catalogo (configurazione).
  const [vistaAllarmi, setVistaAllarmi] = useState<VistaAllarmi>('aperti')

  // Naviga a una sezione specifica su richiesta (es. dal Catalogo Terra dopo
  // aver aggiunto un veicolo: "vai al Prezzo Dinamico per impostare la tariffa").
  useEffect(() => {
    const handler = (e: Event) => {
      const detail = (e as CustomEvent).detail as { section?: string } | undefined
      if (detail?.section) setSection(detail.section as SectionId)
    }
    window.addEventListener('centralina:goto-section', handler)
    return () => window.removeEventListener('centralina:goto-section', handler)
  }, [])

  // Permissions load async via useAdminRole. Al primo render isCauzioniViewOnly
  // e' false (permissions vuote) e section parte a 'categorie-fascia'. Quando
  // le permissions caricano e diventa true (caso collaboratore), forziamo
  // section='p4' qui — altrimenti l'utente resta bloccato su Categorie & Fascia
  // anche se la nav a sinistra mostra solo Cauzioni.
  useEffect(() => {
    if (isCauzioniViewOnly && section !== 'p4') {
      setSection('p4')
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isCauzioniViewOnly])

  // Hydrate from localStorage (sync, before first render of children)
  const persisted = useMemo(() => loadPersisted(), [])

  const initialCategories = pick(persisted, 'categories', INITIAL_CATEGORIES)
  const initialFasce = pick(persisted, 'fasce', INITIAL_FASCE)
  const initialInsurance = pick(persisted, 'insurance', INITIAL_INSURANCE)
  const initialKm = pick(persisted, 'km', INITIAL_KM)
  const initialDeposits = migrateDeposits(pick(persisted, 'deposits', INITIAL_DEPOSITS))
  const initialServizi = pick(persisted, 'servizi', INITIAL_SERVIZI)
  const initialPrezzoDinamico = mergePrezzoDinamico(pick(persisted, 'prezzoDinamico', INITIAL_PREZZO_DINAMICO))
  const initialPreventivi = pick(persisted, 'preventivi', INITIAL_PREVENTIVI)
  const initialPenali = migratePenali(pick(persisted, 'penali', INITIAL_PENALI))
  const initialDanni = migrateDanni(pick(persisted, 'danni', INITIAL_DANNI))
  const initialFiscal = pick(persisted, 'fiscal', INITIAL_FISCAL)
  const initialDr7Club = pick(persisted, 'dr7_club', INITIAL_DR7_CLUB)
  const initialAutomations = pick(persisted, 'automations', INITIAL_AUTOMATIONS)
  const initialMarketing = pick(persisted, 'marketing', INITIAL_MARKETING)
  const initialLavaggioHours = pick(persisted, 'lavaggio_hours', INITIAL_LAVAGGIO_HOURS)
  const initialNoleggioHours = pick(persisted, 'noleggio_hours', INITIAL_NOLEGGIO_HOURS)

  // Current (working) state
  const [categories, setCategories] = useState<Category[]>(initialCategories)
  const [fasce, setFasce] = useState<Fascia[]>(initialFasce)
  const [insurance, setInsurance] = useState<InsuranceCategoryConfig[]>(initialInsurance)
  const [km, setKm] = useState<KmConfig[]>(initialKm)
  const [deposits, setDeposits] = useState<DepositsConfig>(initialDeposits)
  // Regole "cosa fa una modifica al contratto gia' firmato" — vedi CONTRATTO_VOCI.
  const [contrattoRegole, setContrattoRegole] = useState<Record<string, ContrattoAzione>>(VOCI_DEFAULT)
  const [locatore, setLocatore] = useState<Required<LocatoreConfig>>(LOCATORE_DEFAULT)
  const [savedLocatore, setSavedLocatore] = useState<Required<LocatoreConfig>>(LOCATORE_DEFAULT)
  const [firma, setFirma] = useState<FirmaConfig>(FIRMA_DEFAULT)
  const [savedFirma, setSavedFirma] = useState<FirmaConfig>(FIRMA_DEFAULT)
  const [invioContratto, setInvioContratto] = useState<InvioContrattoConfig>(INVIO_CONTRATTO_DEFAULT)
  const [savedInvioContratto, setSavedInvioContratto] = useState<InvioContrattoConfig>(INVIO_CONTRATTO_DEFAULT)
  // 26/08/2026: senza la copia "salvata", questa sezione restava fuori da
  // TUTTO il meccanismo delle modifiche: la barra diceva "0 modifiche da
  // salvare" anche dopo aver scelto Rifirma/Ricondotto, Annulla non la
  // riportava indietro e cambiando business le scelte sparivano senza avviso.
  const [savedContrattoRegole, setSavedContrattoRegole] = useState<Record<string, ContrattoAzione>>(VOCI_DEFAULT)
  const [servizi, setServizi] = useState<ServiziConfig>(initialServizi)
  const [prezzoDinamico, setPrezzoDinamico] = useState<PrezzoDinamicoConfig>(initialPrezzoDinamico)
  const [preventivi, setPreventivi] = useState<PreventiviConfig>(initialPreventivi)
  const [penali, setPenali] = useState<PenaliConfig>(initialPenali)
  const [danni, setDanni] = useState<DanniConfig>(initialDanni)
  const [fiscal, setFiscal] = useState<FiscalConfig>(initialFiscal)
  const [dr7Club, setDr7Club] = useState<DR7ClubConfig>(initialDr7Club)
  const [automations, setAutomations] = useState<AutomationsConfig>(initialAutomations)
  const [marketing, setMarketing] = useState<MarketingConfig>(initialMarketing)
  const [lavaggioHours, setLavaggioHours] = useState<LavaggioHoursConfig>(initialLavaggioHours)
  const [noleggioHours, setNoleggioHours] = useState<NoleggioHoursConfig>(initialNoleggioHours)
  const [sezioniOff, setSezioniOff] = useState<string[]>(pick(persisted, 'sezioni_off', []))

  // Saved (committed) snapshot — what was last persisted
  const [savedCategories, setSavedCategories] = useState<Category[]>(initialCategories)
  const [savedFasce, setSavedFasce] = useState<Fascia[]>(initialFasce)
  const [savedInsurance, setSavedInsurance] = useState<InsuranceCategoryConfig[]>(initialInsurance)
  const [savedKm, setSavedKm] = useState<KmConfig[]>(initialKm)
  const [savedDeposits, setSavedDeposits] = useState<DepositsConfig>(initialDeposits)
  const [savedServizi, setSavedServizi] = useState<ServiziConfig>(initialServizi)
  const [savedPrezzoDinamico, setSavedPrezzoDinamico] = useState<PrezzoDinamicoConfig>(initialPrezzoDinamico)
  const [savedPreventivi, setSavedPreventivi] = useState<PreventiviConfig>(initialPreventivi)
  const [savedPenali, setSavedPenali] = useState<PenaliConfig>(initialPenali)
  const [savedDanni, setSavedDanni] = useState<DanniConfig>(initialDanni)
  const [savedFiscal, setSavedFiscal] = useState<FiscalConfig>(initialFiscal)
  const [savedDr7Club, setSavedDr7Club] = useState<DR7ClubConfig>(initialDr7Club)
  const [savedAutomations, setSavedAutomations] = useState<AutomationsConfig>(initialAutomations)
  const [savedMarketing, setSavedMarketing] = useState<MarketingConfig>(initialMarketing)
  const [savedLavaggioHours, setSavedLavaggioHours] = useState<LavaggioHoursConfig>(initialLavaggioHours)
  const [savedNoleggioHours, setSavedNoleggioHours] = useState<NoleggioHoursConfig>(initialNoleggioHours)
  const [savedSezioniOff, setSavedSezioniOff] = useState<string[]>(pick(persisted, 'sezioni_off', []))

  const [justSaved, setJustSaved] = useState(false)
  // Business attivo (sub-tab). Terra='main' (invariato). Cambiare business salva
  // il corrente e carica/semina l'altro. Vedi switchBusiness.
  const [businessId, setBusinessId] = useState<BusinessId>('terra')
  // Allarmi: l'audio si abilita con un gesto dell'utente, quindi il pulsante
  // vive qui dentro insieme all'elenco.
  const { alarmState, enableAudio } = useVehicleAlarm()
  const [switchingBusiness, setSwitchingBusiness] = useState(false)

  // Applica uno snapshot remoto agli state hook (usato al mount e al cambio
  // business).
  //
  // 2026-08-25 (direzione: "Terra e' Terra, Mare e' Mare"): quando una chiave
  // MANCA nella riga del business, lo state NON puo' restare com'e'. Prima
  // restava, quindi passando da Terra a Mare la sezione non ancora configurata
  // sul Mare continuava a mostrare i valori di Terra — e il Salva successivo li
  // scriveva davvero sulla riga del Mare, propagando la config di Terra senza
  // che nessuno l'avesse chiesto. Ora una chiave assente torna al DEFAULT di
  // fabbrica: quello che vedi su un business e' solo cio' che quel business ha.
  function applyRemoteSnapshot(remote: PersistedSnapshot) {
    { const v = remote.categories || INITIAL_CATEGORIES; setCategories(v); setSavedCategories(v) }
    { const v = remote.fasce || INITIAL_FASCE; setFasce(v); setSavedFasce(v) }
    { const v = remote.insurance || INITIAL_INSURANCE; setInsurance(v); setSavedInsurance(v) }
    { const v = remote.km || INITIAL_KM; setKm(v); setSavedKm(v) }
    {
      const migrated = migrateDeposits(remote.deposits || INITIAL_DEPOSITS)
      const healed: DepositsConfig = {}
      for (const [catId, byFascia] of Object.entries(migrated)) {
        healed[catId] = canonicalizeDepositIds(byFascia as DepositsByFascia)
      }
      setDeposits(healed); setSavedDeposits(healed)
    }
    { const v = remote.servizi || INITIAL_SERVIZI; setServizi(v); setSavedServizi(v) }
    {
      const merged = mergePrezzoDinamico(remote.prezzoDinamico || INITIAL_PREZZO_DINAMICO)
      setPrezzoDinamico(merged); setSavedPrezzoDinamico(merged)
    }
    { const v = remote.preventivi || INITIAL_PREVENTIVI; setPreventivi(v); setSavedPreventivi(v) }
    { const m = migratePenali(remote.penali ?? INITIAL_PENALI); setPenali(m); setSavedPenali(m) }
    { const m = migrateDanni(remote.danni ?? INITIAL_DANNI); setDanni(m); setSavedDanni(m) }
    { const v = remote.fiscal ?? INITIAL_FISCAL; setFiscal(v); setSavedFiscal(v) }
    { const v = remote.dr7_club ?? INITIAL_DR7_CLUB; setDr7Club(v); setSavedDr7Club(v) }
    { const v = remote.automations ?? INITIAL_AUTOMATIONS; setAutomations(v); setSavedAutomations(v) }
    { const v = remote.marketing ?? INITIAL_MARKETING; setMarketing(v); setSavedMarketing(v) }
    { const v = remote.lavaggio_hours ?? INITIAL_LAVAGGIO_HOURS; setLavaggioHours(v); setSavedLavaggioHours(v) }
    { const v = remote.noleggio_hours ?? INITIAL_NOLEGGIO_HOURS; setNoleggioHours(v); setSavedNoleggioHours(v) }
    { const so = Array.isArray(remote.sezioni_off) ? remote.sezioni_off : []; setSezioniOff(so); setSavedSezioniOff(so) }
    { const cm = (remote.contratto_modifica && typeof remote.contratto_modifica === 'object') ? remote.contratto_modifica as Record<string, ContrattoAzione> : null
      const v = { ...VOCI_DEFAULT, ...(cm || {}) }; setContrattoRegole(v); setSavedContrattoRegole(v) }
    { const l = (remote.locatore && typeof remote.locatore === 'object') ? remote.locatore : {}
      const v = { ...LOCATORE_DEFAULT, ...l }; setLocatore(v); setSavedLocatore(v) }
    { const f = (remote.firma && typeof remote.firma === 'object') ? remote.firma : {}
      const v = { ...FIRMA_DEFAULT, ...f }; setFirma(v); setSavedFirma(v) }
    { const v = normalizzaInvioContratto(remote.invio_contratto); setInvioContratto(v); setSavedInvioContratto(v) }
  }

  // (buildSnapshot e' stato rimosso il 2026-08-25: serviva SOLO a copiare Terra
  // sul business appena aperto. Il salvataggio costruisce il suo snapshot da
  // solo, con le cauzioni ripulite — vedi savePersisted piu' sotto.)

  // Cambio business: salva il corrente sulla sua riga, poi carica il nuovo.
  //
  // 2026-08-25 (direzione): "LES BUSINESS DOIVENT ETRE INDEPENDANTS". Fino a
  // oggi la PRIMA apertura di Mare / Aria / Soggiorni / Lavaggio copiava tutta
  // la config di Terra sulla riga del business: categorie auto sulle barche,
  // prezzi, penali, danni e cauzioni del noleggio auto sugli elicotteri. Ogni
  // business nasceva come un clone di Terra e sembrava "gia' configurato".
  // Adesso un business mai configurato parte PULITO: categorie vuote (le
  // proprie se le crea) e il resto ai valori di partenza, senza ereditare
  // niente da Terra. E non si scrive niente sulla riga finche' non si preme
  // Salva: aprire un business per guardarlo non lo configura.
  async function switchBusiness(newId: BusinessId) {
    if (newId === businessId || switchingBusiness) return
    // Non auto-committiamo: il salvataggio resta esplicito (tasto Salva). Se ci
    // sono modifiche non salvate, avvisa prima di cambiare (altrimenti si
    // perdono, ricaricando dal DB). Cosi' cambiare tab NON pubblica edit di
    // Terra sul sito senza volerlo.
    if (changes.length > 0 && !window.confirm(`Hai ${changes.length} modifiche non salvate su ${BUSINESSES.find(b => b.id === businessId)?.label}. Cambiando business le perdi. Continuare?`)) {
      return
    }
    setSwitchingBusiness(true)
    try {
      // carica il nuovo business
      const targetRow = businessRow(newId)
      let remote = await loadPersistedFromSupabase(targetRow)
      if (!remote) remote = snapshotVuoto(newId)
      setBusinessId(newId)
      applyRemoteSnapshot(remote)
      setJustSaved(false)
    } finally {
      setSwitchingBusiness(false)
    }
  }

  // ─── HYDRATE FROM SUPABASE + ONE-TIME LOCALSTORAGE MIGRATION ───
  // On first mount: fetch Pro config from Supabase (business Terra = 'main').
  useEffect(() => {
    let cancelled = false
    ;(async () => {
      const remote = await loadPersistedFromSupabase('main')
      if (cancelled) return
      if (remote) {
        applyRemoteSnapshot(remote)
        try { localStorage.setItem(STORAGE_KEY, JSON.stringify(remote)) } catch { /* ignore */ }
      } else {
        // null arriva anche da una lettura FALLITA: si semina solo se la riga
        // manca davvero (09/10/2026, vedi savePersisted).
        const { data: riga, error: erroreRiga } = await supabase
          .from('centralina_pro_config').select('id').eq('id', 'main').maybeSingle()
        if (cancelled || erroreRiga || riga) return
        // Supabase is empty — seed with initial/localStorage values
        const seed: PersistedSnapshot = persisted || { categories, fasce, insurance, km, deposits, servizi, prezzoDinamico, preventivi, penali, danni, fiscal, dr7_club: dr7Club, automations, marketing, lavaggio_hours: lavaggioHours, noleggio_hours: noleggioHours }
        savePersisted(seed)
        console.log('[CentralinaPro] Seeded Pro config to Supabase')
      }
    })()
    return () => { cancelled = true }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // ─── SYNC EFFECTS ───
  // When categories change, ensure dependent configs have entries.
  // Adding a new category in "Categorie & Fascia" automatically creates an
  // empty (editable) entry in: insurance, km, tariffe, deposits, penali, danni.
  // Removing a category drops the entry.
  // NOTE: base_prices/min_prices/max_prices are NOT synced here — they're keyed by vehicle.id (from Supabase),
  // not category.id. Syncing them with category ids would wipe all per-vehicle prices on every mount.
  useEffect(() => {
    setInsurance((prev) => syncByCategory(prev, categories, blankInsurance))
    setKm((prev) => syncByCategory(prev, categories, blankKm))
    setPrezzoDinamico((pd) => ({
      ...pd,
      tariffe: syncByCategory(pd.tariffe, categories, blankTariffa),
    }))
    // Deposits is keyed by category → fascia → scope. Build empty fascia map
    // for any new category and drop entries for removed categories.
    setDeposits((prev) => {
      const next: DepositsConfig = {}
      for (const c of categories) {
        next[c.id] = prev[c.id] || {}
      }
      return next
    })
    // Penali and Danni are arrays per category.
    setPenali((prev) => {
      const next: PenaliConfig = {}
      for (const c of categories) {
        next[c.id] = prev[c.id] || []
      }
      return next
    })
    setDanni((prev) => {
      const next: DanniConfig = {}
      for (const c of categories) {
        next[c.id] = prev[c.id] || []
      }
      return next
    })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [categories])

  // When fasce change, ensure insurance.byFascia, deposits, second_driver have entries
  useEffect(() => {
    const fasciaIds = fasce.map((f) => f.id)
    setInsurance((prev) =>
      prev.map((cat) => ({
        ...cat,
        byFascia: syncRecord(cat.byFascia, fasciaIds, [] as InsuranceOption[]),
      }))
    )
    // Deposits is now category → fascia → scope. Sync each category map
    // using the LIVE categories list (so newly-added categories also get
    // a populated fascia structure).
    setDeposits((prev) => {
      const next: DepositsConfig = {}
      for (const cat of categories) {
        const cur = prev[cat.id] || {}
        next[cat.id] = syncRecord(cur, fasciaIds, { residente: [], non_residente: [] } as DepositFasciaConfig)
      }
      return next
    })
    setServizi((prev) => ({
      ...prev,
      second_driver: syncRecord(prev.second_driver, fasciaIds, '' as number | ''),
      // clear orphan tier_only / tier_restriction references
      experience: prev.experience.map((s) =>
        s.tier_only && !fasciaIds.includes(s.tier_only) ? { ...s, tier_only: '' } : s
      ),
      dr7_flex: {
        ...prev.dr7_flex,
        tier_restriction:
          prev.dr7_flex.tier_restriction && !fasciaIds.includes(prev.dr7_flex.tier_restriction)
            ? ''
            : prev.dr7_flex.tier_restriction,
      },
    }))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fasce])

  const changes = useMemo(
    () => {
      const out = computeChanges(
        { categories, fasce, insurance, km, deposits, servizi, prezzoDinamico, preventivi, penali, danni, fiscal, dr7_club: dr7Club, automations, marketing, lavaggio_hours: lavaggioHours, noleggio_hours: noleggioHours },
        {
          categories: savedCategories,
          fasce: savedFasce,
          insurance: savedInsurance,
          km: savedKm,
          deposits: savedDeposits,
          servizi: savedServizi,
          prezzoDinamico: savedPrezzoDinamico,
          preventivi: savedPreventivi,
          penali: savedPenali,
          danni: savedDanni,
          fiscal: savedFiscal,
          dr7_club: savedDr7Club,
          automations: savedAutomations,
          marketing: savedMarketing,
          lavaggio_hours: savedLavaggioHours,
          noleggio_hours: savedNoleggioHours,
        }
      )
      if (JSON.stringify([...sezioniOff].sort()) !== JSON.stringify([...savedSezioniOff].sort())) {
        out.push('Sezioni attive del business aggiornate')
      }
      // Contratto & Modifiche: voce per voce, cosi' la barra dice DAVVERO cosa
      // si sta per salvare ("Cambio veicolo: Ricondotto -> Rifirma").
      {
        const etichetta = (a: ContrattoAzione) => a === 'rifirma' ? 'Rifirma' : 'Ricondotto'
        for (const v of VOCI) {
          const prima = savedContrattoRegole[v.key] || VOCI_DEFAULT[v.key] || 'ricondotto'
          const dopo = contrattoRegole[v.key] || VOCI_DEFAULT[v.key] || 'ricondotto'
          if (prima !== dopo) out.push(`Contratto & Modifiche / ${v.label}: ${etichetta(prima)} -> ${etichetta(dopo)}`)
        }
      }
      // Dati del locatore (DR7) stampati sul contratto.
      {
        const nomi: Record<keyof LocatoreConfig, string> = {
          ragione_sociale: 'Ragione sociale',
          partita_iva: 'Codice fiscale / partita IVA',
          sede_legale: 'Sede legale',
          telefono: 'Telefono',
          email: 'E-mail aziendale',
          logo_url: 'Logo',
        }
        for (const k of Object.keys(nomi) as (keyof LocatoreConfig)[]) {
          if ((locatore[k] || '') !== (savedLocatore[k] || '')) out.push(`Dati del locatore / ${nomi[k]} aggiornato`)
        }
      }
      if (firma.otp_attivo !== savedFirma.otp_attivo) {
        out.push(`Firma del contratto: ${firma.otp_attivo ? 'con codice OTP' : 'senza OTP (pulsante)'}`)
      }
      if (firma.otp_attivo && firma.otp_canale !== savedFirma.otp_canale) {
        out.push(`Firma del contratto: codice OTP via ${firma.otp_canale === 'email' ? 'email' : 'WhatsApp'}`)
      }
      if (!!firma.gps_obbligatorio !== !!savedFirma.gps_obbligatorio) {
        out.push(`Firma del contratto: posizione GPS ${firma.gps_obbligatorio ? 'obbligatoria' : 'facoltativa'}`)
      }
      if (invioContratto.quando !== savedInvioContratto.quando) {
        out.push(`Invio contratto: ${OPZIONI_QUANDO.find(o => o.value === invioContratto.quando)?.label || invioContratto.quando}`)
      }
      if (invioContratto.validita_ore !== savedInvioContratto.validita_ore) {
        out.push(`Invio contratto: link valido ${(OPZIONI_VALIDITA.find(o => o.value === invioContratto.validita_ore)?.label || '').toLowerCase()}`)
      }
      return out
    },
    [
      categories, fasce, insurance, km, deposits, servizi, prezzoDinamico, preventivi, penali, danni, fiscal, dr7Club, automations, marketing, lavaggioHours, noleggioHours,
      savedCategories, savedFasce, savedInsurance, savedKm, savedDeposits, savedServizi, savedPrezzoDinamico, savedPreventivi, savedPenali, savedDanni, savedFiscal, savedDr7Club, savedAutomations, savedMarketing, savedLavaggioHours, savedNoleggioHours,
      sezioniOff, savedSezioniOff,
      contrattoRegole, savedContrattoRegole,
      locatore, savedLocatore,
      firma, savedFirma,
      invioContratto, savedInvioContratto,
    ]
  )

  // Pannello Cauzioni > Scadenza/Avviso: scrive su cauzioni_config, non sulla
  // config di Centralina. Le sue modifiche entrano nella barra in basso e il
  // Salva della barra le salva (prima andavano perse, 22/11/2026).
  const cauzioneScadenzaRef = useRef<CauzioneScadenzaHandle>(null)
  const [cauzioneChanges, setCauzioneChanges] = useState<string[]>([])

  const submitLockRef = useRef(false)
  function handleSave() {
    // Solo il pannello Cauzioni e' cambiato: si salva solo quello (niente
    // riscrittura della config Centralina, che e' per business) e il verde
    // "Modifiche salvate" compare solo se il salvataggio e' riuscito.
    if (cauzioneChanges.length > 0 && changes.length === 0) {
      void cauzioneScadenzaRef.current?.save().then(ok => {
        if (!ok) return
        setJustSaved(true)
        setTimeout(() => setJustSaved(false), 2000)
      })
      return
    }
    if (cauzioneChanges.length > 0) {
      void cauzioneScadenzaRef.current?.save().then(ok => { if (!ok) setJustSaved(false) })
    }
    if (submitLockRef.current) return
    submitLockRef.current = true
    try {
    const changesSnapshot = changes.slice()
    // BUG FIX 2026-05-15: canonicalizza i deposits al save, cosi' "Cauzione
    // con auto" → vehicle_deposit, amount '' → 0, righe completamente vuote
    // vengono droppate. Senza questo passaggio, ID random uid restavano nel
    // DB e il sito non riconosceva le opzioni come canoniche.
    const cleanedDeposits: DepositsConfig = {}
    for (const [catId, byFascia] of Object.entries(deposits)) {
      cleanedDeposits[catId] = canonicalizeDepositIds(byFascia)
    }
    setSavedCategories(categories)
    setSavedFasce(fasce)
    setSavedInsurance(insurance)
    setSavedKm(km)
    setDeposits(cleanedDeposits)
    setSavedDeposits(cleanedDeposits)
    setSavedServizi(servizi)
    setSavedPrezzoDinamico(prezzoDinamico)
    setSavedPreventivi(preventivi)
    setSavedPenali(penali)
    setSavedDanni(danni)
    setSavedFiscal(fiscal)
    setSavedDr7Club(dr7Club)
    setSavedAutomations(automations)
    setSavedMarketing(marketing)
    setSavedLavaggioHours(lavaggioHours)
    setSavedNoleggioHours(noleggioHours)
    setSavedSezioniOff(sezioniOff)
    setSavedContrattoRegole(contrattoRegole)
    setSavedLocatore(locatore)
    setSavedFirma(firma)
    setSavedInvioContratto(invioContratto)
    savePersisted({ categories, fasce, insurance, km, deposits: cleanedDeposits, servizi, prezzoDinamico, preventivi, penali, danni, fiscal, dr7_club: dr7Club, automations, marketing, lavaggio_hours: lavaggioHours, noleggio_hours: noleggioHours, sezioni_off: sezioniOff, contratto_modifica: contrattoRegole, locatore, firma, invio_contratto: invioContratto }, businessRow(businessId))
    // Bust the payment-method cache so every dropdown across admin picks up
    // the new list on next mount, without page reload.
    invalidatePaymentMethodsCache()
    // Stessa ragione per i livelli DR7 Club: la scheda cliente li legge una
    // volta sola per sessione di pagina.
    invalidateClubTiersCache()
    // Bust the auto_invoice cache: il flag Fattura per ciascun metodo viene
    // letto dai flussi booking (CarWash + Reservations) prima di generare
    // la fattura. Senza questa invalidazione, modifiche fatte adesso non
    // hanno effetto fino al prossimo reload pagina.
    reloadAutoInvoiceConfig()
    setJustSaved(true)
    setTimeout(() => setJustSaved(false), 2000)

    logAdminAction('centralina_pro_updated', 'config', 'centralina_pro', {
      changes_count: changesSnapshot.length,
      changes: changesSnapshot.length > 0 ? changesSnapshot : ['(nessuna modifica rilevata)'],
    })
    } finally {
      submitLockRef.current = false
    }
  }

  function handleDiscard() {
    cauzioneScadenzaRef.current?.reload()
    setCategories(savedCategories)
    setFasce(savedFasce)
    setInsurance(savedInsurance)
    setKm(savedKm)
    setDeposits(savedDeposits)
    setServizi(savedServizi)
    setPrezzoDinamico(savedPrezzoDinamico)
    setPreventivi(savedPreventivi)
    setPenali(savedPenali)
    setDanni(savedDanni)
    setFiscal(savedFiscal)
    setDr7Club(savedDr7Club)
    setAutomations(savedAutomations)
    setMarketing(savedMarketing)
    setLavaggioHours(savedLavaggioHours)
    setNoleggioHours(savedNoleggioHours)
    setSezioniOff(savedSezioniOff)
    setContrattoRegole(savedContrattoRegole)
    setLocatore(savedLocatore)
    setFirma(savedFirma)
    setInvioContratto(savedInvioContratto)
  }

  // Attiva/disattiva una sezione per il business corrente (roadmap 17: ON/OFF).
  function toggleSezione(id: string) {
    setSezioniOff(prev => prev.includes(id) ? prev.filter(x => x !== id) : [...prev, id])
  }

  void changes.length // SaveBar always visible

  return (
    <div className="min-h-screen bg-theme-bg-primary pb-32">
      {/* La sezione Sito ha una sua barra di navigazione (le 66 pagine di
          dr7.app): dentro i 1152px della Centralina le due barre affiancate
          lasciavano meno di 250px per colonna ai campi. Solo li' si allarga. */}
      <div className={`${section === 'sito' ? 'max-w-[1600px]' : 'max-w-6xl'} mx-auto px-4 md:px-8 py-8`}>
        <div className="flex items-start justify-between flex-wrap gap-4 mb-8">
          <div>
            <h1 className="text-3xl md:text-4xl font-semibold tracking-tight text-theme-text-primary">
              Centralina Pro
            </h1>
            <p className="mt-2 text-[15px] text-theme-text-secondary">
              Configurazione centralizzata noleggio
            </p>
          </div>
          <span className="inline-flex items-center gap-2 px-3 py-1.5 rounded-full text-[13px] font-medium bg-[#e8f5e9] text-[#2e7d32] border border-[#a5d6a7]">
            <span className="w-1.5 h-1.5 rounded-full bg-current" />
            Attivo
          </span>
        </div>

        {/* ─── Business sub-tabs (multi-business centralina) ─── */}
        {!isCauzioniViewOnly && (
          <div className="mb-6">
            <div className="flex flex-wrap gap-1.5">
              {BUSINESSES.map(b => {
                const active = businessId === b.id
                return (
                  <button
                    key={b.id}
                    onClick={() => switchBusiness(b.id)}
                    disabled={switchingBusiness}
                    className={`px-4 py-2 rounded-full text-[13px] font-semibold border transition-colors disabled:opacity-50 ${
                      active
                        ? 'bg-[#007aff] text-white border-[#007aff]'
                        : 'bg-theme-bg-secondary text-theme-text-secondary border-theme-border hover:bg-theme-bg-hover'
                    }`}
                  >
                    {b.label}
                  </button>
                )
              })}
            </div>
          </div>
        )}

        <div className="grid grid-cols-1 md:grid-cols-[260px_1fr] gap-6">
          <aside className="bg-theme-bg-secondary rounded-2xl border border-theme-border shadow-sm overflow-hidden h-fit">
            <nav className="py-2">
              {(isCauzioniViewOnly ? SECTIONS.filter(s => s.id === 'p4') : sectionsForBusiness(businessId)).map((s, idx) => {
                const active = section === s.id
                const off = sezioniOff.includes(s.id)
                // Il toggle ON/OFF per sezione compare solo nella centralina piena
                // (non nella vista cauzioni-only).
                const showToggle = !isCauzioniViewOnly
                return (
                  <div key={s.id} className={`w-full flex items-center gap-2 pr-3 ${active ? 'bg-[#007aff]/10' : 'hover:bg-theme-bg-hover'}`}>
                    <button
                      onClick={() => setSection(s.id)}
                      className="flex-1 min-w-0 flex items-center gap-3 px-4 py-3 text-left"
                    >
                      <span
                        className={`flex items-center justify-center w-7 h-7 rounded-full text-[13px] font-semibold ${
                          off ? 'bg-theme-bg-tertiary text-theme-text-muted' : active ? 'bg-[#007aff] text-white' : 'bg-[#e5e5ea] text-theme-text-primary'
                        }`}
                      >
                        {idx + 1}
                      </span>
                      <span
                        className={`flex-1 min-w-0 text-[14px] font-medium truncate ${
                          off ? 'text-theme-text-muted line-through' : active ? 'text-[#007aff]' : 'text-theme-text-primary'
                        }`}
                      >
                        {s.title}
                      </span>
                    </button>
                    {showToggle && (
                      <button
                        onClick={() => toggleSezione(s.id)}
                        title={off ? 'Sezione disattivata — clicca per attivare' : 'Sezione attiva — clicca per disattivare per questo business'}
                        aria-label={off ? 'Attiva sezione' : 'Disattiva sezione'}
                        className={`shrink-0 w-9 h-5 rounded-full transition-colors relative ${off ? 'bg-theme-bg-tertiary border border-theme-border' : 'bg-emerald-500'}`}
                      >
                        <span className={`absolute top-0.5 w-4 h-4 rounded-full bg-white shadow transition-all ${off ? 'left-0.5' : 'left-[18px]'}`} />
                      </button>
                    )}
                  </div>
                )
              })}
            </nav>
          </aside>

          <main className="min-w-0">
            {sezioniOff.includes(section) ? (
              <div className="rounded-2xl border border-theme-border bg-theme-bg-secondary p-8 text-center">
                <p className="text-sm font-semibold text-theme-text-primary">Sezione disattivata per {BUSINESSES.find(b => b.id === businessId)?.label}</p>
                <p className="text-sm text-theme-text-muted mt-1">Questa sezione non si applica a questo business. Riattivala dal toggle nel menu a sinistra.</p>
                <button onClick={() => toggleSezione(section)} className="mt-4 px-4 py-2 rounded-lg bg-[#007aff] text-white text-sm font-semibold">Riattiva sezione</button>
              </div>
            ) : (<>
            {section === 'categorie-fascia' && (
              <CategorieFasciaSection
                categories={categories}
                setCategories={setCategories}
                fasce={fasce}
                setFasce={setFasce}
              />
            )}
            {section === 'p2' && (
              <AssicurazioniSection insurance={insurance} setInsurance={setInsurance} fasce={fasce} />
            )}
            {section === 'p3' && <KmSforoSection km={km} setKm={setKm} />}
            {section === 'contratto-modifica' && (
              <ContrattoModificheSection
                businessId={businessId}
                readOnly={isCauzioniViewOnly}
                regole={contrattoRegole}
                setRegole={setContrattoRegole}
                locatore={locatore}
                setLocatore={setLocatore}
                firma={firma}
                setFirma={setFirma}
                invioContratto={invioContratto}
                setInvioContratto={setInvioContratto}
              />
            )}
            {section === 'p4' && (
              isCauzioniViewOnly ? (
                <div style={{ pointerEvents: 'none', userSelect: 'text' }} aria-readonly="true">
                  <div className="flex justify-end mb-2 pointer-events-auto">
                    <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-theme-bg-tertiary border border-theme-border text-[11px] text-theme-text-muted">
                      <svg className="w-3 h-3" fill="none" stroke="currentColor" strokeWidth={2} viewBox="0 0 24 24">
                        <path strokeLinecap="round" strokeLinejoin="round" d="M2.036 12.322a1.012 1.012 0 010-.639C3.423 7.51 7.36 4.5 12 4.5c4.638 0 8.573 3.007 9.963 7.178.07.207.07.431 0 .639C20.577 16.49 16.64 19.5 12 19.5c-4.638 0-8.573-3.007-9.963-7.178z" />
                        <path strokeLinecap="round" strokeLinejoin="round" d="M15 12a3 3 0 11-6 0 3 3 0 016 0z" />
                      </svg>
                      Sola lettura
                    </span>
                  </div>
                  <NumeroNoCauzioneSection readOnly />
                  <GlobaleBadge cosa="La scadenza di restituzione della cauzione" />
                  <CauzioneScadenzaConfig readOnly />
                  <CauzioniSection
                    deposits={deposits}
                    setDeposits={setDeposits}
                    fasce={fasce}
                    categories={categories.filter(c => CAUZIONI_VIEW_ALLOWED_LABELS.has((c.label || '').trim().toLowerCase()))}
                  />
                </div>
              ) : (
                <>
                  {/* 2026-08-24: la scadenza di restituzione si cambia da qui.
                      Prima era scritta in due posti in disaccordo (trigger DB a
                      giorni di calendario, Netlify a 14 lavorativi in duro). */}
                  {/* 2026-11-25: numero WhatsApp delle richieste No Cauzione (video di Valerio). */}
                  <NumeroNoCauzioneSection />
                  <GlobaleBadge cosa="La scadenza di restituzione della cauzione" />
                  <CauzioneScadenzaConfig ref={cauzioneScadenzaRef} onChangesChange={setCauzioneChanges} />
                  <CauzioniSection deposits={deposits} setDeposits={setDeposits} fasce={fasce} categories={categories} />
                </>
              )
            )}
            {section === 'calendario-giornaliero' && (
              <>
                {/* Le corsie del Calendario Giornaliero restano una sola
                    impostazione: il calendario e' uno. */}
                <GlobaleBadge cosa="Le corsie del Calendario Giornaliero" />
                <DailyCalendarCategoriesConfig readOnly={isCauzioniViewOnly} />
              </>
            )}
            {/* Multe e PEC: una configurazione PER BUSINESS (riga del business,
                con eredita' da Terra finche' non si salva niente qui). */}
            {section === 'gestione-multe' && (
              <MulteConfigSection readOnly={isCauzioniViewOnly} rowId={businessRow(businessId)} />
            )}
            {section === 'gestione-mail-pec' && (
              <GestioneMailPecSection readOnly={isCauzioniViewOnly} rowId={businessRow(businessId)} />
            )}
            {/* Allerta Meteo: criterio, livelli e citta' sono PER BUSINESS —
                il Mare guarda anche il vento, Terra no. */}
            {section === 'meteo' && (
              <MeteoConfigSection business={businessId} readOnly={isCauzioniViewOnly} />
            )}
            {section === 'p5' && <ServiziSection servizi={servizi} setServizi={setServizi} fasce={fasce} categories={categories} />}
            {section === 'p6' && (
              <PrezzoDinamicoSection config={prezzoDinamico} setConfig={setPrezzoDinamico} categories={categories} />
            )}
            {section === 'p7' && (
              <PreventiviSection preventivi={preventivi} setPreventivi={setPreventivi} />
            )}
            {section === 'p8' && (
              <DanniPenaliSection
                penali={penali}
                setPenali={setPenali}
                danni={danni}
                setDanni={setDanni}
                categories={categories}
              />
            )}
            {section === 'p9' && (
              <FiscaleSection
                fiscal={fiscal}
                setFiscal={setFiscal}
                businessId={businessId}
              />
            )}
            {section === 'allarmi' && (
              // Gli allarmi non stanno nel JSON della centralina: vivono in
              // `system_alarms` e si salvano riga per riga. Qui e' lo stesso
              // pannello della vecchia modale, montato come sezione — non una
              // seconda copia, cosi' le due superfici non possono divergere.
              //
              // 2026-08-21: due viste. "Aperti" e' il lavoro di oggi (chi
              // risolve cosa, con la cronologia); "Configurazione" e' il
              // catalogo. Si apre su Aperti: chi entra qui di solito ha un
              // allarme che suona, non una soglia da cambiare.
              <div className="space-y-3">
                <GlobaleBadge cosa="Il catalogo degli allarmi" />
                <div className="flex items-center gap-1.5">
                  {([['aperti', 'Aperti'], ['config', 'Configurazione']] as [VistaAllarmi, string][]).map(([k, lbl]) => (
                    <button
                      key={k}
                      type="button"
                      onClick={() => setVistaAllarmi(k)}
                      className={`px-3 py-1.5 rounded-full text-[12px] font-semibold transition-colors ${vistaAllarmi === k ? 'bg-dr7-gold text-white' : 'bg-theme-bg-tertiary text-theme-text-secondary hover:text-theme-text-primary'}`}
                    >
                      {lbl}
                    </button>
                  ))}
                </div>
                {vistaAllarmi === 'aperti' ? (
                  <AllarmiApertiPanel />
                ) : (
                  <AlarmInventoryModal
                    embedded
                    audioEnabled={alarmState.audioEnabled}
                    onEnableAudio={enableAudio}
                  />
                )}
              </div>
            )}
            {section === 'p10' && (
              <DR7ClubSection
                dr7Club={dr7Club}
                setDr7Club={setDr7Club}
              />
            )}
            {section === 'p11' && (
              <>
              {/* 2026-11-25: destinatari degli avvisi di scadenza dei veicoli. */}
              <NumeriScadenzeVeicoliSection readOnly={isCauzioniViewOnly} />
              <AutomazioniSection
                automations={automations}
                setAutomations={setAutomations}
              />
              </>
            )}
            {/* 06/11/2026: regole della Fidelity Card lavaggio. Una sola per
                tutti (riga 'main'), salvataggio proprio: il calcolo lo fa il
                database (migrazione 20261106_fidelity_lavaggio_da_centralina). */}
            {section === 'fidelity-lavaggio' && (
              <>
                <GlobaleBadge cosa="La Fidelity Card lavaggio" />
                <FidelityLavaggioSection readOnly={isCauzioniViewOnly} />
              </>
            )}
            {/* 07/11/2026: soglie EMTN (allarme e blocco prenotazioni dal sito).
                Globali (riga 'main'), salvataggio proprio come la Fidelity:
                fuori dalle sync useEffect e dallo snapshot della SaveBar. */}
            {section === 'cargos' && (
              <>
                <GlobaleBadge cosa="I veicoli comunicati a CARGOS" />
                <CargosVeicoliSection readOnly={isCauzioniViewOnly} />
              </>
            )}
            {/* 11/12/2026: regole del pagamento a rate. Globali (riga 'main'),
                salvataggio proprio come EMTN. */}
            {section === 'pagamento-rate' && (
              <>
                <GlobaleBadge cosa="Il pagamento a rate" />
                <PagamentoRateSection readOnly={isCauzioniViewOnly} />
              </>
            )}
            {/* 15/12/2026: territorio predefinito delle prenotazioni (riga 'main', salvataggio proprio). */}
            {section === 'territorio' && <TerritorioSection readOnly={isCauzioniViewOnly} />}
            {section === 'compleanno' && <CompleannoSection readOnly={isCauzioniViewOnly} />}
            {section === 'timbratura-sede' && <TimbraturaSedeSection readOnly={isCauzioniViewOnly} />}
            {section === 'fuso-orario' && <FusoOrarioSection readOnly={isCauzioniViewOnly} />}
            {/* 22/12/2026: novita', urgenze e notifiche del sito (salvataggio proprio). */}
            {section === 'notifiche-sito' && <NotificheSitoSection readOnly={isCauzioniViewOnly} />}
            {section === 'tema-sito' && <TemaSitoSection readOnly={isCauzioniViewOnly} />}
            {section === 'emtn' && (
              <>
                <GlobaleBadge cosa="Le soglie EMTN" />
                <EmtnSoglieSection readOnly={isCauzioniViewOnly} />
              </>
            )}
            {section === 'p12' && (
              <OrariSection
                lavaggio={lavaggioHours}
                setLavaggio={setLavaggioHours}
                noleggio={noleggioHours}
                setNoleggio={setNoleggioHours}
              />
            )}
            {/* Catalogo per business (roadmap 15): riuso dei componenti catalogo
                esistenti in base al business attivo. Ognuno gestisce il proprio
                salvataggio, quindi la SaveBar della centralina qui si nasconde. */}
            {section === 'catalogo' && (
              <div className="-m-2">
                {businessId === 'terra' && <TerraCatalogTab />}
                {businessId === 'lavaggio' && <CarWashCatalogTab />}
                {businessId === 'mare' && <NoleggioServiceTab serviceType="boat_rental" view="catalog" labels={{ title: 'Noleggio Mare', asset: 'Barca', assetPlural: 'Barche' }} />}
                {businessId === 'aria' && <NoleggioServiceTab serviceType="heli_rental" view="catalog" labels={{ title: 'Noleggio Aria', asset: 'Elicottero', assetPlural: 'Elicotteri' }} />}
                {businessId === 'soggiorni' && <NoleggioServiceTab serviceType="stay_rental" view="catalog" labels={{ title: 'Soggiorni & Ospitalità', asset: 'Alloggio', assetPlural: 'Alloggi' }} />}
              </div>
            )}
            {section === 'status-clienti' && (
              <>
                <GlobaleBadge cosa="Lo status dei clienti" />
                <ClientStatusConfigSection />
              </>
            )}
            {section === 'autisti' && (
              <>
                <GlobaleBadge cosa="L'elenco degli autisti" />
                <AutistiConfigSection />
              </>
            )}
            {section === 'sito' && (
              <>
                <GlobaleBadge cosa="I testi di dr7.app" />
                <Suspense fallback={<ScheletroTabella righe={8} colonne={2} />}>
                  <SitoSection incorporato />
                </Suspense>
              </>
            )}
            {section === 'gestione-otp' && (
              <>
                <GlobaleBadge cosa="Le regole OTP e i popup di avviso" />
                <Suspense fallback={<ScheletroTabella righe={8} colonne={2} />}>
                  <GestioneOtpSection />
                </Suspense>
              </>
            )}
            </>)}
          </main>
        </div>
      </div>

      {/* La barra grande salva lo snapshot della Centralina. Le sezioni che
          scrivono da sole la propria chiave di config (catalogo, status
          clienti, autisti, corsie del calendario, multe) hanno gia' il loro
          Salva: mostrarne due confondeva, e quello grande li' non salvava
          niente di quella sezione. */}
      {!isCauzioniViewOnly && section !== 'catalogo' && section !== 'status-clienti' && section !== 'autisti'
        && section !== 'sito' && section !== 'gestione-otp'
        && section !== 'calendario-giornaliero' && section !== 'gestione-multe' && section !== 'fidelity-lavaggio' && section !== 'emtn' && (
        <SaveBar
          changes={cauzioneChanges.length > 0 ? [...changes, ...cauzioneChanges] : changes}
          justSaved={justSaved}
          onSave={handleSave}
          onDiscard={handleDiscard}
        />
      )}
    </div>
  )
}

function CategorieFasciaSection({
  categories,
  setCategories,
  fasce,
  setFasce,
}: {
  categories: Category[]
  setCategories: (next: Category[]) => void
  fasce: Fascia[]
  setFasce: (next: Fascia[]) => void
}) {
  const setCatVat = (id: string, v: number | '') =>
    setCategories(categories.map(c => c.id === id ? { ...c, vat_rate: v } : c))
  const setCatTemplate = (id: string, v: string) =>
    setCategories(categories.map(c => c.id === id ? { ...c, contract_template: v } : c))
  const rv = useRicercaVeicolo(categories)
  const catVisibili = rv.attiva ? categories.filter(c => rv.categorieTrovate.has(c.id)) : categories

  return (
    <div className="space-y-6">
      <div>
        <CampoRicercaVeicolo rv={rv} />
        <RisultatiRicercaVeicolo rv={rv} />
      </div>
      <EditableList
        title="Categorie"
        subtitle="Tipologie di veicoli disponibili"
        items={categories}
        onChange={setCategories}
        addLabel="Aggiungi categoria"
        placeholderNew="Nuova categoria"
      />
      {/* Aliquota IVA per categoria (roadmap 33). Vuoto = usa l'IVA generale
          (Fiscale). La fattura del noleggio applica l'aliquota della categoria
          del veicolo. */}
      <div className="bg-theme-bg-secondary rounded-2xl border border-theme-border p-5">
        <div className="text-[15px] font-semibold text-theme-text-primary">Aliquota IVA per categoria</div>
        <p className="text-[13px] text-theme-text-muted mt-0.5 mb-4">Imposta un'IVA diversa per categoria (es. 10%). Vuoto = usa l'IVA generale della sezione Fiscale.</p>
        {categories.length === 0 ? (
          <p className="text-[13px] text-theme-text-muted">Aggiungi prima una categoria qui sopra.</p>
        ) : (
          <div className="space-y-2">
            {catVisibili.map(c => (
              <div key={c.id} className="flex items-center gap-3">
                <span className="flex-1 text-sm text-theme-text-primary truncate">{c.label || <em className="text-theme-text-muted">(senza nome)</em>}</span>
                <div className="w-28 flex items-center gap-1">
                  <input
                    type="number" min={0} max={100} step={1}
                    value={c.vat_rate ?? ''}
                    onChange={e => setCatVat(c.id, e.target.value === '' ? '' : Number(e.target.value))}
                    placeholder="generale"
                    title="Aliquota IVA per questa categoria. Vuoto = usa l'IVA generale."
                    className="w-full px-2 py-2 rounded-lg bg-theme-bg-tertiary border border-theme-border text-sm text-theme-text-primary text-right tabular-nums"
                  />
                  <span className="text-xs text-theme-text-muted">%</span>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
      {/* Modello di contratto per categoria (2026-08-14). Il PDF si carica nel
          bucket `templates` di Supabase; qui si dice quale usare. */}
      <div className="bg-theme-bg-secondary rounded-2xl border border-theme-border p-5">
        <div className="text-[15px] font-semibold text-theme-text-primary">Modello di contratto per categoria</div>
        <p className="text-[13px] text-theme-text-muted mt-0.5 mb-4">
          Nome del file PDF nel bucket <code className="bg-theme-bg-tertiary px-1 rounded">templates</code> da usare
          come contratto per questa categoria. Vuoto = <code className="bg-theme-bg-tertiary px-1 rounded">master_contract.pdf</code>,
          come oggi. I campi compilabili del PDF devono avere gli stessi nomi del modello master.
        </p>
        {categories.length === 0 ? (
          <p className="text-[13px] text-theme-text-muted">Aggiungi prima una categoria qui sopra.</p>
        ) : (
          <div className="space-y-2">
            {catVisibili.map(c => (
              <div key={c.id} className="flex items-center gap-3">
                <span className="flex-1 text-sm text-theme-text-primary truncate">{c.label || <em className="text-theme-text-muted">(senza nome)</em>}</span>
                <input
                  type="text"
                  value={c.contract_template || ''}
                  onChange={e => setCatTemplate(c.id, e.target.value)}
                  placeholder="master_contract.pdf"
                  title="Nome del file PDF nel bucket templates. Vuoto = modello master."
                  className="w-72 px-2 py-2 rounded-lg bg-theme-bg-tertiary border border-theme-border text-sm text-theme-text-primary font-mono"
                />
              </div>
            ))}
          </div>
        )}
      </div>

      <FasciaList items={fasce} onChange={setFasce} />
    </div>
  )
}

// ========== SAVE BAR & CHANGE DETECTION ==========

function SaveBar({
  changes,
  justSaved,
  onSave,
  onDiscard,
}: {
  changes: string[]
  justSaved: boolean
  onSave: () => void
  onDiscard: () => void
}) {
  return (
    <div className="fixed bottom-0 inset-x-0 z-50 px-4 pb-4 pointer-events-none">
      <div className="max-w-6xl mx-auto pointer-events-auto">
        <div
          className={`rounded-2xl shadow-2xl border backdrop-blur-xl px-5 py-4 flex items-center gap-4 flex-wrap transition-all ${
            justSaved
              ? 'bg-[#34c759]/95 border-[#34c759] text-white'
              : 'bg-theme-bg-secondary/95 border-theme-border'
          }`}
        >
          {justSaved ? (
            <div className="flex items-center gap-2 flex-1 min-w-0">
              <svg className="w-5 h-5 flex-shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.5} d="M5 13l4 4L19 7" />
              </svg>
              <span className="text-[14px] font-medium">Modifiche salvate</span>
            </div>
          ) : (
            <>
              <div className="flex-1 min-w-0">
                <p className="text-[13px] font-semibold text-theme-text-primary mb-1">
                  {changes.length} modifica{changes.length > 1 ? 'e' : ''} da salvare
                </p>
                <ul className="text-[12px] text-theme-text-secondary space-y-0.5 max-h-24 overflow-y-auto">
                  {changes.map((c, i) => (
                    <li key={i} className="flex items-start gap-1.5">
                      <span className="text-[#007aff] mt-0.5">·</span>
                      <span className="truncate">{c}</span>
                    </li>
                  ))}
                </ul>
              </div>
              <div className="flex items-center gap-2 flex-shrink-0">
                <button
                  onClick={onDiscard}
                  className="px-4 py-2 rounded-lg text-[14px] font-medium text-theme-text-primary hover:bg-theme-bg-hover:bg-theme-bg-secondary/10 transition-colors"
                >
                  Annulla
                </button>
                <button
                  onClick={onSave}
                  className="inline-flex items-center gap-1.5 px-5 py-2 rounded-lg text-[14px] font-semibold bg-[#007aff] text-white hover:bg-[#0066d6] transition-colors"
                >
                  <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M8 7H5a2 2 0 00-2 2v9a2 2 0 002 2h14a2 2 0 002-2V9a2 2 0 00-2-2h-3m-1 4l-3 3m0 0l-3-3m3 3V4" />
                  </svg>
                  Salva
                </button>
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  )
}

type Snapshot = {
  categories: Category[]
  fasce: Fascia[]
  insurance: InsuranceCategoryConfig[]
  km: KmConfig[]
  deposits: DepositsConfig
  servizi: ServiziConfig
  prezzoDinamico: PrezzoDinamicoConfig
  preventivi: PreventiviConfig
  penali: PenaliConfig
  danni: DanniConfig
  fiscal: FiscalConfig
  dr7_club: DR7ClubConfig
  automations: AutomationsConfig
  marketing: MarketingConfig
  lavaggio_hours: LavaggioHoursConfig
  noleggio_hours: NoleggioHoursConfig
}

function computeChanges(current: Snapshot, saved: Snapshot): string[] {
  const out: string[] = []

  // Fiscale
  if (current.fiscal.vat_rate !== saved.fiscal.vat_rate) {
    out.push(`Aliquota IVA: ${saved.fiscal.vat_rate || 0}% → ${current.fiscal.vat_rate || 0}%`)
  }
  // Metodi di pagamento — confronto deep (cambio numero righe, key, label,
  // o flag auto_invoice). Senza questo la save-bar mostrava "0 modifica" e
  // confondeva l'operatore anche se i dati nuovi venivano in realta' salvati.
  {
    const curM = Array.isArray(current.fiscal.payment_methods) ? current.fiscal.payment_methods : []
    const savM = Array.isArray(saved.fiscal.payment_methods) ? saved.fiscal.payment_methods : []
    if (JSON.stringify(curM) !== JSON.stringify(savM)) {
      if (curM.length !== savM.length) {
        out.push(`Metodi di pagamento: ${savM.length} → ${curM.length}`)
      } else {
        out.push(`Metodi di pagamento aggiornati`)
      }
    }
  }

  // Automazioni
  if (current.automations.rental_buffer_minutes !== saved.automations.rental_buffer_minutes) {
    out.push(`Buffer post-noleggio: ${saved.automations.rental_buffer_minutes || 0} → ${current.automations.rental_buffer_minutes || 0} minuti`)
  }
  if (current.automations.cross_vehicle_gap_minutes !== saved.automations.cross_vehicle_gap_minutes) {
    out.push(`Buffer handover tra veicoli diversi: ${saved.automations.cross_vehicle_gap_minutes || 0} → ${current.automations.cross_vehicle_gap_minutes || 0} minuti`)
  }
  if (current.automations.pre_pickup_carwash_buffer_minutes !== saved.automations.pre_pickup_carwash_buffer_minutes) {
    out.push(`Buffer pre-pickup (lavaggio in corso): ${saved.automations.pre_pickup_carwash_buffer_minutes || 0} → ${current.automations.pre_pickup_carwash_buffer_minutes || 0} minuti`)
  }
  if ((current.automations.prevendite_wallet_attivo ?? true) !== (saved.automations.prevendite_wallet_attivo ?? true)) {
    out.push(`Prevendite, pagamento con Credit Wallet: ${(current.automations.prevendite_wallet_attivo ?? true) ? 'ACCESO' : 'SPENTO'}`)
  }
  if ((current.automations.prevendite_codice_sconto_attivo ?? true) !== (saved.automations.prevendite_codice_sconto_attivo ?? true)) {
    out.push(`Prevendite, codice sconto: ${(current.automations.prevendite_codice_sconto_attivo ?? true) ? 'ACCESO' : 'SPENTO'}`)
  }
  if (current.automations.contanti_surcharge_pct !== saved.automations.contanti_surcharge_pct) {
    out.push(`Maggiorazione contanti: ${saved.automations.contanti_surcharge_pct ?? 20}% → ${current.automations.contanti_surcharge_pct ?? 20}%`)
  }
  if (current.automations.late_return_grace_minutes !== saved.automations.late_return_grace_minutes) {
    out.push(`Grace ritardo riconsegna: ${saved.automations.late_return_grace_minutes || 0} → ${current.automations.late_return_grace_minutes || 0} minuti`)
  }
  // Cancellation rules
  {
    const cur = current.automations.cancellation_rules || []
    const sav = saved.automations.cancellation_rules || []
    const curIds = new Set(cur.map(r => r.id))
    const savIds = new Set(sav.map(r => r.id))
    cur.forEach(r => { if (!savIds.has(r.id)) out.push(`Cancellazione: regola aggiunta "${r.label || r.id}"`) })
    sav.forEach(r => { if (!curIds.has(r.id)) out.push(`Cancellazione: regola rimossa "${r.label}"`) })
    cur.forEach(c => {
      const p = sav.find(r => r.id === c.id)
      if (!p) return
      if (p.label !== c.label) out.push(`Cancellazione: "${p.label}" rinominata in "${c.label}"`)
      if (p.min_days_notice !== c.min_days_notice) out.push(`Cancellazione / ${c.label}: soglia ${p.min_days_notice || 0} → ${c.min_days_notice || 0} giorni`)
      if (p.refund_pct !== c.refund_pct) out.push(`Cancellazione / ${c.label}: rimborso ${p.refund_pct || 0}% → ${c.refund_pct || 0}%`)
      if ((p.refund_method || 'wallet') !== (c.refund_method || 'wallet')) {
        const lbl = (m: string) => m === 'card' ? 'carta (manuale)' : 'wallet'
        out.push(`Cancellazione / ${c.label}: rimborso su ${lbl(p.refund_method || 'wallet')} → ${lbl(c.refund_method || 'wallet')}`)
      }
      if ((p.applies_to || 'all') !== (c.applies_to || 'all')) {
        const lbl = (m: string) => m === 'rental' ? 'solo noleggio' : m === 'carwash' ? 'solo lavaggio' : 'tutto'
        out.push(`Cancellazione / ${c.label}: si applica a ${lbl(p.applies_to || 'all')} → ${lbl(c.applies_to || 'all')}`)
      }
      if ((p.requires_service || 'none') !== (c.requires_service || 'none')) {
        const lbl = (m: string) => m === 'dr7_flex' ? 'DR7 Flex' : m === 'prime_flex' ? 'DR7 Flex' : m === 'elite' ? 'Elite' : 'nessuna'
        out.push(`Cancellazione / ${c.label}: condizione ${lbl(p.requires_service || 'none')} → ${lbl(c.requires_service || 'none')}`)
      }
      if (p.is_active !== c.is_active) out.push(`Cancellazione / ${c.label}: ${c.is_active ? 'attivata' : 'disattivata'}`)
    })
  }

  // Marketing
  if (current.marketing.website_url !== saved.marketing.website_url) {
    out.push(`Marketing / Sito: aggiornato`)
  }
  if (current.marketing.google_review_link !== saved.marketing.google_review_link) {
    out.push(`Marketing / Google Review: aggiornato`)
  }
  if (current.marketing.instagram_url !== saved.marketing.instagram_url) {
    out.push(`Marketing / Instagram: aggiornato`)
  }
  if (current.marketing.facebook_url !== saved.marketing.facebook_url) {
    out.push(`Marketing / Facebook: aggiornato`)
  }

  // Orari Lavaggio
  {
    if ((current.lavaggio_hours.slot_minutes || 0) !== (saved.lavaggio_hours.slot_minutes || 0)) {
      out.push(`Orari Lavaggio: granularità slot ${saved.lavaggio_hours.slot_minutes || 0} → ${current.lavaggio_hours.slot_minutes || 0} min`)
    }
    DAY_KEYS.forEach((d) => {
      const cur = current.lavaggio_hours.hours?.[d] || { is_open: false, windows: [] }
      const sav = saved.lavaggio_hours.hours?.[d] || { is_open: false, windows: [] }
      const dl = DAY_LABELS[d]
      if (cur.is_open !== sav.is_open) {
        out.push(`Orari Lavaggio / ${dl}: ${cur.is_open ? 'aperto' : 'chiuso'}`)
      }
      const cwStr = JSON.stringify(cur.windows || [])
      const swStr = JSON.stringify(sav.windows || [])
      if (cwStr !== swStr) {
        const fmt = (ws: TimeWindow[]) => (ws || []).map(w => `${w.start}-${w.end}`).join(', ') || '—'
        out.push(`Orari Lavaggio / ${dl}: ${fmt(sav.windows)} → ${fmt(cur.windows)}`)
      }
    })
  }

  // Orari Noleggio (pickup + return)
  {
    if ((current.noleggio_hours.slot_minutes || 0) !== (saved.noleggio_hours.slot_minutes || 0)) {
      out.push(`Orari Noleggio: granularità slot ${saved.noleggio_hours.slot_minutes || 0} → ${current.noleggio_hours.slot_minutes || 0} min`)
    }
    const diffWeek = (label: string, curW: WeekHours | undefined, savW: WeekHours | undefined) => {
      DAY_KEYS.forEach((d) => {
        const cur = curW?.[d] || { is_open: false, windows: [] }
        const sav = savW?.[d] || { is_open: false, windows: [] }
        const dl = DAY_LABELS[d]
        if (cur.is_open !== sav.is_open) {
          out.push(`Orari Noleggio / ${label} / ${dl}: ${cur.is_open ? 'aperto' : 'chiuso'}`)
        }
        const cwStr = JSON.stringify(cur.windows || [])
        const swStr = JSON.stringify(sav.windows || [])
        if (cwStr !== swStr) {
          const fmt = (ws: TimeWindow[]) => (ws || []).map(w => `${w.start}-${w.end}`).join(', ') || '—'
          out.push(`Orari Noleggio / ${label} / ${dl}: ${fmt(sav.windows)} → ${fmt(cur.windows)}`)
        }
      })
    }
    diffWeek('Pickup', current.noleggio_hours.hours_pickup, saved.noleggio_hours.hours_pickup)
    diffWeek('Riconsegna', current.noleggio_hours.hours_return, saved.noleggio_hours.hours_return)
  }

  // DR7 Club tiers
  {
    const savedIds = new Set(saved.dr7_club.tiers.map((t) => t.id))
    const curIds = new Set(current.dr7_club.tiers.map((t) => t.id))
    current.dr7_club.tiers.forEach((t) => {
      if (!savedIds.has(t.id)) out.push(`DR7 Club: tier aggiunto "${t.label || '(senza nome)'}"`)
    })
    saved.dr7_club.tiers.forEach((t) => {
      if (!curIds.has(t.id)) out.push(`DR7 Club: tier rimosso "${t.label}"`)
    })
    current.dr7_club.tiers.forEach((cur) => {
      const prev = saved.dr7_club.tiers.find((x) => x.id === cur.id)
      if (!prev) return
      if (prev.label !== cur.label) out.push(`DR7 Club / "${prev.label}" → "${cur.label}"`)
      if (prev.min_annual_spend !== cur.min_annual_spend) out.push(`DR7 Club / ${cur.label}: soglia €${prev.min_annual_spend || 0} → €${cur.min_annual_spend || 0}`)
      if (prev.rate_pct !== cur.rate_pct) out.push(`DR7 Club / ${cur.label}: reward ${prev.rate_pct || 0}% → ${cur.rate_pct || 0}%`)
      if (prev.is_active !== cur.is_active) out.push(`DR7 Club / ${cur.label}: ${cur.is_active ? 'attivato' : 'disattivato'}`)
    })
  }


  // Categories
  const catSavedIds = new Set(saved.categories.map((c) => c.id))
  const catCurIds = new Set(current.categories.map((c) => c.id))
  current.categories.forEach((c) => {
    if (!catSavedIds.has(c.id)) out.push(`Categoria aggiunta: "${c.label || '(senza nome)'}"`)
  })
  saved.categories.forEach((c) => {
    if (!catCurIds.has(c.id)) out.push(`Categoria rimossa: "${c.label}"`)
  })
  current.categories.forEach((c) => {
    const prev = saved.categories.find((x) => x.id === c.id)
    if (prev && prev.label !== c.label) out.push(`Categoria rinominata: "${prev.label}" → "${c.label}"`)
  })

  // Fascia
  const fSavedIds = new Set(saved.fasce.map((f) => f.id))
  const fCurIds = new Set(current.fasce.map((f) => f.id))
  current.fasce.forEach((f) => {
    if (!fSavedIds.has(f.id)) out.push(`Fascia aggiunta: "${f.label || '(senza nome)'}"`)
  })
  saved.fasce.forEach((f) => {
    if (!fCurIds.has(f.id)) out.push(`Fascia rimossa: "${f.label}"`)
  })
  current.fasce.forEach((f) => {
    const prev = saved.fasce.find((x) => x.id === f.id)
    if (!prev) return
    if (prev.label !== f.label) out.push(`Fascia rinominata: "${prev.label}" → "${f.label}"`)
    if (prev.description !== f.description) out.push(`${f.label}: descrizione modificata`)
    if (prev.min_age !== f.min_age) out.push(`${f.label}: eta minima ${prev.min_age} → ${f.min_age}`)
    if (prev.max_age !== f.max_age) out.push(`${f.label}: eta massima ${prev.max_age} → ${f.max_age}`)
    if (prev.min_license_years !== f.min_license_years) out.push(`${f.label}: patente min ${prev.min_license_years} → ${f.min_license_years} anni`)
  })

  // Km & Sforo
  current.km.forEach((k) => {
    const prev = saved.km.find((x) => x.id === k.id)
    if (!prev) return
    const days = new Set([...Object.keys(k.table), ...Object.keys(prev.table)])
    days.forEach((d) => {
      if (prev.table[d] !== k.table[d]) {
        out.push(`Km & Sforo / ${k.label}: ${d}g ${prev.table[d] || 0} → ${k.table[d] || 0} km`)
      }
    })
    if (prev.extraPerDay !== k.extraPerDay) out.push(`Km & Sforo / ${k.label}: extra/giorno ${prev.extraPerDay} → ${k.extraPerDay} km`)
    if (prev.sforo !== k.sforo) out.push(`Km & Sforo / ${k.label}: sforo €${prev.sforo} → €${k.sforo}/km`)
    if (prev.unlimitedPerDay !== k.unlimitedPerDay) out.push(`Km & Sforo / ${k.label}: km illimitati €${prev.unlimitedPerDay} → €${k.unlimitedPerDay}/giorno`)
    // Toggle ON/OFF dell'opzione Km Illimitati per categoria (default ON).
    // Senza questa diff la SaveBar non contava il cambio quando direzione
    // disattivava/riattivava l'opzione (anche se il valore veniva salvato).
    const prevEnabled = prev.unlimitedKm_enabled !== false
    const curEnabled = k.unlimitedKm_enabled !== false
    if (prevEnabled !== curEnabled) out.push(`Km & Sforo / ${k.label}: km illimitati ${prevEnabled ? 'ON' : 'OFF'} → ${curEnabled ? 'ON' : 'OFF'}`)
    const prevMode = prev.unlimitedMode || 'all_tiers'
    const curMode = k.unlimitedMode || 'all_tiers'
    if (prevMode !== curMode) out.push(`Km & Sforo / ${k.label}: modalità illimitati ${prevMode === 'per_fascia' ? 'per fascia' : 'tutte le fasce'} → ${curMode === 'per_fascia' ? 'per fascia' : 'tutte le fasce'}`)
    const fIds = new Set([...Object.keys(prev.unlimitedByFascia || {}), ...Object.keys(k.unlimitedByFascia || {})])
    fIds.forEach((fid) => {
      const p = prev.unlimitedByFascia?.[fid] ?? ''
      const c = k.unlimitedByFascia?.[fid] ?? ''
      if (p !== c) out.push(`Km & Sforo / ${k.label} / Fascia ${fid}: illimitati €${p || 0} → €${c || 0}/giorno`)
    })
  })

  // Servizi
  {
    const ce = current.servizi.experience
    const pe = saved.servizi.experience
    const ceIds = new Set(ce.map((s) => s.id))
    const peIds = new Set(pe.map((s) => s.id))
    ce.forEach((s) => {
      if (!peIds.has(s.id)) out.push(`Servizi: aggiunto "${s.name || 'Nuovo servizio'}"`)
    })
    pe.forEach((s) => {
      if (!ceIds.has(s.id)) out.push(`Servizi: rimosso "${s.name}"`)
    })
    ce.forEach((s) => {
      const p = pe.find((x) => x.id === s.id)
      if (!p) return
      if (p.name !== s.name) out.push(`Servizi: "${p.name}" rinominato in "${s.name}"`)
      if (p.price !== s.price) out.push(`Servizi / ${s.name}: prezzo €${p.price} → €${s.price}`)
      if (p.unit !== s.unit) out.push(`Servizi / ${s.name}: unita ${UNIT_LABELS[p.unit]} → ${UNIT_LABELS[s.unit]}`)
      if (p.tier_only !== s.tier_only) out.push(`Servizi / ${s.name}: restrizione fascia modificata`)
      if (p.is_active !== s.is_active) out.push(`Servizi / ${s.name}: ${s.is_active ? 'attivato' : 'disattivato'}`)
      if ((Number(p.preavviso_ore) || 0) !== (Number(s.preavviso_ore) || 0)) out.push(`Servizi / ${s.name}: preavviso ${etichettaPreavviso(p.preavviso_ore)} → ${etichettaPreavviso(s.preavviso_ore)}`)
    })

    const cf = current.servizi.dr7_flex
    const pf = saved.servizi.dr7_flex
    if (pf.daily_price !== cf.daily_price) out.push(`DR7 Flex: prezzo €${pf.daily_price} → €${cf.daily_price}/g`)
    if (pf.refund_percent !== cf.refund_percent) out.push(`DR7 Flex: rimborso ${pf.refund_percent}% → ${cf.refund_percent}%`)
    if (pf.tier_restriction !== cf.tier_restriction) out.push(`DR7 Flex: restrizione fascia modificata`)
    if (pf.description !== cf.description) out.push(`DR7 Flex: descrizione modificata`)

    if (saved.servizi.lavaggio.fee !== current.servizi.lavaggio.fee) out.push(`Pulizia Finale: €${saved.servizi.lavaggio.fee} → €${current.servizi.lavaggio.fee}`)
    if (saved.servizi.lavaggio.mandatory !== current.servizi.lavaggio.mandatory) out.push(`Pulizia Finale: ${current.servizi.lavaggio.mandatory ? 'obbligatoria' : 'facoltativa'}`)
    if ((Number(saved.servizi.delivery.preavviso_ore) || 0) !== (Number(current.servizi.delivery.preavviso_ore) || 0)) out.push(`Consegna a domicilio: preavviso ${etichettaPreavviso(saved.servizi.delivery.preavviso_ore)} → ${etichettaPreavviso(current.servizi.delivery.preavviso_ore)}`)
    if (saved.servizi.delivery.price_per_km !== current.servizi.delivery.price_per_km) out.push(`Consegna a domicilio (default): €${saved.servizi.delivery.price_per_km} → €${current.servizi.delivery.price_per_km}/km`)
    {
      const savedByCat = saved.servizi.delivery.by_category ?? {}
      const currByCat = current.servizi.delivery.by_category ?? {}
      const allCatIds = new Set([...Object.keys(savedByCat), ...Object.keys(currByCat)])
      allCatIds.forEach((catId) => {
        if (savedByCat[catId] !== currByCat[catId]) {
          const cat = current.categories.find((c) => c.id === catId) ?? saved.categories.find((c) => c.id === catId)
          const label = cat?.label || catId
          const sv = savedByCat[catId]
          const cv = currByCat[catId]
          const fmt = (n: number | '' | undefined) => (n === '' || n === undefined ? '—' : `€${n}`)
          out.push(`Consegna a domicilio (${label}): ${fmt(sv)} → ${fmt(cv)}/km`)
        }
      })
    }
    {
      const sdKeys = new Set([...Object.keys(saved.servizi.second_driver), ...Object.keys(current.servizi.second_driver)])
      sdKeys.forEach((k) => {
        if (saved.servizi.second_driver[k] !== current.servizi.second_driver[k]) {
          out.push(`Secondo Guidatore (${k}): €${saved.servizi.second_driver[k] ?? 0} → €${current.servizi.second_driver[k] ?? 0} (una tantum)`)
        }
      })
    }
  }

  // Prezzo Dinamico — Tariffe
  current.prezzoDinamico.tariffe.forEach((t) => {
    const p = saved.prezzoDinamico.tariffe.find((x) => x.id === t.id)
    if (!p) return
    if (p.mode !== t.mode) out.push(`Tariffe / ${t.label}: modalita ${p.mode} → ${t.mode}`)
    if (p.extraPerDay !== t.extraPerDay) out.push(`Tariffe / ${t.label}: extra/giorno ${p.extraPerDay} → ${t.extraPerDay}`)
    const days = new Set([...t.days, ...p.days])
    days.forEach((d) => {
      if (p.unica[d] !== t.unica[d]) out.push(`Tariffe / ${t.label} (unica) ${d}g: ${p.unica[d] || 0} → ${t.unica[d] || 0}`)
      if (p.residente[d] !== t.residente[d]) out.push(`Tariffe / ${t.label} (residente) ${d}g: ${p.residente[d] || 0} → ${t.residente[d] || 0}`)
      if (p.non_residente[d] !== t.non_residente[d]) out.push(`Tariffe / ${t.label} (non residente) ${d}g: ${p.non_residente[d] || 0} → ${t.non_residente[d] || 0}`)
    })
  })

  // Prezzo Dinamico — Engine
  {
    const cd = current.prezzoDinamico.dynamic
    const pd = saved.prezzoDinamico.dynamic
    if (pd.enabled !== cd.enabled) out.push(`Revenue Engine: ${cd.enabled ? 'attivato' : 'disattivato'}`)
    if (pd.mode !== cd.mode) out.push(`Revenue Engine: modalita ${pd.mode} → ${cd.mode}`)
    const priceKeys = new Set([...Object.keys(cd.base_prices), ...Object.keys(pd.base_prices)])
    priceKeys.forEach((k) => {
      if (pd.base_prices[k] !== cd.base_prices[k]) out.push(`Prezzo base / ${k}: ${pd.base_prices[k] || 0} → ${cd.base_prices[k] || 0}`)
      if (pd.min_prices[k] !== cd.min_prices[k]) out.push(`Prezzo min / ${k}: ${pd.min_prices[k] || 0} → ${cd.min_prices[k] || 0}`)
      if (pd.max_prices[k] !== cd.max_prices[k]) out.push(`Prezzo max / ${k}: ${pd.max_prices[k] || 0} → ${cd.max_prices[k] || 0}`)
    })
    diffCoeffRows('Occupazione', cd.occupation_coefficients, pd.occupation_coefficients, out)
    diffCoeffRows('Anticipo', cd.advance_coefficients, pd.advance_coefficients, out)
    diffCoeffRows('Durata', cd.duration_coefficients, pd.duration_coefficients, out)
    diffCoeffRows('Gap Calendario', cd.calendar_gap_coefficients, pd.calendar_gap_coefficients, out)

    // Named coefficients (tier -> multiplier)
    const diffNamed = (label: string, cur: NamedCoeff[], prev: NamedCoeff[]) => {
      const keys = new Set([...cur.map(c => c.key), ...prev.map(c => c.key)])
      keys.forEach(k => {
        const c = cur.find(x => x.key === k)
        const p = prev.find(x => x.key === k)
        if (!p && c) out.push(`${label}: aggiunta "${c.label}"`)
        else if (p && !c) out.push(`${label}: rimossa "${p.label}"`)
        else if (p && c && (p.coeff !== c.coeff || p.label !== c.label)) out.push(`${label}: "${p.label}" modificato`)
      })
    }
    diffNamed('Stagione', cd.season_coefficients, pd.season_coefficients)
    diffNamed('Tipo Giorno', cd.day_type_coefficients, pd.day_type_coefficients)
    diffNamed('Occupazione Veicolo', cd.vehicle_occupation_coefficients, pd.vehicle_occupation_coefficients)
    diffNamed('Promo', cd.promo_push_coefficients, pd.promo_push_coefficients)

    if (pd.active_promo_level !== cd.active_promo_level) out.push(`Promo attiva: ${pd.active_promo_level || 'nessuna'} → ${cd.active_promo_level || 'nessuna'}`)
    if (pd.operating_mode !== cd.operating_mode) out.push(`Modalità operativa: ${pd.operating_mode} → ${cd.operating_mode}`)

    // Stagione per Mese
    for (let m = 1; m <= 12; m++) {
      const cur = cd.season_by_month?.[String(m)] || ''
      const prev = pd.season_by_month?.[String(m)] || ''
      if (cur !== prev) out.push(`Stagione mese ${m}: ${prev || 'nessuna'} → ${cur || 'nessuna'}`)
    }

    // Special periods (day_type over a range of dates)
    const serializePeriods = (list?: SpecialPeriod[]) =>
      JSON.stringify((list || []).map(p => [p.start_date, p.end_date, p.day_type_key]))
    if (serializePeriods(cd.special_periods) !== serializePeriods(pd.special_periods)) {
      out.push(`Periodi speciali: ${(pd.special_periods || []).length} → ${(cd.special_periods || []).length}`)
    }

    // Per-vehicle revenue targets (list of tiers)
    const allVids = new Set([
      ...Object.keys(cd.vehicle_revenue_targets || {}),
      ...Object.keys(pd.vehicle_revenue_targets || {}),
    ])
    const serializeTiers = (t?: VehicleRevenueTarget) =>
      JSON.stringify((t?.tiers || []).map(x => [x.min_revenue, x.coeff]))
    allVids.forEach(vid => {
      const c = serializeTiers(cd.vehicle_revenue_targets?.[vid])
      const p = serializeTiers(pd.vehicle_revenue_targets?.[vid])
      if (c !== p) {
        const count = (cd.vehicle_revenue_targets?.[vid]?.tiers || []).length
        const prevCount = (pd.vehicle_revenue_targets?.[vid]?.tiers || []).length
        out.push(`Spinta veicolo ${vid} — soglie: ${prevCount} → ${count}`)
      }
    })

    // Occupancy targets
    const targetClasses: (keyof typeof cd.occupancy_targets)[] = ['utilitarie', 'suv_premium', 'luxury']
    const targetWindows: (keyof OccupancyTargets)[] = ['d30plus', 'd15_29', 'd7_14', 'd3_6', 'd0_2']
    targetClasses.forEach(cls => {
      targetWindows.forEach(w => {
        const c = cd.occupancy_targets?.[cls]?.[w]
        const p = pd.occupancy_targets?.[cls]?.[w]
        if (c !== p) out.push(`Target ${cls} / ${w}: ${p || 0}% → ${c || 0}%`)
      })
    })
  }

  // Preventivi
  {
    const cp = current.preventivi
    const pp = saved.preventivi
    if (pp.maggiorazione_pct !== cp.maggiorazione_pct) out.push(`Preventivi: maggiorazione ${pp.maggiorazione_pct}% → ${cp.maggiorazione_pct}%`)
    if (pp.scadenza_default_ore !== cp.scadenza_default_ore) out.push(`Preventivi: scadenza ${pp.scadenza_default_ore}h → ${cp.scadenza_default_ore}h`)
    cp.messaggi.forEach((m) => {
      const prev = pp.messaggi.find((x) => x.key === m.key)
      if (!prev) return
      if (prev.body !== m.body) out.push(`Preventivi / ${m.label}: testo modificato`)
      if (prev.is_enabled !== m.is_enabled) out.push(`Preventivi / ${m.label}: ${m.is_enabled ? 'attivato' : 'disattivato'}`)
    })
  }

  // Cauzioni — now per (category × fascia × scope)
  const allCategoryIds = new Set<string>([
    ...Object.keys(current.deposits || {}),
    ...Object.keys(saved.deposits || {}),
  ])
  allCategoryIds.forEach((catId) => {
    const curCat = (current.deposits as Record<string, DepositsByFascia>)[catId] || {}
    const savedCat = (saved.deposits as Record<string, DepositsByFascia>)[catId] || {}
    const catLabel = current.categories.find(c => c.id === catId)?.label
      || saved.categories.find(c => c.id === catId)?.label
      || catId
    const allFasciaIds = new Set([...Object.keys(curCat), ...Object.keys(savedCat)])
    allFasciaIds.forEach((fid) => {
      ;(['residente', 'non_residente'] as const).forEach((scope) => {
        const cur = curCat[fid]?.[scope] ?? []
        const prev = savedCat[fid]?.[scope] ?? []
        const prefix = `Cauzioni / ${catLabel} / Fascia ${fid} ${scope === 'residente' ? 'Residente' : 'Non Residente'}`
        const savedIds = new Set(prev.map((o) => o.id))
        const curIds = new Set(cur.map((o) => o.id))
        cur.forEach((o) => {
          if (!savedIds.has(o.id)) out.push(`${prefix}: aggiunta "${o.label || 'Nuova opzione'}"`)
        })
        prev.forEach((o) => {
          if (!curIds.has(o.id)) out.push(`${prefix}: rimossa "${o.label}"`)
        })
        cur.forEach((o) => {
          const p = prev.find((x) => x.id === o.id)
          if (!p) return
          if (p.label !== o.label) out.push(`${prefix}: "${p.label}" rinominata in "${o.label}"`)
          if (p.amount !== o.amount) out.push(`${prefix} / ${o.label}: importo €${p.amount} → €${o.amount}`)
          if (p.surcharge_per_day !== o.surcharge_per_day) out.push(`${prefix} / ${o.label}: sovrapprezzo €${p.surcharge_per_day}/g → €${o.surcharge_per_day}/g`)
        })
      })
    })
  })

  // Insurance
  current.insurance.forEach((cat) => {
    const prevCat = saved.insurance.find((c) => c.id === cat.id)
    if (!prevCat) return
    if (prevCat.mode !== cat.mode) {
      out.push(`${cat.label}: modalita cambiata (${prevCat.mode === 'per_fascia' ? 'per fascia' : 'tutte le fasce'} → ${cat.mode === 'per_fascia' ? 'per fascia' : 'tutte le fasce'})`)
    }
    const fasciaIds = new Set([...Object.keys(cat.byFascia), ...Object.keys(prevCat.byFascia)])
    fasciaIds.forEach((fid) => {
      diffInsuranceList(cat.label, `Fascia ${fid}`, cat.byFascia[fid] ?? [], prevCat.byFascia[fid] ?? [], out)
    })
    diffInsuranceList(cat.label, '', cat.all, prevCat.all, out)
  })

  // Penali & Danni — stessa shape (PenaliConfig = Record<categoryId, item[]>),
  // diff condiviso. Senza questo blocco la save bar mostrava "0 modifiche da
  // salvare" anche dopo aver editato un danno o una penale, anche se la save
  // funzionava lo stesso (handleSave include sempre penali+danni nello snapshot).
  diffFeeListConfig('Penali', current.penali, saved.penali, out)
  diffFeeListConfig('Danni', current.danni, saved.danni, out)

  return out
}

/** Diff per PenaliConfig / DanniConfig (Record<categoryId, item[]>). Mostra
    aggiunte / rimozioni / modifiche di label / importo / descrizione / enabled
    per ogni categoria, prefissate da "Penali" o "Danni". */
function diffFeeListConfig(
  prefix: string,
  current: PenaliConfig,
  saved: PenaliConfig,
  out: string[],
): void {
  const categoryIds = new Set([...Object.keys(current || {}), ...Object.keys(saved || {})])
  categoryIds.forEach((catId) => {
    const cur = (current?.[catId] ?? []) as PenaliItem[]
    const prev = (saved?.[catId] ?? []) as PenaliItem[]
    const prevById = new Map(prev.map((p) => [p.id, p]))
    const curById = new Map(cur.map((c) => [c.id, c]))

    cur.forEach((it) => {
      if (!prevById.has(it.id)) {
        out.push(`${prefix} / ${catId}: aggiunto "${it.label || '(senza nome)'}"`)
      }
    })
    prev.forEach((it) => {
      if (!curById.has(it.id)) {
        out.push(`${prefix} / ${catId}: rimosso "${it.label}"`)
      }
    })
    cur.forEach((it) => {
      const p = prevById.get(it.id)
      if (!p) return
      if (p.label !== it.label) out.push(`${prefix} / ${catId}: "${p.label}" rinominato in "${it.label}"`)
      if (p.amount !== it.amount) out.push(`${prefix} / ${catId} / ${it.label}: importo €${p.amount} → €${it.amount}`)
      if ((p.description || '') !== (it.description || '')) out.push(`${prefix} / ${catId} / ${it.label}: descrizione modificata`)
      if ((p.enabled !== false) !== (it.enabled !== false)) {
        out.push(`${prefix} / ${catId} / ${it.label}: ${it.enabled !== false ? 'abilitato' : 'disabilitato'}`)
      }
    })
  })
}

function diffInsuranceList(
  categoryLabel: string,
  scope: string,
  current: InsuranceOption[],
  saved: InsuranceOption[],
  out: string[]
) {
  const prefix = scope ? `${categoryLabel} / ${scope}` : categoryLabel
  const savedIds = new Set(saved.map((o) => o.id))
  const curIds = new Set(current.map((o) => o.id))
  current.forEach((o) => {
    if (!savedIds.has(o.id)) out.push(`${prefix}: aggiunta "${o.name || 'Nuova opzione'}"`)
  })
  saved.forEach((o) => {
    if (!curIds.has(o.id)) out.push(`${prefix}: rimossa "${o.name}"`)
  })
  current.forEach((o) => {
    const prev = saved.find((x) => x.id === o.id)
    if (!prev) return
    if (prev.name !== o.name) out.push(`${prefix}: "${prev.name}" rinominata in "${o.name}"`)
    if (prev.daily_price !== o.daily_price) out.push(`${prefix} / ${o.name}: €/giorno ${prev.daily_price} → ${o.daily_price}`)
    if (prev.mandatory_deposit !== o.mandatory_deposit) out.push(`${prefix} / ${o.name}: deposito ${prev.mandatory_deposit} → ${o.mandatory_deposit}`)
    if ((prev.coverage || '') !== (o.coverage || '')) out.push(`${prefix} / ${o.name}: descrizione sul sito modificata`)
    if (prev.deductible_fixed !== o.deductible_fixed) out.push(`${prefix} / ${o.name}: franchigia ${prev.deductible_fixed} → ${o.deductible_fixed}`)
    if (prev.deductible_percent !== o.deductible_percent) out.push(`${prefix} / ${o.name}: scoperto % ${prev.deductible_percent} → ${o.deductible_percent}`)
    // Franchigie del contratto: senza queste righe la barra diceva "0 modifiche
    // da salvare" dopo averle toccate (la save le scriveva comunque).
    VOCI_FRANCHIGIA.forEach(({ k, label }) => {
      const a = voceFranchigia(prev.franchigie?.[k])
      const b = voceFranchigia(o.franchigie?.[k])
      if (a.eur !== b.eur) out.push(`${prefix} / ${o.name}: ${label} franchigia ${a.eur === '' ? '—' : a.eur} → ${b.eur === '' ? '—' : b.eur}`)
      if (a.perc !== b.perc) out.push(`${prefix} / ${o.name}: ${label} scoperto ${a.perc === '' ? '—' : a.perc} → ${b.perc === '' ? '—' : b.perc}`)
    })
  })
}

/**
 * Etichetta per le sezioni che NON hanno una riga per business.
 *
 * 25/08/2026 (direzione): "se cambio un dato su Noleggio Terra cambia anche su
 * Mare e Aria". Vero per queste sezioni: non stanno nel JSON per business della
 * Centralina ma in tabelle singleton (`cauzioni_config`, `system_alarms`,
 * `client_status`) o sono elenchi di persone condivisi. La riga per business
 * qui non esisterebbe comunque: quello che serve e' dirlo, invece di mostrare
 * un pannello che sembra separato e non lo e'.
 */
function GlobaleBadge({ cosa }: { cosa: string }) {
  return (
    <div className="mb-3 flex items-start gap-2 rounded-lg border border-theme-border bg-theme-bg-tertiary px-3 py-2">
      <span className="shrink-0 mt-[1px] px-1.5 py-0.5 rounded-full bg-theme-bg-secondary border border-theme-border text-[10px] uppercase tracking-wider font-semibold text-theme-text-muted">
        Globale
      </span>
      <p className="text-[11px] leading-snug text-theme-text-secondary">
        {cosa} non si configura per business: quello che cambi qui vale per Terra, Mare, Aria, Soggiorni e Lavaggio.
      </p>
    </div>
  )
}

type ListItem = { id: string; label: string }

function EditableList<T extends ListItem>({
  title,
  subtitle,
  items,
  onChange,
  addLabel,
  placeholderNew,
}: {
  title: string
  subtitle: string
  items: T[]
  onChange: (next: T[]) => void
  addLabel: string
  placeholderNew: string
}) {
  const [newLabel, setNewLabel] = useState('')

  function update(id: string, label: string) {
    onChange(items.map((i) => (i.id === id ? { ...i, label } : i)))
  }
  function remove(id: string) {
    onChange(items.filter((i) => i.id !== id))
  }
  function add() {
    const label = newLabel.trim()
    if (!label) return
    // Genera id leggibile dallo slug del label (es. "Hypercar" → "hypercar"),
    // così il sito usa il NOME inserito dall'admin e non un id random come
    // "kwtcdhvs". Con suffisso numerico se collide con uno esistente.
    const baseSlug = label.toLowerCase().trim()
      .replace(/[^a-z0-9\s-_]/g, '')
      .replace(/[\s-]+/g, '_')
      .replace(/_+/g, '_')
      .replace(/^_|_$/g, '')
      .substring(0, 40) || 'cat'
    let id = baseSlug
    let counter = 1
    while (items.some((i) => i.id === id)) {
      id = `${baseSlug}_${counter++}`
    }
    onChange([...items, { id, label } as T])
    setNewLabel('')
  }

  return (
    <section className="bg-theme-bg-secondary rounded-2xl border border-theme-border shadow-sm overflow-hidden">
      <header className="px-5 pt-5 pb-3">
        <h2 className="text-[17px] font-semibold text-theme-text-primary tracking-tight">
          {title}
        </h2>
        <p className="text-[13px] text-theme-text-secondary mt-0.5">{subtitle}</p>
      </header>

      <ul className="divide-y divide-black/5">
        {items.map((item) => (
          <li key={item.id} className="flex items-center gap-3 px-5 py-3 group">
            <input
              value={item.label}
              onChange={(e) => update(item.id, e.target.value)}
              className="flex-1 bg-transparent outline-none text-[15px] text-theme-text-primary placeholder:text-theme-text-muted focus:bg-theme-bg-primary:bg-theme-bg-secondary/5 rounded-lg px-2 py-1.5 -mx-2 transition-colors"
            />
            <button
              onClick={() => remove(item.id)}
              className="opacity-0 group-hover:opacity-100 focus:opacity-100 flex items-center justify-center w-8 h-8 rounded-full text-[#ff3b30] hover:bg-[#ff3b30]/10 transition-all"
              aria-label="Rimuovi"
            >
              <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6M1 7h22M9 7V4a2 2 0 012-2h2a2 2 0 012 2v3" />
              </svg>
            </button>
          </li>
        ))}
        {items.length === 0 && (
          <li className="px-5 py-6 text-center text-[13px] text-theme-text-secondary">
            Nessun elemento — aggiungine uno qui sotto
          </li>
        )}
      </ul>

      <footer className="px-5 py-3 border-t border-theme-border bg-theme-bg-tertiary flex items-center gap-2">
        <input
          value={newLabel}
          onChange={(e) => setNewLabel(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') add()
          }}
          placeholder={placeholderNew}
          className="flex-1 bg-theme-bg-secondary border border-theme-border rounded-lg px-3 py-2 text-[14px] text-theme-text-primary placeholder:text-theme-text-muted focus:outline-none focus:ring-2 focus:ring-[#007aff]/40"
        />
        <button
          onClick={add}
          disabled={!newLabel.trim()}
          className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg text-[14px] font-medium bg-[#007aff] text-white hover:bg-[#0066d6] disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
        >
          <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.5} d="M12 4v16m8-8H4" />
          </svg>
          {addLabel}
        </button>
      </footer>
    </section>
  )
}

function FasciaList({ items, onChange }: { items: Fascia[]; onChange: (next: Fascia[]) => void }) {
  function patch(id: string, patch: Partial<Fascia>) {
    onChange(items.map((f) => (f.id === id ? { ...f, ...patch } : f)))
  }
  function remove(id: string) {
    onChange(items.filter((f) => f.id !== id))
  }
  function add() {
    onChange([
      ...items,
      {
        id: uid(),
        label: `Fascia ${String.fromCharCode(65 + items.length)}`,
        description: '',
        min_age: '',
        max_age: '',
        min_license_years: '',
      },
    ])
  }

  return (
    <section className="bg-theme-bg-secondary rounded-2xl border border-theme-border shadow-sm overflow-hidden">
      <header className="px-5 pt-5 pb-3">
        <h2 className="text-[17px] font-semibold text-theme-text-primary tracking-tight">
          Fascia
        </h2>
        <p className="text-[13px] text-theme-text-secondary mt-0.5">
          Fasce conducente — eta e anni di patente
        </p>
      </header>

      <ul className="divide-y divide-black/5">
        {items.map((f) => (
          <li key={f.id} className="p-5 group">
            <div className="flex items-start gap-3 mb-4">
              <input
                value={f.label}
                onChange={(e) => patch(f.id, { label: e.target.value })}
                className="flex-1 bg-transparent outline-none text-[17px] font-semibold text-theme-text-primary placeholder:text-theme-text-muted focus:bg-theme-bg-primary:bg-theme-bg-secondary/5 rounded-lg px-2 py-1 -mx-2 transition-colors"
                placeholder="Nome fascia"
              />
              <button
                onClick={() => remove(f.id)}
                className="opacity-0 group-hover:opacity-100 focus:opacity-100 flex items-center justify-center w-8 h-8 rounded-full text-[#ff3b30] hover:bg-[#ff3b30]/10 transition-all"
                aria-label="Rimuovi"
              >
                <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6M1 7h22M9 7V4a2 2 0 012-2h2a2 2 0 012 2v3" />
                </svg>
              </button>
            </div>

            <input
              value={f.description}
              onChange={(e) => patch(f.id, { description: e.target.value })}
              placeholder="Descrizione (es. Conducente esperto)"
              className="w-full bg-transparent outline-none text-[14px] text-theme-text-secondary placeholder:text-theme-text-muted focus:bg-theme-bg-primary:bg-theme-bg-secondary/5 rounded-lg px-2 py-1.5 -mx-2 mb-4 transition-colors"
            />

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <NumberField
                label="Eta minima"
                value={f.min_age}
                onChange={(v) => patch(f.id, { min_age: v })}
                suffix="anni"
              />
              <NumberField
                label="Eta massima"
                value={f.max_age}
                onChange={(v) => patch(f.id, { max_age: v })}
                suffix="anni"
              />
              <NumberField
                label="Patente da almeno"
                value={f.min_license_years}
                onChange={(v) => patch(f.id, { min_license_years: v })}
                suffix="anni"
              />
            </div>
          </li>
        ))}
        {items.length === 0 && (
          <li className="px-5 py-6 text-center text-[13px] text-theme-text-secondary">
            Nessuna fascia configurata
          </li>
        )}
      </ul>

      <footer className="px-5 py-3 border-t border-theme-border bg-theme-bg-tertiary">
        <button
          onClick={add}
          className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg text-[14px] font-medium bg-[#007aff] text-white hover:bg-[#0066d6] transition-colors"
        >
          <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.5} d="M12 4v16m8-8H4" />
          </svg>
          Aggiungi fascia
        </button>
      </footer>
    </section>
  )
}

function NumberField({
  label,
  value,
  onChange,
  suffix,
}: {
  label: string
  value: number | ''
  onChange: (v: number | '') => void
  suffix?: string
}) {
  return (
    <label className="block">
      <span className="block text-[12px] font-medium text-theme-text-secondary mb-1">
        {label}
      </span>
      <div className="relative">
        <input
          type="number"
          min={0}
          value={value}
          onChange={(e) => {
            const v = e.target.value
            onChange(v === '' ? '' : Number(v))
          }}
          className="w-full bg-theme-bg-secondary border border-theme-border rounded-lg px-3 py-2 pr-14 text-[14px] text-theme-text-primary focus:outline-none focus:ring-2 focus:ring-[#007aff]/40"
        />
        {suffix && (
          <span className="absolute right-3 top-1/2 -translate-y-1/2 text-[12px] text-theme-text-muted pointer-events-none">
            {suffix}
          </span>
        )}
      </div>
    </label>
  )
}

// ========== ASSICURAZIONI (Punto 2) ==========

/**
 * Franchigie stampate sul contratto, una riga per garanzia, con i DUE valori
 * della tabella "FRANCHIGIE E ASSICURAZIONI": franchigia in euro e scoperto in
 * percentuale. Sono legate alla SINGOLA opzione assicurativa: il cliente
 * sceglie il suo Kasko al booking e il contratto stampa la lista di QUELLA
 * opzione, per quella categoria e quella fascia. Casella vuota = cella vuota.
 *
 * La riga "Kasko" della tabella NON sta qui: sono i campi Franchigia €/
 * Scoperto % che l'opzione ha gia', cosi' lo stesso numero non si scrive due
 * volte.
 */
type FranchigiaVoce = { eur: number | ''; perc: number | '' }

type FranchigieContratto = {
  incendio: FranchigiaVoce
  furto: FranchigiaVoce
  eventi_naturali: FranchigiaVoce
  eventi_sociopolitici: FranchigiaVoce
  atti_vandalici: FranchigiaVoce
}

type InsuranceOption = {
  id: string
  name: string
  daily_price: number | ''
  mandatory_deposit: number | ''
  deductible_fixed: number | ''
  deductible_percent: number | ''
  /** 08/09/2026: franchigie per garanzia, stampate sul contratto. */
  franchigie?: FranchigieContratto
  /** 20/09/2026 (direzione): descrizione della copertura come e' scritta nel
   *  contratto. Il sito la mostra sotto il nome della Kasko al posto della
   *  frase fissa che aveva in codice: cosi' cio' che il cliente legge quando
   *  sceglie e cio' che firma dicono la stessa cosa. Vuoto = frase standard. */
  coverage?: string
  // 2026-05-15: ON/OFF toggle. When false l'opzione non appare in nuove
  // prenotazioni / preventivi (admin + website). Default true per
  // backwards compat (entries seedate prima del flag = sempre attive).
  is_active?: boolean
}

type Mode = 'per_fascia' | 'all_tiers'

type InsuranceCategoryConfig = {
  id: string
  label: string
  mode: Mode
  byFascia: Record<string, InsuranceOption[]> // keyed by fascia.id
  all: InsuranceOption[]
}

const INITIAL_INSURANCE: InsuranceCategoryConfig[] = []

// Nessuna assicurazione di fabbrica: le voci le crea la direzione qui in
// Centralina Pro > Assicurazioni. Prima c'era un elenco scritto nel codice
// (RCA / Kasko Base / Black / Signature / DR7 con i loro prezzi): su ogni
// business nuovo ricompariva da solo, e nel form prenotazione arrivavano
// listini che nessuno aveva mai configurato.

// ========== RICERCA VEICOLO -> CATEGORIA ==========
// 11/10/2026 (richiesta direzione): in ogni sezione di Centralina Pro che
// lavora per categoria si puo' cercare una macchina per nome o targa e vedere
// subito in quale categoria sta — chi non ricorda la categoria di un veicolo
// non deve aprire le schede una per una.

let cacheVeicoliFlotta: Promise<FleetVehicle[]> | null = null
function caricaVeicoliFlotta(): Promise<FleetVehicle[]> {
  if (!cacheVeicoliFlotta) {
    cacheVeicoliFlotta = (async () => {
      const { data, error } = await supabase
        .from('vehicles')
        .select('id, display_name, daily_rate, category, plate')
        .neq('status', 'retired')
        .order('display_name')
      if (error) {
        cacheVeicoliFlotta = null
        return []
      }
      return (data as FleetVehicle[]) || []
    })()
  }
  return cacheVeicoliFlotta
}

type RicercaVeicolo = {
  ricerca: string
  setRicerca: (v: string) => void
  /** Tutta la flotta (vehicles, esclusi i ritirati): alimenta i suggerimenti. */
  veicoli: FleetVehicle[]
  attiva: boolean
  veicoliTrovati: FleetVehicle[]
  /** id (come scritti nella lista categorie) delle categorie che corrispondono. */
  categorieTrovate: Set<string>
  labelCategoria: (raw: string | null) => string
  idCategoria: (raw: string | null) => string | null
}

function useRicercaVeicolo(categorie: { id: string; label: string }[]): RicercaVeicolo {
  const [ricerca, setRicerca] = useState('')
  const [veicoli, setVeicoli] = useState<FleetVehicle[]>([])
  useEffect(() => {
    let cancelled = false
    caricaVeicoliFlotta().then((v) => {
      if (!cancelled) setVeicoli(v)
    })
    return () => {
      cancelled = true
    }
  }, [])

  // supercars <-> exotic: stesso alias di Prezzi Veicoli.
  const idCategoria = (raw: string | null): string | null => {
    const id = (raw ?? '').toLowerCase()
    const trova = (x: string) => categorie.find((c) => c.id.toLowerCase() === x)?.id ?? null
    return trova(id) ?? (id === 'exotic' ? trova('supercars') : id === 'supercars' ? trova('exotic') : null)
  }
  const labelCategoria = (raw: string | null): string => {
    const id = idCategoria(raw)
    return categorie.find((c) => c.id === id)?.label ?? (raw ? `${raw} (non configurata)` : 'senza categoria')
  }

  const q = ricerca.trim().toLowerCase()
  const qTarga = q.replace(/\s/g, '')
  const veicoliTrovati = q
    ? veicoli.filter(
        (v) =>
          (v.display_name ?? '').toLowerCase().includes(q) ||
          (qTarga !== '' && (v.plate ?? '').toLowerCase().replace(/\s/g, '').includes(qTarga))
      )
    : []
  const categorieTrovate = new Set<string>()
  for (const v of veicoliTrovati) {
    const id = idCategoria(v.category)
    if (id) categorieTrovate.add(id)
  }
  if (q) for (const c of categorie) if (c.label.toLowerCase().includes(q)) categorieTrovate.add(c.id)

  return { ricerca, setRicerca, veicoli, attiva: q !== '', veicoliTrovati, categorieTrovate, labelCategoria, idCategoria }
}

function CampoRicercaVeicolo({ rv }: { rv: RicercaVeicolo }) {
  const listId = useId()
  // Un suggerimento per nome: le macchine con lo stesso modello portano
  // comunque alla stessa categoria, la targa resta cercabile a mano.
  const nomi = Array.from(new Set(rv.veicoli.map((v) => v.display_name).filter(Boolean)))
  return (
    <>
      <input
        type="search"
        list={listId}
        value={rv.ricerca}
        onChange={(e) => rv.setRicerca(e.target.value)}
        placeholder="Cerca macchina..."
        className="pointer-events-auto flex-1 min-w-[180px] max-w-xs bg-theme-bg-secondary border border-theme-border rounded-lg px-3 py-1.5 text-[13px] text-theme-text-primary placeholder:text-theme-text-muted focus:outline-none focus:ring-2 focus:ring-[#007aff]/40"
      />
      <datalist id={listId}>
        {nomi.map((n) => <option key={n} value={n} />)}
      </datalist>
    </>
  )
}

/** Elenco "veicolo · targa -> categoria". Con onScegli il chip apre la categoria. */
function RisultatiRicercaVeicolo({ rv, onScegli }: { rv: RicercaVeicolo; onScegli?: (categoriaId: string) => void }) {
  if (!rv.attiva) return null
  if (rv.veicoliTrovati.length === 0) {
    return rv.categorieTrovate.size === 0
      ? <p className="mt-3 text-[13px] text-theme-text-muted">Nessun veicolo trovato.</p>
      : null
  }
  return (
    <div className="mt-3 flex flex-wrap gap-2 pointer-events-auto">
      {rv.veicoliTrovati.slice(0, 12).map((v) => {
        const catId = rv.idCategoria(v.category)
        const testo = (
          <>
            <span className="text-theme-text-primary font-medium">{v.display_name}</span>
            {v.plate ? ` · ${v.plate}` : ''} → {rv.labelCategoria(v.category)}
          </>
        )
        return onScegli && catId ? (
          <button
            key={v.id}
            type="button"
            onClick={() => onScegli(catId)}
            className="text-[12px] px-2 py-1 rounded-lg border border-theme-border text-theme-text-secondary hover:bg-theme-bg-hover"
          >
            {testo}
          </button>
        ) : (
          <span key={v.id} className="text-[12px] px-2 py-1 rounded-lg border border-theme-border text-theme-text-secondary">
            {testo}
          </span>
        )
      })}
      {rv.veicoliTrovati.length > 12 && (
        <span className="text-[12px] px-2 py-1 text-theme-text-muted">+{rv.veicoliTrovati.length - 12} altri</span>
      )}
    </div>
  )
}

function AssicurazioniSection({
  insurance,
  setInsurance,
  fasce,
}: {
  insurance: InsuranceCategoryConfig[]
  fasce: Fascia[]
  setInsurance: (next: InsuranceCategoryConfig[]) => void
}) {
  const config = insurance

  function updateCategory(id: string, patch: Partial<InsuranceCategoryConfig>) {
    setInsurance(config.map((c) => (c.id === id ? { ...c, ...patch } : c)))
  }

  // Ricerca per veicolo: i prezzi sono per categoria, quindi chi cerca
  // "Ferrari" deve vedere la scheda della categoria in cui sta la Ferrari.
  const rv = useRicercaVeicolo(config)
  const visibili = rv.attiva ? config.filter((c) => rv.categorieTrovate.has(c.id)) : config

  return (
    <div className="space-y-6">
      <div>
        <div className="flex items-center gap-3 flex-wrap">
          <h2 className="text-[22px] font-semibold tracking-tight text-theme-text-primary">
            Prezzi Assicurazioni
          </h2>
          <CampoRicercaVeicolo rv={rv} />
        </div>
        <p className="text-[14px] text-theme-text-secondary mt-1">
          Per categoria e fascia conducente
        </p>
        <RisultatiRicercaVeicolo rv={rv} />
      </div>

      {rv.attiva && visibili.length === 0 && (
        <p className="text-center text-[13px] text-theme-text-secondary py-6">
          {rv.veicoliTrovati.length > 0
            ? 'Il veicolo trovato non ha una categoria con prezzi assicurazione configurati.'
            : 'Nessun veicolo trovato.'}
        </p>
      )}

      {visibili.map((cat) => (
        <InsuranceCategoryCard
          key={cat.id}
          category={cat}
          fasce={fasce}
          onChange={(patch) => updateCategory(cat.id, patch)}
        />
      ))}
    </div>
  )
}

function InsuranceCategoryCard({
  category,
  fasce,
  onChange,
}: {
  category: InsuranceCategoryConfig
  fasce: Fascia[]
  onChange: (patch: Partial<InsuranceCategoryConfig>) => void
}) {
  return (
    <section className="bg-theme-bg-secondary rounded-2xl border border-theme-border shadow-sm overflow-hidden">
      <header className="px-5 pt-5 pb-4 flex items-center justify-between gap-4 flex-wrap">
        <h3 className="text-[17px] font-semibold text-theme-text-primary tracking-tight">
          {category.label}
        </h3>
        <label className="flex items-center gap-2 text-[13px] text-theme-text-secondary">
          <span>Modalita</span>
          <select
            value={category.mode}
            onChange={(e) => onChange({ mode: e.target.value as Mode })}
            className="bg-theme-bg-secondary border border-theme-border rounded-lg px-3 py-1.5 text-[13px] text-theme-text-primary focus:outline-none focus:ring-2 focus:ring-[#007aff]/40"
          >
            <option value="per_fascia">Per fascia (separata)</option>
            <option value="all_tiers">Uguale per tutte le fasce</option>
          </select>
        </label>
      </header>

      {category.mode === 'per_fascia' ? (
        <div className="divide-y divide-black/5 border-t border-theme-border">
          {fasce.map((f) => (
            <InsuranceList
              key={f.id}
              heading={`${f.label}${f.description ? ` — ${f.description}` : ''}`}
              items={category.byFascia[f.id] ?? []}
              onChange={(next) =>
                onChange({ byFascia: { ...category.byFascia, [f.id]: next } })
              }
            />
          ))}
          {fasce.length === 0 && (
            <p className="px-5 py-6 text-center text-[13px] text-theme-text-secondary">
              Nessuna fascia configurata. Aggiungine una in "Categorie & Fascia".
            </p>
          )}
        </div>
      ) : (
        <div className="border-t border-theme-border">
          <InsuranceList
            heading="Stesse opzioni per tutte le fasce"
            items={category.all}
            onChange={(next) => onChange({ all: next })}
          />
        </div>
      )}
    </section>
  )
}

function InsuranceList({
  heading,
  items,
  onChange,
}: {
  heading: string
  items: InsuranceOption[]
  onChange: (next: InsuranceOption[]) => void
}) {
  function patch(id: string, p: Partial<InsuranceOption>) {
    onChange(items.map((i) => (i.id === id ? { ...i, ...p } : i)))
  }
  function remove(id: string) {
    onChange(items.filter((i) => i.id !== id))
  }
  function add() {
    onChange([
      ...items,
      { id: uid(), name: 'Nuova opzione', daily_price: 0, mandatory_deposit: 0, deductible_fixed: 0, deductible_percent: 0, is_active: true },
    ])
  }

  return (
    <div className="p-5">
      <p className="text-[13px] font-medium text-theme-text-secondary mb-4">{heading}</p>

      <div className="space-y-3">
        {items.map((opt) => (
          <div
            key={opt.id}
            className="rounded-xl border border-black/[0.06] bg-theme-bg-tertiary p-4 group"
          >
            <div className="flex items-center gap-3 mb-3">
              <input
                value={opt.name}
                onChange={(e) => patch(opt.id, { name: e.target.value })}
                placeholder="Nome opzione"
                className="flex-1 bg-transparent outline-none text-[15px] font-semibold text-theme-text-primary placeholder:text-theme-text-muted focus:bg-theme-bg-secondary:bg-theme-bg-secondary/5 rounded-lg px-2 py-1 -mx-2 transition-colors"
              />
              {/* ON/OFF toggle: se OFF l'opzione non appare in nuove
                  prenotazioni/preventivi (admin + website). */}
              <button
                type="button"
                onClick={() => patch(opt.id, { is_active: !(opt.is_active !== false) })}
                className={`relative inline-flex h-6 w-11 items-center rounded-full transition-colors ${(opt.is_active !== false) ? 'bg-emerald-500' : 'bg-gray-300'}`}
                aria-label={(opt.is_active !== false) ? 'Disattiva opzione' : 'Attiva opzione'}
                title={(opt.is_active !== false) ? 'ON — appare nei booking' : 'OFF — nascosta dai nuovi booking'}
              >
                <span className={`inline-block h-5 w-5 transform rounded-full bg-white transition-transform ${(opt.is_active !== false) ? 'translate-x-5' : 'translate-x-1'}`}/>
              </button>
              <button
                onClick={() => remove(opt.id)}
                className="opacity-0 group-hover:opacity-100 focus:opacity-100 flex items-center justify-center w-8 h-8 rounded-full text-[#ff3b30] hover:bg-[#ff3b30]/10 transition-all"
                aria-label="Rimuovi"
              >
                <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6M1 7h22M9 7V4a2 2 0 012-2h2a2 2 0 012 2v3" />
                </svg>
              </button>
            </div>

            {/* Franchigia e scoperto NON stanno piu' qui: si scrivono nella
                tabella qui sotto, sulla riga dell'opzione, insieme alle altre
                garanzie. Erano le stesse due caselle scritte due volte. */}
            <div className="grid grid-cols-2 gap-3">
              <FieldBox label="€ / giorno" value={opt.daily_price} onChange={(v) => patch(opt.id, { daily_price: v })} />
              <FieldBox label="Deposito €" value={opt.mandatory_deposit} onChange={(v) => patch(opt.id, { mandatory_deposit: v })} />
            </div>

            {/* 20/09/2026 (direzione): la descrizione che il cliente legge sul
                sito quando sceglie la Kasko. Va scritta come nel contratto. */}
            <label className="block mt-3">
              <span className="block text-[11px] uppercase tracking-wider text-theme-text-secondary mb-1">
                Descrizione sul sito (come nel contratto)
              </span>
              <textarea
                rows={2}
                value={opt.coverage ?? ''}
                onChange={(e) => patch(opt.id, { coverage: e.target.value })}
                placeholder="RCA - Furto (solo in caso di restituzione chiave, altrimenti 100% del valore del veicolo) - Atti vandalici - Agenti atmosferici - Incendio - Danni & distruzione totale"
                className="w-full bg-theme-bg-secondary border border-theme-border rounded-lg px-3 py-2 text-[13px] text-theme-text-primary focus:outline-none focus:ring-2 focus:ring-[#007aff]/40"
              />
              <span className="block text-[11px] text-theme-text-secondary mt-1">
                Lasciando vuoto il sito mostra la frase standard. La riga "Da risarcire" resta calcolata da franchigia e scoperto.
              </span>
            </label>

            {/* 08/09/2026: franchigie per garanzia + testo Kasko, stampati sul
                contratto. Stanno sulla singola opzione perche' il contratto
                deve riportare la lista della Kasko scelta al booking, per
                questa categoria e questa fascia. */}
            <FranchigieContrattoBox
              value={opt.franchigie}
              nomeOpzione={opt.name}
              kaskoEur={opt.deductible_fixed}
              kaskoPerc={opt.deductible_percent}
              onChange={(franchigie) => patch(opt.id, { franchigie })}
              onKasko={(campo, v) => patch(opt.id, { [campo]: v })}
            />
          </div>
        ))}
        {items.length === 0 && (
          <p className="text-center text-[13px] text-theme-text-secondary py-4">
            Nessuna opzione
          </p>
        )}
      </div>

      <button
        onClick={add}
        className="mt-4 inline-flex items-center gap-1.5 text-[13px] font-medium text-[#007aff] hover:text-[#0066d6] transition-colors"
      >
        <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.5} d="M12 4v16m8-8H4" />
        </svg>
        Aggiungi opzione
      </button>
    </div>
  )
}

/**
 * Le franchigie che finiscono sul contratto, una casella per garanzia, piu' il
 * testo libero della Kasko. Chiuso di default: la maggior parte delle volte si
 * lavora sui prezzi, non sulle franchigie.
 */
const VOCI_FRANCHIGIA: ReadonlyArray<{ k: keyof FranchigieContratto; label: string }> = [
  { k: 'incendio', label: 'Incendio' },
  { k: 'furto', label: 'Furto' },
  { k: 'eventi_naturali', label: 'Eventi naturali' },
  { k: 'eventi_sociopolitici', label: 'Eventi sociopolitici' },
  { k: 'atti_vandalici', label: 'Atti vandalici' },
]

const VOCE_VUOTA: FranchigiaVoce = { eur: '', perc: '' }

/**
 * Normalizza una voce salvata: la prima versione (08/09/2026, mattina) teneva
 * solo il numero in euro. Una config vecchia non deve rompere la scheda.
 */
function voceFranchigia(raw: unknown): FranchigiaVoce {
  if (typeof raw === 'number') return { eur: raw, perc: '' }
  if (raw && typeof raw === 'object') {
    const o = raw as { eur?: unknown; perc?: unknown }
    return {
      eur: typeof o.eur === 'number' ? o.eur : '',
      perc: typeof o.perc === 'number' ? o.perc : '',
    }
  }
  return { ...VOCE_VUOTA }
}

function franchigieComplete(raw: unknown): FranchigieContratto {
  const o = (raw || {}) as Record<string, unknown>
  return {
    incendio: voceFranchigia(o.incendio),
    furto: voceFranchigia(o.furto),
    eventi_naturali: voceFranchigia(o.eventi_naturali),
    eventi_sociopolitici: voceFranchigia(o.eventi_sociopolitici),
    atti_vandalici: voceFranchigia(o.atti_vandalici),
  }
}

/**
 * La tabella "FRANCHIGIE E ASSICURAZIONI" del contratto, riga per riga.
 * Chiuso di default: la maggior parte delle volte si lavora sui prezzi.
 */
function FranchigieContrattoBox({
  value,
  nomeOpzione,
  kaskoEur,
  kaskoPerc,
  onChange,
  onKasko,
}: {
  value?: FranchigieContratto
  /** Nome dell'opzione: e' quello che il contratto stampa accanto a "Kasko". */
  nomeOpzione?: string
  kaskoEur: number | ''
  kaskoPerc: number | ''
  onChange: (v: FranchigieContratto) => void
  /** L'ultima riga scrive sui campi dell'opzione, non nelle franchigie. */
  onKasko: (campo: 'deductible_fixed' | 'deductible_percent', v: number | '') => void
}) {
  const cur = franchigieComplete(value)
  const compilate = VOCI_FRANCHIGIA.filter(v => cur[v.k].eur !== '' || cur[v.k].perc !== '').length
  const [aperto, setAperto] = useState(false)
  return (
    <div className="mt-3 border-t border-black/[0.06] pt-3">
      <button
        type="button"
        onClick={() => setAperto(a => !a)}
        className="flex items-center gap-2 text-[12px] font-medium text-theme-text-secondary hover:text-theme-text-primary transition-colors"
      >
        <span className={`inline-block transition-transform ${aperto ? 'rotate-90' : ''}`}>›</span>
        Franchigie del contratto
        <span className="text-theme-text-muted">
          {compilate > 0 ? `${compilate}/${VOCI_FRANCHIGIA.length} garanzie` : 'non compilate'}
        </span>
      </button>
      {aperto && (
        <div className="mt-3 space-y-2">
          <p className="text-[11px] text-theme-text-muted">
            La tabella "Franchigie e assicurazioni" del contratto: franchigia in euro e scoperto in percentuale, riga per riga.
            Vengono stampate quando il cliente sceglie QUESTA opzione.
          </p>
          <div className="grid grid-cols-[1fr_auto_auto] gap-x-3 gap-y-2 items-center">
            <span className="text-[11px] uppercase tracking-wide text-theme-text-muted">Garanzia</span>
            <span className="text-[11px] uppercase tracking-wide text-theme-text-muted text-right w-24">Franchigia €</span>
            <span className="text-[11px] uppercase tracking-wide text-theme-text-muted text-right w-24">Scoperto %</span>
            {VOCI_FRANCHIGIA.map(({ k, label }) => (
              <Fragment key={k}>
                <span className="text-[13px] text-theme-text-primary">{label}</span>
                <NumeroCella value={cur[k].eur} onChange={(v) => onChange({ ...cur, [k]: { ...cur[k], eur: v } })} />
                <NumeroCella value={cur[k].perc} onChange={(v) => onChange({ ...cur, [k]: { ...cur[k], perc: v } })} />
              </Fragment>
            ))}
            {/* L'ultima riga e' l'opzione stessa: si scrive qui come tutte le
                altre. Il nome e' quello dell'opzione, come il contratto lo
                stampa nella casella accanto alla parola "Kasko". */}
            <span className="text-[13px] text-theme-text-primary">{nomeOpzione?.trim() || '—'}</span>
            <NumeroCella value={kaskoEur} onChange={(v) => onKasko('deductible_fixed', v)} />
            <NumeroCella value={kaskoPerc} onChange={(v) => onKasko('deductible_percent', v)} />
          </div>
          <p className="text-[11px] text-theme-text-muted">
            Sul contratto, accanto a &quot;Kasko&quot;, viene stampato il nome dell&apos;opzione scelta dal cliente.
          </p>
        </div>
      )}
    </div>
  )
}

/** Casella numerica stretta per le celle della tabella franchigie. */
function NumeroCella({ value, onChange }: { value: number | ''; onChange: (v: number | '') => void }) {
  return (
    <input
      type="number"
      min={0}
      value={value}
      onChange={(e) => {
        const v = e.target.value
        onChange(v === '' ? '' : Number(v))
      }}
      className="w-24 bg-theme-bg-secondary border border-theme-border rounded-lg px-3 py-2 text-[14px] text-right tabular-nums text-theme-text-primary focus:outline-none focus:ring-2 focus:ring-[#007aff]/40"
    />
  )
}

function FieldBox({
  label,
  value,
  onChange,
}: {
  label: string
  value: number | ''
  onChange: (v: number | '') => void
}) {
  return (
    <label className="block">
      <span className="block text-[11px] font-medium uppercase tracking-wide text-theme-text-muted mb-1">
        {label}
      </span>
      <input
        type="number"
        min={0}
        value={value}
        onChange={(e) => {
          const v = e.target.value
          onChange(v === '' ? '' : Number(v))
        }}
        className="w-full bg-theme-bg-secondary border border-theme-border rounded-lg px-3 py-2 text-[14px] text-right tabular-nums text-theme-text-primary focus:outline-none focus:ring-2 focus:ring-[#007aff]/40"
      />
    </label>
  )
}

// ========== KM & SFORO (Punto 3) ==========

function KmSforoSection({
  km,
  setKm,
}: {
  km: KmConfig[]
  setKm: (next: KmConfig[]) => void
}) {
  const rvKm = useRicercaVeicolo(km)
  function patch(id: string, p: Partial<KmConfig>) {
    setKm(km.map((k) => (k.id === id ? { ...k, ...p } : k)))
  }
  function patchDay(id: string, day: string, value: number | '') {
    const target = km.find((k) => k.id === id)
    if (!target) return
    setKm(km.map((k) => (k.id === id ? { ...k, table: { ...k.table, [day]: value } } : k)))
  }

  const dayKeys = ['1', '2', '3', '4', '5']

  return (
    <div className="space-y-6">
      <div>
        <div className="flex items-center gap-3 flex-wrap">
          <h2 className="text-[22px] font-semibold tracking-tight text-theme-text-primary">
            Km & Sforo
          </h2>
          <CampoRicercaVeicolo rv={rvKm} />
        </div>
        <p className="text-[14px] text-theme-text-secondary mt-1">
          Km inclusi per giorno, sforo e prezzo km illimitati per categoria
        </p>
        <RisultatiRicercaVeicolo rv={rvKm} />
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-5">
        {(rvKm.attiva ? km.filter((c) => rvKm.categorieTrovate.has(c.id)) : km).map((cat) => (
          <section
            key={cat.id}
            className="bg-theme-bg-secondary rounded-2xl border border-theme-border shadow-sm overflow-hidden flex flex-col"
          >
            <header className="px-5 pt-5 pb-3">
              <h3 className="text-[17px] font-semibold text-theme-text-primary tracking-tight">
                {cat.label}
              </h3>
            </header>

            <div className="px-5 pb-4">
              <p className="text-[11px] font-medium uppercase tracking-wide text-theme-text-muted mb-2">
                Km inclusi per giorno
              </p>
              <div className="space-y-2">
                {dayKeys.map((d) => (
                  <div key={d} className="flex items-center gap-3">
                    <span className="w-14 text-[13px] text-theme-text-secondary">
                      {d} {d === '1' ? 'giorno' : 'giorni'}
                    </span>
                    <div className="flex-1 relative">
                      <input
                        type="number"
                        min={0}
                        value={cat.table[d] ?? ''}
                        onChange={(e) => {
                          const v = e.target.value
                          patchDay(cat.id, d, v === '' ? '' : Number(v))
                        }}
                        className="w-full bg-theme-bg-primary border border-theme-border rounded-lg px-3 py-2 pr-10 text-[14px] text-right tabular-nums text-theme-text-primary focus:outline-none focus:ring-2 focus:ring-[#007aff]/40"
                      />
                      <span className="absolute right-3 top-1/2 -translate-y-1/2 text-[12px] text-theme-text-muted pointer-events-none">
                        km
                      </span>
                    </div>
                  </div>
                ))}
                <div className="flex items-center gap-3 pt-2 border-t border-black/[0.06] mt-2">
                  <span className="w-14 text-[13px] text-theme-text-secondary">
                    + giorno
                  </span>
                  <div className="flex-1 relative">
                    <input
                      type="number"
                      min={0}
                      value={cat.extraPerDay}
                      onChange={(e) => {
                        const v = e.target.value
                        patch(cat.id, { extraPerDay: v === '' ? '' : Number(v) })
                      }}
                      className="w-full bg-theme-bg-primary border border-theme-border rounded-lg px-3 py-2 pr-10 text-[14px] text-right tabular-nums text-theme-text-primary focus:outline-none focus:ring-2 focus:ring-[#007aff]/40"
                    />
                    <span className="absolute right-3 top-1/2 -translate-y-1/2 text-[12px] text-theme-text-muted pointer-events-none">
                      km
                    </span>
                  </div>
                </div>
              </div>
            </div>

            <div className="px-5 py-4 border-t border-black/[0.06] bg-theme-bg-tertiary">
              <label className="block">
                <span className="block text-[11px] font-medium uppercase tracking-wide text-theme-text-muted mb-2">
                  Sforo (€ per km oltre il limite)
                </span>
                <div className="relative">
                  <span className="absolute left-3 top-1/2 -translate-y-1/2 text-[14px] text-theme-text-muted pointer-events-none">
                    €
                  </span>
                  <MoneyInput
                    min={0}
                    value={cat.sforo}
                    onChange={(__v: string) => {
                      const v = __v
                      patch(cat.id, { sforo: v === '' ? '' : Number(v) })
                    }}
                    className="w-full bg-theme-bg-secondary border border-theme-border rounded-lg pl-7 pr-14 py-2 text-[14px] text-right tabular-nums text-theme-text-primary focus:outline-none focus:ring-2 focus:ring-[#007aff]/40"
                  />
                  <span className="absolute right-3 top-1/2 -translate-y-1/2 text-[12px] text-theme-text-muted pointer-events-none">
                    /km
                  </span>
                </div>
              </label>
            </div>

            <div className="px-5 py-4 border-t border-black/[0.06] mt-auto space-y-3">
              {/* Label + ON/OFF toggle */}
              <div className="flex items-center justify-between">
                <p className="text-[12px] font-semibold text-theme-text-primary">
                  Km illimitati — prezzo al giorno
                </p>
                <button
                  type="button"
                  onClick={() => patch(cat.id, { unlimitedKm_enabled: !(cat.unlimitedKm_enabled !== false) })}
                  className={`relative inline-flex h-5 w-9 items-center rounded-full transition-colors ${(cat.unlimitedKm_enabled !== false) ? 'bg-emerald-500' : 'bg-gray-300'}`}
                  title={(cat.unlimitedKm_enabled !== false) ? 'ON — opzione disponibile nei booking' : 'OFF — nascosta dai nuovi booking'}
                >
                  <span className={`inline-block h-4 w-4 transform rounded-full bg-white transition-transform ${(cat.unlimitedKm_enabled !== false) ? 'translate-x-4' : 'translate-x-1'}`}/>
                </button>
              </div>

              {/* Toggle full-width — le due opzioni sono equiparate visivamente */}
              <div className="grid grid-cols-2 bg-gray-100 rounded-lg p-0.5 text-[12px] font-medium">
                <button
                  type="button"
                  onClick={() => patch(cat.id, { unlimitedMode: 'all_tiers' })}
                  className={`py-1.5 rounded-md transition-colors ${
                    (cat.unlimitedMode || 'all_tiers') === 'all_tiers'
                      ? 'bg-theme-bg-secondary shadow-sm text-theme-text-primary'
                      : 'text-theme-text-secondary hover:text-theme-text-primary'
                  }`}
                >Tutte le fasce</button>
                <button
                  type="button"
                  onClick={() => patch(cat.id, { unlimitedMode: 'per_fascia' })}
                  className={`py-1.5 rounded-md transition-colors ${
                    cat.unlimitedMode === 'per_fascia'
                      ? 'bg-theme-bg-secondary shadow-sm text-theme-text-primary'
                      : 'text-theme-text-secondary hover:text-theme-text-primary'
                  }`}
                >Per fascia</button>
              </div>

              {(cat.unlimitedMode || 'all_tiers') === 'all_tiers' ? (
                <div className="relative">
                  <span className="absolute left-3 top-1/2 -translate-y-1/2 text-[16px] font-medium text-theme-text-secondary pointer-events-none">€</span>
                  <MoneyInput
                    min={0}
                    placeholder="0"
                    value={cat.unlimitedPerDay}
                    onChange={(__v: string) => {
                      const v = __v
                      patch(cat.id, { unlimitedPerDay: v === '' ? '' : Number(v) })
                    }}
                    className="w-full bg-theme-bg-secondary border border-theme-border rounded-lg pl-8 pr-20 py-3 text-[18px] font-semibold text-right tabular-nums text-theme-text-primary focus:outline-none focus:ring-2 focus:ring-[#007aff]/40"
                  />
                  <span className="absolute right-3 top-1/2 -translate-y-1/2 text-[12px] text-theme-text-muted pointer-events-none">/giorno</span>
                </div>
              ) : (
                <div className="space-y-2">
                  {['A', 'B'].map((fid) => {
                    const val = cat.unlimitedByFascia?.[fid] ?? ''
                    return (
                      <div key={fid} className="space-y-1">
                        <label className="block text-[11px] font-semibold uppercase tracking-wide text-theme-text-secondary">
                          Fascia {fid}
                        </label>
                        <div className="relative">
                          <span className="absolute left-3 top-1/2 -translate-y-1/2 text-[16px] font-medium text-theme-text-secondary pointer-events-none">€</span>
                          <MoneyInput
                            min={0}
                            placeholder="0"
                            value={val}
                            onChange={(__v: string) => {
                              const v = __v
                              patch(cat.id, {
                                unlimitedByFascia: {
                                  ...(cat.unlimitedByFascia || {}),
                                  [fid]: v === '' ? '' : Number(v),
                                },
                              })
                            }}
                            className="w-full bg-theme-bg-secondary border border-theme-border rounded-lg pl-8 pr-20 py-3 text-[18px] font-semibold text-right tabular-nums text-theme-text-primary focus:outline-none focus:ring-2 focus:ring-[#007aff]/40"
                          />
                          <span className="absolute right-3 top-1/2 -translate-y-1/2 text-[12px] text-theme-text-muted pointer-events-none">/giorno</span>
                        </div>
                      </div>
                    )
                  })}
                </div>
              )}
            </div>

            {/* ── PACCHETTI KM ────────────────────────────────────────── */}
            <PacchettiKmEditor cat={cat} patch={patch} />
          </section>
        ))}
      </div>
    </div>
  )
}

/**
 * Editor per i pacchetti KM acquistabili dal cliente. Ogni pacchetto:
 *   - km extra inclusi (somma a quelli inclusi nel noleggio)
 *   - sconto % rispetto al prezzo pieno (km × sforo categoria)
 *   - toggle ON/OFF (nasconde dal wizard del sito)
 *   - prezzo finale calcolato live
 * Il sforo €/km della categoria e' la base — quando l'admin cambia
 * sforo, i prezzi finali si ricalcolano automaticamente.
 */
function PacchettiKmEditor({
  cat,
  patch,
}: {
  cat: KmConfig
  patch: (id: string, p: Partial<KmConfig>) => void
}) {
  const sforo = typeof cat.sforo === 'number' ? cat.sforo : 0
  const pacchetti = cat.pacchetti || []

  function updatePkg(pkgId: string, p: Partial<PacchettoKm>) {
    patch(cat.id, {
      pacchetti: pacchetti.map(pk => (pk.id === pkgId ? { ...pk, ...p } : pk)),
    })
  }
  function removePkg(pkgId: string) {
    patch(cat.id, {
      pacchetti: pacchetti.filter(pk => pk.id !== pkgId),
    })
  }
  function addPkg() {
    patch(cat.id, {
      pacchetti: [
        ...pacchetti,
        { id: uid(), km: 100, sconto_pct: 30, is_active: true },
      ],
    })
  }
  function computeFinalPrice(km: number | '', sconto: number | ''): number {
    const k = typeof km === 'number' ? km : 0
    const s = typeof sconto === 'number' ? sconto : 0
    return Math.max(0, k * sforo * (1 - s / 100))
  }

  return (
    <div className="px-5 py-4 border-t border-black/[0.06] space-y-3">
      <div className="flex items-center justify-between">
        <p className="text-[12px] font-semibold text-theme-text-primary">
          Pacchetti KM ({pacchetti.length})
        </p>
        <span className="text-[10px] text-theme-text-muted">
          Sforo base: €{sforo.toFixed(2)}/km
        </span>
      </div>
      {sforo === 0 && pacchetti.length > 0 && (
        <p className="text-[11px] text-amber-600 dark:text-amber-400">
          Imposta prima il sforo €/km sopra: i prezzi finali sono a 0.
        </p>
      )}
      <ul className="space-y-2">
        {pacchetti.map(pk => {
          const finalPrice = computeFinalPrice(pk.km, pk.sconto_pct)
          const fullPrice = (typeof pk.km === 'number' ? pk.km : 0) * sforo
          return (
            <li key={pk.id} className="p-3 rounded-lg border border-theme-border bg-theme-bg-primary space-y-2">
              <div className="flex items-center gap-3">
                <button
                  type="button"
                  onClick={() => updatePkg(pk.id, { is_active: !pk.is_active })}
                  className={`relative inline-flex h-5 w-9 flex-shrink-0 items-center rounded-full transition-colors focus:outline-none ${pk.is_active ? 'bg-emerald-500' : 'bg-gray-300'}`}
                  title={pk.is_active ? 'ON — visibile sul sito' : 'OFF — nascosto dal sito'}
                >
                  <span className={`inline-block h-4 w-4 transform rounded-full bg-white transition-transform ${pk.is_active ? 'translate-x-4' : 'translate-x-1'}`}/>
                </button>
                <input
                  type="text"
                  value={pk.label || ''}
                  onChange={(e) => updatePkg(pk.id, { label: e.target.value })}
                  placeholder={`Pacchetto ${pk.km || 0} km`}
                  className="flex-1 min-w-0 bg-transparent outline-none text-[13px] text-theme-text-primary placeholder:text-theme-text-muted px-1"
                />
                <button
                  type="button"
                  onClick={() => removePkg(pk.id)}
                  className="text-[#ff3b30] hover:bg-[#ff3b30]/10 rounded-full w-7 h-7 flex items-center justify-center"
                  aria-label="Rimuovi"
                >
                  <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6M1 7h22M9 7V4a2 2 0 012-2h2a2 2 0 012 2v3"/>
                  </svg>
                </button>
              </div>
              <div className="grid grid-cols-3 gap-2 items-end">
                <label className="block">
                  <span className="text-[10px] uppercase tracking-wide text-theme-text-muted">KM</span>
                  <input
                    type="number"
                    min={0}
                    value={pk.km}
                    onChange={(e) => updatePkg(pk.id, { km: e.target.value === '' ? '' : Number(e.target.value) })}
                    className="mt-0.5 w-full bg-theme-bg-secondary border border-theme-border rounded px-2 py-1.5 text-[13px] text-right tabular-nums text-theme-text-primary focus:outline-none focus:ring-2 focus:ring-[#007aff]/40"
                  />
                </label>
                <label className="block">
                  <span className="text-[10px] uppercase tracking-wide text-theme-text-muted">Sconto %</span>
                  <input
                    type="number"
                    min={0}
                    max={100}
                    value={pk.sconto_pct}
                    onChange={(e) => updatePkg(pk.id, { sconto_pct: e.target.value === '' ? '' : Number(e.target.value) })}
                    className="mt-0.5 w-full bg-theme-bg-secondary border border-theme-border rounded px-2 py-1.5 text-[13px] text-right tabular-nums text-theme-text-primary focus:outline-none focus:ring-2 focus:ring-[#007aff]/40"
                  />
                </label>
                <div className="text-right">
                  <span className="text-[10px] uppercase tracking-wide text-theme-text-muted">Prezzo</span>
                  <div className="mt-0.5 text-[14px] font-semibold text-emerald-600 dark:text-emerald-400">
                    €{finalPrice.toFixed(2)}
                  </div>
                  {fullPrice > finalPrice && (
                    <div className="text-[10px] text-theme-text-muted line-through">
                      €{fullPrice.toFixed(2)}
                    </div>
                  )}
                </div>
              </div>
              {/* 2026-05-16: toggle "Acquistabile piu' volte". Quando ON, il
                  cliente vede un + sul wizard e puo' selezionare quantita'
                  (max 2 di default). Quando OFF, una si/no card. */}
              <label className="flex items-center gap-2 pt-2 border-t border-theme-border/50">
                <input
                  type="checkbox"
                  checked={!!pk.is_quantity_buyable}
                  onChange={(e) => updatePkg(pk.id, { is_quantity_buyable: e.target.checked })}
                  className="w-3.5 h-3.5 accent-[#007aff]"
                />
                <span className="text-[11px] text-theme-text-secondary">
                  Acquistabile più volte
                  <span className="text-theme-text-muted ml-1">(il cliente vede il + sul wizard, max {Number(pk.max_quantity) || 2})</span>
                </span>
              </label>
            </li>
          )
        })}
      </ul>
      <button
        type="button"
        onClick={addPkg}
        className="w-full py-2 rounded-lg border border-dashed border-theme-border text-[12px] text-theme-text-secondary hover:border-[#007aff] hover:text-[#007aff] transition-colors"
      >
        + Aggiungi pacchetto KM
      </button>
    </div>
  )
}

// ========== CAUZIONI (Punto 4) ==========

function CauzioniSection({
  deposits,
  setDeposits,
  fasce,
  categories,
}: {
  deposits: DepositsConfig
  setDeposits: (next: DepositsConfig | ((prev: DepositsConfig) => DepositsConfig)) => void
  fasce: Fascia[]
  categories: Category[]
}) {
  type Scope = 'residente' | 'non_residente'
  // Categories list is dynamic — fall back to the seed list only if no
  // categories have been defined yet.
  const categoryList = categories.length > 0
    ? categories.map(c => ({ id: c.id, label: c.label }))
    : DEFAULT_DEPOSIT_CATEGORIES
  const [activeCategory, setActiveCategory] = useState<DepositsCategoryKey>(categoryList[0]?.id || 'supercars')

  // If the active category has been removed (or none yet selected), snap to first.
  useEffect(() => {
    if (!categoryList.some(c => c.id === activeCategory) && categoryList[0]) {
      setActiveCategory(categoryList[0].id)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [categories])

  // Ricerca veicolo: se porta a una sola categoria, la scheda si apre da sola.
  const rv = useRicercaVeicolo(categoryList)
  const unicaCategoria = rv.categorieTrovate.size === 1 ? [...rv.categorieTrovate][0] : null
  useEffect(() => {
    if (unicaCategoria) setActiveCategory(unicaCategoria)
  }, [unicaCategoria])

  function getCategoryConfig(cat: DepositsCategoryKey): DepositsByFascia {
    return deposits[cat] || {}
  }

  function patchOption(fid: string, scope: Scope, optId: string, p: Partial<DepositOption>) {
    // BUG FIX 2026-05-15: NIENTE canonicalization mid-typing. Prima si
    // chiamava canonicalDepositId(label) ad ogni keystroke; appena la
    // label combaciava con un canonical (anche parziale tipo "carta")
    // l'id cambiava → React key cambiava → l'input perdeva il focus e
    // due opzioni potevano finire con lo stesso id (= duplicato).
    // La canonicalizzazione viene fatta solo al SAVE (canonicalizeDepositIds
    // dentro handleSave), non durante l'edit.
    // Functional setState per evitare stale closure su edit veloci.
    setDeposits(prev => {
      const catCfg = prev[activeCategory] || {}
      const cur = catCfg[fid] ?? { residente: [], non_residente: [] }
      return {
        ...prev,
        [activeCategory]: {
          ...catCfg,
          [fid]: { ...cur, [scope]: cur[scope].map((o) => o.id === optId ? { ...o, ...p } : o) },
        },
      }
    })
  }
  function removeOption(fid: string, scope: Scope, optId: string) {
    setDeposits(prev => {
      const catCfg = prev[activeCategory] || {}
      const cur = catCfg[fid] ?? { residente: [], non_residente: [] }
      return {
        ...prev,
        [activeCategory]: {
          ...catCfg,
          [fid]: { ...cur, [scope]: cur[scope].filter((o) => o.id !== optId) },
        },
      }
    })
    return
  }
  function addOption(fid: string, scope: Scope) {
    // Functional setState — evita perdita di precedenti edits.
    setDeposits(prev => {
      const catCfg = prev[activeCategory] || {}
      const cur = catCfg[fid] ?? { residente: [], non_residente: [] }
      return {
        ...prev,
        [activeCategory]: {
          ...catCfg,
          [fid]: {
            ...cur,
            // Default amount/surcharge a stringa vuota cosi' l'input non
            // mostra "0" da cancellare prima di digitare. Il type supporta
            // number | '' e canonicalizeDepositIds + save gestiscono '' come 0.
            [scope]: [...cur[scope], { id: uid(), label: 'Nuova opzione', amount: '', surcharge_per_day: '', is_active: true }],
          },
        },
      }
    })
  }
  // Sposta una opzione su/giu' nell'array — l'ordine viene rispettato dal
  // sito (CarBookingWizard) e dall'admin (ReservationsTab). Cosi' l'admin
  // puo' mettere "No cauzione" come prima riga senza ricreare le opzioni.
  function moveOption(fid: string, scope: Scope, optId: string, dir: -1 | 1) {
    setDeposits(prev => {
      const catCfg = prev[activeCategory] || {}
      const cur = catCfg[fid] ?? { residente: [], non_residente: [] }
      const list = cur[scope]
      const idx = list.findIndex(o => o.id === optId)
      if (idx < 0) return prev
      const target = idx + dir
      if (target < 0 || target >= list.length) return prev
      const next = list.slice()
      const [item] = next.splice(idx, 1)
      next.splice(target, 0, item)
      return {
        ...prev,
        [activeCategory]: {
          ...catCfg,
          [fid]: { ...cur, [scope]: next },
        },
      }
    })
  }

  const activeDeposits = getCategoryConfig(activeCategory)

  return (
    <div className="space-y-6">
      <div>
        <div className="flex items-center gap-3 flex-wrap">
          <h2 className="text-[22px] font-semibold tracking-tight text-theme-text-primary">
            Opzioni Cauzione per Categoria
          </h2>
          <CampoRicercaVeicolo rv={rv} />
        </div>
        <p className="text-[14px] text-theme-text-secondary mt-1">
          Opzioni cauzione per categoria veicolo, fascia conducente e residenza.
          Il sito e l'admin scelgono il set giusto in base alla categoria del veicolo prenotato.
        </p>
        <RisultatiRicercaVeicolo rv={rv} onScegli={setActiveCategory} />
      </div>

      {/* Category tabs — pointer-events-auto cosi' restano cliccabili
          anche quando un wrapper esterno imposta pointer-events:none
          (modalita' "view-only" per i collaboratori). */}
      <div className="flex flex-wrap gap-2 border-b border-theme-border -mb-px pointer-events-auto">
        {categoryList.map((c) => {
          const isActive = c.id === activeCategory
          return (
            <button
              key={c.id}
              onClick={() => setActiveCategory(c.id)}
              className={`px-4 py-2 text-[14px] font-medium rounded-t-lg transition-colors ${
                isActive
                  ? 'bg-theme-bg-secondary border border-theme-border border-b-white text-theme-text-primary'
                  : 'text-theme-text-secondary hover:text-theme-text-primary'
              } ${rv.attiva && rv.categorieTrovate.has(c.id) ? 'ring-2 ring-[#007aff]/50' : ''}`}
            >
              {c.label}
            </button>
          )
        })}
      </div>

      {fasce.length === 0 && (
        <p className="text-center text-[13px] text-theme-text-secondary py-8">
          Nessuna fascia configurata. Aggiungine una in "Categorie & Fascia".
        </p>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
        {fasce.flatMap((f) =>
          (['residente', 'non_residente'] as Scope[]).map((scope) => {
            const groupLabel = `${f.label} — ${scope === 'residente' ? 'Residente' : 'Non Residente'}`
            const items = activeDeposits[f.id]?.[scope] ?? []
            return (
              <section
                key={`${f.id}_${scope}`}
                className="bg-theme-bg-secondary rounded-2xl border border-theme-border shadow-sm overflow-hidden"
              >
                <header className="px-5 pt-5 pb-3">
                  <h3 className="text-[15px] font-semibold text-theme-text-primary tracking-tight">
                    {groupLabel}
                  </h3>
                </header>

                <ul className="divide-y divide-black/5">
                  {items.map((opt, idx) => (
                    <li key={opt.id} className="px-5 py-3 group">
                      <div className="flex items-center gap-3 mb-2">
                        <input
                          value={opt.label}
                          onChange={(e) => patchOption(f.id, scope, opt.id, { label: e.target.value })}
                          placeholder="Nome opzione"
                          className="flex-1 bg-transparent outline-none text-[14px] font-medium text-theme-text-primary placeholder:text-theme-text-muted focus:bg-theme-bg-primary rounded-lg px-2 py-1 -mx-2 transition-colors"
                        />
                        {/* Riordina: sposta su/giu' nella lista. L'ordine viene
                            rispettato dal sito e dall'admin booking modal. */}
                        <div className="flex items-center">
                          <button
                            type="button"
                            onClick={() => moveOption(f.id, scope, opt.id, -1)}
                            disabled={idx === 0}
                            className="flex items-center justify-center w-7 h-7 rounded-full text-theme-text-muted hover:bg-theme-bg-tertiary disabled:opacity-30 disabled:cursor-not-allowed transition-all"
                            aria-label="Sposta su"
                            title="Sposta su"
                          >
                            <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M5 15l7-7 7 7" />
                            </svg>
                          </button>
                          <button
                            type="button"
                            onClick={() => moveOption(f.id, scope, opt.id, 1)}
                            disabled={idx === items.length - 1}
                            className="flex items-center justify-center w-7 h-7 rounded-full text-theme-text-muted hover:bg-theme-bg-tertiary disabled:opacity-30 disabled:cursor-not-allowed transition-all"
                            aria-label="Sposta giu"
                            title="Sposta giu'"
                          >
                            <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 9l-7 7-7-7" />
                            </svg>
                          </button>
                        </div>
                        {/* ON/OFF: se OFF l'opzione scompare dai nuovi booking. */}
                        <button
                          type="button"
                          onClick={() => patchOption(f.id, scope, opt.id, { is_active: !(opt.is_active !== false) })}
                          className={`relative inline-flex h-5 w-9 items-center rounded-full transition-colors ${(opt.is_active !== false) ? 'bg-emerald-500' : 'bg-gray-300'}`}
                          title={(opt.is_active !== false) ? 'ON' : 'OFF — nascosta'}
                        >
                          <span className={`inline-block h-4 w-4 transform rounded-full bg-white transition-transform ${(opt.is_active !== false) ? 'translate-x-4' : 'translate-x-1'}`}/>
                        </button>
                        <button
                          type="button"
                          onClick={() => removeOption(f.id, scope, opt.id)}
                          className="flex items-center justify-center w-7 h-7 rounded-full text-[#ff3b30] hover:bg-[#ff3b30]/10 transition-all"
                          aria-label="Rimuovi"
                          title="Rimuovi opzione"
                        >
                          <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6M1 7h22M9 7V4a2 2 0 012-2h2a2 2 0 012 2v3" />
                          </svg>
                        </button>
                      </div>

                      <div className="grid grid-cols-2 gap-3">
                        <label className="block">
                          <span className="block text-[11px] font-medium uppercase tracking-wide text-theme-text-muted mb-1">
                            Importo
                          </span>
                          <div className="relative">
                            <span className="absolute left-3 top-1/2 -translate-y-1/2 text-[13px] text-theme-text-muted pointer-events-none">€</span>
                            <input
                              type="number"
                              min={0}
                              value={opt.amount}
                              onChange={(e) => {
                                const v = e.target.value
                                patchOption(f.id, scope, opt.id, { amount: v === '' ? '' : Number(v) })
                              }}
                              className="w-full bg-theme-bg-secondary border border-theme-border rounded-lg pl-7 pr-3 py-2 text-[14px] text-right tabular-nums text-theme-text-primary focus:outline-none focus:ring-2 focus:ring-[#007aff]/40"
                            />
                          </div>
                        </label>
                        <label className="block">
                          <span className="block text-[11px] font-medium uppercase tracking-wide text-theme-text-muted mb-1">
                            Sovrapprezzo / giorno
                          </span>
                          <div className="relative">
                            <span className="absolute left-3 top-1/2 -translate-y-1/2 text-[13px] text-theme-text-muted pointer-events-none">€</span>
                            <input
                              type="number"
                              min={0}
                              value={opt.surcharge_per_day}
                              onChange={(e) => {
                                const v = e.target.value
                                patchOption(f.id, scope, opt.id, { surcharge_per_day: v === '' ? '' : Number(v) })
                              }}
                              className="w-full bg-theme-bg-secondary border border-theme-border rounded-lg pl-7 pr-10 py-2 text-[14px] text-right tabular-nums text-theme-text-primary focus:outline-none focus:ring-2 focus:ring-[#007aff]/40"
                            />
                            <span className="absolute right-3 top-1/2 -translate-y-1/2 text-[11px] text-theme-text-muted pointer-events-none">/g</span>
                          </div>
                        </label>
                      </div>
                    </li>
                  ))}
                  {items.length === 0 && (
                    <li className="px-5 py-6 text-center text-[13px] text-theme-text-secondary">
                      Nessuna opzione
                    </li>
                  )}
                </ul>

                <footer className="px-5 py-3 border-t border-theme-border bg-theme-bg-tertiary">
                  <button
                    onClick={() => addOption(f.id, scope)}
                    className="inline-flex items-center gap-1.5 text-[13px] font-medium text-[#007aff] hover:text-[#0066d6] transition-colors"
                  >
                    <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.5} d="M12 4v16m8-8H4" />
                    </svg>
                    Aggiungi opzione
                  </button>
                </footer>
              </section>
            )
          })
        )}
      </div>
    </div>
  )
}

// ========== SERVIZI (Punto 5) ==========

function ServiziSection({
  servizi,
  setServizi,
  fasce,
  categories,
}: {
  servizi: ServiziConfig
  setServizi: (next: ServiziConfig) => void
  fasce: Fascia[]
  categories: Category[]
}) {
  const rvConsegna = useRicercaVeicolo(categories)
  function patchExp(id: string, p: Partial<ExperienceService>) {
    setServizi({ ...servizi, experience: servizi.experience.map((s) => (s.id === id ? { ...s, ...p } : s)) })
  }
  function removeExp(id: string) {
    setServizi({ ...servizi, experience: servizi.experience.filter((s) => s.id !== id) })
  }
  function addExp() {
    setServizi({
      ...servizi,
      experience: [
        ...servizi.experience,
        { id: uid(), name: 'Nuovo servizio', price: 0, unit: 'per_day', is_active: true, tier_only: '' },
      ],
    })
  }

  const pickupLocations = servizi.pickup_locations ?? []
  function patchLoc(id: string, p: Partial<PickupLocation>) {
    setServizi({ ...servizi, pickup_locations: pickupLocations.map((l) => (l.id === id ? { ...l, ...p } : l)) })
  }
  function removeLoc(id: string) {
    setServizi({ ...servizi, pickup_locations: pickupLocations.filter((l) => l.id !== id) })
  }
  function addLoc() {
    setServizi({
      ...servizi,
      pickup_locations: [
        ...pickupLocations,
        { id: uid(), label: 'Nuovo luogo', km: 0, is_active: true },
      ],
    })
  }
  const deliveryRate = typeof servizi.delivery.price_per_km === 'number' ? servizi.delivery.price_per_km : 0

  return (
    <div className="space-y-6">
      {/* Servizi Experience */}
      <section className="bg-theme-bg-secondary rounded-2xl border border-theme-border shadow-sm overflow-hidden">
        <header className="px-5 pt-5 pb-3 flex items-center justify-between gap-3">
          <div className="flex-1 min-w-0">
            <input
              value={servizi.experience_title ?? 'Servizi Experience'}
              onChange={(e) => setServizi({ ...servizi, experience_title: e.target.value })}
              className="w-full bg-transparent outline-none text-[17px] font-semibold text-theme-text-primary tracking-tight focus:bg-theme-bg-primary rounded-md px-1.5 py-0.5 -mx-1.5 transition-colors"
              placeholder="Titolo sezione"
            />
            <input
              value={servizi.experience_subtitle ?? 'Servizi extra opzionali'}
              onChange={(e) => setServizi({ ...servizi, experience_subtitle: e.target.value })}
              className="w-full bg-transparent outline-none text-[13px] text-theme-text-secondary mt-0.5 focus:bg-theme-bg-primary rounded-md px-1.5 py-0.5 -mx-1.5 transition-colors"
              placeholder="Sottotitolo"
            />
          </div>
          <button
            onClick={addExp}
            className="inline-flex items-center gap-1.5 text-[13px] font-medium text-[#007aff] hover:text-[#0066d6] transition-colors shrink-0"
          >
            <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.5} d="M12 4v16m8-8H4" />
            </svg>
            Aggiungi servizio
          </button>
        </header>

        <ul className="divide-y divide-black/5">
          {servizi.experience.map((s) => (
            <li key={s.id} className="px-5 py-3 group">
              <div className="flex items-center gap-3 flex-wrap">
                <label className="inline-flex items-center cursor-pointer">
                  <input
                    type="checkbox"
                    checked={s.is_active}
                    onChange={(e) => patchExp(s.id, { is_active: e.target.checked })}
                    className="w-4 h-4 accent-[#007aff]"
                  />
                </label>
                <input
                  value={s.name}
                  onChange={(e) => patchExp(s.id, { name: e.target.value })}
                  placeholder="Nome servizio"
                  className="flex-1 min-w-[200px] bg-transparent outline-none text-[14px] font-medium text-theme-text-primary placeholder:text-theme-text-muted focus:bg-theme-bg-primary:bg-theme-bg-secondary/5 rounded-lg px-2 py-1.5 -mx-2 transition-colors"
                />
                <div className="relative" title={s.unit === 'per_km' ? 'Prezzo deciso al volo in preventivo (€/km × n. km)' : ''}>
                  <span className={`absolute left-3 top-1/2 -translate-y-1/2 text-[13px] pointer-events-none ${s.unit === 'per_km' ? 'text-theme-text-muted/40' : 'text-theme-text-muted'}`}>
                    €
                  </span>
                  <MoneyInput
                    min={0}
                    value={s.unit === 'per_km' ? '' : s.price}
                    disabled={s.unit === 'per_km'}
                    placeholder={s.unit === 'per_km' ? 'manuale' : ''}
                    onChange={(__v: string) => {
                      const v = __v
                      patchExp(s.id, { price: v === '' ? '' : Number(v) })
                    }}
                    className={`w-24 bg-theme-bg-secondary border border-theme-border rounded-lg pl-7 pr-2 py-1.5 text-[14px] text-right tabular-nums text-theme-text-primary focus:outline-none focus:ring-2 focus:ring-[#007aff]/40 ${s.unit === 'per_km' ? 'opacity-50 cursor-not-allowed' : ''}`}
                  />
                </div>
                <select
                  value={s.unit}
                  onChange={(e) => patchExp(s.id, { unit: e.target.value as ServiceUnit })}
                  className="bg-theme-bg-secondary border border-theme-border rounded-lg px-3 py-1.5 text-[13px] text-theme-text-primary focus:outline-none focus:ring-2 focus:ring-[#007aff]/40"
                >
                  {(Object.keys(UNIT_LABELS) as ServiceUnit[]).map((u) => (
                    <option key={u} value={u}>
                      {UNIT_LABELS[u]}
                    </option>
                  ))}
                </select>
                <select
                  value={s.tier_only}
                  onChange={(e) => patchExp(s.id, { tier_only: e.target.value })}
                  className="bg-theme-bg-secondary border border-theme-border rounded-lg px-3 py-1.5 text-[13px] text-theme-text-primary focus:outline-none focus:ring-2 focus:ring-[#007aff]/40"
                >
                  <option value="">Tutte le fasce</option>
                  {fasce.map((f) => (
                    <option key={f.id} value={f.id}>Solo {f.label}</option>
                  ))}
                </select>
                <label className="inline-flex items-center gap-1.5 text-[12px] text-theme-text-secondary" title="Quanto tempo prima del ritiro il cliente deve prenotarlo. Sul sito, se il ritiro e' piu' vicino, il servizio non si puo' scegliere.">
                  Preavviso
                  <select
                    value={Number(s.preavviso_ore) || 0}
                    onChange={(e) => patchExp(s.id, { preavviso_ore: Number(e.target.value) })}
                    className="bg-theme-bg-secondary border border-theme-border rounded-lg px-2 py-1.5 text-[13px] text-theme-text-primary focus:outline-none focus:ring-2 focus:ring-[#007aff]/40"
                  >
                    {OPZIONI_PREAVVISO_ORE.map((h) => (
                      <option key={h} value={h}>{etichettaPreavviso(h)}</option>
                    ))}
                  </select>
                </label>
                <label className="inline-flex items-center gap-1.5 cursor-pointer text-[12px] text-theme-text-secondary" title="Visibile SOLO in admin, nascosto dal wizard del sito.">
                  <input
                    type="checkbox"
                    checked={!!s.admin_only}
                    onChange={(e) => patchExp(s.id, { admin_only: e.target.checked })}
                    className="w-4 h-4 accent-[#007aff]"
                  />
                  Solo admin
                </label>
                <button
                  onClick={() => removeExp(s.id)}
                  className="opacity-0 group-hover:opacity-100 focus:opacity-100 flex items-center justify-center w-8 h-8 rounded-full text-[#ff3b30] hover:bg-[#ff3b30]/10 transition-all"
                  aria-label="Rimuovi"
                >
                  <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6M1 7h22M9 7V4a2 2 0 012-2h2a2 2 0 012 2v3" />
                  </svg>
                </button>
              </div>
            </li>
          ))}
          {servizi.experience.length === 0 && (
            <li className="px-5 py-6 text-center text-[13px] text-theme-text-secondary">
              Nessun servizio
            </li>
          )}
        </ul>
      </section>

      {/* DR7 Flex — deletable block (toggle enabled). When disabled the block
           collapses to a one-line "Riattiva" placeholder and the website wizard
           hides the option entirely (read via configOverlay.dr7Flex.enabled). */}
      {servizi.dr7_flex.enabled === false ? (
        <section className="bg-theme-bg-secondary rounded-2xl border border-dashed border-theme-border shadow-sm overflow-hidden">
          <div className="px-5 py-4 flex items-center justify-between gap-3">
            <div className="text-[13px] text-theme-text-secondary">
              <strong className="text-theme-text-primary">{servizi.dr7_flex_title ?? 'DR7 Flex — Cancellazione Premium'}</strong> — disattivato.
            </div>
            <button
              onClick={() => setServizi({ ...servizi, dr7_flex: { ...servizi.dr7_flex, enabled: true } })}
              className="inline-flex items-center gap-1.5 text-[13px] font-medium text-[#007aff] hover:text-[#0066d6] transition-colors"
            >
              <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.5} d="M12 4v16m8-8H4" />
              </svg>
              Riattiva
            </button>
          </div>
        </section>
      ) : (
      <section className="bg-theme-bg-secondary rounded-2xl border border-theme-border shadow-sm overflow-hidden">
        <header className="px-5 pt-5 pb-3 flex items-center justify-between gap-3">
          <input
            value={servizi.dr7_flex_title ?? 'DR7 Flex — Cancellazione Premium'}
            onChange={(e) => setServizi({ ...servizi, dr7_flex_title: e.target.value })}
            className="flex-1 bg-transparent outline-none text-[17px] font-semibold text-theme-text-primary tracking-tight focus:bg-theme-bg-primary rounded-md px-1.5 py-0.5 -mx-1.5 transition-colors"
            placeholder="Titolo sezione"
          />
          <button
            onClick={() => {
              if (confirm('Rimuovere il blocco DR7 Flex? Non sarà più offerto in fase di prenotazione (potrai sempre riattivarlo).')) {
                setServizi({ ...servizi, dr7_flex: { ...servizi.dr7_flex, enabled: false } })
              }
            }}
            className="inline-flex items-center justify-center w-8 h-8 rounded-full text-[#ff3b30] hover:bg-[#ff3b30]/10 transition-all shrink-0"
            aria-label="Rimuovi blocco DR7 Flex"
            title="Rimuovi blocco"
          >
            <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6M1 7h22M9 7V4a2 2 0 012-2h2a2 2 0 012 2v3" />
            </svg>
          </button>
        </header>

        <div className="px-5 pb-5 space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <label className="block">
              <span className="block text-[11px] font-medium uppercase tracking-wide text-theme-text-muted mb-1">
                Prezzo / giorno
              </span>
              <div className="relative">
                <span className="absolute left-3 top-1/2 -translate-y-1/2 text-[13px] text-theme-text-muted pointer-events-none">
                  €
                </span>
                <MoneyInput
                  min={0}
                  value={servizi.dr7_flex.daily_price}
                  onChange={(__v: string) => {
                    const v = __v
                    setServizi({ ...servizi, dr7_flex: { ...servizi.dr7_flex, daily_price: v === '' ? '' : Number(v) } })
                  }}
                  className="w-full bg-theme-bg-secondary border border-theme-border rounded-lg pl-7 pr-3 py-2 text-[14px] text-right tabular-nums text-theme-text-primary focus:outline-none focus:ring-2 focus:ring-[#007aff]/40"
                />
              </div>
            </label>
            <label className="block">
              <span className="block text-[11px] font-medium uppercase tracking-wide text-theme-text-muted mb-1">
                Rimborso
              </span>
              <div className="relative">
                <input
                  type="number"
                  min={0}
                  max={100}
                  value={servizi.dr7_flex.refund_percent}
                  onChange={(e) => {
                    const v = e.target.value
                    setServizi({ ...servizi, dr7_flex: { ...servizi.dr7_flex, refund_percent: v === '' ? '' : Number(v) } })
                  }}
                  className="w-full bg-theme-bg-secondary border border-theme-border rounded-lg pl-3 pr-8 py-2 text-[14px] text-right tabular-nums text-theme-text-primary focus:outline-none focus:ring-2 focus:ring-[#007aff]/40"
                />
                <span className="absolute right-3 top-1/2 -translate-y-1/2 text-[13px] text-theme-text-muted pointer-events-none">
                  %
                </span>
              </div>
            </label>
            <label className="block">
              <span className="block text-[11px] font-medium uppercase tracking-wide text-theme-text-muted mb-1">
                Disponibile per
              </span>
              <select
                value={servizi.dr7_flex.tier_restriction}
                onChange={(e) =>
                  setServizi({ ...servizi, dr7_flex: { ...servizi.dr7_flex, tier_restriction: e.target.value } })
                }
                className="w-full bg-theme-bg-secondary border border-theme-border rounded-lg px-3 py-2 text-[14px] text-theme-text-primary focus:outline-none focus:ring-2 focus:ring-[#007aff]/40"
              >
                <option value="">Tutte le fasce</option>
                {fasce.map((f) => (
                  <option key={f.id} value={f.id}>Solo {f.label}</option>
                ))}
              </select>
            </label>
          </div>
          <label className="block">
            <span className="block text-[11px] font-medium uppercase tracking-wide text-theme-text-muted mb-1">
              Descrizione
            </span>
            <input
              value={servizi.dr7_flex.description}
              onChange={(e) => setServizi({ ...servizi, dr7_flex: { ...servizi.dr7_flex, description: e.target.value } })}
              className="w-full bg-theme-bg-secondary border border-theme-border rounded-lg px-3 py-2 text-[14px] text-theme-text-primary focus:outline-none focus:ring-2 focus:ring-[#007aff]/40"
            />
          </label>
        </div>
      </section>
      )}

      {/* Simple services: 3-column grid */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-5">
        {/* Pulizia Finale */}
        <section className="bg-theme-bg-secondary rounded-2xl border border-theme-border shadow-sm p-5">
          <input
            value={servizi.lavaggio_title ?? 'Pulizia Finale'}
            onChange={(e) => setServizi({ ...servizi, lavaggio_title: e.target.value })}
            className="w-full bg-transparent outline-none text-[15px] font-semibold text-theme-text-primary mb-3 focus:bg-theme-bg-primary rounded-md px-1.5 py-0.5 -mx-1.5 transition-colors"
            placeholder="Titolo"
          />
          <label className="block mb-3">
            <span className="block text-[11px] font-medium uppercase tracking-wide text-theme-text-muted mb-1">
              Tariffa
            </span>
            <div className="relative">
              <span className="absolute left-3 top-1/2 -translate-y-1/2 text-[13px] text-theme-text-muted pointer-events-none">
                €
              </span>
              <MoneyInput
                min={0}
                value={servizi.lavaggio.fee}
                onChange={(__v: string) => {
                  const v = __v
                  setServizi({ ...servizi, lavaggio: { ...servizi.lavaggio, fee: v === '' ? '' : Number(v) } })
                }}
                className="w-full bg-theme-bg-secondary border border-theme-border rounded-lg pl-7 pr-3 py-2 text-[14px] text-right tabular-nums text-theme-text-primary focus:outline-none focus:ring-2 focus:ring-[#007aff]/40"
              />
            </div>
          </label>
          <label className="inline-flex items-center gap-2 cursor-pointer">
            <input
              type="checkbox"
              checked={servizi.lavaggio.mandatory}
              onChange={(e) => setServizi({ ...servizi, lavaggio: { ...servizi.lavaggio, mandatory: e.target.checked } })}
              className="w-4 h-4 accent-[#007aff]"
            />
            <span className="text-[13px] text-theme-text-primary">Obbligatoria</span>
          </label>
        </section>

        {/* Consegna a Domicilio — €/km per categoria (2026-05-29) */}
        <section className="bg-theme-bg-secondary rounded-2xl border border-theme-border shadow-sm p-5">
          <input
            value={servizi.delivery_title ?? 'Consegna a Domicilio'}
            onChange={(e) => setServizi({ ...servizi, delivery_title: e.target.value })}
            className="w-full bg-transparent outline-none text-[15px] font-semibold text-theme-text-primary mb-4 focus:bg-theme-bg-primary rounded-md px-1.5 py-0.5 -mx-1.5 transition-colors"
            placeholder="Titolo"
          />

          {/* 19/11/2026: preavviso minimo per consegna/ritiro a domicilio. */}
          <label className="flex items-center justify-between gap-3 mb-4">
            <span className="text-[13px] text-theme-text-primary">
              Preavviso minimo
              <span className="block text-[12px] text-theme-text-secondary">Sul sito la consegna o il ritiro a domicilio non si possono scegliere se mancano meno ore di cosi'.</span>
            </span>
            <select
              value={Number(servizi.delivery.preavviso_ore) || 0}
              onChange={(e) => setServizi({ ...servizi, delivery: { ...servizi.delivery, preavviso_ore: Number(e.target.value) } })}
              className="bg-theme-bg-primary border border-theme-border rounded-lg px-3 py-2 text-[13px] text-theme-text-primary focus:outline-none focus:ring-2 focus:ring-[#007aff]/40 shrink-0"
            >
              {OPZIONI_PREAVVISO_ORE.map((h) => (
                <option key={h} value={h}>{etichettaPreavviso(h)}</option>
              ))}
            </select>
          </label>

          {/* Per-category prices (no flat fallback — se manca un prezzo, consegna = €0).
              2026-05-29: layout stack (label sopra, input sotto) cosi' i nomi
              categoria lunghi (Exotic, Hypercar, Supercar, Flotta aziendale,
              Scooter) restano completamente leggibili anche in colonne strette
              — prima erano troncati a "Exoti...", "Hyp...", "Sup...". */}
          {categories.length === 0 ? (
            <div className="text-[13px] text-theme-text-secondary italic py-2">
              Nessuna categoria configurata. Aggiungi categorie in &ldquo;Categorie Veicoli&rdquo; per impostare i prezzi.
            </div>
          ) : (
            <div className="space-y-3">
              <div className="flex items-center gap-3 flex-wrap">
                <CampoRicercaVeicolo rv={rvConsegna} />
              </div>
              <RisultatiRicercaVeicolo rv={rvConsegna} />
              {(rvConsegna.attiva ? categories.filter((c) => rvConsegna.categorieTrovate.has(c.id)) : categories).map((cat) => {
                const byCat = servizi.delivery.by_category ?? {}
                const raw = byCat[cat.id]
                const value: number | '' = raw === undefined ? '' : raw
                return (
                  <label key={cat.id} className="block">
                    <span className="block text-[13px] font-medium text-theme-text-primary mb-1.5 leading-snug">
                      {cat.label}
                    </span>
                    <div className="relative">
                      <span className="absolute left-3 top-1/2 -translate-y-1/2 text-[13px] text-theme-text-muted pointer-events-none">
                        €
                      </span>
                      <MoneyInput
                        min={0}
                        value={value}
                        onChange={(__v: string) => {
                          const v = __v
                          const nextByCat = { ...(servizi.delivery.by_category ?? {}) }
                          if (v === '') {
                            delete nextByCat[cat.id]
                          } else {
                            nextByCat[cat.id] = Number(v)
                          }
                          setServizi({
                            ...servizi,
                            delivery: {
                              ...servizi.delivery,
                              by_category: nextByCat,
                            },
                          })
                        }}
                        placeholder="—"
                        className="w-full bg-theme-bg-primary border border-theme-border rounded-lg pl-7 pr-12 py-2 text-[14px] text-right tabular-nums text-theme-text-primary focus:outline-none focus:ring-2 focus:ring-[#007aff]/40"
                      />
                      <span className="absolute right-3 top-1/2 -translate-y-1/2 text-[12px] text-theme-text-muted pointer-events-none">
                        /km
                      </span>
                    </div>
                  </label>
                )
              })}
            </div>
          )}
        </section>

        {/* Secondo Guidatore */}
        <section className="bg-theme-bg-secondary rounded-2xl border border-theme-border shadow-sm p-5">
          <input
            value={servizi.second_driver_title ?? 'Secondo Guidatore'}
            onChange={(e) => setServizi({ ...servizi, second_driver_title: e.target.value })}
            className="w-full bg-transparent outline-none text-[15px] font-semibold text-theme-text-primary mb-3 focus:bg-theme-bg-primary rounded-md px-1.5 py-0.5 -mx-1.5 transition-colors"
            placeholder="Titolo"
          />
          {/* 2026-05-23: Dropdown modalita' fatturazione. 'flat' = una tantum,
              'per_day' = × giorni di noleggio. Salvato in servizi.second_driver_billing
              e letto da admin Preventivi/Reservations + sito CarBookingWizard. */}
          <div className="mb-3">
            <label className="block text-[11px] uppercase tracking-wider text-theme-text-muted mb-1">Modalita' fatturazione</label>
            <select
              value={servizi.second_driver_billing || 'flat'}
              onChange={(e) => setServizi({ ...servizi, second_driver_billing: e.target.value as 'flat' | 'per_day' })}
              className="w-full bg-theme-bg-primary border border-theme-border rounded-lg px-3 py-2 text-[13px] text-theme-text-primary focus:outline-none focus:ring-2 focus:ring-[#007aff]/40"
            >
              <option value="flat">Una tantum (prezzo fisso, applicato 1 volta)</option>
              <option value="per_day">Al giorno (× giorni di noleggio)</option>
            </select>
          </div>
          <div className="space-y-2">
            {fasce.map((f) => (
              <div key={f.id} className="flex items-center gap-3">
                <span className="w-20 text-[13px] text-theme-text-secondary truncate">{f.label}</span>
                <div className="flex-1 relative">
                  <span className="absolute left-3 top-1/2 -translate-y-1/2 text-[13px] text-theme-text-muted pointer-events-none">€</span>
                  <input
                    type="number"
                    min={0}
                    value={servizi.second_driver[f.id] ?? ''}
                    onChange={(e) => {
                      const v = e.target.value
                      setServizi({
                        ...servizi,
                        second_driver: { ...servizi.second_driver, [f.id]: v === '' ? '' : Number(v) },
                      })
                    }}
                    className="w-full bg-theme-bg-secondary border border-theme-border rounded-lg pl-7 pr-10 py-2 text-[14px] text-right tabular-nums text-theme-text-primary focus:outline-none focus:ring-2 focus:ring-[#007aff]/40"
                  />
                  <span className="absolute right-3 top-1/2 -translate-y-1/2 text-[12px] text-theme-text-muted pointer-events-none">
                    {(servizi.second_driver_billing || 'flat') === 'flat' ? 'fisso' : '/g'}
                  </span>
                </div>
              </div>
            ))}
            {fasce.length === 0 && (
              <p className="text-center text-[13px] text-theme-text-secondary py-2">
                Nessuna fascia configurata
              </p>
            )}
          </div>
        </section>

        {/* Luoghi di Ritiro */}
        <section className="bg-theme-bg-secondary rounded-2xl border border-theme-border shadow-sm overflow-hidden md:col-span-2">
          <header className="px-5 pt-5 pb-3 flex items-center justify-between gap-3">
            <div className="flex-1 min-w-0">
              <input
                value={servizi.pickup_locations_title ?? 'Luoghi di Ritiro'}
                onChange={(e) => setServizi({ ...servizi, pickup_locations_title: e.target.value })}
                className="w-full bg-transparent outline-none text-[15px] font-semibold text-theme-text-primary focus:bg-theme-bg-primary rounded-md px-1.5 py-0.5 -mx-1.5 transition-colors"
                placeholder="Titolo"
              />
            </div>
            <button
              onClick={addLoc}
              className="inline-flex items-center gap-1.5 text-[13px] font-medium text-[#007aff] hover:text-[#0066d6] transition-colors shrink-0"
            >
              <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.5} d="M12 4v16m8-8H4" />
              </svg>
              Aggiungi luogo
            </button>
          </header>

          <ul className="divide-y divide-black/5">
            {pickupLocations.map((loc) => {
              const km = typeof loc.km === 'number' ? loc.km : 0
              const fee = Math.round(km * deliveryRate * 100) / 100
              return (
                <li key={loc.id} className="px-5 py-3 group">
                  <div className="flex items-start gap-3 flex-wrap">
                    <label className="inline-flex items-center cursor-pointer mt-2.5">
                      <input
                        type="checkbox"
                        checked={loc.is_active}
                        onChange={(e) => patchLoc(loc.id, { is_active: e.target.checked })}
                        className="w-4 h-4 accent-[#007aff]"
                      />
                    </label>
                    <div className="flex-1 min-w-[260px]">
                      <AddressAutocomplete
                        value={loc.label}
                        onChange={(val) => patchLoc(loc.id, { label: val })}
                        onSelectParts={(parts) => {
                          // Geocode hit → recompute road km from DR7 office
                          // automatically. Admin can still override the km
                          // value below if they know better than the geodesic
                          // estimate (e.g. ferry routes, long detours).
                          if (parts.lat != null && parts.lon != null) {
                            const computedKm = kmFromDR7Office({ lat: parts.lat, lon: parts.lon })
                            patchLoc(loc.id, { label: parts.full, km: computedKm })
                          } else {
                            patchLoc(loc.id, { label: parts.full })
                          }
                        }}
                        placeholder="Aeroporto, hotel, indirizzo..."
                        className="w-full bg-theme-bg-secondary border border-theme-border rounded-lg px-3 py-2 text-[14px] text-theme-text-primary focus:outline-none focus:ring-2 focus:ring-[#007aff]/40"
                      />
                    </div>
                    <div className="relative">
                      <input
                        type="number"
                        min={0}
                        step={1}
                        value={loc.km}
                        onChange={(e) => {
                          const v = e.target.value
                          patchLoc(loc.id, { km: v === '' ? '' : Number(v) })
                        }}
                        className="w-28 bg-theme-bg-secondary border border-theme-border rounded-lg pl-3 pr-10 py-2 text-[14px] text-right tabular-nums text-theme-text-primary focus:outline-none focus:ring-2 focus:ring-[#007aff]/40"
                        title="Calcolato dall'indirizzo (modificabile)"
                      />
                      <span className="absolute right-3 top-1/2 -translate-y-1/2 text-[12px] text-theme-text-muted pointer-events-none">km</span>
                    </div>
                    <span className="text-[13px] tabular-nums text-theme-text-secondary min-w-[80px] text-right mt-2.5">
                      = €{fee.toFixed(2)}
                    </span>
                    <button
                      onClick={() => removeLoc(loc.id)}
                      className="text-[13px] text-[#ff3b30] hover:text-[#d70015] transition-colors opacity-0 group-hover:opacity-100 mt-2.5"
                    >
                      Rimuovi
                    </button>
                  </div>
                </li>
              )
            })}
            {pickupLocations.length === 0 && (
              <li className="px-5 py-6 text-center text-[13px] text-theme-text-secondary">
                Nessun luogo configurato. L&rsquo;ufficio DR7 e il domicilio restano sempre disponibili.
              </li>
            )}
          </ul>
        </section>
      </div>
    </div>
  )
}

function diffCoeffRows(label: string, cur: CoefficientRow[], prev: CoefficientRow[], out: string[]) {
  const prevIds = new Set(prev.map((r) => r.id))
  const curIds = new Set(cur.map((r) => r.id))
  cur.forEach((r) => {
    if (!prevIds.has(r.id)) out.push(`Coefficienti ${label}: aggiunta "${r.label || 'Nuova riga'}"`)
  })
  prev.forEach((r) => {
    if (!curIds.has(r.id)) out.push(`Coefficienti ${label}: rimossa "${r.label}"`)
  })
  cur.forEach((r) => {
    const p = prev.find((x) => x.id === r.id)
    if (!p) return
    if (p.min !== r.min || p.max !== r.max) out.push(`Coefficienti ${label} / ${r.label}: range ${p.min}-${p.max} → ${r.min}-${r.max}`)
    if (p.coeff !== r.coeff) out.push(`Coefficienti ${label} / ${r.label}: coefficiente ${p.coeff} → ${r.coeff}`)
    if (p.label !== r.label) out.push(`Coefficienti ${label}: "${p.label}" rinominata in "${r.label}"`)
  })
}

// ========== PREZZO DINAMICO (Punto 6) ==========

function PrezzoDinamicoSection({
  config,
  setConfig,
  categories,
}: {
  config: PrezzoDinamicoConfig
  setConfig: (next: PrezzoDinamicoConfig) => void
  /** Lista categorie da Centralina Pro > Categorie & Fasce. Sostituisce
   *  l'hardcoded Supercars/Urban/Aziendali in modo che il raggruppamento
   *  del Revenue Engine resti in sync con quanto definito da direzione. */
  categories: Category[]
}) {
  const [vehicles, setVehicles] = useState<FleetVehicle[]>([])
  const [vehiclesLoading, setVehiclesLoading] = useState(true)
  // Ricerca veicolo (nome o targa) dentro "Prezzi Base + Limiti per Veicolo":
  // restano solo le macchine trovate, sotto il titolo della loro categoria.
  const [cercaVeicolo, setCercaVeicolo] = useState('')
  const qVeicolo = cercaVeicolo.trim().toLowerCase()
  const trovaVeicolo = (v: FleetVehicle, catLabel: string) =>
    !qVeicolo ||
    (v.display_name ?? '').toLowerCase().includes(qVeicolo) ||
    (v.plate ?? '').toLowerCase().replace(/\s/g, '').includes(qVeicolo.replace(/\s/g, '')) ||
    catLabel.toLowerCase().includes(qVeicolo)
  // Current-month revenue per vehicle, computed by the Report (same source of
  // truth as what admins see under Reports). Drives the "raggiunto" indicator
  // next to the per-vehicle monthly target.
  const [vehicleRevenues, setVehicleRevenues] = useState<Record<string, number>>({})

  useEffect(() => {
    let cancelled = false
    ;(async () => {
      const { data } = await supabase
        .from('vehicles')
        .select('id, display_name, daily_rate, category, plate')
        .neq('status', 'retired')
        .order('display_name')
      if (!cancelled) {
        setVehicles((data as FleetVehicle[]) || [])
        setVehiclesLoading(false)
      }
    })()
    return () => {
      cancelled = true
    }
  }, [])

  // Load current-month revenue per vehicle from monthly-report (same calc the
  // admin sees under Reports → Utilizzo Flotta).
  useEffect(() => {
    let cancelled = false
    ;(async () => {
      try {
        const now = new Date()
        const ym = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`
        const res = await fetch(`/.netlify/functions/monthly-report?type=vehicles&month=${ym}`)
        if (!res.ok) return
        const data = await res.json()
        if (cancelled || !data?.vehicles) return
        const map: Record<string, number> = {}
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        data.vehicles.forEach((v: any) => {
          if (v.vehicleId) map[v.vehicleId] = typeof v.totalRevenue === 'number' ? v.totalRevenue : 0
        })
        setVehicleRevenues(map)
      } catch {
        // non-blocking: the UI falls back to a plain "—" for revenue
      }
    })()
    return () => { cancelled = true }
  }, [])

  function patchDyn(p: Partial<DynamicPricingConfig>) {
    setConfig({ ...config, dynamic: { ...config.dynamic, ...p } })
  }
  function patchPrice(scope: 'base_prices' | 'min_prices' | 'max_prices', key: string, value: number | '') {
    patchDyn({ [scope]: { ...config.dynamic[scope], [key]: value } } as Partial<DynamicPricingConfig>)
  }

  return (
    <div className="space-y-8">
      {/* ─── REVENUE ENGINE ─── */}
      <div>
        <h2 className="text-[22px] font-semibold tracking-tight text-theme-text-primary">
          Revenue Engine — Pricing Dinamico
        </h2>
        <p className="text-[14px] text-theme-text-secondary mt-1 mb-5">
          Prezzi dinamici, coefficienti e limiti min/max
        </p>

        {/* Enabled + Mode */}
        <section className="bg-theme-bg-secondary rounded-2xl border border-theme-border shadow-sm p-5 mb-4">
          <div className="flex items-center gap-4 flex-wrap">
            <label className="inline-flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={config.dynamic.enabled}
                onChange={(e) => patchDyn({ enabled: e.target.checked })}
                className="w-5 h-5 accent-[#007aff]"
              />
              <span className="text-[15px] font-semibold text-theme-text-primary">
                Revenue Management attivo
              </span>
            </label>
            <div className="flex-1" />
            <label className="flex items-center gap-2 text-[13px] text-theme-text-secondary">
              <span>Modalita</span>
              <select
                value={config.dynamic.mode}
                onChange={(e) => patchDyn({ mode: e.target.value as DynamicMode })}
                className="bg-theme-bg-secondary border border-theme-border rounded-lg px-3 py-1.5 text-[13px] text-theme-text-primary focus:outline-none focus:ring-2 focus:ring-[#007aff]/40"
              >
                <option value="disabled">Disabilitato</option>
                <option value="suggestion">Suggerimento</option>
                <option value="auto_apply">Applicazione automatica</option>
              </select>
            </label>
          </div>
        </section>

        {/* Prezzi Base + Limiti Min/Max — per veicolo */}
        <section className="bg-theme-bg-secondary rounded-2xl border border-theme-border shadow-sm overflow-hidden mb-4">
          <header className="px-5 pt-5 pb-3">
            <h3 className="text-[15px] font-semibold text-theme-text-primary tracking-tight">
              Prezzi Base + Limiti per Veicolo
            </h3>
            <datalist id="prezzo-dinamico-veicoli">
              {Array.from(new Set(vehicles.map((v) => v.display_name).filter(Boolean))).map((n) => <option key={n} value={n} />)}
            </datalist>
            <input
              type="search"
              value={cercaVeicolo}
              onChange={(e) => setCercaVeicolo(e.target.value)}
              list="prezzo-dinamico-veicoli"
              placeholder="Cerca macchina..."
              className="pointer-events-auto mt-2 w-full max-w-xs bg-theme-bg-secondary border border-theme-border rounded-lg px-3 py-1.5 text-[13px] text-theme-text-primary placeholder:text-theme-text-muted focus:outline-none focus:ring-2 focus:ring-[#007aff]/40"
            />
            <p className="text-[13px] text-theme-text-secondary mt-0.5">
              Override del prezzo base e vincoli min/max applicati dopo i coefficienti — per ogni veicolo della flotta
            </p>
          </header>
          <div className="px-5 pb-5 space-y-3">
            <div className="grid grid-cols-[2fr_repeat(3,minmax(0,1fr))] gap-2 items-center text-[11px] font-medium uppercase tracking-wide text-theme-text-muted px-1">
              <span>Veicolo</span>
              <span className="text-right">Prezzo Base €/g</span>
              <span className="text-right">Min €/g</span>
              <span className="text-right">Max €/g</span>
            </div>
            {vehiclesLoading && (
              <ScheletroTabella righe={6} colonne={4} className="my-3" />
            )}
            {!vehiclesLoading && vehicles.length === 0 && (
              <p className="text-center text-[13px] text-theme-text-secondary py-4">
                Nessun veicolo nella flotta
              </p>
            )}
            <div className="max-h-[600px] overflow-y-auto -mx-1 px-1 space-y-6">
              {/* Raggruppa i veicoli per categoria leggendo la lista da
                  Centralina Pro > Categorie & Fasce (source of truth).
                  Nessuna categoria hardcoded, nessun alias: il match e' puro
                  vehicle.category in DB == categoria.id (case-insensitive).
                  Aggiungi/rinomina una categoria in Categorie & Fasce e qui
                  appare subito. */}
              {categories.map((cat) => {
                const catId = cat.id.toLowerCase()
                const vs = vehicles.filter((v) =>
                  (v.category ?? '').toLowerCase() === catId && trovaVeicolo(v, cat.label)
                )
                if (vs.length === 0) return null
                return (
                  <div key={cat.id}>
                    <h4 className="text-[12px] font-semibold uppercase tracking-wider text-theme-text-secondary mb-2 px-1 sticky top-0 bg-theme-bg-secondary py-1 z-10">
                      {cat.label} <span className="text-theme-text-muted font-normal">· {vs.length}</span>
                    </h4>
                    <div className="space-y-2">
                      {vs.map((v) => (
                        <div key={v.id} className="grid grid-cols-[2fr_repeat(3,minmax(0,1fr))] gap-2 items-center">
                          <div className="min-w-0">
                            <div className="text-[14px] text-theme-text-primary font-medium truncate">{v.display_name}</div>
                            {v.daily_rate != null && (
                              <div className="text-[11px] text-theme-text-muted">listino €{v.daily_rate}/g</div>
                            )}
                          </div>
                          <PriceBox
                            value={config.dynamic.base_prices[v.id] ?? ''}
                            onChange={(val) => patchPrice('base_prices', v.id, val)}
                            placeholder="—"
                          />
                          <PriceBox
                            value={config.dynamic.min_prices[v.id] ?? ''}
                            onChange={(val) => patchPrice('min_prices', v.id, val)}
                          />
                          <PriceBox
                            value={config.dynamic.max_prices[v.id] ?? ''}
                            onChange={(val) => patchPrice('max_prices', v.id, val)}
                          />
                        </div>
                      ))}
                    </div>
                  </div>
                )
              })}
              {(() => {
                // "Altre categorie": fallback per veicoli la cui category DB non
                // matcha NESSUNA categoria di Centralina Pro. Permette a direzione
                // di vedere comunque i veicoli orfani e di settarne i prezzi.
                const known = new Set<string>()
                for (const c of categories) {
                  const id = c.id.toLowerCase()
                  known.add(id)
                  if (id === 'supercars') known.add('exotic')
                  if (id === 'exotic') known.add('supercars')
                }
                const others = vehicles.filter((v) => !known.has((v.category ?? '').toLowerCase()) && trovaVeicolo(v, 'Altre categorie'))
                if (others.length === 0) return null
                return (
                  <div>
                    <h4 className="text-[12px] font-semibold uppercase tracking-wider text-theme-text-secondary mb-2 px-1 sticky top-0 bg-theme-bg-secondary py-1 z-10">
                      Altre categorie <span className="text-theme-text-muted font-normal">· {others.length}</span>
                    </h4>
                    <div className="space-y-2">
                      {others.map((v) => (
                        <div key={v.id} className="grid grid-cols-[2fr_repeat(3,minmax(0,1fr))] gap-2 items-center">
                          <div className="min-w-0">
                            <div className="text-[14px] text-theme-text-primary font-medium truncate">{v.display_name}</div>
                            <div className="text-[11px] text-theme-text-muted">
                              {v.category ?? '—'}
                              {v.daily_rate != null && <> · listino €{v.daily_rate}/g</>}
                            </div>
                          </div>
                          <PriceBox
                            value={config.dynamic.base_prices[v.id] ?? ''}
                            onChange={(val) => patchPrice('base_prices', v.id, val)}
                            placeholder="—"
                          />
                          <PriceBox
                            value={config.dynamic.min_prices[v.id] ?? ''}
                            onChange={(val) => patchPrice('min_prices', v.id, val)}
                          />
                          <PriceBox
                            value={config.dynamic.max_prices[v.id] ?? ''}
                            onChange={(val) => patchPrice('max_prices', v.id, val)}
                          />
                        </div>
                      ))}
                    </div>
                  </div>
                )
              })()}
            </div>
          </div>
        </section>

        {/* Coefficienti */}
        <div className="space-y-4">
          <CoefficientTable
            title="Coefficienti Occupazione"
            subtitle="Moltiplicatore basato sulla % di occupazione della flotta"
            unit="%"
            rows={config.dynamic.occupation_coefficients}
            onChange={(rows) => patchDyn({ occupation_coefficients: rows })}
          />
          <CoefficientTable
            title="Coefficienti Anticipo"
            subtitle="Moltiplicatore basato sui giorni di anticipo della prenotazione"
            unit="giorni"
            rows={config.dynamic.advance_coefficients}
            onChange={(rows) => patchDyn({ advance_coefficients: rows })}
          />
          <CoefficientTable
            title="Coefficienti Durata"
            subtitle="Moltiplicatore basato sulla durata del noleggio"
            unit="giorni"
            rows={config.dynamic.duration_coefficients}
            onChange={(rows) => patchDyn({ duration_coefficients: rows })}
          />
          <CoefficientTable
            title="Coefficienti Gap Calendario"
            subtitle="Vendi giorni isolati tra due prenotazioni a prezzo ridotto — lavora tutti i giorni"
            unit="giorni"
            rows={config.dynamic.calendar_gap_coefficients}
            onChange={(rows) => patchDyn({ calendar_gap_coefficients: rows })}
          />

          {/* Named-bucket coefficient groups (Stagione / Tipo Giorno / Veicolo / Promo) */}
          <NamedCoefficientTable
            title="Coefficienti Stagione"
            subtitle="Contesto generale dell'anno — si combina con occupazione e domanda reale"
            rows={config.dynamic.season_coefficients}
            onChange={(rows) => patchDyn({ season_coefficients: rows })}
          />
          <SeasonByMonthSection
            seasonByMonth={config.dynamic.season_by_month}
            seasonTiers={config.dynamic.season_coefficients}
            onChange={(map) => patchDyn({ season_by_month: map })}
          />
          <NamedCoefficientTable
            title="Coefficienti Tipo Giorno"
            subtitle="Giorno della settimana + prefestivi / ponti / eventi / festività"
            rows={config.dynamic.day_type_coefficients}
            onChange={(rows) => patchDyn({ day_type_coefficients: rows })}
          />
          <SpecialPeriodsSection
            periods={config.dynamic.special_periods}
            dayTypeTiers={config.dynamic.day_type_coefficients}
            onChange={(next) => patchDyn({ special_periods: next })}
          />
          <NamedCoefficientTable
            title="Coefficienti Occupazione Veicolo"
            subtitle="Correzione del singolo mezzo rispetto alla media della categoria"
            rows={config.dynamic.vehicle_occupation_coefficients}
            onChange={(rows) => patchDyn({ vehicle_occupation_coefficients: rows })}
          />

          {/* Promo push (named tiers + live level selector) + per-vehicle targets */}
          <PromoPushSection
            coefficients={config.dynamic.promo_push_coefficients}
            activeLevel={config.dynamic.active_promo_level}
            onChangeCoefficients={(rows) => patchDyn({ promo_push_coefficients: rows })}
            onChangeActiveLevel={(level) => patchDyn({ active_promo_level: level })}
            vehicles={vehicles}
            vehicleTargets={config.dynamic.vehicle_revenue_targets}
            onChangeVehicleTargets={(map) => patchDyn({ vehicle_revenue_targets: map })}
            vehicleRevenues={vehicleRevenues}
          />

          {/* Operating mode (Riempimento / Equilibrio / Protezione / Auto) */}
          <OperatingModeSection
            mode={config.dynamic.operating_mode}
            onChange={(mode) => patchDyn({ operating_mode: mode })}
          />

          {/* Target occupazione per classe × finestra temporale */}
          <OccupancyTargetsSection
            targets={config.dynamic.occupancy_targets}
            onChange={(targets) => patchDyn({ occupancy_targets: targets })}
          />
        </div>
      </div>
    </div>
  )
}

// ── Named-bucket coefficient table (key + label + coeff, no min/max) ──
function NamedCoefficientTable({
  title, subtitle, rows, onChange,
}: {
  title: string
  subtitle: string
  rows: NamedCoeff[]
  onChange: (rows: NamedCoeff[]) => void
}) {
  function patchRow(idx: number, patch: Partial<NamedCoeff>) {
    const next = rows.map((r, i) => (i === idx ? { ...r, ...patch } : r))
    onChange(next)
  }
  function addRow() {
    onChange([...rows, { key: `custom_${rows.length + 1}`, label: 'Nuova voce', coeff: 1 }])
  }
  function removeRow(idx: number) {
    onChange(rows.filter((_, i) => i !== idx))
  }

  return (
    <section className="bg-theme-bg-secondary rounded-2xl border border-theme-border shadow-sm p-5">
      <h3 className="text-[15px] font-semibold text-theme-text-primary tracking-tight">{title}</h3>
      <p className="text-[13px] text-theme-text-secondary mt-0.5 mb-3">{subtitle}</p>
      <div className="grid grid-cols-[1fr_100px_40px] gap-2 items-center text-[11px] font-medium uppercase tracking-wide text-theme-text-muted px-1 mb-1">
        <span>Etichetta</span>
        <span className="text-right">Coeff.</span>
        <span />
      </div>
      <div className="space-y-2">
        {rows.map((r, idx) => (
          <div key={r.key + idx} className="grid grid-cols-[1fr_100px_40px] gap-2 items-center">
            <input
              type="text"
              value={r.label}
              onChange={(e) => patchRow(idx, { label: e.target.value })}
              className="bg-theme-bg-secondary border border-theme-border rounded-lg px-3 py-2 text-[14px] text-theme-text-primary focus:outline-none focus:ring-2 focus:ring-[#007aff]/40"
            />
            <MoneyInput
              value={r.coeff}
              onChange={(__v: string) => patchRow(idx, { coeff: __v === '' ? '' : Number(__v) })}
              className="bg-theme-bg-secondary border border-theme-border rounded-lg px-3 py-2 text-[14px] text-right tabular-nums text-theme-text-primary focus:outline-none focus:ring-2 focus:ring-[#007aff]/40"
            />
            <button
              type="button"
              onClick={() => removeRow(idx)}
              title="Rimuovi"
              className="text-[#ff3b30] hover:bg-red-50 rounded-lg h-9 w-9 flex items-center justify-center"
            >
              −
            </button>
          </div>
        ))}
      </div>
      <button
        type="button"
        onClick={addRow}
        className="mt-3 text-[#007aff] text-[13px] font-medium hover:underline"
      >
        + Aggiungi voce
      </button>
    </section>
  )
}

// ── Promo Push with active-level selector ──
function PromoPushSection({
  coefficients, activeLevel, onChangeCoefficients, onChangeActiveLevel,
  vehicles, vehicleTargets, onChangeVehicleTargets, vehicleRevenues,
}: {
  coefficients: NamedCoeff[]
  activeLevel: string
  onChangeCoefficients: (rows: NamedCoeff[]) => void
  onChangeActiveLevel: (level: string) => void
  vehicles: FleetVehicle[]
  vehicleTargets: Record<string, VehicleRevenueTarget>
  onChangeVehicleTargets: (map: Record<string, VehicleRevenueTarget>) => void
  vehicleRevenues: Record<string, number>
}) {
  function getTiers(vid: string): VehicleRevenueTier[] {
    return vehicleTargets[vid]?.tiers || []
  }

  function commitTiers(vid: string, nextTiers: VehicleRevenueTier[]) {
    // Keep empty tiers as-is while the admin is editing — an all-empty row is
    // simply a newly-added threshold waiting for input. The engine already skips
    // half-configured tiers at runtime, so there's no risk of them affecting
    // pricing. Admins remove unwanted rows explicitly via the "−" button.
    if (nextTiers.length === 0) {
      const { [vid]: _drop, ...rest } = vehicleTargets
      void _drop
      onChangeVehicleTargets(rest)
    } else {
      onChangeVehicleTargets({ ...vehicleTargets, [vid]: { tiers: nextTiers } })
    }
  }

  function patchTier(vid: string, idx: number, p: Partial<VehicleRevenueTier>) {
    const prev = getTiers(vid)
    const next = prev.map((t, i) => (i === idx ? { ...t, ...p } : t))
    commitTiers(vid, next)
  }

  function addTier(vid: string) {
    const prev = getTiers(vid)
    commitTiers(vid, [...prev, { min_revenue: '', coeff: '' }])
  }

  function removeTier(vid: string, idx: number) {
    const prev = getTiers(vid)
    commitTiers(vid, prev.filter((_, i) => i !== idx))
  }

  return (
    <section className="bg-theme-bg-secondary rounded-2xl border border-theme-border shadow-sm p-5">
      <h3 className="text-[15px] font-semibold text-theme-text-primary tracking-tight">
        Coefficienti Spinta Direzionale (Promo)
      </h3>
      <p className="text-[13px] text-theme-text-secondary mt-0.5 mb-3">
        Moltiplicatore per campagne e promo — attivalo solo quando serve.
      </p>
      <label className="block mb-4">
        <span className="block text-[11px] font-medium uppercase tracking-wide text-theme-text-muted mb-1">
          Livello attivo adesso
        </span>
        <select
          value={activeLevel}
          onChange={(e) => onChangeActiveLevel(e.target.value)}
          className="bg-theme-bg-secondary border border-theme-border rounded-lg px-3 py-2 text-[14px] text-theme-text-primary focus:outline-none focus:ring-2 focus:ring-[#007aff]/40"
        >
          <option value="">Nessuna promo (coeff. 1,00)</option>
          {coefficients.map((c) => (
            <option key={c.key} value={c.key}>{c.label} — {typeof c.coeff === 'number' ? c.coeff.toFixed(2) : c.coeff}</option>
          ))}
        </select>
      </label>
      <NamedCoefficientTable
        title=""
        subtitle=""
        rows={coefficients}
        onChange={onChangeCoefficients}
      />

      {/* Per-vehicle monthly revenue target → coefficient */}
      <div className="mt-6 pt-5 border-t border-theme-border">
        <h4 className="text-[14px] font-semibold text-theme-text-primary tracking-tight">
          Obiettivo Mensile per Veicolo
        </h4>
        <p className="text-[12px] text-theme-text-secondary mt-0.5 mb-3">
          Quando un veicolo raggiunge la soglia di incasso mensile nel mese del noleggio (es. preventivo per agosto → controlla l'incasso di agosto), il coefficiente moltiplica la tariffa. La soglia piu' alta raggiunta vince. Si combina con la promo globale qui sopra.
        </p>

        {vehicles.length === 0 ? (
          <p className="text-[13px] text-theme-text-muted py-3 text-center border border-dashed border-theme-border rounded-lg">
            Nessun veicolo nella flotta.
          </p>
        ) : (
          <div className="max-h-[600px] overflow-y-auto -mx-1 px-1 space-y-4">
            {vehicles.map(v => {
              const tiers = getTiers(v.id)
              const currentRevenue = vehicleRevenues[v.id]
              const hasRevenue = typeof currentRevenue === 'number'
              // Highest reached tier (for live "active" indicator).
              const configuredTiers = tiers
                .map((t, i) => ({ idx: i, min: typeof t.min_revenue === 'number' ? t.min_revenue : null, coeff: typeof t.coeff === 'number' ? t.coeff : null }))
                .filter(t => t.min !== null && t.coeff !== null && (t.min as number) > 0 && (t.coeff as number) > 0)
              const reachedIdx = hasRevenue
                ? configuredTiers
                    .filter(t => (currentRevenue as number) >= (t.min as number))
                    .sort((a, b) => (b.min as number) - (a.min as number))[0]?.idx
                : undefined

              return (
                <div key={v.id} className="rounded-xl border border-theme-border p-3">
                  {/* Header row: vehicle + live monthly revenue */}
                  <div className="flex items-start justify-between gap-3 mb-2">
                    <div className="min-w-0">
                      <div className="text-[14px] text-theme-text-primary font-semibold truncate">{v.display_name}</div>
                      <div className="text-[11px] text-theme-text-muted font-mono">{v.plate || '— senza targa'}</div>
                    </div>
                    <div className="text-right shrink-0">
                      <div className="text-[10px] uppercase tracking-wide text-theme-text-muted">Incasso mese corrente</div>
                      <div className="text-[14px] text-theme-text-primary font-semibold tabular-nums">
                        {hasRevenue ? `€${(currentRevenue as number).toFixed(0)}` : '—'}
                      </div>
                    </div>
                  </div>

                  {/* Tier list */}
                  {tiers.length === 0 ? (
                    <p className="text-[12px] text-theme-text-muted py-2 text-center border border-dashed border-theme-border rounded-lg">
                      Nessuna soglia configurata — clicca "+" per aggiungerne una.
                    </p>
                  ) : (
                    <div className="space-y-1.5">
                      <div className="grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto] gap-2 items-center text-[10px] font-medium uppercase tracking-wide text-theme-text-muted px-1">
                        <span>Incasso minimo (€)</span>
                        <span className="text-right">Coeff.</span>
                        <span></span>
                      </div>
                      {tiers.map((t, idx) => {
                        const isReached = reachedIdx === idx
                        return (
                          <div
                            key={idx}
                            className={`grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto] gap-2 items-center ${isReached ? 'rounded-md bg-green-50 px-1 py-0.5' : ''}`}
                          >
                            <PriceBox
                              value={t.min_revenue}
                              onChange={(val) => patchTier(v.id, idx, { min_revenue: val })}
                              placeholder="—"
                            />
                            <CoeffBox
                              value={t.coeff}
                              onChange={(val) => patchTier(v.id, idx, { coeff: val })}
                            />
                            <button
                              type="button"
                              onClick={() => removeTier(v.id, idx)}
                              className="text-[#ff3b30] hover:text-[#d70015] text-[18px] px-2 leading-none"
                              aria-label="Rimuovi soglia"
                            >−</button>
                          </div>
                        )
                      })}
                    </div>
                  )}

                  {/* Add tier button */}
                  <button
                    type="button"
                    onClick={() => addTier(v.id)}
                    className="mt-2 inline-flex items-center gap-1 text-[13px] text-[#007aff] hover:text-[#0051d5]"
                  >
                    <span className="text-[16px] leading-none">+</span>
                    <span>Aggiungi soglia</span>
                  </button>
                </div>
              )
            })}
          </div>
        )}
      </div>
    </section>
  )
}

// ── Operating mode ──
function OperatingModeSection({
  mode, onChange,
}: {
  mode: OperatingMode
  onChange: (mode: OperatingMode) => void
}) {
  const options: { value: OperatingMode; label: string; hint: string }[] = [
    { value: 'auto', label: 'Auto', hint: 'Il sistema sceglie la modalità in base ai target' },
    { value: 'riempimento', label: 'Riempimento', hint: 'Occupazione sotto target — prezzi aggressivi, gap + promo attive' },
    { value: 'equilibrio', label: 'Equilibrio', hint: 'Occupazione in linea — prezzo stabile, promo limitate' },
    { value: 'protezione', label: 'Protezione', hint: 'Occupazione alta — aumento prezzi, nessuna promo' },
  ]
  return (
    <section className="bg-theme-bg-secondary rounded-2xl border border-theme-border shadow-sm p-5">
      <h3 className="text-[15px] font-semibold text-theme-text-primary tracking-tight">Modalità Operativa</h3>
      <p className="text-[13px] text-theme-text-secondary mt-0.5 mb-3">
        Strategia globale corrente del revenue engine.
      </p>
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        {options.map((o) => (
          <label
            key={o.value}
            className={`cursor-pointer rounded-xl border p-3 transition-colors ${
              mode === o.value ? 'border-[#007aff] bg-[#007aff]/5' : 'border-theme-border hover:border-black/20'
            }`}
          >
            <input
              type="radio"
              name="operating-mode"
              value={o.value}
              checked={mode === o.value}
              onChange={() => onChange(o.value)}
              className="sr-only"
            />
            <div className="font-semibold text-[14px] text-theme-text-primary">{o.label}</div>
            <div className="text-[12px] text-theme-text-secondary mt-1">{o.hint}</div>
          </label>
        ))}
      </div>
    </section>
  )
}

// ── Target occupancy per vehicle class × advance window ──
// ── Month → Season tier mapping ──
function SeasonByMonthSection({
  seasonByMonth, seasonTiers, onChange,
}: {
  seasonByMonth: Record<string, string>
  seasonTiers: NamedCoeff[]
  onChange: (map: Record<string, string>) => void
}) {
  const months = [
    'Gennaio', 'Febbraio', 'Marzo', 'Aprile', 'Maggio', 'Giugno',
    'Luglio', 'Agosto', 'Settembre', 'Ottobre', 'Novembre', 'Dicembre',
  ]
  return (
    <section className="bg-theme-bg-secondary rounded-2xl border border-theme-border shadow-sm p-5">
      <h3 className="text-[15px] font-semibold text-theme-text-primary tracking-tight">
        Stagione per Mese
      </h3>
      <p className="text-[13px] text-theme-text-secondary mt-0.5 mb-3">
        Quale tier di stagione applicare a ogni mese. Il coefficiente arriva dalla tabella sopra.
      </p>
      <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-3 gap-x-5 gap-y-2">
        {months.map((name, i) => {
          const m = String(i + 1)
          const currentTier = seasonByMonth[m] || ''
          const tierData = seasonTiers.find(t => t.key === currentTier)
          const badgeClass = tierData && typeof tierData.coeff === 'number'
            ? tierData.coeff < 1 ? 'bg-green-100 text-green-700'
            : tierData.coeff > 1 ? 'bg-red-100 text-red-700'
            : 'bg-gray-100 text-gray-600'
            : 'bg-gray-100 text-gray-400'
          return (
            <div key={m} className="py-2 border-b border-theme-border last:border-0">
              {/* Header row: month name + coefficient badge */}
              <div className="flex items-center justify-between mb-1.5">
                <span className="text-[13px] text-black font-semibold">{name}</span>
                <span className={`shrink-0 inline-flex items-center justify-center min-w-[48px] px-2 py-0.5 rounded-md text-[11px] font-bold tabular-nums ${badgeClass}`}>
                  {tierData && typeof tierData.coeff === 'number' ? `×${tierData.coeff.toFixed(2)}` : '—'}
                </span>
              </div>
              {/* Select full-width on its own line */}
              <select
                value={currentTier}
                onChange={(e) => onChange({ ...seasonByMonth, [m]: e.target.value })}
                className="w-full bg-theme-bg-secondary border border-theme-border rounded-lg px-2 py-1.5 text-[13px] text-black font-medium focus:outline-none focus:ring-2 focus:ring-[#007aff]/40"
              >
                <option value="">— (nessuna)</option>
                {seasonTiers.map((t) => (
                  <option key={t.key} value={t.key}>{t.label}</option>
                ))}
              </select>
            </div>
          )
        })}
      </div>
    </section>
  )
}

// ── Date → Day-type tier classification ──
// Weekdays (Lunedì…Domenica) are auto-inferred from each date's day-of-week.
// This section is for calling out SPECIFIC dates that are NOT plain weekdays:
// prefestivo / ponte / evento / festività. Weekday tiers are filtered out of
// the dropdown so the admin only picks relevant categories.
function SpecialPeriodsSection({
  periods, dayTypeTiers, onChange,
}: {
  periods: SpecialPeriod[]
  dayTypeTiers: NamedCoeff[]
  onChange: (next: SpecialPeriod[]) => void
}) {
  const WEEKDAY_KEYS = new Set([
    'monday', 'tuesday', 'wednesday', 'thursday',
    'friday', 'saturday', 'sunday',
  ])
  const specialTiers = dayTypeTiers.filter(t => !WEEKDAY_KEYS.has(t.key))

  function patch(idx: number, p: Partial<SpecialPeriod>) {
    onChange(periods.map((row, i) => (i === idx ? { ...row, ...p } : row)))
  }
  function remove(idx: number) {
    onChange(periods.filter((_, i) => i !== idx))
  }
  function addPeriod() {
    const today = new Date().toISOString().slice(0, 10)
    const firstTier = specialTiers[0]?.key || ''
    onChange([...periods, { start_date: today, end_date: today, day_type_key: firstTier }])
  }

  return (
    <section className="bg-theme-bg-secondary rounded-2xl border border-theme-border shadow-sm p-5">
      <h3 className="text-[15px] font-semibold text-theme-text-primary tracking-tight">
        Classificazione Periodi Speciali
      </h3>
      <p className="text-[13px] text-theme-text-secondary mt-0.5 mb-3">
        Assegna un tipo a un periodo di date (es. ponte dell'Immacolata, vacanze natalizie, evento). I giorni della settimana restano calcolati automaticamente al di fuori dei periodi definiti.
      </p>

      {periods.length === 0 && (
        <div className="text-[13px] text-theme-text-muted py-3 text-center border border-dashed border-theme-border rounded-lg mb-3">
          Nessun periodo definito. Ogni data verrà classificata come semplice giorno della settimana.
        </div>
      )}

      {periods.length > 0 && (
        <div className="grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)_minmax(0,1.4fr)_auto_auto] gap-2 items-center text-[10px] font-medium uppercase tracking-wide text-theme-text-muted px-1 mb-1">
          <span>Data inizio</span>
          <span>Data fine</span>
          <span>Tipo</span>
          <span className="text-right">Coeff.</span>
          <span></span>
        </div>
      )}

      <div className="space-y-2">
        {periods.map((p, idx) => {
          const tierData = dayTypeTiers.find(t => t.key === p.day_type_key)
          const badgeClass = tierData && typeof tierData.coeff === 'number'
            ? tierData.coeff < 1 ? 'bg-green-100 text-green-700'
            : tierData.coeff > 1 ? 'bg-red-100 text-red-700'
            : 'bg-gray-100 text-gray-600'
            : 'bg-gray-100 text-gray-400'
          const invalidRange = !!p.start_date && !!p.end_date && p.end_date < p.start_date
          return (
            <div key={idx} className="grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)_minmax(0,1.4fr)_auto_auto] gap-2 items-center">
              <EuropeanDateInput
                value={p.start_date}
                onChange={(__v: string) => patch(idx, { start_date: __v })}
                className={`bg-theme-bg-secondary border rounded-lg px-2 py-1.5 text-[13px] text-black font-medium focus:outline-none focus:ring-2 focus:ring-[#007aff]/40 ${invalidRange ? 'border-red-400' : 'border-theme-border'}`}
              />
              <EuropeanDateInput
                value={p.end_date}
                min={p.start_date || undefined}
                onChange={(__v: string) => patch(idx, { end_date: __v })}
                className={`bg-theme-bg-secondary border rounded-lg px-2 py-1.5 text-[13px] text-black font-medium focus:outline-none focus:ring-2 focus:ring-[#007aff]/40 ${invalidRange ? 'border-red-400' : 'border-theme-border'}`}
              />
              <select
                value={p.day_type_key}
                onChange={(e) => patch(idx, { day_type_key: e.target.value })}
                className="w-full bg-theme-bg-secondary border border-theme-border rounded-lg px-2 py-1.5 text-[13px] text-black font-medium focus:outline-none focus:ring-2 focus:ring-[#007aff]/40"
              >
                <option value="">— (nessuna)</option>
                {specialTiers.map((t) => (
                  <option key={t.key} value={t.key}>{t.label}</option>
                ))}
              </select>
              <span className={`shrink-0 inline-flex items-center justify-center min-w-[52px] px-2 py-1 rounded-md text-[11px] font-bold tabular-nums ${badgeClass}`}>
                {tierData && typeof tierData.coeff === 'number' ? `×${tierData.coeff.toFixed(2)}` : '—'}
              </span>
              <button
                type="button"
                onClick={() => remove(idx)}
                className="text-[#ff3b30] hover:text-[#d70015] text-[16px] px-2 leading-none"
                aria-label="Rimuovi"
              >−</button>
            </div>
          )
        })}
      </div>

      <button
        type="button"
        onClick={addPeriod}
        disabled={specialTiers.length === 0}
        className="mt-3 text-[13px] text-[#007aff] hover:text-[#0051d5] disabled:text-theme-text-muted disabled:cursor-not-allowed"
      >
        + Aggiungi periodo speciale
      </button>
      {specialTiers.length === 0 && (
        <p className="text-[11px] text-[#ff9500] mt-2">
          Aggiungi prima dei tipi non-settimanali (prefestivo, ponte, evento…) alla tabella sopra.
        </p>
      )}
    </section>
  )
}

function OccupancyTargetsSection({
  targets, onChange,
}: {
  targets: DynamicPricingConfig['occupancy_targets']
  onChange: (t: DynamicPricingConfig['occupancy_targets']) => void
}) {
  const classes: { key: keyof DynamicPricingConfig['occupancy_targets']; label: string }[] = [
    { key: 'utilitarie', label: 'Utilitarie' },
    { key: 'suv_premium', label: 'SUV / Premium' },
    { key: 'luxury', label: 'Luxury' },
  ]
  const windows: { key: keyof OccupancyTargets; label: string }[] = [
    { key: 'd30plus', label: '30+ gg' },
    { key: 'd15_29', label: '15–29 gg' },
    { key: 'd7_14', label: '7–14 gg' },
    { key: 'd3_6', label: '3–6 gg' },
    { key: 'd0_2', label: '0–2 gg' },
  ]
  const handleChange = (clsKey: keyof typeof targets, winKey: keyof OccupancyTargets, raw: string) => {
    const v = raw.replace(/[^0-9]/g, '')
    onChange({
      ...targets,
      [clsKey]: { ...targets[clsKey], [winKey]: v === '' ? '' : Math.min(100, Number(v)) },
    })
  }
  return (
    <section className="bg-theme-bg-secondary rounded-2xl border border-theme-border shadow-sm p-5">
      <h3 className="text-[15px] font-semibold text-theme-text-primary tracking-tight">
        Target Occupazione per Classe × Finestra Temporale
      </h3>
      <p className="text-[13px] text-theme-text-secondary mt-0.5 mb-3">
        % attesa di occupazione rispetto al ritiro. Sotto target → sistema più aggressivo; sopra → protezione margine.
      </p>

      {/* Mobile / narrow: stacked cards per class */}
      <div className="space-y-4 md:hidden">
        {classes.map((cls) => (
          <div key={cls.key} className="rounded-xl border border-theme-border p-3">
            <div className="text-[13px] font-semibold text-black mb-2">{cls.label}</div>
            <div className="grid grid-cols-2 gap-2">
              {windows.map((w) => (
                <label key={w.key} className="flex items-center justify-between gap-2 rounded-lg bg-gray-50 px-2 py-1.5">
                  <span className="text-[11px] uppercase tracking-wide text-theme-text-secondary">{w.label}</span>
                  <div className="relative">
                    <input
                      type="text"
                      inputMode="numeric"
                      pattern="[0-9]*"
                      value={targets[cls.key][w.key] === '' ? '' : String(targets[cls.key][w.key])}
                      onChange={(e) => handleChange(cls.key, w.key, e.target.value)}
                      className="w-16 text-right tabular-nums bg-theme-bg-secondary text-black border border-theme-border rounded-md pr-6 pl-2 py-1 text-[13px] font-semibold focus:outline-none focus:ring-2 focus:ring-[#007aff]/40"
                    />
                    <span className="absolute right-2 top-1/2 -translate-y-1/2 text-[11px] text-theme-text-muted">%</span>
                  </div>
                </label>
              ))}
            </div>
          </div>
        ))}
      </div>

      {/* Tablet / desktop: compact table */}
      <div className="hidden md:block overflow-x-auto">
      <table className="min-w-full text-[13px]">
        <thead>
          <tr className="text-[11px] uppercase tracking-wide text-theme-text-muted">
            <th className="text-left py-2 pr-4">Classe</th>
            {windows.map((w) => (
              <th key={w.key} className="text-right px-2">{w.label}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {classes.map((cls) => (
            <tr key={cls.key} className="border-t border-theme-border">
              <td className="py-2 pr-4 font-medium text-theme-text-primary">{cls.label}</td>
              {windows.map((w) => (
                <td key={w.key} className="py-2 px-2">
                  <div className="relative">
                    <input
                      type="text"
                      inputMode="numeric"
                      pattern="[0-9]*"
                      value={targets[cls.key][w.key] === '' ? '' : String(targets[cls.key][w.key])}
                      onChange={(e) => handleChange(cls.key, w.key, e.target.value)}
                      className="w-20 text-right tabular-nums bg-theme-bg-secondary text-black border border-theme-border rounded-lg pr-6 pl-2 py-1 text-[13px] font-semibold focus:outline-none focus:ring-2 focus:ring-[#007aff]/40"
                    />
                    <span className="absolute right-2 top-1/2 -translate-y-1/2 text-[11px] text-theme-text-muted">%</span>
                  </div>
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
      </div>
    </section>
  )
}

function PriceBox({
  value,
  onChange,
  placeholder,
}: {
  value: number | ''
  onChange: (v: number | '') => void
  placeholder?: string
}) {
  return (
    <div className="relative">
      <span className="absolute left-3 top-1/2 -translate-y-1/2 text-[13px] text-theme-text-muted pointer-events-none">€</span>
      <MoneyInput
        min={0}
        placeholder={placeholder}
        value={value}
        onChange={(__v: string) => {
          const v = __v
          onChange(v === '' ? '' : Number(v))
        }}
        className="w-full bg-theme-bg-secondary border border-theme-border rounded-lg pl-7 pr-3 py-2 text-[14px] text-right tabular-nums text-theme-text-primary focus:outline-none focus:ring-2 focus:ring-[#007aff]/40"
      />
    </div>
  )
}

function CoeffBox({
  value,
  onChange,
  placeholder,
}: {
  value: number | ''
  onChange: (v: number | '') => void
  placeholder?: string
}) {
  return (
    <div className="relative">
      <span className="absolute left-3 top-1/2 -translate-y-1/2 text-[13px] text-theme-text-muted pointer-events-none">×</span>
      <MoneyInput
        min={0}
        placeholder={placeholder}
        value={value}
        onChange={(__v: string) => {
          const v = __v
          onChange(v === '' ? '' : Number(v))
        }}
        className="w-full bg-theme-bg-secondary border border-theme-border rounded-lg pl-7 pr-3 py-2 text-[14px] text-right tabular-nums text-theme-text-primary focus:outline-none focus:ring-2 focus:ring-[#007aff]/40"
      />
    </div>
  )
}

function CoefficientTable({
  title,
  subtitle,
  unit,
  rows,
  onChange,
}: {
  title: string
  subtitle: string
  unit: string
  rows: CoefficientRow[]
  onChange: (next: CoefficientRow[]) => void
}) {
  function patch(id: string, p: Partial<CoefficientRow>) {
    onChange(rows.map((r) => (r.id === id ? { ...r, ...p } : r)))
  }
  function remove(id: string) {
    onChange(rows.filter((r) => r.id !== id))
  }
  function add() {
    onChange([...rows, { id: uid(), min: 0, max: 0, coeff: 1, label: '' }])
  }

  return (
    <section className="bg-theme-bg-secondary rounded-2xl border border-theme-border shadow-sm overflow-hidden">
      <header className="px-5 pt-5 pb-3">
        <h3 className="text-[15px] font-semibold text-theme-text-primary tracking-tight">
          {title}
        </h3>
        <p className="text-[13px] text-theme-text-secondary mt-0.5">{subtitle}</p>
      </header>

      <div className="px-5 pb-4">
        <div className="grid grid-cols-[80px_80px_80px_1fr_32px] gap-2 items-center px-1 mb-2">
          <span className="text-[11px] font-medium uppercase tracking-wide text-theme-text-muted">Min {unit}</span>
          <span className="text-[11px] font-medium uppercase tracking-wide text-theme-text-muted">Max {unit}</span>
          <span className="text-[11px] font-medium uppercase tracking-wide text-theme-text-muted">Coeff.</span>
          <span className="text-[11px] font-medium uppercase tracking-wide text-theme-text-muted">Etichetta</span>
          <span />
        </div>

        <div className="space-y-1.5">
          {rows.map((r) => (
            <div key={r.id} className="grid grid-cols-[80px_80px_80px_1fr_32px] gap-2 items-center group">
              <input
                type="number"
                value={r.min}
                onChange={(e) => {
                  const v = e.target.value
                  patch(r.id, { min: v === '' ? '' : Number(v) })
                }}
                className="bg-theme-bg-secondary border border-theme-border rounded-md px-2 py-1.5 text-[13px] text-right tabular-nums text-theme-text-primary focus:outline-none focus:ring-2 focus:ring-[#007aff]/40"
              />
              <input
                type="number"
                value={r.max}
                onChange={(e) => {
                  const v = e.target.value
                  patch(r.id, { max: v === '' ? '' : Number(v) })
                }}
                className="bg-theme-bg-secondary border border-theme-border rounded-md px-2 py-1.5 text-[13px] text-right tabular-nums text-theme-text-primary focus:outline-none focus:ring-2 focus:ring-[#007aff]/40"
              />
              <MoneyInput
                value={r.coeff}
                onChange={(__v: string) => {
                  const v = __v
                  patch(r.id, { coeff: v === '' ? '' : Number(v) })
                }}
                className="bg-theme-bg-secondary border border-theme-border rounded-md px-2 py-1.5 text-[13px] text-right tabular-nums text-theme-text-primary focus:outline-none focus:ring-2 focus:ring-[#007aff]/40"
              />
              <input
                type="text"
                value={r.label}
                onChange={(e) => patch(r.id, { label: e.target.value })}
                placeholder="Descrizione"
                className="bg-theme-bg-secondary border border-theme-border rounded-md px-2 py-1.5 text-[13px] text-theme-text-primary focus:outline-none focus:ring-2 focus:ring-[#007aff]/40"
              />
              <button
                onClick={() => remove(r.id)}
                className="opacity-0 group-hover:opacity-100 focus:opacity-100 flex items-center justify-center w-8 h-8 rounded-full text-[#ff3b30] hover:bg-[#ff3b30]/10 transition-all"
                aria-label="Rimuovi"
              >
                <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6M1 7h22M9 7V4a2 2 0 012-2h2a2 2 0 012 2v3" />
                </svg>
              </button>
            </div>
          ))}
          {rows.length === 0 && (
            <p className="text-center text-[13px] text-theme-text-secondary py-4">
              Nessuna riga
            </p>
          )}
        </div>

        <button
          onClick={add}
          className="mt-3 inline-flex items-center gap-1.5 text-[13px] font-medium text-[#007aff] hover:text-[#0066d6] transition-colors"
        >
          <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.5} d="M12 4v16m8-8H4" />
          </svg>
          Aggiungi riga
        </button>
      </div>
    </section>
  )
}

// ========== PREVENTIVI (Punto 7) ==========

function PreventiviSection({
  preventivi,
  setPreventivi,
}: {
  preventivi: PreventiviConfig
  setPreventivi: (next: PreventiviConfig) => void
}) {
  function patchMsg(key: string, p: Partial<PreventivoMessage>) {
    setPreventivi({
      ...preventivi,
      messaggi: preventivi.messaggi.map((m) => (m.key === key ? { ...m, ...p } : m)),
    })
  }

  return (
    <div className="space-y-6">
      <div>
        <h2 className="text-[22px] font-semibold tracking-tight text-theme-text-primary">
          Impostazioni Preventivi
        </h2>
        <p className="text-[14px] text-theme-text-secondary mt-1">
          Maggiorazione, scadenza e messaggi di sistema
        </p>
      </div>

      {/* Maggiorazione + Scadenza */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
        <section className="bg-theme-bg-secondary rounded-2xl border border-theme-border shadow-sm p-5">
          <h3 className="text-[15px] font-semibold text-theme-text-primary mb-1">
            Maggiorazione
          </h3>
          <p className="text-[12px] text-theme-text-secondary mb-3">
            Applicata sul totale del preventivo
          </p>
          <div className="relative w-28">
            <input
              type="number"
              min={0}
              max={100}
              value={preventivi.maggiorazione_pct}
              onChange={(e) => {
                const v = e.target.value
                setPreventivi({ ...preventivi, maggiorazione_pct: v === '' ? '' : Number(v) })
              }}
              className="w-full bg-theme-bg-secondary border border-theme-border rounded-lg pl-3 pr-8 py-2 text-[14px] text-right tabular-nums text-theme-text-primary focus:outline-none focus:ring-2 focus:ring-[#007aff]/40"
            />
            <span className="absolute right-3 top-1/2 -translate-y-1/2 text-[13px] text-theme-text-muted pointer-events-none">%</span>
          </div>
        </section>

        <section className="bg-theme-bg-secondary rounded-2xl border border-theme-border shadow-sm p-5">
          <h3 className="text-[15px] font-semibold text-theme-text-primary mb-1">
            Scadenza Default
          </h3>
          <p className="text-[12px] text-theme-text-secondary mb-3">
            Validita del preventivo dopo l'invio
          </p>
          <div className="relative w-28">
            <input
              type="number"
              min={0}
              value={preventivi.scadenza_default_ore}
              onChange={(e) => {
                const v = e.target.value
                setPreventivi({ ...preventivi, scadenza_default_ore: v === '' ? '' : Number(v) })
              }}
              className="w-full bg-theme-bg-secondary border border-theme-border rounded-lg pl-3 pr-12 py-2 text-[14px] text-right tabular-nums text-theme-text-primary focus:outline-none focus:ring-2 focus:ring-[#007aff]/40"
            />
            <span className="absolute right-3 top-1/2 -translate-y-1/2 text-[13px] text-theme-text-muted pointer-events-none">ore</span>
          </div>
        </section>
      </div>

      {/* Messaggi di Sistema Preventivo */}
      <section className="bg-theme-bg-secondary rounded-2xl border border-theme-border shadow-sm overflow-hidden">
        <header className="px-5 pt-5 pb-3">
          <h3 className="text-[17px] font-semibold text-theme-text-primary tracking-tight">
            Messaggi di Sistema — Preventivi
          </h3>
          <p className="text-[13px] text-theme-text-secondary mt-0.5">
            Template usati dal sistema per i preventivi
          </p>
        </header>

        <ul className="divide-y divide-black/5">
          {preventivi.messaggi.map((m) => {
            const isDeprecated = m.key === 'preventivo_whatsapp'
            return (
              <li key={m.key} className="p-5">
                <div className="flex items-start gap-3 mb-3">
                  <label className="inline-flex items-center cursor-pointer pt-0.5">
                    <input
                      type="checkbox"
                      checked={m.is_enabled}
                      onChange={(e) => patchMsg(m.key, { is_enabled: e.target.checked })}
                      className="w-4 h-4 accent-[#007aff]"
                      disabled={isDeprecated}
                    />
                  </label>
                  <div className="flex-1 min-w-0">
                    <h4 className="text-[14px] font-semibold text-theme-text-primary">
                      {m.label}
                    </h4>
                    <p className="text-[12px] text-theme-text-secondary mt-0.5">
                      {m.description}
                    </p>
                    <p className="text-[11px] text-theme-text-muted mt-0.5 font-mono">{m.key}</p>
                  </div>
                </div>
                {isDeprecated ? (
                  <div className="w-full bg-[#fff8e1] border border-[#f0c36d]/60 rounded-lg px-3 py-3 text-[13px] text-[#6b4e00] leading-relaxed">
                    <strong>Questo campo è stato spostato.</strong><br />
                    Il testo del preventivo WhatsApp si modifica in{' '}
                    <strong>Messaggi di Sistema Pro → Conferma Preventivo Inviato</strong>.
                    <br />
                    <span className="text-[12px] text-[#8a6d00]">
                      (Lo slot qui è deprecato e non viene più letto come template.)
                    </span>
                  </div>
                ) : (
                  <textarea
                    value={m.body}
                    onChange={(e) => patchMsg(m.key, { body: e.target.value })}
                    rows={5}
                    className="w-full bg-theme-bg-primary border border-theme-border rounded-lg px-3 py-2 text-[13px] text-theme-text-primary placeholder:text-theme-text-muted focus:outline-none focus:ring-2 focus:ring-[#007aff]/40 resize-y font-mono leading-relaxed"
                  />
                )}
              </li>
            )
          })}
        </ul>
      </section>
    </div>
  )
}

// ========== DANNI & PENALI (Punto 8) ==========

function DanniPenaliSection({
  penali,
  setPenali,
  danni,
  setDanni,
  categories,
}: {
  penali: PenaliConfig
  setPenali: (next: PenaliConfig) => void
  danni: DanniConfig
  setDanni: (next: DanniConfig) => void
  categories: Category[]
}) {
  const [kind, setKind] = useState<'penali' | 'danni'>('penali')
  const config = kind === 'penali' ? penali : danni
  const setConfig = kind === 'penali' ? setPenali : setDanni
  const itemNoun = kind === 'penali' ? 'penale' : 'danno'
  const titleNoun = kind === 'penali' ? 'Penali' : 'Danni'
  return (
    <div className="space-y-6">
      <div>
        <h2 className="text-[22px] font-semibold tracking-tight text-theme-text-primary">
          Danni &amp; Penali
        </h2>
        <p className="text-[14px] text-theme-text-secondary mt-1">
          Listino di Danni e Penali per categoria veicolo. Quando l&apos;admin apre il modale
          di addebito su una prenotazione, le voci abilitate qui vengono proposte automaticamente
          con prezzi e descrizione.
        </p>
      </div>

      {/* Kind toggle (Penali / Danni) */}
      <div className="inline-flex rounded-full bg-theme-bg-primary p-1 gap-1">
        {(['penali', 'danni'] as const).map((k) => {
          const active = k === kind
          return (
            <button
              key={k}
              onClick={() => setKind(k)}
              className={`px-4 py-1.5 text-[13px] font-medium rounded-full transition-colors ${
                active
                  ? 'bg-theme-bg-secondary text-theme-text-primary shadow-sm'
                  : 'text-theme-text-secondary hover:text-theme-text-primary'
              }`}
            >
              {k === 'penali' ? 'Penali' : 'Danni'}
            </button>
          )
        })}
      </div>

      <FeeListEditor
        config={config}
        setConfig={setConfig as (next: PenaliConfig) => void}
        titleNoun={titleNoun}
        itemNoun={itemNoun}
        categories={categories}
        sforoDaContratto={kind === 'penali'}
      />
    </div>
  )
}

function FeeListEditor({
  config,
  setConfig,
  titleNoun,
  itemNoun,
  categories,
  sforoDaContratto = false,
}: {
  config: PenaliConfig
  setConfig: (next: PenaliConfig) => void
  titleNoun: string
  itemNoun: string
  categories: Category[]
  /** Solo Penali: la voce "Sforo km" non ha prezzo, vale quello del contratto. */
  sforoDaContratto?: boolean
}) {
  const categoryList = categories.length > 0
    ? categories.map(c => ({ id: c.id, label: c.label }))
    : DEFAULT_PENALI_CATEGORIES
  const [activeCategory, setActiveCategory] = useState<PenaliCategoryKey>(categoryList[0]?.id || 'supercars')

  useEffect(() => {
    if (!categoryList.some(c => c.id === activeCategory) && categoryList[0]) {
      setActiveCategory(categoryList[0].id)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [categories])

  // Ricerca veicolo: se porta a una sola categoria, la scheda si apre da sola.
  const rv = useRicercaVeicolo(categoryList)
  const unicaCategoria = rv.categorieTrovate.size === 1 ? [...rv.categorieTrovate][0] : null
  useEffect(() => {
    if (unicaCategoria) setActiveCategory(unicaCategoria)
  }, [unicaCategoria])
  const items = config[activeCategory] || []

  // 28/09/2026 — la voce "Sforo km" non ha un prezzo suo: era salvata a 0 EUR
  // in tutte le categorie e la penale usciva a 0. La tariffa per km e' quella
  // scritta sul CONTRATTO di ogni cliente (sforoKmContratto.ts), quindi qui
  // non si mostra ne' si scrive un importo.

  function patchItem(idx: number, p: Partial<PenaliItem>) {
    const next = items.map((it, i) => (i === idx ? { ...it, ...p } : it))
    setConfig({ ...config, [activeCategory]: next })
  }
  function removeItem(idx: number) {
    const next = items.filter((_, i) => i !== idx)
    setConfig({ ...config, [activeCategory]: next })
  }
  function addItem() {
    setConfig({
      ...config,
      [activeCategory]: [
        ...items,
        { id: uid(), label: `Nuovo ${itemNoun}`, amount: 0, description: '', enabled: true },
      ],
    })
  }
  return (
    <div className="space-y-6">
      <div>
        <div className="flex items-center gap-3 flex-wrap">
          <h3 className="text-[16px] font-semibold tracking-tight text-theme-text-primary">
            {titleNoun} per Categoria
          </h3>
          <CampoRicercaVeicolo rv={rv} />
        </div>
        <RisultatiRicercaVeicolo rv={rv} onScegli={setActiveCategory} />
      </div>

      {/* Category tabs — pointer-events-auto cosi' restano cliccabili
          anche quando un wrapper esterno imposta pointer-events:none
          (modalita' "view-only" per i collaboratori). */}
      <div className="flex flex-wrap gap-2 border-b border-theme-border -mb-px pointer-events-auto">
        {categoryList.map((c) => {
          const isActive = c.id === activeCategory
          return (
            <button
              key={c.id}
              onClick={() => setActiveCategory(c.id)}
              className={`px-4 py-2 text-[14px] font-medium rounded-t-lg transition-colors ${
                isActive
                  ? 'bg-theme-bg-secondary border border-theme-border border-b-white text-theme-text-primary'
                  : 'text-theme-text-secondary hover:text-theme-text-primary'
              } ${rv.attiva && rv.categorieTrovate.has(c.id) ? 'ring-2 ring-[#007aff]/50' : ''}`}
            >
              {c.label}
            </button>
          )
        })}
      </div>

      <section className="bg-theme-bg-secondary rounded-2xl border border-theme-border shadow-sm overflow-hidden">
        <ul className="divide-y divide-black/5">
          {items.map((it, idx) => (
            // NB: chiave SOLO per indice. Includere it.id farebbe cambiare
            // la key ad ogni keystroke (vedi commit precedente).
            // L'ID interno e' nascosto all'admin: viene generato via uid()
            // alla creazione e mai modificato, ma resta nei dati per
            // matching cart/cronologia in PenaltyModal e DanniModal.
            // Anche `description` (vuoto) ed `enabled` (true) restano nei
            // dati per compatibilita' con il modale ma non si vedono qui.
            <li key={idx} className="px-5 py-3 group">
              <div className="flex items-center gap-3">
                <input
                  value={it.label}
                  onChange={(e) => patchItem(idx, { label: e.target.value })}
                  placeholder={`Nome ${itemNoun}`}
                  className="flex-1 min-w-0 bg-theme-bg-secondary border border-theme-border rounded-lg px-3 py-1.5 text-[14px] font-medium text-theme-text-primary placeholder:text-theme-text-muted focus:outline-none focus:ring-2 focus:ring-[#007aff]/40 transition-colors"
                />
                {sforoDaContratto && isVoceSforoKm(it) ? (
                  <div className="w-32 flex-shrink-0 rounded-lg border border-theme-border bg-theme-bg-tertiary px-3 py-1.5 text-center text-[13px] font-medium text-theme-text-secondary">
                    Da contratto
                  </div>
                ) : (
                  <div className="relative w-32 flex-shrink-0">
                    <span className="absolute left-3 top-1/2 -translate-y-1/2 text-[13px] text-theme-text-muted pointer-events-none">€</span>
                    <MoneyInput
                      min={0}
                      value={it.amount}
                      onChange={(__v: string) => {
                        const v = __v
                        patchItem(idx, { amount: v === '' ? '' : Number(v) })
                      }}
                      placeholder="0"
                      className="w-full bg-theme-bg-secondary border border-theme-border rounded-lg pl-7 pr-3 py-1.5 text-[14px] text-right tabular-nums text-theme-text-primary focus:outline-none focus:ring-2 focus:ring-[#007aff]/40"
                    />
                  </div>
                )}
                <button
                  onClick={() => removeItem(idx)}
                  className="flex-shrink-0 flex items-center justify-center w-8 h-8 rounded-full text-[#ff3b30] hover:bg-[#ff3b30]/10 transition-colors"
                  aria-label="Rimuovi"
                >
                  <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6M1 7h22M9 7V4a2 2 0 012-2h2a2 2 0 012 2v3" />
                  </svg>
                </button>
              </div>
              {sforoDaContratto && isVoceSforoKm(it) && (
                <p className="mt-1.5 text-[12px] text-theme-text-secondary">
                  {'Tariffa per km scritta sul contratto di ogni cliente. In Danni/Penali si scrivono i km in pi\u00f9 e il totale \u00e8 km \u00d7 tariffa del contratto.'}
                </p>
              )}
            </li>
          ))}
          {items.length === 0 && (
            <li className="px-5 py-6 text-center text-[13px] text-theme-text-secondary">
              Nessun {itemNoun} per questa categoria
            </li>
          )}
        </ul>

        <footer className="px-5 py-3 border-t border-theme-border bg-theme-bg-tertiary">
          <button
            onClick={addItem}
            className="inline-flex items-center gap-1.5 text-[13px] font-medium text-[#007aff] hover:text-[#0066d6] transition-colors"
          >
            <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.5} d="M12 4v16m8-8H4" />
            </svg>
            Aggiungi {itemNoun}
          </button>
        </footer>
      </section>
    </div>
  )
}

// ========== FISCALE (Punto 9) ==========

function FiscaleSection({
  fiscal,
  setFiscal,
  businessId,
}: {
  fiscal: FiscalConfig
  setFiscal: (next: FiscalConfig) => void
  businessId: BusinessId
}) {
  // Self-heal: if a stored config has no payment_methods array, seed it.
  const methods = Array.isArray(fiscal.payment_methods) && fiscal.payment_methods.length > 0
    ? fiscal.payment_methods
    : DEFAULT_PAYMENT_METHODS

  // NB: usiamo l'indice come identità della riga, non `m.key`. La key
  // viene editata in tempo reale dall'operatore: se usassimo m.key per
  // identificare la riga, ogni keystroke cambierebbe l'identità e React
  // smonterebbe l'input perdendo il focus dopo una sola lettera.
  function patchMethod(index: number, patch: Partial<FiscalPaymentMethod>) {
    setFiscal({
      ...fiscal,
      payment_methods: methods.map((m, i) => i === index ? { ...m, ...patch } : m),
    })
  }
  function addMethod() {
    const id = `metodo_${methods.length + 1}`
    setFiscal({
      ...fiscal,
      payment_methods: [...methods, { key: id, label: 'Nuovo metodo', auto_invoice: true }],
    })
  }
  function removeMethod(index: number) {
    setFiscal({ ...fiscal, payment_methods: methods.filter((_, i) => i !== index) })
  }

  // Aliquote per tipologia di voce. Stessa regola dei metodi: nessun
  // auto-merge dei default, altrimenti una riga cancellata ricomparirebbe
  // alla riapertura della sezione. Una volta toccata, la lista e' dell'admin.
  const voiceRates = Array.isArray(fiscal.voice_vat_rates)
    ? fiscal.voice_vat_rates
    : defaultVoiceRatesFor(businessId)

  // `key` NON e' modificabile: e' la chiave con cui generate-invoice-from-booking
  // e generate-penalty-invoice cercano l'aliquota. Rinominarla scollegherebbe la
  // riga dalle fatture, che tornerebbero in silenzio all'aliquota generale.
  // L'etichetta invece e' libera. Indice come identita' della riga, come sopra.
  function patchVoiceRate(index: number, patch: Partial<VoiceVatRate>) {
    setFiscal({
      ...fiscal,
      voice_vat_rates: voiceRates.map((v, i) => i === index ? { ...v, ...patch } : v),
    })
  }
  function removeVoiceRate(index: number) {
    setFiscal({ ...fiscal, voice_vat_rates: voiceRates.filter((_, i) => i !== index) })
  }

  // 2026-05-21: auto-merge RIMOSSO. Prima rifiusava ogni metodo cancellato
  // dall'admin perche' ad ogni open della sezione faceva merge dei
  // DEFAULT_PAYMENT_METHODS mancanti → "cancello Bancomat, salvo, riapro,
  // torna in fondo". Adesso l'admin gestisce la lista in autonomia.
  // Se vuole ripristinare i default, c'e' il bottone "Aggiungi metodo".

  return (
    <div className="space-y-6">
      <div>
        <h2 className="text-[22px] font-semibold tracking-tight text-theme-text-primary">
          Fiscale
        </h2>
        <p className="text-[14px] text-theme-text-secondary mt-1">
          Aliquota IVA + metodi di pagamento accettati. Per ogni metodo decidi
          se le prenotazioni segnate pagate con quel metodo devono generare
          automaticamente una fattura.
        </p>
      </div>

      {/* IVA */}
      <section className="bg-theme-bg-secondary rounded-2xl border border-theme-border shadow-sm p-5">
        <label className="block max-w-xs">
          <span className="block text-[11px] font-medium uppercase tracking-wide text-theme-text-muted mb-1">
            Aliquota IVA
          </span>
          <div className="relative">
            <MoneyInput
              min={0}
              max={100}
              value={fiscal.vat_rate}
              onChange={(__v: string) => {
                const v = __v
                setFiscal({ ...fiscal, vat_rate: v === '' ? '' : Number(v) })
              }}
              className="w-full bg-theme-bg-secondary border border-theme-border rounded-lg pl-3 pr-10 py-2 text-[14px] text-right tabular-nums text-theme-text-primary focus:outline-none focus:ring-2 focus:ring-[#007aff]/40"
            />
            <span className="absolute right-3 top-1/2 -translate-y-1/2 text-[12px] text-theme-text-muted pointer-events-none">%</span>
          </div>
        </label>
        <p className="text-[12px] text-theme-text-muted mt-2">
          Vale per le tipologie che non hanno un&apos;aliquota dedicata qui sotto.
        </p>
      </section>

      {/* Aliquota per TIPOLOGIA DI VOCE (roadmap #33) */}
      <section className="bg-theme-bg-secondary rounded-2xl border border-theme-border shadow-sm p-5 space-y-3">
        <div>
          <h3 className="text-[16px] font-semibold text-theme-text-primary mb-1">
            Aliquota IVA per tipologia di voce
          </h3>
          <p className="text-[13px] text-theme-text-secondary">
            Ogni tipologia di riga in fattura ha la sua aliquota. Il nome si puo&apos; cambiare e
            la riga si puo&apos; togliere. Lo <strong>0</strong> e&apos; un valore valido.
          </p>
        </div>
        <div className="rounded-xl overflow-hidden border border-theme-border bg-theme-bg-primary">
          <div className="grid grid-cols-12 gap-2 px-4 py-2 bg-theme-bg-tertiary text-[11px] font-medium uppercase tracking-wide text-theme-text-muted">
            <div className="col-span-9">Tipologia di voce</div>
            <div className="col-span-2 text-right">Aliquota</div>
            <div className="col-span-1"></div>
          </div>
          {voiceRates.map((v, i) => (
            <div
              key={v.key || i}
              className={`grid grid-cols-12 gap-2 px-4 py-2 items-center ${i < voiceRates.length - 1 ? 'border-b border-theme-border' : ''}`}
            >
              <input
                type="text"
                value={v.label}
                onChange={(e) => patchVoiceRate(i, { label: e.target.value })}
                className="col-span-9 bg-theme-bg-primary border border-theme-border rounded-md px-2 py-1.5 text-[13px] text-theme-text-primary"
              />
              <span className="col-span-2 relative">
                <MoneyInput
                  min={0}
                  max={100}
                  value={v.rate}
                  onChange={(__v: string) => patchVoiceRate(i, { rate: __v === '' ? '' : Number(__v) })}
                  className="w-full bg-theme-bg-primary border border-theme-border rounded-md pl-2 pr-7 py-1.5 text-[13px] text-right tabular-nums text-theme-text-primary focus:outline-none focus:ring-2 focus:ring-[#007aff]/40"
                />
                <span className="absolute right-2 top-1/2 -translate-y-1/2 text-[11px] text-theme-text-muted pointer-events-none">%</span>
              </span>
              <button
                type="button"
                onClick={() => removeVoiceRate(i)}
                className="col-span-1 text-red-500 hover:bg-red-500/10 rounded-md py-1.5 text-sm"
                title="Rimuovi la riga: questa tipologia tornera' a usare l'aliquota generale qui sopra"
              >×</button>
            </div>
          ))}
        </div>
        <p className="text-[12px] text-theme-text-muted">
          Il nome e&apos; solo l&apos;etichetta mostrata: cambiarlo non sposta la riga, che resta
          collegata alla stessa tipologia di voce in fattura. Se invece <strong>rimuovi</strong> una
          riga, quella tipologia torna a usare l&apos;<strong>aliquota generale</strong> qui sopra.
        </p>
      </section>

      {/* Metodi di pagamento + Fattura toggle */}
      <section className="bg-theme-bg-secondary rounded-2xl border border-theme-border shadow-sm p-5 space-y-3">
        <div>
          <h3 className="text-[16px] font-semibold text-theme-text-primary mb-1">
            Metodi di pagamento
          </h3>
          <p className="text-[13px] text-theme-text-secondary">
            Spunta <strong>Fattura</strong> per i metodi che devono generare
            fattura automatica quando l&apos;operatore segna pagato. Lascia
            vuoto per metodi che <strong>non</strong> emettono fattura (es. il
            DR7 Wallet, gia&apos; fatturato a monte alla ricarica).
          </p>
        </div>

        <div className="rounded-xl overflow-hidden border border-theme-border bg-theme-bg-primary">
          {/* Header */}
          <div className="grid grid-cols-12 gap-2 px-4 py-2 bg-theme-bg-tertiary text-[11px] font-medium uppercase tracking-wide text-theme-text-muted">
            <div className="col-span-3">Codice (key)</div>
            <div className="col-span-5">Etichetta visibile</div>
            <div className="col-span-2 text-center" title="Se OFF, il metodo NON appare nei dropdown di booking/preventivo/lavaggio. Resta in DB come archivio storico.">Attivo</div>
            <div className="col-span-1 text-center" title="Se ON, segnare un pagamento con questo metodo genera fattura automatica.">Fattura</div>
            <div className="col-span-1"></div>
          </div>
          {methods.map((m, i) => {
            const enabled = m.is_enabled !== false
            return (
            <div
              key={i}
              className={`grid grid-cols-12 gap-2 px-4 py-2 items-center ${i < methods.length - 1 ? 'border-b border-theme-border' : ''} ${enabled ? '' : 'opacity-50'}`}
            >
              <input
                type="text"
                value={m.key}
                onChange={(e) => patchMethod(i, { key: e.target.value.toLowerCase().replace(/[^a-z0-9_-]/g, '_') })}
                className="col-span-3 bg-theme-bg-primary border border-theme-border rounded-md px-2 py-1.5 text-[12px] font-mono text-theme-text-primary"
              />
              <input
                type="text"
                value={m.label}
                onChange={(e) => patchMethod(i, { label: e.target.value })}
                className="col-span-5 bg-theme-bg-primary border border-theme-border rounded-md px-2 py-1.5 text-[13px] text-theme-text-primary"
              />
              <label className="col-span-2 flex items-center justify-center gap-2 cursor-pointer" title="Attiva/disattiva il metodo nei dropdown">
                <input
                  type="checkbox"
                  checked={enabled}
                  onChange={(e) => patchMethod(i, { is_enabled: e.target.checked })}
                  className="w-4 h-4 accent-emerald-500"
                />
              </label>
              <label className="col-span-1 flex items-center justify-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={m.auto_invoice}
                  onChange={(e) => patchMethod(i, { auto_invoice: e.target.checked })}
                  className="w-4 h-4 accent-[#007aff]"
                />
              </label>
              <button
                type="button"
                onClick={() => removeMethod(i)}
                className="col-span-1 text-red-500 hover:bg-red-500/10 rounded-md py-1.5 text-sm"
                title="Rimuovi metodo dal DB definitivamente"
              >×</button>
            </div>
            )
          })}
        </div>
        <button
          type="button"
          onClick={addMethod}
          className="w-full py-2 rounded-xl border-2 border-dashed border-theme-border text-[12px] font-medium text-theme-text-primary hover:bg-theme-bg-primary hover:border-[#007aff]/40 transition-colors"
        >+ Aggiungi metodo di pagamento</button>
      </section>
    </div>
  )
}

// ========== DR7 CLUB (Punto 10) ==========

function DR7ClubSection({
  dr7Club,
  setDr7Club,
}: {
  dr7Club: DR7ClubConfig
  setDr7Club: (next: DR7ClubConfig) => void
}) {
  function patchTier(id: string, p: Partial<DR7ClubTier>) {
    setDr7Club({
      ...dr7Club,
      tiers: dr7Club.tiers.map((t) => (t.id === id ? { ...t, ...p } : t)),
    })
  }

  function addTier() {
    setDr7Club({
      ...dr7Club,
      tiers: [
        ...dr7Club.tiers,
        { id: uid(), label: 'Nuovo tier', min_annual_spend: 0, rate_pct: 0, is_active: true },
      ],
    })
  }

  function removeTier(id: string) {
    setDr7Club({
      ...dr7Club,
      tiers: dr7Club.tiers.filter((t) => t.id !== id),
    })
  }

  // Sort by min_annual_spend ascending for display (doesn't mutate state)
  const sortedTiers = [...dr7Club.tiers].sort((a, b) => {
    const av = typeof a.min_annual_spend === 'number' ? a.min_annual_spend : 0
    const bv = typeof b.min_annual_spend === 'number' ? b.min_annual_spend : 0
    return av - bv
  })

  return (
    <div className="space-y-6">
      <div>
        <h2 className="text-[22px] font-semibold tracking-tight text-theme-text-primary">
          DR7 Club
        </h2>
        <p className="text-[14px] text-theme-text-secondary mt-1">
          Tier di reward DR7 Club. Il tier piu' alto raggiunto in base alla spesa annuale del cliente determina la percentuale di reward applicata.
        </p>
      </div>

      {/* Legend — explain what the rules mean for the operator */}
      <section className="bg-[#f5f9ff] rounded-2xl border border-[#007aff]/15 p-5">
        <h3 className="text-[14px] font-semibold text-theme-text-primary mb-3 flex items-center gap-2">
          <svg className="w-4 h-4 text-[#007aff]" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M13 16h-1v-4h-1m1-4h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z" />
          </svg>
          Come funziona il calcolo
        </h3>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-5 text-[13px] text-theme-text-primary">
          <div>
            <p className="font-semibold mb-2 text-[#34c759]">Cosa conta come "spesa annuale"</p>
            <ul className="space-y-1.5 text-[#3a3a3c]">
              <li className="flex gap-2">
                <span className="text-[#34c759] mt-0.5">+</span>
                <span>Prenotazioni pagate con <b>carta</b> (Nexi / circuito Visa-Mastercard / Stripe), negli ultimi 12 mesi</span>
              </li>
              <li className="flex gap-2">
                <span className="text-[#34c759] mt-0.5">+</span>
                <span>Ricariche wallet pagate con carta — solo l'importo ricaricato, <b>non</b> il bonus pacchetto</span>
              </li>
            </ul>
          </div>
          <div>
            <p className="font-semibold mb-2 text-[#ff3b30]">Cosa <u>non</u> conta</p>
            <ul className="space-y-1.5 text-[#3a3a3c]">
              <li className="flex gap-2">
                <span className="text-[#ff3b30] mt-0.5">−</span>
                <span>Prenotazioni pagate dal <b>wallet</b> (credito accumulato)</span>
              </li>
              <li className="flex gap-2">
                <span className="text-[#ff3b30] mt-0.5">−</span>
                <span>Prenotazioni <b>annullate</b></span>
              </li>
              <li className="flex gap-2">
                <span className="text-[#ff3b30] mt-0.5">−</span>
                <span>Pagamenti in <b>contanti</b>, bonifico, codice sconto</span>
              </li>
              <li className="flex gap-2">
                <span className="text-[#ff3b30] mt-0.5">−</span>
                <span>Bonus pacchetto sulle ricariche wallet</span>
              </li>
            </ul>
          </div>
        </div>
        <div className="mt-4 pt-3 border-t border-[#007aff]/10 text-[12px] text-theme-text-secondary">
          <span className="font-semibold text-theme-text-primary">Requisito:</span> il cliente deve avere un'iscrizione DR7 Club <b>attiva</b> al momento del pagamento. Senza iscrizione, nessun reward viene applicato anche se la spesa supera la soglia.
        </div>
      </section>

      <section className="bg-theme-bg-secondary rounded-2xl border border-theme-border shadow-sm overflow-hidden">
        <header className="px-5 pt-5 pb-3 flex items-center justify-between gap-3">
          <div>
            <h3 className="text-[15px] font-semibold text-theme-text-primary">Tier di Reward</h3>
            <p className="text-[12px] text-theme-text-secondary mt-0.5">
              Disattiva un tier per non applicarlo, senza perderlo dalla configurazione. Elimina un tier per rimuoverlo definitivamente.
            </p>
          </div>
          <button
            onClick={addTier}
            className="inline-flex items-center gap-1.5 text-[13px] font-medium text-[#007aff] hover:text-[#0066d6] transition-colors shrink-0"
          >
            <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.5} d="M12 4v16m8-8H4" />
            </svg>
            Aggiungi tier
          </button>
        </header>

        <div className="px-5 pb-2">
          <div className="grid grid-cols-[44px_1fr_140px_100px_32px] gap-2 items-center px-1 mb-2">
            <span className="text-[11px] font-medium uppercase tracking-wide text-theme-text-muted">Attivo</span>
            <span className="text-[11px] font-medium uppercase tracking-wide text-theme-text-muted">Nome</span>
            <span className="text-[11px] font-medium uppercase tracking-wide text-theme-text-muted text-right">Spesa min.</span>
            <span className="text-[11px] font-medium uppercase tracking-wide text-theme-text-muted text-right">Reward</span>
            <span />
          </div>
        </div>

        <ul className="divide-y divide-black/5">
          {sortedTiers.map((t) => (
            <li key={t.id} className="px-5 py-3 grid grid-cols-[44px_1fr_140px_100px_32px] gap-2 items-center group">
              <label className="inline-flex items-center cursor-pointer">
                <input
                  type="checkbox"
                  checked={t.is_active}
                  onChange={(e) => patchTier(t.id, { is_active: e.target.checked })}
                  className="sr-only peer"
                />
                <span className="relative inline-block w-11 h-6 rounded-full bg-[#e5e5ea] peer-checked:bg-[#34c759] transition-colors">
                  <span className="absolute top-0.5 left-0.5 w-5 h-5 rounded-full bg-theme-bg-secondary shadow transition-transform peer-checked:translate-x-5" />
                </span>
              </label>
              <input
                type="text"
                value={t.label}
                onChange={(e) => patchTier(t.id, { label: e.target.value })}
                placeholder="Nome tier"
                className={`bg-theme-bg-secondary border border-theme-border rounded-lg px-3 py-2 text-[14px] text-theme-text-primary focus:outline-none focus:ring-2 focus:ring-[#007aff]/40 ${!t.is_active ? 'opacity-50' : ''}`}
              />
              <div className={`relative ${!t.is_active ? 'opacity-50' : ''}`}>
                <span className="absolute left-3 top-1/2 -translate-y-1/2 text-[13px] text-theme-text-muted pointer-events-none">€</span>
                <input
                  type="number"
                  min={0}
                  step={1}
                  value={t.min_annual_spend}
                  onChange={(e) => {
                    const v = e.target.value
                    patchTier(t.id, { min_annual_spend: v === '' ? '' : Number(v) })
                  }}
                  className="w-full bg-theme-bg-secondary border border-theme-border rounded-lg pl-7 pr-3 py-2 text-[14px] text-right tabular-nums text-theme-text-primary focus:outline-none focus:ring-2 focus:ring-[#007aff]/40"
                />
              </div>
              <div className={`relative ${!t.is_active ? 'opacity-50' : ''}`}>
                <MoneyInput
                  min={0}
                  max={100}
                  value={t.rate_pct}
                  onChange={(__v: string) => {
                    const v = __v
                    patchTier(t.id, { rate_pct: v === '' ? '' : Number(v) })
                  }}
                  className="w-full bg-theme-bg-secondary border border-theme-border rounded-lg pl-3 pr-8 py-2 text-[14px] text-right tabular-nums text-theme-text-primary focus:outline-none focus:ring-2 focus:ring-[#007aff]/40"
                />
                <span className="absolute right-3 top-1/2 -translate-y-1/2 text-[12px] text-theme-text-muted pointer-events-none">%</span>
              </div>
              <button
                onClick={() => removeTier(t.id)}
                className="opacity-0 group-hover:opacity-100 focus:opacity-100 flex items-center justify-center w-8 h-8 rounded-full text-[#ff3b30] hover:bg-[#ff3b30]/10 transition-all"
                aria-label="Rimuovi tier"
                title="Rimuovi tier"
              >
                <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6M1 7h22M9 7V4a2 2 0 012-2h2a2 2 0 012 2v3" />
                </svg>
              </button>
            </li>
          ))}
          {sortedTiers.length === 0 && (
            <li className="px-5 py-6 text-center text-[13px] text-theme-text-secondary">
              Nessun tier configurato. Tutti i clienti riceveranno 0% di reward.
            </li>
          )}
        </ul>
      </section>
    </div>
  )
}

// ========== AUTOMAZIONI (Punto 11) ==========

function AutomazioniSection({
  automations,
  setAutomations,
}: {
  automations: AutomationsConfig
  setAutomations: (next: AutomationsConfig) => void
}) {
  const update = (patch: Partial<AutomationsConfig>) =>
    setAutomations({ ...automations, ...patch })

  return (
    <div className="space-y-6">
      <div>
        <h2 className="text-[22px] font-semibold tracking-tight text-theme-text-primary">
          Automazioni
        </h2>
        <p className="text-[14px] text-theme-text-secondary mt-1">
          Buffer e gap operativi che controllano le verifiche di disponibilita' del calendario, sito e admin.
        </p>
      </div>

      {/* Legend — 3 buffers, what they do, when they fire */}
      <section className="bg-[#f5f9ff] rounded-2xl border border-[#007aff]/15 p-5">
        <h3 className="text-[14px] font-semibold text-theme-text-primary mb-3 flex items-center gap-2">
          <svg className="w-4 h-4 text-[#007aff]" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M13 16h-1v-4h-1m1-4h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z" />
          </svg>
          Come funzionano i 3 buffer
        </h3>
        <ul className="space-y-2.5 text-[13px] text-[#3a3a3c]">
          <li className="flex gap-3">
            <span className="inline-flex shrink-0 w-6 h-6 rounded-full bg-[#007aff] text-white items-center justify-center text-[11px] font-bold mt-0.5">1</span>
            <div>
              <b>Post-noleggio (stesso veicolo).</b> Quanto tempo deve passare dopo la riconsegna prima che la <b>stessa</b> auto sia di nuovo prenotabile. Include il lavaggio automatico. Default 90. Sito e admin.
            </div>
          </li>
          <li className="flex gap-3">
            <span className="inline-flex shrink-0 w-6 h-6 rounded-full bg-[#ff9500] text-white items-center justify-center text-[11px] font-bold mt-0.5">2</span>
            <div>
              <b>Handover tra veicoli diversi.</b> Pausa minima tra qualsiasi ritiro o riconsegna su <b>auto diverse</b>. Lo staff non puo' gestire due handover contemporaneamente: cliente A ritira alle 10:30 → cliente B non prima delle 10:45. Default 15. Solo admin.
            </div>
          </li>
          <li className="flex gap-3">
            <span className="inline-flex shrink-0 w-6 h-6 rounded-full bg-[#34c759] text-white items-center justify-center text-[11px] font-bold mt-0.5">3</span>
            <div>
              <b>Pre-pickup (lavaggio in corso).</b> Se il veicolo e' impegnato in un lavaggio entro <b>questo intervallo</b> prima del ritiro, blocca la prenotazione. Evita di promettere un'auto che non sara' asciutta in tempo. Default 90. Solo admin.
            </div>
          </li>
          <li className="flex gap-3">
            <span className="inline-flex shrink-0 w-6 h-6 rounded-full bg-[#af52de] text-white items-center justify-center text-[11px] font-bold mt-0.5">4</span>
            <div>
              <b>Grace ritardo riconsegna.</b> Sul giorno di riconsegna, l'auto deve rientrare almeno <b>questi minuti</b> prima dell'ora di ritiro. Altrimenti il cliente paga <b>1 giorno extra</b>. Esempio default 90: pickup lun 10:00 → return mar 09:00 (entro le 08:30) = 1 giorno; return mar 09:00 (oltre le 08:30) = 2 giorni. Sito e admin.
            </div>
          </li>
          <li className="flex gap-3">
            <span className="inline-flex shrink-0 w-6 h-6 rounded-full bg-[#ff3b30] text-white items-center justify-center text-[11px] font-bold mt-0.5">5</span>
            <div>
              <b>Cancellazione standard.</b> Cliente puo' cancellare se mancano almeno <b>X giorni</b> al pickup → riceve <b>Y%</b> come credito DR7 Wallet (penale = 100−Y). Sotto la soglia, cancellazione bloccata salvo DR7 Flex / Elite (regole definite nei rispettivi servizi). Default: 5 giorni / 90% rimborso (10% penale).
            </div>
          </li>
        </ul>
        <div className="mt-4 pt-3 border-t border-[#007aff]/10 text-[12px] text-theme-text-secondary">
          <span className="font-semibold text-theme-text-primary">Importante:</span> dopo aver salvato un nuovo valore, l'admin va aggiornato (refresh pagina). Il sito propaga entro ~60 secondi grazie alla cache server-side.
        </div>
      </section>

      {/* 1) Buffer post-noleggio */}
      <section className="bg-theme-bg-secondary rounded-2xl border border-theme-border shadow-sm overflow-hidden">
        <header className="px-5 pt-5 pb-3 bg-[#f5f9ff] border-b border-[#007aff]/10">
          <h3 className="text-[15px] font-semibold text-theme-text-primary mb-1 flex items-center gap-2">
            <span className="inline-flex w-6 h-6 rounded-full bg-[#007aff] text-white items-center justify-center text-[12px] font-bold">1</span>
            Buffer post-noleggio (stesso veicolo)
          </h3>
          <p className="text-[12px] text-[#3a3a3c] leading-relaxed pl-8">
            Pausa minima tra la riconsegna di un noleggio e l'inizio del successivo sullo <b>stesso veicolo</b>. Serve per pulizia, controllo, eventuale lavaggio. Sito e admin usano lo stesso valore.
          </p>
        </header>
        <div className="p-5">
          <label className="block max-w-xs">
            <div className="relative">
              <input
                type="number"
                min={0}
                max={720}
                step={5}
                value={automations.rental_buffer_minutes}
                onChange={(e) => {
                  const v = e.target.value
                  update({ rental_buffer_minutes: v === '' ? '' : Number(v) })
                }}
                className="w-full bg-theme-bg-secondary border border-theme-border rounded-lg pl-3 pr-16 py-2 text-[14px] text-right tabular-nums text-theme-text-primary focus:outline-none focus:ring-2 focus:ring-[#007aff]/40"
              />
              <span className="absolute right-3 top-1/2 -translate-y-1/2 text-[12px] text-theme-text-muted pointer-events-none">minuti</span>
            </div>
            <p className="text-[11px] text-theme-text-secondary mt-1.5">Default: 90 (include il lavaggio automatico).</p>
          </label>
        </div>
      </section>

      {/* 2) Cross-vehicle handover gap */}
      <section className="bg-theme-bg-secondary rounded-2xl border border-theme-border shadow-sm overflow-hidden">
        <header className="px-5 pt-5 pb-3 bg-[#fff7e6] border-b border-[#ff9500]/15">
          <h3 className="text-[15px] font-semibold text-theme-text-primary mb-1 flex items-center gap-2">
            <span className="inline-flex w-6 h-6 rounded-full bg-[#ff9500] text-white items-center justify-center text-[12px] font-bold">2</span>
            Buffer handover tra veicoli diversi
          </h3>
          <p className="text-[12px] text-[#3a3a3c] leading-relaxed pl-8">
            Pausa minima tra <b>qualsiasi</b> ritiro o riconsegna su un veicolo diverso. Serve perche' lo staff non puo' gestire due handover contemporaneamente: due clienti non possono ritirare auto diverse alla stessa ora.
          </p>
        </header>
        <div className="p-5">
          <label className="block max-w-xs">
            <div className="relative">
              <input
                type="number"
                min={0}
                max={120}
                step={5}
                value={automations.cross_vehicle_gap_minutes}
                onChange={(e) => {
                  const v = e.target.value
                  update({ cross_vehicle_gap_minutes: v === '' ? '' : Number(v) })
                }}
                className="w-full bg-theme-bg-secondary border border-theme-border rounded-lg pl-3 pr-16 py-2 text-[14px] text-right tabular-nums text-theme-text-primary focus:outline-none focus:ring-2 focus:ring-[#ff9500]/40"
              />
              <span className="absolute right-3 top-1/2 -translate-y-1/2 text-[12px] text-theme-text-muted pointer-events-none">minuti</span>
            </div>
            <p className="text-[11px] text-theme-text-secondary mt-1.5">Default: 15. Esempio: cliente A ritira alle 10:30 → cliente B non puo' ritirare prima delle 10:45.</p>
          </label>
        </div>
      </section>

      {/* 5) Cancellation rules */}
      <section className="bg-theme-bg-secondary rounded-2xl border border-theme-border shadow-sm overflow-hidden">
        <header className="px-5 pt-5 pb-3 bg-[#fff5f5] border-b border-[#ff3b30]/15 flex items-center justify-between gap-3">
          <div>
            <h3 className="text-[15px] font-semibold text-theme-text-primary mb-1 flex items-center gap-2">
              <span className="inline-flex w-6 h-6 rounded-full bg-[#ff3b30] text-white items-center justify-center text-[12px] font-bold">5</span>
              Regole di cancellazione
            </h3>
            <p className="text-[12px] text-[#3a3a3c] leading-relaxed pl-8">
              Lista di regole valutate per giorni di preavviso decrescenti. Vince la prima regola attiva con preavviso ≥ soglia. Penale = 100 − rimborso. DR7 Flex (noleggio e lavaggio) / Elite hanno regole proprie (servizi).
            </p>
          </div>
          <button
            onClick={() => {
              const newRule: CancellationRule = { id: uid(), label: 'Nuova regola', applies_to: 'all', requires_service: 'none', min_days_notice: 0, refund_pct: 50, refund_method: 'wallet', is_active: true }
              update({ cancellation_rules: [...(automations.cancellation_rules || []), newRule] })
            }}
            className="inline-flex items-center gap-1.5 text-[13px] font-medium text-[#ff3b30] hover:text-[#d70015] transition-colors shrink-0"
          >
            <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.5} d="M12 4v16m8-8H4" />
            </svg>
            Aggiungi regola
          </button>
        </header>

        <ul className="divide-y divide-black/5">
          {(automations.cancellation_rules || [])
            .slice()
            .sort((a, b) => {
              const av = typeof a.min_days_notice === 'number' ? a.min_days_notice : 0
              const bv = typeof b.min_days_notice === 'number' ? b.min_days_notice : 0
              return bv - av
            })
            .map((r) => {
              const penalty = typeof r.refund_pct === 'number' ? Math.max(0, 100 - r.refund_pct) : 0
              const patch = (p: Partial<CancellationRule>) =>
                update({ cancellation_rules: (automations.cancellation_rules || []).map(x => x.id === r.id ? { ...x, ...p } : x) })
              const appliesLbl = (r.applies_to || 'all') === 'rental' ? 'Solo noleggio' : (r.applies_to || 'all') === 'carwash' ? 'Solo lavaggio' : 'Tutto'
              const requiresLbl = (r.requires_service || 'none') === 'dr7_flex' ? 'DR7 Flex' : (r.requires_service || 'none') === 'prime_flex' ? 'DR7 Flex' : (r.requires_service || 'none') === 'elite' ? 'Elite' : '—'
              return (
                <li key={r.id} className="px-5 py-4 group">
                  {/* Header: toggle + label + delete */}
                  <div className="flex items-center gap-3 mb-3">
                    <label className="inline-flex items-center cursor-pointer shrink-0">
                      <input
                        type="checkbox"
                        checked={r.is_active}
                        onChange={(e) => patch({ is_active: e.target.checked })}
                        className="sr-only peer"
                      />
                      <span className="relative inline-block w-11 h-6 rounded-full bg-[#e5e5ea] peer-checked:bg-[#34c759] transition-colors">
                        <span className="absolute top-0.5 left-0.5 w-5 h-5 rounded-full bg-theme-bg-secondary shadow transition-transform peer-checked:translate-x-5" />
                      </span>
                    </label>
                    <input
                      type="text"
                      value={r.label}
                      onChange={(e) => patch({ label: e.target.value })}
                      placeholder="Nome regola"
                      className={`flex-1 min-w-0 bg-theme-bg-secondary border border-theme-border rounded-lg px-3 py-2 text-[14px] font-medium text-theme-text-primary focus:outline-none focus:ring-2 focus:ring-[#ff3b30]/40 ${!r.is_active ? 'opacity-50' : ''}`}
                    />
                    <button
                      onClick={() => update({ cancellation_rules: (automations.cancellation_rules || []).filter(x => x.id !== r.id) })}
                      className="opacity-0 group-hover:opacity-100 focus:opacity-100 flex items-center justify-center w-8 h-8 rounded-full text-[#ff3b30] hover:bg-[#ff3b30]/10 transition-all shrink-0"
                      aria-label="Rimuovi regola"
                      title="Rimuovi regola"
                    >
                      <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6M1 7h22M9 7V4a2 2 0 012-2h2a2 2 0 012 2v3" />
                      </svg>
                    </button>
                  </div>
                  {/* Body: 5 fields in a responsive grid */}
                  <div className={`pl-[52px] grid grid-cols-2 sm:grid-cols-5 gap-3 ${!r.is_active ? 'opacity-50' : ''}`}>
                    <label className="block">
                      <span className="block text-[11px] font-medium uppercase tracking-wide text-theme-text-muted mb-1">Si applica a</span>
                      <select
                        value={r.applies_to || 'all'}
                        onChange={(e) => patch({ applies_to: e.target.value as CancellationAppliesTo })}
                        className="w-full bg-theme-bg-secondary border border-theme-border rounded-lg px-2 py-2 text-[13px] text-theme-text-primary focus:outline-none focus:ring-2 focus:ring-[#ff3b30]/40"
                      >
                        <option value="all">Tutto</option>
                        <option value="rental">Solo noleggio</option>
                        <option value="carwash">Solo lavaggio</option>
                      </select>
                    </label>
                    <label className="block">
                      <span className="block text-[11px] font-medium uppercase tracking-wide text-theme-text-muted mb-1">Condizione</span>
                      <select
                        value={r.requires_service || 'none'}
                        onChange={(e) => patch({ requires_service: e.target.value as CancellationRequiresService })}
                        className="w-full bg-theme-bg-secondary border border-theme-border rounded-lg px-2 py-2 text-[13px] text-theme-text-primary focus:outline-none focus:ring-2 focus:ring-[#ff3b30]/40"
                      >
                        <option value="none">Nessuna</option>
                        <option value="dr7_flex">DR7 Flex acquistato</option>
                        <option value="prime_flex">DR7 Flex lavaggio acquistato</option>
                        <option value="elite">Cliente Elite</option>
                      </select>
                    </label>
                    <label className="block">
                      <span className="block text-[11px] font-medium uppercase tracking-wide text-theme-text-muted mb-1">Preavviso</span>
                      <div className="relative">
                        <input
                          type="number"
                          min={0}
                          max={365}
                          step={1}
                          value={r.min_days_notice}
                          onChange={(e) => {
                            const v = e.target.value
                            patch({ min_days_notice: v === '' ? '' : Number(v) })
                          }}
                          className="w-full bg-theme-bg-secondary border border-theme-border rounded-lg pl-3 pr-10 py-2 text-[13px] text-right tabular-nums text-theme-text-primary focus:outline-none focus:ring-2 focus:ring-[#ff3b30]/40"
                        />
                        <span className="absolute right-3 top-1/2 -translate-y-1/2 text-[12px] text-theme-text-muted pointer-events-none">gg</span>
                      </div>
                    </label>
                    <label className="block">
                      <span className="block text-[11px] font-medium uppercase tracking-wide text-theme-text-muted mb-1">Rimborso</span>
                      <div className="relative">
                        <input
                          type="number"
                          min={0}
                          max={100}
                          step={1}
                          value={r.refund_pct}
                          onChange={(e) => {
                            const v = e.target.value
                            patch({ refund_pct: v === '' ? '' : Number(v) })
                          }}
                          className="w-full bg-theme-bg-secondary border border-theme-border rounded-lg pl-3 pr-8 py-2 text-[13px] text-right tabular-nums text-theme-text-primary focus:outline-none focus:ring-2 focus:ring-[#ff3b30]/40"
                        />
                        <span className="absolute right-3 top-1/2 -translate-y-1/2 text-[12px] text-theme-text-muted pointer-events-none">%</span>
                      </div>
                    </label>
                    <label className="block">
                      <span className="block text-[11px] font-medium uppercase tracking-wide text-theme-text-muted mb-1">Destinazione</span>
                      <select
                        value={r.refund_method || 'wallet'}
                        onChange={(e) => patch({ refund_method: e.target.value as 'wallet' | 'card' })}
                        className="w-full bg-theme-bg-secondary border border-theme-border rounded-lg px-2 py-2 text-[13px] text-theme-text-primary focus:outline-none focus:ring-2 focus:ring-[#ff3b30]/40"
                      >
                        <option value="wallet">DR7 Wallet</option>
                        <option value="card">Carta (manuale)</option>
                      </select>
                    </label>
                  </div>
                  {/* Summary */}
                  <p className="text-[11px] text-theme-text-secondary mt-2 pl-[52px]">
                    {appliesLbl}{(r.requires_service || 'none') !== 'none' ? ` · richiede ${requiresLbl}` : ''} · ≥ {typeof r.min_days_notice === 'number' ? r.min_days_notice : 0} gg → rimborso {typeof r.refund_pct === 'number' ? r.refund_pct : 0}% su {(r.refund_method || 'wallet') === 'card' ? 'carta (manuale)' : 'DR7 Wallet'} (penale {penalty}%)
                  </p>
                </li>
              )
            })}
          {(automations.cancellation_rules || []).length === 0 && (
            <li className="px-5 py-6 text-center text-[13px] text-theme-text-secondary">
              Nessuna regola configurata. Tutte le cancellazioni saranno bloccate.
            </li>
          )}
        </ul>
      </section>

      {/* 4) Late return grace */}
      <section className="bg-theme-bg-secondary rounded-2xl border border-theme-border shadow-sm overflow-hidden">
        <header className="px-5 pt-5 pb-3 bg-[#fdf3ff] border-b border-[#af52de]/15">
          <h3 className="text-[15px] font-semibold text-theme-text-primary mb-1 flex items-center gap-2">
            <span className="inline-flex w-6 h-6 rounded-full bg-[#af52de] text-white items-center justify-center text-[12px] font-bold">4</span>
            Grace ritardo riconsegna
          </h3>
          <p className="text-[12px] text-[#3a3a3c] leading-relaxed pl-8">
            L'auto deve rientrare almeno <b>questi minuti</b> prima dell'orario di ritiro sul giorno di riconsegna; oltre il limite, il cliente paga <b>1 giorno extra</b>. Esempio: pickup 10:00, grace 90 min → riconsegna entro le 08:30 = nessun extra; oltre le 08:30 = +1 giorno.
          </p>
        </header>
        <div className="p-5">
          <label className="block max-w-xs">
            <div className="relative">
              <input
                type="number"
                min={0}
                max={720}
                step={5}
                value={automations.late_return_grace_minutes}
                onChange={(e) => {
                  const v = e.target.value
                  update({ late_return_grace_minutes: v === '' ? '' : Number(v) })
                }}
                className="w-full bg-theme-bg-secondary border border-theme-border rounded-lg pl-3 pr-16 py-2 text-[14px] text-right tabular-nums text-theme-text-primary focus:outline-none focus:ring-2 focus:ring-[#af52de]/40"
              />
              <span className="absolute right-3 top-1/2 -translate-y-1/2 text-[12px] text-theme-text-muted pointer-events-none">minuti</span>
            </div>
            <p className="text-[11px] text-theme-text-secondary mt-1.5">Default: 90 (1h30 prima del pickup time).</p>
          </label>
        </div>
      </section>

      {/* 6) Maggiorazione contanti */}
      <section className="bg-theme-bg-secondary rounded-2xl border border-theme-border shadow-sm overflow-hidden">
        <header className="px-5 pt-5 pb-3 bg-[#f2f7ff] border-b border-[#007aff]/15">
          <h3 className="text-[15px] font-semibold text-theme-text-primary mb-1 flex items-center gap-2">
            <span className="inline-flex w-6 h-6 rounded-full bg-[#007aff] text-white items-center justify-center text-[12px] font-bold">6</span>
            Maggiorazione contanti
          </h3>
          <p className="text-[12px] text-[#3a3a3c] leading-relaxed pl-8">
            Percentuale aggiunta al totale quando il pagamento e' <b>in contanti</b>. Vale sulla prenotazione, sul preventivo e sulla conversione preventivo → prenotazione. <b>0 = nessuna maggiorazione.</b>
          </p>
        </header>
        <div className="p-5">
          <label className="block max-w-xs">
            <div className="relative">
              <input
                type="number"
                min={0}
                max={100}
                step={1}
                value={automations.contanti_surcharge_pct ?? 20}
                onChange={(e) => {
                  const v = e.target.value
                  update({ contanti_surcharge_pct: v === '' ? '' : Number(v) })
                }}
                className="w-full bg-theme-bg-secondary border border-theme-border rounded-lg pl-3 pr-16 py-2 text-[14px] text-right tabular-nums text-theme-text-primary focus:outline-none focus:ring-2 focus:ring-[#007aff]/40"
              />
              <span className="absolute right-3 top-1/2 -translate-y-1/2 text-[12px] text-theme-text-muted pointer-events-none">%</span>
            </div>
            <p className="text-[11px] text-theme-text-secondary mt-1.5">Default: 20%. Su 1.000 € il cliente paga 1.200 €.</p>
          </label>
        </div>
      </section>

      {/* 22/10/2026: Prevendite sul sito — wallet e codice sconto */}
      <section className="bg-theme-bg-secondary rounded-2xl border border-theme-border shadow-sm overflow-hidden">
        <header className="px-5 pt-5 pb-3 border-b border-theme-border">
          <h3 className="text-[15px] font-semibold text-theme-text-primary mb-1">Prevendite: pagamento sul sito</h3>
          <p className="text-[12px] text-theme-text-secondary leading-relaxed">
            Cosa puo' usare il cliente quando compra una prevendita sul sito. Spento = l'opzione sparisce dal sito e il database la rifiuta.
          </p>
        </header>
        <div className="p-5 space-y-3">
          {([
            { key: 'prevendite_wallet_attivo', label: 'Pagamento con Credit Wallet', hint: 'Bottone "Paga con Credit Wallet" e wallet nel carrello.' },
            { key: 'prevendite_codice_sconto_attivo', label: 'Codice sconto', hint: 'Casella "Codice sconto" nella scheda della prevendita (carta e wallet). Valgono i codici "tutti i servizi" o "prevendite".' },
          ] as const).map(opt => {
            const acceso = automations[opt.key] ?? true
            return (
              <label key={opt.key} className="flex items-start justify-between gap-4 cursor-pointer">
                <span>
                  <span className="block text-[14px] font-medium text-theme-text-primary">{opt.label}</span>
                  <span className="block text-[12px] text-theme-text-secondary">{opt.hint}</span>
                </span>
                <span className="flex items-center gap-2 shrink-0">
                  <span className={`text-[12px] font-semibold ${acceso ? 'text-green-600 dark:text-green-400' : 'text-theme-text-muted'}`}>{acceso ? 'ACCESO' : 'SPENTO'}</span>
                  <input
                    type="checkbox"
                    checked={acceso}
                    onChange={(e) => update({ [opt.key]: e.target.checked })}
                    className="w-5 h-5 accent-green-600"
                  />
                </span>
              </label>
            )
          })}
        </div>
      </section>

      {/* 5) Blocco prenotazioni lavaggio (per date) */}
      <section className="bg-theme-bg-secondary rounded-2xl border border-theme-border shadow-sm overflow-hidden">
        <header className="px-5 pt-5 pb-3 bg-[#fff4f2] border-b border-[#ff3b30]/15">
          <h3 className="text-[15px] font-semibold text-theme-text-primary mb-1 flex items-center gap-2">
            <span className="inline-flex w-6 h-6 rounded-full bg-[#ff3b30] text-white items-center justify-center text-[12px] font-bold">5</span>
            Blocco prenotazioni lavaggio
          </h3>
          <p className="text-[12px] text-[#3a3a3c] leading-relaxed pl-8">
            Periodi in cui il sito NON permette di prenotare lavaggi (ferie, eventi, agenda piena). Le date comprese tra <b>Dal</b> e <b>Al</b> (incluse) vengono bloccate. Se scegli dei giorni della settimana, nel periodo si bloccano solo quelli (es. ogni lunedi' per un anno). Nessun giorno scelto = tutti i giorni. Nessun periodo = nessun blocco.
          </p>
        </header>
        <div className="p-5 space-y-3">
          {(automations.carwash_block_ranges || []).map((r, i) => (
            <div key={i} className="grid grid-cols-1 sm:grid-cols-[150px_150px_1fr_auto] gap-2 items-center">
              <EuropeanDateInput
                value={r.from || ''}
                onChange={(__v: string) => update({ carwash_block_ranges: (automations.carwash_block_ranges || []).map((x, j) => j === i ? { ...x, from: __v } : x) })}
                className="w-full bg-theme-bg-secondary border border-theme-border rounded-lg px-2 py-1.5 text-[13px] text-theme-text-primary focus:outline-none focus:ring-2 focus:ring-[#ff3b30]/40"
              />
              <EuropeanDateInput
                value={r.to || ''}
                onChange={(__v: string) => update({ carwash_block_ranges: (automations.carwash_block_ranges || []).map((x, j) => j === i ? { ...x, to: __v } : x) })}
                className="w-full bg-theme-bg-secondary border border-theme-border rounded-lg px-2 py-1.5 text-[13px] text-theme-text-primary focus:outline-none focus:ring-2 focus:ring-[#ff3b30]/40"
              />
              <input type="text" placeholder="Messaggio mostrato al cliente (opzionale)" value={r.message || ''}
                onChange={(e) => update({ carwash_block_ranges: (automations.carwash_block_ranges || []).map((x, j) => j === i ? { ...x, message: e.target.value } : x) })}
                className="w-full bg-theme-bg-secondary border border-theme-border rounded-lg px-2 py-1.5 text-[13px] text-theme-text-primary focus:outline-none focus:ring-2 focus:ring-[#ff3b30]/40" />
              <button type="button" onClick={() => update({ carwash_block_ranges: (automations.carwash_block_ranges || []).filter((_, j) => j !== i) })}
                className="text-red-500 hover:text-red-600 text-xl leading-none px-2" title="Rimuovi periodo">&times;</button>
              {/* 19/12/2026 (direzione): giorni della settimana da bloccare nel periodo. Nessuno = tutti. */}
              <div className="sm:col-span-4 flex flex-wrap items-center gap-1.5 pb-2 border-b border-theme-border">
                <span className="text-[12px] text-theme-text-secondary mr-1">
                  {(r.weekdays || []).length === 0 ? 'Tutti i giorni' : 'Solo:'}
                </span>
                {([[1, 'Lun'], [2, 'Mar'], [3, 'Mer'], [4, 'Gio'], [5, 'Ven'], [6, 'Sab'], [0, 'Dom']] as const).map(([d, nome]) => {
                  const scelto = (r.weekdays || []).includes(d)
                  return (
                    <button key={d} type="button"
                      onClick={() => update({ carwash_block_ranges: (automations.carwash_block_ranges || []).map((x, j) => {
                        if (j !== i) return x
                        const giorni = x.weekdays || []
                        return { ...x, weekdays: scelto ? giorni.filter(g => g !== d) : [...giorni, d].sort() }
                      }) })}
                      className={`px-2.5 py-1 rounded-md text-[12px] font-semibold border ${scelto ? 'bg-[#ff3b30] border-[#ff3b30] text-white' : 'bg-theme-bg-secondary border-theme-border text-theme-text-primary hover:border-[#ff3b30]/60'}`}
                    >{nome}</button>
                  )
                })}
              </div>
            </div>
          ))}
          <button type="button"
            onClick={() => update({ carwash_block_ranges: [...(automations.carwash_block_ranges || []), { from: '', to: '', message: '' }] })}
            className="text-[13px] text-dr7-gold font-semibold hover:underline">+ Aggiungi periodo di blocco</button>
        </div>
      </section>

      {/* 3) Pre-pickup carwash conflict */}
      <section className="bg-theme-bg-secondary rounded-2xl border border-theme-border shadow-sm overflow-hidden">
        <header className="px-5 pt-5 pb-3 bg-[#f0f9ff] border-b border-[#34c759]/15">
          <h3 className="text-[15px] font-semibold text-theme-text-primary mb-1 flex items-center gap-2">
            <span className="inline-flex w-6 h-6 rounded-full bg-[#34c759] text-white items-center justify-center text-[12px] font-bold">3</span>
            Buffer pre-pickup (veicolo in lavaggio)
          </h3>
          <p className="text-[12px] text-[#3a3a3c] leading-relaxed pl-8">
            Se il veicolo e' impegnato in un lavaggio entro questo intervallo prima del ritiro, l'admin blocca la prenotazione. Evita di prenotare un'auto che non sara' pronta in tempo.
          </p>
        </header>
        <div className="p-5">
          <label className="block max-w-xs">
            <div className="relative">
              <input
                type="number"
                min={0}
                max={720}
                step={15}
                value={automations.pre_pickup_carwash_buffer_minutes}
                onChange={(e) => {
                  const v = e.target.value
                  update({ pre_pickup_carwash_buffer_minutes: v === '' ? '' : Number(v) })
                }}
                className="w-full bg-theme-bg-secondary border border-theme-border rounded-lg pl-3 pr-16 py-2 text-[14px] text-right tabular-nums text-theme-text-primary focus:outline-none focus:ring-2 focus:ring-[#34c759]/40"
              />
              <span className="absolute right-3 top-1/2 -translate-y-1/2 text-[12px] text-theme-text-muted pointer-events-none">minuti</span>
            </div>
            <p className="text-[11px] text-theme-text-secondary mt-1.5">Default: 90 (1h30). Solo lato admin.</p>
          </label>
        </div>
      </section>

      {/* Coefficient inclusion toggles — direzione decide quali extra entrano
          nel calcolo del coefficiente dinamico. Default oggi: tutti gli extra
          inclusi tranne KM Illimitati (che va a listino). */}
      <section className="bg-theme-bg-secondary rounded-2xl border border-theme-border shadow-sm overflow-hidden">
        <header className="px-5 pt-5 pb-3 bg-[#fff5e6] border-b border-[#ff9500]/15">
          <h3 className="text-[15px] font-semibold text-theme-text-primary mb-1 flex items-center gap-2">
            <span className="inline-flex w-6 h-6 rounded-full bg-[#ff9500] text-white items-center justify-center text-[12px] font-bold">C</span>
            Inclusione nel coefficiente dinamico
          </h3>
          <p className="text-[12px] text-[#3a3a3c] leading-relaxed pl-8">
            Per ogni extra decidi se va incluso nel calcolo del coefficiente Centralina Pro (ON = prezzo moltiplicato dal coefficiente) oppure escluso (OFF = sempre a prezzo di listino).
          </p>
        </header>
        <div className="p-5 space-y-4">
          {([
            { key: 'coefficient_unlimited_km',     label: 'KM Illimitati' },
            { key: 'coefficient_km_packages',       label: 'Pacchetti KM' },
            { key: 'coefficient_insurance',         label: 'Assicurazione (Kasko)' },
            { key: 'coefficient_lavaggio',          label: 'Lavaggio finale' },
            { key: 'coefficient_no_cauzione',       label: 'No Cauzione / Cauzione ridotta' },
            { key: 'coefficient_cauzione_veicoli',  label: 'Cauzione Veicoli' },
            { key: 'coefficient_second_driver',     label: 'Secondo Guidatore' },
            { key: 'coefficient_dr7_flex',          label: 'DR7 FLEX' },
            { key: 'coefficient_experience',        label: 'Servizi Experience' },
            { key: 'coefficient_delivery',          label: 'Consegna a domicilio' },
            { key: 'coefficient_pickup',            label: 'Ritiro a domicilio' },
            { key: 'coefficient_maggiorazione',     label: 'Maggiorazione Preventivo' },
          ] as const).map(({ key, label }) => {
            const on = !!automations[key]
            return (
              <label key={key} className="flex items-center justify-between gap-3 cursor-pointer">
                <div>
                  <div className="text-[14px] font-semibold text-theme-text-primary">{label}</div>
                  <div className="text-[11px] text-theme-text-secondary mt-0.5">
                    {on
                      ? 'Incluso nel coefficiente — il prezzo segue la domanda dinamica.'
                      : 'Escluso — venduto sempre al prezzo di listino della Centralina Pro.'}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => update({ [key]: !on } as Partial<AutomationsConfig>)}
                  className={`relative inline-flex flex-shrink-0 items-center w-12 h-6 rounded-full transition-colors ${on ? 'bg-emerald-500' : 'bg-theme-bg-hover border border-theme-border'}`}
                  aria-pressed={on}
                >
                  <span className={`inline-block w-5 h-5 rounded-full bg-white shadow transform transition-transform ${on ? 'translate-x-6' : 'translate-x-0.5'}`} />
                </button>
              </label>
            )
          })}
        </div>
      </section>
    </div>
  )
}

// ========== ORARI LAVAGGIO (Punto 12) ==========

function OrariLavaggioSection({
  config,
  setConfig,
}: {
  config: LavaggioHoursConfig
  setConfig: (next: LavaggioHoursConfig) => void
}) {
  const update = (patch: Partial<LavaggioHoursConfig>) => setConfig({ ...config, ...patch })
  const updateDay = (day: DayKey, patch: Partial<DayHours>) => {
    setConfig({
      ...config,
      hours: {
        ...config.hours,
        [day]: { ...config.hours[day], ...patch },
      },
    })
  }
  const addWindow = (day: DayKey) => {
    const cur = config.hours[day]
    updateDay(day, { windows: [...cur.windows, { start: '09:00', end: '13:00' }] })
  }
  const removeWindow = (day: DayKey, idx: number) => {
    const cur = config.hours[day]
    updateDay(day, { windows: cur.windows.filter((_, i) => i !== idx) })
  }
  const patchWindow = (day: DayKey, idx: number, patch: Partial<TimeWindow>) => {
    const cur = config.hours[day]
    updateDay(day, { windows: cur.windows.map((w, i) => i === idx ? { ...w, ...patch } : w) })
  }

  return (
    <div className="space-y-6">
      {/* Legend */}
      <section className="bg-[#f5f9ff] rounded-2xl border border-[#007aff]/15 p-5">
        <h3 className="text-[14px] font-semibold text-theme-text-primary mb-2 flex items-center gap-2">
          <svg className="w-4 h-4 text-[#007aff]" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M13 16h-1v-4h-1m1-4h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z" />
          </svg>
          Come funziona
        </h3>
        <ul className="space-y-1.5 text-[13px] text-[#3a3a3c]">
          <li>• Toggle per ogni giorno: <b>aperto</b> = mostra slot al cliente; <b>chiuso</b> = nessuno slot.</li>
          <li>• Per ogni giorno aperto, una o più <b>finestre</b> (start–end). Esempi: turno spezzato 09:00–13:00 + 15:00–19:00, oppure orario continuo 09:00–17:00.</li>
          <li>• Aggiungi una finestra (es. apertura serale), elimina le finestre non più valide, modifica gli orari liberamente.</li>
          <li>• <b>Granularità slot</b>: distanza tra due orari prenotabili (default 5 minuti). Modificabile in basso.</li>
        </ul>
      </section>

      {/* Slot interval */}
      <section className="bg-theme-bg-secondary rounded-2xl border border-theme-border shadow-sm p-5">
        <label className="block max-w-xs">
          <span className="block text-[11px] font-medium uppercase tracking-wide text-theme-text-muted mb-1">
            Granularità slot
          </span>
          <div className="relative">
            <input
              type="number"
              min={1}
              max={60}
              step={1}
              value={config.slot_minutes}
              onChange={(e) => {
                const v = e.target.value
                update({ slot_minutes: v === '' ? '' : Number(v) })
              }}
              className="w-full bg-theme-bg-secondary border border-theme-border rounded-lg pl-3 pr-16 py-2 text-[14px] text-right tabular-nums text-theme-text-primary focus:outline-none focus:ring-2 focus:ring-[#007aff]/40"
            />
            <span className="absolute right-3 top-1/2 -translate-y-1/2 text-[12px] text-theme-text-muted pointer-events-none">minuti</span>
          </div>
          <p className="text-[11px] text-theme-text-secondary mt-1.5">Default: 5. Esempio con 15: gli slot disponibili sono 09:00, 09:15, 09:30, …</p>
        </label>
      </section>

      {/* Days */}
      <section className="bg-theme-bg-secondary rounded-2xl border border-theme-border shadow-sm overflow-hidden">
        <header className="px-5 pt-5 pb-3">
          <h3 className="text-[15px] font-semibold text-theme-text-primary">Calendario settimanale</h3>
        </header>
        <ul className="divide-y divide-black/5">
          {DAY_KEYS.map((d) => {
            const day = config.hours[d] || { is_open: false, windows: [] }
            return (
              <li key={d} className="px-5 py-4">
                <div className="flex items-center gap-3 mb-3">
                  <label className="inline-flex items-center cursor-pointer shrink-0">
                    <input
                      type="checkbox"
                      checked={day.is_open}
                      onChange={(e) => updateDay(d, { is_open: e.target.checked })}
                      className="sr-only peer"
                    />
                    <span className="relative inline-block w-11 h-6 rounded-full bg-[#e5e5ea] peer-checked:bg-[#34c759] transition-colors">
                      <span className="absolute top-0.5 left-0.5 w-5 h-5 rounded-full bg-theme-bg-secondary shadow transition-transform peer-checked:translate-x-5" />
                    </span>
                  </label>
                  <span className="text-[14px] font-semibold text-theme-text-primary w-24">{DAY_LABELS[d]}</span>
                  {!day.is_open && <span className="text-[12px] text-[#ff3b30]">Chiuso</span>}
                  {day.is_open && (
                    <button
                      onClick={() => addWindow(d)}
                      className="ml-auto inline-flex items-center gap-1 text-[12px] font-medium text-[#007aff] hover:text-[#0066d6]"
                    >
                      <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.5} d="M12 4v16m8-8H4" />
                      </svg>
                      Finestra
                    </button>
                  )}
                </div>

                {day.is_open && (
                  <div className="pl-[52px] space-y-2">
                    {day.windows.map((w, i) => (
                      <div key={i} className="flex items-center gap-2 group">
                        <input
                          type="time" lang="it-IT"
                          value={w.start}
                          onChange={(e) => patchWindow(d, i, { start: e.target.value })}
                          className="bg-theme-bg-secondary border border-theme-border rounded-md px-2 py-1.5 text-[13px] text-theme-text-primary focus:outline-none focus:ring-2 focus:ring-[#007aff]/40"
                        />
                        <span className="text-[12px] text-theme-text-muted">→</span>
                        <input
                          type="time" lang="it-IT"
                          value={w.end}
                          onChange={(e) => patchWindow(d, i, { end: e.target.value })}
                          className="bg-theme-bg-secondary border border-theme-border rounded-md px-2 py-1.5 text-[13px] text-theme-text-primary focus:outline-none focus:ring-2 focus:ring-[#007aff]/40"
                        />
                        <button
                          onClick={() => removeWindow(d, i)}
                          className="opacity-0 group-hover:opacity-100 focus:opacity-100 ml-1 flex items-center justify-center w-7 h-7 rounded-full text-[#ff3b30] hover:bg-[#ff3b30]/10 transition-all"
                          aria-label="Rimuovi finestra"
                          title="Rimuovi finestra"
                        >
                          <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6M1 7h22M9 7V4a2 2 0 012-2h2a2 2 0 012 2v3" />
                          </svg>
                        </button>
                      </div>
                    ))}
                    {day.windows.length === 0 && (
                      <p className="text-[12px] text-theme-text-secondary italic">Nessuna finestra. Clicca "Finestra" per aggiungerne una.</p>
                    )}
                  </div>
                )}
              </li>
            )
          })}
        </ul>
      </section>

      {/* Blocchi / Chiusure straordinarie */}
      <section className="bg-theme-bg-secondary rounded-2xl border border-theme-border shadow-sm overflow-hidden">
        <header className="px-5 pt-5 pb-3">
          <h3 className="text-[15px] font-semibold text-theme-text-primary">Blocchi / Chiusure straordinarie</h3>
          <p className="text-[12px] text-theme-text-secondary mt-1">Bloccano gli slot per un periodo (anche mensile), in certi giorni della settimana e/o in una fascia oraria. Valgono in gestionale e sul sito. Orari in formato 24h.</p>
        </header>
        <div className="px-5 pb-5 space-y-3">
          {(config.blocks ?? []).map((b, i) => {
            const upd = (patch: Partial<LavaggioBlock>) => { const blocks = [...(config.blocks ?? [])]; blocks[i] = { ...blocks[i], ...patch }; update({ blocks }) }
            const inp = 'bg-theme-bg-secondary border border-theme-border rounded-md px-2 py-1.5 text-[13px] text-theme-text-primary focus:outline-none focus:ring-2 focus:ring-[#007aff]/40'
            return (
              <div key={b.id} className={`border border-theme-border rounded-xl p-3 space-y-2 ${b.active === false ? 'opacity-50' : ''}`}>
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-[11px] text-theme-text-muted">Dal</span>
                  <EuropeanDateInput value={b.from} onChange={(__v: string) => upd({ from: __v })} className={inp} />
                  <span className="text-[11px] text-theme-text-muted">al</span>
                  <EuropeanDateInput value={b.to} onChange={(__v: string) => upd({ to: __v })} className={inp} />
                  <span className="text-[11px] text-theme-text-muted ml-2">Fascia</span>
                  <input type="text" inputMode="numeric" maxLength={5} placeholder="13:00" value={b.start} onChange={e => upd({ start: e.target.value })} className={`${inp} w-16 text-center tabular-nums`} />
                  <span className="text-[12px] text-theme-text-muted">–</span>
                  <input type="text" inputMode="numeric" maxLength={5} placeholder="19:00" value={b.end} onChange={e => upd({ end: e.target.value })} className={`${inp} w-16 text-center tabular-nums`} />
                  <span className="text-[10px] text-theme-text-muted">(vuoto = intera giornata)</span>
                  <button onClick={() => { const blocks = (config.blocks ?? []).filter((_, j) => j !== i); update({ blocks }) }} className="ml-auto text-[12px] font-medium text-[#ff3b30] hover:text-[#d70015]">Elimina</button>
                </div>
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="text-[11px] text-theme-text-muted mr-1">Giorni:</span>
                  {LAV_WEEKDAYS.map(w => {
                    const on = (b.weekdays ?? []).includes(w.n)
                    return (
                      <button key={w.n} type="button"
                        onClick={() => { const set = new Set(b.weekdays ?? []); if (on) set.delete(w.n); else set.add(w.n); upd({ weekdays: [...set] }) }}
                        className={`px-2 py-0.5 rounded text-[11px] font-medium ${on ? 'bg-[#007aff] text-white' : 'bg-theme-bg-tertiary text-theme-text-secondary'}`}>{w.l}</button>
                    )
                  })}
                  <span className="text-[10px] text-theme-text-muted ml-1">(nessuno = ogni giorno)</span>
                </div>
                <div className="flex items-center gap-2">
                  <input type="text" placeholder="Nota (facoltativa)" value={b.note ?? ''} onChange={e => upd({ note: e.target.value })} className={`${inp} flex-1`} />
                  <label className="flex items-center gap-1.5 text-[11px] text-theme-text-secondary cursor-pointer">
                    <input type="checkbox" checked={b.active !== false} onChange={e => upd({ active: e.target.checked })} className="w-4 h-4 accent-emerald-500" />
                    Attivo
                  </label>
                </div>
              </div>
            )
          })}
          <button type="button"
            onClick={() => { const blocks = [...(config.blocks ?? []), { id: `blk_${Date.now()}`, from: '', to: '', weekdays: [], start: '', end: '', note: '', active: true }]; update({ blocks }) }}
            className="inline-flex items-center gap-1 text-[13px] font-medium text-[#007aff] hover:text-[#0066d6]">
            <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.5} d="M12 4v16m8-8H4" /></svg>
            Aggiungi blocco
          </button>
        </div>
      </section>
    </div>
  )
}

// ========== ORARI (Punto 12) ==========
// Wrapper with Noleggio / Lavaggio sub-tabs.

type OrariSubTab = 'noleggio' | 'lavaggio'

function OrariSection({
  lavaggio,
  setLavaggio,
  noleggio,
  setNoleggio,
}: {
  lavaggio: LavaggioHoursConfig
  setLavaggio: (next: LavaggioHoursConfig) => void
  noleggio: NoleggioHoursConfig
  setNoleggio: (next: NoleggioHoursConfig) => void
}) {
  const [tab, setTab] = useState<OrariSubTab>('noleggio')

  return (
    <div className="space-y-6">
      <div>
        <h2 className="text-[22px] font-semibold tracking-tight text-theme-text-primary">Orari</h2>
        <p className="text-[14px] text-theme-text-secondary mt-1">
          Calendari settimanali per Noleggio (pickup + riconsegna) e Lavaggio. Sito + admin generano gli slot prenotabili da queste finestre.
        </p>
      </div>

      {/* Sub-tab pills */}
      <div className="inline-flex items-center gap-1 p-1 bg-theme-bg-primary rounded-xl">
        <button
          onClick={() => setTab('noleggio')}
          className={`px-4 py-1.5 text-[13px] font-medium rounded-lg transition-colors ${
            tab === 'noleggio' ? 'bg-theme-bg-secondary text-theme-text-primary shadow-sm' : 'text-theme-text-secondary hover:text-theme-text-primary'
          }`}
        >
          Noleggio
        </button>
        <button
          onClick={() => setTab('lavaggio')}
          className={`px-4 py-1.5 text-[13px] font-medium rounded-lg transition-colors ${
            tab === 'lavaggio' ? 'bg-theme-bg-secondary text-theme-text-primary shadow-sm' : 'text-theme-text-secondary hover:text-theme-text-primary'
          }`}
        >
          Lavaggio
        </button>
      </div>

      {tab === 'noleggio' && (
        <OrariNoleggioSection config={noleggio} setConfig={setNoleggio} />
      )}
      {tab === 'lavaggio' && (
        <OrariLavaggioSection config={lavaggio} setConfig={setLavaggio} />
      )}
    </div>
  )
}

function NoleggioWeekHoursEditor({
  hours,
  setHours,
  accent,
}: {
  hours: WeekHours
  setHours: (next: WeekHours) => void
  accent: string
}) {
  const updateDay = (day: DayKey, patch: Partial<DayHours>) => {
    setHours({ ...hours, [day]: { ...hours[day], ...patch } })
  }
  const addWindow = (day: DayKey) => {
    const cur = hours[day]
    updateDay(day, { windows: [...cur.windows, { start: '09:00', end: '13:00' }] })
  }
  const removeWindow = (day: DayKey, idx: number) => {
    const cur = hours[day]
    updateDay(day, { windows: cur.windows.filter((_, i) => i !== idx) })
  }
  const patchWindow = (day: DayKey, idx: number, patch: Partial<TimeWindow>) => {
    const cur = hours[day]
    updateDay(day, { windows: cur.windows.map((w, i) => i === idx ? { ...w, ...patch } : w) })
  }

  return (
    <ul className="divide-y divide-black/5">
      {DAY_KEYS.map((d) => {
        const day = hours[d] || { is_open: false, windows: [] }
        return (
          <li key={d} className="px-5 py-4">
            <div className="flex items-center gap-3 mb-3">
              <label className="inline-flex items-center cursor-pointer shrink-0">
                <input
                  type="checkbox"
                  checked={day.is_open}
                  onChange={(e) => updateDay(d, { is_open: e.target.checked })}
                  className="sr-only peer"
                />
                <span className="relative inline-block w-11 h-6 rounded-full bg-[#e5e5ea] peer-checked:bg-[#34c759] transition-colors">
                  <span className="absolute top-0.5 left-0.5 w-5 h-5 rounded-full bg-theme-bg-secondary shadow transition-transform peer-checked:translate-x-5" />
                </span>
              </label>
              <span className="text-[14px] font-semibold text-theme-text-primary w-24">{DAY_LABELS[d]}</span>
              {!day.is_open && <span className="text-[12px] text-[#ff3b30]">Chiuso</span>}
              {day.is_open && (
                <button
                  onClick={() => addWindow(d)}
                  className="ml-auto inline-flex items-center gap-1 text-[12px] font-medium hover:opacity-80"
                  style={{ color: accent }}
                >
                  <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.5} d="M12 4v16m8-8H4" />
                  </svg>
                  Finestra
                </button>
              )}
            </div>
            {day.is_open && (
              <div className="pl-[52px] space-y-2">
                {day.windows.map((w, i) => (
                  <div key={i} className="flex items-center gap-2 group">
                    <input
                      type="time" lang="it-IT"
                      value={w.start}
                      onChange={(e) => patchWindow(d, i, { start: e.target.value })}
                      className="bg-theme-bg-secondary border border-theme-border rounded-md px-2 py-1.5 text-[13px] text-theme-text-primary focus:outline-none focus:ring-2"
                    />
                    <span className="text-[12px] text-theme-text-muted">→</span>
                    <input
                      type="time" lang="it-IT"
                      value={w.end}
                      onChange={(e) => patchWindow(d, i, { end: e.target.value })}
                      className="bg-theme-bg-secondary border border-theme-border rounded-md px-2 py-1.5 text-[13px] text-theme-text-primary focus:outline-none focus:ring-2"
                    />
                    <button
                      onClick={() => removeWindow(d, i)}
                      className="opacity-0 group-hover:opacity-100 focus:opacity-100 ml-1 flex items-center justify-center w-7 h-7 rounded-full text-[#ff3b30] hover:bg-[#ff3b30]/10 transition-all"
                      aria-label="Rimuovi finestra"
                      title="Rimuovi finestra"
                    >
                      <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6M1 7h22M9 7V4a2 2 0 012-2h2a2 2 0 012 2v3" />
                      </svg>
                    </button>
                  </div>
                ))}
                {day.windows.length === 0 && (
                  <p className="text-[12px] text-theme-text-secondary italic">Nessuna finestra. Clicca "Finestra" per aggiungerne una.</p>
                )}
              </div>
            )}
          </li>
        )
      })}
    </ul>
  )
}

function OrariNoleggioSection({
  config,
  setConfig,
}: {
  config: NoleggioHoursConfig
  setConfig: (next: NoleggioHoursConfig) => void
}) {
  const update = (patch: Partial<NoleggioHoursConfig>) => setConfig({ ...config, ...patch })

  return (
    <div className="space-y-6">
      {/* Legend */}
      <section className="bg-[#f5f9ff] rounded-2xl border border-[#007aff]/15 p-5">
        <h3 className="text-[14px] font-semibold text-theme-text-primary mb-2 flex items-center gap-2">
          <svg className="w-4 h-4 text-[#007aff]" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M13 16h-1v-4h-1m1-4h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z" />
          </svg>
          Come funziona
        </h3>
        <ul className="space-y-1.5 text-[13px] text-[#3a3a3c]">
          <li>• <b>Pickup</b>: orari mostrati al cliente per ritirare il veicolo: sono esattamente quelli impostati qui sotto, il sito li legge da qui.</li>
          <li>• <b>Riconsegna</b>: orari mostrati al cliente per riconsegnare: sono esattamente quelli impostati qui sotto, il sito li legge da qui.</li>
          <li>• Per ogni direzione e per ogni giorno: toggle aperto/chiuso + lista finestre editabili (aggiungi/modifica/elimina).</li>
          <li>• <b>Granularità slot</b> condivisa (default 15 min) — frequenza degli orari prenotabili dentro ogni finestra.</li>
        </ul>
      </section>

      {/* Slot interval */}
      <section className="bg-theme-bg-secondary rounded-2xl border border-theme-border shadow-sm p-5">
        <label className="block max-w-xs">
          <span className="block text-[11px] font-medium uppercase tracking-wide text-theme-text-muted mb-1">
            Granularità slot
          </span>
          <div className="relative">
            <input
              type="number"
              min={1}
              max={60}
              step={1}
              value={config.slot_minutes}
              onChange={(e) => {
                const v = e.target.value
                update({ slot_minutes: v === '' ? '' : Number(v) })
              }}
              className="w-full bg-theme-bg-secondary border border-theme-border rounded-lg pl-3 pr-16 py-2 text-[14px] text-right tabular-nums text-theme-text-primary focus:outline-none focus:ring-2 focus:ring-[#007aff]/40"
            />
            <span className="absolute right-3 top-1/2 -translate-y-1/2 text-[12px] text-theme-text-muted pointer-events-none">minuti</span>
          </div>
          <p className="text-[11px] text-theme-text-secondary mt-1.5">Default: 15. Esempio con 15: gli slot disponibili sono 09:00, 09:15, 09:30, …</p>
        </label>
      </section>

      {/* Pickup */}
      <section className="bg-theme-bg-secondary rounded-2xl border border-theme-border shadow-sm overflow-hidden">
        <header className="px-5 pt-5 pb-3 bg-[#f5f9ff] border-b border-[#007aff]/10">
          <h3 className="text-[15px] font-semibold text-theme-text-primary">Pickup (ritiro)</h3>
          <p className="text-[12px] text-[#3a3a3c] mt-0.5">Orari in cui il cliente puo' ritirare il veicolo.</p>
        </header>
        <NoleggioWeekHoursEditor
          hours={config.hours_pickup}
          setHours={(next) => update({ hours_pickup: next })}
          accent="#007aff"
        />
      </section>

      {/* Return */}
      <section className="bg-theme-bg-secondary rounded-2xl border border-theme-border shadow-sm overflow-hidden">
        <header className="px-5 pt-5 pb-3 bg-[#fff7e6] border-b border-[#ff9500]/15">
          <h3 className="text-[15px] font-semibold text-theme-text-primary">Riconsegna (return)</h3>
          <p className="text-[12px] text-[#3a3a3c] mt-0.5">Orari in cui il cliente puo' riconsegnare il veicolo.</p>
        </header>
        <NoleggioWeekHoursEditor
          hours={config.hours_return}
          setHours={(next) => update({ hours_return: next })}
          accent="#ff9500"
        />
      </section>
    </div>
  )
}

