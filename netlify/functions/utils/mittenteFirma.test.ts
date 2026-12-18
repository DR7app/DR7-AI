import { describe, expect, it, vi } from 'vitest'
import type { SupabaseClient } from '@supabase/supabase-js'
import { emailMittente, segnaMittente } from './mittenteFirma'

function finto(email: string | null) {
  const update = vi.fn(() => ({ eq: vi.fn(async () => ({ error: null })) }))
  const sb = {
    auth: { getUser: vi.fn(async () => ({ data: { user: email ? { email } : null } })) },
    from: vi.fn(() => ({ update })),
  }
  return { sb: sb as unknown as SupabaseClient, update, getUser: sb.auth.getUser }
}

describe('mittenteFirma', () => {
  it('senza token o con token non JWT non chiede nulla', async () => {
    const { sb, getUser } = finto('a@b.it')
    expect(await emailMittente(sb, {})).toBeNull()
    expect(await emailMittente(sb, { authorization: 'Bearer token-admin' })).toBeNull()
    expect(getUser).not.toHaveBeenCalled()
  })

  it('salva l\'email in minuscolo di chi ha inviato', async () => {
    const { sb, update } = finto('Ilenia@DR7.it')
    await segnaMittente(sb, { authorization: 'Bearer aaa.bbb.ccc' }, 'r1')
    expect(update).toHaveBeenCalledWith({ inviato_da_email: 'ilenia@dr7.it' })
  })
})
