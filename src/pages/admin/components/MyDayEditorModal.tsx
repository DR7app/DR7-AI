import { useEffect, useRef, useState } from 'react'
import { ScheletroTesto } from '../../../components/Scheletro'
import toast from 'react-hot-toast'
import { supabase } from '../../../supabaseClient'
import Button from './Button'
import {
    fetchPauseConfigOperatore,
    pausaObbligatoriaDelGiorno,
    combinaPauseGiorno,
    PAUSA_NON_CONFIGURATA,
    type PausaObbligatoria,
} from '../../../utils/pauseObbligatorie'
import { useAdminRole } from '../../../hooks/useAdminRole'
import {
    ETICHETTA_TIMBRATURA,
    puoCorreggereOrari,
    statoTimbratura,
    timbra,
    timbraturePossibili,
    unisciTurni,
    type TipoTimbratura,
} from '../../../utils/timbratura'
import { fusoAl, useFusoOrario } from '../../../utils/fusoOrario'

// 19/12/2026: il fuso viene da Centralina Pro > Fuso orario (default Europe/Rome).

interface Operatore {
    id: string
    nome: string
    cognome: string | null
}

interface BreakSlot { pausa_inizio?: string; pausa_fine?: string }

function hhmmToMinutes(hhmm: string): number | null {
    if (!/^\d{2}:\d{2}$/.test(hhmm)) return null
    const [h, m] = hhmm.split(':').map(Number)
    return h * 60 + m
}

// 2026-05-22: auto-format text input into HH:MM mentre l'utente digita.
// Accetta cifre + ":". Inserisce automaticamente ":" dopo 2 cifre.
// Esempi: "1030" -> "10:30", "1" -> "1", "10" -> "10", "10:" -> "10:".
// Permette stringa vuota per cancellare. Non valida il range — la
// validazione 0-23/0-59 e' lasciata al consumer (gia' fatto da hhmmToMinutes).
function formatHHMM(raw: string): string {
    const digits = raw.replace(/[^0-9]/g, '').slice(0, 4)
    if (digits.length === 0) return ''
    if (digits.length <= 2) return digits
    return digits.slice(0, 2) + ':' + digits.slice(2)
}

function fmtDuration(totalMin: number): string {
    if (totalMin <= 0) return '0h 00m'
    const h = Math.floor(totalMin / 60)
    const m = totalMin % 60
    return `${h}h ${String(m).padStart(2, '0')}m`
}

function toRomeDate(d: Date = new Date()): string {
    return d.toLocaleDateString('en-CA', { timeZone: fusoAl(d) })
}

function isoToHHMM(iso: string): string {
    return new Date(iso).toLocaleTimeString('it-IT', { timeZone: fusoAl(iso), hour: '2-digit', minute: '2-digit' })
}

function hhmmToISO(hhmm: string, dateStr: string): string | null {
    if (!/^\d{2}:\d{2}$/.test(hhmm)) return null
    if (!/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) return null
    const [h, m] = hhmm.split(':').map(Number)
    const [year, month, day] = dateStr.split('-').map(Number)
    // Costruisco un istante UTC assumendo che hhmm sia gia' UTC; poi calcolo
    // l'offset tra Europe/Rome e UTC per quell'istante e correggo.
    // Esempio: 08:00 Rome (CEST=UTC+2) -> ISO 06:00 UTC.
    const utcGuess = new Date(Date.UTC(year, month - 1, day, h, m, 0))
    const fmt = new Intl.DateTimeFormat('en-US', {
        timeZone: fusoAl(utcGuess),
        year: 'numeric', month: '2-digit', day: '2-digit',
        hour: '2-digit', minute: '2-digit', second: '2-digit',
        hour12: false,
    })
    const parts = Object.fromEntries(fmt.formatToParts(utcGuess).map(p => [p.type, p.value]))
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

/**
 * Modal "I miei orari" — l'operatore connesso timbra la giornata di oggi.
 * 17/12/2026 (direzione): 4 pulsanti (Entrata, Inizio pausa, Fine pausa,
 * Uscita) e l'ora la mette il server. I campi HH:MM restano solo alla
 * direzione ("Correggi a mano"); la stessa regola e' nel database.
 * Auto-detect dell'operatore via user_id; se non e' registrato come operatore,
 * mostra un messaggio di guida.
 */
export default function MyDayEditorModal({ data, onClose, onSaved }: {
    data?: string  // YYYY-MM-DD; default oggi
    onClose: () => void
    onSaved?: () => void
}) {
    // 19/12/2026: ridisegna quando arriva il fuso di Centralina Pro.
    useFusoOrario()
    const dataRef = data || toRomeDate()
    const [me, setMe] = useState<Operatore | null>(null)
    const [unregistered, setUnregistered] = useState(false)
    const [authEmail, setAuthEmail] = useState<string>('')
    const [regNome, setRegNome] = useState('')
    const [regCognome, setRegCognome] = useState('')
    const [registering, setRegistering] = useState(false)
    const [reloadKey, setReloadKey] = useState(0)
    const [entrata, setEntrata] = useState('')
    const [uscita, setUscita] = useState('')
    const [pause, setPause] = useState<BreakSlot[]>([{}])
    const [note, setNote] = useState('')
    const [loading, setLoading] = useState(true)
    const [saving, setSaving] = useState(false)
    const submitLockRef = useRef(false)
    const { adminEmail } = useAdminRole()
    const puoCorreggere = puoCorreggereOrari(adminEmail)
    const [aMano, setAMano] = useState(false)
    const modificaAMano = puoCorreggere && aMano
    const [timbrature, setTimbrature] = useState<{ id: string; tipo: string; timestamp: string }[]>([])
    const [timbrando, setTimbrando] = useState<TipoTimbratura | null>(null)
    const [confermaUscita, setConfermaUscita] = useState(false)
    const stato = statoTimbratura(timbrature.map(t => t.tipo))
    const possibili = timbraturePossibili(stato)
    // 2026-08-02 (#32): pausa obbligatoria da contratto. Prima questo modale —
    // che e' quello che gli operatori aprono ogni giorno da "I miei orari" —
    // non leggeva affatto pause_config: i campi pausa restavano vuoti e
    // sembrava che la pausa automatica non venisse mai messa.
    const [pausaObbl, setPausaObbl] = useState<PausaObbligatoria>(PAUSA_NON_CONFIGURATA)

    // Calcolo live di pausa totale + lavoro netto/lordo (in minuti)
    const livePausaTimbrataMin = pause.reduce((sum, p) => {
        const a = hhmmToMinutes(p.pausa_inizio || '')
        const b = hhmmToMinutes(p.pausa_fine || '')
        if (a == null || b == null || b <= a) return sum
        return sum + (b - a)
    }, 0)
    // 2026-08-04 (#32, modello PER-FASCIA): combino le pause a mano (HH:MM) con
    // le fasce di contratto. La fascia sovrapposta da una pausa a mano viene
    // sostituita; le altre fasce del contratto RESTANO. Cosi' l'operatore vede
    // sia la sua pausa SIA quelle del contratto. Il netto coincide con
    // Rilevazione Orari e le buste paga.
    const liveManualiISO = pause
        .map(p => {
            const inizio = hhmmToISO(p.pausa_inizio || '', dataRef)
            const fine = hhmmToISO(p.pausa_fine || '', dataRef)
            return inizio && fine ? { inizio, fine } : null
        })
        .filter((x): x is { inizio: string; fine: string } => x !== null)
    const liveCombo = combinaPauseGiorno(dataRef, liveManualiISO, pausaObbl, hhmmToISO(uscita, dataRef))
    const livePausaMin = liveCombo.mostrateMin
    const livePausaScalataMin = liveCombo.scalateMin
    const liveEntrataMin = hhmmToMinutes(entrata)
    const liveUscitaMin = hhmmToMinutes(uscita)
    const liveLordoMin = liveEntrataMin != null && liveUscitaMin != null && liveUscitaMin > liveEntrataMin
        ? liveUscitaMin - liveEntrataMin
        : 0
    const liveNettoMin = Math.max(0, liveLordoMin - livePausaScalataMin)

    useEffect(() => {
        let cancelled = false
        ;(async () => {
            const { data: { user } } = await supabase.auth.getUser()
            if (!user) { setLoading(false); setUnregistered(true); return }
            setAuthEmail(user.email || '')

            // 1) cerca per user_id
            let { data: opRow } = await supabase
                .from('operatori_persone')
                .select('id, nome, cognome, user_id')
                .eq('user_id', user.id)
                .maybeSingle()

            // 2) fallback per email (riga creata senza link al login Supabase)
            if (!opRow && user.email) {
                const { data: byEmail } = await supabase
                    .from('operatori_persone')
                    .select('id, nome, cognome, user_id')
                    .ilike('email', user.email)
                    .maybeSingle()
                if (byEmail) {
                    opRow = byEmail
                    if (!byEmail.user_id) {
                        await supabase.from('operatori_persone')
                            .update({ user_id: user.id })
                            .eq('id', byEmail.id)
                    }
                }
            }

            // 3) niente match: auto-creo la riga operatore con email + nome
            //    di default (admins se accessibile, altrimenti email-local).
            if (!opRow && user.email) {
                let fullName = ''
                try {
                    const { data: adminRow } = await supabase
                        .from('admins')
                        .select('nome')
                        .ilike('email', user.email)
                        .maybeSingle()
                    fullName = (adminRow?.nome || '').trim()
                } catch { /* admins RLS-blocked: ignoro */ }

                const local = user.email.split('@')[0]
                const fallback = local.charAt(0).toUpperCase() + local.slice(1).toLowerCase()
                const [nome, ...rest] = (fullName || fallback).split(/\s+/)
                const cognome = rest.join(' ') || null

                const { data: created, error: insErr } = await supabase
                    .from('operatori_persone')
                    .insert({
                        nome: nome || fallback,
                        cognome,
                        email: user.email.toLowerCase(),
                        user_id: user.id,
                        ore_target_giornaliere: 8,
                        attivo: true,
                    })
                    .select('id, nome, cognome, user_id')
                    .single()
                if (insErr) {
                    toast.error('Errore creazione profilo: ' + insErr.message)
                    setLoading(false)
                    setUnregistered(true)
                    setRegNome(fallback)
                    return
                }
                opRow = created
            }

            if (!opRow) {
                setLoading(false)
                setUnregistered(true)
                return
            }
            setMe(opRow as Operatore)

            const { data: entries, error: entriesErr } = await supabase
                .from('timesheet_entries')
                .select('id, tipo, timestamp')
                .eq('operatore_id', opRow.id)
                .eq('data', dataRef)
                .order('timestamp', { ascending: true })
            if (cancelled) return
            if (entriesErr) toast.error('Timbrature di oggi non lette: ' + entriesErr.message)
            const list = (entries || []) as { id: string; tipo: string; timestamp: string }[]
            setTimbrature(list)

            // 19/12/2026: per la correzione a mano, il tempo tra due turni e' una pausa.
            const unite = unisciTurni(list)
            const e = unite.find(x => x.tipo === 'entrata')
            if (e) setEntrata(isoToHHMM(e.timestamp))
            const u = [...unite].reverse().find(x => x.tipo === 'uscita')
            if (u) setUscita(isoToHHMM(u.timestamp))
            const pi = unite.filter(x => x.tipo === 'pausa_inizio')
            const pf = unite.filter(x => x.tipo === 'pausa_fine')
            const slots: BreakSlot[] = []
            for (let i = 0; i < Math.max(pi.length, pf.length); i++) {
                slots.push({
                    pausa_inizio: pi[i] ? isoToHHMM(pi[i].timestamp) : '',
                    pausa_fine: pf[i] ? isoToHHMM(pf[i].timestamp) : '',
                })
            }

            // 2026-08-02 (#32): pausa obbligatoria del contratto per QUESTO
            // giorno (rispetta i giorni della settimana configurati). Se la
            // giornata non ha ancora nessuna pausa timbrata, le fasce fisse
            // vengono pre-inserite: l'operatore se le ritrova gia' pronte
            // ogni giorno invece di doverle riscrivere a mano.
            // Le pause PAGATE non si pre-riempiono: salvate diventerebbero
            // pause vere e verrebbero scalate dalle ore.
            const pausa = pausaObbligatoriaDelGiorno(
                await fetchPauseConfigOperatore(opRow.id),
                dataRef,
            )
            if (!cancelled) setPausaObbl(pausa)
            if (slots.length === 0 && !pausa.pagata && pausa.fasce.length > 0) {
                for (const f of pausa.fasce) slots.push({ pausa_inizio: f.da, pausa_fine: f.a })
            }

            if (slots.length === 0) slots.push({ pausa_inizio: '', pausa_fine: '' })
            setPause(slots)

            const { data: noteRow } = await supabase
                .from('timesheet_day_notes')
                .select('nota')
                .eq('operatore_id', opRow.id)
                .eq('data', dataRef)
                .maybeSingle()
            if (noteRow?.nota) setNote(noteRow.nota)

            setLoading(false)
        })()
        return () => { cancelled = true }
    }, [dataRef, reloadKey])

    async function handleRegister() {
        if (!regNome.trim()) { toast.error('Inserisci il tuo nome'); return }
        setRegistering(true)
        try {
            const { data: { user } } = await supabase.auth.getUser()
            if (!user) throw new Error('Non sei autenticato')
            const { error } = await supabase.from('operatori_persone').insert({
                nome: regNome.trim(),
                cognome: regCognome.trim() || null,
                email: (user.email || '').toLowerCase(),
                user_id: user.id,
                ore_target_giornaliere: 8,
                attivo: true,
            })
            if (error) throw error
            toast.success('Profilo creato')
            setUnregistered(false)
            setReloadKey(k => k + 1)
            setLoading(true)
        } catch (err) {
            toast.error('Errore: ' + (err instanceof Error ? err.message : String(err)))
        } finally {
            setRegistering(false)
        }
    }

    async function handleTimbra(tipo: TipoTimbratura) {
        if (!me || submitLockRef.current) return
        // L'uscita chiude la giornata: un tocco per sbaglio la corregge solo la direzione.
        if (tipo === 'uscita' && !confermaUscita) { setConfermaUscita(true); return }
        submitLockRef.current = true
        setTimbrando(tipo)
        try {
            const ora = await timbra(tipo, me.id)
            toast.success(`${ETICHETTA_TIMBRATURA[tipo]} timbrata alle ${isoToHHMM(ora)}`)
            try { window.dispatchEvent(new CustomEvent('timesheet:saved')) } catch { /* noop */ }
            onSaved?.()
        } catch (err) {
            toast.error('Timbratura non registrata: ' + (err instanceof Error ? err.message : String(err)))
        } finally {
            submitLockRef.current = false
            setTimbrando(null)
            setConfermaUscita(false)
            // Si rilegge sempre: i pulsanti seguono quello che c'e' nel database.
            setReloadKey(k => k + 1)
        }
    }

    async function salvaNota(operatoreId: string) {
        const { error } = note.trim()
            ? await supabase.from('timesheet_day_notes')
                .upsert({ operatore_id: operatoreId, data: dataRef, nota: note.trim() }, { onConflict: 'operatore_id,data' })
            : await supabase.from('timesheet_day_notes')
                .delete()
                .eq('operatore_id', operatoreId)
                .eq('data', dataRef)
        return error
    }

    async function handleSalvaNota() {
        if (!me || submitLockRef.current) return
        submitLockRef.current = true
        setSaving(true)
        try {
            const error = await salvaNota(me.id)
            if (error) toast.error('Nota non salvata: ' + error.message)
            else toast.success('Nota salvata')
        } finally {
            submitLockRef.current = false
            setSaving(false)
        }
    }

    async function handleSave() {
        if (!me) return
        if (!modificaAMano) return
        if (submitLockRef.current) return
        submitLockRef.current = true
        setSaving(true)
        try {
            const { error: delErr } = await supabase
                .from('timesheet_entries')
                .delete()
                .eq('operatore_id', me.id)
                .eq('data', dataRef)
            if (delErr) throw delErr

            const inserts: { operatore_id: string; tipo: string; timestamp: string }[] = []
            if (entrata) {
                const ts = hhmmToISO(entrata, dataRef)
                if (ts) inserts.push({ operatore_id: me.id, tipo: 'entrata', timestamp: ts })
            }
            // 2026-10-14: le fasce del contratto sono pre-inserite tutte; quelle
            // che iniziano dopo l'uscita non si salvano (uscito alle 18:00,
            // le pause delle 18:30 e 19:30 finivano scalate dalle ore).
            const uscitaMin = uscita ? hhmmToMinutes(uscita) : null
            for (const p of pause) {
                if (uscitaMin != null && p.pausa_inizio) {
                    const inizioMin = hhmmToMinutes(p.pausa_inizio)
                    if (inizioMin != null && inizioMin >= uscitaMin) continue
                }
                if (p.pausa_inizio) {
                    const ts = hhmmToISO(p.pausa_inizio, dataRef)
                    if (ts) inserts.push({ operatore_id: me.id, tipo: 'pausa_inizio', timestamp: ts })
                }
                if (p.pausa_fine) {
                    const ts = hhmmToISO(p.pausa_fine, dataRef)
                    if (ts) inserts.push({ operatore_id: me.id, tipo: 'pausa_fine', timestamp: ts })
                }
            }
            if (uscita) {
                const ts = hhmmToISO(uscita, dataRef)
                if (ts) inserts.push({ operatore_id: me.id, tipo: 'uscita', timestamp: ts })
            }
            if (inserts.length > 0) {
                const { error: insErr } = await supabase.from('timesheet_entries').insert(inserts)
                if (insErr) throw insErr
            }

            await salvaNota(me.id)

            toast.success('Orari salvati')
            // Notifica i report aperti (es. Operatori dashboard) di ricaricarsi
            try { window.dispatchEvent(new CustomEvent('timesheet:saved')) } catch { /* noop */ }
            onSaved?.()
            onClose()
        } catch (err) {
            toast.error('Errore: ' + (err instanceof Error ? err.message : String(err)))
        } finally {
            submitLockRef.current = false
            setSaving(false)
        }
    }

    return (
        <div className="fixed inset-0 z-[200] flex items-end sm:items-center justify-center bg-black/70 p-0 sm:p-4" onClick={onClose}>
            {/* Bottom-sheet on mobile, centered card on sm+. Body scrolls
                independently so the footer (Chiudi/Salva) stays pinned and
                always reachable on iOS — same pattern as
                LimitationOverrideModal. */}
            <div
                className="bg-theme-bg-secondary w-full sm:max-w-lg rounded-t-2xl sm:rounded-lg border border-theme-border flex flex-col max-h-full sm:max-h-[90vh] overflow-hidden"
                onClick={e => e.stopPropagation()}
            >
            <div className="flex-1 min-h-0 overflow-y-auto overscroll-contain px-5 sm:px-6 pt-5 sm:pt-6 pb-3">
                <div className="flex items-center justify-between mb-1">
                    <h3 className="text-xl font-semibold text-theme-text-primary">I miei orari</h3>
                    <button onClick={onClose} className="text-theme-text-muted text-2xl leading-none hover:text-theme-text-primary min-w-[44px] min-h-[44px] -mr-2">×</button>
                </div>
                <p className="text-xs text-theme-text-muted mb-4">
                    {new Date(dataRef).toLocaleDateString('it-IT', { timeZone: fusoAl(dataRef), weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })}
                </p>

                {loading && <ScheletroTesto righe={3} />}

                {!loading && unregistered && (
                    <div className="space-y-3">
                        <div className="bg-amber-100 dark:bg-amber-900/30 border border-amber-300 dark:border-amber-800 rounded p-3 text-xs text-amber-900 dark:text-amber-100">
                            Prima volta qui: crea il tuo profilo per poter registrare i tuoi orari.
                        </div>
                        <div className="space-y-2">
                            <label className="block">
                                <span className="text-xs text-theme-text-secondary">Nome *</span>
                                <input value={regNome} onChange={e => setRegNome(e.target.value)}
                                    className="mt-1 w-full bg-theme-bg-tertiary border border-theme-border rounded px-3 py-2 text-theme-text-primary" />
                            </label>
                            <label className="block">
                                <span className="text-xs text-theme-text-secondary">Cognome</span>
                                <input value={regCognome} onChange={e => setRegCognome(e.target.value)}
                                    className="mt-1 w-full bg-theme-bg-tertiary border border-theme-border rounded px-3 py-2 text-theme-text-primary" />
                            </label>
                            <p className="text-xs text-theme-text-muted">Email login: <span className="font-mono">{authEmail || '—'}</span></p>
                        </div>
                        <Button onClick={handleRegister} disabled={registering}>
                            {registering ? 'Creazione…' : 'Crea il mio profilo'}
                        </Button>
                    </div>
                )}

                {!loading && me && (
                    <>
                        <p className="text-sm text-theme-text-secondary mb-4">{me.nome} {me.cognome || ''}</p>
                        <div className="space-y-4">
                            {!modificaAMano && (
                                <>
                                    <div className="grid grid-cols-2 gap-3">
                                        {/* Sopra Entrata e Uscita, sotto inizio e fine pausa (direzione). */}
                                        {(['entrata', 'uscita', 'pausa_inizio', 'pausa_fine'] as TipoTimbratura[]).map(tipo => {
                                            const attivo = possibili.includes(tipo)
                                            return (
                                                <button
                                                    key={tipo}
                                                    type="button"
                                                    onClick={() => handleTimbra(tipo)}
                                                    disabled={!attivo || timbrando !== null}
                                                    className={`min-h-[72px] rounded-xl border px-3 py-3 text-base font-semibold transition-colors disabled:cursor-not-allowed ${attivo
                                                        ? 'bg-dr7-gold border-dr7-gold text-white hover:bg-dr7-gold/90 disabled:opacity-60'
                                                        : 'bg-theme-bg-tertiary border-theme-border text-theme-text-muted opacity-50'}`}
                                                >
                                                    {timbrando === tipo ? 'Timbratura…'
                                                        : tipo === 'uscita' && confermaUscita && attivo ? 'Conferma uscita'
                                                        : ETICHETTA_TIMBRATURA[tipo]}
                                                </button>
                                            )
                                        })}
                                    </div>
                                    <p className="text-xs text-theme-text-muted">
                                        {confermaUscita ? 'Tocca di nuovo per confermare l\'uscita.'
                                            : stato === 'fuori' ? 'Non hai ancora timbrato l\'entrata di oggi.'
                                            : stato === 'lavoro' ? 'Sei in servizio.'
                                            : stato === 'pausa' ? 'Sei in pausa.'
                                            : 'Sei uscito. Per un nuovo turno (es. straordinario) timbra di nuovo Entrata.'}
                                        {' '}L'ora viene registrata dal sistema. Per correggere un errore rivolgiti alla direzione.
                                    </p>
                                    {timbrature.length > 0 && (
                                        <div className="rounded-lg border border-theme-border divide-y divide-theme-border">
                                            {timbrature.map(t => (
                                                <div key={t.id} className="flex justify-between px-3 py-2 text-sm">
                                                    <span className="text-theme-text-secondary">{ETICHETTA_TIMBRATURA[t.tipo as TipoTimbratura] || t.tipo}</span>
                                                    <span className="font-mono tabular-nums text-theme-text-primary">{isoToHHMM(t.timestamp)}</span>
                                                </div>
                                            ))}
                                        </div>
                                    )}
                                    {pausaObbl.vale && (
                                        <div className="rounded border border-amber-300 dark:border-amber-800 bg-amber-100 dark:bg-amber-900/30 px-3 py-2 text-[11px] text-amber-900 dark:text-amber-100">
                                            Pausa da contratto: <strong>{pausaObbl.fasce.map(f => `${f.da}–${f.a}`).join(', ')}</strong>
                                            {pausaObbl.pagata ? ', pagata: non viene scalata dalle ore.' : ', già contata in automatico. Se timbri una pausa in quella fascia vale quella timbrata.'}
                                        </div>
                                    )}
                                </>
                            )}
                            {puoCorreggere && (
                                <button type="button" onClick={() => { setAMano(v => !v); setConfermaUscita(false) }}
                                    className="text-xs underline text-theme-text-secondary hover:text-theme-text-primary">
                                    {modificaAMano ? 'Torna ai pulsanti' : 'Correggi a mano (solo direzione)'}
                                </button>
                            )}
                            {modificaAMano && (<>
                            <div className="grid grid-cols-2 gap-3">
                                <label className="block">
                                    <span className="text-xs text-theme-text-secondary">Entrata</span>
                                    {/* 2026-05-22: input "time" sostituito con text HH:MM perché
                                        macOS Safari/Chrome ignora lang="it-IT" e mostra sempre AM/PM
                                        in base al locale OS. Text input + pattern 24h forza il formato europeo. */}
                                    <input
                                        type="text"
                                        inputMode="numeric"
                                        pattern="[0-2][0-9]:[0-5][0-9]"
                                        maxLength={5}
                                        placeholder="HH:MM"
                                        value={entrata}
                                        onChange={e => setEntrata(formatHHMM(e.target.value))}
                                        className="mt-1 w-full bg-theme-bg-tertiary border border-theme-border rounded px-3 py-2 text-theme-text-primary font-mono tabular-nums" />
                                </label>
                                <label className="block">
                                    <span className="text-xs text-theme-text-secondary">Uscita</span>
                                    <input
                                        type="text"
                                        inputMode="numeric"
                                        pattern="[0-2][0-9]:[0-5][0-9]"
                                        maxLength={5}
                                        placeholder="HH:MM"
                                        value={uscita}
                                        onChange={e => setUscita(formatHHMM(e.target.value))}
                                        className="mt-1 w-full bg-theme-bg-tertiary border border-theme-border rounded px-3 py-2 text-theme-text-primary font-mono tabular-nums" />
                                </label>
                            </div>

                            <div>
                                <div className="flex items-center justify-between mb-2">
                                    <span className="text-sm font-semibold text-theme-text-primary">Pause</span>
                                    <button onClick={() => setPause([...pause, { pausa_inizio: '', pausa_fine: '' }])}
                                        className="text-xs px-2 py-1 rounded bg-theme-bg-tertiary text-theme-text-secondary hover:text-theme-text-primary">
                                        + Aggiungi pausa
                                    </button>
                                </div>
                                {/* 2026-08-02 (#32): pausa fissa del contratto, gia' compilata
                                    qui sotto. Se e' impostata solo la durata (senza fasce) non
                                    ci sono orari da precompilare: si avvisa che viene comunque
                                    scalata dalle ore. */}
                                {pausaObbl.vale && (
                                    <div className="mb-2 rounded border border-amber-300 dark:border-amber-800 bg-amber-100 dark:bg-amber-900/30 px-3 py-2 text-[11px] text-amber-900 dark:text-amber-100">
                                        {pausaObbl.pagata ? (
                                            <>Pausa da contratto <strong>pagata</strong>: non viene scalata dalle ore.</>
                                        ) : pausaObbl.fasce.length > 0 ? (
                                            <>Pausa da contratto già inserita: <strong>{pausaObbl.fasce.map(f => `${f.da}–${f.a}`).join(', ')}</strong>. Se oggi l'hai fatta in un altro orario, correggila pure.</>
                                        ) : (
                                            <>Pausa obbligatoria da contratto: <strong>{pausaObbl.minuti} min</strong>, scalati dalle ore anche se non la registri.</>
                                        )}
                                    </div>
                                )}
                                <div className="space-y-2">
                                    {pause.map((p, i) => (
                                        <div key={i} className="grid grid-cols-[1fr_1fr_auto] gap-2 items-end">
                                            <label className="block">
                                                <span className="text-xs text-theme-text-muted">Inizio pausa {i + 1}</span>
                                                <input
                                                    type="text"
                                                    inputMode="numeric"
                                                    pattern="[0-2][0-9]:[0-5][0-9]"
                                                    maxLength={5}
                                                    placeholder="HH:MM"
                                                    value={p.pausa_inizio || ''}
                                                    onChange={e => {
                                                        const next = [...pause]
                                                        next[i] = { ...next[i], pausa_inizio: formatHHMM(e.target.value) }
                                                        setPause(next)
                                                    }}
                                                    className="mt-1 w-full bg-theme-bg-tertiary border border-theme-border rounded px-3 py-2 text-theme-text-primary font-mono tabular-nums" />
                                            </label>
                                            <label className="block">
                                                <span className="text-xs text-theme-text-muted">Fine pausa {i + 1}</span>
                                                <input
                                                    type="text"
                                                    inputMode="numeric"
                                                    pattern="[0-2][0-9]:[0-5][0-9]"
                                                    maxLength={5}
                                                    placeholder="HH:MM"
                                                    value={p.pausa_fine || ''}
                                                    onChange={e => {
                                                        const next = [...pause]
                                                        next[i] = { ...next[i], pausa_fine: formatHHMM(e.target.value) }
                                                        setPause(next)
                                                    }}
                                                    className="mt-1 w-full bg-theme-bg-tertiary border border-theme-border rounded px-3 py-2 text-theme-text-primary font-mono tabular-nums" />
                                            </label>
                                            <button onClick={() => setPause(pause.filter((_, j) => j !== i))}
                                                className="px-2 py-2 text-red-400 hover:text-red-300" title="Rimuovi">×</button>
                                        </div>
                                    ))}
                                </div>
                            </div>

                            </>)}

                            <label className="block">
                                <span className="text-xs text-theme-text-secondary">Note (opzionale)</span>
                                <textarea value={note} onChange={e => setNote(e.target.value)}
                                    rows={2} placeholder="Es: Lavoro da casa / Ferie / Permesso medico"
                                    className="mt-1 w-full bg-theme-bg-tertiary border border-theme-border rounded px-3 py-2 text-theme-text-primary text-sm" />
                            </label>

                            {/* Riepilogo live: aggiornato man mano che digiti gli orari */}
                            {(modificaAMano || stato === 'uscito') && (
                            <div className="bg-theme-bg-tertiary rounded-lg border border-theme-border p-3 grid grid-cols-3 gap-2 text-center">
                                <div>
                                    <div className="text-[10px] text-theme-text-muted uppercase tracking-wider">Lavoro netto</div>
                                    <div className="text-sm font-semibold text-emerald-500 mt-0.5">{fmtDuration(liveNettoMin)}</div>
                                    <div className="text-[10px] text-theme-text-muted">{liveNettoMin} min</div>
                                </div>
                                <div>
                                    <div className="text-[10px] text-theme-text-muted uppercase tracking-wider">Pausa totale</div>
                                    <div className="text-sm font-semibold text-amber-500 mt-0.5">{fmtDuration(livePausaMin)}</div>
                                    <div className="text-[10px] text-theme-text-muted">
                                        {livePausaMin} min
                                        {livePausaMin > livePausaTimbrataMin && <span className="ml-1">(min. contratto)</span>}
                                    </div>
                                </div>
                                <div>
                                    <div className="text-[10px] text-theme-text-muted uppercase tracking-wider">Lavoro lordo</div>
                                    <div className="text-sm font-semibold text-theme-text-primary mt-0.5">{fmtDuration(liveLordoMin)}</div>
                                    <div className="text-[10px] text-theme-text-muted">{liveLordoMin} min</div>
                                </div>
                            </div>
                            )}
                        </div>
                    </>
                )}

            </div>
                {/* Footer pinned — pb tiene conto della safe-area iOS. */}
                <div
                    className="flex justify-end gap-2 px-5 sm:px-6 pt-3 border-t border-theme-border bg-theme-bg-secondary flex-shrink-0"
                    style={{ paddingBottom: 'max(0.75rem, env(safe-area-inset-bottom))' }}
                >
                    <Button variant="secondary" onClick={onClose} disabled={saving}>Chiudi</Button>
                    {me && (
                        <Button onClick={modificaAMano ? handleSave : handleSalvaNota} disabled={loading || saving || timbrando !== null}>
                            {saving ? 'Salvataggio…' : modificaAMano ? 'Salva orari' : 'Salva nota'}
                        </Button>
                    )}
                </div>
            </div>
        </div>
    )
}
