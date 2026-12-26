import { useCallback, useEffect, useState } from 'react'
import { authFetch } from '../../../utils/authFetch'
import { NOMI_TABELLE } from '../../../utils/formatAdminLog'
import RipristinaEliminatoButton from '../../../components/admin/RipristinaEliminatoButton'
import RipristinaClienteButton from '../../../components/admin/RipristinaClienteButton'

// 26/12/2026 (direzione): tutto quello che e' stato eliminato negli ultimi 90
// giorni, da chiunque (anche dal sistema), con il pulsante Ripristina.

interface Elemento {
  id: string
  tipo: string
  entity_id: string | null
  etichetta: string | null
  eliminato_da: string | null
  eliminato_il: string
  ripristinato_il: string | null
  ripristinato_da: string | null
}

const quando = (iso: string) => new Date(iso).toLocaleString('it-IT', { timeZone: 'Europe/Rome', day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false })

export default function CestinoView() {
  const [elementi, setElementi] = useState<Elemento[]>([])
  const [cerca, setCerca] = useState('')
  const [tipo, setTipo] = useState('')
  const [carico, setCarico] = useState(true)
  const [errore, setErrore] = useState<string | null>(null)

  const carica = useCallback(async (testo: string) => {
    setCarico(true); setErrore(null)
    try {
      const res = await authFetch('/.netlify/functions/restore-deleted', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ azione: 'elenco', cerca: testo }),
      })
      const j = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(j.error || 'Cestino non disponibile')
      setElementi(j.elementi || [])
    } catch (e) {
      setErrore((e as Error).message)
    } finally {
      setCarico(false)
    }
  }, [])

  useEffect(() => {
    const t = setTimeout(() => carica(cerca), 300)
    return () => clearTimeout(t)
  }, [cerca, carica])

  const tipi = Array.from(new Set(elementi.map(e => e.tipo))).sort((a, b) => (NOMI_TABELLE[a] || a).localeCompare(NOMI_TABELLE[b] || b))
  const visibili = tipo ? elementi.filter(e => e.tipo === tipo) : elementi

  return (
    <div className="space-y-3">
      <div>
        <h2 className="text-xl font-bold text-theme-text-primary">Cestino</h2>
        <p className="text-sm text-theme-text-muted">Tutto quello che e' stato eliminato negli ultimi 90 giorni. "Ripristina" lo rimette com'era.</p>
      </div>
      <div className="flex flex-wrap gap-2">
        <input
          value={cerca}
          onChange={e => setCerca(e.target.value)}
          placeholder="Cerca per nome o per chi ha eliminato"
          className="flex-1 min-w-[220px] px-3 py-2 rounded-lg bg-theme-bg-secondary border border-theme-border text-theme-text-primary text-sm"
        />
        <select value={tipo} onChange={e => setTipo(e.target.value)} className="px-3 py-2 rounded-lg bg-theme-bg-secondary border border-theme-border text-theme-text-primary text-sm">
          <option value="">Tutti i tipi</option>
          {tipi.map(t => <option key={t} value={t}>{NOMI_TABELLE[t] || t}</option>)}
        </select>
      </div>
      {errore && <div className="text-sm text-red-400">{errore}</div>}
      {carico ? <div className="text-theme-text-muted text-sm py-6 text-center">Caricamento...</div> :
        visibili.length === 0 ? <div className="text-theme-text-muted text-sm py-6 text-center">Niente nel cestino.</div> :
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-theme-border text-theme-text-muted text-left">
                <th className="py-2 px-3 font-medium">Eliminato il</th>
                <th className="py-2 px-3 font-medium">Tipo</th>
                <th className="py-2 px-3 font-medium">Cosa</th>
                <th className="py-2 px-3 font-medium">Da</th>
                <th className="py-2 px-3 font-medium"></th>
              </tr>
            </thead>
            <tbody>
              {visibili.map(e => (
                <tr key={e.id} className="border-b border-theme-border/50">
                  <td className="py-2 px-3 whitespace-nowrap text-theme-text-secondary">{quando(e.eliminato_il)}</td>
                  <td className="py-2 px-3 text-theme-text-secondary">{NOMI_TABELLE[e.tipo] || e.tipo}</td>
                  <td className="py-2 px-3 text-theme-text-primary">{e.etichetta || '—'}</td>
                  <td className="py-2 px-3 text-theme-text-secondary">{e.eliminato_da || 'sistema'}</td>
                  <td className="py-2 px-3 whitespace-nowrap">
                    {e.ripristinato_il
                      ? <span className="text-xs text-green-500">Ripristinato il {quando(e.ripristinato_il)}</span>
                      : e.tipo === 'cliente'
                        ? (e.entity_id ? <RipristinaClienteButton customerId={e.entity_id} etichetta={e.etichetta || undefined} /> : null)
                        : <RipristinaEliminatoButton cestinoId={e.id} etichetta={e.etichetta || undefined} tipo={e.tipo} />}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>}
    </div>
  )
}
