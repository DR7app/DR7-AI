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
  return {
    supercar_importo: numero(o.supercar_importo, COMPLEANNO_BASE.supercar_importo, 0.01),
    supercar_spesa_min: numero(o.supercar_spesa_min, COMPLEANNO_BASE.supercar_spesa_min, 0),
    lavaggio_importo: numero(o.lavaggio_importo, COMPLEANNO_BASE.lavaggio_importo, 0.01),
    lavaggio_spesa_min: numero(o.lavaggio_spesa_min, COMPLEANNO_BASE.lavaggio_spesa_min, 0),
    validita_giorni: Math.max(1, Math.round(numero(o.validita_giorni, COMPLEANNO_BASE.validita_giorni, 1))),
  }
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
  return {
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
    value_type: 'fixed',
    single_use: true,
    status: 'active',
    customer_email: null,
    customer_phone: null,
    valid_from: now.toISOString(),
    valid_until: expires.toISOString(),
    message: `Codice compleanno — generato per ${customerName}`,
    usage_conditions: `Utilizzabile una sola volta. Valido ${c.validita_giorni} giorni.`,
    qr_url: null,
  }
  return [
    { ...comune, code: supercarCode, value_amount: c.supercar_importo, scope: ['supercar'], minimum_spend: c.supercar_spesa_min },
    { ...comune, code: lavaggioCode, value_amount: c.lavaggio_importo, scope: ['lavaggi'], minimum_spend: c.lavaggio_spesa_min },
  ]
}
