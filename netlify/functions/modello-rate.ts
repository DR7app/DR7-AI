/**
 * GET /modello-rate?tipo=vendita|autorizzazione — il modello PDF in uso, per
 * aprirlo da Centralina Pro > Pagamento a rate anche quando e' quello di base.
 */
import { Handler } from '@netlify/functions'
import { createClient } from '@supabase/supabase-js'
import { requireAuth } from './require-auth'
import { corsHeaders } from './cors-headers'
import { leggiModelloRate } from './utils/modelloRate'

export const handler: Handler = async (event) => {
  const headers = corsHeaders(event.headers.origin)
  if (event.httpMethod === 'OPTIONS') return { statusCode: 200, headers, body: '' }
  const { error } = await requireAuth(event as unknown as { headers: Record<string, string> })
  if (error) return error
  const tipo = event.queryStringParameters?.tipo
  if (tipo !== 'vendita' && tipo !== 'autorizzazione') return { statusCode: 400, headers, body: JSON.stringify({ error: 'tipo non valido' }) }
  const supabase = createClient(process.env.VITE_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!)
  const { bytes } = await leggiModelloRate(supabase, tipo)
  return {
    statusCode: 200,
    headers: { ...headers, 'Content-Type': 'application/pdf', 'Cache-Control': 'no-store' },
    body: Buffer.from(bytes).toString('base64'),
    isBase64Encoded: true,
  }
}
