import { describe, expect, it } from 'vitest'
import { normalizzaTerritorio, quadroContratto, territorioContratto, VEDERE_QUADRO } from './condizioniConsegna'

describe('condizioni di consegna', () => {
  it('default: vedere quadro strumenti', () => {
    expect(quadroContratto({})).toEqual({ km: VEDERE_QUADRO, carburante: VEDERE_QUADRO })
    expect(quadroContratto({ vedere_quadro_strumenti: true, km_consegna: '100' }).km).toBe(VEDERE_QUADRO)
  })
  it('spunta tolta: valori scritti, vuoto = vedere quadro', () => {
    expect(quadroContratto({ vedere_quadro_strumenti: false, km_consegna: '12500', carburante_riconsegna: '8/8' })).toEqual({ km: '12500 Km', carburante: '8/8' })
    expect(quadroContratto({ vedere_quadro_strumenti: false, km_consegna: 0 }).km).toBe('0 Km')
    expect(quadroContratto({ vedere_quadro_strumenti: false }).carburante).toBe(VEDERE_QUADRO)
  })
  it('territorio: predefinito sulle nuove, niente sulle vecchie', () => {
    expect(territorioContratto({}, '2026-12-16T10:00:00Z', undefined)).toBe('Tutta la Sardegna')
    expect(territorioContratto({}, '2026-12-16T10:00:00Z', { tipo: 'italia' })).toBe("Tutta l'Italia")
    expect(territorioContratto({}, '2026-12-01T10:00:00Z', { tipo: 'italia' })).toBe('')
  })
  it('la scelta della prenotazione vince sul predefinito', () => {
    const italia = { tipo: 'italia' }
    expect(territorioContratto({ territorio_consentito: { tipo: 'sardegna' } }, null, italia)).toBe('Tutta la Sardegna')
    expect(territorioContratto({ territorio_consentito: { tipo: 'regione', dettaglio: 'Lazio' } }, '2026-12-01T10:00:00Z', italia)).toBe('Lazio')
    expect(territorioContratto({ territorio_consentito: { tipo: 'paese', dettaglio: '' } }, null, undefined)).toBe('Tutta la Sardegna')
  })
  it('predefinito incompleto = Sardegna', () => {
    expect(normalizzaTerritorio({ tipo: 'citta', dettaglio: ' ' })).toEqual({ tipo: 'sardegna', dettaglio: '' })
  })
})
