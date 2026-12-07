import { useCallback, useEffect, useState } from 'react'
import { supabase } from '../../../supabaseClient'
import { caricaPrevenditeCliente } from '../../../utils/prevenditaPrenotazione'
import { DettaglioPrevenditaVenduta, BadgeStato, type PrevenditaCliente } from './PrevenditeTab'

const PAGATO = ['paid', 'completed', 'succeeded']
const pagata = (pc: PrevenditaCliente) => PAGATO.includes(pc.payment_status)
/** Come statoReale di PrevenditeTab: la scadenza passa da sola. */
function statoReale(pc: PrevenditaCliente): PrevenditaCliente['stato'] {
  if (pc.stato === 'bloccata') return 'bloccata'
  if (pc.data_scadenza && new Date(pc.data_scadenza) < new Date()) return 'scaduta'
  if (pc.utilizzi_usati >= pc.utilizzi_iniziali) return 'terminata'
  return 'attiva'
}
const dataIt = (v: string | null | undefined) =>
  v ? new Date(v).toLocaleDateString('it-IT', { day: '2-digit', month: '2-digit', year: 'numeric', timeZone: 'Europe/Rome' }) : '—'
const euro = (n: number | null | undefined) =>
  `€ ${(Number(n) || 0).toLocaleString('it-IT', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`

/**
 * 07/12/2026 — Prevendite del cliente dentro la scheda (Dettagli Cliente
 * Completi): cosa ha comprato, utilizzi usati e residui, scadenza, stato.
 * "Apri" apre lo stesso dettaglio di Prevendite Vendute (prenotazioni,
 * blocca, residui, scadenza, elimina).
 *
 * Il cliente si trova per id (id e user_id della scheda) o per email esatta,
 * mai per nome: caricaPrevenditeCliente. I tentativi di pagamento con carta
 * abbandonati (non pagati) non sono prevendite del cliente: restano fuori.
 */
export default function PrevenditeClienteSezione({ ids, email }: { ids: Array<string | null | undefined>; email?: string | null }) {
  const [pacchetti, setPacchetti] = useState<PrevenditaCliente[] | null>(null)
  const [aperta, setAperta] = useState<PrevenditaCliente | null>(null)
  const chiave = `${ids.join('|')}|${email || ''}`

  const carica = useCallback(async () => {
    try {
      const trovati = await caricaPrevenditeCliente({ ids, email })
      if (!trovati.length) { setPacchetti([]); return }
      const { data, error } = await supabase
        .from('prevendite_clienti')
        .select('*')
        .in('id', trovati.map(p => p.id))
        .order('data_acquisto', { ascending: false })
      if (error) throw error
      setPacchetti(((data || []) as PrevenditaCliente[]).filter(pagata))
    } catch (e) {
      console.error('[prevendite] scheda cliente:', e)
      setPacchetti([])
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chiave])

  useEffect(() => { carica() }, [carica])

  if (pacchetti === null) {
    return <div className="bg-theme-bg-tertiary rounded-lg p-4 text-sm text-theme-text-muted">Caricamento prevendite...</div>
  }

  return (
    <div className="bg-theme-bg-tertiary rounded-lg p-4">
      <h4 className="text-sm font-semibold text-theme-text-secondary mb-3 border-b border-theme-border pb-2">
        Prevendite{pacchetti.length ? ` — ${pacchetti.length}` : ''}
      </h4>
      {pacchetti.length === 0 ? (
        <p className="text-sm text-theme-text-muted">Nessuna prevendita acquistata</p>
      ) : (
        <div className="space-y-2">
          {pacchetti.map(pc => {
            const residui = Math.max(0, pc.utilizzi_iniziali - pc.utilizzi_usati)
            return (
              <div key={pc.id} className="flex items-center gap-3 bg-theme-bg-secondary border border-theme-border rounded-lg p-3">
                {pc.foto_url && <img src={pc.foto_url} alt="" className="w-14 h-10 object-cover rounded shrink-0" />}
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="text-sm font-medium text-theme-text-primary truncate">{pc.nome}</span>
                    <BadgeStato stato={statoReale(pc)} />
                  </div>
                  <div className="text-xs text-theme-text-muted mt-0.5">
                    {residui} su {pc.utilizzi_iniziali} disponibili ({pc.utilizzi_usati} usati)
                    {' · '}scade {dataIt(pc.data_scadenza)}
                    {' · '}acquistata il {dataIt(pc.data_acquisto)}
                    {' · '}{euro(pc.prezzo_pagato)}
                  </div>
                </div>
                <button onClick={() => setAperta(pc)} className="text-xs text-dr7-gold hover:underline shrink-0">Apri</button>
              </div>
            )
          })}
        </div>
      )}

      {aperta && (
        <DettaglioPrevenditaVenduta
          key={aperta.id}
          pc={aperta}
          onClose={() => setAperta(null)}
          onAggiornata={pc => { setAperta(pc); carica() }}
          onEliminata={carica}
        />
      )}
    </div>
  )
}
