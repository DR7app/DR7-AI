import type { Handler } from '@netlify/functions'
import Anthropic from '@anthropic-ai/sdk'
import { corsHeaders } from './cors-headers'
import { requireAuth } from './require-auth'
import { normalizzaLibretto } from '../../src/utils/libretto'

/**
 * Legge il libretto (carta di circolazione o Documento Unico) del veicolo
 * lasciato in cauzione e ritorna veicolo e intestatario (15/12/2026,
 * direzione). Non salva niente: compila il modulo, lo staff controlla.
 *
 * Body: { file: string[] } — una o due immagini o PDF in base64 (fronte, retro).
 */
const PROMPT = `Queste immagini sono un libretto di circolazione italiano (carta di circolazione o Documento Unico di circolazione e di proprieta'), eventualmente fronte e retro.

Trascrivi ESATTAMENTE quello che leggi. Se un dato non e' leggibile o non c'e', OMETTILO: non indovinare e non dedurre.

Campi del documento:
- A = targa
- B = data di PRIMA immatricolazione (non la data di rilascio del documento, campo I)
- D.1 = marca
- D.3 = denominazione commerciale (il modello). Non usare D.2, che e' un codice.
- E = numero di telaio (17 caratteri)
- C.2 = proprietario: C.2.1 cognome o ragione sociale, C.2.2 nome, C.2.3 residenza o sede. Se C.2 manca, usa l'intestatario C.1 (C.1.1, C.1.2, C.1.3).
- Nascita e codice fiscale del proprietario solo se stampati.

Se il proprietario e' una societa' (anche leasing), scrivi la ragione sociale in "cognome" e ometti "nome".
Se ci sono tagliandi di passaggio di proprieta', vale il proprietario piu' recente.

Rispondi SOLO con JSON valido:
{
  "targa": "AB123CD",
  "marca": "",
  "modello": "",
  "telaio": "",
  "prima_immatricolazione": "YYYY-MM-DD",
  "cognome": "", "nome": "", "codice_fiscale": "",
  "data_nascita": "YYYY-MM-DD", "luogo_nascita": "", "provincia_nascita": "XX",
  "indirizzo": "via e numero civico", "cap": "5 cifre", "citta": "", "provincia": "XX"
}
Se non e' un libretto, rispondi {}.`

// Stessi modelli di extract-document-data, gia' in uso su questo account.
const MODELLI = ['claude-sonnet-4-6', 'claude-sonnet-4-5']

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function contenuto(data: string): any {
  if (data.startsWith('JVBERi')) return { type: 'document', source: { type: 'base64', media_type: 'application/pdf', data } }
  const tipo = data.startsWith('/9j/') ? 'image/jpeg' : data.startsWith('iVBORw') ? 'image/png'
    : data.startsWith('R0lGOD') ? 'image/gif' : data.startsWith('UklGR') ? 'image/webp' : null
  return tipo ? { type: 'image', source: { type: 'base64', media_type: tipo, data } } : null
}

export const handler: Handler = async (event) => {
  const headers = corsHeaders(event.headers.origin || event.headers.Origin)
  const risposta = (statusCode: number, corpo: unknown) => ({ statusCode, headers, body: JSON.stringify(corpo) })
  if (event.httpMethod === 'OPTIONS') return { statusCode: 200, headers, body: '' }
  if (event.httpMethod !== 'POST') return risposta(405, { error: 'Method Not Allowed' })

  const { error: authErr } = await requireAuth(event)
  if (authErr) return authErr

  let file: unknown = null
  try { file = JSON.parse(event.body || '{}').file } catch { /* sotto */ }
  if (!Array.isArray(file) || !file.length || file.length > 2 || file.some(f => typeof f !== 'string')) {
    return risposta(400, { error: 'Carica una o due foto del libretto' })
  }
  const immagini = (file as string[]).map(contenuto)
  if (immagini.some(i => !i)) return risposta(415, { error: 'Formato non supportato: usa una foto JPEG o PNG, oppure un PDF' })

  try {
    const anthropic = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY! })
    let uscita = ''
    for (const [i, model] of MODELLI.entries()) {
      try {
        const r = await anthropic.messages.create({ model, max_tokens: 1000, messages: [{ role: 'user', content: [...immagini, { type: 'text', text: PROMPT }] }] })
        uscita = r.content.map(c => (c.type === 'text' ? c.text : '')).join('')
        break
      } catch (e) {
        const stato = (e as { status?: number })?.status
        if (i === MODELLI.length - 1 || (stato !== 404 && stato !== 403)) throw e
      }
    }
    const json = uscita.match(/\{[\s\S]*\}/)?.[0]
    const dati = normalizzaLibretto(json ? JSON.parse(json) : null)
    if (!dati.targa && !dati.marca) return risposta(422, { error: 'Libretto non leggibile: riprova con una foto piu\' nitida' })
    return risposta(200, { success: true, dati })
  } catch (e) {
    console.error('[extract-libretto]', (e as Error)?.message || e)
    return risposta(500, { error: 'Lettura del libretto non riuscita, riprova o scrivi la targa a mano' })
  }
}
