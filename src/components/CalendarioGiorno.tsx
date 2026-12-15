import { useLayoutEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'

// 15/12/2026 (direzione): il calendario dei campi data si apre cliccando
// ovunque nel campo. Quello del browser prende la tastiera appena si apre e non
// si poteva piu' scrivere la data a mano (23/09/2026): questo e' disegnato da
// noi e NON toglie mai il fuoco al campo, quindi si clicca O si scrive.

const MESI = ['Gennaio', 'Febbraio', 'Marzo', 'Aprile', 'Maggio', 'Giugno', 'Luglio', 'Agosto', 'Settembre', 'Ottobre', 'Novembre', 'Dicembre']
const GIORNI = ['Lun', 'Mar', 'Mer', 'Gio', 'Ven', 'Sab', 'Dom']

const iso = (a: number, m: number, g: number) => `${a}-${String(m + 1).padStart(2, '0')}-${String(g).padStart(2, '0')}`

function oggiRoma(): string {
  return new Date().toLocaleDateString('en-CA', { timeZone: 'Europe/Rome' })
}

type Props = {
  ancora: React.RefObject<HTMLElement | null>
  valore: string // ISO YYYY-MM-DD
  min?: string
  max?: string
  onScegli: (iso: string) => void
}

export default function CalendarioGiorno({ ancora, valore, min, max, onScegli }: Props) {
  const popRef = useRef<HTMLDivElement>(null)
  const [pos, setPos] = useState<{ top: number; left: number } | null>(null)
  const oggi = oggiRoma()
  const base = /^\d{4}-\d{2}-\d{2}$/.test(valore) ? valore : oggi
  const [anno, setAnno] = useState(Number(base.slice(0, 4)))
  const [mese, setMese] = useState(Number(base.slice(5, 7)) - 1)
  // Giorni -> clic sul titolo -> anni -> mesi: una data di nascita si raggiunge
  // in pochi clic, senza scorrere mese per mese.
  const [vista, setVista] = useState<'giorni' | 'mesi' | 'anni'>('giorni')

  useLayoutEffect(() => {
    function calcola() {
      const b = ancora.current?.getBoundingClientRect()
      if (!b) return
      const larg = popRef.current?.offsetWidth || 288
      const alt = popRef.current?.offsetHeight || 320
      // Su telefono la tastiera copre la parte bassa dello schermo.
      const altezza = window.visualViewport?.height ?? window.innerHeight
      const margine = 6
      let top = b.bottom + margine
      if (top + alt > altezza - margine && b.top - margine - alt >= margine) top = b.top - margine - alt
      const left = Math.max(margine, Math.min(b.left, window.innerWidth - larg - margine))
      setPos({ top, left })
    }
    calcola()
    window.addEventListener('resize', calcola)
    window.addEventListener('scroll', calcola, true)
    window.visualViewport?.addEventListener('resize', calcola)
    return () => {
      window.removeEventListener('resize', calcola)
      window.removeEventListener('scroll', calcola, true)
      window.visualViewport?.removeEventListener('resize', calcola)
    }
  }, [ancora, vista, mese, anno])

  const celle = useMemo(() => {
    const vuote = (new Date(anno, mese, 1).getDay() + 6) % 7
    const giorni = new Date(anno, mese + 1, 0).getDate()
    return [...Array<null>(vuote).fill(null), ...Array.from({ length: giorni }, (_, i) => iso(anno, mese, i + 1))]
  }, [anno, mese])

  const primoAnno = Math.floor(anno / 12) * 12

  function sposta(passo: number) {
    if (vista === 'anni') { setAnno(a => a + passo * 12); return }
    if (vista === 'mesi') { setAnno(a => a + passo); return }
    const d = new Date(anno, mese + passo, 1)
    setAnno(d.getFullYear())
    setMese(d.getMonth())
  }

  const titolo = vista === 'anni' ? `${primoAnno} – ${primoAnno + 11}` : vista === 'mesi' ? String(anno) : `${MESI[mese]} ${anno}`
  const freccia = 'w-8 h-8 flex items-center justify-center rounded-md text-theme-text-secondary hover:bg-theme-bg-hover hover:text-theme-text-primary'
  const cella = (scelta: boolean) => `h-8 text-xs rounded-md transition-colors tabular-nums ${scelta ? 'bg-dr7-gold text-white font-bold' : 'text-theme-text-primary hover:bg-theme-bg-hover'}`

  return createPortal(
    <div
      ref={popRef}
      role="dialog"
      aria-label="Calendario"
      // preventDefault: il fuoco resta nel campo. stopPropagation: le finestre
      // che si chiudono al clic fuori non devono chiudersi da qui.
      onMouseDown={(e) => { e.preventDefault(); e.stopPropagation() }}
      onClick={(e) => { e.preventDefault(); e.stopPropagation() }}
      style={{ position: 'fixed', top: pos?.top ?? 0, left: pos?.left ?? 0, visibility: pos ? 'visible' : 'hidden', zIndex: 10001 }}
      className="w-72 p-3 rounded-xl border border-theme-border bg-theme-bg-primary shadow-lg select-none"
    >
      <div className="flex items-center justify-between mb-2">
        <button type="button" tabIndex={-1} onClick={() => sposta(-1)} className={freccia} aria-label="Indietro">‹</button>
        <button
          type="button"
          tabIndex={-1}
          onClick={() => setVista(v => v === 'giorni' ? 'anni' : 'giorni')}
          title="Scegli anno e mese"
          className="px-3 py-1 rounded-md text-sm font-semibold text-theme-text-primary hover:bg-theme-bg-hover"
        >{titolo}</button>
        <button type="button" tabIndex={-1} onClick={() => sposta(1)} className={freccia} aria-label="Avanti">›</button>
      </div>

      {vista === 'giorni' && (
        <div className="grid grid-cols-7 gap-0.5">
          {GIORNI.map(g => <div key={g} className="text-[10px] text-center text-theme-text-muted font-medium py-1">{g}</div>)}
          {celle.map((d, i) => d === null ? <div key={`v${i}`} /> : (
            <button
              key={d}
              type="button"
              tabIndex={-1}
              onClick={() => onScegli(d)}
              // Fuori intervallo: attenuato ma cliccabile, min/max non bloccano mai.
              className={`${cella(d === valore)}${d === oggi && d !== valore ? ' ring-1 ring-dr7-gold' : ''}${(min && d < min) || (max && d > max) ? ' opacity-40' : ''}`}
            >{Number(d.slice(8))}</button>
          ))}
        </div>
      )}
      {vista === 'anni' && (
        <div className="grid grid-cols-3 gap-1">
          {Array.from({ length: 12 }, (_, i) => primoAnno + i).map(a => (
            <button key={a} type="button" tabIndex={-1} onClick={() => { setAnno(a); setVista('mesi') }} className={cella(a === anno)}>{a}</button>
          ))}
        </div>
      )}
      {vista === 'mesi' && (
        <div className="grid grid-cols-3 gap-1">
          {MESI.map((m, i) => (
            <button key={m} type="button" tabIndex={-1} onClick={() => { setMese(i); setVista('giorni') }} className={cella(i === mese)}>{m}</button>
          ))}
        </div>
      )}
    </div>,
    document.body,
  )
}
