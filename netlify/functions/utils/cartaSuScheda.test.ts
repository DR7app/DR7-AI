import { describe, expect, it } from 'vitest'
import { idsCliente, salvaCartaSuScheda } from './cartaSuScheda'

const A = '11111111-1111-4111-8111-111111111111'
const U = '22222222-2222-4222-8222-222222222222'

// Finto client: filtra in memoria e registra le scritture.
function finto(righe: Record<string, unknown>[]) {
    const scritte: { id: unknown; metadata: Record<string, unknown> }[] = []
    const from = () => ({
        select: () => {
            let r = righe
            const q = {
                eq: (c: string, v: unknown) => { r = r.filter(x => x[c] === v); return q },
                ilike: (c: string, v: string) => { r = r.filter(x => String(x[c] || '').toLowerCase() === v.replace(/\\/g, '')); return q },
                order: () => q,
                limit: async (n: number) => ({ data: r.slice(0, n), error: null }),
            }
            return q
        },
        update: (v: { metadata: Record<string, unknown> }) => ({ eq: async (_c: string, id: unknown) => { scritte.push({ id, metadata: v.metadata }); return { error: null } } }),
    })
    return { client: { from }, scritte }
}
const carta = { nexi_contract_id: 'P1', nexi_card_masked_pan: '535910******6520' }

describe('carta sulla scheda cliente', () => {
    it('trova la scheda per id e per account del sito', async () => {
        const f = finto([{ id: A, user_id: U, email: 'x@y.it', metadata: {} }])
        expect(await salvaCartaSuScheda(f.client, [A], null, carta)).toBe(A)
        expect(await salvaCartaSuScheda(f.client, [U], null, carta)).toBe(A)
        expect(f.scritte[0].metadata.nexi_contract_id).toBe('P1')
    })
    it('email solo se scritta per intero; vuota non aggancia nessuno', async () => {
        const f = finto([{ id: A, email: 'Mario_R@y.it', metadata: {} }, { id: U, email: '', metadata: {} }])
        expect(await salvaCartaSuScheda(f.client, [], 'mario_r@Y.it', carta)).toBe(A)
        expect(await salvaCartaSuScheda(f.client, [], '', carta)).toBeNull()
        expect(f.scritte).toHaveLength(1)
    })
    it('id della prenotazione, senza doppioni e senza testo che non e\' un id', () => {
        expect(idsCliente({ user_id: U, booking_details: { customer: { id: A, customerId: A }, customer_id: 'nuovo' } })).toEqual([A, U])
        expect(idsCliente(null, { customer_id: A })).toEqual([A])
    })
})
