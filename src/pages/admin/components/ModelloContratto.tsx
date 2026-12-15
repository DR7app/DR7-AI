import { useCallback, useEffect, useState } from 'react'
import toast from 'react-hot-toast'
import type { PDFDocument } from 'pdf-lib'
import { supabase } from '../../../supabaseClient'
import { authFetch } from '../../../utils/authFetch'
import { percorsoStorage } from '../../../utils/percorsoStorage'
import type { ModelloRate } from '../../../utils/modelliContratto'

/** Riga "modello PDF" di Centralina Pro: cosa e' in uso, Apri, Carica nuova versione. */
export default function ModelloContratto({ titolo, nota, file, controlla, base, readOnly = false }: {
  titolo: string
  nota: string
  /** Nome del file nel bucket `templates`. */
  file: string
  controlla: (doc: PDFDocument) => string | null
  /** C'e' un modello di base nel gestionale, usato finche' non se ne carica uno. */
  base?: ModelloRate
  readOnly?: boolean
}) {
  const nome = percorsoStorage(file)
  // undefined = lettura in corso; null = nessun file caricato.
  const [caricatoIl, setCaricatoIl] = useState<string | null | undefined>(undefined)
  const [invio, setInvio] = useState(false)

  const leggi = useCallback(async () => {
    const { data, error } = await supabase.storage.from('templates').list('', { limit: 100, search: nome })
    if (error) { toast.error(`${titolo}: modello non letto (${error.message})`); return }
    const f = (data || []).find(x => x.name === nome)
    setCaricatoIl(f ? (f.updated_at || f.created_at || '') : null)
  }, [nome, titolo])
  useEffect(() => { setCaricatoIl(undefined); void leggi() }, [leggi])

  async function carica(pdf: File) {
    if (!pdf.name.toLowerCase().endsWith('.pdf')) { toast.error('Carica un file PDF (.pdf)'); return }
    if (pdf.size > 20 * 1024 * 1024) { toast.error('File troppo grande (max 20 MB)'); return }
    setInvio(true)
    try {
      const { PDFDocument } = await import('pdf-lib')
      const doc = await PDFDocument.load(await pdf.arrayBuffer()).catch(() => null)
      const errore = doc ? controlla(doc) : 'il PDF non si apre (danneggiato o protetto da password)'
      if (errore) { toast.error(`Modello non caricato: ${errore}`, { duration: 10000 }); return }
      if (!window.confirm(`Usare "${pdf.name}" come nuovo modello per "${titolo}"?\n\nVale subito per tutti i nuovi contratti. Il modello precedente viene sostituito: se ti serve, aprilo e salvalo prima.`)) return
      const { error } = await supabase.storage.from('templates').upload(nome, pdf, { contentType: 'application/pdf', upsert: true, cacheControl: '0' })
      if (error) throw error
      toast.success(`${titolo}: nuovo modello attivo`)
      await leggi()
    } catch (e) {
      toast.error('Caricamento fallito: ' + (e instanceof Error ? e.message : String(e)))
    } finally {
      setInvio(false)
    }
  }

  async function apri() {
    // La scheda si apre nel clic, altrimenti il browser la blocca.
    const scheda = window.open('', '_blank')
    try {
      let url = `${supabase.storage.from('templates').getPublicUrl(nome).data.publicUrl}?t=${Date.now()}`
      if (base) {
        const res = await authFetch(`/.netlify/functions/modello-rate?tipo=${base}`)
        if (!res.ok) throw new Error(`HTTP ${res.status}`)
        url = URL.createObjectURL(await res.blob())
      }
      if (scheda) scheda.location.href = url
    } catch (e) {
      scheda?.close()
      toast.error('Modello non aperto: ' + (e instanceof Error ? e.message : String(e)))
    }
  }

  const stato = caricatoIl === undefined ? 'Lettura...'
    : caricatoIl === null ? (base ? 'In uso: modello di base del gestionale' : 'Nessun modello caricato: i contratti non si possono generare')
      : `Caricato il ${caricatoIl ? new Date(caricatoIl).toLocaleString('it-IT', { timeZone: 'Europe/Rome', day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false }) : '-'}`

  return (
    <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 rounded-lg border border-theme-border bg-theme-bg-secondary p-3">
      <div className="min-w-0">
        <div className="text-sm font-semibold text-theme-text-primary">{titolo}</div>
        <p className="text-xs text-theme-text-muted mt-0.5">{nota}</p>
        <p className={`text-xs mt-1 ${caricatoIl === null && !base ? 'text-red-500' : 'text-theme-text-secondary'}`}>{stato}</p>
      </div>
      <div className="flex items-center gap-3 shrink-0">
        {(caricatoIl != null || (base && caricatoIl === null)) && (
          <button type="button" onClick={() => void apri()} className="text-xs text-theme-text-secondary hover:text-theme-text-primary underline">Apri modello</button>
        )}
        {!readOnly && (
          <label className={`px-4 py-2 rounded-full text-sm font-medium whitespace-nowrap ${invio ? 'bg-theme-bg-tertiary text-theme-text-muted' : 'bg-dr7-gold text-white hover:opacity-90 cursor-pointer'}`}>
            {invio ? 'Caricamento...' : 'Carica contratto'}
            <input
              type="file"
              accept="application/pdf,.pdf"
              disabled={invio}
              className="hidden"
              onChange={e => { const f = e.target.files?.[0]; e.target.value = ''; if (f) void carica(f) }}
            />
          </label>
        )}
      </div>
    </div>
  )
}
