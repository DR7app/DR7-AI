import { describe, expect, it } from 'vitest'
import { togliSfondo } from './timbroPersonale'

const immagine = (w: number, h: number, colore: (x: number, y: number) => number[]) => {
  const px = new Uint8ClampedArray(w * h * 4)
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) px.set(colore(x, y), (y * w + x) * 4)
  return px
}
const dentro = (x: number, y: number) => x >= 4 && x <= 6 && y >= 3 && y <= 5
const alfa = (px: Uint8ClampedArray, w: number, x: number, y: number) => px[(y * w + x) * 4 + 3]

describe('togliSfondo', () => {
  it('toglie il bianco e tiene il timbro, ritagliato', () => {
    const px = immagine(12, 10, (x, y) => dentro(x, y) ? [20, 40, 160, 255] : [255, 255, 255, 255])
    expect(togliSfondo(px, 12, 10)).toEqual({ x: 4, y: 3, w: 3, h: 3 })
    expect(alfa(px, 12, 0, 0)).toBe(0)
    expect(alfa(px, 12, 5, 4)).toBe(255)
  })
  it('toglie anche un foglio grigio fotografato', () => {
    const px = immagine(12, 10, (x, y) => dentro(x, y) ? [20, 40, 160, 255] : [205 + (x % 3) * 5, 203, 198, 255])
    expect(togliSfondo(px, 12, 10)).toEqual({ x: 4, y: 3, w: 3, h: 3 })
  })
  it('un PNG gia\' trasparente resta com\'e\', bianco compreso', () => {
    const px = immagine(12, 10, (x, y) => dentro(x, y) ? [255, 255, 255, 255] : [0, 0, 0, 0])
    const prima = px.slice()
    expect(togliSfondo(px, 12, 10)).toEqual({ x: 4, y: 3, w: 3, h: 3 })
    expect(px).toEqual(prima)
  })
  it('immagine di un solo colore: niente timbro', () => {
    expect(togliSfondo(immagine(5, 5, () => [255, 255, 255, 255]), 5, 5)).toBeNull()
  })
})
