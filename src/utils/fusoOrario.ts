// 19/12/2026 (direzione): "l'orario e il giorno in base allo stato".
// Fuso orario dell'azienda per timbrature, ore lavorate e buste paga.
// Si sceglie da Centralina Pro > Fuso orario; ogni cambio ha un "valido dal",
// cosi' le giornate prima del cambio restano nel fuso di allora.
// Stessa regola del database (dr7_fuso_al): nessuna riga = Europe/Rome.
// Se la tabella non c'e' ancora (migrazione non eseguita) resta Europe/Rome.

import { useEffect, useState } from 'react'
import { supabase } from '../supabaseClient'

export const FUSO_PREDEFINITO = 'Europe/Rome'

export interface CambioFuso {
    id: string
    fuso: string
    valido_dal: string
    creato_da?: string | null
}

let STORICO: CambioFuso[] = []
const ASCOLTATORI = new Set<() => void>()

export function storicoFusi(): CambioFuso[] {
    return STORICO
}

/** Fuso in vigore in un istante (default: adesso). */
export function fusoAl(t?: Date | string | number | null): string {
    if (STORICO.length === 0) return FUSO_PREDEFINITO
    const ms = t == null ? Date.now() : new Date(t).getTime()
    if (Number.isNaN(ms)) return fusoCorrente()
    let scelto = FUSO_PREDEFINITO
    for (const c of STORICO) {
        if (new Date(c.valido_dal).getTime() <= ms) scelto = c.fuso
        else break
    }
    return scelto
}

export function fusoCorrente(): string {
    return fusoAl(Date.now())
}

function ordina(righe: CambioFuso[]): CambioFuso[] {
    return [...righe]
        .filter(r => r && r.fuso && r.valido_dal && fusoValido(r.fuso))
        .sort((a, b) => new Date(a.valido_dal).getTime() - new Date(b.valido_dal).getTime())
}

export function fusoValido(fuso: string): boolean {
    try {
        new Intl.DateTimeFormat('en-US', { timeZone: fuso })
        return true
    } catch {
        return false
    }
}

export async function ricaricaFusi(): Promise<void> {
    try {
        const { data, error } = await supabase
            .from('fuso_orario_azienda')
            .select('id, fuso, valido_dal, creato_da')
            .order('valido_dal', { ascending: true })
        if (!error && Array.isArray(data)) STORICO = ordina(data as CambioFuso[])
        ASCOLTATORI.forEach(f => f())
    } catch {
        // resta lo storico di prima (o Europe/Rome)
    }
}

/** Si risolve quando lo storico e' stato letto (o la lettura e' fallita). */
export const fusoOrarioPronto: Promise<void> = ricaricaFusi()

/** Elenco dei fusi del browser, per il menu di Centralina Pro. */
export function elencoFusi(): string[] {
    try {
        const f = (Intl as unknown as { supportedValuesOf?: (k: string) => string[] }).supportedValuesOf?.('timeZone')
        if (Array.isArray(f) && f.length) return f.includes(FUSO_PREDEFINITO) ? f : [FUSO_PREDEFINITO, ...f]
    } catch { /* sotto */ }
    return [FUSO_PREDEFINITO, 'Europe/London', 'Europe/Paris', 'Europe/Madrid', 'Europe/Berlin', 'Asia/Dubai', 'America/New_York', 'UTC']
}

/** Data YYYY-MM-DD di un istante nel fuso in vigore in quell'istante. */
export function dataNelFuso(d: Date | string | number = new Date()): string {
    return new Date(d).toLocaleDateString('en-CA', { timeZone: fusoAl(d) })
}

/**
 * "08:00" + "2026-12-19" -> ISO UTC dell'istante in cui nel fuso dell'azienda
 * sono le 08:00 di quel giorno (gestisce ora legale/solare).
 */
export function oraNelFusoToISO(hhmm: string, dataISO: string): string | null {
    if (!/^\d{1,2}:\d{2}$/.test(hhmm)) return null
    if (!/^\d{4}-\d{2}-\d{2}$/.test(dataISO)) return null
    const [h, m] = hhmm.split(':').map(Number)
    if (h > 23 || m > 59) return null
    const [year, month, day] = dataISO.split('-').map(Number)
    const utcGuess = new Date(Date.UTC(year, month - 1, day, h, m, 0))
    const offset = (istante: Date, fuso: string) => {
        const parts = Object.fromEntries(new Intl.DateTimeFormat('en-US', {
            timeZone: fuso,
            year: 'numeric', month: '2-digit', day: '2-digit',
            hour: '2-digit', minute: '2-digit', second: '2-digit',
            hour12: false,
        }).formatToParts(istante).map(p => [p.type, p.value]))
        const ora = parts.hour === '24' ? 0 : parseInt(parts.hour, 10)
        const comeUTC = Date.UTC(parseInt(parts.year, 10), parseInt(parts.month, 10) - 1, parseInt(parts.day, 10),
            ora, parseInt(parts.minute, 10), parseInt(parts.second, 10))
        return comeUTC - istante.getTime()
    }
    const fuso = fusoAl(utcGuess)
    let risultato = new Date(utcGuess.getTime() - offset(utcGuess, fuso))
    // Seconda passata: il fuso (o l'offset) dell'istante vero puo' differire.
    const fuso2 = fusoAl(risultato)
    risultato = new Date(utcGuess.getTime() - offset(risultato, fuso2))
    return risultato.toISOString()
}

export async function aggiungiCambioFuso(fuso: string, validoDal: Date): Promise<string | null> {
    if (!fusoValido(fuso)) return 'Fuso orario non valido'
    const { error } = await supabase.from('fuso_orario_azienda').insert({ fuso, valido_dal: validoDal.toISOString() })
    if (error) return error.message
    await ricaricaFusi()
    return null
}

export async function eliminaCambioFuso(id: string): Promise<string | null> {
    const { error } = await supabase.from('fuso_orario_azienda').delete().eq('id', id)
    if (error) return error.message
    await ricaricaFusi()
    return null
}

/**
 * Ridisegna il componente quando lo storico dei fusi e' stato letto o cambia,
 * cosi' orari e giorni non restano calcolati su Europe/Rome per sbaglio.
 */
export function useFusoOrario(): string {
    const [fuso, setFuso] = useState<string>(fusoCorrente())
    useEffect(() => {
        let vivo = true
        const aggiorna = () => { if (vivo) setFuso(fusoCorrente() + '|' + STORICO.length) }
        fusoOrarioPronto.then(aggiorna)
        ASCOLTATORI.add(aggiorna)
        return () => { vivo = false; ASCOLTATORI.delete(aggiorna) }
    }, [])
    return fuso.split('|')[0]
}
