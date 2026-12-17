import { describe, expect, it, vi } from 'vitest'

const rpc = vi.fn()
const insert = vi.fn()
vi.mock('../supabaseClient', () => ({
    supabase: {
        rpc: (...a: unknown[]) => rpc(...a),
        from: () => ({ insert: (riga: unknown) => { insert(riga); return { select: () => ({ single: async () => ({ data: { timestamp: 'ORA_DB' }, error: null }) }) } } }),
    },
}))

import { puoCorreggereOrari, statoTimbratura, timbra, timbraturePossibili } from './timbratura'

const possibili = (...tipi: string[]) => timbraturePossibili(statoTimbratura(tipi))

describe('timbratura', () => {
    it('corregge a mano solo la direzione', () => {
        expect(['valerio@dr7.app', 'Ilenia@dr7.app', 'ophe@dr7.app'].every(puoCorreggereOrari)).toBe(true)
        expect(['davide@dr7.app', 'salvatore@dr7.app', 'michelecollu@dr7.app', '', null].some(puoCorreggereOrari)).toBe(false)
    })

    it('accende solo i pulsanti possibili, per tutta la giornata', () => {
        expect(possibili()).toEqual(['entrata'])
        expect(possibili('entrata')).toEqual(['pausa_inizio', 'uscita'])
        expect(possibili('entrata', 'pausa_inizio')).toEqual(['pausa_fine'])
        expect(possibili('entrata', 'pausa_inizio', 'pausa_fine')).toEqual(['pausa_inizio', 'uscita'])
        expect(possibili('entrata', 'pausa_inizio', 'pausa_fine', 'uscita')).toEqual([])
    })

    it('non manda mai un orario, nemmeno senza la migrazione', async () => {
        rpc.mockResolvedValueOnce({ data: 'ORA_SERVER', error: null })
        expect(await timbra('entrata', 'op')).toBe('ORA_SERVER')
        expect(rpc).toHaveBeenCalledWith('timbra', { p_tipo: 'entrata' })
        expect(insert).not.toHaveBeenCalled()

        rpc.mockResolvedValueOnce({ data: null, error: { code: 'PGRST202', message: 'assente' } })
        expect(await timbra('uscita', 'op')).toBe('ORA_DB')
        expect(insert).toHaveBeenCalledWith({ operatore_id: 'op', tipo: 'uscita' })
    })

    it('un rifiuto del server non viene aggirato', async () => {
        insert.mockClear()
        rpc.mockResolvedValueOnce({ data: null, error: { code: 'P0001', message: "Hai gia' timbrato l'uscita di oggi" } })
        await expect(timbra('uscita', 'op')).rejects.toThrow("gia' timbrato")
        expect(insert).not.toHaveBeenCalled()
    })
})
