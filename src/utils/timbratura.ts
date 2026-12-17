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

/** Si contano le timbrature, non si guarda l'ora: l'orologio del telefono non conta. */
export function statoTimbratura(tipi: string[]): StatoTimbratura {
    const n = (t: TipoTimbratura) => tipi.filter(x => x === t).length
    if (n('uscita') > 0) return 'uscito'
    if (n('entrata') === 0) return 'fuori'
    return n('pausa_inizio') > n('pausa_fine') ? 'pausa' : 'lavoro'
}

export function timbraturePossibili(stato: StatoTimbratura): TipoTimbratura[] {
    if (stato === 'fuori') return ['entrata']
    if (stato === 'lavoro') return ['pausa_inizio', 'uscita']
    if (stato === 'pausa') return ['pausa_fine']
    return []
}

/**
 * Timbra adesso. Ritorna l'istante registrato dal server.
 * Se la migrazione non e' ancora stata eseguita (funzione assente) si inserisce
 * la riga SENZA orario: il database ci mette il suo now(), mai il telefono.
 */
export async function timbra(tipo: TipoTimbratura, operatoreId: string): Promise<string> {
    const { data, error } = await supabase.rpc('timbra', { p_tipo: tipo })
    if (!error) return String(data)
    if (error.code !== 'PGRST202' && error.code !== '42883') throw new Error(error.message)
    const { data: riga, error: errIns } = await supabase
        .from('timesheet_entries')
        .insert({ operatore_id: operatoreId, tipo })
        .select('timestamp')
        .single()
    if (errIns) throw new Error(errIns.message)
    return riga.timestamp as string
}
