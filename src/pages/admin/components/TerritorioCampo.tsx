import { REGIONI_ITALIA, TERRITORI, territorioConDettaglio, type Territorio, type TerritorioTipo } from '../../../utils/condizioniConsegna'

/** Territorio consentito: stesso campo nella prenotazione e in Centralina Pro. */
export default function TerritorioCampo({ label, valore, onChange, vuotoDiventa, disabled = false }: {
  label: string
  /** tipo '' = non indicato (prenotazioni nate prima del 15/12/2026). */
  valore: { tipo: TerritorioTipo | ''; dettaglio: string }
  onChange: (v: Territorio) => void
  /** Cosa esce sul contratto se la precisazione resta vuota. */
  vuotoDiventa?: string
  disabled?: boolean
}) {
  const { tipo, dettaglio } = valore
  const stile = 'w-full bg-theme-bg-tertiary border border-theme-border rounded-lg px-3 py-2 text-theme-text-primary outline-none focus:border-dr7-gold disabled:opacity-60'
  const etichetta = 'block text-sm font-medium text-theme-text-secondary mb-1'
  return (
    <div className="space-y-2">
      <label className="block">
        <span className={etichetta}>{label}</span>
        <select className={stile} value={tipo} disabled={disabled}
          onChange={e => { if (e.target.value) onChange({ tipo: e.target.value as TerritorioTipo, dettaglio: '' }) }}>
          {!tipo && <option value="">Non indicato</option>}
          {TERRITORI.map(t => <option key={t.value} value={t.value}>{t.label}</option>)}
        </select>
      </label>
      {tipo === 'regione' && (
        <label className="block">
          <span className={etichetta}>Quale regione</span>
          <select className={stile} value={dettaglio} disabled={disabled} onChange={e => onChange({ tipo, dettaglio: e.target.value })}>
            <option value="">Scegli la regione</option>
            {REGIONI_ITALIA.map(r => <option key={r} value={r}>{r}</option>)}
          </select>
        </label>
      )}
      {(tipo === 'citta' || tipo === 'paese') && (
        <label className="block">
          <span className={etichetta}>{tipo === 'citta' ? 'Quale città (anche più di una)' : 'Quale paese (anche più di uno)'}</span>
          <input className={stile} value={dettaglio} maxLength={90} disabled={disabled}
            placeholder={tipo === 'citta' ? 'es. Cagliari, Olbia' : 'es. Italia e Francia'}
            onChange={e => onChange({ tipo, dettaglio: e.target.value })} />
        </label>
      )}
      {territorioConDettaglio(tipo) && !dettaglio.trim() && vuotoDiventa && (
        <p className="text-xs text-amber-700 dark:text-amber-400">Se resta vuoto, sul contratto esce "{vuotoDiventa}".</p>
      )}
    </div>
  )
}
