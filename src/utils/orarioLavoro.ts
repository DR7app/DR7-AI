/**
 * 21/12/2026 (direzione, video 21/12 21:07): orario di lavoro per operatore.
 *
 * Le ore lavorate si contano DENTRO l'orario: entrata alle 08:21 con orario
 * 08:30 = dalle 08:30. Quello che va oltre la fine e' straordinario da
 * accettare: non conta finche' la direzione non lo accetta (Rilevazione
 * Orari > Straordinari da approvare). Operatore o giorno senza orario = come
 * prima. Stessa regola nel database (operatore_minuti_lavorati, migrazione
 * 20261221_orari_operatori.sql): qui serve a Buste Paga e Calcola Paga.
 */
import { supabase } from '../supabaseClient'
import { oraNelFusoToISO } from './fusoOrario'

export interface FasciaOrario { inizio: string; fine: string }
/** Chiavi '1'..'7' (1 = lunedi'). Giorno assente o null = senza orario. */
export type SettimanaOrario = Partial<Record<string, FasciaOrario | null>>

export interface OrarioOperatore {
    id?: string
    operatore_id: string
    valido_dal: string
    settimana: SettimanaOrario
}

export interface DecisioneStraordinario {
    operatore_id: string
    data: string
    stato: 'accettato' | 'rifiutato'
    minuti?: number | null
}

export const GIORNI_SETTIMANA: { k: string; label: string }[] = [
    { k: '1', label: 'Lun' }, { k: '2', label: 'Mar' }, { k: '3', label: 'Mer' },
    { k: '4', label: 'Gio' }, { k: '5', label: 'Ven' }, { k: '6', label: 'Sab' }, { k: '7', label: 'Dom' },
]

const ORA_RE = /^\d{1,2}:\d{2}$/

/** Giorno ISO della settimana di una data YYYY-MM-DD (1 = lunedi'). */
export function giornoSettimana(data: string): string {
    const d = new Date(data + 'T12:00:00Z')
    return String(d.getUTCDay() || 7)
}

/** Fascia valida (inizio < fine, formato HH:MM) o null. */
export function fasciaValida(f: FasciaOrario | null | undefined): FasciaOrario | null {
    if (!f || !ORA_RE.test(f.inizio || '') || !ORA_RE.test(f.fine || '')) return null
    const min = (s: string) => { const [h, m] = s.split(':').map(Number); return h * 60 + m }
    if (min(f.inizio) > 23 * 60 + 59 || min(f.fine) > 23 * 60 + 59) return null
    return min(f.fine) > min(f.inizio) ? f : null
}

/** Orario in vigore in quel giorno: l'ultimo con valido_dal <= data. */
export function fasciaDelGiorno(storia: OrarioOperatore[], operatoreId: string, data: string): FasciaOrario | null {
    let scelto: OrarioOperatore | null = null
    for (const o of storia) {
        if (o.operatore_id !== operatoreId || o.valido_dal > data) continue
        if (!scelto || o.valido_dal > scelto.valido_dal) scelto = o
    }
    if (!scelto) return null
    return fasciaValida(scelto.settimana?.[giornoSettimana(data)] ?? null)
}

/** Limiti del giorno come istanti ISO: fine null = straordinario accettato. */
export interface LimitiGiorno { inizio: string; fine: string | null }

export function limitiDelGiorno(
    storia: OrarioOperatore[],
    decisioni: DecisioneStraordinario[],
    operatoreId: string,
    data: string,
): LimitiGiorno | null {
    const f = fasciaDelGiorno(storia, operatoreId, data)
    if (!f) return null
    const inizio = oraNelFusoToISO(f.inizio, data)
    const fine = oraNelFusoToISO(f.fine, data)
    if (!inizio || !fine) return null
    const accettato = decisioni.some(d => d.operatore_id === operatoreId && d.data === data && d.stato === 'accettato')
    return { inizio, fine: accettato ? null : fine }
}

/** Porta ogni timbratura dentro l'orario (stessa regola del database). */
export function dentroOrario<T extends { timestamp: string }>(entries: T[], limiti: LimitiGiorno | null): T[] {
    if (!limiti) return entries
    const ini = new Date(limiti.inizio).getTime()
    const fin = limiti.fine ? new Date(limiti.fine).getTime() : null
    return entries.map(e => {
        let t = new Date(e.timestamp).getTime()
        if (t < ini) t = ini
        if (fin != null && t > fin) t = fin
        return t === new Date(e.timestamp).getTime() ? e : { ...e, timestamp: new Date(t).toISOString() }
    })
}

/**
 * Minuti da timbrature gia' unite (unisciTurni): entrata..uscita meno pause.
 * Serve a misurare lo straordinario oltre la fine dell'orario.
 */
export function minutiSemplici(entries: { tipo: string; timestamp: string }[]): number {
    let entrata: number | null = null
    let uscita: number | null = null
    let pausa: number | null = null
    let pause = 0
    for (const e of entries) {
        const t = new Date(e.timestamp).getTime()
        if (e.tipo === 'entrata' && entrata == null) entrata = t
        else if (e.tipo === 'uscita') uscita = t
        else if (e.tipo === 'pausa_inizio') pausa = t
        else if (e.tipo === 'pausa_fine' && pausa != null) { pause += t - pausa; pausa = null }
    }
    if (entrata == null || uscita == null) return 0
    return Math.max(0, Math.floor((uscita - entrata - pause) / 60000))
}

/** Orari salvati (tutti o di alcuni operatori). Tabella assente = []. */
export async function caricaOrari(operatoreIds?: string[]): Promise<OrarioOperatore[]> {
    if (operatoreIds && operatoreIds.length === 0) return []
    let q = supabase.from('operatori_orari').select('id, operatore_id, valido_dal, settimana')
    if (operatoreIds) q = q.in('operatore_id', operatoreIds)
    const { data, error } = await q.order('valido_dal', { ascending: true })
    if (error) return []
    return (data || []) as OrarioOperatore[]
}

/** Decisioni sugli straordinari del periodo. Tabella assente = []. */
export async function caricaDecisioni(from: string, to: string, operatoreIds?: string[]): Promise<DecisioneStraordinario[]> {
    if (operatoreIds && operatoreIds.length === 0) return []
    let q = supabase.from('straordinari_decisioni').select('operatore_id, data, stato, minuti').gte('data', from).lte('data', to)
    if (operatoreIds) q = q.in('operatore_id', operatoreIds)
    const { data, error } = await q
    if (error) return []
    return (data || []) as DecisioneStraordinario[]
}
