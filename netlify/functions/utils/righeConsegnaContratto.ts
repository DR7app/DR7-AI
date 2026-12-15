import { rgb, type PDFDocument, type PDFFont } from 'pdf-lib'

/**
 * 15/12/2026 (direzione): righe "Km alla consegna / Carburante alla
 * riconsegna" e "Territorio consentito" in fondo a DATI DEL VEICOLO LOCATO.
 *
 * Il modello non ha queste caselle e la prima pagina e' piena fino in fondo:
 * le righe si disegnano SOTTO l'ultima e poi la pagina si stringe in altezza
 * di circa il 4% per farle rientrare. Firme e sigilli stanno sull'ultima
 * pagina e non si spostano. Va chiamata dopo l'appiattimento del modulo e
 * dopo ogni altro disegno sulla prima pagina.
 */
export function aggiungiRigheConsegna(
  doc: PDFDocument,
  ultimaRiga: { pagina: number; x: number; y: number; w: number; h: number },
  dati: { km: string; carburante: string; territorio: string },
  normale: PDFFont,
  grassetto: PDFFont,
): boolean {
  const pg = doc.getPages()[ultimaRiga.pagina]
  // Solo se la riga dei km e' davvero l'ultima della pagina.
  if (!pg || ultimaRiga.y > 30) return false
  const nero = rgb(0.11, 0.11, 0.1)
  const SX = 22, DX = 573.2, ALTEZZA = 19, CIMA = 837
  const fondo = ultimaRiga.y - 4.6
  const celle: [string, string][][] = [
    [['Km alla consegna:', dati.km], ['Carburante alla riconsegna:', dati.carburante]],
    ...(dati.territorio ? [[['Territorio consentito:', dati.territorio]] as [string, string][]] : []),
  ]

  celle.forEach((riga, i) => {
    const su = fondo - i * ALTEZZA
    const giu = su - ALTEZZA
    const largh = (DX - SX) / riga.length
    for (const x of [SX, DX]) pg.drawLine({ start: { x, y: su + 1 }, end: { x, y: giu }, thickness: 1, color: nero })
    pg.drawLine({ start: { x: SX, y: giu }, end: { x: DX, y: giu }, thickness: 1, color: nero })
    riga.forEach(([etichetta, valore], c) => {
      const x = SX + c * largh
      if (c > 0) pg.drawLine({ start: { x, y: su }, end: { x, y: giu }, thickness: 0.8, color: nero })
      pg.drawText(etichetta, { x: x + 4, y: giu + 6.5, size: 8, font: grassetto, color: nero })
      const xv = x + 4 + grassetto.widthOfTextAtSize(etichetta, 8) + 5
      const spazio = x + largh - 4 - xv
      let t = valore
      while (t.length > 1 && normale.widthOfTextAtSize(t, 7) > spazio) t = t.slice(0, -1)
      pg.drawText(t, { x: xv, y: giu + 6.8, size: 7, font: normale, color: rgb(0, 0, 0) })
    })
  })

  const nuovoFondo = fondo - celle.length * ALTEZZA
  const scala = (CIMA - fondo) / (CIMA - nuovoFondo)
  pg.scaleContent(1, scala)
  pg.translateContent(0, fondo - nuovoFondo * scala)
  return true
}
