import { describe, expect, it, vi } from 'vitest'
vi.mock('../supabaseClient', () => ({ supabase: {} }))
import { cartaDaMetadata } from './carteClienti'

describe('icona carta tokenizzata', () => {
  it('nessuna carta = nessuna icona', () => {
    expect(cartaDaMetadata(null)).toBeNull()
    expect(cartaDaMetadata({ patente: {} })).toBeNull()
  })
  it('carta addebitabile', () => {
    expect(cartaDaMetadata({ nexi_cards: [{ contractId: 'P1', maskedPan: '535910******6520', circuit: 'Mastercard' }] }))
      .toEqual({ addebitabile: true, etichetta: 'Mastercard **** 6520' })
  })
  it('carta salvata senza token: non addebitabile', () => {
    expect(cartaDaMetadata({ nexi_cards: [{ contractId: 'P1', nonAddebitabile: true }] })?.addebitabile).toBe(false)
    expect(cartaDaMetadata({ nexi_contract_id: 'P1', nexi_card_non_addebitabile: true })?.addebitabile).toBe(false)
  })
  it('basta una carta buona fra piu\' carte', () => {
    expect(cartaDaMetadata({ nexi_cards: [{ contractId: 'A', nonAddebitabile: true, isDefault: true, maskedPan: '111111******1111' }, { contractId: 'B', maskedPan: '222222******2222' }] })?.addebitabile).toBe(true)
  })
})
