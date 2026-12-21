import { useEffect, useState } from 'react'
import toast from 'react-hot-toast'
import { supabase } from '../../../supabaseClient'
import { ScheletroTesto } from '../../../components/Scheletro'
import { COMPLEANNO_BASE, COMPLEANNO_CONFIG_KEY, normalizzaCodiciCompleanno, opzioniCodice, type CodiceCompleanno, type CodiciCompleanno, type TipoValore } from '../../../utils/codiciCompleanno'
import { caricaCategorieVeicoli, type CategoriaVeicolo } from '../../../utils/messaggioCodiceSconto'

/**
 * Centralina Pro > Auguri di compleanno (18/12/2026, direzione): importi,
 * spesa minima e validita' dei due codici regalati per il compleanno.
 * Valgono per i codici creati da qui in avanti; quelli gia' inviati restano.
 *
 * Salva in `centralina_pro_config.config.compleanno_codici` (riga 'main')
 * come Territorio consentito: rilettura fresca, solo la propria chiave,
 * rilettura fallita = non si scrive nulla.
 */
// 21/12/2026 (direzione, video 21/12 21:13): ogni codice con le stesse scelte
// di Marketing > Nuovo Codice Sconto (su cosa vale, euro o %, spesa minima,
// monouso, messaggio, condizioni).
type OpzioniBozza = { importo: string; spesaMin: string; scope: string[]; tipo: TipoValore; monouso: boolean; messaggio: string; condizioni: string }
type Bozza = { supercar: OpzioniBozza; lavaggio: OpzioniBozza; validita_giorni: string }

const daValori = (c: CodiciCompleanno): Bozza => {
  const una = (q: CodiceCompleanno): OpzioniBozza => {
    const o = opzioniCodice(c, q)
    return { importo: String(o.importo), spesaMin: String(o.spesaMin), scope: o.scope, tipo: o.tipo, monouso: o.monouso, messaggio: o.messaggio, condizioni: o.condizioni }
  }
  return { supercar: una('supercar'), lavaggio: una('lavaggio'), validita_giorni: String(c.validita_giorni) }
}

const aValori = (b: Bozza) => normalizzaCodiciCompleanno({
  supercar_importo: b.supercar.importo, supercar_spesa_min: b.supercar.spesaMin,
  supercar_scope: b.supercar.scope, supercar_tipo: b.supercar.tipo, supercar_monouso: b.supercar.monouso,
  supercar_messaggio: b.supercar.messaggio, supercar_condizioni: b.supercar.condizioni,
  lavaggio_importo: b.lavaggio.importo, lavaggio_spesa_min: b.lavaggio.spesaMin,
  lavaggio_scope: b.lavaggio.scope, lavaggio_tipo: b.lavaggio.tipo, lavaggio_monouso: b.lavaggio.monouso,
  lavaggio_messaggio: b.lavaggio.messaggio, lavaggio_condizioni: b.lavaggio.condizioni,
  validita_giorni: b.validita_giorni,
})

// Stesse scelte del Nuovo Codice Sconto (DiscountCodeGeneratorModal).
const SCOPE_OPTIONS = [
  { value: 'noleggio', label: 'Noleggio (tutte le auto)' },
  { value: 'lavaggi', label: 'Lavaggi' },
  { value: 'tutti_i_servizi', label: 'Tutti i servizi' },
]
const SCOPE_VECCHI = [
  { value: 'supercar', label: 'Supercar (vecchia scelta = Exotic Cars)' },
  { value: 'utilitarie', label: 'Utilitarie (vecchia scelta)' },
  { value: 'aziendali', label: 'Aziendali (vecchia scelta)' },
]
const inputCls = 'w-full px-3 py-2 rounded-lg bg-theme-bg-primary border border-theme-border text-sm text-theme-text-primary disabled:opacity-60'

export default function CompleannoSection({ readOnly = false }: { readOnly?: boolean }) {
  const [loading, setLoading] = useState(true)
  const [letta, setLetta] = useState(false)
  const [saving, setSaving] = useState(false)
  const [bozza, setBozza] = useState<Bozza>(daValori(COMPLEANNO_BASE))
  const [categorie, setCategorie] = useState<CategoriaVeicolo[]>([])
  useEffect(() => { void caricaCategorieVeicoli().then(setCategorie).catch(() => setCategorie([])) }, [])
  const cambia = (q: CodiceCompleanno, campo: Partial<OpzioniBozza>) => setBozza(b => ({ ...b, [q]: { ...b[q], ...campo } }))

  useEffect(() => {
    void (async () => {
      const { data, error } = await supabase.from('centralina_pro_config').select('config').eq('id', 'main').maybeSingle()
      if (error) toast.error('Errore nel caricamento: ' + error.message)
      else {
        setBozza(daValori(normalizzaCodiciCompleanno(((data?.config as Record<string, unknown>) || {})[COMPLEANNO_CONFIG_KEY])))
        setLetta(true)
      }
      setLoading(false)
    })()
  }, [])

  async function save() {
    const valoreNumero = (v: string) => Number((v || '').replace(',', '.'))
    for (const q of ['supercar', 'lavaggio'] as const) {
      const o = bozza[q]
      const nome = q === 'supercar' ? 'noleggio' : 'lavaggio'
      if (!(valoreNumero(o.importo) > 0)) { toast.error(`Codice ${nome}: il valore deve essere maggiore di zero`); return }
      if (o.tipo === 'percentage' && valoreNumero(o.importo) > 100) { toast.error(`Codice ${nome}: la percentuale non puo' superare 100`); return }
      if (!(valoreNumero(o.spesaMin || '0') >= 0)) { toast.error(`Codice ${nome}: spesa minima non valida`); return }
      if (o.scope.length === 0) { toast.error(`Codice ${nome}: scegli su cosa vale`); return }
    }
    if (!(valoreNumero(bozza.validita_giorni) >= 1)) { toast.error('La validità deve essere almeno 1 giorno'); return }
    const nuova = aValori({ ...bozza, supercar: { ...bozza.supercar, spesaMin: bozza.supercar.spesaMin || '0' }, lavaggio: { ...bozza.lavaggio, spesaMin: bozza.lavaggio.spesaMin || '0' } })
    setSaving(true)
    try {
      const { data: fresh, error: erroreLettura } = await supabase
        .from('centralina_pro_config').select('config').eq('id', 'main').maybeSingle()
      if (erroreLettura || !fresh?.config) { toast.error('Salvataggio annullato: impossibile rileggere la configurazione. Riprova.'); return }
      const { data, error } = await supabase
        .from('centralina_pro_config')
        .update({ config: { ...(fresh.config as Record<string, unknown>), [COMPLEANNO_CONFIG_KEY]: nuova } })
        .eq('id', 'main')
        .select('id')
      if (error) throw error
      if (!data?.length) { toast.error('Salvataggio non riuscito: nessuna riga aggiornata (permessi?).'); return }
      setBozza(daValori(nuova))
      toast.success('Auguri di compleanno salvati')
    } catch (e) {
      toast.error('Errore: ' + ((e as { message?: string })?.message || 'riprova'))
    } finally {
      setSaving(false)
    }
  }

  if (loading) return <ScheletroTesto righe={3} />
  if (!letta) return <p className="text-sm text-red-600 dark:text-red-400">Configurazione non letta. Ricarica la pagina.</p>

  return (
    <div className="bg-theme-bg-secondary border border-theme-border rounded-xl p-5 space-y-5">
      <div>
        <h3 className="text-base font-bold text-theme-text-primary">Auguri di compleanno</h3>
        <p className="text-sm text-theme-text-muted mt-1">
          I due codici sconto regalati nel messaggio di compleanno: uno per il noleggio Supercar, uno per il lavaggio.
          Valgono per i codici creati da ora in poi; quelli già inviati restano come sono.
        </p>
      </div>
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        {(['supercar', 'lavaggio'] as const).map(q => {
          const o = bozza[q]
          const opzioni = [
            ...SCOPE_OPTIONS,
            ...categorie.map(c => ({ value: `cat:${c.id}`, label: c.label })),
            ...SCOPE_VECCHI.filter(v => o.scope.includes(v.value)),
          ]
          return (
            <div key={q} className="border border-theme-border rounded-lg p-4 space-y-3 bg-theme-bg-primary/40">
              <h4 className="text-sm font-semibold text-theme-text-primary">{q === 'supercar' ? 'Codice noleggio' : 'Codice lavaggio'}</h4>
              <div>
                <span className="block text-xs font-medium text-theme-text-secondary mb-1">Vale su</span>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-1">
                  {opzioni.map(opt => (
                    <label key={opt.value} className="flex items-center gap-2 text-sm text-theme-text-primary">
                      <input type="checkbox" disabled={readOnly} checked={o.scope.includes(opt.value)}
                        onChange={e => cambia(q, { scope: e.target.checked ? [...o.scope, opt.value] : o.scope.filter(x => x !== opt.value) })} />
                      {opt.label}
                    </label>
                  ))}
                </div>
              </div>
              <div>
                <span className="block text-xs font-medium text-theme-text-secondary mb-1">Tipo di sconto</span>
                <div className="flex gap-4 text-sm text-theme-text-primary">
                  <label className="flex items-center gap-2"><input type="radio" disabled={readOnly} checked={o.tipo === 'fixed'} onChange={() => cambia(q, { tipo: 'fixed' })} /> Importo fisso (€)</label>
                  <label className="flex items-center gap-2"><input type="radio" disabled={readOnly} checked={o.tipo === 'percentage'} onChange={() => cambia(q, { tipo: 'percentage' })} /> Percentuale (%)</label>
                </div>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <label className="block">
                  <span className="block text-xs font-medium text-theme-text-secondary mb-1">Valore {o.tipo === 'percentage' ? '(%)' : '(€)'}</span>
                  <input type="text" inputMode="decimal" disabled={readOnly} value={o.importo} onChange={e => cambia(q, { importo: e.target.value.replace(/[^\d.,]/g, '') })} className={inputCls} />
                </label>
                <label className="block">
                  <span className="block text-xs font-medium text-theme-text-secondary mb-1">Spesa minima (€, 0 = nessuna)</span>
                  <input type="text" inputMode="decimal" disabled={readOnly} value={o.spesaMin} onChange={e => cambia(q, { spesaMin: e.target.value.replace(/[^\d.,]/g, '') })} className={inputCls} />
                </label>
              </div>
              <label className="flex items-center gap-2 text-sm text-theme-text-primary">
                <input type="checkbox" disabled={readOnly} checked={o.monouso} onChange={e => cambia(q, { monouso: e.target.checked })} />
                Utilizzabile una sola volta
              </label>
              <label className="block">
                <span className="block text-xs font-medium text-theme-text-secondary mb-1">Messaggio (opzionale)</span>
                <textarea rows={2} disabled={readOnly} value={o.messaggio} placeholder="Messaggio opzionale da associare al codice..." onChange={e => cambia(q, { messaggio: e.target.value })} className={inputCls} />
              </label>
              <label className="block">
                <span className="block text-xs font-medium text-theme-text-secondary mb-1">Condizioni d'uso (opzionale)</span>
                <textarea rows={2} disabled={readOnly} value={o.condizioni} placeholder="Condizioni e restrizioni opzionali..." onChange={e => cambia(q, { condizioni: e.target.value })} className={inputCls} />
              </label>
            </div>
          )
        })}
      </div>
      <label className="block max-w-xs">
        <span className="block text-xs font-medium text-theme-text-secondary mb-1">Validità dei codici (giorni)</span>
        <input type="text" inputMode="numeric" disabled={readOnly} value={bozza.validita_giorni} onChange={e => setBozza(b => ({ ...b, validita_giorni: e.target.value.replace(/\D/g, '') }))} className={inputCls} />
      </label>
      <p className="text-xs text-theme-text-muted">
        Nel messaggio di compleanno (Messaggi di Sistema Pro) si possono usare {'{sconto_supercar}'} e {'{sconto_lavaggio}'} (es. "100 €" o "10%"),
        {' '}{'{importo_supercar}'}, {'{importo_lavaggio}'}, {'{spesa_min_supercar}'}, {'{spesa_min_lavaggio}'} e {'{validita_giorni}'}.
        In messaggio e condizioni del codice: {'{nome}'} e {'{validita_giorni}'}. Valgono per i codici creati da ora in poi.
      </p>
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
