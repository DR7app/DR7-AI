import { describe, expect, it, vi } from 'vitest'

const rpc = vi.fn()
const insert = vi.fn()
// 18/12/2026: risposta della tabella timbratura_regole (default: migrazione non eseguita).
let regole: { data: unknown; error: unknown } = { data: null, error: { code: '42P01', message: 'assente' } }
vi.mock('../supabaseClient', () => ({
    supabase: {
        rpc: (...a: unknown[]) => rpc(...a),
        from: (tabella: string) => tabella === 'timbratura_regole'
            ? { select: () => ({ eq: () => ({ maybeSingle: async () => regole }) }) }
            : { insert: (riga: unknown) => { insert(riga); return { select: () => ({ single: async () => ({ data: { timestamp: 'ORA_DB' }, error: null }) }) } } },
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

    it('con il controllo GPS acceso manda la posizione, con il solo WiFi no', async () => {
        const getCurrentPosition = vi.fn((ok: (p: unknown) => void) => ok({ coords: { latitude: 39.2231, longitude: 9.1374, accuracy: 7 } }))
        vi.stubGlobal('navigator', { geolocation: { getCurrentPosition } })
        regole = { data: { modo: 'gps', reti: [], sede_lat: 39.2231, sede_lng: 9.1374, raggio_m: 10 }, error: null }
        rpc.mockResolvedValueOnce({ data: 'ORA_SERVER', error: null })
        await timbra('entrata', 'op')
        expect(rpc).toHaveBeenLastCalledWith('timbra', { p_tipo: 'entrata', p_lat: 39.2231, p_lng: 9.1374, p_precisione: 7 })

        getCurrentPosition.mockClear()
        regole = { data: { modo: 'wifi', reti: [{ rete: '203.0.113.7/32' }], sede_lat: null, sede_lng: null, raggio_m: 10 }, error: null }
        rpc.mockResolvedValueOnce({ data: 'ORA_SERVER', error: null })
        await timbra('uscita', 'op')
        expect(getCurrentPosition).not.toHaveBeenCalled()
        expect(rpc).toHaveBeenLastCalledWith('timbra', { p_tipo: 'uscita', p_lat: null, p_lng: null, p_precisione: null })
        vi.unstubAllGlobals()
    })
})
