import { useEffect, useState } from 'react'
import toast from 'react-hot-toast'
import { supabase } from '../../../supabaseClient'
import { ScheletroTesto } from '../../../components/Scheletro'
import { TERRITORIO_BASE, TERRITORIO_CONFIG_KEY, normalizzaTerritorio, territorioConDettaglio, type Territorio } from '../../../utils/condizioniConsegna'
import TerritorioCampo from './TerritorioCampo'

/**
 * Centralina Pro > Territorio consentito (15/12/2026, direzione): il
 * territorio gia' scelto quando si apre una prenotazione nuova. Nella singola
 * prenotazione si puo' cambiare; quelle gia' salvate restano come sono.
 *
 * Salva in `centralina_pro_config.config.territorio_consentito` (riga 'main')
 * come Pagamento a rate: rilettura fresca, solo la propria chiave, rilettura
 * fallita = non si scrive nulla.
 */
export default function TerritorioSection({ readOnly = false }: { readOnly?: boolean }) {
  const [loading, setLoading] = useState(true)
  const [letta, setLetta] = useState(false)
  const [saving, setSaving] = useState(false)
  const [bozza, setBozza] = useState<Territorio>(TERRITORIO_BASE)

  useEffect(() => {
    void (async () => {
      const { data, error } = await supabase.from('centralina_pro_config').select('config').eq('id', 'main').maybeSingle()
      if (error) toast.error('Errore nel caricamento: ' + error.message)
      else {
        setBozza(normalizzaTerritorio(((data?.config as Record<string, unknown>) || {})[TERRITORIO_CONFIG_KEY]))
        setLetta(true)
      }
      setLoading(false)
    })()
  }, [])

  async function save() {
    if (territorioConDettaglio(bozza.tipo) && !bozza.dettaglio.trim()) { toast.error('Indica quale città, regione o paese'); return }
    const nuova = normalizzaTerritorio(bozza)
    setSaving(true)
    try {
      const { data: fresh, error: erroreLettura } = await supabase
        .from('centralina_pro_config').select('config').eq('id', 'main').maybeSingle()
      if (erroreLettura || !fresh?.config) { toast.error('Salvataggio annullato: impossibile rileggere la configurazione. Riprova.'); return }
      const { data, error } = await supabase
        .from('centralina_pro_config')
        .update({ config: { ...(fresh.config as Record<string, unknown>), [TERRITORIO_CONFIG_KEY]: nuova } })
        .eq('id', 'main')
        .select('id')
      if (error) throw error
      if (!data?.length) { toast.error('Salvataggio non riuscito: nessuna riga aggiornata (permessi?).'); return }
      setBozza(nuova)
      toast.success('Territorio consentito salvato')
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
        <h3 className="text-base font-bold text-theme-text-primary">Territorio consentito</h3>
        <p className="text-sm text-theme-text-muted mt-1">
          Il territorio gia' scelto in ogni nuova prenotazione di Noleggio Terra, stampato sul contratto.
          Si puo' cambiare nella singola prenotazione, sotto Luogo Riconsegna.
        </p>
      </div>
      <div className="max-w-md">
        <TerritorioCampo label="Territorio predefinito" valore={bozza} onChange={setBozza} disabled={readOnly} />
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
