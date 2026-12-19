/**
 * Lavaggio hours helper (admin browser side).
 *
 * Reads `centralina_pro_config.config.lavaggio_hours` once at module
 * load, caches the result, and exposes synchronous helpers for the
 * admin Car Wash booking flow.
 *
 * Default fallback matches the legacy hardcoded schedule:
 *   - Lun-Ven: 09:00-13:00 + 15:00-19:00
 *   - Sab:     09:00-17:00
 *   - Dom:     CHIUSO
 *
 * Operators edit the schedule in admin > Centralina Pro > Orari Lavaggio.
 * Changes take effect on next page reload.
 */

import { supabase } from '../supabaseClient'
import { getHolidayForDate } from '../data/italianHolidays'

export type DayKey = 'mon' | 'tue' | 'wed' | 'thu' | 'fri' | 'sat' | 'sun'

export interface TimeWindow { start: string; end: string }
export interface DayHours { is_open: boolean; windows: TimeWindow[] }
export type WeekHours = Record<DayKey, DayHours>
// 2026-07-17: blocchi/chiusure straordinarie. Un blocco sottrae una fascia
// oraria (o l'intera giornata) alle finestre di apertura, per un intervallo di
// date, eventualmente solo in certi giorni della settimana.
export interface LavaggioBlock {
    id: string
    from: string       // 'YYYY-MM-DD' inclusivo; vuoto = nessun limite iniziale
    to: string         // 'YYYY-MM-DD' inclusivo; vuoto = nessun limite finale
    weekdays: number[] // 0=Dom..6=Sab; vuoto = ogni giorno
    start: string      // 'HH:MM'; vuoto (con end vuoto) = intera giornata
    end: string        // 'HH:MM'
    note?: string
    active: boolean
}
export interface LavaggioHoursConfig {
    hours: WeekHours
    slot_minutes: number
    blocks?: LavaggioBlock[]
}

const DEFAULT_DAY: DayHours = { is_open: true, windows: [{ start: '09:00', end: '13:00' }, { start: '15:00', end: '19:00' }] }
const DEFAULT_SAT: DayHours = { is_open: true, windows: [{ start: '09:00', end: '17:00' }] }
const DEFAULT_SUN: DayHours = { is_open: false, windows: [] }

const DEFAULT_CONFIG: LavaggioHoursConfig = {
    slot_minutes: 5,
    hours: {
        mon: DEFAULT_DAY, tue: DEFAULT_DAY, wed: DEFAULT_DAY,
        thu: DEFAULT_DAY, fri: DEFAULT_DAY, sat: DEFAULT_SAT, sun: DEFAULT_SUN,
    },
}

let CONFIG: LavaggioHoursConfig = DEFAULT_CONFIG

// 2026-10-05: i periodi di "Centralina Pro > Automazioni > Blocco prenotazioni
// lavaggio" (automations.carwash_block_ranges) li leggeva SOLO il sito: il
// gestionale prenotava sui giorni SOLD OUT senza accorgersene e il calendario
// non li mostrava. Ora entrano qui come blocchi di intera giornata, cosi'
// slot, gate di salvataggio e calendario li vedono come gli altri blocchi.
let PERIODI_BLOCCO: LavaggioBlock[] = []

let segnalaPronto: () => void = () => {}
/** Si risolve quando la config e' stata letta (o la lettura e' fallita). */
export const lavaggioHoursPronto: Promise<void> = new Promise((r) => { segnalaPronto = r })

;(async () => {
    try {
        // 2026-08-14 (roadmap #16): si legge PRIMA `business_lavaggio`, poi
        // `main`. La sezione Orari di Centralina Pro salva nella riga del
        // business aperto: chi impostava gli orari stando su "Lavaggio e
        // Meccanica" li scriveva in business_lavaggio, e qui si leggeva solo
        // `main` — orari salvati e mai applicati, senza errore.
        //
        // Nessun parametro nei getter, a differenza di noleggioHours: questo
        // modulo E' il lavaggio, non serve chiedergli di quale business si
        // tratta.
        // 05/10/2026: si chiede solo il ramo letto qui, non tutta la riga (204 KB a ogni apertura).
        const { data } = await supabase
            .from('centralina_pro_config')
            .select('id, lh:config->lavaggio_hours, blocchi:config->automations->carwash_block_ranges')
            .in('id', ['business_lavaggio', 'main'])
        const righe = (data || []) as unknown as { id: string; lh: Partial<LavaggioHoursConfig> | null; blocchi: unknown }[]
        const leggi = (id: string) => {
            const l = righe.find(r => r.id === id)?.lh ?? undefined
            return l && l.hours && typeof l.hours === 'object' ? l : null
        }
        const lh = leggi('business_lavaggio') ?? leggi('main')
        const periodi = (id: string) => {
            const b = righe.find(r => r.id === id)?.blocchi
            return Array.isArray(b) ? (b as { from?: string; to?: string; message?: string; weekdays?: unknown }[]) : null
        }
        PERIODI_BLOCCO = (periodi('business_lavaggio') ?? periodi('main') ?? [])
            .filter((r) => r && r.from && r.to)
            .map((r, i) => ({
                id: `periodo_${i}`,
                from: String(r.from), to: String(r.to),
                // 19/12/2026 (direzione): un periodo puo' bloccare solo alcuni
                // giorni della settimana (es. ogni lunedi' per un anno).
                // Vuoto = tutti i giorni, come prima.
                weekdays: Array.isArray(r.weekdays) ? r.weekdays.map(Number).filter(n => Number.isInteger(n) && n >= 0 && n <= 6) : [],
                start: '', end: '',
                note: r.message ? String(r.message) : 'Prenotazioni bloccate',
                active: true,
            }))
        if (lh && lh.hours && typeof lh.hours === 'object') {
            const slot = typeof lh.slot_minutes === 'number' && lh.slot_minutes > 0 ? lh.slot_minutes : DEFAULT_CONFIG.slot_minutes
            CONFIG = {
                slot_minutes: slot,
                hours: { ...DEFAULT_CONFIG.hours, ...lh.hours } as WeekHours,
                blocks: Array.isArray(lh.blocks) ? lh.blocks : [],
            }
        }
    } catch {
        // keep DEFAULT_CONFIG
    } finally {
        segnalaPronto()
    }
})()

/** Map a JS Date.getDay() (0=Sun) to our DayKey. */
function dayKeyFromDate(date: Date): DayKey {
    const d = date.getDay()
    return (['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'] as DayKey[])[d]
}

function timeToMinutes(hhmm: string): number {
    const [h, m] = hhmm.split(':').map(Number)
    return (h || 0) * 60 + (m || 0)
}
function minutesToTime(min: number): string {
    const h = Math.floor(min / 60)
    const m = min % 60
    return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`
}

// 2026-05-30: festività nazionali italiane sono CHIUSE come la domenica.
// Admin puo' comunque forzare via OTP override; customer wizard non
// mostra slot in giornata festiva.
const HOLIDAY_CLOSED: DayHours = { is_open: false, windows: [] }

function ymd(date: Date): string {
    return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
}

/** Blocchi/chiusure straordinarie applicabili a questa data. */
function getApplicableBlocks(date: Date): LavaggioBlock[] {
    const ds = ymd(date)
    const dow = date.getDay()
    return [...(CONFIG.blocks || []), ...PERIODI_BLOCCO].filter((b) =>
        // SICUREZZA: un blocco senza periodo (from+to) e' INCOMPLETO e viene
        // IGNORATO. Senza questo un blocco vuoto (appena aggiunto) bloccava ogni
        // giorno intero -> lavaggio non prenotabile / OTP per tutti.
        !!b && b.active !== false && !!b.from && !!b.to
        && ds >= b.from && ds <= b.to
        && (!Array.isArray(b.weekdays) || b.weekdays.length === 0 || b.weekdays.includes(dow)),
    )
}

/** Sottrae la fascia [bStart,bEnd] (minuti) dalle finestre, spezzandole. */
function subtractRange(windows: TimeWindow[], bStart: number, bEnd: number): TimeWindow[] {
    const out: TimeWindow[] = []
    for (const w of windows) {
        const wS = timeToMinutes(w.start), wE = timeToMinutes(w.end)
        if (bEnd <= wS || bStart >= wE) { out.push(w); continue } // nessuna sovrapposizione
        if (bStart > wS) out.push({ start: w.start, end: minutesToTime(bStart) }) // resto sinistro
        if (bEnd < wE) out.push({ start: minutesToTime(bEnd), end: w.end })        // resto destro
    }
    return out
}

/** Returns the configured day hours for a given date (blocchi inclusi). */
export function getDayHours(date: Date): DayHours {
    if (getHolidayForDate(date)) return HOLIDAY_CLOSED
    const key = dayKeyFromDate(date)
    const base = CONFIG.hours[key] ?? DEFAULT_CONFIG.hours[key]
    const blocks = getApplicableBlocks(date)
    if (blocks.length === 0) return base
    let windows = base.is_open ? [...base.windows] : []
    for (const b of blocks) {
        if (!b.start || !b.end) { windows = []; break } // blocco intera giornata
        windows = subtractRange(windows, timeToMinutes(b.start), timeToMinutes(b.end))
    }
    return { is_open: windows.length > 0, windows }
}

/** Slot granularity (minutes) currently configured. */
export function getSlotMinutes(): number {
    return CONFIG.slot_minutes || DEFAULT_CONFIG.slot_minutes
}

/**
 * True se lo slot (data + ora HH:MM) cade dentro un BLOCCO/chiusura straordinaria.
 * Serve al gestionale per gate OTP: forzare un orario bloccato richiede override.
 * Restituisce anche la nota del blocco (per il messaggio OTP).
 */
export function getSlotBlock(date: Date, time: string): LavaggioBlock | null {
    const blocks = getApplicableBlocks(date)
    if (blocks.length === 0) return null
    const t = timeToMinutes(time)
    for (const b of blocks) {
        if (!b.start || !b.end) return b // intera giornata
        if (t >= timeToMinutes(b.start) && t < timeToMinutes(b.end)) return b
    }
    return null
}
/** Blocco che chiude l'INTERA giornata (periodo SOLD OUT o blocco senza orari), o null. */
export function getDayBlock(date: Date): LavaggioBlock | null {
    return getApplicableBlocks(date).find((b) => !b.start || !b.end) || null
}
export function isSlotBlocked(date: Date, time: string): boolean {
    return getSlotBlock(date, time) !== null
}

/**
 * Returns time-ranges where a booking can START so it FINISHES within
 * a configured window (given its duration in minutes).
 * If the day is closed or has no windows, returns [].
 */
export function getAllowedTimeRangesForDate(
    date: Date,
    durationMinutes: number,
): { start: string; end: string }[] {
    const day = getDayHours(date)
    if (!day.is_open) return []
    return day.windows
        .map((w) => {
            const startMin = timeToMinutes(w.start)
            const lastStartMin = timeToMinutes(w.end) - durationMinutes
            if (lastStartMin < startMin) return null
            return { start: w.start, end: minutesToTime(lastStartMin) }
        })
        .filter((r): r is { start: string; end: string } => r !== null)
}

/**
 * Generate the full list of bookable slot times for a given date,
 * using the configured granularity. The last slot in each window is
 * `windowEnd - slotMinutes` (i.e. a booking starting at the very last
 * slot still has at least one full slot to complete).
 */
export function generateLavaggioSlotsForDate(date: Date): string[] {
    const day = getDayHours(date)
    if (!day.is_open) return []
    const step = getSlotMinutes()
    const out: string[] = []
    for (const w of day.windows) {
        const startMin = timeToMinutes(w.start)
        const endMin = timeToMinutes(w.end)
        for (let m = startMin; m < endMin; m += step) {
            out.push(minutesToTime(m))
        }
    }
    return out
}

/** True if `time` (HH:MM) falls inside an open window for the date. */
export function isInLavaggioHours(date: Date, time: string): boolean {
    const day = getDayHours(date)
    if (!day.is_open) return false
    const t = timeToMinutes(time)
    return day.windows.some((w) => t >= timeToMinutes(w.start) && t < timeToMinutes(w.end))
}

/**
 * All slot times across the WHOLE day (00:00 → 24:00) at the configured
 * granularity. The admin picker shows every hour and puts a 🔴 on the ones
 * outside the lavaggio opening hours — same format as the Noleggio picker.
 */
export function generateAllDayLavaggioSlots(): string[] {
    const step = getSlotMinutes()
    const out: string[] = []
    for (let m = 0; m < 24 * 60; m += step) out.push(minutesToTime(m))
    return out
}
