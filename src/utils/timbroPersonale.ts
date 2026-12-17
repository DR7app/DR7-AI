// 17/12/2026 (direzione): ognuno puo' usare il PROPRIO timbro in DR7 Trust,
// con sfondo o senza sfondo. Si conserva l'immagine originale; lo sfondo si
// toglie al momento dell'uso, cosi' la scelta si puo' sempre cambiare.
// File gemello nei due repo (gestionale e dr7trust.com): tenerli uguali.

/** Sul profilo di chi e' entrato (user_metadata.timbro): solo dove sta l'immagine e la scelta. */
export interface TimbroSalvato { file: string; senzaSfondo: boolean }
/** Pronto da mostrare e da stampare: PNG in data URL e misure in pixel. */
export interface TimbroPronto { dataUrl: string; w: number; h: number }

const LATO_MAX = 1000
// Distanza dal colore dello sfondo: sotto la prima sparisce, sopra la seconda resta intero.
const TUTTO_SFONDO = 28
const TUTTO_TIMBRO = 80

const mediana = (v: number[]) => v.sort((a, b) => a - b)[v.length >> 1]

/**
 * Rende trasparente lo sfondo (il colore che sta sul bordo dell'immagine).
 * Un'immagine gia' trasparente resta com'e'. Ritorna il riquadro che contiene
 * il timbro, o null se non resta niente (immagine di un solo colore).
 */
export function togliSfondo(px: Uint8ClampedArray, w: number, h: number): { x: number; y: number; w: number; h: number } | null {
  const bordo: number[] = []
  let totale = 0
  const guarda = (x: number, y: number) => {
    totale++
    const i = (y * w + x) * 4
    if (px[i + 3] > 128) bordo.push(i)
  }
  for (let x = 0; x < w; x++) { guarda(x, 0); guarda(x, h - 1) }
  for (let y = 0; y < h; y++) { guarda(0, y); guarda(w - 1, y) }
  if (bordo.length > totale / 2) {
    const [r, g, b] = [0, 1, 2].map(c => mediana(bordo.map(i => px[i + c])))
    for (let i = 0; i < px.length; i += 4) {
      const d = Math.max(Math.abs(px[i] - r), Math.abs(px[i + 1] - g), Math.abs(px[i + 2] - b))
      px[i + 3] = Math.round(px[i + 3] * Math.min(1, Math.max(0, (d - TUTTO_SFONDO) / (TUTTO_TIMBRO - TUTTO_SFONDO))))
    }
  }
  let x0 = w, y0 = h, x1 = -1, y1 = -1
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    if (px[(y * w + x) * 4 + 3] <= 16) continue
    if (x < x0) x0 = x
    if (x > x1) x1 = x
    if (y < y0) y0 = y
    if (y > y1) y1 = y
  }
  return x1 < 0 ? null : { x: x0, y: y0, w: x1 - x0 + 1, h: y1 - y0 + 1 }
}

function tela(w: number, h: number) {
  const c = document.createElement('canvas')
  c.width = w
  c.height = h
  const ctx = c.getContext('2d', { willReadFrequently: true })
  if (!ctx) throw new Error('immagine non leggibile da questo browser')
  return { c, ctx }
}

function apriImmagine(file: Blob): Promise<HTMLImageElement> {
  return new Promise((ok, no) => {
    const url = URL.createObjectURL(file)
    const img = new Image()
    img.onload = () => { URL.revokeObjectURL(url); ok(img) }
    img.onerror = () => { URL.revokeObjectURL(url); no(new Error('immagine non leggibile: usa un file PNG o JPG')) }
    img.src = url
  })
}

/** Immagine scelta -> PNG di misura ragionevole, da conservare com'e' (sfondo compreso). */
export async function originaleTimbro(file: Blob): Promise<Blob> {
  const img = await apriImmagine(file)
  const k = Math.min(1, LATO_MAX / Math.max(img.naturalWidth, img.naturalHeight))
  const { c, ctx } = tela(Math.max(1, Math.round(img.naturalWidth * k)), Math.max(1, Math.round(img.naturalHeight * k)))
  ctx.drawImage(img, 0, 0, c.width, c.height)
  return new Promise((ok, no) => c.toBlob(b => b ? ok(b) : no(new Error('immagine non convertita')), 'image/png'))
}

/** Timbro da mostrare e stampare: senza sfondo, oppure su fondo bianco. */
export async function preparaTimbro(originale: Blob, senzaSfondo: boolean): Promise<TimbroPronto> {
  const img = await apriImmagine(originale)
  const w = img.naturalWidth, h = img.naturalHeight
  const { c, ctx } = tela(w, h)
  if (!senzaSfondo) {
    ctx.fillStyle = '#ffffff'
    ctx.fillRect(0, 0, w, h)
    ctx.drawImage(img, 0, 0)
    return { dataUrl: c.toDataURL('image/png'), w, h }
  }
  ctx.drawImage(img, 0, 0)
  const dati = ctx.getImageData(0, 0, w, h)
  const r = togliSfondo(dati.data, w, h)
  if (!r) throw new Error('nell\'immagine non si distingue il timbro dallo sfondo')
  ctx.putImageData(dati, 0, 0)
  const t = tela(r.w, r.h)
  t.ctx.drawImage(c, r.x, r.y, r.w, r.h, 0, 0, r.w, r.h)
  return { dataUrl: t.c.toDataURL('image/png'), w: r.w, h: r.h }
}
