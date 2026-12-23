import { useEffect, useState } from 'react'
import toast from 'react-hot-toast'
import { supabase } from '../../../supabaseClient'
import { ScheletroTesto } from '../../../components/Scheletro'
import {
  ETICHETTA_MODO_SEDE,
  leggiRegoleTimbratura,
  posizioneAttuale,
  type ModoTimbraturaSede,
  type ReteTimbratura,
} from '../../../utils/timbratura'

/**
 * Centralina Pro > Timbratura in sede (18/12/2026, direzione): "Mettiamo
 * tutte e 2 cosi' scegliamo quello migliore. Entro 10 metri dalla sede".
 *
 * WiFi: il browser non puo' leggere il nome della rete, quindi la rete si
 * riconosce dall'indirizzo IP pubblico della connessione della sede. Si
 * autorizza stando collegati al WiFi della sede e premendo il pulsante.
 * GPS: la posizione della sede si prende stando in sede ("Usa la mia posizione").
 *
 * Il controllo vero lo fa timbra() nel database; qui si salvano solo le regole
 * (tabella timbratura_regole, scrive solo chi corregge gli orari).
 */
const MODI = Object.keys(ETICHETTA_MODO_SEDE) as ModoTimbraturaSede[]
const usaWifi = (m: ModoTimbraturaSede) => m === 'wifi' || m === 'wifi_o_gps' || m === 'wifi_e_gps'
const usaGps = (m: ModoTimbraturaSede) => m === 'gps' || m === 'wifi_o_gps' || m === 'wifi_e_gps'
const numero = (v: string) => Number(v.trim().replace(',', '.'))

interface Rifiuto {
  id: string
  operatore: string | null
  rete: string | null
  distanza_m: number | null
  precisione_m: number | null
  motivo: string | null
  creato_il: string
  tipo?: string | null
  approvato_il?: string | null
}
const ETICHETTA_TIPO: Record<string, string> = {
  entrata: 'Entrata', pausa_inizio: 'Inizio pausa', pausa_fine: 'Fine pausa', uscita: 'Uscita',
}
const quando = (iso: string) => new Date(iso).toLocaleString('it-IT', {
  timeZone: 'Europe/Rome', day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false,
})

export default function TimbraturaSedeSection({ readOnly = false }: { readOnly?: boolean }) {
  const [loading, setLoading] = useState(true)
  const [attiva, setAttiva] = useState(false)
  const [saving, setSaving] = useState(false)
  const [lavoro, setLavoro] = useState<string | null>(null)
  const [esito, setEsito] = useState<string | null>(null)

  const [modo, setModo] = useState<ModoTimbraturaSede>('spento')
  const [reti, setReti] = useState<ReteTimbratura[]>([])
  const [lat, setLat] = useState('')
  const [lng, setLng] = useState('')
  const [raggio, setRaggio] = useState('10')
  // 21/12/2026: ritardo del promemoria WhatsApp (migrazione 20261221_orari_operatori). null = colonna assente.
  const [ritardo, setRitardo] = useState<string | null>(null)
  // 21/12/2026: ultime timbrature rifiutate (tabella timbratura_rifiuti, migrazione 20261221).
  const [rifiuti, setRifiuti] = useState<Rifiuto[]>([])
  // 22/12/2026 (direzione): la rete di QUESTO dispositivo, come la lista WiFi del computer.
  const [miaRete, setMiaRete] = useState<string | null>(null)

  useEffect(() => {
    void (async () => {
      const r = await leggiRegoleTimbratura()
      if (r) {
        setModo(r.modo)
        setReti(r.reti)
        setLat(r.sede_lat != null ? String(r.sede_lat) : '')
        setLng(r.sede_lng != null ? String(r.sede_lng) : '')
        setRaggio(String(r.raggio_m))
        setAttiva(true)
        const { data: rit, error: errRit } = await supabase
          .from('timbratura_regole').select('promemoria_ritardo_min').eq('id', 'main').maybeSingle()
        if (!errRit && rit) setRitardo(String((rit as { promemoria_ritardo_min: number | null }).promemoria_ritardo_min ?? 5))
        const { data } = await supabase
          .from('timbratura_rifiuti')
          .select('*')
          .order('creato_il', { ascending: false })
          .limit(15)
        setRifiuti((data || []) as Rifiuto[])
        const { data: mia } = await supabase.rpc('timbratura_mia_rete')
        if (typeof mia === 'string' && mia) setMiaRete(mia)
      }
      setLoading(false)
    })()
  }, [])

  // 22/12/2026 (direzione): "Autorizza questa rete" salvava solo premendo Salva in fondo:
  // la rete restava non autorizzata. Adesso le reti si salvano subito.
  async function salvaReti(nuove: ReteTimbratura[], messaggio: string) {
    const { data, error } = await supabase.from('timbratura_regole').update({ reti: nuove }).eq('id', 'main').select('id')
    if (error) { toast.error('Errore: ' + error.message); return false }
    if (!data?.length) { toast.error('Solo la direzione può cambiare le reti'); return false }
    setReti(nuove)
    toast.success(messaggio)
    return true
  }

  async function approvaRifiuto(x: Rifiuto) {
    const tipo = x.tipo ? ETICHETTA_TIPO[x.tipo] || x.tipo : 'timbratura'
    if (!window.confirm(`Registrare ${tipo} di ${x.operatore || 'operatore'} alle ${quando(x.creato_il)}?`)) return
    setLavoro('approva:' + x.id)
    try {
      const { error } = await supabase.rpc('timbratura_approva_rifiuto', { p_id: x.id })
      if (error) throw error
      setRifiuti(rs => rs.map(r => r.id === x.id ? { ...r, approvato_il: new Date().toISOString() } : r))
      toast.success(`${tipo} registrata alle ${quando(x.creato_il)}`)
    } catch (e) {
      const msg = (e as { message?: string; code?: string })
      toast.error(msg.code === 'PGRST202' ? 'Manca la migrazione 20261222_timbratura_approva.sql' : 'Errore: ' + (msg.message || 'riprova'))
    } finally {
      setLavoro(null)
    }
  }

  async function autorizzaRete() {
    setLavoro('rete')
    try {
      const { data, error } = await supabase.rpc('timbratura_mia_rete')
      if (error) throw error
      const rete = typeof data === 'string' ? data : ''
      if (!rete) { toast.error('Rete non riconosciuta. Riprova.'); return }
      setMiaRete(rete)
      if (reti.some(r => r.rete === rete)) { toast('Questa rete è già autorizzata'); return }
      const nome = window.prompt('Nome di questa rete (es. DR7hall)', 'DR7hall')
      if (nome === null) return
      await salvaReti([...reti, { rete, nome: nome.trim() || 'WiFi sede', aggiunta_il: new Date().toISOString() }], 'Rete autorizzata e salvata')
    } catch (e) {
      toast.error('Errore: ' + ((e as { message?: string })?.message || 'riprova'))
    } finally {
      setLavoro(null)
    }
  }

  // 23/12/2026 (direzione, vocali 22/12 22:51 e 23:24): "inserire direttamente
  // la rete che voglio io", anche da un altro posto. Un sito non vede i nomi dei
  // WiFi, ma la rete si riconosce dal suo indirizzo internet: si scrive qui
  // (es. letto dalla pagina del modem, o dalla riga di una timbratura rifiutata).
  async function aggiungiReteAMano() {
    const ip = window.prompt("Indirizzo internet (IP pubblico) della rete da autorizzare.\nEs. 151.12.34.56 oppure 2a01:e11:1234:5678::1\n\nLo trovi nella pagina del modem di quel posto, oppure nella riga di una timbratura rifiutata fatta da li'.")
    if (ip === null) return
    const v = ip.trim().replace(/\/\d+$/, '')
    let rete = ''
    const v4 = v.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/)
    if (v4 && v4.slice(1).every(n => Number(n) <= 255)) rete = `${v4.slice(1).map(Number).join('.')}/32`
    else if (/^[0-9a-f:]+$/i.test(v) && v.includes(':') && v.split(':').length <= 8) {
      // IPv6: si autorizza il blocco /64 (come fa il riconoscimento automatico).
      const [testa, coda = ''] = v.split('::')
      const a = testa ? testa.split(':') : []
      const b = coda ? coda.split(':') : []
      const pezzi = v.includes('::') ? [...a, ...Array(Math.max(0, 8 - a.length - b.length)).fill('0'), ...b] : a
      if (pezzi.length === 8 && pezzi.every(x => /^[0-9a-f]{1,4}$/i.test(x))) {
        rete = `${pezzi.slice(0, 4).map(x => parseInt(x, 16).toString(16)).join(':')}::/64`
      }
    }
    if (!rete) { toast.error('Indirizzo non valido: scrivi un IP come 151.12.34.56'); return }
    if (reti.some(r => r.rete === rete)) { toast('Questa rete è già autorizzata'); return }
    const nome = window.prompt('Nome di questa rete (es. DR7 sede 2)', '')
    if (nome === null) return
    await salvaReti([...reti, { rete, nome: nome.trim() || 'Rete aggiunta a mano', aggiunta_il: new Date().toISOString() }], 'Rete aggiunta e salvata')
  }

  async function usaMiaPosizione() {
    setLavoro('posizione')
    try {
      const p = await posizioneAttuale()
      if (!p) { toast.error('Posizione non disponibile: consenti l\'accesso alla posizione nel browser'); return }
      setLat(p.lat.toFixed(6))
      setLng(p.lng.toFixed(6))
      toast.success(`Posizione presa (precisione ${Math.round(p.precisione)} m): ricordati di salvare`)
    } finally {
      setLavoro(null)
    }
  }

  async function provaDaQui() {
    setLavoro('prova')
    setEsito(null)
    try {
      const p = await posizioneAttuale()
      const { data, error } = await supabase.rpc('timbratura_fuori_sede', {
        p_lat: p?.lat ?? null, p_lng: p?.lng ?? null, p_precisione: p?.precisione ?? null,
      })
      if (error) throw error
      const precisione = p ? ` (precisione GPS ${Math.round(p.precisione)} m)` : ''
      setEsito(data ? `Da qui NON si potrebbe timbrare: ${data}` : `Da qui si può timbrare${precisione}.`)
    } catch (e) {
      toast.error('Errore: ' + ((e as { message?: string })?.message || 'riprova'))
    } finally {
      setLavoro(null)
    }
  }

  async function save() {
    const r = Math.round(numero(raggio))
    const la = lat.trim() ? numero(lat) : null
    const lo = lng.trim() ? numero(lng) : null
    if (!(r >= 5 && r <= 5000)) { toast.error('Il raggio deve essere tra 5 e 5000 metri'); return }
    if ((la != null && !(Math.abs(la) <= 90)) || (lo != null && !(Math.abs(lo) <= 180))) { toast.error('Coordinate non valide'); return }
    if (usaWifi(modo) && reti.length === 0) { toast.error('Autorizza almeno una rete WiFi prima di attivare il controllo WiFi'); return }
    if (usaGps(modo) && (la == null || lo == null)) { toast.error('Imposta la posizione della sede prima di attivare il controllo GPS'); return }
    setSaving(true)
    try {
      const { data: { user } } = await supabase.auth.getUser()
      const { data, error } = await supabase
        .from('timbratura_regole')
        .update({
          modo, reti, sede_lat: la, sede_lng: lo, raggio_m: r,
          aggiornato_il: new Date().toISOString(),
          aggiornato_da: (user?.email || '').toLowerCase() || null,
        })
        .eq('id', 'main')
        .select('id')
      if (error) throw error
      if (!data?.length) { toast.error('Salvataggio non riuscito: solo la direzione può cambiare queste regole.'); return }
      setRaggio(String(r))
      if (ritardo !== null) {
        const minuti = Math.min(240, Math.max(0, Math.round(numero(ritardo || '0'))))
        const { error: errRit } = await supabase.from('timbratura_regole').update({ promemoria_ritardo_min: minuti }).eq('id', 'main')
        if (errRit) throw errRit
        setRitardo(String(minuti))
      }
      toast.success('Timbratura in sede salvata')
    } catch (e) {
      toast.error('Errore: ' + ((e as { message?: string })?.message || 'riprova'))
    } finally {
      setSaving(false)
    }
  }

  if (loading) return <ScheletroTesto righe={3} />
  if (!attiva) {
    return (
      <div className="bg-theme-bg-secondary border border-theme-border rounded-xl p-5">
        <h3 className="text-base font-bold text-theme-text-primary">Timbratura in sede</h3>
        <p className="text-sm text-theme-text-muted mt-1">
          Non ancora attiva: va eseguita la migrazione 20261218_timbratura_sede.sql. Fino ad allora si timbra come prima.
        </p>
      </div>
    )
  }

  const inputCls = 'w-full px-3 py-2 rounded-lg bg-theme-bg-primary border border-theme-border text-sm text-theme-text-primary disabled:opacity-60'
  const btnSec = 'px-3 py-2 rounded-lg text-sm font-medium border border-theme-border text-theme-text-primary hover:bg-theme-bg-hover disabled:opacity-50'

  return (
    <div className="bg-theme-bg-secondary border border-theme-border rounded-xl p-5 space-y-6">
      <div>
        <h3 className="text-base font-bold text-theme-text-primary">Timbratura in sede</h3>
        <p className="text-sm text-theme-text-muted mt-1">
          I pulsanti Entrata, Pausa e Uscita funzionano solo in sede. Il controllo lo fa il server: dal telefono non si aggira.
        </p>
      </div>

      <label className="block max-w-md">
        <span className="block text-xs font-medium text-theme-text-secondary mb-1">Controllo attivo</span>
        <select value={modo} disabled={readOnly} onChange={e => setModo(e.target.value as ModoTimbraturaSede)} className={inputCls}>
          {MODI.map(m => <option key={m} value={m}>{ETICHETTA_MODO_SEDE[m]}</option>)}
        </select>
      </label>

      <div className="space-y-3">
        <div>
          <h4 className="text-sm font-semibold text-theme-text-primary">Reti WiFi autorizzate</h4>
          <p className="text-xs text-theme-text-muted mt-1">
            Collegati al WiFi della sede (non ai dati mobili) e premi "Autorizza questa rete": si salva subito. Un sito non può leggere il nome
            del WiFi (DR7hall): la rete si riconosce dalla linea internet della sede, e il nome lo scrivi tu. Se un telefono non passa,
            la sua rete compare sotto in "Timbrature rifiutate" e la autorizzi da lì.
          </p>
        </div>
        <div className="rounded-lg border border-theme-border divide-y divide-theme-border max-w-xl">
          <div className="flex items-center gap-3 px-3 py-2 text-sm bg-theme-bg-primary rounded-t-lg">
            <span className={`w-2 h-2 rounded-full ${miaRete && reti.some(r => r.rete === miaRete) ? 'bg-emerald-500' : 'bg-zinc-400 dark:bg-zinc-500'}`} />
            <span className="text-theme-text-secondary">Questo dispositivo:</span>
            <span className="text-theme-text-primary font-medium">
              {!miaRete ? 'rete non letta' : reti.find(r => r.rete === miaRete)?.nome || 'rete NON autorizzata'}
            </span>
            {miaRete && <span className="font-mono text-xs text-theme-text-muted ml-auto">{miaRete}</span>}
          </div>
          {reti.length === 0 && <p className="px-3 py-2 text-sm text-theme-text-muted">Nessuna rete autorizzata.</p>}
          {reti.map(r => (
            <div key={r.rete} className="flex items-center gap-3 px-3 py-2 text-sm">
              <span className="text-theme-text-primary font-medium">{r.nome || 'Rete'}</span>
              {r.rete === miaRete && <span className="text-xs font-medium text-emerald-700 dark:text-emerald-400">Connesso</span>}
              <span className="font-mono text-xs text-theme-text-muted">{r.rete}</span>
              {!readOnly && (
                <button
                  onClick={() => { if (window.confirm(`Togliere la rete "${r.nome || r.rete}"?`)) void salvaReti(reti.filter(x => x.rete !== r.rete), 'Rete tolta') }}
                  className="ml-auto text-xs text-red-600 dark:text-red-400 hover:underline">
                  Rimuovi
                </button>
              )}
            </div>
          ))}
        </div>
        {!readOnly && (
          <div className="flex flex-wrap gap-2">
            <button onClick={autorizzaRete} disabled={lavoro !== null} className={btnSec}>
              {lavoro === 'rete' ? 'Lettura rete...' : 'Autorizza questa rete'}
            </button>
            <button onClick={() => void aggiungiReteAMano()} disabled={lavoro !== null} className={btnSec}>
              Aggiungi rete a mano (da un altro posto)
            </button>
          </div>
        )}
      </div>

      <div className="space-y-3">
        <div>
          <h4 className="text-sm font-semibold text-theme-text-primary">Timbrature rifiutate</h4>
          <p className="text-xs text-theme-text-muted mt-1">
            Le ultime timbrature non registrate. Se la persona era davvero in sede: "Approva" la registra all'ora in cui
            ha premuto il pulsante; "Autorizza questa rete" fa passare il suo telefono dalla prossima volta.
          </p>
        </div>
        {rifiuti.length === 0 && <p className="text-sm text-theme-text-muted">Nessuna timbratura rifiutata.</p>}
        {rifiuti.map(x => {
          const giaAutorizzata = !!x.rete && reti.some(r => r.rete === x.rete)
          return (
            <div key={x.id} className="rounded-lg border border-theme-border p-3 text-sm space-y-1">
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                <span className="font-medium text-theme-text-primary">{x.operatore || 'Operatore'}</span>
                {x.tipo && <span className="text-xs font-medium text-theme-text-secondary">{ETICHETTA_TIPO[x.tipo] || x.tipo}</span>}
                <span className="text-xs text-theme-text-muted">{quando(x.creato_il)}</span>
                {x.rete && <span className="font-mono text-xs text-theme-text-muted">{x.rete}</span>}
                <span className="ml-auto flex items-center gap-3">
                  {!readOnly && x.rete && (
                    giaAutorizzata
                      ? <span className="text-xs text-theme-text-muted">Rete autorizzata</span>
                      : <button
                          onClick={() => {
                            const nome = window.prompt('Nome di questa rete (es. DR7hall)', 'DR7hall')
                            if (nome === null) return
                            void salvaReti([...reti, { rete: x.rete as string, nome: nome.trim() || 'WiFi sede', aggiunta_il: new Date().toISOString() }], 'Rete autorizzata e salvata')
                          }}
                          className="text-xs font-medium text-theme-text-primary underline">
                          Autorizza questa rete
                        </button>
                  )}
                  {!readOnly && (x.approvato_il
                    ? <span className="text-xs font-medium text-emerald-700 dark:text-emerald-400">Approvata</span>
                    : <button
                        onClick={() => void approvaRifiuto(x)}
                        disabled={lavoro !== null}
                        className="px-2 py-1 rounded-md text-xs font-medium border border-theme-border text-theme-text-primary hover:bg-theme-bg-hover disabled:opacity-50">
                        {lavoro === 'approva:' + x.id ? 'Registro...' : 'Approva'}
                      </button>
                  )}
                </span>
              </div>
              {x.motivo && <p className="text-xs text-theme-text-secondary">{x.motivo}</p>}
            </div>
          )
        })}
      </div>

      <div className="space-y-3">
        <div>
          <h4 className="text-sm font-semibold text-theme-text-primary">Posizione della sede</h4>
          <p className="text-xs text-theme-text-muted mt-1">
            Stai in sede e premi "Usa la mia posizione attuale". Al chiuso il GPS del telefono sbaglia spesso di 10-30 metri:
            per questo alla distanza si toglie la precisione del telefono (fino a 25 m). Se qualcuno in sede non riesce ancora a timbrare, allarga il raggio.
          </p>
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 max-w-2xl">
          <label className="block">
            <span className="block text-xs font-medium text-theme-text-secondary mb-1">Latitudine</span>
            <input type="text" inputMode="decimal" value={lat} disabled={readOnly} onChange={e => setLat(e.target.value.replace(/[^\d.,-]/g, ''))} className={inputCls} />
          </label>
          <label className="block">
            <span className="block text-xs font-medium text-theme-text-secondary mb-1">Longitudine</span>
            <input type="text" inputMode="decimal" value={lng} disabled={readOnly} onChange={e => setLng(e.target.value.replace(/[^\d.,-]/g, ''))} className={inputCls} />
          </label>
          <label className="block">
            <span className="block text-xs font-medium text-theme-text-secondary mb-1">Raggio massimo (metri)</span>
            <input type="text" inputMode="numeric" value={raggio} disabled={readOnly} onChange={e => setRaggio(e.target.value.replace(/\D/g, ''))} className={inputCls} />
          </label>
          {ritardo !== null && (
            <label className="block">
              <span className="block text-xs font-medium text-theme-text-secondary mb-1">Promemoria WhatsApp: minuti dopo inizio/fine orario</span>
              <input type="text" inputMode="numeric" value={ritardo} disabled={readOnly} onChange={e => setRitardo(e.target.value.replace(/\D/g, ''))} className={inputCls} />
            </label>
          )}
        </div>
        {!readOnly && (
          <button onClick={usaMiaPosizione} disabled={lavoro !== null} className={btnSec}>
            {lavoro === 'posizione' ? 'Lettura posizione...' : 'Usa la mia posizione attuale'}
          </button>
        )}
      </div>

      <div className="space-y-2">
        <button onClick={provaDaQui} disabled={lavoro !== null} className={btnSec}>
          {lavoro === 'prova' ? 'Verifica...' : 'Prova da qui'}
        </button>
        <p className="text-xs text-theme-text-muted">Controlla con le regole salvate se da questo telefono, adesso, si potrebbe timbrare. Non registra nulla.</p>
        {esito && <p className="text-sm text-theme-text-primary">{esito}</p>}
      </div>

      {!readOnly && (
        <div className="flex justify-end">
          <button onClick={save} disabled={saving} className="px-4 py-2 rounded-lg text-sm font-medium bg-dr7-gold text-white hover:opacity-90 disabled:opacity-50">
            {saving ? 'Salvataggio...' : 'Salva'}
          </button>
        </div>
      )}
    </div>
  )
}
