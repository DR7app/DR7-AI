import type { Handler } from '@netlify/functions'
import { createClient } from '@supabase/supabase-js'
import crypto from 'crypto'
import { corsHeaders } from './cors-headers'
import { requireAuth } from './require-auth'
import { creaVenditaRatePdf } from './utils/venditaRatePdf'
import { leggiModelloRate } from './utils/modelloRate'
import { percorsoStorage } from '../../src/utils/percorsoStorage'
import { serieRate, type VenditaSalvata } from '../../src/utils/venditaRate'

const supabase = createClient(process.env.VITE_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!)
const BASE_URL = () => process.env.URL || 'https://platform.dr7ai.com'

/**
 * PAGAMENTO A RATE — il contratto di vendita del veicolo (15/12/2026, direzione).
 *
 * Compila l'Integrazione al contratto di noleggio con i dati della
 * prenotazione, del piano e di booking_details.vendita_rate, e la manda in
 * firma con DR7 Trust al cliente e ai garanti del contratto di noleggio.
 * Come l'autorizzazione all'addebito, la richiesta di firma non e' legata alla
 * prenotazione (generate-contract la annullerebbe).
 * Va chiamata DOPO il contratto di noleggio: ne riporta numero e data.
 *
 * Body: { bookingId, invia?: boolean } — invia=false = solo il PDF (Scarica).
 */
const importo = (cents: number) => (cents / 100).toLocaleString('it-IT', { minimumFractionDigits: 2, maximumFractionDigits: 2, useGrouping: 'always' } as unknown as Intl.NumberFormatOptions)
const dataIt = (iso: string) => {
  const d = iso.length === 10 ? new Date(`${iso}T12:00:00Z`) : new Date(iso)
  return d.toLocaleDateString('it-IT', { day: '2-digit', month: '2-digit', year: 'numeric', timeZone: 'Europe/Rome' })
}

export const handler: Handler = async (event) => {
  const headers = corsHeaders(event.headers.origin || event.headers.Origin)
  const risposta = (statusCode: number, corpo: unknown) => ({ statusCode, headers, body: JSON.stringify(corpo) })
  if (event.httpMethod === 'OPTIONS') return { statusCode: 200, headers, body: '' }
  if (event.httpMethod !== 'POST') return risposta(405, { error: 'Method Not Allowed' })

  const { error: authErr } = await requireAuth(event)
  if (authErr) return authErr

  let body: { bookingId?: string; invia?: boolean } = {}
  try { body = JSON.parse(event.body || '{}') } catch { /* sotto */ }
  const bookingId = String(body.bookingId || '')
  if (!/^[0-9a-f-]{36}$/i.test(bookingId)) return risposta(400, { error: 'bookingId mancante' })
  const invia = body.invia !== false

  const { data: b } = await supabase.from('bookings').select('*').eq('id', bookingId).maybeSingle()
  const bd = (b?.booking_details || {}) as Record<string, any>
  const vendita = bd.vendita_rate as VenditaSalvata | undefined
  if (!b || !vendita?.pianoId) return risposta(404, { error: 'La prenotazione non ha un contratto di vendita' })

  /** Riparte dalla riga com'e' adesso: nel frattempo altri possono aver scritto. */
  const aggiorna = async (dati: Partial<VenditaSalvata>) => {
    const { data: ora } = await supabase.from('bookings').select('booking_details').eq('id', bookingId).maybeSingle()
    const dettagli = (ora?.booking_details || {}) as Record<string, any>
    const { error } = await supabase.from('bookings')
      .update({ booking_details: { ...dettagli, vendita_rate: { ...dettagli.vendita_rate, ...dati } } }).eq('id', bookingId)
    if (error) console.error('[vendita-rate-init] stato non salvato:', error.message)
  }

  try {
    const custId = bd.customer?.customerId || bd.customer?.id || bd.customer_id
    const [{ data: piano }, { data: rate }, { data: contr }, { data: v }, { data: c }] = await Promise.all([
      supabase.from('booking_rate_piani').select('*').eq('id', vendita.pianoId).maybeSingle(),
      supabase.from('booking_rate').select('numero, scadenza, importo_cents').eq('piano_id', vendita.pianoId).neq('stato', 'annullata').order('scadenza'),
      supabase.from('contracts').select('contract_number, created_at').eq('booking_id', bookingId).order('created_at', { ascending: false }).limit(1),
      b.vehicle_id ? supabase.from('vehicles').select('*').eq('id', b.vehicle_id).maybeSingle() : Promise.resolve({ data: null as any }),
      // Cliente: SOLO dall'id cliente della prenotazione (mai per nome o email).
      custId ? supabase.from('customers_extended').select('*').eq('id', custId).maybeSingle() : Promise.resolve({ data: null as any }),
    ])
    if (!piano || !rate?.length) throw new Error('Piano delle rate non trovato')
    if (piano.iban) throw new Error('il modello prevede solo l\'addebito su carta, il piano e\' su IBAN')
    if (!contr?.[0]?.contract_number) throw new Error('prima serve il contratto di noleggio: generalo e poi rinvia la vendita')

    const azienda = c?.tipo_cliente === 'azienda'
    const nome = (azienda ? (c?.ragione_sociale || c?.denominazione) : [c?.nome, c?.cognome].filter(Boolean).join(' '))
      || b.customer_name || bd.customer?.fullName || ''
    const email = c?.email || b.customer_email || bd.customer?.email || ''
    const telefono = c?.telefono || b.customer_phone || bd.customer?.phone || ''

    const mensili = rate.filter((r: any) => r.numero !== vendita.numeroRiscatto)
    const riscatto = rate.find((r: any) => r.numero === vendita.numeroRiscatto) || null
    const serie = serieRate(mensili, [piano.giorno, piano.giorno2].filter(Boolean))
    if (!serie) throw new Error('il modello prevede rate mensili, al massimo tre serie diverse')
    const prezzoCents = vendita.anticipoCents + rate.reduce((s: number, r: any) => s + r.importo_cents, 0)

    // Garanti = quelli del contratto di noleggio (Garante / Fideiussore Solidale).
    const garanti = (Array.isArray(bd.guarantors) ? bd.guarantors : [])
      .map((r: any) => ({
        nome: String(r?.[`garante_${r?.index}_nome_cognome`] || '').trim(),
        email: String(r?.[`garante_${r?.index}_email`] || '').trim(),
        telefono: String(r?.[`garante_${r?.index}_telefono`] || '').trim(),
      }))
      .filter((g: { nome: string }) => g.nome)
      .slice(0, 3) as { nome: string; email: string; telefono: string }[]

    const oggi = dataIt(new Date().toISOString())
    const { bytes, firmaCliente, firmeGaranti } = await creaVenditaRatePdf({
      contrattoN: contr[0].contract_number,
      contrattoData: dataIt(contr[0].created_at),
      cliente: nome,
      veicolo: {
        marcaModello: b.vehicle_name || v?.display_name || '', targa: b.vehicle_plate || v?.plate || '',
        telaio: vendita.telaio, immatricolazione: dataIt(vendita.immatricolazione), km: Number(vendita.km).toLocaleString('it-IT'),
      },
      prezzo: importo(prezzoCents),
      anticipo: { importo: importo(vendita.anticipoCents), data: vendita.anticipoCents > 0 ? dataIt(vendita.anticipoData) : '—' },
      serie: serie.map(s => ({ n: s.n, importo: importo(s.importoCents), giorno: s.giorno, dal: dataIt(s.dal), al: dataIt(s.al) })),
      riscatto: riscatto ? { importo: importo(riscatto.importo_cents), data: dataIt(riscatto.scadenza) } : null,
      garanti: garanti.map(g => g.nome),
      luogoData: `Cagliari, ${oggi}`,
      firmaSocieta: { nome: 'Ilenia Campagnola', data: oggi },
    }, (await leggiModelloRate(supabase, 'vendita')).bytes)

    const percorso = percorsoStorage(`vendite-rate/${contr[0].contract_number}_${crypto.randomUUID()}.pdf`)
    const { error: eUp } = await supabase.storage.from('contracts').upload(percorso, bytes, { contentType: 'application/pdf', upsert: false })
    if (eUp) throw new Error('Upload del PDF non riuscito: ' + eUp.message)
    const documentoUrl = supabase.storage.from('contracts').getPublicUrl(percorso).data.publicUrl

    // Telaio e immatricolazione restano sulla scheda del veicolo, se li' mancano.
    if (v) {
      const meta = (v.metadata || {}) as Record<string, any>
      const nuovi = {
        ...(!v.chassis_number && !meta.chassis_number && !meta.telaio ? { chassis_number: vendita.telaio } : {}),
        ...(!meta.prima_immatricolazione ? { metadata: { ...meta, prima_immatricolazione: vendita.immatricolazione } } : {}),
      }
      if (Object.keys(nuovi).length) {
        const { error } = await supabase.from('vehicles').update(nuovi).eq('id', v.id)
        if (error) console.warn('[vendita-rate-init] veicolo non aggiornato:', error.message)
      }
    }
    if (!invia) return risposta(200, { success: true, documentoUrl })
    if (!telefono && !email) throw new Error('Il cliente non ha ne\' telefono ne\' email: il contratto non si puo\' mandare in firma')

    const gruppoFirma = crypto.randomUUID()
    const manda = async (f: { nome: string; email: string; telefono: string }, posizioniFirma: unknown) => {
      const res = await fetch(`${BASE_URL()}/.netlify/functions/document-sign-init`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          documentUrl: documentoUrl,
          documentName: `Vendita del veicolo - contratto ${contr[0].contract_number}`,
          signerName: f.nome, signerEmail: f.email, signerPhone: f.telefono, posizioniFirma, gruppoFirma,
        }),
      })
      const out = await res.json().catch(() => ({}))
      if (!res.ok || !out.requestId) throw new Error(out.error || out.details || `Invio in firma non riuscito (HTTP ${res.status})`)
      return out.requestId as string
    }

    const ids = [await manda({ nome: nome || 'Cliente', email, telefono }, firmaCliente)]
    const senzaInvio: string[] = []
    for (const [i, g] of garanti.entries()) {
      try {
        if (!g.telefono && !g.email) throw new Error('senza telefono ed email')
        ids.push(await manda(g, firmeGaranti[i]))
      } catch (e) { senzaInvio.push(`${g.nome} (${(e as Error).message})`) }
    }
    // Rinvio: i link della versione precedente non valgono piu'.
    if (vendita.firma_request_ids?.length) {
      await supabase.from('signature_requests').update({ status: 'cancelled', updated_at: new Date().toISOString() })
        .in('id', vendita.firma_request_ids).in('status', ['pending', 'otp_sent', 'otp_verified'])
    }
    const avviso = senzaInvio.length ? `Vendita non inviata al garante: ${senzaInvio.join(', ')}` : null
    await aggiorna({ documento_url: documentoUrl, firma_request_ids: ids, firma_inviata_at: new Date().toISOString(), errore: avviso })
    return risposta(200, { success: true, documentoUrl, avviso })
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e)
    console.error('[vendita-rate-init]', bookingId, msg)
    await aggiorna({ errore: msg.slice(0, 500) })
    return risposta(500, { error: msg })
  }
}
