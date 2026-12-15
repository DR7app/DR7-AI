import type { Handler } from '@netlify/functions'
import { createClient } from '@supabase/supabase-js'
import crypto from 'crypto'
import { corsHeaders } from './cors-headers'
import { requireAuth } from './require-auth'
import { creaMandatoRatePdf, type DatiMandatoPdf } from './utils/mandatoRatePdf'
import { leggiModelloRate } from './utils/modelloRate'
import { percorsoStorage } from '../../src/utils/percorsoStorage'
import { formatIbanGroups } from '../../src/utils/ibanValidation'
import { GIORNI_SETTIMANA, type Frequenza } from '../../src/utils/pianoRate'

const supabase = createClient(process.env.VITE_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!)
const BASE_URL = () => process.env.URL || 'https://platform.dr7ai.com'

/**
 * PAGAMENTO A RATE — il contratto del piano (11/12/2026, direzione).
 *
 * Compila "Autorizzazione all'addebito automatico" (Mod. SDD-01 rev. 4, parte
 * B · Carta di pagamento, o parte A · Conto corrente se il piano ha un IBAN) con i dati della pratica e lo manda in firma con
 * DR7 Trust (document-sign-init, stesso giro dei documenti della tab DR7
 * Trust): il cliente firma ogni pagina e l'approvazione specifica; il
 * Creditore e' gia' stampato (Ilenia Campagnola per DR7 S.p.A.).
 *
 * E' un contratto IN PIU': quello di noleggio resta com'e'. La richiesta di
 * firma NON e' legata alla prenotazione (booking_id vuoto): generate-contract
 * annulla le richieste in attesa della prenotazione quando rigenera il
 * noleggio, e questa non deve sparire. Il legame sta in
 * booking_rate_piani.firma_request_id.
 *
 * Body: { pianoId, invia?: boolean } — invia=false = solo il PDF (Scarica).
 */

const euro = (cents: number) => `€ ${(cents / 100).toLocaleString('it-IT', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
const importo = (cents: number) => (cents / 100).toLocaleString('it-IT', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
const dataIt = (iso: string) => {
  const d = iso.length === 10 ? new Date(`${iso}T12:00:00Z`) : new Date(iso)
  return d.toLocaleDateString('it-IT', { day: '2-digit', month: '2-digit', year: 'numeric', timeZone: 'Europe/Rome' })
}

const CADENZA: Record<Frequenza, string> = {
  giornaliero: 'Giornaliera',
  settimanale: 'Settimanale',
  bisettimanale: 'Ogni due settimane',
  due_volte_mese: 'Due volte al mese',
  mensile: 'Mensile',
}

function giorniAddebito(f: Frequenza, g: number | null, g2: number | null): string {
  const sett = (n: number | null) => (GIORNI_SETTIMANA[Math.min(Math.max(1, n || 1), 7) - 1] || '').toLowerCase().replace(/i$/, 'ì')
  switch (f) {
    case 'giornaliero': return 'ogni giorno'
    case 'settimanale': return `ogni ${sett(g)}`
    case 'bisettimanale': return `${sett(g)}, ogni due settimane`
    case 'due_volte_mese': {
      const [a, b] = [g || 1, g2 || 15].sort((x, y) => x - y)
      return `il ${a} e il ${b} di ogni mese`
    }
    default: return `il ${g || 1} di ogni mese`
  }
}

export const handler: Handler = async (event) => {
  const headers = corsHeaders(event.headers.origin || event.headers.Origin)
  if (event.httpMethod === 'OPTIONS') return { statusCode: 200, headers, body: '' }
  if (event.httpMethod !== 'POST') return { statusCode: 405, headers, body: JSON.stringify({ error: 'Method Not Allowed' }) }

  const { error: authErr } = await requireAuth(event)
  if (authErr) return authErr

  let body: { pianoId?: string; invia?: boolean } = {}
  try { body = JSON.parse(event.body || '{}') } catch { /* sotto */ }
  const pianoId = String(body.pianoId || '')
  if (!/^[0-9a-f-]{36}$/i.test(pianoId)) return { statusCode: 400, headers, body: JSON.stringify({ error: 'pianoId mancante' }) }
  const invia = body.invia !== false

  const { data: piano, error: ePiano } = await supabase.from('booking_rate_piani').select('*').eq('id', pianoId).maybeSingle()
  if (ePiano || !piano) return { statusCode: 404, headers, body: JSON.stringify({ error: 'Piano non trovato' + (ePiano ? `: ${ePiano.message}` : '') }) }

  try {
    const [{ data: rate }, { data: b }] = await Promise.all([
      supabase.from('booking_rate').select('numero, scadenza, importo_cents, stato').eq('piano_id', pianoId).neq('stato', 'annullata').order('numero'),
      supabase.from('bookings').select('*').eq('id', piano.booking_id).maybeSingle(),
    ])
    if (!b) throw new Error('Prenotazione non trovata')
    if (!rate || rate.length === 0) throw new Error('Il piano non ha rate')

    // Cliente: SOLO dall'id cliente della prenotazione (mai per nome o email).
    const bd = (b.booking_details || {}) as Record<string, any>
    const custId = bd.customer?.customerId || bd.customer?.id || bd.customer_id
    const { data: c } = custId
      ? await supabase.from('customers_extended').select('*').eq('id', custId).maybeSingle()
      : { data: null }
    const azienda = c?.tipo_cliente === 'azienda'
    const nome = (azienda ? (c?.ragione_sociale || c?.denominazione) : [c?.nome, c?.cognome].filter(Boolean).join(' '))
      || b.customer_name || bd.customer?.fullName || ''
    const indirizzo = [
      azienda ? (c?.sede_legale || c?.indirizzo_azienda || c?.indirizzo) : (c?.indirizzo || bd.customer?.address),
      [c?.cap, c?.citta_residenza || bd.customer?.city].filter(Boolean).join(' '),
      (c?.provincia_residenza || bd.customer?.province) ? `(${c?.provincia_residenza || bd.customer?.province})` : '',
    ].filter(Boolean).join(', ').replace(/, \(/, ' (')
    const cfPiva = azienda ? (c?.partita_iva || '') : (c?.codice_fiscale || bd.customer?.taxCode || bd.customer?.codiceFiscale || '')
    const email = c?.email || b.customer_email || bd.customer?.email || ''
    const telefono = c?.telefono || b.customer_phone || bd.customer?.phone || ''

    // Veicolo: per id, poi per targa.
    let v: any = null
    if (b.vehicle_id) v = (await supabase.from('vehicles').select('*').eq('id', b.vehicle_id).maybeSingle()).data
    if (!v && b.vehicle_plate) v = (await supabase.from('vehicles').select('*').eq('plate', b.vehicle_plate).maybeSingle()).data
    const telaio = String(v?.chassis_number || v?.metadata?.chassis_number || v?.metadata?.telaio || '').trim()

    // Numero del contratto di noleggio (se gia' generato).
    const { data: contr } = await supabase.from('contracts').select('contract_number, created_at')
      .eq('booking_id', b.id).order('created_at', { ascending: false }).limit(1)
    const ref = String(b.id).substring(0, 8).toUpperCase()
    const contrattoN = contr?.[0]?.contract_number || `DR7-${ref}`
    const dataContratto = dataIt(contr?.[0]?.created_at || piano.created_at)
    const oggi = dataIt(new Date().toISOString())

    // 11/12/2026: rate a gruppi (es. 5 da 500 e poi 4 da 280). Un importo solo
    // (con l'ultima rata di resto) resta scritto come prima. Un'ultima piu'
    // alta e' il riscatto finale (15/12/2026): va detta.
    const importoRataContratto = (importi: number[], rataCents: number): string => {
      const blocchi: { n: number; c: number }[] = []
      for (const c of importi) {
        const u = blocchi[blocchi.length - 1]
        if (u && u.c === c) u.n++
        else blocchi.push({ n: 1, c })
      }
      if (blocchi.length <= 1 || (blocchi.length === 2 && blocchi[1].n === 1 && blocchi[1].c < blocchi[0].c)) return euro(rataCents)
      if (blocchi.length === 2) return blocchi.map(x => `${x.n} x ${euro(x.c)}`).join(' + ')
      return 'Variabile, vedi piano rate'
    }
    const totaleCents = rate.reduce((s: number, r: any) => s + r.importo_cents, 0)
    const dati: DatiMandatoPdf = {
      riferimento: piano.riferimento_mandato,
      contrattoN,
      praticaN: String(piano.numero_pratica),
      dataContratto,
      tipoContratto: 'Noleggio',
      debitore: { nome, indirizzo, cfPiva, email, telefono },
      veicolo: { marcaModello: b.vehicle_name || v?.display_name || '', targa: b.vehicle_plate || v?.plate || '', telaio },
      conto: piano.iban
        ? { iban: formatIbanGroups(piano.iban), bic: piano.iban_bic || '', titolare: piano.iban_titolare || '', titolareCf: piano.iban_titolare_cf || '' }
        : null,
      cadenza: CADENZA[piano.frequenza as Frequenza] || piano.frequenza,
      giorni: giorniAddebito(piano.frequenza, piano.giorno, piano.giorno2),
      nRate: String(rate.length),
      importoRata: importoRataContratto(rate.map((r: any) => r.importo_cents), piano.rata_cents),
      primaRata: dataIt(rate[0].scadenza),
      ultimaRata: dataIt(rate[rate.length - 1].scadenza),
      totale: euro(totaleCents),
      luogoData: `Cagliari, ${oggi}`,
      rate: rate.map((r: any) => ({ numero: r.numero, data: dataIt(r.scadenza), importo: importo(r.importo_cents) })),
      firmaCreditore: { nome: 'Ilenia Campagnola', data: oggi },
    }
    const { bytes, posizioniFirma } = await creaMandatoRatePdf(dati, (await leggiModelloRate(supabase, 'autorizzazione')).bytes)

    const percorso = percorsoStorage(`mandati-rate/${piano.riferimento_mandato}_${Date.now()}${piano.iban ? `_${crypto.randomUUID()}` : ''}.pdf`)
    const { error: eUp } = await supabase.storage.from('contracts').upload(percorso, bytes, { contentType: 'application/pdf', upsert: false })
    if (eUp) throw new Error('Upload del PDF non riuscito: ' + eUp.message)
    const documentoUrl = supabase.storage.from('contracts').getPublicUrl(percorso).data.publicUrl
    await supabase.from('booking_rate_piani').update({ documento_url: documentoUrl }).eq('id', pianoId)

    if (!invia) return { statusCode: 200, headers, body: JSON.stringify({ success: true, documentoUrl }) }

    if (!telefono && !email) throw new Error('Il cliente non ha ne\' telefono ne\' email: il contratto non si puo\' mandare in firma')
    const res = await fetch(`${BASE_URL()}/.netlify/functions/document-sign-init`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        documentUrl: documentoUrl,
        documentName: `Autorizzazione addebito automatico ${piano.riferimento_mandato}`,
        signerName: nome || 'Cliente',
        signerEmail: email,
        signerPhone: telefono,
        posizioniFirma,
      }),
    })
    const out = await res.json().catch(() => ({}))
    if (!res.ok || !out.requestId) throw new Error(out.error || out.details || `Invio in firma non riuscito (HTTP ${res.status})`)

    await supabase.from('booking_rate_piani').update({
      firma_request_id: out.requestId, firma_inviata_at: new Date().toISOString(), firma_errore: null,
    }).eq('id', pianoId)
    return { statusCode: 200, headers, body: JSON.stringify({ success: true, documentoUrl, requestId: out.requestId, sentVia: out.sentVia }) }
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e)
    console.error('[mandato-rate-init]', pianoId, msg)
    await supabase.from('booking_rate_piani').update({ firma_errore: msg.slice(0, 500) }).eq('id', pianoId)
    return { statusCode: 500, headers, body: JSON.stringify({ error: msg }) }
  }
}
