import { useEffect, useState } from 'react'
import toast from 'react-hot-toast'
import { supabase } from '../../../supabaseClient'
import { ScheletroTesto } from '../../../components/Scheletro'
import { COMPLEANNO_BASE, COMPLEANNO_CONFIG_KEY, normalizzaCodiciCompleanno, type CodiciCompleanno } from '../../../utils/codiciCompleanno'

/**
 * Centralina Pro > Auguri di compleanno (18/12/2026, direzione): importi,
 * spesa minima e validita' dei due codici regalati per il compleanno.
 * Valgono per i codici creati da qui in avanti; quelli gia' inviati restano.
 *
 * Salva in `centralina_pro_config.config.compleanno_codici` (riga 'main')
 * come Territorio consentito: rilettura fresca, solo la propria chiave,
 * rilettura fallita = non si scrive nulla.
 */
type Bozza = Record<keyof CodiciCompleanno, string>

const daValori = (c: CodiciCompleanno): Bozza => ({
  supercar_importo: String(c.supercar_importo),
  supercar_spesa_min: String(c.supercar_spesa_min),
  lavaggio_importo: String(c.lavaggio_importo),
  lavaggio_spesa_min: String(c.lavaggio_spesa_min),
  validita_giorni: String(c.validita_giorni),
})

const CAMPI: { chiave: keyof CodiciCompleanno; label: string; euro: boolean }[] = [
  { chiave: 'supercar_importo', label: 'Buono noleggio Supercar (€)', euro: true },
  { chiave: 'supercar_spesa_min', label: 'Spesa minima noleggio (€)', euro: true },
  { chiave: 'lavaggio_importo', label: 'Buono lavaggio (€)', euro: true },
  { chiave: 'lavaggio_spesa_min', label: 'Spesa minima lavaggio (€)', euro: true },
  { chiave: 'validita_giorni', label: 'Validità dei codici (giorni)', euro: false },
]

export default function CompleannoSection({ readOnly = false }: { readOnly?: boolean }) {
  const [loading, setLoading] = useState(true)
  const [letta, setLetta] = useState(false)
  const [saving, setSaving] = useState(false)
  const [bozza, setBozza] = useState<Bozza>(daValori(COMPLEANNO_BASE))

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
    const valoreNumero = (v: string) => Number(v.replace(',', '.'))
    if (!(valoreNumero(bozza.supercar_importo) > 0) || !(valoreNumero(bozza.lavaggio_importo) > 0)) { toast.error('Gli importi dei buoni devono essere maggiori di zero'); return }
    if (!(valoreNumero(bozza.supercar_spesa_min) >= 0) || !(valoreNumero(bozza.lavaggio_spesa_min) >= 0)) { toast.error('Spesa minima non valida'); return }
    if (!(valoreNumero(bozza.validita_giorni) >= 1)) { toast.error('La validità deve essere almeno 1 giorno'); return }
    const nuova = normalizzaCodiciCompleanno(bozza)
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
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 max-w-2xl">
        {CAMPI.map(c => (
          <label key={c.chiave} className="block">
            <span className="block text-xs font-medium text-theme-text-secondary mb-1">{c.label}</span>
            <input
              type="text"
              inputMode={c.euro ? 'decimal' : 'numeric'}
              value={bozza[c.chiave]}
              disabled={readOnly}
              onChange={e => setBozza(b => ({ ...b, [c.chiave]: e.target.value.replace(c.euro ? /[^\d.,]/g : /\D/g, '') }))}
              className="w-full px-3 py-2 rounded-lg bg-theme-bg-primary border border-theme-border text-sm text-theme-text-primary disabled:opacity-60"
            />
          </label>
        ))}
      </div>
      <p className="text-xs text-theme-text-muted">
        Nel messaggio (Messaggi di Sistema Pro) gli importi si scrivono con le variabili {'{importo_supercar}'}, {'{importo_lavaggio}'},
        {' '}{'{spesa_min_supercar}'}, {'{spesa_min_lavaggio}'} e {'{validita_giorni}'}: se il testo ha la cifra scritta a mano, resta quella.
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
