import { useEffect, useRef, useState } from 'react'
import toast from 'react-hot-toast'
import { originaleTimbro, preparaTimbro, type TimbroPronto, type TimbroSalvato } from '../../../utils/timbroPersonale'
import { supabase } from '../../../supabaseClient'

// 17/12/2026 (direzione): ognuno carica il proprio timbro e sceglie se usarlo
// con sfondo o senza. Resta salvato sul suo profilo, non lo vedono gli altri.

// eslint-disable-next-line react-refresh/only-export-components
/** Il timbro salvato di chi e' entrato, pronto all'uso. Null se non ne ha uno. */
export async function caricaMioTimbro(): Promise<{ originale: Blob; senzaSfondo: boolean; pronto: TimbroPronto } | null> {
  const { data } = await supabase.auth.getUser()
  const t = data.user?.user_metadata?.timbro as TimbroSalvato | null | undefined
  if (!t?.file) return null
  const risposta = await fetch(t.file)
  if (!risposta.ok) throw new Error('timbro salvato non leggibile, ricaricalo')
  const originale = await risposta.blob()
  return { originale, senzaSfondo: t.senzaSfondo, pronto: await preparaTimbro(originale, t.senzaSfondo) }
}

async function conserva(img: Blob, utente: string): Promise<string> {
  const base64 = await new Promise<string>((ok, no) => {
    const r = new FileReader()
    r.onload = () => ok(String(r.result).split(',')[1])
    r.onerror = () => no(new Error('immagine non leggibile'))
    r.readAsDataURL(img)
  })
  const res = await fetch('/.netlify/functions/upload-document', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ fileBase64: base64, fileName: `timbro_${utente}.png`, contentType: 'image/png' }),
  })
  const data = await res.json().catch(() => ({}))
  if (!res.ok || !data.url) throw new Error(data.error || 'caricamento non riuscito')
  return data.url
}

interface Props {
  onChiudi: () => void
  /** Timbro salvato (o tolto: null). */
  onSalvato: (timbro: TimbroPronto | null) => void
  etichettaSalva?: string
}

const SCACCHI = { backgroundColor: '#ffffff', backgroundImage: 'linear-gradient(45deg,#d4d4d8 25%,transparent 25%,transparent 75%,#d4d4d8 75%),linear-gradient(45deg,#d4d4d8 25%,transparent 25%,transparent 75%,#d4d4d8 75%)', backgroundSize: '16px 16px', backgroundPosition: '0 0,8px 8px' }

export default function MioTimbro({ onChiudi, onSalvato, etichettaSalva = 'Salva timbro' }: Props) {
  const [originale, setOriginale] = useState<Blob | null>(null)
  const [nuovo, setNuovo] = useState(false)
  const [senzaSfondo, setSenzaSfondo] = useState(true)
  const [pronto, setPronto] = useState<TimbroPronto | null>(null)
  const [errore, setErrore] = useState('')
  const [occupato, setOccupato] = useState(true)
  const fileRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    let vivo = true
    caricaMioTimbro()
      .then(t => { if (vivo && t) { setOriginale(t.originale); setSenzaSfondo(t.senzaSfondo) } })
      .catch(e => { if (vivo) setErrore((e as Error).message) })
      .finally(() => { if (vivo) setOccupato(false) })
    return () => { vivo = false }
  }, [])

  // Anteprima: si rifa' quando cambia l'immagine o la scelta dello sfondo.
  useEffect(() => {
    if (!originale) return
    let vivo = true
    preparaTimbro(originale, senzaSfondo)
      .then(p => { if (vivo) { setPronto(p); setErrore('') } })
      .catch(e => { if (vivo) { setPronto(null); setErrore((e as Error).message) } })
    return () => { vivo = false }
  }, [originale, senzaSfondo])

  async function scegli(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0]
    e.target.value = ''
    if (!file) return
    if (file.size > 10 * 1024 * 1024) { setErrore('Immagine troppo grande (max 10MB)'); return }
    try {
      setOriginale(await originaleTimbro(file))
      setNuovo(true)
      setErrore('')
    } catch (err) { setErrore((err as Error).message) }
  }

  async function salva() {
    if (!originale || !pronto || occupato) return
    setOccupato(true)
    try {
      const { data } = await supabase.auth.getUser()
      if (!data.user) throw new Error('sessione scaduta, rientra')
      const prima = data.user.user_metadata?.timbro as TimbroSalvato | null | undefined
      const file = nuovo || !prima?.file ? await conserva(originale, data.user.id) : prima.file
      const timbro: TimbroSalvato = { file, senzaSfondo }
      const { error } = await supabase.auth.updateUser({ data: { timbro } })
      if (error) throw error
      onSalvato(pronto)
    } catch (err) {
      toast.error('Timbro non salvato: ' + (err as Error).message)
      setOccupato(false)
    }
  }

  async function togli() {
    if (occupato || !confirm('Togliere il tuo timbro?')) return
    setOccupato(true)
    const { error } = await supabase.auth.updateUser({ data: { timbro: null } })
    if (error) { toast.error('Timbro non tolto: ' + error.message); setOccupato(false); return }
    onSalvato(null)
  }

  return (
    <div className="fixed inset-0 z-[70] bg-black/50 flex items-center justify-center p-4" onClick={onChiudi}>
      <div role="dialog" aria-modal="true" aria-label="Il mio timbro" onClick={e => e.stopPropagation()} className="w-full max-w-md max-h-[90vh] overflow-y-auto rounded-2xl bg-theme-bg-secondary border border-theme-border p-5 space-y-4">
        <div>
          <h3 className="text-lg font-bold text-theme-text-primary">Il mio timbro</h3>
          <p className="text-sm text-theme-text-muted">Carica un'immagine PNG o JPG, anche la foto di un timbro su un foglio bianco.</p>
        </div>

        <div className="h-44 rounded-xl border border-theme-border flex items-center justify-center p-3 overflow-hidden" style={pronto ? SCACCHI : undefined}>
          {pronto
            ? <img src={pronto.dataUrl} alt="Anteprima del timbro" className="max-w-full max-h-full object-contain" />
            : <span className="text-sm text-theme-text-muted">{occupato ? 'Caricamento...' : 'Nessun timbro'}</span>}
        </div>
        {errore && <p className="text-sm text-red-500">{errore}</p>}

        <input ref={fileRef} type="file" accept="image/png,image/jpeg,image/webp" onChange={scegli} className="hidden" />
        <button type="button" onClick={() => fileRef.current?.click()} className="w-full py-2.5 rounded-full border border-theme-border text-sm font-semibold text-theme-text-primary">
          {originale ? 'Cambia immagine' : 'Carica immagine'}
        </button>

        <div className="grid grid-cols-2 gap-2" role="group" aria-label="Sfondo del timbro">
          {([[true, 'Senza sfondo'], [false, 'Con sfondo']] as const).map(([valore, etichetta]) => (
            <button
              key={etichetta}
              type="button"
              aria-pressed={senzaSfondo === valore}
              onClick={() => setSenzaSfondo(valore)}
              className={`py-2.5 rounded-full border text-sm font-semibold ${senzaSfondo === valore ? 'bg-dr7-gold border-dr7-gold text-white' : 'border-theme-border text-theme-text-muted'}`}
            >
              {etichetta}
            </button>
          ))}
        </div>

        <div className="flex flex-wrap items-center justify-end gap-2 pt-1">
          {originale && !nuovo && (
            <button type="button" onClick={togli} disabled={occupato} className="mr-auto text-sm text-red-500 hover:underline disabled:opacity-50">Togli timbro</button>
          )}
          <button type="button" onClick={onChiudi} className="px-4 py-2 rounded-full border border-theme-border text-sm text-theme-text-muted">Annulla</button>
          <button type="button" onClick={salva} disabled={!pronto || occupato} className="px-4 py-2 rounded-full text-sm font-bold text-white bg-dr7-gold hover:bg-[#0A8FA3] disabled:opacity-50">{etichettaSalva}</button>
        </div>
      </div>
    </div>
  )
}
