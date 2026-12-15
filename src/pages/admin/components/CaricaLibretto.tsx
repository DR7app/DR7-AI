import { useRef, useState } from 'react'
import toast from 'react-hot-toast'
import { supabase } from '../../../supabaseClient'
import { compressImage } from '../../../components/CompilaButton'
import { authFetch } from '../../../utils/authFetch'
import { logger } from '../../../utils/logger'
import { percorsoStorage } from '../../../utils/percorsoStorage'
import type { DatiLibretto } from '../../../utils/libretto'

/** Netlify rifiuta le richieste oltre i 6 MB. */
const MAX_INVIO = 5_500_000
const BUCKET = 'customer-documents'

/**
 * 15/12/2026 (direzione): cauzione con veicolo, "Carica libretto". La foto si
 * legge da sola e compila targa, veicolo e proprietario; il file resta nei
 * documenti del cliente (Libretto Fronte / Retro). Non sostituisce i libretti
 * gia' caricati: un cliente puo' lasciare veicoli diversi.
 */
export default function CaricaLibretto({ customerId, onDati, soloLettura, nota }: {
  customerId: string | null
  /** 15/12/2026: libretto di un'auto DR7 (contratto di vendita): si legge e basta, non va nei documenti del cliente. */
  soloLettura?: boolean
  nota?: string
  onDati: (dati: DatiLibretto) => void
}) {
  const campo = useRef<HTMLInputElement>(null)
  const [leggendo, setLeggendo] = useState(false)

  async function salva(file: File[], id: string) {
    const { data: { user } } = await supabase.auth.getUser()
    for (const [i, f] of file.entries()) {
      const tipo = i === 0 ? 'libretto_front' : 'libretto_back'
      const percorso = percorsoStorage(`${id}/${tipo}_${Date.now()}.${f.name.split('.').pop()}`)
      const { error } = await supabase.storage.from(BUCKET).upload(percorso, f, { cacheControl: '3600', upsert: false })
      if (error) throw error
      const { error: eRiga } = await supabase.from('customer_documents').insert({
        customer_id: id, document_type: tipo, file_name: f.name, file_path: percorso,
        file_size: f.size, mime_type: f.type, bucket_id: BUCKET, uploaded_by: user?.id,
      })
      if (eRiga) throw eRiga
    }
  }

  async function carica(file: File[]) {
    if (!file.length) return
    if (file.length > 2) return toast.error('Al massimo due file: fronte e retro')
    setLeggendo(true)
    try {
      const contenuti = await Promise.all(file.map(f => compressImage(f, 1900, 2400)))
      if (contenuti.reduce((s, c) => s + c.length, 0) > MAX_INVIO) throw new Error('file troppo grandi, usa una foto o un PDF piu\' leggero')
      const res = await authFetch('/.netlify/functions/extract-libretto', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ file: contenuti }),
      })
      const out = await res.json().catch(() => ({}))
      if (!res.ok || !out.dati) throw new Error(out.error || `HTTP ${res.status}`)
      onDati(out.dati as DatiLibretto)
    } catch (e) {
      toast.error('Libretto: ' + ((e as Error).message || 'lettura non riuscita'), { duration: 8000 })
      return
    } finally {
      setLeggendo(false)
    }
    if (soloLettura) return
    if (!customerId) return void toast('Dati compilati. Il file non e\' salvato: scegli prima il cliente per tenerlo nei suoi documenti.', { duration: 8000 })
    try {
      await salva(file, customerId)
    } catch (e) {
      logger.error('[CaricaLibretto]', e)
      toast.error('Dati compilati, ma il file non e\' stato salvato nei documenti del cliente: ' + ((e as { message?: string })?.message || ''), { duration: 8000 })
    }
  }

  return (
    <div>
      <input ref={campo} type="file" accept="image/jpeg,image/png,image/webp,application/pdf" multiple className="hidden"
        onChange={e => { const f = [...(e.target.files || [])]; e.target.value = ''; void carica(f) }} />
      <button type="button" disabled={leggendo} onClick={() => campo.current?.click()}
        className="w-full sm:w-auto px-4 py-2 rounded-lg border border-theme-border text-sm text-theme-text-primary hover:bg-theme-bg-hover disabled:opacity-50">
        {leggendo ? 'Lettura del libretto...' : 'Carica libretto'}
      </button>
      <p className="text-xs text-theme-text-muted mt-1">{nota || 'Foto o PDF, fronte e retro insieme. Compila da solo targa, veicolo e proprietario: controlla prima di salvare.'}</p>
    </div>
  )
}
