// Theme Manager (23/12/2026, richiesta direzione): decorazioni del sito per
// le feste. Il sito resta com'e' (colori, logo, struttura, prenotazioni):
// sopra si disegna solo un velo di decorazioni animate, che non si tocca
// (pointer-events: none) e non entra nelle pagine di pagamento e firma.
//
// STESSO FILE nei due progetti: ~/Sito/utils/temaFestivo.ts e
// ~/DR7-staging/src/utils/temaFestivo.ts (l'anteprima in Centralina Pro usa
// lo stesso disegno del sito). Se si cambia uno, si copia nell'altro.
//
// Configurazione in centralina_pro_config.config.tema_festivo (riga 'main').
// Le date della programmazione sono ora di Roma, 'YYYY-MM-DDTHH:mm'.

export type Effetto =
  | 'neve' | 'luci' | 'fuochi' | 'coriandoli' | 'stelle_scia' | 'befana'
  | 'cuori' | 'petali' | 'maschere' | 'mimosa' | 'uova' | 'bolle' | 'onde'
  | 'palme' | 'zucche' | 'pipistrelli' | 'scintille' | 'lampo' | 'ghirlanda_oro'
  | 'polvere_oro' | 'bagliori' | 'bokeh' | 'nastro' | 'angoli_natale' | 'luci_menu'

export interface DefTema {
  id: string
  nome: string
  descrizione: string
  effetti: Effetto[]
  colori: string[]
}

export interface Programmazione {
  id: string
  tema: string
  da: string // 'YYYY-MM-DDTHH:mm' ora di Roma
  a: string
}

export interface ConfigTemaFestivo {
  /** Tema scelto a mano ('standard' = sito originale). */
  tema: string
  /** Fino a quando vale la scelta a mano; vuoto = finche' non si cambia. Poi torna Standard. */
  fino_a: string
  /** Programmazione automatica accesa: le fasce di giorni vincono sulla scelta a mano. */
  automatico: boolean
  programmazione: Programmazione[]
  /** 1 = leggero ... 5 = pieno. */
  intensita: number
  /** Spento = decorazioni ferme (nessun movimento). */
  animazioni: boolean
  /** Spento = niente decorazioni sul telefono. */
  su_telefono: boolean
  temi_personalizzati: DefTema[]
}

export const CONFIG_TEMA_BASE: ConfigTemaFestivo = {
  tema: 'standard', fino_a: '', automatico: false, programmazione: [],
  intensita: 3, animazioni: true, su_telefono: true, temi_personalizzati: [],
}

const ORO = ['#d4af37', '#f1d27a', '#b8892b', '#fff1c1']

export const TEMI: DefTema[] = [
  { id: 'standard', nome: 'Standard', descrizione: 'Sito originale, senza decorazioni', effetti: [], colori: [] },
  // 23/12/2026 (direzione: "lo spirito lusso"): niente rosso e verde da
  // bancarella. Avorio e oro come il sito: neve fine, polvere d'oro, bagliori,
  // un filo d'oro con luci calde appena accennate.
  { id: 'natale', nome: 'Natale', descrizione: 'Filo di luci calde sotto il menu, neve fine e polvere d\'oro', effetti: ['neve', 'polvere_oro', 'luci_menu'], colori: ['#f6f3ed', '#d4af37', '#f1d27a'] },
  { id: 'capodanno', nome: 'Capodanno', descrizione: "Fuochi d'artificio dorati e polvere d'oro", effetti: ['fuochi', 'polvere_oro', 'bagliori'], colori: ORO },
  { id: 'epifania', nome: 'Epifania', descrizione: 'Befana sulla scopa, stelle e scie luminose', effetti: ['stelle_scia', 'befana'], colori: ['#fff1c1', '#d4af37', '#ffffff'] },
  { id: 'san_valentino', nome: 'San Valentino', descrizione: 'Cuori e petali di rosa', effetti: ['cuori', 'petali'], colori: ['#c2185b', '#e57373', '#f8bbd0', '#d4af37'] },
  { id: 'carnevale', nome: 'Carnevale', descrizione: 'Maschere e coriandoli', effetti: ['maschere', 'coriandoli'], colori: ['#d4af37', '#8e24aa', '#00acc1', '#e53935', '#43a047'] },
  { id: 'festa_donna', nome: 'Festa della Donna', descrizione: 'Mimose', effetti: ['mimosa'], colori: ['#f9d71c', '#fbe36a', '#e6c200', '#7cb342'] },
  { id: 'festa_papa', nome: 'Festa del Papà', descrizione: 'Scintille blu e oro', effetti: ['scintille', 'ghirlanda_oro'], colori: ['#d4af37', '#5c8dd6', '#f1d27a'] },
  { id: 'festa_mamma', nome: 'Festa della Mamma', descrizione: 'Petali e cuori rosa', effetti: ['petali', 'cuori'], colori: ['#f8bbd0', '#f48fb1', '#d4af37'] },
  { id: 'pasqua', nome: 'Pasqua', descrizione: 'Uova dorate e petali di primavera', effetti: ['uova', 'petali'], colori: ['#d4af37', '#f1d27a', '#c5e1a5', '#f8bbd0', '#b3e5fc'] },
  { id: 'summer', nome: 'Summer Edition', descrizione: 'Palme, mare e atmosfera Costa Smeralda', effetti: ['palme', 'onde', 'bolle'], colori: ['#4dd0e1', '#26c6da', '#b2ebf2', '#d4af37'] },
  { id: 'ferragosto', nome: 'Ferragosto', descrizione: 'Mare e riflessi di sole', effetti: ['onde', 'bolle', 'scintille'], colori: ['#4dd0e1', '#ffd54f', '#d4af37', '#ffffff'] },
  { id: 'halloween', nome: 'Halloween', descrizione: 'Zucche, pipistrelli e braci', effetti: ['zucche', 'pipistrelli', 'scintille'], colori: ['#ff8f00', '#ef6c00', '#7b1fa2'] },
  { id: 'black_friday', nome: 'Black Friday', descrizione: 'Scintille oro e lampi promozionali', effetti: ['scintille', 'lampo'], colori: ORO },
  { id: 'anniversario', nome: 'Anniversario DR7', descrizione: 'Coriandoli e scintille dorate', effetti: ['coriandoli', 'scintille', 'ghirlanda_oro'], colori: ORO },
]

export const ETICHETTA_EFFETTO: Record<Effetto, string> = {
  neve: 'Neve', luci: 'Luci in alto', fuochi: "Fuochi d'artificio", coriandoli: 'Coriandoli',
  stelle_scia: 'Stelle con scia', befana: 'Befana sulla scopa', cuori: 'Cuori', petali: 'Petali',
  maschere: 'Maschere', mimosa: 'Mimosa', uova: 'Uova', bolle: 'Bolle/riflessi', onde: 'Onde in basso',
  palme: 'Palme ai lati', zucche: 'Zucche', pipistrelli: 'Pipistrelli', scintille: 'Scintille',
  lampo: 'Lampo di luce', ghirlanda_oro: 'Filo dorato in alto',
  polvere_oro: "Polvere d'oro", bagliori: 'Bagliori', bokeh: 'Luci sfocate', nastro: "Nastro con fiocco", angoli_natale: 'Ghirlande vere negli angoli (foto)', luci_menu: 'Filo di luci sotto il menu',
}

export function normalizzaConfig(v: unknown): ConfigTemaFestivo {
  const o = (v && typeof v === 'object' ? v : {}) as Record<string, unknown>
  const num = Number(o.intensita)
  return {
    tema: typeof o.tema === 'string' && o.tema ? o.tema : 'standard',
    fino_a: typeof o.fino_a === 'string' ? o.fino_a : '',
    automatico: o.automatico === true,
    programmazione: Array.isArray(o.programmazione)
      ? (o.programmazione as Programmazione[]).filter(p => p && typeof p.tema === 'string' && typeof p.da === 'string' && typeof p.a === 'string')
      : [],
    intensita: Number.isFinite(num) ? Math.min(5, Math.max(1, Math.round(num))) : 3,
    animazioni: o.animazioni !== false,
    su_telefono: o.su_telefono !== false,
    temi_personalizzati: Array.isArray(o.temi_personalizzati)
      ? (o.temi_personalizzati as DefTema[]).filter(t => t && typeof t.id === 'string' && Array.isArray(t.effetti))
      : [],
  }
}

export function tuttiITemi(cfg: ConfigTemaFestivo): DefTema[] {
  return [...TEMI, ...cfg.temi_personalizzati.filter(t => !TEMI.some(b => b.id === t.id))]
}

/** Adesso, ora di Roma, nel formato delle date salvate ('YYYY-MM-DDTHH:mm'). */
export function adessoRoma(d: Date = new Date()): string {
  const p = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Europe/Rome', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false,
  }).formatToParts(d)
  const g = (t: string) => p.find(x => x.type === t)?.value || '00'
  return `${g('year')}-${g('month')}-${g('day')}T${g('hour') === '24' ? '00' : g('hour')}:${g('minute')}`
}

/** Il tema da mostrare adesso: fascia programmata > scelta a mano (se non scaduta) > Standard. */
export function temaAttivo(cfg: ConfigTemaFestivo, ora: string = adessoRoma()): { tema: string; motivo: string } {
  if (cfg.automatico) {
    const attive = cfg.programmazione.filter(p => p.da <= ora && ora < p.a).sort((x, y) => (x.da < y.da ? 1 : -1))
    if (attive.length) return { tema: attive[0].tema, motivo: 'programmazione' }
  }
  if (cfg.tema !== 'standard' && (!cfg.fino_a || ora < cfg.fino_a)) return { tema: cfg.tema, motivo: 'scelta' }
  return { tema: 'standard', motivo: 'standard' }
}

// ── Calendario proposto (si puo' modificare dopo) ─────────────────────────
function pasquaDi(anno: number): Date {
  // Algoritmo di Meeus/Jones/Butcher (calendario gregoriano).
  const a = anno % 19, b = Math.floor(anno / 100), c = anno % 100
  const d = Math.floor(b / 4), e = b % 4, f = Math.floor((b + 8) / 25), g = Math.floor((b - f + 1) / 3)
  const h = (19 * a + b - d - g + 15) % 30, i = Math.floor(c / 4), k = c % 4
  const l = (32 + 2 * e + 2 * i - h - k) % 7, m = Math.floor((a + 11 * h + 22 * l) / 451)
  const mese = Math.floor((h + l - 7 * m + 114) / 31), giorno = ((h + l - 7 * m + 114) % 31) + 1
  return new Date(Date.UTC(anno, mese - 1, giorno))
}
const ymd = (d: Date) => d.toISOString().slice(0, 10)
const piu = (d: Date, n: number) => new Date(d.getTime() + n * 86400000)
const ilGiorno = (a: number, m: number, g: number) => new Date(Date.UTC(a, m - 1, g))
/** n-esima domenica del mese (1 = prima). */
function domenica(anno: number, mese: number, n: number): Date {
  const primo = ilGiorno(anno, mese, 1)
  return piu(primo, ((7 - primo.getUTCDay()) % 7) + (n - 1) * 7)
}
/** Black Friday: il venerdi' dopo il quarto giovedi' di novembre. */
function blackFriday(anno: number): Date {
  const primo = ilGiorno(anno, 11, 1)
  const giovedi = piu(primo, ((4 - primo.getUTCDay() + 7) % 7) + 21)
  return piu(giovedi, 1)
}

/** Le fasce proposte per un anno (dal giorno all'ora 00:00, fino al giorno dopo l'ultimo). */
export function calendarioProposto(anno: number): Programmazione[] {
  const pasqua = pasquaDi(anno)
  const martediGrasso = piu(pasqua, -47)
  const f = (tema: string, da: Date, aIncluso: Date): Programmazione => ({
    id: `${tema}-${anno}`, tema, da: `${ymd(da)}T00:00`, a: `${ymd(piu(aIncluso, 1))}T00:00`,
  })
  return [
    f('epifania', ilGiorno(anno, 1, 3), ilGiorno(anno, 1, 6)),
    f('san_valentino', ilGiorno(anno, 2, 10), ilGiorno(anno, 2, 14)),
    f('carnevale', piu(martediGrasso, -6), martediGrasso),
    f('festa_donna', ilGiorno(anno, 3, 6), ilGiorno(anno, 3, 8)),
    f('festa_papa', ilGiorno(anno, 3, 17), ilGiorno(anno, 3, 19)),
    f('pasqua', piu(pasqua, -7), piu(pasqua, 1)),
    f('festa_mamma', piu(domenica(anno, 5, 2), -3), domenica(anno, 5, 2)),
    f('summer', ilGiorno(anno, 6, 15), ilGiorno(anno, 8, 9)),
    f('ferragosto', ilGiorno(anno, 8, 10), ilGiorno(anno, 8, 16)),
    f('summer', ilGiorno(anno, 8, 17), ilGiorno(anno, 9, 10)),
    f('halloween', ilGiorno(anno, 10, 25), ilGiorno(anno, 10, 31)),
    f('black_friday', piu(blackFriday(anno), -4), piu(blackFriday(anno), 3)),
    f('natale', ilGiorno(anno, 12, 8), ilGiorno(anno, 12, 27)),
    { id: `capodanno-${anno}`, tema: 'capodanno', da: `${anno}-12-28T00:00`, a: `${anno + 1}-01-03T00:00` },
  ].map((p, i) => ({ ...p, id: `${p.id}-${i}` }))
}

// ── Disegno ───────────────────────────────────────────────────────────────
interface Particella {
  e: Effetto; x: number; y: number; vx: number; vy: number; r: number; a: number; va: number
  colore: string; vita: number; maxVita: number; fase: number
}

const PER_EFFETTO: Partial<Record<Effetto, number>> = {
  polvere_oro: 22, bagliori: 5, bokeh: 7,
  neve: 30, coriandoli: 45, stelle_scia: 6, cuori: 18, petali: 24, maschere: 6, mimosa: 22,
  uova: 8, bolle: 26, zucche: 5, pipistrelli: 5, scintille: 30,
}

export interface Decoratore { avvia(): void; ferma(): void; ridimensiona(): void }

/**
 * Disegna il tema su un canvas. `intensita` 1..5, `animato` false = un solo
 * fotogramma fermo. Si mette in pausa da solo quando la scheda non e' visibile.
 */
export function creaDecoratore(canvas: HTMLCanvasElement, tema: DefTema, intensita: number, animato: boolean): Decoratore {
  const ctx = canvas.getContext('2d')!
  const colori = tema.colori.length ? tema.colori : ORO
  const col = () => colori[Math.floor(Math.random() * colori.length)]
  let W = 0, H = 0, dpr = 1, raf = 0, ultimo = 0, t = 0
  let particelle: Particella[] = []
  let razzi: Particella[] = []
  let prossimoFuoco = 0, prossimaBefana = 3, befanaX = -1, prossimoLampo = 4, lampo = -1
  const k = 0.25 + intensita * 0.2 // 1 -> 0.45, 3 -> 0.85, 5 -> 1.25 (sobrio: e' un sito di lusso)

  function quante(e: Effetto) {
    const base = PER_EFFETTO[e] || 0
    const scala = Math.min(1, Math.max(0.45, W / 1440))
    return Math.round(base * k * scala)
  }

  function nuova(e: Effetto, ovunque: boolean): Particella {
    const sale = e === 'bolle' || e === 'scintille' || e === 'bokeh'
    const p: Particella = {
      e, x: Math.random() * W, y: ovunque ? Math.random() * H : (sale ? H + 20 : -20),
      vx: 0, vy: 0, r: 2, a: Math.random() * Math.PI * 2, va: (Math.random() - 0.5) * 0.04,
      colore: col(), vita: 0, maxVita: 0, fase: Math.random() * 10,
    }
    switch (e) {
      case 'neve': p.r = 0.6 + Math.random() * 1.6; p.vy = 0.18 + p.r * 0.14; p.colore = '#f6f3ed'; break
      case 'polvere_oro': p.r = 0.5 + Math.random() * 0.9; p.vy = 0.12 + Math.random() * 0.22; p.colore = Math.random() < 0.7 ? '#d4af37' : '#f1d27a'; break
      case 'bagliori': p.r = 3 + Math.random() * 5; p.x = Math.random() * W; p.y = Math.random() * H * 0.85; p.maxVita = 80 + Math.random() * 90; p.vita = ovunque ? Math.random() * p.maxVita : 0; p.colore = Math.random() < 0.6 ? '#f1d27a' : '#fff6e0'; break
      case 'bokeh': p.r = 18 + Math.random() * 46; p.vy = -(0.04 + Math.random() * 0.08); p.colore = Math.random() < 0.7 ? '#d4af37' : '#f6f3ed'; break
      case 'coriandoli': p.r = 3 + Math.random() * 3; p.vy = 0.8 + Math.random() * 1.2; p.va = (Math.random() - 0.5) * 0.2; break
      case 'cuori': p.r = 6 + Math.random() * 7; p.vy = 0.4 + Math.random() * 0.6; break
      case 'petali': p.r = 5 + Math.random() * 5; p.vy = 0.5 + Math.random() * 0.7; p.va = (Math.random() - 0.5) * 0.06; break
      case 'maschere': p.r = 12 + Math.random() * 8; p.vy = 0.35 + Math.random() * 0.35; break
      case 'mimosa': p.r = 4 + Math.random() * 4; p.vy = 0.5 + Math.random() * 0.6; p.colore = colori[Math.floor(Math.random() * Math.min(3, colori.length))]; break
      case 'uova': p.r = 8 + Math.random() * 6; p.vy = 0.35 + Math.random() * 0.4; break
      case 'zucche': p.r = 10 + Math.random() * 8; p.vy = 0.3 + Math.random() * 0.3; p.colore = '#ef6c00'; break
      case 'pipistrelli': p.r = 8 + Math.random() * 6; p.vx = 0.8 + Math.random() * 1; p.y = Math.random() * H * 0.6; p.x = ovunque ? Math.random() * W : -30; p.colore = '#1a1a1a'; break
      case 'bolle': p.r = 2 + Math.random() * 5; p.vy = -(0.3 + Math.random() * 0.5); break
      case 'scintille': p.r = 1 + Math.random() * 2; p.vy = -(0.2 + Math.random() * 0.5); p.maxVita = 200 + Math.random() * 300; p.vita = ovunque ? Math.random() * p.maxVita : 0; break
      case 'stelle_scia': p.r = 1.5 + Math.random() * 1.5; p.vx = 2 + Math.random() * 2; p.vy = 0.8 + Math.random() * 0.8; p.x = Math.random() * W * 0.7; p.y = Math.random() * H * 0.4; p.maxVita = 120 + Math.random() * 120; p.vita = ovunque ? Math.random() * p.maxVita : 0; break
    }
    return p
  }

  function riempi() {
    particelle = []
    for (const e of tema.effetti) {
      const n = quante(e)
      for (let i = 0; i < n; i++) particelle.push(nuova(e, true))
    }
  }

  function ridimensiona() {
    dpr = Math.min(1.5, window.devicePixelRatio || 1)
    const box = canvas.getBoundingClientRect()
    W = Math.max(1, box.width); H = Math.max(1, box.height)
    canvas.width = Math.round(W * dpr); canvas.height = Math.round(H * dpr)
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    riempi()
    if (!animato) disegna(0)
  }

  // ── forme ──
  function cuore(x: number, y: number, s: number) {
    ctx.beginPath()
    ctx.moveTo(x, y + s * 0.3)
    ctx.bezierCurveTo(x, y, x - s * 0.5, y, x - s * 0.5, y + s * 0.3)
    ctx.bezierCurveTo(x - s * 0.5, y + s * 0.6, x, y + s * 0.8, x, y + s)
    ctx.bezierCurveTo(x, y + s * 0.8, x + s * 0.5, y + s * 0.6, x + s * 0.5, y + s * 0.3)
    ctx.bezierCurveTo(x + s * 0.5, y, x, y, x, y + s * 0.3)
    ctx.fill()
  }
  function stella(x: number, y: number, r: number) {
    ctx.beginPath()
    for (let i = 0; i < 10; i++) {
      const rr = i % 2 ? r * 0.45 : r
      const an = (i * Math.PI) / 5 - Math.PI / 2
      ctx.lineTo(x + Math.cos(an) * rr, y + Math.sin(an) * rr)
    }
    ctx.closePath(); ctx.fill()
  }
  function maschera(x: number, y: number, s: number, c: string) {
    ctx.fillStyle = c
    ctx.beginPath()
    ctx.moveTo(x - s, y)
    ctx.quadraticCurveTo(x - s, y - s * 0.6, x, y - s * 0.35)
    ctx.quadraticCurveTo(x + s, y - s * 0.6, x + s, y)
    ctx.quadraticCurveTo(x + s * 0.6, y + s * 0.55, x, y + s * 0.15)
    ctx.quadraticCurveTo(x - s * 0.6, y + s * 0.55, x - s, y)
    ctx.fill()
    ctx.fillStyle = 'rgba(0,0,0,0.85)'
    ctx.beginPath(); ctx.ellipse(x - s * 0.42, y - s * 0.08, s * 0.22, s * 0.13, 0.2, 0, Math.PI * 2); ctx.fill()
    ctx.beginPath(); ctx.ellipse(x + s * 0.42, y - s * 0.08, s * 0.22, s * 0.13, -0.2, 0, Math.PI * 2); ctx.fill()
    ctx.strokeStyle = '#d4af37'; ctx.lineWidth = 1; ctx.beginPath()
    ctx.moveTo(x + s, y); ctx.quadraticCurveTo(x + s * 1.3, y - s * 0.9, x + s * 1.1, y - s * 1.3); ctx.stroke()
  }
  function zucca(x: number, y: number, s: number) {
    ctx.fillStyle = '#ef6c00'
    for (const dx of [-0.45, 0.45, 0]) { ctx.beginPath(); ctx.ellipse(x + dx * s, y, s * 0.55, s * 0.75, 0, 0, Math.PI * 2); ctx.fill() }
    ctx.fillStyle = '#ff9800'; ctx.beginPath(); ctx.ellipse(x, y, s * 0.4, s * 0.72, 0, 0, Math.PI * 2); ctx.fill()
    ctx.fillStyle = '#4e342e'; ctx.fillRect(x - s * 0.08, y - s * 0.95, s * 0.16, s * 0.3)
    ctx.fillStyle = 'rgba(40,10,0,0.85)'
    ctx.beginPath(); ctx.moveTo(x - s * 0.35, y - s * 0.15); ctx.lineTo(x - s * 0.15, y - s * 0.15); ctx.lineTo(x - s * 0.25, y - s * 0.35); ctx.fill()
    ctx.beginPath(); ctx.moveTo(x + s * 0.35, y - s * 0.15); ctx.lineTo(x + s * 0.15, y - s * 0.15); ctx.lineTo(x + s * 0.25, y - s * 0.35); ctx.fill()
    ctx.beginPath(); ctx.ellipse(x, y + s * 0.25, s * 0.35, s * 0.12, 0, 0, Math.PI); ctx.fill()
  }
  function pipistrello(x: number, y: number, s: number, f: number) {
    const ali = Math.sin(f) * s * 0.4
    ctx.fillStyle = '#141414'
    ctx.beginPath()
    ctx.moveTo(x, y)
    ctx.quadraticCurveTo(x - s * 0.6, y - s * 0.4 - ali, x - s * 1.2, y - ali)
    ctx.quadraticCurveTo(x - s * 0.8, y + s * 0.1, x - s * 0.5, y + s * 0.25)
    ctx.quadraticCurveTo(x - s * 0.25, y + s * 0.1, x, y + s * 0.3)
    ctx.quadraticCurveTo(x + s * 0.25, y + s * 0.1, x + s * 0.5, y + s * 0.25)
    ctx.quadraticCurveTo(x + s * 0.8, y + s * 0.1, x + s * 1.2, y - ali)
    ctx.quadraticCurveTo(x + s * 0.6, y - s * 0.4 - ali, x, y)
    ctx.fill()
  }
  function palma(x0: number, base: number, alt: number, verso: number) {
    ctx.save()
    ctx.globalAlpha = 0.55
    ctx.strokeStyle = '#0d3b3e'; ctx.fillStyle = '#0d3b3e'
    ctx.lineWidth = alt * 0.05; ctx.lineCap = 'round'
    const cx = x0 + verso * alt * 0.25, cy = base - alt
    ctx.beginPath(); ctx.moveTo(x0, base); ctx.quadraticCurveTo(x0 + verso * alt * 0.05, base - alt * 0.6, cx, cy); ctx.stroke()
    const oscilla = animato ? Math.sin(t * 0.0012) * 0.06 : 0
    for (let i = 0; i < 7; i++) {
      const an = -Math.PI / 2 + (i - 3) * 0.5 + oscilla
      const L = alt * (0.45 + (i % 2) * 0.08)
      const ex = cx + Math.cos(an) * L, ey = cy + Math.sin(an) * L * 0.6 + L * 0.35
      ctx.lineWidth = alt * 0.018
      ctx.beginPath(); ctx.moveTo(cx, cy); ctx.quadraticCurveTo((cx + ex) / 2, cy - alt * 0.08, ex, ey); ctx.stroke()
    }
    ctx.restore()
  }
  function befana(x: number, y: number, s: number) {
    ctx.save()
    ctx.fillStyle = 'rgba(15,15,20,0.9)'; ctx.strokeStyle = 'rgba(15,15,20,0.9)'
    ctx.lineWidth = s * 0.07; ctx.lineCap = 'round'
    // scopa
    ctx.beginPath(); ctx.moveTo(x - s * 1.4, y + s * 0.2); ctx.lineTo(x + s * 0.9, y - s * 0.15); ctx.stroke()
    ctx.beginPath(); ctx.moveTo(x - s * 1.4, y + s * 0.2); ctx.lineTo(x - s * 2.1, y - s * 0.1); ctx.lineTo(x - s * 2.1, y + s * 0.55); ctx.closePath(); ctx.fill()
    // corpo e mantello
    ctx.beginPath(); ctx.moveTo(x - s * 0.5, y + s * 0.1); ctx.quadraticCurveTo(x - s * 0.1, y - s * 0.9, x + s * 0.25, y - s * 0.05); ctx.closePath(); ctx.fill()
    ctx.beginPath(); ctx.moveTo(x - s * 0.5, y + s * 0.05); ctx.quadraticCurveTo(x - s * 1.1, y - s * 0.2, x - s * 1.3, y - s * 0.6); ctx.quadraticCurveTo(x - s * 0.7, y - s * 0.45, x - s * 0.2, y - s * 0.4); ctx.fill()
    // testa e cappello
    ctx.beginPath(); ctx.arc(x + s * 0.02, y - s * 0.75, s * 0.16, 0, Math.PI * 2); ctx.fill()
    ctx.beginPath(); ctx.moveTo(x - s * 0.25, y - s * 0.82); ctx.lineTo(x + s * 0.3, y - s * 0.86); ctx.lineTo(x - s * 0.05, y - s * 1.35); ctx.closePath(); ctx.fill()
    // sacco
    ctx.beginPath(); ctx.ellipse(x - s * 0.85, y - s * 0.05, s * 0.28, s * 0.22, 0, 0, Math.PI * 2); ctx.fill()
    ctx.restore()
  }

  function filoInAlto(tLoc: number, luci: boolean) {
    // Un filo d'oro sottile in alto, a festoni larghi, con luci calde
    // appena accennate (luci) o piccole stelle d'oro (ghirlanda_oro).
    const passo = W < 700 ? 90 : 130
    const n = Math.ceil(W / passo) + 1
    const fondo = W < 700 ? 16 : 22
    ctx.save()
    const g = ctx.createLinearGradient(0, 0, W, 0)
    g.addColorStop(0, 'rgba(212,175,55,0.15)'); g.addColorStop(0.5, 'rgba(241,210,122,0.55)'); g.addColorStop(1, 'rgba(212,175,55,0.15)')
    ctx.strokeStyle = g; ctx.lineWidth = 0.7
    ctx.beginPath()
    for (let i = 0; i < n; i++) {
      const x0 = i * passo, x1 = x0 + passo
      ctx.moveTo(x0, 1); ctx.quadraticCurveTo((x0 + x1) / 2, fondo * 2, x1, 1)
    }
    ctx.stroke()
    for (let i = 0; i < n; i++) {
      for (const q of [0.25, 0.5, 0.75]) {
        // punto sulla curva quadratica
        const x0 = i * passo, x1 = x0 + passo, cx = (x0 + x1) / 2
        const x = (1 - q) * (1 - q) * x0 + 2 * (1 - q) * q * cx + q * q * x1
        const y = (1 - q) * (1 - q) * 1 + 2 * (1 - q) * q * fondo * 2 + q * q * 1
        const k2 = i * 3 + q * 4
        const acceso = animato ? 0.55 + 0.45 * Math.sin(tLoc * 0.0016 + k2 * 2.1) : 0.85
        if (luci) {
          ctx.globalAlpha = acceso
          ctx.shadowColor = '#ffd98a'; ctx.shadowBlur = 10
          ctx.fillStyle = '#fff4d6'
          ctx.beginPath(); ctx.arc(x, y + 2, q === 0.5 ? 1.9 : 1.4, 0, Math.PI * 2); ctx.fill()
        } else if (q === 0.5) {
          ctx.globalAlpha = acceso; ctx.fillStyle = '#d4af37'; ctx.shadowColor = '#d4af37'; ctx.shadowBlur = 6
          stella(x, y + 3, 3)
        }
      }
    }
    ctx.restore()
  }

  // Nastro di raso ROSSO con bordini d'oro lungo il bordo alto e un fiocco
  // realistico (23/12/2026, direzione: "un nastro e un fiocco in alto", poi
  // "rosso il fiocco e piu' realistico"). Il fiocco e' disegnato in un riquadro
  // 200x160 e scalato; sta tra il menu e il logo, cosi' non copre niente.
  const ROSSO = { buio: '#3d0308', fondo: '#7a0a12', medio: '#b3121f', luce: '#e0364a' }
  function lin(x0: number, y0: number, x1: number, y1: number, stop: [number, string][]) {
    const g = ctx.createLinearGradient(x0, y0, x1, y1)
    for (const [o, c] of stop) g.addColorStop(o, c)
    return g
  }
  function rad(x: number, y: number, r: number, stop: [number, string][]) {
    const g = ctx.createRadialGradient(x, y, 0, x, y, r)
    for (const [o, c] of stop) g.addColorStop(o, c)
    return g
  }
  const P = {
    ansaSx: new Path2D('M100,56 C84,22 30,0 12,26 C0,46 18,78 60,76 C78,75 92,70 100,66 Z'),
    dentroSx: new Path2D('M100,60 C86,42 52,30 34,40 C44,50 70,60 100,66 Z'),
    ansaDx: new Path2D('M100,56 C116,22 170,0 188,26 C200,46 182,78 140,76 C122,75 108,70 100,66 Z'),
    dentroDx: new Path2D('M100,60 C114,42 148,30 166,40 C156,50 130,60 100,66 Z'),
    codaSx: new Path2D('M94,68 C84,96 66,124 46,152 L60,144 L64,160 C84,130 100,100 106,70 Z'),
    codaDx: new Path2D('M106,68 C118,96 136,122 158,148 L144,142 L142,158 C120,130 102,100 94,70 Z'),
    nodo: new Path2D('M88,48 C94,43 106,43 112,48 C117,57 117,69 112,76 C106,81 94,81 88,76 C83,69 83,57 88,48 Z'),
    lucidoSx: new Path2D('M92,54 C76,30 40,16 22,30'),
    lucidoDx: new Path2D('M108,54 C124,30 160,16 178,30'),
  }
  function nastro(tLoc: number) {
    const h = W < 700 ? 8 : 11
    const sc = W < 700 ? 0.36 : 0.6
    const bx = W < 700 ? W * 0.29 : W * 0.3
    ctx.save()
    // la fascia di raso, con bordini d'oro sopra e sotto
    ctx.shadowColor = 'rgba(0,0,0,0.55)'; ctx.shadowBlur = 6; ctx.shadowOffsetY = 2
    ctx.fillStyle = lin(0, 0, 0, h, [[0, ROSSO.fondo], [0.35, ROSSO.luce], [0.6, ROSSO.medio], [1, ROSSO.buio]])
    ctx.fillRect(0, 0, W, h)
    ctx.shadowBlur = 0; ctx.shadowOffsetY = 0
    if (animato) {
      const x = ((tLoc * 0.05) % (W + 500)) - 250
      ctx.fillStyle = lin(x - 160, 0, x + 160, 0, [[0, 'rgba(255,200,200,0)'], [0.5, 'rgba(255,215,215,0.35)'], [1, 'rgba(255,200,200,0)']])
      ctx.fillRect(0, 0, W, h)
    }
    ctx.fillStyle = lin(0, 0, W, 0, [[0, '#8a6a1f'], [0.5, '#f1d27a'], [1, '#8a6a1f']])
    ctx.fillRect(0, h - 1.2, W, 1.2)
    ctx.fillRect(0, 0, W, 0.9)

    // il fiocco
    ctx.translate(bx - 100 * sc, -12 * sc)
    ctx.scale(sc, sc)
    ctx.shadowColor = 'rgba(0,0,0,0.6)'; ctx.shadowBlur = 14; ctx.shadowOffsetY = 6
    // code (dietro)
    ctx.fillStyle = lin(60, 70, 110, 160, [[0, ROSSO.medio], [0.4, ROSSO.luce], [0.7, ROSSO.fondo], [1, ROSSO.buio]])
    ctx.fill(P.codaSx)
    ctx.fillStyle = lin(140, 70, 100, 160, [[0, ROSSO.fondo], [0.45, ROSSO.medio], [0.75, ROSSO.luce], [1, ROSSO.fondo]])
    ctx.fill(P.codaDx)
    // anse
    ctx.fillStyle = rad(48, 34, 70, [[0, ROSSO.luce], [0.45, ROSSO.medio], [0.85, ROSSO.fondo], [1, ROSSO.buio]])
    ctx.fill(P.ansaSx)
    ctx.fillStyle = rad(152, 34, 70, [[0, ROSSO.luce], [0.45, ROSSO.medio], [0.85, ROSSO.fondo], [1, ROSSO.buio]])
    ctx.fill(P.ansaDx)
    ctx.shadowBlur = 0; ctx.shadowOffsetY = 0
    // interno delle anse, in ombra
    ctx.fillStyle = lin(40, 40, 100, 64, [[0, 'rgba(40,2,6,0.9)'], [1, 'rgba(90,6,14,0.6)']])
    ctx.fill(P.dentroSx)
    ctx.fillStyle = lin(160, 40, 100, 64, [[0, 'rgba(40,2,6,0.9)'], [1, 'rgba(90,6,14,0.6)']])
    ctx.fill(P.dentroDx)
    // riflesso del raso sulle anse
    ctx.lineCap = 'round'
    ctx.strokeStyle = 'rgba(255,190,195,0.55)'; ctx.lineWidth = 3
    ctx.filter = 'blur(1.5px)'
    ctx.stroke(P.lucidoSx); ctx.stroke(P.lucidoDx)
    ctx.filter = 'none'
    // bordini d'oro sottili
    ctx.strokeStyle = 'rgba(212,175,55,0.85)'; ctx.lineWidth = 1.4
    ctx.stroke(P.ansaSx); ctx.stroke(P.ansaDx); ctx.stroke(P.codaSx); ctx.stroke(P.codaDx)
    // nodo
    ctx.shadowColor = 'rgba(0,0,0,0.5)'; ctx.shadowBlur = 6; ctx.shadowOffsetY = 2
    ctx.fillStyle = lin(84, 46, 116, 78, [[0, ROSSO.luce], [0.45, ROSSO.medio], [1, ROSSO.buio]])
    ctx.fill(P.nodo)
    ctx.shadowBlur = 0; ctx.shadowOffsetY = 0
    ctx.strokeStyle = 'rgba(212,175,55,0.85)'; ctx.lineWidth = 1.4; ctx.stroke(P.nodo)
    // pieghe del nodo
    ctx.strokeStyle = 'rgba(40,2,6,0.55)'; ctx.lineWidth = 1.2
    ctx.beginPath(); ctx.moveTo(93, 50); ctx.quadraticCurveTo(97, 62, 93, 75); ctx.moveTo(107, 50); ctx.quadraticCurveTo(103, 62, 107, 75); ctx.stroke()
    ctx.fillStyle = 'rgba(255,200,205,0.45)'
    ctx.beginPath(); ctx.ellipse(97, 55, 4, 2.2, -0.6, 0, Math.PI * 2); ctx.fill()
    ctx.restore()
  }

  // 23/12/2026 (direzione: "piu' realistico", con la story Instagram DR7 come
  // riferimento): una FOTO di ghirlanda di abete con fiocco di velluto rosso,
  // scontornata, nei due angoli in alto (a destra specchiata). Sta sotto la
  // barra del menu, cosi' non copre MENU e ACCOUNT, e sparisce scorrendo la
  // pagina per non stare sopra ai contenuti.
  const BASE_IMG = (globalThis as { __DR7_DECORAZIONI_BASE?: string }).__DR7_DECORAZIONI_BASE ?? 'https://dr7.app'
  let imgAngolo: HTMLImageElement | null = null
  let sottoMenu = 0, contaMenu = 0
  function angoli() {
    if (!imgAngolo) {
      imgAngolo = new Image()
      imgAngolo.decoding = 'async'
      imgAngolo.onload = () => { if (!animato) disegna(0) }
      imgAngolo.src = `${BASE_IMG}/decorazioni/natale-angolo.webp`
    }
    if (!imgAngolo.complete || !imgAngolo.naturalWidth) return
    const schermoIntero = canvas.style.position === 'fixed'
    if (schermoIntero && contaMenu++ % 30 === 0) {
      const hdr = document.querySelector('header')
      sottoMenu = hdr ? Math.max(0, hdr.getBoundingClientRect().bottom) : 0
    }
    const svanisce = schermoIntero ? Math.max(0, 1 - window.scrollY / 260) : 1
    if (svanisce <= 0) return
    const w = W < 700 ? Math.min(150, W * 0.38) : Math.min(380, Math.max(240, W * 0.22))
    const h = w * (imgAngolo.naturalHeight / imgAngolo.naturalWidth)
    const y = schermoIntero ? sottoMenu - 4 : 0
    ctx.save()
    ctx.globalAlpha = svanisce
    ctx.shadowColor = 'rgba(0,0,0,0.5)'; ctx.shadowBlur = 12; ctx.shadowOffsetY = 4
    ctx.drawImage(imgAngolo, -6, y, w, h)
    ctx.translate(W, 0); ctx.scale(-1, 1)
    ctx.drawImage(imgAngolo, -6, y, w, h)
    ctx.restore()
  }

  // 23/12/2026 (direzione: "non professionale, non integrata, ispirati ai grandi
  // siti"): niente adesivi negli angoli. Il filetto che c'e' gia' sotto la barra
  // del menu diventa un filo di micro-luci calde che respirano piano: fa parte
  // del sito, resta su ogni pagina (la barra e' fissa) e non copre niente.
  function luciMenu(tLoc: number) {
    const schermoIntero = canvas.style.position === 'fixed'
    if (schermoIntero && contaMenu++ % 6 === 0) {
      // offsetHeight e non getBoundingClientRect: la barra entra con
      // un'animazione dall'alto e le luci devono stare sul suo filetto finale.
      const hdr = document.querySelector('header')
      sottoMenu = hdr ? hdr.offsetHeight : 0
    }
    const y = schermoIntero ? sottoMenu - 0.5 : Math.min(64, H * 0.18)
    if (y <= 0) return
    ctx.save()
    // filetto d'oro sottile, piu' intenso al centro
    const g = ctx.createLinearGradient(0, 0, W, 0)
    g.addColorStop(0, 'rgba(212,175,55,0.05)'); g.addColorStop(0.5, 'rgba(241,210,122,0.55)'); g.addColorStop(1, 'rgba(212,175,55,0.05)')
    ctx.fillStyle = g; ctx.fillRect(0, y - 0.5, W, 1)
    const passo = W < 700 ? 22 : 30
    const n = Math.floor(W / passo)
    const x0 = (W - (n - 1) * passo) / 2
    for (let i = 0; i < n; i++) {
      const x = x0 + i * passo
      const bordo = Math.min(1, Math.min(x, W - x) / (W * 0.18)) // si spegne verso i lati
      const respiro = animato ? 0.55 + 0.45 * Math.sin(tLoc * 0.0012 + i * 1.7 + Math.sin(i * 3.1) * 2) : 0.8
      const a = bordo * respiro
      if (a < 0.03) continue
      const r = W < 700 ? 1.1 : 1.35
      const alone = ctx.createRadialGradient(x, y, 0, x, y, r * 7)
      alone.addColorStop(0, `rgba(255,214,140,${0.55 * a})`); alone.addColorStop(1, 'rgba(255,214,140,0)')
      ctx.fillStyle = alone
      ctx.beginPath(); ctx.arc(x, y, r * 7, 0, Math.PI * 2); ctx.fill()
      ctx.fillStyle = `rgba(255,246,226,${0.95 * a})`
      ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2); ctx.fill()
    }
    ctx.restore()
  }

  function onde(tLoc: number) {
    ctx.save()
    for (let j = 0; j < 3; j++) {
      ctx.globalAlpha = 0.10 + j * 0.05
      ctx.fillStyle = j === 2 ? '#26c6da' : '#4dd0e1'
      ctx.beginPath(); ctx.moveTo(0, H)
      const alt = 16 + j * 7
      for (let x = 0; x <= W + 10; x += 10) {
        const y = H - alt - Math.sin(x * 0.012 + tLoc * 0.0015 * (j + 1) + j) * (5 + j * 2)
        ctx.lineTo(x, y)
      }
      ctx.lineTo(W, H); ctx.closePath(); ctx.fill()
    }
    ctx.restore()
  }

  function fuoco() {
    const x = W * (0.15 + Math.random() * 0.7), y = H * (0.12 + Math.random() * 0.3)
    const c = col(), n = Math.round(28 * Math.min(1.2, k))
    for (let i = 0; i < n; i++) {
      const an = (i / n) * Math.PI * 2, v = 1.2 + Math.random() * 1.8
      razzi.push({ e: 'fuochi', x, y, vx: Math.cos(an) * v, vy: Math.sin(an) * v, r: 1.1, a: 0, va: 0, colore: c, vita: 0, maxVita: 60 + Math.random() * 30, fase: 0 })
    }
  }

  function disegnaParticella(p: Particella) {
    ctx.save()
    ctx.fillStyle = p.colore
    switch (p.e) {
      case 'neve':
        ctx.globalAlpha = 0.25 + p.r * 0.22; ctx.beginPath(); ctx.arc(p.x, p.y, p.r, 0, Math.PI * 2); ctx.fill(); break
      case 'polvere_oro': {
        ctx.globalAlpha = 0.45 + 0.4 * Math.sin(p.fase + t * 0.004)
        ctx.shadowColor = p.colore; ctx.shadowBlur = 4
        ctx.beginPath(); ctx.arc(p.x, p.y, p.r, 0, Math.PI * 2); ctx.fill(); break
      }
      case 'bagliori': {
        // Bagliore a quattro punte, sottile: compare e si spegne.
        const v = p.maxVita ? Math.sin((p.vita / p.maxVita) * Math.PI) : 0.8
        const L = p.r * (0.6 + 0.4 * v)
        ctx.globalAlpha = 0.75 * v; ctx.strokeStyle = p.colore; ctx.lineCap = 'round'
        ctx.shadowColor = p.colore; ctx.shadowBlur = 8
        ctx.lineWidth = 0.8
        ctx.beginPath(); ctx.moveTo(p.x - L, p.y); ctx.lineTo(p.x + L, p.y); ctx.moveTo(p.x, p.y - L * 1.4); ctx.lineTo(p.x, p.y + L * 1.4); ctx.stroke()
        ctx.lineWidth = 0.5
        ctx.beginPath(); ctx.moveTo(p.x - L * 0.45, p.y - L * 0.45); ctx.lineTo(p.x + L * 0.45, p.y + L * 0.45); ctx.moveTo(p.x + L * 0.45, p.y - L * 0.45); ctx.lineTo(p.x - L * 0.45, p.y + L * 0.45); ctx.stroke()
        ctx.beginPath(); ctx.arc(p.x, p.y, 0.9, 0, Math.PI * 2); ctx.fillStyle = '#fffaf0'; ctx.fill()
        break
      }
      case 'bokeh': {
        const g = ctx.createRadialGradient(p.x, p.y, 0, p.x, p.y, p.r)
        g.addColorStop(0, p.colore); g.addColorStop(1, 'rgba(0,0,0,0)')
        ctx.globalAlpha = 0.07; ctx.fillStyle = g
        ctx.beginPath(); ctx.arc(p.x, p.y, p.r, 0, Math.PI * 2); ctx.fill(); break
      }
      case 'coriandoli':
        ctx.translate(p.x, p.y); ctx.rotate(p.a); ctx.scale(1, Math.abs(Math.cos(p.a * 2)) + 0.2)
        ctx.fillRect(-p.r / 2, -p.r, p.r, p.r * 2); break
      case 'cuori':
        ctx.globalAlpha = 0.8; ctx.translate(p.x, p.y); ctx.rotate(Math.sin(p.fase + t * 0.001) * 0.3); cuore(0, -p.r / 2, p.r); break
      case 'petali':
        ctx.globalAlpha = 0.8; ctx.translate(p.x, p.y); ctx.rotate(p.a)
        ctx.beginPath(); ctx.ellipse(0, 0, p.r, p.r * 0.45, 0, 0, Math.PI * 2); ctx.fill(); break
      case 'maschere':
        ctx.globalAlpha = 0.85; ctx.translate(p.x, p.y); ctx.rotate(Math.sin(p.fase + t * 0.0008) * 0.25); maschera(0, 0, p.r, p.colore); break
      case 'mimosa':
        ctx.globalAlpha = 0.9
        for (let i = 0; i < 5; i++) {
          const an = p.a + i * 1.256
          ctx.beginPath(); ctx.arc(p.x + Math.cos(an) * p.r * 0.7, p.y + Math.sin(an) * p.r * 0.7, p.r * 0.55, 0, Math.PI * 2); ctx.fill()
        }
        break
      case 'uova': {
        ctx.globalAlpha = 0.9; ctx.translate(p.x, p.y); ctx.rotate(Math.sin(p.fase + t * 0.001) * 0.4)
        const g = ctx.createLinearGradient(-p.r, -p.r, p.r, p.r)
        g.addColorStop(0, '#fff6d5'); g.addColorStop(0.5, p.colore); g.addColorStop(1, '#8a6a1f')
        ctx.fillStyle = g; ctx.beginPath(); ctx.ellipse(0, 0, p.r * 0.75, p.r, 0, 0, Math.PI * 2); ctx.fill()
        ctx.strokeStyle = 'rgba(255,255,255,0.7)'; ctx.lineWidth = 1.2
        ctx.beginPath(); ctx.moveTo(-p.r * 0.7, 0); ctx.lineTo(p.r * 0.7, 0); ctx.stroke()
        break
      }
      case 'zucche':
        ctx.globalAlpha = 0.9; zucca(p.x, p.y, p.r); break
      case 'pipistrelli':
        ctx.globalAlpha = 0.85; pipistrello(p.x, p.y, p.r, p.fase + t * 0.02); break
      case 'bolle':
        ctx.globalAlpha = 0.35; ctx.strokeStyle = p.colore; ctx.lineWidth = 1
        ctx.beginPath(); ctx.arc(p.x, p.y, p.r, 0, Math.PI * 2); ctx.stroke()
        ctx.globalAlpha = 0.18; ctx.fill(); break
      case 'scintille': {
        const v = p.maxVita ? Math.sin((p.vita / p.maxVita) * Math.PI) : 1
        ctx.globalAlpha = 0.9 * v; ctx.shadowColor = p.colore; ctx.shadowBlur = 6; stella(p.x, p.y, p.r * 2.2); break
      }
      case 'stelle_scia': {
        const v = p.maxVita ? Math.sin((p.vita / p.maxVita) * Math.PI) : 1
        const g = ctx.createLinearGradient(p.x, p.y, p.x - p.vx * 25, p.y - p.vy * 25)
        g.addColorStop(0, 'rgba(255,241,193,' + 0.9 * v + ')'); g.addColorStop(1, 'rgba(255,241,193,0)')
        ctx.strokeStyle = g; ctx.lineWidth = p.r; ctx.lineCap = 'round'
        ctx.beginPath(); ctx.moveTo(p.x, p.y); ctx.lineTo(p.x - p.vx * 25, p.y - p.vy * 25); ctx.stroke()
        ctx.globalAlpha = v; ctx.shadowColor = '#fff1c1'; ctx.shadowBlur = 10; stella(p.x, p.y, p.r * 2.5); break
      }
    }
    ctx.restore()
  }

  function muovi(p: Particella, dt: number) {
    const f = dt / 16.7
    p.vita += f
    switch (p.e) {
      case 'pipistrelli':
        p.x += p.vx * f; p.y += Math.sin(p.fase + t * 0.003) * 0.6 * f
        if (p.x > W + 40) Object.assign(p, nuova(p.e, false)); return
      case 'stelle_scia':
        p.x += p.vx * f; p.y += p.vy * f
        if (p.vita > p.maxVita || p.x > W + 30 || p.y > H + 30) Object.assign(p, nuova(p.e, false)); return
      case 'bagliori':
        if (p.vita > p.maxVita) Object.assign(p, nuova(p.e, false)); return
      case 'scintille':
        p.y += p.vy * f; p.x += Math.sin(p.fase + t * 0.002) * 0.2 * f
        if (p.vita > p.maxVita || p.y < -10) { Object.assign(p, nuova(p.e, false)); p.y = Math.random() * H } return
    }
    p.y += p.vy * f
    p.x += Math.sin(p.fase + t * 0.0015) * (p.e === 'neve' || p.e === 'polvere_oro' ? 0.25 : p.e === 'bokeh' ? 0.08 : 0.4) * f
    p.a += p.va * f
    if (p.vy > 0 && p.y > H + 30) Object.assign(p, nuova(p.e, false))
    if (p.vy < 0 && p.y < -30) Object.assign(p, nuova(p.e, false))
  }

  function disegna(dt: number) {
    ctx.clearRect(0, 0, W, H)
    const ha = (e: Effetto) => tema.effetti.includes(e)
    if (ha('onde')) onde(t)
    if (ha('palme')) {
      const alt = Math.min(240, Math.max(110, H * 0.28))
      palma(W < 700 ? -10 : 10, H + 4, alt, 1)
      palma(W < 700 ? W + 10 : W - 10, H + 4, alt * 0.9, -1)
    }
    for (const p of particelle) { if (dt) muovi(p, dt); disegnaParticella(p) }
    if (ha('fuochi')) {
      if (dt) {
        prossimoFuoco -= dt / 1000
        if (prossimoFuoco <= 0) { fuoco(); prossimoFuoco = (2.6 - intensita * 0.35) + Math.random() * 1.5 }
      } else if (razzi.length === 0) { fuoco(); fuoco() }
      razzi = razzi.filter(r => r.vita < r.maxVita)
      for (const r of razzi) {
        if (dt) { const f = dt / 16.7; r.vita += f; r.x += r.vx * f; r.y += r.vy * f; r.vy += 0.03 * f; r.vx *= 0.985; r.vy *= 0.985 }
        else r.vita = r.maxVita * 0.4
        ctx.save(); ctx.globalAlpha = 1 - r.vita / r.maxVita; ctx.fillStyle = r.colore
        ctx.shadowColor = r.colore; ctx.shadowBlur = 8
        ctx.beginPath(); ctx.arc(r.x + (dt ? 0 : r.vx * 18), r.y + (dt ? 0 : r.vy * 18), r.r, 0, Math.PI * 2); ctx.fill(); ctx.restore()
      }
    }
    if (ha('befana')) {
      const s = W < 700 ? 22 : 34
      if (!dt) befana(W * 0.7, H * 0.2, s)
      else {
        if (befanaX < 0) { prossimaBefana -= dt / 1000; if (prossimaBefana <= 0) befanaX = 0 }
        else {
          befanaX += dt * 0.12
          const x = -80 + befanaX, y = H * 0.22 - Math.sin(befanaX / W * Math.PI) * H * 0.08
          befana(x, y, s)
          // scia di stelline dietro la scopa
          ctx.save(); ctx.fillStyle = '#fff1c1'
          for (let i = 1; i < 8; i++) { ctx.globalAlpha = 0.5 - i * 0.06; stella(x - s * 2.1 - i * 12, y + s * 0.2 + Math.sin(i + t * 0.01) * 4, 2.5) }
          ctx.restore()
          if (x > W + 120) { befanaX = -1; prossimaBefana = 10 + Math.random() * 8 }
        }
      }
    }
    if (ha('lampo')) {
      if (dt) {
        if (lampo < 0) { prossimoLampo -= dt / 1000; if (prossimoLampo <= 0) lampo = 0 }
        else {
          lampo += dt
          const x = (lampo / 1400) * (W + 600) - 300
          const g = ctx.createLinearGradient(x - 160, 0, x + 160, H)
          g.addColorStop(0, 'rgba(212,175,55,0)'); g.addColorStop(0.5, 'rgba(241,210,122,0.16)'); g.addColorStop(1, 'rgba(212,175,55,0)')
          ctx.fillStyle = g; ctx.fillRect(0, 0, W, H)
          if (lampo > 1400) { lampo = -1; prossimoLampo = 7 + Math.random() * 5 }
        }
      }
    }
    if (ha('nastro')) nastro(t)
    if (ha('angoli_natale')) angoli()
    if (ha('luci_menu')) luciMenu(t)
    if (ha('luci')) filoInAlto(t, true)
    else if (ha('ghirlanda_oro')) filoInAlto(t, false)
  }

  function giro(ora: number) {
    const dt = ultimo ? Math.min(50, ora - ultimo) : 16.7
    ultimo = ora; t += dt
    disegna(dt)
    raf = requestAnimationFrame(giro)
  }

  function visibilita() {
    if (!animato) return
    if (document.hidden) { cancelAnimationFrame(raf); raf = 0 }
    else if (!raf) { ultimo = 0; raf = requestAnimationFrame(giro) }
  }

  // Senza animazioni le ghirlande negli angoli si ridisegnano solo scorrendo.
  let rafScroll = 0
  function alloScroll() {
    if (rafScroll) return
    rafScroll = requestAnimationFrame(() => { rafScroll = 0; disegna(0) })
  }
  const conAngoli = tema.effetti.includes('angoli_natale')

  return {
    avvia() {
      ridimensiona()
      if (animato) { raf = requestAnimationFrame(giro); document.addEventListener('visibilitychange', visibilita) }
      else {
        disegna(0)
        if (conAngoli) window.addEventListener('scroll', alloScroll, { passive: true })
      }
    },
    ferma() {
      cancelAnimationFrame(raf); raf = 0
      cancelAnimationFrame(rafScroll); rafScroll = 0
      window.removeEventListener('scroll', alloScroll)
      document.removeEventListener('visibilitychange', visibilita)
      ctx.clearRect(0, 0, W, H)
    },
    ridimensiona,
  }
}
