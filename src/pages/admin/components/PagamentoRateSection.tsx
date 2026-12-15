import { useEffect, useState } from 'react'
import toast from 'react-hot-toast'
import { supabase } from '../../../supabaseClient'
import { ScheletroTesto } from '../../../components/Scheletro'
import ModelloContratto from './ModelloContratto'
import { MODELLI_RATE, erroreModelloRate } from '../../../utils/modelliContratto'
import { CONFIG_RATE_DEFAULT, RATE_CONFIG_KEY, normalizzaConfigRate, type ConfigRate } from '../../../utils/pianoRate'

/**
 * Centralina Pro > Pagamento a rate (11/12/2026).
 *
 * Regole dell'addebito automatico delle rate (rate-prelievo-cron):
 * acceso/spento, ora dell'addebito, validita' del link quando la carta non
 * passa, giorni di ritardo prima dell'allarme staff, numero massimo di rate.
 *
 * Salva in `centralina_pro_config.config.rate` (riga 'main', globale) con la
 * stessa scrittura di EMTN e Fidelity: rilettura fresca, si scrive solo la
 * chiave `rate`, se la rilettura fallisce non si scrive nulla. Fuori dalle
 * sync useEffect e dallo snapshot della SaveBar.
 */
export default function PagamentoRateSection({ readOnly = false }: { readOnly?: boolean }) {
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [salvata, setSalvata] = useState<ConfigRate>(CONFIG_RATE_DEFAULT)
  const [bozza, setBozza] = useState<ConfigRate>(CONFIG_RATE_DEFAULT)

  useEffect(() => { void load() }, [])

  async function load() {
    setLoading(true)
    try {
      const { data, error } = await supabase.from('centralina_pro_config').select('config').eq('id', 'main').maybeSingle()
      if (error) throw error
      const c = normalizzaConfigRate(((data?.config as Record<string, unknown>) || {})[RATE_CONFIG_KEY])
      setSalvata(c)
      setBozza(c)
    } catch (e) {
      toast.error('Errore nel caricamento: ' + (e instanceof Error ? e.message : 'riprova'))
    } finally {
      setLoading(false)
    }
  }

  async function save() {
    const nuova = normalizzaConfigRate(bozza)
    if (JSON.stringify(nuova) === JSON.stringify(salvata)) { toast('Nessuna modifica da salvare'); return }
    setSaving(true)
    try {
      const { data: fresh, error: erroreLettura } = await supabase
        .from('centralina_pro_config').select('config').eq('id', 'main').maybeSingle()
      if (erroreLettura) { toast.error('Salvataggio annullato: impossibile rileggere la configurazione. Riprova.'); return }
      if (!fresh) { toast.error('Riga di configurazione non trovata (centralina_pro_config id=main).'); return }
      const base = (fresh.config as Record<string, unknown>) || {}
      const { data, error } = await supabase
        .from('centralina_pro_config')
        .update({ config: { ...base, [RATE_CONFIG_KEY]: nuova } })
        .eq('id', 'main')
        .select('id')
      if (error) throw error
      if (!data || data.length === 0) { toast.error('Salvataggio non riuscito: nessuna riga aggiornata (permessi?).'); return }
      setSalvata(nuova)
      setBozza(nuova)
      toast.success('Pagamento a rate salvato')
    } catch (e) {
      toast.error('Errore: ' + (e instanceof Error ? e.message : 'riprova'))
    } finally {
      setSaving(false)
    }
  }

  if (loading) return <ScheletroTesto righe={4} />

  const campoNumero = (chiave: 'giorni_validita_link' | 'giorni_allarme' | 'max_rate', etichetta: string, nota: string, min: number, max: number) => (
    <div>
      <label className="block text-sm text-theme-text-secondary mb-1">{etichetta}</label>
      <input
        type="text"
        inputMode="numeric"
        value={String(bozza[chiave])}
        disabled={readOnly}
        onChange={e => {
          const n = parseInt(e.target.value.replace(/\D/g, ''), 10)
          setBozza(b => ({ ...b, [chiave]: Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : min }))
        }}
        className="w-28 bg-theme-bg-secondary border border-theme-border rounded-lg px-3 py-2 text-theme-text-primary outline-none focus:border-dr7-gold disabled:opacity-60"
      />
      <p className="text-xs text-theme-text-muted mt-1">{nota}</p>
    </div>
  )

  return (
    <div className="bg-theme-bg-secondary border border-theme-border rounded-xl p-5 space-y-5">
      <div>
        <h3 className="text-base font-bold text-theme-text-primary">Pagamento a rate</h3>
        <p className="text-sm text-theme-text-muted mt-1">
          Il giorno di ogni rata si addebita la carta Nexi salvata del cliente e parte la fattura della rata.
          Se la carta non passa, o il cliente non ne ha una, riceve il link di pagamento (messaggio "Richiesta pagamento"),
          rinnovato finche' la rata non e' pagata. Il piano si crea dalla prenotazione, sezione Pagamento.
        </p>
      </div>

      <label className="flex items-center gap-3 text-sm text-theme-text-primary">
        <input
          type="checkbox"
          checked={bozza.attivo}
          disabled={readOnly}
          onChange={e => setBozza(b => ({ ...b, attivo: e.target.checked }))}
        />
        Addebiti e link automatici attivi
        {!bozza.attivo && <span className="text-xs text-amber-700 dark:text-amber-400">spento: le rate restano, ma niente parte da solo</span>}
      </label>

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
        <div>
          <label className="block text-sm text-theme-text-secondary mb-1">Ora dell'addebito</label>
          <select
            value={bozza.ora_prelievo}
            disabled={readOnly}
            onChange={e => setBozza(b => ({ ...b, ora_prelievo: Number(e.target.value) }))}
            className="w-28 bg-theme-bg-secondary border border-theme-border rounded-lg px-3 py-2 text-theme-text-primary outline-none focus:border-dr7-gold disabled:opacity-60"
          >
            {Array.from({ length: 24 }, (_, h) => <option key={h} value={h}>{String(h).padStart(2, '0')}:00</option>)}
          </select>
          <p className="text-xs text-theme-text-muted mt-1">Dalle {String(bozza.ora_prelievo).padStart(2, '0')}:00 del giorno della rata.</p>
        </div>
        {campoNumero('giorni_validita_link', 'Validita\' del link (giorni)', 'Scaduto, ne parte uno nuovo.', 1, 30)}
        {campoNumero('giorni_allarme', 'Allarme staff dopo (giorni di ritardo)', 'Allarme "Pagamento" nel pannello Allarmi.', 1, 60)}
        {campoNumero('max_rate', 'Numero massimo di rate', 'Per piano di pagamento.', 1, 120)}
      </div>

      {!readOnly && (
        <div className="flex justify-end">
          <button
            onClick={save}
            disabled={saving}
            className="px-4 py-2 rounded-lg text-sm font-medium bg-dr7-gold text-white hover:opacity-90 disabled:opacity-50"
          >
            {saving ? 'Salvataggio...' : 'Salva'}
          </button>
        </div>
      )}

      {/* 15/12/2026 (direzione): i due contratti delle rate si cambiano da qui. */}
      <div className="border-t border-theme-border pt-5 space-y-3">
        <div>
          <h4 className="text-sm font-bold text-theme-text-primary">Contratti delle rate</h4>
          <p className="text-sm text-theme-text-muted mt-1">
            Per cambiare il testo apri il modello, modificalo lasciando i campi e l'impaginazione dove sono, e ricaricalo.
          </p>
        </div>
        <ModelloContratto titolo="Vendita del veicolo" nota="Anticipo, rate e riscatto finale."
          file={MODELLI_RATE.vendita.file} base="vendita" controlla={d => erroreModelloRate('vendita', d)} readOnly={readOnly} />
        <ModelloContratto titolo="Autorizzazione all'addebito automatico" nota="Contratto della carta tokenizzata, con il piano delle rate."
          file={MODELLI_RATE.autorizzazione.file} base="autorizzazione" controlla={d => erroreModelloRate('autorizzazione', d)} readOnly={readOnly} />
      </div>
    </div>
  )
}
