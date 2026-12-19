import { supabase } from '../supabaseClient'

/**
 * 18/12/2026 (direzione): cartella "Inviati" nelle tab DR7 Trust e Contratti.
 * Le richieste di firma partono da otto schermate diverse verso
 * signature-init e document-sign-init: invece di toccarle tutte, qui si
 * aggiunge il token di chi e' collegato, e la funzione ne ricava l'email
 * (netlify/functions/utils/mittenteFirma.ts). Un header Authorization gia'
 * presente non si tocca; senza sessione la chiamata parte come prima.
 */
const FUNZIONI = ['/.netlify/functions/signature-init', '/.netlify/functions/document-sign-init']

function urlDi(input: RequestInfo | URL): string {
  if (typeof input === 'string') return input
  if (input instanceof URL) return input.href
  return input.url
}

export function installaMittenteFirma(): void {
  const w = window as unknown as { __dr7MittenteFirma?: boolean }
  if (w.__dr7MittenteFirma || typeof window.fetch !== 'function') return
  w.__dr7MittenteFirma = true

  const originale = window.fetch.bind(window)
  window.fetch = async function (input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
    let url = ''
    try { url = urlDi(input) } catch { /* indirizzo non leggibile */ }
    const percorso = url.split('?')[0]
    if (!FUNZIONI.some(f => percorso.endsWith(f)) || input instanceof Request) return originale(input as RequestInfo, init)
    try {
      const headers = new Headers(init?.headers)
      if (!headers.has('Authorization')) {
        // 19/12/2026: mai aspettare la sessione piu' di 2 secondi. Il mittente e'
        // solo per la cartella "Inviati": l'invio del contratto non si blocca mai.
        const sessione = await Promise.race([
          supabase.auth.getSession().then(r => r.data.session).catch(() => null),
          new Promise<null>(r => setTimeout(() => r(null), 2000)),
        ])
        const token = sessione?.access_token
        if (token) {
          headers.set('Authorization', `Bearer ${token}`)
          return originale(input as RequestInfo, { ...init, headers })
        }
      }
    } catch { /* senza token si parte come prima */ }
    return originale(input as RequestInfo, init)
  }
}
