import { useEffect, useMemo, useState } from 'react'
import toast from 'react-hot-toast'
import { supabase } from '../../../supabaseClient'
import EuropeanDateInput from '../../../components/EuropeanDateInput'
import {
  FUSO_PREDEFINITO,
  aggiungiCambioFuso,
  elencoFusi,
  eliminaCambioFuso,
  fusoCorrente,
  ricaricaFusi,
  storicoFusi,
  type CambioFuso,
} from '../../../utils/fusoOrario'

/**
 * Centralina Pro > Fuso orario (19/12/2026, direzione): "l'orario e il giorno
 * in base allo stato". Il fuso dell'azienda per timbrature, ore lavorate e
 * buste paga. Ogni cambio ha un "valido dal": le giornate prima restano nel
 * fuso di allora. Scrive solo chi corregge gli orari (RLS dr7_corregge_orari).
 */
function oraNelFuso(fuso: string, d: Date = new Date()): string {
  try {
    return d.toLocaleString('it-IT', { timeZone: fuso, day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false })
  } catch {
    return '—'
  }
}

function oggiNelFuso(fuso: string): string {
  try {
    return new Date().toLocaleDateString('en-CA', { timeZone: fuso })
  } catch {
    return new Date().toISOString().slice(0, 10)
  }
}

export default function FusoOrarioSection({ readOnly = false }: { readOnly?: boolean }) {
  const [loading, setLoading] = useState(true)
  const [attiva, setAttiva] = useState(false)
  const [storico, setStorico] = useState<CambioFuso[]>([])
  const [fuso, setFuso] = useState(FUSO_PREDEFINITO)
  const [quando, setQuando] = useState<'adesso' | 'data'>('adesso')
  const [dal, setDal] = useState('')
  const [saving, setSaving] = useState(false)
  const [, setTick] = useState(0)

  const tutti = useMemo(() => elencoFusi(), [])

  const carica = async () => {
    const { error } = await supabase.from('fuso_orario_azienda').select('id').limit(1)
    setAttiva(!error)
    await ricaricaFusi()
    setStorico([...storicoFusi()])
    setFuso(fusoCorrente())
    setLoading(false)
  }

  useEffect(() => { carica() }, [])
  // L'ora mostrata si aggiorna ogni 30 secondi.
  useEffect(() => {
    const t = setInterval(() => setTick(x => x + 1), 30_000)
    return () => clearInterval(t)
  }, [])

  const attuale = fusoCorrente()

  const salva = async () => {
    if (fuso === attuale && quando === 'adesso') {
      toast('E\' gia\' il fuso in vigore')
      return
    }
    let validoDal = new Date()
    if (quando === 'data') {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(dal)) { toast.error('Scegli la data'); return }
      // Mezzanotte di quel giorno nel NUOVO fuso.
      const iso = oraNelFusoToISOConFuso(dal, fuso)
      if (!iso) { toast.error('Data non valida'); return }
      validoDal = new Date(iso)
    }
    const giorno = validoDal.toLocaleDateString('it-IT', { timeZone: fuso })
    const passato = validoDal.getTime() < Date.now() - 60_000
    const ok = window.confirm(
      `Impostare il fuso ${fuso} dal ${giorno}?` +
      (passato ? '\n\nLa data e\' nel passato: le timbrature da quel giorno verranno spostate nel nuovo fuso e le ore di quei giorni possono cambiare.' : '') +
      '\n\nVale per timbrature, ore lavorate e buste paga.'
    )
    if (!ok) return
    setSaving(true)
    const err = await aggiungiCambioFuso(fuso, validoDal)
    setSaving(false)
    if (err) {
      toast.error(err.includes('duplicate') ? 'Esiste gia\' un cambio con la stessa data' : err)
      return
    }
    toast.success('Fuso orario salvato')
    setQuando('adesso')
    setDal('')
    carica()
  }

  const elimina = async (c: CambioFuso) => {
    if (!window.confirm(`Eliminare il cambio a ${c.fuso} del ${new Date(c.valido_dal).toLocaleDateString('it-IT', { timeZone: c.fuso })}?\n\nLe timbrature da quella data tornano nel fuso precedente.`)) return
    const err = await eliminaCambioFuso(c.id)
    if (err) { toast.error(err); return }
    toast.success('Cambio eliminato')
    carica()
  }

  if (loading) {
    return <div className="bg-theme-bg-secondary border border-theme-border rounded-xl p-5 text-sm text-theme-text-muted">Caricamento…</div>
  }

  if (!attiva) {
    return (
      <div className="bg-theme-bg-secondary border border-theme-border rounded-xl p-5">
        <h3 className="text-base font-bold text-theme-text-primary">Fuso orario</h3>
        <p className="text-sm text-theme-text-muted mt-1">
          Non ancora attivo: va eseguita la migrazione 20261219_fuso_orario.sql. Fino ad allora vale l'ora di Roma ({FUSO_PREDEFINITO}).
        </p>
      </div>
    )
  }

  const inputCls = 'w-full px-3 py-2 rounded-lg bg-theme-bg-primary border border-theme-border text-sm text-theme-text-primary disabled:opacity-60'

  return (
    <div className="bg-theme-bg-secondary border border-theme-border rounded-xl p-5 space-y-6">
      <div>
        <h3 className="text-base font-bold text-theme-text-primary">Fuso orario</h3>
        <p className="text-sm text-theme-text-muted mt-1">
          Il fuso dell'azienda per timbrature, ore lavorate e buste paga. Le giornate prima di un cambio restano nel fuso di allora.
          Noleggi, lavaggi e messaggi restano sull'ora di Roma.
        </p>
      </div>

      <div className="rounded-lg border border-theme-border bg-theme-bg-primary px-4 py-3">
        <div className="text-xs text-theme-text-secondary">In vigore adesso</div>
        <div className="text-[15px] font-semibold text-theme-text-primary">{attuale}</div>
        <div className="text-sm text-theme-text-muted">Ora: {oraNelFuso(attuale)}</div>
      </div>

      {!readOnly && (
        <div className="space-y-3 max-w-md">
          <label className="block">
            <span className="block text-xs font-medium text-theme-text-secondary mb-1">Nuovo fuso orario</span>
            <select value={fuso} onChange={e => setFuso(e.target.value)} className={inputCls}>
              {tutti.map(f => <option key={f} value={f}>{f}</option>)}
            </select>
            <span className="block text-xs text-theme-text-muted mt-1">Ora in questo fuso: {oraNelFuso(fuso)}</span>
          </label>

          <div className="space-y-1.5">
            <span className="block text-xs font-medium text-theme-text-secondary">Da quando vale</span>
            <label className="flex items-center gap-2 text-sm text-theme-text-primary">
              <input type="radio" checked={quando === 'adesso'} onChange={() => setQuando('adesso')} /> Da adesso
            </label>
            <label className="flex items-center gap-2 text-sm text-theme-text-primary">
              <input type="radio" checked={quando === 'data'} onChange={() => { setQuando('data'); if (!dal) setDal(oggiNelFuso(fuso)) }} /> Da un giorno preciso (dalla mezzanotte)
            </label>
            {quando === 'data' && (
              <EuropeanDateInput value={dal} onChange={(v: string) => setDal(v)} className={inputCls} />
            )}
          </div>

          <button type="button" onClick={salva} disabled={saving}
            className="px-4 py-2 rounded-lg text-sm font-semibold bg-dr7-gold text-black hover:opacity-90 disabled:opacity-50">
            {saving ? 'Salvataggio…' : 'Salva fuso orario'}
          </button>
        </div>
      )}

      <div className="space-y-2">
        <h4 className="text-sm font-semibold text-theme-text-primary">Storico</h4>
        {storico.length === 0 && (
          <p className="text-sm text-theme-text-muted">Nessun cambio: vale da sempre {FUSO_PREDEFINITO}.</p>
        )}
        {[...storico].reverse().map(c => (
          <div key={c.id} className="flex items-center justify-between gap-3 rounded-lg border border-theme-border px-3 py-2">
            <div className="text-sm text-theme-text-primary">
              <span className="font-semibold">{c.fuso}</span>
              <span className="text-theme-text-muted"> dal {oraNelFuso(c.fuso, new Date(c.valido_dal))}</span>
              {c.creato_da && <span className="text-theme-text-muted"> · {c.creato_da}</span>}
            </div>
            {!readOnly && (
              <button type="button" onClick={() => elimina(c)} className="text-red-500 hover:text-red-600 text-xl leading-none px-2" title="Elimina cambio">&times;</button>
            )}
          </div>
        ))}
      </div>
    </div>
  )
}

/** Mezzanotte del giorno `dataISO` nel fuso indicato (non quello in vigore). */
function oraNelFusoToISOConFuso(dataISO: string, fuso: string): string | null {
  const [y, m, d] = dataISO.split('-').map(Number)
  if (!y || !m || !d) return null
  const guess = new Date(Date.UTC(y, m - 1, d, 0, 0, 0))
  const off = (ist: Date) => {
    const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', {
      timeZone: fuso, year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false,
    }).formatToParts(ist).map(x => [x.type, x.value]))
    const h = p.hour === '24' ? 0 : parseInt(p.hour, 10)
    return Date.UTC(parseInt(p.year, 10), parseInt(p.month, 10) - 1, parseInt(p.day, 10), h, parseInt(p.minute, 10), parseInt(p.second, 10)) - ist.getTime()
  }
  let r = new Date(guess.getTime() - off(guess))
  r = new Date(guess.getTime() - off(r))
  return Number.isNaN(r.getTime()) ? null : r.toISOString()
}

