/**
 * 21/12/2026 (direzione, video 21/12 21:07): "si e' dimenticato di mettere
 * l'uscita, ogni volta devo modificarlo". Ogni 5 minuti: agli operatori con
 * orario e promemoria attivo (scheda operatore > Orario di lavoro) che non
 * hanno timbrato l'entrata all'inizio dell'orario, o l'uscita alla fine,
 * (+ ritardo di Centralina Pro > Timbratura in sede) parte un WhatsApp.
 *
 * Chi mandare lo decide il database (promemoria_timbratura_prendi): uno per
 * giorno e tipo, anche se il cron gira due volte. Testo in Messaggi di
 * Sistema Pro: pro_promemoria_timbratura_entrata / _uscita ({nome}, {ora}).
 */
import { schedule } from '@netlify/functions'
import { createClient } from '@supabase/supabase-js'
import { conSystemControl } from './utils/systemControl'

const SUPABASE_URL = process.env.VITE_SUPABASE_URL || process.env.SUPABASE_URL || ''
const SUPABASE_SERVICE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY || ''
const BASE_URL = process.env.URL || 'https://platform.dr7ai.com'

interface DaInviare { r_operatore: string; r_nome: string; r_telefono: string; r_tipo: 'entrata' | 'uscita'; r_ora: string }

const giro = async () => {
    if (!SUPABASE_URL || !SUPABASE_SERVICE_KEY) {
        return { statusCode: 500, body: JSON.stringify({ error: 'Supabase non configurato' }) }
    }
    const sb = createClient(SUPABASE_URL, SUPABASE_SERVICE_KEY, { auth: { autoRefreshToken: false, persistSession: false } })

    const { data: testi } = await sb
        .from('system_messages')
        .select('message_key, message_body, is_enabled')
        .in('message_key', ['pro_promemoria_timbratura_entrata', 'pro_promemoria_timbratura_uscita'])
    const testo = new Map<string, string>()
    for (const t of (testi || []) as { message_key: string; message_body: string; is_enabled: boolean | null }[]) {
        if (t.is_enabled !== false && t.message_body) testo.set(t.message_key, t.message_body)
    }
    if (testo.size === 0) return { statusCode: 200, body: JSON.stringify({ inviati: 0, motivo: 'testi spenti o assenti' }) }

    const { data, error } = await sb.rpc('promemoria_timbratura_prendi')
    if (error) {
        // Migrazione non ancora eseguita: niente da fare.
        return { statusCode: 200, body: JSON.stringify({ inviati: 0, motivo: error.message }) }
    }
    let inviati = 0
    for (const r of (data || []) as DaInviare[]) {
        const corpo = testo.get(`pro_promemoria_timbratura_${r.r_tipo}`)
        let esito = 'testo_spento'
        if (corpo) {
            const nome = String(r.r_nome || '').trim().split(/\s+/)[0] || ''
            const messaggio = corpo.split('{nome}').join(nome).split('{ora}').join(r.r_ora || '')
            try {
                const res = await fetch(`${BASE_URL}/.netlify/functions/send-whatsapp-notification`, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ customPhone: r.r_telefono, customMessage: messaggio, skipHeader: true, type: 'Promemoria Timbratura' }),
                })
                esito = res.ok ? 'inviato' : `errore_${res.status}`
                if (res.ok) inviati++
            } catch (e) {
                esito = 'errore_rete'
                console.warn('[promemoria-timbratura-cron] invio fallito:', e)
            }
        }
        await sb.from('promemoria_timbratura_inviati')
            .update({ esito })
            .eq('operatore_id', r.r_operatore)
            .eq('tipo', r.r_tipo)
            .gte('inviato_il', new Date(Date.now() - 10 * 60_000).toISOString())
    }
    return { statusCode: 200, body: JSON.stringify({ inviati }) }
}

export const handler = schedule('*/5 * * * *', conSystemControl('promemoria-timbratura-cron', giro, { cron: true }))
