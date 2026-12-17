// 18/12/2026 (direzione): i codici che riceve il cliente (compleanno, buoni
// del wallet) sono solo cifre, senza lettere ne' trattini: si dettano e si
// scrivono senza errori. Usato dal gestionale e dalle Netlify functions.

/** Codice di `cifre` cifre, la prima mai zero (resta uguale anche se qualcuno lo tratta da numero). */
export function codiceNumerico(cifre = 8): string {
  const n = new Uint32Array(cifre)
  globalThis.crypto.getRandomValues(n)
  return Array.from(n, (v, i) => String(i === 0 ? 1 + (v % 9) : v % 10)).join('')
}
