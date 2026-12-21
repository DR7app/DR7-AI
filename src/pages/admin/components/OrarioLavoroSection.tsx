/**
 * 21/12/2026 (direzione, video 21/12 21:07): orario di lavoro dell'operatore,
 * nella sua scheda. Un orario per giorno della settimana, valido da un giorno
 * scelto (i giorni prima restano col vecchio). Qui anche il promemoria
 * WhatsApp se non timbra entrata o uscita. Modifica solo la direzione.
 */
import { useCallback, useEffect, useState } from 'react'
import { supabase } from '../../../supabaseClient'
import { dataNelFuso } from '../../../utils/fusoOrario'
import {
    GIORNI_SETTIMANA,
    caricaOrari,
    fasciaValida,
    type OrarioOperatore,
    type SettimanaOrario,
} from '../../../utils/orarioLavoro'

type Righe = Record<string, { inizio: string; fine: string }>

function righeDa(settimana: SettimanaOrario | undefined): Righe {
    const out: Righe = {}
    for (const g of GIORNI_SETTIMANA) {
        const f = settimana?.[g.k]
        out[g.k] = { inizio: f?.inizio || '', fine: f?.fine || '' }
    }
    return out
}

function fmtData(d: string): string {
    const [y, m, g] = d.split('-')
    return `${g}/${m}/${y}`
}

export default function OrarioLavoroSection({
    operatoreId,
    puoModificare,
}: {
    operatoreId: string
    puoModificare: boolean
}) {
    const oggi = dataNelFuso()
    const [storia, setStoria] = useState<OrarioOperatore[]>([])
    const [righe, setRighe] = useState<Righe>(righeDa(undefined))
    const [validoDal, setValidoDal] = useState(oggi)
    const [promemoria, setPromemoria] = useState(false)
    const [telefono, setTelefono] = useState('')
    const [salvando, setSalvando] = useState(false)
    const [msg, setMsg] = useState<{ ok: boolean; testo: string } | null>(null)
    const [mancaMigrazione, setMancaMigrazione] = useState(false)

    const carica = useCallback(async () => {
        const st = await caricaOrari([operatoreId])
        setStoria(st)
        const inVigore = [...st].filter(o => o.valido_dal <= oggi).pop() || st[st.length - 1]
        setRighe(righeDa(inVigore?.settimana))
        const { data, error } = await supabase
            .from('operatori_promemoria')
            .select('attivo, telefono')
            .eq('operatore_id', operatoreId)
            .maybeSingle()
        if (error) { setMancaMigrazione(true); return }
        setMancaMigrazione(false)
        setPromemoria(!!data?.attivo)
        setTelefono(data?.telefono || '')
    }, [operatoreId, oggi])

    useEffect(() => { void carica() }, [carica])

    const salva = async () => {
        setMsg(null)
        const settimana: SettimanaOrario = {}
        for (const g of GIORNI_SETTIMANA) {
            const r = righe[g.k]
            if (!r.inizio && !r.fine) { settimana[g.k] = null; continue }
            const f = fasciaValida({ inizio: r.inizio, fine: r.fine })
            if (!f) { setMsg({ ok: false, testo: `${g.label}: orario non valido (l'inizio deve essere prima della fine)` }); return }
            settimana[g.k] = f
        }
        if (!/^\d{4}-\d{2}-\d{2}$/.test(validoDal)) { setMsg({ ok: false, testo: 'Scegli da quando vale l\'orario' }); return }
        const tel = telefono.replace(/[^\d+]/g, '')
        if (promemoria && tel.replace(/\D/g, '').length < 8) {
            setMsg({ ok: false, testo: 'Per il promemoria serve il numero WhatsApp dell\'operatore' }); return
        }
        if (validoDal < oggi && !window.confirm(`L'orario vale dal ${fmtData(validoDal)}: le ore dei giorni da quella data verranno ricalcolate con questo orario. Continuare?`)) return
        setSalvando(true)
        const { data: sess } = await supabase.auth.getSession()
        const { error } = await supabase
            .from('operatori_orari')
            .upsert({ operatore_id: operatoreId, valido_dal: validoDal, settimana, creato_da: sess.session?.user?.email || null },
                { onConflict: 'operatore_id,valido_dal' })
        let err2: string | null = null
        if (!error) {
            const r = await supabase
                .from('operatori_promemoria')
                .upsert({ operatore_id: operatoreId, attivo: promemoria, telefono: tel || null, aggiornato_il: new Date().toISOString() })
            err2 = r.error?.message || null
        }
        setSalvando(false)
        if (error || err2) {
            const m = error?.message || err2 || ''
            setMsg({ ok: false, testo: /does not exist|schema cache/i.test(m) ? 'Manca la migrazione 20261221_orari_operatori.sql' : `Non salvato: ${m}` })
            return
        }
        setMsg({ ok: true, testo: `Orario salvato, valido dal ${fmtData(validoDal)}.` })
        await carica()
    }

    const elimina = async (o: OrarioOperatore) => {
        if (!o.id || !window.confirm(`Eliminare l'orario valido dal ${fmtData(o.valido_dal)}? Le ore di quei giorni tornano a contare con l'orario precedente (o senza orario).`)) return
        const { error } = await supabase.from('operatori_orari').delete().eq('id', o.id)
        if (error) { setMsg({ ok: false, testo: `Non eliminato: ${error.message}` }); return }
        await carica()
    }

    const input = 'w-full px-2 py-1.5 rounded-md border border-theme-border bg-theme-bg-primary text-theme-text-primary text-sm disabled:opacity-60'

    return (
        <div className="px-4 sm:px-6 pb-3 sm:pb-4">
            <div className="bg-theme-bg-tertiary/30 border border-theme-border rounded-lg p-3 sm:p-4 space-y-3">
                <div className="flex items-baseline justify-between gap-2 flex-wrap">
                    <h3 className="text-sm font-semibold text-theme-text-primary">Orario di lavoro</h3>
                    <span className="text-[10px] text-theme-text-muted">
                        Prima dell'inizio conta dall'inizio. Oltre la fine e' straordinario da accettare in Rilevazione Orari.
                    </span>
                </div>
                {mancaMigrazione && (
                    <p className="text-xs text-amber-700 dark:text-amber-300">Manca la migrazione 20261221_orari_operatori.sql: l'orario non si puo' ancora salvare.</p>
                )}
                <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-7 gap-2">
                    {GIORNI_SETTIMANA.map(g => (
                        <div key={g.k} className="space-y-1">
                            <div className="text-[11px] font-semibold text-theme-text-secondary">{g.label}</div>
                            <input type="time" className={input} disabled={!puoModificare} value={righe[g.k].inizio}
                                onChange={e => setRighe(r => ({ ...r, [g.k]: { ...r[g.k], inizio: e.target.value } }))} aria-label={`${g.label} inizio`} />
                            <input type="time" className={input} disabled={!puoModificare} value={righe[g.k].fine}
                                onChange={e => setRighe(r => ({ ...r, [g.k]: { ...r[g.k], fine: e.target.value } }))} aria-label={`${g.label} fine`} />
                        </div>
                    ))}
                </div>
                <p className="text-[11px] text-theme-text-muted">Giorno vuoto = senza orario: le ore si contano come timbrate.</p>

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 items-end">
                    <label className="space-y-1 block">
                        <span className="text-[11px] font-semibold text-theme-text-secondary">Valido dal</span>
                        <input type="date" className={input} disabled={!puoModificare} value={validoDal} onChange={e => setValidoDal(e.target.value)} />
                    </label>
                    <label className="space-y-1 block">
                        <span className="text-[11px] font-semibold text-theme-text-secondary">Numero WhatsApp operatore</span>
                        <input type="tel" className={input} disabled={!puoModificare} value={telefono} placeholder="+39 ..." onChange={e => setTelefono(e.target.value)} />
                    </label>
                    <label className="flex items-center gap-2 text-sm text-theme-text-primary pb-1.5">
                        <input type="checkbox" disabled={!puoModificare} checked={promemoria} onChange={e => setPromemoria(e.target.checked)} />
                        Promemoria WhatsApp se non timbra entrata o uscita
                    </label>
                </div>

                {puoModificare && (
                    <div className="flex items-center gap-3 flex-wrap">
                        <button type="button" onClick={salva} disabled={salvando}
                            className="px-3 py-1.5 rounded-md text-sm font-semibold bg-cyan-600 hover:bg-cyan-700 text-white disabled:opacity-60">
                            {salvando ? 'Salvataggio...' : 'Salva orario'}
                        </button>
                        {msg && <span className={`text-xs ${msg.ok ? 'text-emerald-700 dark:text-emerald-400' : 'text-rose-700 dark:text-rose-400'}`}>{msg.testo}</span>}
                    </div>
                )}

                {storia.length > 0 && (
                    <div className="border-t border-theme-border pt-2 space-y-1">
                        <div className="text-[11px] font-semibold text-theme-text-secondary">Storico orari</div>
                        {[...storia].reverse().map(o => (
                            <div key={o.id || o.valido_dal} className="flex items-center justify-between gap-2 text-xs text-theme-text-primary">
                                <span>
                                    Dal {fmtData(o.valido_dal)}:{' '}
                                    {GIORNI_SETTIMANA.map(g => {
                                        const f = fasciaValida(o.settimana?.[g.k] ?? null)
                                        return f ? `${g.label} ${f.inizio}-${f.fine}` : null
                                    }).filter(Boolean).join(', ') || 'nessun giorno'}
                                </span>
                                {puoModificare && (
                                    <button type="button" onClick={() => elimina(o)} className="text-rose-700 dark:text-rose-400 hover:underline shrink-0">Elimina</button>
                                )}
                            </div>
                        ))}
                    </div>
                )}
            </div>
        </div>
    )
}
