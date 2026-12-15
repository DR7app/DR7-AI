// 15/12/2026 (direzione): il telefono del garante e' obbligatorio. Senza, il
// link di firma non gli arriva e il contratto resta fermo.

import { stessoNome } from './libretto'

export interface GaranteSenzaTelefono {
  nome: string
  /** Campi del modulo da riempire col numero. */
  campi: string[]
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Modulo = Record<string, any>

export const telefonoValido = (v: unknown) => String(v || '').replace(/\D/g, '').length >= 8

/** Garanti (solidali e proprietario del veicolo in cauzione) senza un numero valido. */
export function garantiSenzaTelefono(f: Modulo): GaranteSenzaTelefono[] {
  const mancanti: GaranteSenzaTelefono[] = []
  for (const n of [1, 2, 3]) {
    const nome = String(f[`garante_${n}_nome_cognome`] || '').trim()
    if (Number(f.garante_count) >= n && nome && !telefonoValido(f[`garante_${n}_telefono`])) {
      mancanti.push({ nome, campi: [`garante_${n}_telefono`] })
    }
  }
  if (f.cauzione_auto && f.cauzione_proprietario_tipo === 'diverso' && !telefonoValido(f.garante_phone)) {
    const nome = `${f.garante_nome || ''} ${f.garante_cognome || ''}`.trim()
    const gia = mancanti.find(m => stessoNome(m.nome, nome))
    const conNumero = [1, 2, 3].some(n => Number(f.garante_count) >= n && telefonoValido(f[`garante_${n}_telefono`]) && stessoNome(String(f[`garante_${n}_nome_cognome`] || ''), nome))
    if (gia) gia.campi.push('garante_phone')
    else if (nome && !conNumero) mancanti.push({ nome, campi: ['garante_phone'] })
  }
  return mancanti
}
