/**
 * 18/12/2026 (direzione): importi dei due codici di compleanno decisi in
 * Centralina Pro > Auguri di compleanno, non piu' fissi nel codice.
 * Salvati in `centralina_pro_config.config.compleanno_codici` (riga 'main').
 * Chiave assente o valori non validi = i valori di sempre (100/400, 10/40, 30 gg).
 * Li usano sia il cron send-birthday-messages sia l'invio a mano dal tab Compleanni.
 */
export const COMPLEANNO_CONFIG_KEY = 'compleanno_codici'

export type CodiciCompleanno = {
  supercar_importo: number
  supercar_spesa_min: number
  lavaggio_importo: number
  lavaggio_spesa_min: number
  validita_giorni: number
  // 21/12/2026 (direzione, video 21/12 21:13): "il format deve essere come il
  // codice sconto". Ogni codice ha le stesse scelte di Marketing > Nuovo Codice
  // Sconto: su cosa vale, euro o percentuale, monouso, messaggio e condizioni.
  // Chiavi assenti = come prima (noleggio Supercar / lavaggi, euro, monouso).
  supercar_scope?: string[]
  supercar_tipo?: TipoValore
  supercar_monouso?: boolean
  supercar_messaggio?: string
  supercar_condizioni?: string
  lavaggio_scope?: string[]
  lavaggio_tipo?: TipoValore
  lavaggio_monouso?: boolean
  lavaggio_messaggio?: string
  lavaggio_condizioni?: string
}

export type TipoValore = 'fixed' | 'percentage'
export type CodiceCompleanno = 'supercar' | 'lavaggio'

/** Le opzioni complete di uno dei due codici (valori di sempre se mancano). */
export function opzioniCodice(c: CodiciCompleanno, quale: CodiceCompleanno) {
  const scope = c[`${quale}_scope`]
  return {
    importo: c[`${quale}_importo`],
    spesaMin: c[`${quale}_spesa_min`],
    scope: scope && scope.length > 0 ? scope : (quale === 'supercar' ? ['supercar'] : ['lavaggi']),
    tipo: (c[`${quale}_tipo`] === 'percentage' ? 'percentage' : 'fixed') as TipoValore,
    monouso: c[`${quale}_monouso`] !== false,
    messaggio: (c[`${quale}_messaggio`] || '').trim(),
    condizioni: (c[`${quale}_condizioni`] || '').trim(),
  }
}

export const COMPLEANNO_BASE: CodiciCompleanno = {
  supercar_importo: 100,
  supercar_spesa_min: 400,
  lavaggio_importo: 10,
  lavaggio_spesa_min: 40,
  validita_giorni: 30,
}

function numero(v: unknown, base: number, min: number): number {
  const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() ? Number(v.replace(',', '.')) : NaN
  if (!Number.isFinite(n) || n < min) return base
  return Math.round(n * 100) / 100
}

export function normalizzaCodiciCompleanno(v: unknown): CodiciCompleanno {
  const o = (v && typeof v === 'object' ? v : {}) as Record<string, unknown>
  const out: CodiciCompleanno = {
    supercar_importo: numero(o.supercar_importo, COMPLEANNO_BASE.supercar_importo, 0.01),
    supercar_spesa_min: numero(o.supercar_spesa_min, COMPLEANNO_BASE.supercar_spesa_min, 0),
    lavaggio_importo: numero(o.lavaggio_importo, COMPLEANNO_BASE.lavaggio_importo, 0.01),
    lavaggio_spesa_min: numero(o.lavaggio_spesa_min, COMPLEANNO_BASE.lavaggio_spesa_min, 0),
    validita_giorni: Math.max(1, Math.round(numero(o.validita_giorni, COMPLEANNO_BASE.validita_giorni, 1))),
  }
  // 21/12/2026: opzioni come il Codice Sconto, salvate solo se scelte.
  for (const q of ['supercar', 'lavaggio'] as const) {
    const scope = o[`${q}_scope`]
    if (Array.isArray(scope)) {
      const pulito = scope.filter((x): x is string => typeof x === 'string' && x.trim() !== '').map(x => x.trim())
      if (pulito.length > 0) out[`${q}_scope`] = [...new Set(pulito)]
    }
    if (o[`${q}_tipo`] === 'percentage' || o[`${q}_tipo`] === 'fixed') out[`${q}_tipo`] = o[`${q}_tipo`] as TipoValore
    if (out[`${q}_tipo`] === 'percentage' && out[`${q}_importo`] > 100) out[`${q}_importo`] = 100
    if (typeof o[`${q}_monouso`] === 'boolean') out[`${q}_monouso`] = o[`${q}_monouso`] as boolean
    for (const k of ['messaggio', 'condizioni'] as const) {
      const t = o[`${q}_${k}`]
      if (typeof t === 'string' && t.trim()) out[`${q}_${k}`] = t.trim().slice(0, 2000)
    }
  }
  return out
}

/** Da config completa di Centralina Pro (o null) ai valori da usare. */
export function codiciCompleannoDaConfig(config: unknown): CodiciCompleanno {
  const c = (config && typeof config === 'object' ? config : {}) as Record<string, unknown>
  return normalizzaCodiciCompleanno(c[COMPLEANNO_CONFIG_KEY])
}

/** 100 -> "100", 12.5 -> "12,50": come si scrive un importo nel messaggio. */
export function importoTesto(n: number): string {
  return Number.isInteger(n) ? String(n) : n.toFixed(2).replace('.', ',')
}

/** Le variabili del template compleanno che dipendono dagli importi. */
export function variabiliImportiCompleanno(c: CodiciCompleanno): Record<string, string> {
  // 21/12/2026: {sconto_*} = "100 €" oppure "10%", secondo il tipo scelto.
  const sconto = (q: CodiceCompleanno) => {
    const o = opzioniCodice(c, q)
    return o.tipo === 'percentage' ? `${importoTesto(o.importo)}%` : `${importoTesto(o.importo)} €`
  }
  return {
    sconto_noleggio: sconto('supercar'),
    sconto_supercar: sconto('supercar'),
    sconto_lavaggio: sconto('lavaggio'),
    importo_noleggio: importoTesto(c.supercar_importo),
    importo_supercar: importoTesto(c.supercar_importo),
    importo_lavaggio: importoTesto(c.lavaggio_importo),
    spesa_min_noleggio: importoTesto(c.supercar_spesa_min),
    spesa_min_supercar: importoTesto(c.supercar_spesa_min),
    spesa_min_lavaggio: importoTesto(c.lavaggio_spesa_min),
    validita_giorni: String(c.validita_giorni),
  }
}

/** Le due righe da inserire in discount_codes. */
export function righeCodiciCompleanno(
  c: CodiciCompleanno,
  supercarCode: string,
  lavaggioCode: string,
  customerName: string,
  now: Date = new Date(),
) {
  const expires = new Date(now)
  expires.setDate(expires.getDate() + c.validita_giorni)
  expires.setHours(23, 59, 59, 999)
  const comune = {
    code_type: 'codice_sconto',
    status: 'active',
    customer_email: null,
    customer_phone: null,
    valid_from: now.toISOString(),
    valid_until: expires.toISOString(),
    qr_url: null,
  }
  // 21/12/2026: ogni codice con le sue opzioni (Centralina Pro > Auguri di compleanno).
  const riga = (q: CodiceCompleanno, code: string) => {
    const o = opzioniCodice(c, q)
    const sostituisci = (t: string) => t.split('{nome}').join(customerName).split('{validita_giorni}').join(String(c.validita_giorni))
    return {
      ...comune,
      code,
      value_type: o.tipo,
      value_amount: o.importo,
      scope: o.scope,
      minimum_spend: o.spesaMin,
      single_use: o.monouso,
      message: o.messaggio ? sostituisci(o.messaggio) : `Codice compleanno — generato per ${customerName}`,
      usage_conditions: o.condizioni
        ? sostituisci(o.condizioni)
        : `${o.monouso ? 'Utilizzabile una sola volta. ' : ''}Valido ${c.validita_giorni} giorni.`,
    }
  }
  return [riga('supercar', supercarCode), riga('lavaggio', lavaggioCode)]
}
