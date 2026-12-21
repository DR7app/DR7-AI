/**
 * 21/12/2026 (direzione, video 21/12 21:07): "se fa straordinario lui lo mette
 * e noi lo dobbiamo accettare". Le giornate degli ultimi 35 giorni in cui un
 * operatore con orario ha lavorato oltre la fine dell'orario. Finche' non e'
 * accettato quel tempo non conta nelle ore ne' in busta paga.
 * Bianco e nero come il resto di Rilevazione Orari.
 */
import { useCallback, useEffect, useState } from 'react'
import { supabase } from '../../../supabaseClient'
import { caricaTimbraturePeriodo, giorniDelPeriodo } from '../../../utils/bustaPaga'
import { dataNelFuso } from '../../../utils/fusoOrario'
import { unisciTurni } from '../../../utils/timbratura'
import {
    caricaDecisioni,
    caricaOrari,
    dentroOrario,
    fasciaDelGiorno,
    limitiDelGiorno,
    minutiSemplici,
    type DecisioneStraordinario,
} from '../../../utils/orarioLavoro'

interface Riga {
    operatore_id: string
    nome: string
    data: string
    fascia: string
    minuti: number
    stato: 'in_attesa' | 'accettato' | 'rifiutato'
}

const fmtMin = (m: number) => `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, '0')}m`
const fmtData = (d: string) => { const [y, m, g] = d.split('-'); return `${g}/${m}/${y}` }

export default function StraordinariDaApprovare({ puoDecidere }: { puoDecidere: boolean }) {
    const [righe, setRighe] = useState<Riga[]>([])
    const [caricato, setCaricato] = useState(false)
    const [mostraDecisi, setMostraDecisi] = useState(false)
    const [errore, setErrore] = useState<string | null>(null)

    const carica = useCallback(async () => {
        const oggi = dataNelFuso()
        const d = new Date(oggi + 'T12:00:00Z')
        d.setUTCDate(d.getUTCDate() - 35)
        const from = d.toISOString().slice(0, 10)
        const orari = await caricaOrari()
        const ids = [...new Set(orari.map(o => o.operatore_id))]
        if (ids.length === 0) { setRighe([]); setCaricato(true); return }
        const [{ data: entries }, decisioni, { data: ops }] = await Promise.all([
            caricaTimbraturePeriodo(from, oggi, ids),
            caricaDecisioni(from, oggi, ids),
            supabase.from('operatori_persone').select('id, nome, cognome').in('id', ids),
        ])
        const nomi = new Map<string, string>()
        for (const o of (ops || []) as { id: string; nome: string; cognome: string | null }[]) nomi.set(o.id, `${o.nome} ${o.cognome || ''}`.trim())
        const perGiorno = new Map<string, typeof entries>()
        for (const e of entries) {
            const k = `${e.operatore_id}|${e.data}`
            if (!perGiorno.has(k)) perGiorno.set(k, [])
            perGiorno.get(k)!.push(e)
        }
        const out: Riga[] = []
        for (const id of ids) {
            for (const giorno of giorniDelPeriodo(from, oggi)) {
                const lista = perGiorno.get(`${id}|${giorno}`)
                if (!lista || lista.length === 0) continue
                const limiti = limitiDelGiorno(orari, [] as DecisioneStraordinario[], id, giorno)
                if (!limiti || !limiti.fine) continue
                const uniti = unisciTurni(lista)
                const minuti = minutiSemplici(dentroOrario(uniti, { inizio: limiti.inizio, fine: null })) - minutiSemplici(dentroOrario(uniti, limiti))
                if (minuti < 1) continue
                const f = fasciaDelGiorno(orari, id, giorno)
                const dec = decisioni.find(x => x.operatore_id === id && x.data === giorno)
                out.push({
                    operatore_id: id, nome: nomi.get(id) || 'Operatore', data: giorno,
                    fascia: f ? `${f.inizio}-${f.fine}` : '', minuti, stato: dec ? dec.stato : 'in_attesa',
                })
            }
        }
        out.sort((a, b) => b.data.localeCompare(a.data) || a.nome.localeCompare(b.nome))
        setRighe(out)
        setCaricato(true)
    }, [])

    useEffect(() => { void carica() }, [carica])

    const decidi = async (r: Riga, stato: 'accettato' | 'rifiutato' | null) => {
        setErrore(null)
        const { data: sess } = await supabase.auth.getSession()
        const { error } = stato
            ? await supabase.from('straordinari_decisioni').upsert({
                operatore_id: r.operatore_id, data: r.data, stato, minuti: r.minuti,
                deciso_da: sess.session?.user?.email || null, deciso_il: new Date().toISOString(),
            }, { onConflict: 'operatore_id,data' })
            : await supabase.from('straordinari_decisioni').delete().eq('operatore_id', r.operatore_id).eq('data', r.data)
        if (error) { setErrore(`Non salvato: ${error.message}`); return }
        await carica()
    }

    const inAttesa = righe.filter(r => r.stato === 'in_attesa')
    const decisi = righe.filter(r => r.stato !== 'in_attesa')
    if (!caricato || righe.length === 0) return null

    const btn = 'px-2 py-1 rounded text-xs font-semibold border'
    return (
        <div className="mb-4 border border-theme-border rounded-lg p-3 bg-theme-bg-secondary space-y-2">
            <div className="flex items-baseline justify-between gap-2 flex-wrap">
                <h3 className="text-sm font-semibold text-theme-text-primary">
                    Straordinari da approvare {inAttesa.length > 0 && <span className="ml-1 text-theme-text-secondary">({inAttesa.length})</span>}
                </h3>
                <span className="text-[11px] text-theme-text-muted">Tempo oltre la fine dell'orario: non conta finche' non e' accettato.</span>
            </div>
            {errore && <p className="text-xs font-semibold text-theme-text-primary">{errore}</p>}
            {inAttesa.length === 0 && <p className="text-xs text-theme-text-muted">Nessuno straordinario in attesa.</p>}
            {inAttesa.map(r => (
                <div key={`${r.operatore_id}|${r.data}`} className="flex items-center justify-between gap-2 flex-wrap text-sm text-theme-text-primary border-t border-theme-border pt-2">
                    <span><strong>{r.nome}</strong> · {fmtData(r.data)} · orario {r.fascia} · straordinario <strong>{fmtMin(r.minuti)}</strong></span>
                    {puoDecidere && (
                        <span className="flex gap-2">
                            <button type="button" onClick={() => decidi(r, 'accettato')} className={`${btn} border-theme-text-primary bg-theme-text-primary text-theme-bg-primary`}>Accetta</button>
                            <button type="button" onClick={() => decidi(r, 'rifiutato')} className={`${btn} border-theme-border text-theme-text-primary`}>Rifiuta</button>
                        </span>
                    )}
                </div>
            ))}
            {decisi.length > 0 && (
                <div className="pt-1">
                    <button type="button" onClick={() => setMostraDecisi(v => !v)} className="text-xs text-theme-text-secondary hover:underline">
                        {mostraDecisi ? 'Nascondi' : 'Mostra'} gia' decisi ({decisi.length})
                    </button>
                    {mostraDecisi && decisi.map(r => (
                        <div key={`${r.operatore_id}|${r.data}`} className="flex items-center justify-between gap-2 flex-wrap text-xs text-theme-text-primary pt-1">
                            <span>{r.nome} · {fmtData(r.data)} · {fmtMin(r.minuti)} · {r.stato === 'accettato' ? 'Accettato' : 'Rifiutato'}</span>
                            {puoDecidere && <button type="button" onClick={() => decidi(r, null)} className="text-theme-text-secondary hover:underline">Annulla decisione</button>}
                        </div>
                    ))}
                </div>
            )}
        </div>
    )
}
