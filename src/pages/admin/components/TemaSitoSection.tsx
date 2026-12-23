import { useEffect, useMemo, useRef, useState } from 'react'
import toast from 'react-hot-toast'
import { supabase } from '../../../supabaseClient'
import { ScheletroTesto } from '../../../components/Scheletro'
import {
  CONFIG_TEMA_BASE, ETICHETTA_EFFETTO, TEMI, adessoRoma, calendarioProposto, creaDecoratore, normalizzaConfig,
  temaAttivo, tuttiITemi, type ConfigTemaFestivo, type DefTema, type Effetto, type Programmazione,
} from '../../../utils/temaFestivo'

/**
 * Centralina Pro > Tema del sito (Theme Manager, 23/12/2026, direzione).
 * Decorazioni delle feste sopra il sito: colori, logo, struttura e
 * prenotazioni non cambiano. Scelta a un clic, anteprima, programmazione per
 * fasce di giorni, intensita', animazioni, ritorno automatico a Standard,
 * temi nuovi composti qui.
 *
 * Salvato in centralina_pro_config.config.tema_festivo (rilettura fresca, solo
 * la propria chiave). Il disegno e' utils/temaFestivo.ts, copia esatta di
 * ~/Sito/utils/temaFestivo.ts.
 */
const CHIAVE = 'tema_festivo'
const SITO = 'https://dr7.app'
const inputCls = 'w-full px-3 py-2 rounded-lg bg-theme-bg-primary border border-theme-border text-sm text-theme-text-primary disabled:opacity-60'
const EFFETTI = Object.keys(ETICHETTA_EFFETTO) as Effetto[]
const itData = (s: string) => s ? `${s.slice(8, 10)}/${s.slice(5, 7)}/${s.slice(0, 4)} ${s.slice(11, 16)}` : ''
const nuovoId = () => Math.random().toString(36).slice(2, 10)

function Anteprima({ tema, intensita, animato }: { tema: DefTema | undefined; intensita: number; animato: boolean }) {
  const ref = useRef<HTMLCanvasElement>(null)
  useEffect(() => {
    const c = ref.current
    if (!c || !tema || !tema.effetti.length) return
    const d = creaDecoratore(c, tema, intensita, animato)
    d.avvia()
    return () => d.ferma()
  }, [tema, intensita, animato])
  return (
    <div className="relative rounded-xl overflow-hidden border border-theme-border h-56 md:h-72"
      style={{ background: 'radial-gradient(ellipse at 50% 30%, #1d1d1f 0%, #050505 75%)' }}>
      <div className="absolute inset-0 flex flex-col items-center justify-center text-center px-4">
        <span className="text-[#d4af37] tracking-[0.35em] text-2xl md:text-4xl" style={{ fontFamily: 'Bodoni Moda, serif' }}>DR7</span>
        <span className="text-white/70 text-[10px] md:text-xs tracking-[0.3em] mt-2">NOLEGGIO DI LUSSO</span>
        <span className="mt-4 px-4 py-1.5 rounded-full border border-white/30 text-white/80 text-[10px] tracking-widest">PRENOTA</span>
      </div>
      <canvas ref={ref} className="absolute inset-0 w-full h-full pointer-events-none" />
      {(!tema || !tema.effetti.length) && <p className="absolute bottom-2 left-0 right-0 text-center text-xs text-white/50">Standard: sito originale, nessuna decorazione</p>}
    </div>
  )
}

export default function TemaSitoSection({ readOnly = false }: { readOnly?: boolean }) {
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [cfg, setCfg] = useState<ConfigTemaFestivo>(CONFIG_TEMA_BASE)
  const [salvata, setSalvata] = useState<ConfigTemaFestivo>(CONFIG_TEMA_BASE)
  const [scelto, setScelto] = useState<string>('standard')
  const [fino, setFino] = useState('')
  const [nuovo, setNuovo] = useState<{ nome: string; effetti: Effetto[]; colori: string[] }>({ nome: '', effetti: [], colori: ['#d4af37', '#ffffff'] })

  useEffect(() => {
    void (async () => {
      const { data, error } = await supabase.from('centralina_pro_config').select('config').eq('id', 'main').maybeSingle()
      if (error) toast.error('Errore nel caricamento: ' + error.message)
      const c = normalizzaConfig(((data?.config as Record<string, unknown>) || {})[CHIAVE])
      setCfg(c); setSalvata(c); setScelto(temaAttivo(c).tema); setFino(c.fino_a)
      setLoading(false)
    })()
  }, [])

  const temi = useMemo(() => tuttiITemi(cfg), [cfg])
  const nomeDi = (id: string) => temi.find(t => t.id === id)?.nome || id
  const attivoOra = temaAttivo(salvata)
  const modificato = JSON.stringify(cfg) !== JSON.stringify(salvata)

  async function scrivi(nuova: ConfigTemaFestivo, messaggio: string) {
    setSaving(true)
    try {
      const { data: fresh, error: erroreLettura } = await supabase.from('centralina_pro_config').select('config').eq('id', 'main').maybeSingle()
      if (erroreLettura || !fresh?.config) { toast.error('Salvataggio annullato: impossibile rileggere la configurazione. Riprova.'); return false }
      const { data, error } = await supabase.from('centralina_pro_config')
        .update({ config: { ...(fresh.config as Record<string, unknown>), [CHIAVE]: nuova } })
        .eq('id', 'main').select('id')
      if (error) throw error
      if (!data?.length) { toast.error('Salvataggio non riuscito: nessuna riga aggiornata (permessi?).'); return false }
      setCfg(nuova); setSalvata(nuova)
      toast.success(messaggio)
      return true
    } catch (e) {
      toast.error('Errore: ' + ((e as { message?: string })?.message || 'riprova'))
      return false
    } finally {
      setSaving(false)
    }
  }

  function pubblica() {
    if (fino && fino <= adessoRoma()) { toast.error('La data "fino a" e\' gia\' passata'); return }
    const sovrascritto = cfg.automatico && temaAttivo({ ...cfg, tema: scelto, fino_a: fino }).motivo === 'programmazione'
    if (!window.confirm(`Pubblicare il tema "${nomeDi(scelto)}" sul sito adesso${fino ? `, fino al ${itData(fino)}` : ''}?${sovrascritto ? '\n\nAttenzione: in questo momento e\' attiva una fascia della programmazione, che vince sulla scelta a mano.' : ''}`)) return
    void scrivi({ ...cfg, tema: scelto, fino_a: fino }, `Tema "${nomeDi(scelto)}" pubblicato`)
  }

  function standard() {
    if (!window.confirm('Rimettere subito il sito Standard (senza decorazioni) e spegnere la programmazione automatica?')) return
    setScelto('standard'); setFino('')
    void scrivi({ ...cfg, tema: 'standard', fino_a: '', automatico: false }, 'Sito tornato Standard')
  }

  function cambiaFascia(id: string, campo: keyof Programmazione, valore: string) {
    setCfg(c => ({ ...c, programmazione: c.programmazione.map(p => p.id === id ? { ...p, [campo]: valore } : p) }))
  }

  function proponi() {
    const anno = Number(adessoRoma().slice(0, 4))
    const ora = adessoRoma()
    const proposte = [...calendarioProposto(anno), ...calendarioProposto(anno + 1)].filter(p => p.a > ora)
    const esistenti = new Set(cfg.programmazione.map(p => `${p.tema}|${p.da}`))
    const aggiunte = proposte.filter(p => !esistenti.has(`${p.tema}|${p.da}`))
    if (!aggiunte.length) { toast('Le fasce proposte ci sono gia\'.'); return }
    setCfg(c => ({ ...c, programmazione: [...c.programmazione, ...aggiunte].sort((x, y) => (x.da < y.da ? -1 : 1)) }))
    toast.success(`${aggiunte.length} fasce aggiunte: controllale e premi Salva`)
  }

  function salvaImpostazioni() {
    for (const p of cfg.programmazione) {
      if (!p.da || !p.a || p.a <= p.da) { toast.error(`Fascia "${nomeDi(p.tema)}": la fine deve essere dopo l'inizio`); return }
    }
    void scrivi({ ...cfg, programmazione: [...cfg.programmazione].sort((x, y) => (x.da < y.da ? -1 : 1)) }, 'Impostazioni del tema salvate')
  }

  function creaTema() {
    const nome = nuovo.nome.trim()
    if (!nome) { toast.error('Dai un nome al tema'); return }
    if (!nuovo.effetti.length) { toast.error('Scegli almeno un effetto'); return }
    const t: DefTema = { id: `p_${nuovoId()}`, nome, descrizione: nuovo.effetti.map(e => ETICHETTA_EFFETTO[e]).join(', '), effetti: nuovo.effetti, colori: nuovo.colori }
    void scrivi({ ...cfg, temi_personalizzati: [...cfg.temi_personalizzati, t] }, `Tema "${nome}" creato`).then(ok => {
      if (ok) { setScelto(t.id); setNuovo({ nome: '', effetti: [], colori: ['#d4af37', '#ffffff'] }) }
    })
  }

  function eliminaTema(t: DefTema) {
    if (!window.confirm(`Eliminare il tema "${t.nome}"? Le fasce che lo usano vengono tolte.`)) return
    void scrivi({
      ...cfg,
      tema: cfg.tema === t.id ? 'standard' : cfg.tema,
      temi_personalizzati: cfg.temi_personalizzati.filter(x => x.id !== t.id),
      programmazione: cfg.programmazione.filter(p => p.tema !== t.id),
    }, 'Tema eliminato').then(ok => { if (ok && scelto === t.id) setScelto('standard') })
  }

  if (loading) return <ScheletroTesto righe={8} />
  const temaScelto = temi.find(t => t.id === scelto)

  return (
    <div className="space-y-5">
      <div className="bg-theme-bg-secondary border border-theme-border rounded-xl p-5 space-y-2">
        <h3 className="text-lg font-bold text-theme-text-primary">Tema del sito</h3>
        <p className="text-sm text-theme-text-secondary">
          Decorazioni per le feste sopra il sito. Colori, logo, struttura, prenotazioni e pagamenti non cambiano: le decorazioni non si toccano,
          non coprono i pulsanti e non compaiono nelle pagine di pagamento e firma.
        </p>
        <p className="text-sm">
          <span className="text-theme-text-muted">Sul sito adesso: </span>
          <span className="font-semibold text-theme-text-primary">{nomeDi(attivoOra.tema)}</span>
          <span className="text-theme-text-muted">
            {attivoOra.motivo === 'programmazione' ? ' (dalla programmazione automatica)' : attivoOra.motivo === 'scelta' ? (salvata.fino_a ? ` (scelto a mano, fino al ${itData(salvata.fino_a)}, poi torna Standard)` : ' (scelto a mano)') : ''}
          </span>
        </p>
      </div>

      <div className="bg-theme-bg-secondary border border-theme-border rounded-xl p-5 space-y-4">
        <h4 className="text-sm font-bold text-theme-text-primary">Scegli il tema</h4>
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-2">
          {temi.map(t => (
            <button key={t.id} onClick={() => setScelto(t.id)}
              className={`text-left p-3 rounded-lg border transition-colors ${scelto === t.id ? 'border-dr7-gold bg-dr7-gold/10' : 'border-theme-border hover:bg-theme-bg-hover'}`}>
              <span className="flex gap-1 mb-1.5">
                {(t.colori.length ? t.colori : ['#555']).slice(0, 5).map((c, i) => <span key={i} className="w-3 h-3 rounded-full border border-black/20" style={{ background: c }} />)}
              </span>
              <span className="block text-sm font-medium text-theme-text-primary">{t.nome}</span>
              <span className="block text-[11px] text-theme-text-muted leading-tight">{t.descrizione}</span>
              {attivoOra.tema === t.id && <span className="block text-[10px] text-green-600 dark:text-green-400 mt-1">Sul sito adesso</span>}
            </button>
          ))}
        </div>

        <div>
          <p className="text-xs text-theme-text-muted mb-1">Anteprima di "{temaScelto?.nome || scelto}" (come appare sopra il sito, con intensita' e animazioni attuali)</p>
          <Anteprima tema={temaScelto} intensita={cfg.intensita} animato={cfg.animazioni} />
          <a href={`${SITO}/?tema=${encodeURIComponent(scelto)}`} target="_blank" rel="noreferrer" className="inline-block mt-2 text-xs underline text-theme-text-secondary">
            Apri l'anteprima sul sito vero (la vedi solo tu, finche' non pubblichi)
          </a>
        </div>

        {!readOnly && (
          <div className="flex flex-wrap items-end gap-3">
            <label className="text-xs text-theme-text-muted">
              Fino a (facoltativo, poi torna Standard)
              <input type="datetime-local" className={inputCls} value={fino} onChange={e => setFino(e.target.value)} />
            </label>
            <button onClick={pubblica} disabled={saving} className="px-4 py-2 rounded-lg text-sm font-medium bg-dr7-gold text-white hover:opacity-90 disabled:opacity-50">
              Pubblica "{temaScelto?.nome || scelto}"
            </button>
            <button onClick={standard} disabled={saving} className="px-4 py-2 rounded-lg text-sm border border-theme-border text-theme-text-primary hover:bg-theme-bg-hover disabled:opacity-50">
              Torna a Standard
            </button>
          </div>
        )}
      </div>

      <div className="bg-theme-bg-secondary border border-theme-border rounded-xl p-5 space-y-4">
        <h4 className="text-sm font-bold text-theme-text-primary">Effetti</h4>
        <label className="block text-sm text-theme-text-primary">
          Intensita' delle decorazioni: <span className="font-semibold">{['', 'Leggera', 'Bassa', 'Media', 'Alta', 'Piena'][cfg.intensita]}</span>
          <input type="range" min={1} max={5} step={1} value={cfg.intensita} disabled={readOnly}
            onChange={e => setCfg(c => ({ ...c, intensita: Number(e.target.value) }))} className="w-full accent-[#d4af37]" />
        </label>
        <label className="flex items-center gap-2 text-sm text-theme-text-primary">
          <input type="checkbox" checked={cfg.animazioni} disabled={readOnly} onChange={e => setCfg(c => ({ ...c, animazioni: e.target.checked }))} />
          Animazioni (spento = decorazioni ferme)
        </label>
        <label className="flex items-center gap-2 text-sm text-theme-text-primary">
          <input type="checkbox" checked={cfg.su_telefono} disabled={readOnly} onChange={e => setCfg(c => ({ ...c, su_telefono: e.target.checked }))} />
          Mostra anche sul telefono
        </label>
        <p className="text-xs text-theme-text-muted">Chi ha "riduci movimento" attivo nel telefono vede le decorazioni ferme. Quando la scheda del sito non e' visibile l'animazione si ferma.</p>
      </div>

      <div className="bg-theme-bg-secondary border border-theme-border rounded-xl p-5 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h4 className="text-sm font-bold text-theme-text-primary">Programmazione automatica</h4>
          <label className="flex items-center gap-2 text-sm text-theme-text-primary">
            <input type="checkbox" checked={cfg.automatico} disabled={readOnly} onChange={e => setCfg(c => ({ ...c, automatico: e.target.checked }))} />
            Accesa
          </label>
        </div>
        <p className="text-xs text-theme-text-muted">
          Ogni fascia mette il suo tema dal giorno e ora di inizio fino alla fine (ora di Roma), poi il sito torna alla scelta a mano o a Standard.
          Con la programmazione accesa, una fascia in corso vince sulla scelta a mano.
        </p>
        {cfg.programmazione.length === 0 && <p className="text-sm text-theme-text-muted">Nessuna fascia.</p>}
        {cfg.programmazione.map(p => {
          const inCorso = p.da <= adessoRoma() && adessoRoma() < p.a
          const passata = p.a <= adessoRoma()
          return (
            <div key={p.id} className={`grid grid-cols-1 md:grid-cols-[1.2fr_1fr_1fr_auto] gap-2 items-center border-t border-theme-border pt-2 ${passata ? 'opacity-50' : ''}`}>
              <select className={inputCls} value={p.tema} disabled={readOnly} onChange={e => cambiaFascia(p.id, 'tema', e.target.value)}>
                {temi.filter(t => t.id !== 'standard').map(t => <option key={t.id} value={t.id}>{t.nome}</option>)}
              </select>
              <input type="datetime-local" className={inputCls} value={p.da} disabled={readOnly} onChange={e => cambiaFascia(p.id, 'da', e.target.value)} />
              <input type="datetime-local" className={inputCls} value={p.a} disabled={readOnly} onChange={e => cambiaFascia(p.id, 'a', e.target.value)} />
              <div className="flex items-center gap-2 text-xs">
                {inCorso && <span className="text-green-600 dark:text-green-400">In corso</span>}
                {passata && <span className="text-theme-text-muted">Finita</span>}
                {!readOnly && <button className="text-red-600 hover:underline" onClick={() => setCfg(c => ({ ...c, programmazione: c.programmazione.filter(x => x.id !== p.id) }))}>Togli</button>}
              </div>
            </div>
          )
        })}
        {!readOnly && (
          <div className="flex flex-wrap gap-2 pt-1">
            <button className="px-3 py-1.5 rounded-lg text-xs border border-theme-border text-theme-text-primary hover:bg-theme-bg-hover"
              onClick={() => {
                const oggi = adessoRoma().slice(0, 10)
                setCfg(c => ({ ...c, programmazione: [...c.programmazione, { id: nuovoId(), tema: scelto !== 'standard' ? scelto : 'natale', da: `${oggi}T00:00`, a: `${oggi}T23:59` }] }))
              }}>
              Aggiungi fascia
            </button>
            <button className="px-3 py-1.5 rounded-lg text-xs border border-theme-border text-theme-text-primary hover:bg-theme-bg-hover" onClick={proponi}>
              Proponi il calendario delle feste
            </button>
          </div>
        )}
      </div>

      {!readOnly && (
        <div className="flex justify-end">
          <button onClick={salvaImpostazioni} disabled={saving || !modificato} className="px-4 py-2 rounded-lg text-sm font-medium bg-dr7-gold text-white hover:opacity-90 disabled:opacity-50">
            {saving ? 'Salvataggio...' : modificato ? 'Salva effetti e programmazione' : 'Tutto salvato'}
          </button>
        </div>
      )}

      {!readOnly && (
        <div className="bg-theme-bg-secondary border border-theme-border rounded-xl p-5 space-y-3">
          <h4 className="text-sm font-bold text-theme-text-primary">Nuovo tema</h4>
          <p className="text-xs text-theme-text-muted">Per una ricorrenza che non c'e': un nome, gli effetti e i colori. Poi si sceglie e si programma come gli altri.</p>
          <input className={inputCls} placeholder="Nome (es. Festa di Sant'Efisio)" value={nuovo.nome} maxLength={40} onChange={e => setNuovo(n => ({ ...n, nome: e.target.value }))} />
          <div className="flex flex-wrap gap-2">
            {EFFETTI.map(e => (
              <button key={e} onClick={() => setNuovo(n => ({ ...n, effetti: n.effetti.includes(e) ? n.effetti.filter(x => x !== e) : [...n.effetti, e] }))}
                className={`px-2 py-1 rounded border text-xs ${nuovo.effetti.includes(e) ? 'border-dr7-gold text-theme-text-primary bg-dr7-gold/10' : 'border-theme-border text-theme-text-secondary'}`}>
                {ETICHETTA_EFFETTO[e]}
              </button>
            ))}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-xs text-theme-text-muted">Colori:</span>
            {nuovo.colori.map((c, i) => (
              <span key={i} className="flex items-center gap-1">
                <input type="color" value={c} onChange={e => setNuovo(n => ({ ...n, colori: n.colori.map((x, j) => j === i ? e.target.value : x) }))} className="w-8 h-8 rounded border border-theme-border bg-transparent" />
                {nuovo.colori.length > 1 && <button className="text-xs text-red-600" onClick={() => setNuovo(n => ({ ...n, colori: n.colori.filter((_, j) => j !== i) }))}>x</button>}
              </span>
            ))}
            {nuovo.colori.length < 5 && <button className="text-xs underline text-theme-text-secondary" onClick={() => setNuovo(n => ({ ...n, colori: [...n.colori, '#ffffff'] }))}>+ colore</button>}
          </div>
          {nuovo.effetti.length > 0 && <Anteprima tema={{ id: 'anteprima', nome: nuovo.nome, descrizione: '', effetti: nuovo.effetti, colori: nuovo.colori }} intensita={cfg.intensita} animato={cfg.animazioni} />}
          <div className="flex justify-end">
            <button onClick={creaTema} disabled={saving} className="px-4 py-2 rounded-lg text-sm font-medium bg-dr7-gold text-white hover:opacity-90 disabled:opacity-50">Crea tema</button>
          </div>
          {cfg.temi_personalizzati.length > 0 && (
            <div className="space-y-1 pt-2 border-t border-theme-border">
              {cfg.temi_personalizzati.map(t => (
                <div key={t.id} className="flex items-center justify-between text-sm">
                  <span className="text-theme-text-primary">{t.nome} <span className="text-xs text-theme-text-muted">· {t.descrizione}</span></span>
                  <button className="text-xs text-red-600 hover:underline" onClick={() => eliminaTema(t)}>Elimina</button>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
      <p className="text-[11px] text-theme-text-muted">Temi di base: {TEMI.length - 1} feste + Standard.</p>
    </div>
  )
}
