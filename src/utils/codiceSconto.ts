// 19/12/2026 (direzione): "TUTTO come codice sconto". I codici che riceve il
// cliente (compleanno, buoni del wallet) hanno lo stesso formato dei Codici
// Sconto del Marketing: DR7-XXXX-XXXX, stesse lettere e cifre (niente I, O, 0,
// 1 che si confondono). Usato dal gestionale e dalle Netlify functions.
// Sostituisce codiceNumerico (solo cifre, 18/12/2026): i codici gia' inviati
// restano validi.

const CHARSET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'

/** DR7-XXXX-XXXX (con `blocchi` = 3: DR7-XXXX-XXXX-XXXX, per il ripiego anti-doppione). */
export function codiceSconto(blocchi = 2): string {
  const n = new Uint32Array(blocchi * 4)
  globalThis.crypto.getRandomValues(n)
  const lettere = Array.from(n, v => CHARSET[v % CHARSET.length])
  const parti: string[] = []
  for (let i = 0; i < blocchi; i++) parti.push(lettere.slice(i * 4, i * 4 + 4).join(''))
  return `DR7-${parti.join('-')}`
}
