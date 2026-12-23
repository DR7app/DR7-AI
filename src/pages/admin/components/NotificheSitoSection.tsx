import { useCallback, useEffect, useState } from 'react'
import toast from 'react-hot-toast'
import { supabase } from '../../../supabaseClient'
import { ScheletroTesto } from '../../../components/Scheletro'

/**
 * Centralina Pro > Notifiche sito (22/12/2026, direzione, vocale 21/12 21:10):
 * "il sito deve funzionare come un'app". Qui si accende o spegne ogni tipo di
 * avviso che il sito mostra (e manda sul telefono a chi l'ha attivato), si
 * scrive una notizia a mano e si vedono le ultime novita'.
 *
 * Interruttori in `centralina_pro_config.config.notifiche_sito` (riga 'main'),
 * salvati come le altre sezioni: rilettura fresca, solo la propria chiave.
 * Novita' nella tabella sito_novita (migrazione 20261222_novita_sito.sql).
 */
const CHIAVE = 'notifiche_sito'

type Interruttori = Record<'novita' | 'auto_nuova' | 'promo' | 'prezzo_giu' | 'manuale' | 'appena_prenotato' | 'urgenze' | 'push', boolean>
const BASE: Interruttori = { novita: true, auto_nuova: true, promo: true, prezzo_giu: true, manuale: true, appena_prenotato: true, urgenze: true, push: true }

const VOCI: { k: keyof Interruttori; label: string; aiuto: string }[] = [
  { k: 'novita', label: 'Finestra "Novita DR7" all\'ingresso', aiuto: 'Chi entra vede le novita che non ha ancora visto.' },
  { k: 'auto_nuova', label: 'Auto nuova in flotta', aiuto: 'Automatica quando si aggiunge un veicolo.' },
  { k: 'promo', label: 'Nuova promozione', aiuto: 'Automatica quando una promo diventa visibile sul sito.' },
  { k: 'prezzo_giu', label: 'Prezzo sceso', aiuto: 'Automatica quando il prezzo al giorno di un\'auto scende.' },
  { k: 'manuale', label: 'Notizie scritte qui', aiuto: 'Quelle create con "Nuova notizia" qui sotto.' },
  { k: 'appena_prenotato', label: '"Qualcuno ha appena prenotato..."', aiuto: 'Dalle prenotazioni delle ultime 48 ore (solo il nome dell\'auto).' },
  { k: 'urgenze', label: 'Urgenze dal calendario', aiuto: '"Restano solo 2 giorni liberi", "libera solo dal 12 al 14": prossimi 45 giorni.' },
  { k: 'push', label: 'Notifiche sul telefono', aiuto: 'Per i clienti iscritti si attivano da sole al primo tocco sul sito (il browser chiede il permesso una volta). Invio delle novita a loro e a chi ha l\'app DR7.' },
]

const TIPO_LABEL: Record<string, string> = { auto_nuova: 'Auto nuova', promo: 'Promo', prezzo_giu: 'Prezzo sceso', prevendita: 'Prevendita', manuale: 'Notizia' }

interface Novita { id: string; tipo: string; titolo: string; testo: string | null; link: string | null; attiva: boolean; creata_il: string; push_inviata_il: string | null; push_esito: string | null }

const quando = (iso: string) => new Date(iso).toLocaleString('it-IT', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false, timeZone: 'Europe/Rome' })
const inputCls = 'w-full px-3 py-2 rounded-lg bg-theme-bg-primary border border-theme-border text-sm text-theme-text-primary disabled:opacity-60'

export default function NotificheSitoSection({ readOnly = false }: { readOnly?: boolean }) {
  const [loading, setLoading] = useState(true)
  const [letta, setLetta] = useState(false)
  const [saving, setSaving] = useState(false)
  const [interruttori, setInterruttori] = useState<Interruttori>(BASE)
  const [novita, setNovita] = useState<Novita[]>([])
  const [iscritti, setIscritti] = useState<number | null>(null)
  const [mancaMigrazione, setMancaMigrazione] = useState(false)
  const [nuova, setNuova] = useState({ titolo: '', testo: '', link: '' })

  const caricaNovita = useCallback(async () => {
    const { data, error } = await supabase
      .from('sito_novita')
      .select('id, tipo, titolo, testo, link, attiva, creata_il, push_inviata_il, push_esito')
      .order('creata_il', { ascending: false })
      .limit(20)
    if (error) { setMancaMigrazione(true); return }
    setMancaMigrazione(false)
    setNovita((data || []) as Novita[])
    const c = await supabase.rpc('sito_push_conteggio')
    if (!c.error) setIscritti(Number(c.data) || 0)
  }, [])

  useEffect(() => {
    void (async () => {
      const { data, error } = await supabase.from('centralina_pro_config').select('config').eq('id', 'main').maybeSingle()
      if (error) toast.error('Errore nel caricamento: ' + error.message)
      else {
        const o = (((data?.config as Record<string, unknown>) || {})[CHIAVE] || {}) as Record<string, unknown>
        const out = { ...BASE }
        for (const k of Object.keys(out) as (keyof Interruttori)[]) if (typeof o[k] === 'boolean') out[k] = o[k] as boolean
        setInterruttori(out)
        setLetta(true)
      }
      await caricaNovita()
      setLoading(false)
    })()
  }, [caricaNovita])

  async function salva() {
    setSaving(true)
    try {
      const { data: fresh, error: erroreLettura } = await supabase.from('centralina_pro_config').select('config').eq('id', 'main').maybeSingle()
      if (erroreLettura || !fresh?.config) { toast.error('Salvataggio annullato: impossibile rileggere la configurazione. Riprova.'); return }
      const { data, error } = await supabase
        .from('centralina_pro_config')
        .update({ config: { ...(fresh.config as Record<string, unknown>), [CHIAVE]: interruttori } })
        .eq('id', 'main')
        .select('id')
      if (error) throw error
      if (!data?.length) { toast.error('Salvataggio non riuscito: nessuna riga aggiornata (permessi?).'); return }
      toast.success('Notifiche sito salvate')
    } catch (e) {
      toast.error('Errore: ' + ((e as { message?: string })?.message || 'riprova'))
    } finally {
      setSaving(false)
    }
  }

  async function pubblica() {
    const titolo = nuova.titolo.trim()
    if (!titolo) { toast.error('Scrivi almeno il titolo'); return }
    const link = nuova.link.trim()
    if (link && !link.startsWith('/') && !/^https:\/\//.test(link)) { toast.error('Il link deve iniziare con / (pagina del sito) o https://'); return }
    if (!window.confirm(`Pubblicare "${titolo}"? Compare a chi entra nel sito${interruttori.push ? ' e parte come notifica sul telefono a chi le ha attivate' : ''}.`)) return
    const { data: sess } = await supabase.auth.getSession()
    const { error } = await supabase.from('sito_novita').insert({
      tipo: 'manuale', titolo: titolo.slice(0, 200), testo: nuova.testo.trim().slice(0, 600) || null,
      link: link || null, creata_da: sess.session?.user?.email || null,
    })
    if (error) { toast.error('Non pubblicata: ' + error.message); return }
    toast.success('Notizia pubblicata')
    setNuova({ titolo: '', testo: '', link: '' })
    await caricaNovita()
  }

  async function cambiaAttiva(n: Novita) {
    const { error } = await supabase.from('sito_novita').update({ attiva: !n.attiva }).eq('id', n.id)
    if (error) { toast.error('Errore: ' + error.message); return }
    await caricaNovita()
  }

  if (loading) return <ScheletroTesto righe={4} />
  if (!letta) return <p className="text-sm text-red-600 dark:text-red-400">Configurazione non letta. Ricarica la pagina.</p>

  return (
    <div className="space-y-5">
      <div className="bg-theme-bg-secondary border border-theme-border rounded-xl p-5 space-y-4">
        <div>
          <h3 className="text-base font-bold text-theme-text-primary">Notifiche sito</h3>
          <p className="text-sm text-theme-text-muted mt-1">
            Il sito come un'app: novita all'ingresso, avvisi di urgenza presi dal calendario vero e notifiche sul telefono.
            {iscritti !== null && <> Iscritti alle notifiche dal sito: <strong className="text-theme-text-primary">{iscritti}</strong>.</>}
          </p>
          {mancaMigrazione && <p className="text-sm text-amber-700 dark:text-amber-300 mt-2">Manca la migrazione 20261222_novita_sito.sql: finche' non si esegue il sito non mostra nulla.</p>}
        </div>
        <div className="space-y-2">
          {VOCI.map(v => (
            <label key={v.k} className="flex items-start gap-3 text-sm">
              <input type="checkbox" className="mt-1" disabled={readOnly} checked={interruttori[v.k]}
                onChange={e => setInterruttori(i => ({ ...i, [v.k]: e.target.checked }))} />
              <span>
                <span className="text-theme-text-primary font-medium">{v.label}</span>
                <span className="block text-xs text-theme-text-muted">{v.aiuto}</span>
              </span>
            </label>
          ))}
        </div>
        {!readOnly && (
          <div className="flex justify-end">
            <button onClick={salva} disabled={saving} className="px-4 py-2 rounded-lg text-sm font-medium bg-dr7-gold text-white hover:opacity-90 disabled:opacity-50">
              {saving ? 'Salvataggio...' : 'Salva'}
            </button>
          </div>
        )}
      </div>

      {!readOnly && (
        <div className="bg-theme-bg-secondary border border-theme-border rounded-xl p-5 space-y-3">
          <h4 className="text-sm font-bold text-theme-text-primary">Nuova notizia</h4>
          <p className="text-xs text-theme-text-muted">Per tutto quello che non e' automatico: biglietti, eventi, un'offerta lampo.</p>
          <input className={inputCls} placeholder="Titolo (es. Biglietti lotteria: ultimi 20)" value={nuova.titolo} onChange={e => setNuova(n => ({ ...n, titolo: e.target.value }))} maxLength={200} />
          <textarea className={inputCls} rows={2} placeholder="Testo (opzionale)" value={nuova.testo} onChange={e => setNuova(n => ({ ...n, testo: e.target.value }))} maxLength={600} />
          <input className={inputCls} placeholder="Link (opzionale, es. /prevendite)" value={nuova.link} onChange={e => setNuova(n => ({ ...n, link: e.target.value }))} />
          <div className="flex justify-end">
            <button onClick={pubblica} disabled={mancaMigrazione} className="px-4 py-2 rounded-lg text-sm font-medium bg-dr7-gold text-white hover:opacity-90 disabled:opacity-50">Pubblica</button>
          </div>
        </div>
      )}

      {novita.length > 0 && (
        <div className="bg-theme-bg-secondary border border-theme-border rounded-xl p-5 space-y-2">
          <h4 className="text-sm font-bold text-theme-text-primary">Ultime novita</h4>
          {novita.map(n => (
            <div key={n.id} className="flex items-start justify-between gap-3 border-t border-theme-border pt-2 text-sm">
              <div className="min-w-0">
                <p className={`font-medium ${n.attiva ? 'text-theme-text-primary' : 'text-theme-text-muted line-through'}`}>{n.titolo}</p>
                <p className="text-xs text-theme-text-muted">
                  {TIPO_LABEL[n.tipo] || n.tipo} · {quando(n.creata_il)}
                  {n.push_inviata_il ? ` · notifica: ${n.push_esito || 'inviata'}` : ' · notifica: in attesa'}
                </p>
              </div>
              {!readOnly && (
                <button onClick={() => cambiaAttiva(n)} className="text-xs text-theme-text-secondary hover:underline shrink-0">
                  {n.attiva ? 'Nascondi' : 'Mostra'}
                </button>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  )
}
