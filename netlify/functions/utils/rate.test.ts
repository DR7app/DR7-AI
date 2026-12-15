import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

// ── Database finto in memoria (solo i metodi usati da rate-prelievo-cron e utils/rate) ──
type Riga = Record<string, any>
const db: Record<string, Riga[]> = {}
let seq = 0

function query(tabella: string) {
  const filtri: ((r: Riga) => boolean)[] = []
  let op: 'select' | 'update' | 'insert' = 'select'
  let dati: any = null
  let ritorna = false
  let ordini: [string, boolean][] = []
  let lim = Infinity
  let singolo = false
  const righe = () => (db[tabella] ||= [])
  const q: any = {
    select() { if (op !== 'select') ritorna = true; return q },
    update(d: any) { op = 'update'; dati = d; return q },
    insert(d: any) { op = 'insert'; dati = d; return q },
    eq(c: string, v: any) { filtri.push(r => r[c] === v); return q },
    in(c: string, v: any[]) { filtri.push(r => v.includes(r[c])); return q },
    is(c: string, v: any) { filtri.push(r => (r[c] ?? null) === v); return q },
    lte(c: string, v: any) { filtri.push(r => r[c] <= v); return q },
    lt(c: string, v: any) { filtri.push(r => r[c] != null && r[c] < v); return q },
    order(c: string, o?: { ascending?: boolean }) { ordini.push([c, o?.ascending !== false]); return q },
    limit(n: number) { lim = n; return q },
    maybeSingle() { singolo = true; return q },
    then(ok: any, ko: any) {
      try {
        if (op === 'insert') {
          for (const d of Array.isArray(dati) ? dati : [dati]) righe().push({ id: `id${++seq}`, ...d })
          return Promise.resolve({ data: null, error: null }).then(ok, ko)
        }
        let trovate = righe().filter(r => filtri.every(f => f(r)))
        if (op === 'update') {
          for (const r of trovate) Object.assign(r, JSON.parse(JSON.stringify(dati)))
          return Promise.resolve({ data: ritorna ? trovate.map(r => ({ ...r })) : null, error: null }).then(ok, ko)
        }
        for (const [c, asc] of [...ordini].reverse()) trovate = [...trovate].sort((a, b) => (a[c] > b[c] ? 1 : a[c] < b[c] ? -1 : 0) * (asc ? 1 : -1))
        trovate = trovate.slice(0, lim).map(r => ({ ...r }))
        return Promise.resolve({ data: singolo ? trovate[0] ?? null : trovate, error: null }).then(ok, ko)
      } catch (e) { return Promise.reject(e).then(ok, ko) }
    },
  }
  return q
}

vi.mock('@supabase/supabase-js', () => ({ createClient: () => ({ from: (t: string) => query(t) }) }))
vi.mock('@netlify/functions', () => ({ schedule: (_c: string, h: any) => h }))
vi.mock('./systemControl', () => ({ conSystemControl: (_n: string, h: any) => h, funzioneFerma: async () => null }))

// ── Nexi, link, WhatsApp, fattura finti ──
const chiamate: { url: string; body: any }[] = []
let esitoCarta = 'EXECUTED'
function fetchFinto(url: string, init: any) {
  const body = init?.body ? JSON.parse(init.body) : null
  chiamate.push({ url, body })
  if (url.endsWith('/orders/mit')) return Promise.resolve(new Response(JSON.stringify({ operation: { operationResult: esitoCarta } }), { status: 200 }))
  if (url.includes('nexi-pay-by-link')) return Promise.resolve(new Response(JSON.stringify({ paymentUrl: `https://pay/${body.rataId}/${chiamate.length}`, orderId: 'P123' }), { status: 200 }))
  return Promise.resolve(new Response('{}', { status: 200 }))
}
const conta = (pezzo: string) => chiamate.filter(c => c.url.includes(pezzo)).length

async function giro(quando: string) {
  vi.setSystemTime(new Date(quando))
  const { handler } = await import('../rate-prelievo-cron')
  return JSON.parse(((await (handler as any)({}, {})) as any).body)
}

function prepara(rate: Riga[], extraBooking: Riga = {}) {
  for (const k of Object.keys(db)) delete db[k]
  chiamate.length = 0
  esitoCarta = 'EXECUTED'
  db.centralina_pro_config = [{ id: 'main', config: { rate: { attivo: true, ora_prelievo: 9, giorni_validita_link: 1, giorni_allarme: 3, max_rate: 36 } } }]
  db.bookings = [{ id: 'b1000000-0000', status: 'confirmed', customer_name: 'Mario Rossi', customer_email: 'm@x.it', customer_phone: '+393331112223', price_total: 700000, amount_paid: 100000, booking_details: { amountPaid: 100000 }, ...extraBooking }]
  db.booking_rate = rate.map((r, i) => ({ id: `r${i + 1}`, booking_id: 'b1000000-0000', numero: i + 1, stato: 'da_pagare', contract_id: null, carta_tentata_at: null, carta_esito: null, link_inviato_at: null, allarme_at: null, in_lavorazione_at: null, promemoria_inviato_at: '2000-01-01', ...r }))
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.stubGlobal('fetch', vi.fn(fetchFinto))
  process.env.URL = 'https://admin.test'
})
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals() })

describe('rate-prelievo-cron', () => {
  it('carta che passa: rata pagata una volta, importo pagato aggiornato, una fattura', async () => {
    prepara([{ scadenza: '2027-01-07', importo_cents: 150000, contract_id: 'CARTA1' }, { scadenza: '2027-02-07', importo_cents: 150000, contract_id: 'CARTA1' }])
    await giro('2027-01-07T08:30:00Z') // 09:30 Roma
    await giro('2027-01-07T09:30:00Z')
    expect(conta('/orders/mit')).toBe(1)
    expect(db.booking_rate[0]).toMatchObject({ stato: 'pagata', pagata_con: 'carta' })
    expect(db.booking_rate[1].stato).toBe('da_pagare')
    expect(db.bookings[0].amount_paid).toBe(250000)
    expect(db.bookings[0].booking_details.amountPaid).toBe(250000)
    expect(db.bookings[0].payment_status).toBe('partial')
    const fatture = chiamate.filter(c => c.url.includes('generate-invoice-from-booking'))
    expect(fatture).toHaveLength(1)
    expect(fatture[0].body).toMatchObject({ bookingId: 'b1000000-0000', importoParziale: 1500, idempotencyKey: 'rata:r1' })
    expect(conta('nexi-pay-by-link')).toBe(0)
  })

  it("prima dell'ora impostata non parte niente", async () => {
    prepara([{ scadenza: '2027-01-07', importo_cents: 150000, contract_id: 'CARTA1' }])
    await giro('2027-01-07T06:30:00Z') // 07:30 Roma
    expect(chiamate).toHaveLength(0)
  })

  it('carta rifiutata: messaggio "Rata non addebitata" col link; carta ritentata ogni giorno finche\' passa', async () => {
    prepara([{ scadenza: '2027-01-07', importo_cents: 150000, contract_id: 'CARTA1' }])
    esitoCarta = 'DECLINED'
    await giro('2027-01-07T08:30:00Z')
    expect(conta('/orders/mit')).toBe(1)
    expect(conta('nexi-pay-by-link')).toBe(1)
    const wa = chiamate.filter(c => c.url.includes('send-whatsapp-notification'))
    expect(wa.map(w => w.body.templateKey)).toEqual(['payment_link_customer', 'rata_non_addebitata'])
    expect(wa[1].body.templateVars).toMatchObject({ '{customer_name}': 'Mario Rossi', '{numero_rata}': '1', '{importo}': '1500.00', '{scadenza}': '07/01/2027' })
    const link = chiamate.find(c => c.url.includes('nexi-pay-by-link'))!.body
    expect(link).toMatchObject({ paymentPurpose: 'rata', rataId: 'r1', amount: 1500, expirationHours: 24 })
    expect(db.booking_rate[0]).toMatchObject({ stato: 'da_pagare', carta_esito: 'DECLINED' })

    await giro('2027-01-07T12:30:00Z') // stesso giorno: niente
    expect(conta('/orders/mit')).toBe(1)
    expect(conta('nexi-pay-by-link')).toBe(1)

    await giro('2027-01-08T08:30:00Z') // giorno dopo: carta di nuovo, ancora rifiutata, nuovo messaggio
    expect(conta('/orders/mit')).toBe(2)
    expect(conta('nexi-pay-by-link')).toBe(2)

    esitoCarta = 'EXECUTED'
    await giro('2027-01-09T08:30:00Z') // terzo giorno: passa, niente messaggio
    expect(conta('/orders/mit')).toBe(3)
    expect(conta('nexi-pay-by-link')).toBe(2)
    expect(db.booking_rate[0]).toMatchObject({ stato: 'pagata', pagata_con: 'carta' })
    expect(conta('generate-invoice-from-booking')).toBe(1)

    await giro('2027-01-10T08:30:00Z') // pagata: piu' niente
    expect(conta('/orders/mit')).toBe(3)
  })

  it('esito sconosciuto (giro interrotto): la carta non si riprova da sola, parte il link', async () => {
    prepara([{ scadenza: '2027-01-07', importo_cents: 150000, contract_id: 'CARTA1', stato: 'in_lavorazione', in_lavorazione_at: '2027-01-07T08:31:00.000Z', carta_tentata_at: '2027-01-07T08:31:00.000Z' }])
    await giro('2027-01-08T08:30:00Z')
    expect(conta('/orders/mit')).toBe(0)
    expect(conta('nexi-pay-by-link')).toBe(1)
    expect(chiamate.find(c => c.url.includes('send-whatsapp-notification'))!.body.templateKey).toBe('payment_link_customer')
  })

  it('promemoria il giorno prima, una volta', async () => {
    prepara([{ scadenza: '2027-01-08', importo_cents: 150000, contract_id: 'CARTA1', promemoria_inviato_at: null }])
    await giro('2027-01-07T08:30:00Z')
    await giro('2027-01-07T09:30:00Z')
    const wa = chiamate.filter(c => c.url.includes('send-whatsapp-notification'))
    expect(wa).toHaveLength(1)
    expect(wa[0].body).toMatchObject({ templateKey: 'rata_promemoria', customPhone: '+393331112223' })
    expect(wa[0].body.templateVars).toMatchObject({ '{numero_rata}': '1', '{importo}': '1500.00', '{scadenza}': '08/01/2027' })
    expect(conta('/orders/mit')).toBe(0)
  })

  it('ogni giorno: rate giornaliere addebitate un giorno alla volta', async () => {
    prepara([{ scadenza: '2027-01-07', importo_cents: 10000, contract_id: 'CARTA1' }, { scadenza: '2027-01-08', importo_cents: 10000, contract_id: 'CARTA1' }])
    await giro('2027-01-07T08:30:00Z')
    expect(conta('/orders/mit')).toBe(1)
    await giro('2027-01-08T08:30:00Z')
    expect(conta('/orders/mit')).toBe(2)
    expect(db.booking_rate.map(r => r.stato)).toEqual(['pagata', 'pagata'])
  })

  it('senza carta: solo link, rinnovato dopo 1 giorno', async () => {
    prepara([{ scadenza: '2027-01-07', importo_cents: 150000 }])
    await giro('2027-01-07T08:30:00Z')
    expect(conta('/orders/mit')).toBe(0)
    expect(conta('nexi-pay-by-link')).toBe(1)
    expect(chiamate.find(c => c.url.includes('send-whatsapp-notification'))!.body.templateKey).toBe('payment_link_customer')
    await giro('2027-01-07T15:30:00Z')
    expect(conta('nexi-pay-by-link')).toBe(1)
    await giro('2027-01-08T08:30:00Z')
    expect(conta('nexi-pay-by-link')).toBe(2)
  })

  it('due giri insieme: la carta si addebita una volta sola', async () => {
    prepara([{ scadenza: '2027-01-07', importo_cents: 150000, contract_id: 'CARTA1' }])
    vi.setSystemTime(new Date('2027-01-07T08:30:00Z'))
    const { handler } = await import('../rate-prelievo-cron')
    await Promise.all([(handler as any)({}, {}), (handler as any)({}, {})])
    expect(conta('/orders/mit')).toBe(1)
    expect(db.bookings[0].amount_paid).toBe(250000)
  })

  it('prenotazione annullata: niente addebito, niente link', async () => {
    prepara([{ scadenza: '2027-01-07', importo_cents: 150000, contract_id: 'CARTA1' }], { status: 'cancelled' })
    await giro('2027-01-07T08:30:00Z')
    expect(chiamate).toHaveLength(0)
  })

  it('una rata alla volta per prenotazione e allarme dopo 3 giorni, una volta', async () => {
    prepara([{ scadenza: '2027-01-01', importo_cents: 150000 }, { scadenza: '2027-01-02', importo_cents: 150000 }])
    await giro('2027-01-04T08:30:00Z')
    expect(conta('nexi-pay-by-link')).toBe(1)
    expect(chiamate.find(c => c.url.includes('nexi-pay-by-link'))!.body.rataId).toBe('r1')
    expect(db.alarm_events).toHaveLength(1)
    expect(db.alarm_events[0].alarm_id).toBe('pag_pagamento_scadenza')
    await giro('2027-01-05T08:30:00Z')
    expect(db.alarm_events).toHaveLength(1)
  })

  it('piano su IBAN: niente carta, niente link; allarme dopo 3 giorni', async () => {
    prepara([{ scadenza: '2027-01-07', importo_cents: 150000, contract_id: 'CARTA1', piano_id: 'p1' }])
    db.booking_rate_piani = [{ id: 'p1', iban: 'IT60X0542811101000000123456' }]
    await giro('2027-01-07T08:30:00Z')
    expect(chiamate).toHaveLength(0)
    await giro('2027-01-10T08:30:00Z')
    expect(chiamate).toHaveLength(0)
    expect(db.alarm_events[0].nota).toContain('IBAN')
    expect(db.booking_rate[0].stato).toBe('da_pagare')
  })

  it('piano su IBAN: la carta dell\'acconto non va sulle rate', async () => {
    prepara([{ scadenza: '2027-01-07', importo_cents: 150000, piano_id: 'p1' }])
    db.booking_rate_piani = [{ id: 'p1', booking_id: 'b1000000-0000', stato: 'attivo', iban: 'IT60X0542811101000000123456' }]
    const { collegaCartaAlleRate } = await import('./rate')
    const { createClient } = await import('@supabase/supabase-js')
    expect(await collegaCartaAlleRate((createClient as any)(), 'b1000000-0000', 'CARTA9')).toBe(0)
    expect(db.booking_rate[0].contract_id).toBeNull()
  })

  it('rate spente in Centralina: niente', async () => {
    prepara([{ scadenza: '2027-01-07', importo_cents: 150000, contract_id: 'CARTA1' }])
    db.centralina_pro_config[0].config.rate.attivo = false
    await giro('2027-01-07T08:30:00Z')
    expect(chiamate).toHaveLength(0)
  })

  it('ultima rata: prenotazione saldata', async () => {
    prepara([{ scadenza: '2027-01-07', importo_cents: 600000, contract_id: 'CARTA1' }])
    await giro('2027-01-07T08:30:00Z')
    expect(db.bookings[0]).toMatchObject({ amount_paid: 700000, payment_status: 'paid' })
  })
})

describe('registraRataPagata (link pagato)', () => {
  it('due callback per la stessa rata: conta una volta', async () => {
    prepara([{ scadenza: '2027-01-07', importo_cents: 150000 }])
    const { registraRataPagata } = await import('./rate')
    const { createClient } = await import('@supabase/supabase-js')
    const sb = (createClient as any)()
    expect(await registraRataPagata(sb, 'r1', { orderId: 'P1', con: 'link' })).toBe(true)
    expect(await registraRataPagata(sb, 'r1', { orderId: 'P1', con: 'link' })).toBe(false)
    expect(db.bookings[0].amount_paid).toBe(250000)
    expect(conta('generate-invoice-from-booking')).toBe(1)
  })
})
