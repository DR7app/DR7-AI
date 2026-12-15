import { useState } from 'react'
import { createPortal } from 'react-dom'
import { telefonoValido, type GaranteSenzaTelefono } from '../../../utils/garantiTelefono'

/** Popup al Salva quando un garante non ha il telefono: si scrive qui e il salvataggio riparte. */
export default function TelefonoGaranteModal({ garanti, onConferma, onAnnulla }: {
  garanti: GaranteSenzaTelefono[]
  onConferma: (campi: Record<string, string>) => void
  onAnnulla: () => void
}) {
  const [numeri, setNumeri] = useState<string[]>(() => garanti.map(() => ''))
  const pronti = numeri.every(telefonoValido)

  function conferma() {
    if (!pronti) return
    const campi: Record<string, string> = {}
    garanti.forEach((g, i) => g.campi.forEach(c => { campi[c] = numeri[i].trim() }))
    onConferma(campi)
  }

  return createPortal(
    <div className="fixed inset-0 z-[9999] flex items-center justify-center bg-black/60 p-4" role="dialog" aria-modal="true" aria-label="Telefono del garante">
      <div className="w-full max-w-md rounded-xl border border-theme-border bg-theme-bg-primary p-5 space-y-4 shadow-xl">
        <div>
          <h3 className="text-base font-bold text-theme-text-primary">Inserisci il telefono del garante</h3>
          <p className="text-sm text-theme-text-muted mt-1">Senza numero il contratto da firmare non gli arriva.</p>
        </div>
        {garanti.map((g, i) => (
          <label key={g.campi.join()} className="block">
            <span className="block text-sm text-theme-text-secondary mb-1">{g.nome}</span>
            <input
              type="tel"
              autoFocus={i === 0}
              value={numeri[i]}
              onChange={e => setNumeri(l => l.map((x, j) => j === i ? e.target.value : x))}
              onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); conferma() } }}
              placeholder="+39 333 1234567"
              className="w-full px-3 py-2 rounded-lg border border-theme-border bg-theme-bg-tertiary text-theme-text-primary"
            />
          </label>
        ))}
        <div className="flex justify-end gap-2">
          <button type="button" onClick={onAnnulla} className="px-4 py-2 rounded-full text-sm bg-theme-bg-tertiary text-theme-text-secondary">Torna al modulo</button>
          <button type="button" onClick={conferma} disabled={!pronti} className="px-4 py-2 rounded-full text-sm font-semibold bg-dr7-gold text-white disabled:opacity-50">Salva e continua</button>
        </div>
      </div>
    </div>,
    document.body,
  )
}
