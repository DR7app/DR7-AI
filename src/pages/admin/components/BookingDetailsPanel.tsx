import { useState, useEffect, useRef } from 'react'
import { createPortal } from 'react-dom'
import { motion } from 'framer-motion'
import toast from 'react-hot-toast'
import { supabase } from '../../../supabaseClient'
import { formatRomeDate } from '../../../utils/timezoneUtils'
import { formatEUR, centsToEuros } from '../../../utils/moneyUtils'
import { logger } from '../../../utils/logger'
import { authFetch } from '../../../utils/authFetch'
import ClientStatusBadge from '../../../components/ClientStatusBadge'
import { idClienteEmtn } from '../../../components/EmtnScoreBadge'
import NumeroTelefono from '../../../components/NumeroTelefono'
import { risolviTelefonoCliente } from '../../../utils/telefonoCliente'
import { useRentalConfig } from '../../../hooks/useRentalConfig'
import { serviziExtraPrenotati } from '../../../utils/serviziExtraPrenotazione'

interface BookingDetailsPanelProps {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  booking: any
  onClose: () => void
  onEdit?: (bookingId: string) => void
}

export default function BookingDetailsPanel({ booking, onClose, onEdit }: BookingDetailsPanelProps) {
  const [generatingLink, setGeneratingLink] = useState(false)
  const [paymentLink, setPaymentLink] = useState<string | null>(booking.payment_link || null)
  const [linkCopied, setLinkCopied] = useState(false)
  const [resolvedCustomer, setResolvedCustomer] = useState<{ name?: string; phone?: string; email?: string } | null>(null)
  const [autoProntaSending, setAutoProntaSending] = useState(false)
  const [autoProntaSent, setAutoProntaSent] = useState<boolean>(!!booking.booking_details?.auto_pronta_sent_at)
  // Synchronous lock: state updates are async, so a fast double-click would
  // slip past the `autoProntaSending` check below. The ref flips immediately.
  const autoProntaLock = useRef(false)
  // Lavaggio e Meccanica sono lo stesso business (Prime Wash) e condividono
  // l'evento Pro "Pronta / servizio finito".
  const isPrimeWash = ['car_wash', 'mechanical'].includes(String(booking.service_type || '').toLowerCase())
  // 18/11/2026: servizi extra (rose, ecc.) prenotati dal cliente. Prima la
  // scheda non li mostrava: 6 rose prenotate dal sito, nessuno lo sapeva.
  const { config: rentalConfigExtra } = useRentalConfig(booking.service_type)
  const serviziExtra = serviziExtraPrenotati(booking, rentalConfigExtra?.experience_services || [])

  // 25/08/2026: Esc chiude il pannello. Aperto dal Calendario Giornaliero
  // (modale) l'unica via d'uscita era la X, che li' finiva sotto la barra in
  // alto: la scheda non si chiudeva piu'. La X ora e' raggiungibile (portale
  // qui sotto), ma una scorciatoia da tastiera resta la rete di sicurezza.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  // "Pronta": notifica WhatsApp al cliente che il mezzo è pronto al
  // ritiro. Invia il template Pro agganciato all'evento "Pronta"
  // (legacy key rental_auto_pronta → resolver per handled_events/service_type).
  // 12/09/2026: vale anche per Lavaggio e Meccanica, che dal Calendario
  // Giornaliero si aprono in questo pannello e restavano senza bottone. Li'
  // l'evento e' quello di Prime Wash (service_ready_customer → pro_auto_pronta),
  // lo stesso che invia CarWashBookingsTab.
  async function handleAutoPronta() {
    if (autoProntaLock.current || autoProntaSending || autoProntaSent) return
    autoProntaLock.current = true
    // 03/09/2026: se il numero non e' sulla prenotazione si legge dalla scheda
    // cliente (utils/telefonoCliente.ts: user_id, id, email). Prima il
    // ripiego era la sola riga gia' caricata qui, che manca finche'
    // l'anagrafica non e' arrivata o quando il cliente e' agganciato per
    // `user_id`: il bottone diceva "numero mancante" con il numero registrato.
    const custPhone = booking.customer_phone
      || resolvedCustomer?.phone
      || booking.booking_details?.customer?.phone
      || await risolviTelefonoCliente(booking).catch(() => null)
    if (!custPhone) {
      // Il lucchetto va riaperto: lasciandolo chiuso il bottone restava morto
      // per tutta la vita del pannello, anche dopo aver messo il numero.
      autoProntaLock.current = false
      toast.error('Numero di telefono cliente mancante — impossibile inviare WhatsApp. Aggiungi il telefono nella scheda cliente o nella prenotazione.', { duration: 8000 })
      return
    }
    const custName = booking.customer_name || resolvedCustomer?.name || booking.booking_details?.customer?.fullName || 'Cliente'
    const firstName = String(custName).split(' ')[0] || 'Cliente'
    const bookingRef = String(booking.id || '').substring(0, 8).toUpperCase()
    const svcType = booking.service_type || (isPrimeWash ? 'car_wash' : 'car_rental')
    const templateKey = isPrimeWash ? 'service_ready_customer' : 'rental_auto_pronta'

    setAutoProntaSending(true)
    const toastId = toast.loading('Invio notifica Pronta al cliente...')
    try {
      const waResp = await fetch('/.netlify/functions/send-whatsapp-notification', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          customPhone: custPhone,
          templateKey,
          booking: { service_type: svcType },
          templateVars: {
            customer_name: firstName,
            nome: firstName,
            booking_id: bookingRef,
            booking_ref: bookingRef,
            service_name: booking.service_name || '',
            vehicle_name: booking.vehicle_name || booking.booking_details?.vehicle?.name || booking.booking_details?.vehicleMakeModel || '',
            vehicle_plate: booking.vehicle_plate || '',
            targa: booking.vehicle_plate || '',
          },
          skipHeader: true,
        }),
      })
      const waResult = await waResp.json().catch(() => ({}))
      if (!waResp.ok || waResult?.skipped) {
        toast.error(
          isPrimeWash
            ? 'Nessun template configurato in Messaggi di Sistema Pro per "Pronta / Servizio finito" (Lavaggio & Meccanica). Verifica: template ATTIVO, body non vuoto, evento "service_ready_customer" tra gli eventi gestiti, Tipo servizio = Lavaggio & Meccanica.'
            : 'Nessun template "Pronta" (Noleggio) configurato in Messaggi di Sistema Pro. Verifica: template ATTIVO, body non vuoto, evento "Pronta" tra gli eventi gestiti, Tipo servizio = Noleggio.',
          { id: toastId, duration: 12000 },
        )
        return
      }
      // Persisti il flag solo dopo invio riuscito (così un fallimento non
      // griglia il bottone). Merge nel booking_details JSONB esistente.
      const newDetails = { ...(booking.booking_details || {}), auto_pronta_sent_at: new Date().toISOString() }
      const { error: updErr } = await supabase.from('bookings').update({ booking_details: newDetails }).eq('id', booking.id)
      if (updErr) logger.warn('[AutoPronta] flag persist failed:', updErr.message)
      setAutoProntaSent(true)
      toast.success('WhatsApp Pronta inviato al cliente', { id: toastId })
    } catch (err: unknown) {
      toast.error('Errore: ' + (err instanceof Error ? err.message : String(err)), { id: toastId })
    } finally {
      autoProntaLock.current = false
      setAutoProntaSending(false)
    }
  }

  // Fetch customer data from customers_extended when booking is missing info
  useEffect(() => {
    const custId = booking.user_id || booking.booking_details?.customer?.customerId || booking.booking_details?.customer_id
    const needsName = !booking.customer_name || booking.customer_name === 'Cliente Sconosciuto'
    const needsPhone = !booking.customer_phone
    const needsEmail = !booking.customer_email

    if (custId && (needsName || needsPhone || needsEmail)) {
      supabase
        .from('customers_extended')
        .select('nome, cognome, telefono, email, denominazione, ragione_sociale, tipo_cliente')
        .eq('id', custId)
        .single()
        .then(({ data }) => {
          if (data) {
            const fullName = data.tipo_cliente === 'azienda'
              ? (data.ragione_sociale || data.denominazione)
              : `${data.nome || ''} ${data.cognome || ''}`.trim()
            setResolvedCustomer({
              name: fullName || undefined,
              phone: data.telefono || undefined,
              email: data.email || undefined
            })
          }
        })
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [booking.id])
  // MONETARY UNIT CONTRACT: All price fields are stored in CENTS (integer)
  // Example: price_total = 60000 means €600.00

  // Raw values (in cents)
  const totalCents = booking.price_total || 0
  // payment_status='paid' is authoritative — when set, treat the booking as
  // fully paid even if amount_paid lags behind price_total (e.g. admin used
  // "segna pagato" which only flips the status, or the total grew via an
  // edit after segna pagato). Without this, the panel falsely shows a
  // residual "€X da saldare" on a booking the admin already settled.
  const bookingPaidStatus = booking.payment_status === 'paid' || booking.payment_status === 'completed' || booking.payment_status === 'succeeded'
  const paidCents = bookingPaidStatus
    ? totalCents
    : (booking.amount_paid ||
       booking.booking_details?.amount_paid ||
       booking.booking_details?.amountPaid ||
       0)

  // Convert to euros for calculations
  const totalEur = centsToEuros(totalCents)
  const paidEur = centsToEuros(paidCents)
  const remainingEur = Math.max(totalEur - paidEur, 0)

  // Payment status - MUST be coherent with financial breakdown
  // Three states based on actual amounts:
  // - Pagato: fully paid (remaining = 0)
  // - Da Saldare: partial payment (0 < paid < total)
  // - Non Pagato: unpaid (paid = 0)
  const isPaid = remainingEur === 0 && totalEur > 0
  const isPartiallyPaid = paidEur > 0 && remainingEur > 0

  // DEBUG: Always log monetary values to verify correct conversion
  console.group(`💰 Payment Debug: Booking ${booking.id}`)
  logger.log('Raw total (cents):', totalCents, '→', formatEUR(totalCents))
  logger.log('Raw paid (cents):', paidCents, '→', formatEUR(paidCents))
  logger.log('Converted total (EUR):', totalEur.toFixed(2))
  logger.log('Converted paid (EUR):', paidEur.toFixed(2))
  logger.log('Remaining (EUR):', remainingEur.toFixed(2))
  logger.log('Payment status:', isPaid ? 'PAID' : 'UNPAID')
  console.groupEnd()

  // Delivery & Pickup fees (in cents)
  const deliveryEnabled = booking.delivery_enabled || booking.booking_details?.delivery_enabled || false
  const deliveryFeeCents = deliveryEnabled ? (booking.delivery_fee || 0) : 0
  const pickupHomeEnabled = booking.pickup_enabled || booking.booking_details?.pickup_enabled || false
  const pickupHomeFeeCents = pickupHomeEnabled ? (booking.pickup_fee || 0) : 0
  const deliveryAddress = booking.delivery_address || booking.booking_details?.delivery_address || null
  const pickupHomeAddress = booking.pickup_address || booking.booking_details?.pickup_address || null

  // Buono sconto
  const buonoSconto = booking.booking_details?.buono_sconto || null
  const buonoScontoCents = buonoSconto?.amount_cents || 0

  // Base rental = total minus delivery/pickup fees + buono (since buono was subtracted from total)
  const baseRentalCents = totalCents - deliveryFeeCents - pickupHomeFeeCents + buonoScontoCents

  // Format dates
  const pickupDate = new Date(booking.pickup_date)
  const dropoffDate = new Date(booking.dropoff_date)
  // 29/10/2026: Lavaggio e Meccanica non hanno pickup_date/dropoff_date, solo
  // appointment_date + appointment_time. new Date(null) = 1 gennaio 1970 01:00:
  // la scheda aperta dal Calendario Giornaliero mostrava quella data.
  const appuntamento = !booking.pickup_date && booking.appointment_date
    ? new Date(booking.appointment_date)
    : null
  const dataValida = (d: Date) => !isNaN(d.getTime()) && d.getTime() > 0
  const giorno = (d: Date) => dataValida(d) ? formatRomeDate(d, { dateStyle: 'long' }) : '—'
  const ora = (d: Date) => dataValida(d) ? formatRomeDate(d, { timeStyle: 'short' }) : ''

  // Il pannello vive in un portale su <body>. Chi lo apre puo' essere dentro un
  // contenitore con `backdrop-blur` e uno z-index basso (la modale del
  // Calendario Giornaliero, z-50): li' `fixed` e `z-[200]` non bastano, perche'
  // quel contenitore e' un contesto di impilamento a se' e la barra in alto
  // (z-[60]) copriva il pannello — X di chiusura inclusa.
  return createPortal(
    // 2026-05-22: pannello dettagli ANCORATO a destra (slide-in da destra)
    // invece che modale centrata. Click sull'overlay continua a chiudere.
    <div className="fixed inset-0 z-[200] flex justify-end bg-theme-overlay/60 backdrop-blur-sm" onClick={onClose}>
      <motion.div
        initial={{ x: '100%' }}
        animate={{ x: 0 }}
        exit={{ x: '100%' }}
        transition={{ type: 'spring', stiffness: 320, damping: 32 }}
        className="bg-theme-bg-secondary border-l border-theme-border shadow-[-10px_0_30px_-10px_rgba(0,0,0,0.5)] w-full max-w-md h-full overflow-y-auto"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="sticky top-0 bg-theme-bg-secondary border-b border-theme-border p-4 sm:p-6 flex justify-between items-center z-10">
          <div>
            <h2 className="text-xl sm:text-2xl font-bold text-theme-text-primary">Dettagli Prenotazione</h2>
            <p className="text-xs text-theme-text-muted mt-0.5 font-mono tracking-wide">
              Codice: DR7-{String(booking.id || '').substring(0, 8).toUpperCase()}
            </p>
          </div>
          <button
            onClick={onClose}
            className="text-theme-text-muted hover:text-theme-text-primary transition-colors p-3 hover:bg-theme-text-primary/5 rounded min-w-[44px] min-h-[44px] flex items-center justify-center"
          >
            <svg className="w-6 h-6" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
            </svg>
          </button>
        </div>

        {/* Content */}
        <div className="p-4 sm:p-6 space-y-6">

          {/* Customer Info */}
          <div className="space-y-2">
            <h3 className="text-sm font-bold text-theme-text-muted uppercase tracking-wider">Cliente</h3>
            <div className="text-xl sm:text-2xl font-bold text-theme-text-primary flex items-center gap-2 flex-wrap">
              <span>{booking.customer_name || resolvedCustomer?.name || booking.booking_details?.customer?.fullName || booking.guest_name || 'Cliente Sconosciuto'}</span>
              <ClientStatusBadge
                size="md"
                clienteId={idClienteEmtn(booking)}
                userId={booking.user_id || booking.booking_details?.customer?.customerId}
                email={booking.customer_email || resolvedCustomer?.email || booking.booking_details?.customer?.email}
                phone={booking.customer_phone || resolvedCustomer?.phone || booking.booking_details?.customer?.phone}
              />
            </div>
            {(booking.customer_email || resolvedCustomer?.email) && (
              <div className="text-sm text-theme-text-muted">{booking.customer_email || resolvedCustomer?.email}</div>
            )}
            {(booking.customer_phone || resolvedCustomer?.phone) && (
              <div className="text-sm text-theme-text-muted"><NumeroTelefono valore={booking.customer_phone || resolvedCustomer?.phone} /></div>
            )}
          </div>

          {/* Vehicle Info */}
          <div className="space-y-2">
            <h3 className="text-sm font-bold text-theme-text-muted uppercase tracking-wider">Veicolo</h3>
            <div className="flex items-center gap-3">
              <div className="text-lg font-bold text-theme-text-primary">{booking.vehicle_name}</div>
              {booking.vehicle_plate && (
                <div className="px-2 py-1 bg-theme-text-primary/5 rounded font-mono text-sm text-theme-text-muted border border-theme-border/50">
                  {booking.vehicle_plate}
                </div>
              )}
            </div>
          </div>

          {/* Rental Period */}
          {appuntamento ? (
          <div className="space-y-3">
            <h3 className="text-sm font-bold text-theme-text-muted uppercase tracking-wider">Appuntamento</h3>
            <div className="space-y-1">
              <div className="font-mono text-sm sm:text-base text-theme-text-primary">
                {giorno(appuntamento)}
              </div>
              <div className="font-mono text-sm text-theme-text-muted">
                {booking.appointment_time ? String(booking.appointment_time).slice(0, 5) : ora(appuntamento)}
              </div>
            </div>
          </div>
          ) : (
          <div className="space-y-3">
            <h3 className="text-sm font-bold text-theme-text-muted uppercase tracking-wider">Periodo Noleggio</h3>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div className="space-y-1">
                <div className="text-xs text-theme-text-muted">Ritiro</div>
                <div className="font-mono text-sm sm:text-base text-theme-text-primary">
                  {giorno(pickupDate)}
                </div>
                <div className="font-mono text-sm text-theme-text-muted">
                  {ora(pickupDate)}
                </div>
              </div>
              <div className="space-y-1">
                <div className="text-xs text-theme-text-muted">Rientro</div>
                <div className="font-mono text-sm sm:text-base text-theme-text-primary">
                  {giorno(dropoffDate)}
                </div>
                <div className="font-mono text-sm text-theme-text-muted">
                  {ora(dropoffDate)}
                </div>
              </div>
            </div>
          </div>
          )}

          {/* 14/09/2026 — Prenotazione fatta con una PREVENDITA. Va detto qui,
              prima del blocco Pagamento: chi guarda la scheda vede un totale
              bassissimo (o zero) e deve capire subito perche'. Il noleggio
              l'ha pagato mesi fa; quello che si legge sotto sono solo gli
              extra aggiunti adesso. */}
          {booking.booking_details?.prevendita_cliente_id && (
            <div className="border border-emerald-600/40 bg-emerald-600/10 rounded-lg p-4 space-y-1">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-bold text-emerald-400 uppercase tracking-wider">Prenotata con una prevendita</span>
                <span className="text-xs text-emerald-400">1 utilizzo scalato</span>
              </div>
              <p className="text-sm font-medium text-theme-text-primary">
                {booking.booking_details.prevendita_nome || 'Prevendita'}
              </p>
              <p className="text-xs text-theme-text-muted">
                Gia' pagato col pacchetto: noleggio
                {Number(booking.booking_details.prevendita_km_inclusi) >= 9999 ? ' · km illimitati'
                  : booking.booking_details.prevendita_km_inclusi ? ` · ${booking.booking_details.prevendita_km_inclusi} km` : ''}
                {booking.booking_details.prevendita_assicurazione ? ` · ${booking.booking_details.prevendita_assicurazione}` : ''}
                {booking.booking_details.prevendita_copertura_eur
                  ? ` (valore ${formatEUR(Number(booking.booking_details.prevendita_copertura_eur))})`
                  : ''}
              </p>
              <p className="text-xs text-theme-text-muted">
                Residui e registro degli utilizzi in Marketing &gt; Prevendita e Promozioni &gt; Prevendite Vendute.
                Annullando la prenotazione l'utilizzo NON torna da solo: lo rimette la direzione da li'.
              </p>
            </div>
          )}

          {/* Payment Status */}
          <div className="space-y-3">
            <div className="flex justify-between items-center">
              <h3 className="text-sm font-bold text-theme-text-muted uppercase tracking-wider">Pagamento</h3>
              {remainingEur > 0 && (
                <div className="flex gap-2">
                  {!paymentLink ? (
                    <button
                      onClick={async () => {
                        setGeneratingLink(true)
                        try {
                          const res = await authFetch('/.netlify/functions/nexi-pay-by-link', {
                            method: 'POST',
                            headers: { 'Content-Type': 'application/json' },
                            body: JSON.stringify({
                              bookingId: booking.id,
                              amount: remainingEur,
                              customerEmail: booking.customer_email || booking.booking_details?.customer?.email || '',
                              customerName: booking.customer_name || booking.booking_details?.customer?.fullName || 'Cliente',
                              description: `Pagamento ${booking.vehicle_name} - ${booking.customer_name || booking.booking_details?.customer?.fullName || 'Cliente'}`,
                              expirationDays: 7
                            })
                          });
                          const data = await res.json();
                          if (data.paymentUrl) {
                            setPaymentLink(data.paymentUrl)
                            toast.success('Link di pagamento generato! Clicca "Copia Link" per inviarlo al cliente.')
                          } else {
                            toast.error('Errore: ' + (data.error || 'Errore sconosciuto'));
                          }
                        } catch {
                          toast.error('Errore invio link di pagamento');
                        } finally {
                          setGeneratingLink(false)
                        }
                      }}
                      disabled={generatingLink}
                      className="text-xs bg-purple-600 hover:bg-purple-700 text-white px-3 py-2 rounded transition-colors flex items-center gap-1 disabled:opacity-50"
                    >
                      <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M13.828 10.172a4 4 0 00-5.656 0l-4 4a4 4 0 105.656 5.656l1.102-1.101m-.758-4.899a4 4 0 005.656 0l4-4a4 4 0 00-5.656-5.656l-1.1 1.1" />
                      </svg>
                      {generatingLink ? 'Generando...' : 'Genera Link Pagamento'}
                    </button>
                  ) : (
                    <>
                      <button
                        onClick={() => {
                          navigator.clipboard.writeText(paymentLink)
                          setLinkCopied(true)
                          setTimeout(() => setLinkCopied(false), 2000)
                        }}
                        className="text-xs bg-green-600 hover:bg-green-700 text-white px-3 py-2 rounded transition-colors flex items-center gap-1"
                      >
                        <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M8 5H6a2 2 0 00-2 2v12a2 2 0 002 2h10a2 2 0 002-2v-1M8 5a2 2 0 002 2h2a2 2 0 002-2M8 5a2 2 0 012-2h2a2 2 0 012 2m0 0h2a2 2 0 012 2v3m2 4H10m0 0l3-3m-3 3l3 3" />
                        </svg>
                        {linkCopied ? 'Copiato!' : 'Copia Link'}
                      </button>
                      <button
                        onClick={() => window.open(paymentLink, '_blank')}
                        className="text-xs bg-blue-600 hover:bg-blue-700 text-white px-3 py-2 rounded transition-colors flex items-center gap-1"
                      >
                        <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M10 6H6a2 2 0 00-2 2v10a2 2 0 002 2h10a2 2 0 002-2v-4M14 4h6m0 0v6m0-6L10 14" />
                        </svg>
                        Apri Link
                      </button>
                    </>
                  )}
                </div>
              )}
            </div>

            {/* Payment Status Badge */}
            <div className="flex items-center gap-2">
              <span className={`px-3 py-1.5 rounded-full text-sm font-bold ${isPaid
                ? 'bg-green-900/50 text-green-300 border border-green-700/50'
                : isPartiallyPaid
                  ? 'bg-orange-900/50 text-orange-300 border border-orange-700/50'
                  : 'bg-red-900/50 text-red-300 border border-red-700/50'
                }`}>
                {isPaid ? '✓ Pagato' : isPartiallyPaid ? '⚠ Da Saldare' : '✗ Non Pagato'}
              </span>
            </div>

            {/* Financial Breakdown */}
            <div className="bg-theme-text-primary/5 rounded-lg p-4 space-y-2 border border-theme-border/50">
              {(deliveryEnabled || pickupHomeEnabled || buonoSconto) ? (
                <>
                  <div className="flex justify-between items-center">
                    <span className="text-theme-text-muted">Noleggio</span>
                    <span className="font-mono text-theme-text-primary">{formatEUR(baseRentalCents)}</span>
                  </div>
                  {deliveryEnabled && (
                    <div className="flex justify-between items-center">
                      <span className="text-theme-text-muted">Consegna a domicilio</span>
                      <span className="font-mono text-theme-text-primary">{formatEUR(deliveryFeeCents)}</span>
                    </div>
                  )}
                  {pickupHomeEnabled && (
                    <div className="flex justify-between items-center">
                      <span className="text-theme-text-muted">Ritiro a domicilio</span>
                      <span className="font-mono text-theme-text-primary">{formatEUR(pickupHomeFeeCents)}</span>
                    </div>
                  )}
                  {buonoSconto && (
                    <div className="flex justify-between items-center text-green-400">
                      <span>Buono Sconto ({buonoSconto.code})</span>
                      <span className="font-mono font-bold">-{formatEUR(buonoScontoCents)}</span>
                    </div>
                  )}
                  <div className="border-t border-theme-border/50 pt-2 mt-2">
                    <div className="flex justify-between items-center">
                      <span className="text-theme-text-muted font-semibold">Totale</span>
                      <span className="font-mono text-theme-text-primary font-semibold">{formatEUR(totalCents)}</span>
                    </div>
                  </div>
                </>
              ) : (
                <div className="flex justify-between items-center">
                  <span className="text-theme-text-muted">Totale</span>
                  <span className="font-mono text-theme-text-primary">{formatEUR(totalCents)}</span>
                </div>
              )}
              <div className="flex justify-between items-center">
                <span className="text-theme-text-muted">Acconto Pagato</span>
                <span className="font-mono text-theme-text-primary">{formatEUR(paidCents)}</span>
              </div>
              <div className="border-t border-theme-border/50 pt-2 mt-2">
                <div className="flex justify-between items-center">
                  <span className={`font-bold ${remainingEur > 0 ? 'text-red-400' : 'text-green-400'}`}>
                    {remainingEur > 0 ? 'Da Saldare' : 'Saldato'}
                  </span>
                  <span className={`font-mono text-xl font-bold ${remainingEur > 0 ? 'text-red-400' : 'text-green-400'}`}>
                    {formatEUR(Math.round(remainingEur * 100))}
                  </span>
                </div>
              </div>
            </div>
          </div>

          {/* Delivery & Pickup Addresses */}
          {(deliveryEnabled || pickupHomeEnabled) && (
            <div className="space-y-3">
              <h3 className="text-sm font-bold text-theme-text-muted uppercase tracking-wider">Servizi a Domicilio</h3>
              {deliveryEnabled && deliveryAddress && (
                <div className="bg-theme-text-primary/5 p-3 rounded border border-theme-border/50 space-y-1">
                  <div className="text-sm font-semibold text-theme-text-primary">Consegna a domicilio</div>
                  <div className="text-sm text-theme-text-muted">
                    {deliveryAddress.street}, {deliveryAddress.zip} {deliveryAddress.city} ({deliveryAddress.province})
                  </div>
                  {deliveryAddress.notes && (
                    <div className="text-xs text-theme-text-muted italic">Note: {deliveryAddress.notes}</div>
                  )}
                </div>
              )}
              {pickupHomeEnabled && pickupHomeAddress && (
                <div className="bg-theme-text-primary/5 p-3 rounded border border-theme-border/50 space-y-1">
                  <div className="text-sm font-semibold text-theme-text-primary">Ritiro a domicilio</div>
                  <div className="text-sm text-theme-text-muted">
                    {pickupHomeAddress.street}, {pickupHomeAddress.zip} {pickupHomeAddress.city} ({pickupHomeAddress.province})
                  </div>
                  {pickupHomeAddress.notes && (
                    <div className="text-xs text-theme-text-muted italic">Note: {pickupHomeAddress.notes}</div>
                  )}
                </div>
              )}
            </div>
          )}

          {/* 18/11/2026: Servizi extra prenotati — quantita' e prezzo. */}
          {serviziExtra.length > 0 && (
            <div className="space-y-2">
              <h3 className="text-sm font-bold text-violet-500 uppercase tracking-wider">Servizi Extra Prenotati</h3>
              {/* 23/11/2026: niente varianti dark: (il tema del gestionale non le
                  usa): il riquadro restava chiaro con il testo bianco del tema
                  sopra, illeggibile. Viola trasparente = leggibile in ogni tema. */}
              <div className="rounded border-2 border-violet-500 bg-violet-500/15 divide-y divide-violet-500/30">
                {serviziExtra.map(r => (
                  <div key={r.id} className="flex items-center justify-between gap-3 px-3 py-2">
                    <div className="min-w-0">
                      <div className="text-base font-bold text-theme-text-primary">{r.nome}</div>
                      <div className="text-sm text-theme-text-secondary">
                        {r.aGiorno
                          ? `${r.quantita} x ${r.giorni} gg${r.prezzoUnita > 0 ? ` a ${formatEUR(Math.round(r.prezzoUnita * 100))}/giorno` : ''}`
                          : `Quantita': ${r.quantita}${r.prezzoUnita > 0 ? ` a ${formatEUR(Math.round(r.prezzoUnita * 100))} cad.` : ''}`}
                      </div>
                    </div>
                    <div className="flex items-center gap-3 shrink-0">
                      <span className="text-lg font-bold text-violet-500 tabular-nums">x {r.quantita}</span>
                      {r.totale > 0 && <span className="text-sm font-semibold text-theme-text-primary tabular-nums">{formatEUR(Math.round(r.totale * 100))}</span>}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Notes/Extras */}
          {booking.booking_details?.notes && (
            <div className="space-y-2">
              <h3 className="text-sm font-bold text-theme-text-muted uppercase tracking-wider">Note</h3>
              <div className="text-sm text-theme-text-primary bg-theme-text-primary/5 p-3 rounded border border-theme-border/50">
                {booking.booking_details.notes}
              </div>
            </div>
          )}

          {/* Quick Actions */}
          <div className="flex gap-3 pt-4 border-t border-theme-border">
            <button
              onClick={() => { if (onEdit) { onEdit(booking.id); onClose(); } }}
              className="flex-1 px-4 py-2 bg-dr7-gold/20 hover:bg-dr7-gold/30 text-dr7-gold rounded border border-dr7-gold/30 font-medium transition-colors"
            >
              Modifica Prenotazione
            </button>
            {booking.contract_url && (
              <button
                onClick={() => window.open(booking.contract_url, '_blank')}
                className="flex-1 px-4 py-2 bg-theme-text-primary/5 hover:bg-theme-text-primary/10 text-theme-text-primary rounded border border-theme-border/50 font-medium transition-colors"
              >
                Visualizza Contratto
              </button>
            )}
          </div>

          {/* Pronta — notifica WhatsApp al cliente che il mezzo è pronto.
              Noleggio e Prime Wash (lavaggio/meccanica): cambia solo il
              template Pro, il bottone e il flag auto_pronta_sent_at no. */}
          <button
            onClick={handleAutoPronta}
            disabled={autoProntaSending || autoProntaSent}
            className={`w-full px-4 py-2 rounded border font-medium transition-colors disabled:opacity-60 ${
              autoProntaSent
                ? 'bg-green-600/20 text-green-600 dark:text-green-400 border-green-600/30 cursor-default'
                : 'bg-green-600 hover:bg-green-700 text-white border-green-700'
            }`}
          >
            {autoProntaSent ? '✓ Cliente notificato (Pronta)' : autoProntaSending ? 'Invio in corso…' : 'Pronta'}
          </button>
        </div>
      </motion.div>
    </div>,
    document.body,
  )
}
