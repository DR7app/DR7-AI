/**
 * LOGO DEL CONTRATTO GRANDE QUANTO IL SUO RIQUADRO (15/12/2026, direzione).
 *
 * Il logo (DR7logo1.png) e' un quadrato 500x500 con la scritta DR7 al centro
 * e tanto vuoto trasparente intorno. Adattato al riquadro del modello
 * (142x56 pt) usciva minuscolo: contava il quadrato, non la scritta.
 * Qui si misura la parte disegnata (pixel non trasparenti, o non bianchi se
 * il PNG non ha trasparenza) e si adatta QUELLA al riquadro.
 */
import * as UPNGmod from '@pdf-lib/upng'

// Il pacchetto esporta UPNG come default, i tipi come nomi; e a seconda di come
// lo carica il bundler il default puo' essere annidato due volte. Si prende il
// primo livello che ha davvero decode().
type ModUpng = typeof UPNGmod
const UPNG: ModUpng = (() => {
  let m: unknown = UPNGmod
  for (let i = 0; i < 3 && m; i++) {
    if (typeof (m as ModUpng).decode === 'function') return m as ModUpng
    m = (m as { default?: unknown }).default
  }
  return UPNGmod
})()

export interface Contenuto { x: number; y: number; w: number; h: number; larghezza: number; altezza: number }

/** Parte disegnata del PNG, in pixel (origine in alto a sinistra). null se non si legge. */
export function contenutoPng(bytes: Uint8Array): Contenuto | null {
  try {
    const buf = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer
    const img = UPNG.decode(buf)
    const rgba = new Uint8Array(UPNG.toRGBA8(img)[0])
    const { width, height } = img
    const pieno = (i: number) => rgba[i + 3] > 16 && !(rgba[i] > 245 && rgba[i + 1] > 245 && rgba[i + 2] > 245)
    let x0 = width, y0 = height, x1 = -1, y1 = -1
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        if (!pieno((y * width + x) * 4)) continue
        if (x < x0) x0 = x
        if (x > x1) x1 = x
        if (y < y0) y0 = y
        if (y > y1) y1 = y
      }
    }
    if (x1 < 0) return null
    return { x: x0, y: y0, w: x1 - x0 + 1, h: y1 - y0 + 1, larghezza: width, altezza: height }
  } catch {
    return null
  }
}

/**
 * Dove disegnare l'immagine INTERA (coordinate PDF, origine in basso) perche'
 * la sua parte disegnata stia centrata nel riquadro, grande quanto il riquadro
 * meno il margine. Senza `contenuto` si adatta l'immagine intera, come prima.
 */
export function posizioneLogo(
  rq: { x: number; y: number; w: number; h: number },
  img: { width: number; height: number },
  contenuto: Contenuto | null,
): { x: number; y: number; width: number; height: number } {
  const margine = Math.min(4, rq.h * 0.05)
  const maxW = rq.w - margine * 2
  const maxH = rq.h - margine * 2
  // Il PNG puo' avere una densita' diversa dai pixel letti: si lavora in proporzione.
  const c = contenuto ?? { x: 0, y: 0, w: img.width, h: img.height, larghezza: img.width, altezza: img.height }
  const kx = img.width / c.larghezza
  const ky = img.height / c.altezza
  const cw = c.w * kx, ch = c.h * ky
  const scala = Math.min(maxW / cw, maxH / ch)
  const cx = rq.x + rq.w / 2
  const cy = rq.y + rq.h / 2
  const centroX = (c.x * kx + cw / 2) * scala
  // Dal basso dell'immagine al centro della parte disegnata.
  const centroYDalBasso = (img.height - (c.y * ky + ch / 2)) * scala
  return { x: cx - centroX, y: cy - centroYDalBasso, width: img.width * scala, height: img.height * scala }
}
