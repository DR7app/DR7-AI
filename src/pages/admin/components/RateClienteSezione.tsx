import { useCallback, useEffect, useState } from 'react'
import { supabase } from '../../../supabaseClient'
import CambiaCartaRate from './CambiaCartaRate'

/**
 * 11/12/2026 — Pagamento a rate nella scheda cliente (Dettagli Cliente
 * Completi): per ogni piano pratica, prenotazione, rate pagate e da pagare,
 * prossima scadenza, contratto e carta, con "Cambia carta".
 *
 * Il cliente si trova SOLO dall'id cliente della prenotazione
 * (booking_details.customer.customerId / .id / customer_id), mai per nome o
 * email. Tabella dei piani assente = la sezione non compare.
 */

interface PianoScheda {
  id: string
  booking_id: string
  numero_pratica: number
  riferimento_mandato: string
  stato: 'attivo' | 'annullato'
  contract_id: string | null
  carta_etichetta: string | null
  firma_inviata_at: string | null
  firma_errore: string | null
  documento_url: string | null
}
interface RataScheda { piano_id: string; numero: number; scadenza: string; importo_cents: number; stato: string }
interface PrenotazioneScheda { id: string; vehicle_name: string | null; vehicle_plate: string | null }

const euro = (cents: number) => `€ ${(cents / 100).toLocaleString('it-IT', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
const dataIt = (iso: string | null) => {
  if (!iso) return '—'
  const d = iso.length === 10 ? new Date(`${iso}T12:00:00Z`) : new Date(iso)
  return d.toLocaleDateString('it-IT', { day: '2-digit', month: '2-digit', year: 'numeric', timeZone: 'Europe/Rome' })
}

export default function RateClienteSezione({ customerId }: { customerId: string | null | undefined }) {
  const [dati, setDati] = useState<{ piani: PianoScheda[]; rate: RataScheda[]; pren: Record<string, PrenotazioneScheda> } | null>(null)

  const carica = useCallback(async () => {
    if (!customerId) { setDati({ piani: [], rate: [], pren: {} }); return }
    const { data: piani, error } = await supabase.from('booking_rate_piani')
      .select('id, booking_id, numero_pratica, riferimento_mandato, stato, contract_id, carta_etichetta, firma_inviata_at, firma_errore, documento_url')
      .order('numero_pratica', { ascending: false }).limit(1000)
    if (error || !piani?.length) { setDati(error ? null : { piani: [], rate: [], pren: {} }); return }
    const { data: bk } = await supabase.from('bookings')
      .select('id, vehicle_name, vehicle_plate, booking_details')
      .in('id', [...new Set(piani.map(p => p.booking_id))])
    const pren: Record<string, PrenotazioneScheda> = {}
    for (const b of bk || []) {
      const d = (b.booking_details || {}) as Record<string, any>
      const cid = d.customer?.customerId || d.customer?.id || d.customer_id
      if (cid === customerId) pren[b.id] = { id: b.id, vehicle_name: b.vehicle_name, vehicle_plate: b.vehicle_plate }
    }
    const miei = (piani as PianoScheda[]).filter(p => pren[p.booking_id])
    if (!miei.length) { setDati({ piani: [], rate: [], pren }); return }
    const { data: rate } = await supabase.from('booking_rate')
      .select('piano_id, numero, scadenza, importo_cents, stato')
      .in('piano_id', miei.map(p => p.id)).order('numero')
    setDati({ piani: miei, rate: (rate || []) as RataScheda[], pren })
  }, [customerId])

  useEffect(() => { void carica() }, [carica])

  if (!dati || !dati.piani.length) return null

  // 11/12/2026 (direzione): UNA pratica per cliente. I piani con lo stesso
  // numero si mostrano insieme: una carta, un solo "Cambia carta".
  const pratiche = new Map<number, PianoScheda[]>()
  for (const p of dati.piani) pratiche.set(p.numero_pratica, [...(pratiche.get(p.numero_pratica) || []), p])

  return (
    <div className="bg-theme-bg-tertiary rounded-lg p-4">
      <h4 className="text-sm font-semibold text-theme-text-secondary mb-3 border-b border-theme-border pb-2">
        Pagamento a rate
      </h4>
      <div className="space-y-3">
        {[...pratiche.entries()].map(([numero, piani]) => {
          const attivi = piani.filter(p => p.stato === 'attivo')
          const riferimento = piani[0].riferimento_mandato
          const cartaPiano = attivi[0] || piani[0]
          const rateDaPagare = dati.rate.filter(r => attivi.some(p => p.id === r.piano_id) && r.stato === 'da_pagare')
          return (
            <div key={numero} className="bg-theme-bg-secondary border border-theme-border rounded-lg p-3 space-y-3">
              <div className="space-y-1">
                <div className="text-sm font-medium text-theme-text-primary">Pratica n. {numero} · {riferimento}</div>
                <div className="text-xs text-theme-text-muted">
                  Carta: <span className="text-theme-text-primary">{cartaPiano.carta_etichetta || (cartaPiano.contract_id ? 'carta salvata' : 'quella del primo pagamento con link')}</span>
                </div>
                {attivi.length > 0 && rateDaPagare.length > 0 && (
                  <CambiaCartaRate
                    pianoId={attivi[0].id}
                    pianiPratica={attivi.map(p => p.id)}
                    customerId={customerId || null}
                    cartaAttuale={cartaPiano.contract_id}
                    onCambiata={() => { void carica() }}
                  />
                )}
              </div>
              {piani.map(p => {
                const rate = dati.rate.filter(r => r.piano_id === p.id && r.stato !== 'annullata')
                const pagate = rate.filter(r => r.stato === 'pagata')
                const daPagare = rate.filter(r => r.stato !== 'pagata')
                const prossima = daPagare[0]
                const b = dati.pren[p.booking_id]
                return (
                  <div key={p.id} className="border-t border-theme-border pt-2 space-y-1">
                    <div className="flex items-center justify-between gap-2 flex-wrap text-xs">
                      <span className="text-theme-text-primary font-medium">
                        {[b?.vehicle_name, b?.vehicle_plate].filter(Boolean).join(' · ') || 'Prenotazione'} · rif. {p.booking_id.slice(0, 8).toUpperCase()}
                      </span>
                      <span className="text-theme-text-muted">
                        {p.stato === 'attivo' ? (daPagare.length ? 'In corso' : 'Saldato') : 'Annullato'}
                      </span>
                    </div>
                    <div className="text-xs text-theme-text-muted">
                      Rate pagate <span className="text-theme-text-primary">{pagate.length} su {rate.length}</span>
                      {' · '}pagato <span className="text-theme-text-primary">{euro(pagate.reduce((s, r) => s + r.importo_cents, 0))}</span>
                      {' · '}da pagare <span className="text-theme-text-primary">{euro(daPagare.reduce((s, r) => s + r.importo_cents, 0))}</span>
                      {prossima && <>{' · '}prossima {dataIt(prossima.scadenza)} ({euro(prossima.importo_cents)})</>}
                    </div>
                    <div className="text-xs text-theme-text-muted">
                      Contratto: {p.firma_errore
                        ? <span className="text-red-600 dark:text-red-400">non partito</span>
                        : p.firma_inviata_at ? `in firma dal ${dataIt(p.firma_inviata_at)}` : 'non inviato'}
                      {p.documento_url && <>{' · '}<a href={p.documento_url} target="_blank" rel="noopener noreferrer" className="text-dr7-gold hover:underline">apri PDF</a></>}
                    </div>
                  </div>
                )
              })}
            </div>
          )
        })}
      </div>
    </div>
  )
}
