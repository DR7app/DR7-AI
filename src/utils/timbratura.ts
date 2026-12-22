import { supabase } from '../supabaseClient'

/**
 * 17/12/2026 (direzione): gli operatori timbrano con un pulsante, l'ora la
 * mette il server. Le stesse regole di sequenza stanno nella funzione SQL
 * `timbra` (migrazione 20261217_timbratura_pulsanti.sql): qui servono solo ad
 * accendere i pulsanti giusti.
 */
/**
 * Chi puo' correggere gli orari a mano: solo questi account, non i tag di ruolo
 * (role:direzione lo avevano anche altri). Stesso elenco di
 * public.dr7_corregge_orari() nel database, che e' il controllo vero.
 */
const CORREGGONO_ORARI = new Set(['valerio@dr7.app', 'ilenia@dr7.app', 'ophe@dr7.app'])
export function puoCorreggereOrari(email: string | null | undefined): boolean {
    return CORREGGONO_ORARI.has((email || '').trim().toLowerCase())
}

export type TipoTimbratura = 'entrata' | 'pausa_inizio' | 'pausa_fine' | 'uscita'

export type StatoTimbratura = 'fuori' | 'lavoro' | 'pausa' | 'uscito'

export const ETICHETTA_TIMBRATURA: Record<TipoTimbratura, string> = {
    entrata: 'Entrata',
    pausa_inizio: 'Inizio pausa',
    pausa_fine: 'Fine pausa',
    uscita: 'Uscita',
}

/**
 * Stato dall'ULTIMA timbratura (tipi in ordine di orario). 19/12/2026: dopo
 * l'uscita si puo' rientrare (straordinario), come in timbra() nel database.
 */
export function statoTimbratura(tipi: string[]): StatoTimbratura {
    const ultimo = tipi[tipi.length - 1]
    if (!ultimo) return 'fuori'
    if (ultimo === 'uscita') return 'uscito'
    if (ultimo === 'pausa_inizio') return 'pausa'
    return 'lavoro'
}

export function timbraturePossibili(stato: StatoTimbratura): TipoTimbratura[] {
    if (stato === 'fuori' || stato === 'uscito') return ['entrata']
    if (stato === 'lavoro') return ['pausa_inizio', 'uscita']
    return ['pausa_fine']
}

/**
 * 19/12/2026 (direzione): piu' turni nello stesso giorno. Un'uscita seguita da
 * una nuova entrata diventa una pausa (inizio = uscita, fine = nuova entrata):
 * il tempo tra i turni non si conta, e tutti i calcoli che usano prima
 * entrata, ultima uscita e pause restano validi senza cambiarli.
 * Le timbrature: di UN operatore, di UN giorno, in ordine di orario.
 * Con un turno solo restituisce le stesse timbrature.
 */
export function unisciTurni<T extends { tipo: string }>(ordinate: T[]): T[] {
    const out = ordinate.map(e => ({ ...e }))
    let entrataVista = false
    let uscitaAperta = -1
    out.forEach((e, i) => {
        if (e.tipo === 'entrata') {
            if (entrataVista && uscitaAperta >= 0) {
                out[uscitaAperta].tipo = 'pausa_inizio'
                e.tipo = 'pausa_fine'
            }
            entrataVista = true
            uscitaAperta = -1
        } else if (e.tipo === 'uscita') {
            uscitaAperta = i
        }
    })
    return out
}

/** Come unisciTurni, per timbrature di piu' operatori e giorni (ordine di orario). */
export function unisciTurniPerGiorno<T extends { tipo: string; operatore_id: string; data: string }>(ordinate: T[]): T[] {
    const gruppi = new Map<string, number[]>()
    ordinate.forEach((e, i) => {
        const k = `${e.operatore_id}|${e.data}`
        const g = gruppi.get(k)
        if (g) g.push(i); else gruppi.set(k, [i])
    })
    const out = ordinate.slice()
    gruppi.forEach(indici => {
        const uniti = unisciTurni(indici.map(i => ordinate[i]))
        indici.forEach((i, j) => { out[i] = uniti[j] })
    })
    return out
}

/**
 * Timbra adesso. Ritorna l'istante registrato dal server.
 * Se la migrazione non e' ancora stata eseguita (funzione assente) si inserisce
 * la riga SENZA orario: il database ci mette il suo now(), mai il telefono.
 */
export async function timbra(tipo: TipoTimbratura, operatoreId: string): Promise<string> {
    // 18/12/2026: se la direzione ha acceso "Timbratura in sede" si manda anche
    // la posizione; il controllo (WiFi e/o GPS) lo fa il database in timbra().
    const regole = await leggiRegoleTimbratura()
    const parametri: Record<string, unknown> = { p_tipo: tipo }
    if (regole) {
        const posizione = regole.modo === 'spento' || regole.modo === 'wifi' ? null : await posizioneAttuale()
        parametri.p_lat = posizione?.lat ?? null
        parametri.p_lng = posizione?.lng ?? null
        parametri.p_precisione = posizione?.precisione ?? null
    }
    const { data, error } = await supabase.rpc('timbra', parametri)
    if (!error) return String(data)
    // 21/12/2026: timbratura rifiutata fuori sede -> si registra (rete letta dal
    // server) cosi' la direzione la vede in Centralina e puo' autorizzare la rete.
    if (/solo in sede/i.test(error.message || '')) {
        // 22/12/2026: anche il tipo, cosi' la direzione puo' approvarla (migrazione 20261222_timbratura_approva).
        const base = { p_lat: parametri.p_lat ?? null, p_lng: parametri.p_lng ?? null, p_precisione: parametri.p_precisione ?? null }
        void supabase.rpc('timbratura_segnala_rifiuto', { ...base, p_tipo: tipo }).then(({ error: e }) => {
            if (e && (e.code === 'PGRST202' || e.code === '42883')) void supabase.rpc('timbratura_segnala_rifiuto', base)
        }, () => undefined)
    }
    if (error.code !== 'PGRST202' && error.code !== '42883') throw new Error(error.message)
    const { data: riga, error: errIns } = await supabase
        .from('timesheet_entries')
        .insert({ operatore_id: operatoreId, tipo })
        .select('timestamp')
        .single()
    if (errIns) throw new Error(errIns.message)
    return riga.timestamp as string
}

/**
 * 18/12/2026 (direzione): si timbra solo in sede. Regole in Centralina Pro >
 * Timbratura in sede, tabella timbratura_regole (migrazione
 * 20261218_timbratura_sede.sql). Il controllo vero e' nel database.
 */
export type ModoTimbraturaSede = 'spento' | 'wifi' | 'gps' | 'wifi_o_gps' | 'wifi_e_gps'

export const ETICHETTA_MODO_SEDE: Record<ModoTimbraturaSede, string> = {
    spento: 'Spento: si timbra da ovunque',
    wifi: 'Solo WiFi della sede',
    gps: 'Solo posizione GPS',
    wifi_o_gps: 'WiFi oppure GPS (basta uno dei due)',
    wifi_e_gps: 'WiFi e GPS insieme',
}

export interface ReteTimbratura { rete: string; nome?: string; aggiunta_il?: string }

export interface RegoleTimbratura {
    modo: ModoTimbraturaSede
    reti: ReteTimbratura[]
    sede_lat: number | null
    sede_lng: number | null
    raggio_m: number
}

/** null = migrazione non ancora eseguita: si timbra come prima. */
export async function leggiRegoleTimbratura(): Promise<RegoleTimbratura | null> {
    const { data, error } = await supabase
        .from('timbratura_regole')
        .select('modo, reti, sede_lat, sede_lng, raggio_m')
        .eq('id', 'main')
        .maybeSingle()
    if (error || !data) return null
    return {
        modo: (data.modo as ModoTimbraturaSede) || 'spento',
        reti: Array.isArray(data.reti) ? (data.reti as ReteTimbratura[]) : [],
        sede_lat: data.sede_lat ?? null,
        sede_lng: data.sede_lng ?? null,
        raggio_m: Number(data.raggio_m) || 10,
    }
}

export interface Posizione { lat: number; lng: number; precisione: number }

/** Posizione GPS fresca (mai quella in cache). null se negata o non disponibile. */
export function posizioneAttuale(timeoutMs = 15000): Promise<Posizione | null> {
    return new Promise(resolve => {
        if (typeof navigator === 'undefined' || !navigator.geolocation) { resolve(null); return }
        navigator.geolocation.getCurrentPosition(
            p => resolve({ lat: p.coords.latitude, lng: p.coords.longitude, precisione: p.coords.accuracy }),
            () => resolve(null),
            { enableHighAccuracy: true, timeout: timeoutMs, maximumAge: 0 },
        )
    })
}
