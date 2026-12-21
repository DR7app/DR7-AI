// 21/12/2026 (direzione): "PAS DE TRAIT DANS LES CODES, QUE DES CHIFFRES".
// Tutti i codici che riceve il cliente (Codici Sconto del Marketing,
// compleanno, buoni del wallet, recensioni, No Cauzione) sono SOLO cifre:
// niente lettere, niente trattini, niente prefisso. 8 cifre, la prima mai zero.
// Sostituisce il formato DR7-XXXX-XXXX del 19/12/2026: i codici gia' inviati
// (DR7-, BDAY-, BUONO-, NC-) restano validi.
// Usato dal gestionale e dalle Netlify functions.

/** Codice di sole cifre: 8 di norma, 10 per il ripiego anti-doppione (lungo = true). */
export function codiceSconto(lungo: boolean | number = false): string {
  const cifre = lungo === true || (typeof lungo === 'number' && lungo > 2) ? 10 : 8
  const n = new Uint32Array(cifre)
  globalThis.crypto.getRandomValues(n)
  return Array.from(n, (v, i) => String(i === 0 ? 1 + (v % 9) : v % 10)).join('')
}
