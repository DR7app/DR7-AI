import { useEffect, useMemo, useState } from 'react'
import toast from 'react-hot-toast'
import { supabase } from '../../../supabaseClient'
import EuropeanDateInput from '../../../components/EuropeanDateInput'
import { listCardsFromMetadata } from '../../../utils/nexiCards'
import { authFetch } from '../../../utils/authFetch'
import {
  ETICHETTA_FREQUENZA,
  ETICHETTA_METODO,
  ETICHETTA_STATO,
  calendarioRate,
  dataRata,
  type FrequenzaAcconto,
  type MetodoAcconto,
  type PianoAccontoRicorrente,
} from '../../../utils/accontiRicorrenti'

/**
 * Acconti > Acconti ricorrenti (22/12/2026, direzione, audio 22/12 19:36):
 * "un acconto mensile fisso, tipo qualcosa a rate: metto il tot mensile,
 * scelgo i mesi, e ogni mese si toglie dallo stipendio. Ogni settimana, ogni
 * due settimane, ogni mese, ogni anno. E anche tokenizzare la carta".
 *
 * Qui si crea e si gestisce il piano; le rate le crea il cron
 * acconti-ricorrenti-cron (busta paga = acconto in acconti_giornalieri,
 * carta = addebito Nexi). Solo per chi vede tutti gli acconti.
 */
interface Operatore { id: string; nome: string }
interface ClienteCarta { id: string; nome: string; carte: { contractId: string; label: string }[] }

const FREQUENZE = Object.keys(ETICHETTA_FREQUENZA) as FrequenzaAcconto[]
const oggiRoma = () => new Date().toLocaleDateString('en-CA', { timeZone: 'Europe/Rome' })
const eur = (cents: number) => (cents / 100).toLocaleString('it-IT', { style: 'currency', currency: 'EUR' })
const itDate = (iso: string | null) => iso ? new Date(iso.slice(0, 10) + 'T12:00:00').toLocaleDateString('it-IT') : '—'

export default function AccontiRicorrentiSection({ operatori, creatoDa }: { operatori: Operatore[]; creatoDa: string | null }) {
  const [piani, setPiani] = useState<PianoAccontoRicorrente[]>([])
  const [manca, setManca] = useState(false)
  const [aperto, setAperto] = useState(false)
  const [saving, setSaving] = useState(false)

  const [operatoreId, setOperatoreId] = useState('')
  const [importo, setImporto] = useState('')
  const [frequenza, setFrequenza] = useState<FrequenzaAcconto>('mensile')
  const [inizio, setInizio] = useState(oggiRoma())
  const [numeroRate, setNumeroRate] = useState('12')
  const [causale, setCausale] = useState('')
  const [metodo, setMetodo] = useState<MetodoAcconto>('busta_paga')
  const [ricerca, setRicerca] = useState('')
  const [clienti, setClienti] = useState<ClienteCarta[]>([])
  // 22/12/2026 (audio 22:50): la carta puo' mancare. Si sceglie la scheda cliente
  // del dipendente; senza carta, dopo la firma dell'autorizzazione gli arriva il link.
  const [carta, setCarta] = useState<{ clienteId: string; contractId: string | null; label: string } | null>(null)
  const [lavoro, setLavoro] = useState<string | null>(null)

  async function carica() {
    const { data, error } = await supabase.from('acconti_ricorrenti').select('*').order('creato_il', { ascending: false }).limit(200)
    if (error) { setManca(/acconti_ricorrenti|schema cache|does not exist/i.test(error.message)); return }
    setManca(false)
    setPiani((data || []) as PianoAccontoRicorrente[])
  }
  useEffect(() => { void carica() }, [])

  // Ricerca della scheda cliente del dipendente, per prendere la carta salvata.
  useEffect(() => {
    if (metodo !== 'carta' || ricerca.trim().length < 2) { setClienti([]); return }
    const t = setTimeout(async () => {
      const q = ricerca.trim().replace(/[%,()]/g, ' ')
      const { data } = await supabase.from('customers_extended')
        .select('id, nome, cognome, ragione_sociale, email, telefono, metadata')
        .or(`nome.ilike.%${q}%,cognome.ilike.%${q}%,email.ilike.%${q}%,telefono.ilike.%${q}%`)
        .limit(8)
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      setClienti(((data || []) as any[]).map(c => ({
        id: c.id,
        nome: [c.nome, c.cognome].filter(Boolean).join(' ') || c.ragione_sociale || c.email || 'Cliente',
        carte: listCardsFromMetadata(c.metadata).filter(k => !k.nonAddebitabile).map(k => ({
          contractId: k.contractId,
          label: [k.brand || k.circuit, k.maskedPan].filter(Boolean).join(' ') || 'Carta salvata',
        })),
      })))
    }, 300)
    return () => clearTimeout(t)
  }, [ricerca, metodo])

  const cents = Math.round(parseFloat((importo || '').replace(',', '.')) * 100)
  const n = Math.floor(Number(numeroRate))
  const anteprima = useMemo(
    () => (inizio && n > 0 ? calendarioRate(inizio, frequenza, n) : []),
    [inizio, frequenza, n],
  )

  async function crea() {
    const op = operatori.find(o => o.id === operatoreId)
    if (!op) { toast.error('Scegli il dipendente'); return }
    if (!Number.isFinite(cents) || cents <= 0) { toast.error('Importo della rata non valido'); return }
    if (!(n >= 1 && n <= 520)) { toast.error('Numero di rate tra 1 e 520'); return }
    if (!inizio) { toast.error('Scegli la data della prima rata'); return }
    if (!causale.trim()) { toast.error('Scrivi la causale (es. Telefono a rate): finisce nel messaggio'); return }
    if (metodo === 'carta' && !carta) { toast.error('Scegli la scheda cliente del dipendente (con o senza carta)'); return }
    const msg = `${op.nome}: ${n} rate da ${eur(cents)} (${ETICHETTA_FREQUENZA[frequenza].toLowerCase()}), totale ${eur(cents * n)}, ${metodo === 'carta' ? 'addebitate sulla carta' : 'scalate dalla busta paga'}. Prima rata il ${itDate(inizio)}.${metodo === 'carta' ? `\n\nGli arriva subito l'autorizzazione all'addebito da firmare${carta?.contractId ? '' : ', poi il link per registrare la carta'}.` : ''} Confermi?`
    if (!window.confirm(msg)) return
    setSaving(true)
    const { data: nuovo, error } = await supabase.from('acconti_ricorrenti').insert({
      operatore_id: op.id,
      operatore_nome: op.nome,
      importo_cents: cents,
      frequenza,
      data_inizio: inizio,
      numero_rate: n,
      prossima_data: inizio,
      causale: causale.trim(),
      metodo,
      cliente_id: metodo === 'carta' ? carta?.clienteId : null,
      contract_id: metodo === 'carta' ? carta?.contractId || null : null,
      carta_label: metodo === 'carta' && carta?.contractId ? carta.label : null,
      // Con la carta si parte dopo la firma dell'autorizzazione (e la carta).
      stato: metodo === 'carta' ? 'in_attesa' : 'attivo',
      creato_da: creatoDa,
    }).select('id').maybeSingle()
    if (error) {
      setSaving(false)
      toast.error(/in_attesa|stato_check|carta_cliente|acconti_ricorrenti_carta/.test(error.message)
        ? 'Manca la migrazione 20261223_acconti_ricorrenti_carta.sql' : 'Errore: ' + error.message)
      return
    }
    if (metodo === 'carta' && nuovo?.id) await avvia(nuovo.id, 'firma')
    setSaving(false)
    toast.success('Acconto ricorrente creato')
    setImporto(''); setCausale(''); setCarta(null); setRicerca(''); setAperto(false)
    void carica()
  }

  async function avvia(pianoId: string, azione: 'firma' | 'link_carta') {
    setLavoro(azione + ':' + pianoId)
    try {
      const r = await authFetch('/.netlify/functions/acconto-ricorrente-avvia', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ pianoId, azione }),
      })
      const out = await r.json().catch(() => ({}))
      if (!r.ok) throw new Error(out.error || `HTTP ${r.status}`)
      toast.success(azione === 'firma' ? 'Autorizzazione mandata in firma' : out.inviato ? 'Link della carta mandato su WhatsApp' : 'Link creato (WhatsApp non partito: manca il numero)')
    } catch (e) {
      toast.error('Errore: ' + (e instanceof Error ? e.message : 'riprova'))
    } finally {
      setLavoro(null)
      void carica()
    }
  }

  async function aggiorna(p: PianoAccontoRicorrente, campi: Partial<PianoAccontoRicorrente>, ok: string) {
    const { error } = await supabase.from('acconti_ricorrenti').update(campi).eq('id', p.id)
    if (error) { toast.error('Errore: ' + error.message); return }
    toast.success(ok)
    void carica()
  }

  function saltaRata(p: PianoAccontoRicorrente) {
    const prossima = p.rate_fatte + 1
    if (!window.confirm(`Segnare la rata ${prossima}/${p.numero_rate} come gia' pagata, senza trattenerla ne' addebitarla?`)) return
    const finito = prossima >= p.numero_rate
    void aggiorna(p, {
      rate_fatte: prossima,
      prossima_data: finito ? null : dataRata(p.data_inizio, p.frequenza, prossima + 1),
      stato: finito ? 'concluso' : 'attivo',
      ultimo_esito: `Rata ${prossima} segnata a mano`,
    }, 'Rata segnata')
  }

  const inputCls = 'mt-1 w-full px-3 py-2 rounded-lg bg-theme-bg-primary border border-theme-border text-theme-text-primary text-sm'
  const btnSm = 'text-[11px] px-2 py-1 rounded border border-theme-border text-theme-text-secondary hover:bg-theme-bg-hover'

  return (
    <div className="bg-theme-bg-secondary/50 rounded-xl border border-theme-border p-4 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-sm font-semibold text-theme-text-primary">Acconti ricorrenti</h2>
          <p className="text-xs text-theme-text-muted mt-0.5">
            Una cifra fissa a ogni scadenza (es. un telefono a rate): scalata dalla busta paga o addebitata sulla carta del dipendente. Al dipendente arriva il messaggio.
          </p>
        </div>
        {!manca && (
          <button onClick={() => setAperto(a => !a)} className="px-3 py-2 rounded-lg text-sm font-semibold bg-dr7-gold text-white hover:opacity-90">
            {aperto ? 'Chiudi' : 'Nuovo acconto ricorrente'}
          </button>
        )}
      </div>

      {manca && <p className="text-sm text-amber-700 dark:text-amber-400">Manca la migrazione 20261222_acconti_ricorrenti.sql.</p>}

      {aperto && !manca && (
        <div className="rounded-lg border border-theme-border p-3 space-y-3">
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <label className="text-xs text-theme-text-muted">Dipendente
              <select value={operatoreId} onChange={e => setOperatoreId(e.target.value)} className={inputCls}>
                <option value="">Scegli...</option>
                {operatori.map(o => <option key={o.id} value={o.id}>{o.nome}</option>)}
              </select>
            </label>
            <label className="text-xs text-theme-text-muted">Importo di ogni rata €
              <input value={importo} onChange={e => setImporto(e.target.value)} inputMode="decimal" placeholder="0,00" className={`${inputCls} text-right tabular-nums`} />
            </label>
            <label className="text-xs text-theme-text-muted">Frequenza
              <select value={frequenza} onChange={e => setFrequenza(e.target.value as FrequenzaAcconto)} className={inputCls}>
                {FREQUENZE.map(f => <option key={f} value={f}>{ETICHETTA_FREQUENZA[f]}</option>)}
              </select>
            </label>
            <label className="text-xs text-theme-text-muted">Prima rata il
              <EuropeanDateInput value={inizio} onChange={(v: string) => setInizio(v)} className={inputCls} />
            </label>
            <label className="text-xs text-theme-text-muted">Numero di rate
              <input value={numeroRate} onChange={e => setNumeroRate(e.target.value.replace(/\D/g, ''))} inputMode="numeric" className={`${inputCls} text-right tabular-nums`} />
            </label>
            <label className="text-xs text-theme-text-muted">Causale *
              <input value={causale} onChange={e => setCausale(e.target.value)} placeholder="Es. Telefono a rate" className={inputCls} />
            </label>
          </div>

          <div className="flex flex-wrap gap-2">
            {(Object.keys(ETICHETTA_METODO) as MetodoAcconto[]).map(m => (
              <button key={m} onClick={() => setMetodo(m)}
                className={`px-3 py-1.5 rounded-lg text-xs font-semibold border ${metodo === m ? 'bg-dr7-gold text-white border-transparent' : 'border-theme-border text-theme-text-secondary hover:bg-theme-bg-hover'}`}>
                {ETICHETTA_METODO[m]}
              </button>
            ))}
          </div>

          {metodo === 'carta' && (
            <div className="space-y-2">
              <label className="text-xs text-theme-text-muted block">Carta: cerca la scheda cliente del dipendente (nome, email o telefono)
                <input value={ricerca} onChange={e => setRicerca(e.target.value)} className={inputCls} placeholder="Cerca..." />
              </label>
              {carta && <p className="text-sm text-theme-text-primary">{carta.contractId ? 'Carta scelta' : 'Scheda scelta (la carta la registra col link)'}: <span className="font-medium">{carta.label}</span></p>}
              <p className="text-xs text-theme-text-muted">Come l'acquisto dell'auto a rate: prima gli arriva l'autorizzazione all'addebito da firmare, poi (se serve) il link per registrare la carta, poi le rate partono da sole.</p>
              {clienti.map(c => (
                <div key={c.id} className="rounded-lg border border-theme-border p-2 text-sm">
                  <p className="font-medium text-theme-text-primary">{c.nome}</p>
                  <div className="flex flex-wrap gap-2 mt-1">
                    <button onClick={() => setCarta({ clienteId: c.id, contractId: null, label: c.nome })}
                      className={`px-2 py-1 rounded border text-xs ${carta?.clienteId === c.id && !carta.contractId ? 'border-dr7-gold text-theme-text-primary' : 'border-theme-border text-theme-text-secondary hover:bg-theme-bg-hover'}`}>
                      {c.carte.length ? 'Nuova carta (link dopo la firma)' : 'Senza carta: link dopo la firma'}
                    </button>
                        {c.carte.map(k => (
                          <button key={k.contractId} onClick={() => setCarta({ clienteId: c.id, contractId: k.contractId, label: `${k.label} (${c.nome})` })}
                            className={`px-2 py-1 rounded border text-xs ${carta?.contractId === k.contractId ? 'border-dr7-gold text-theme-text-primary' : 'border-theme-border text-theme-text-secondary hover:bg-theme-bg-hover'}`}>
                            {k.label}
                          </button>
                        ))}
                      </div>
                </div>
              ))}
            </div>
          )}

          {anteprima.length > 0 && Number.isFinite(cents) && cents > 0 && (
            <p className="text-xs text-theme-text-secondary">
              {n} rate da {eur(cents)}, totale {eur(cents * n)}. Prime date: {anteprima.map(d => itDate(d)).join(', ')}{n > anteprima.length ? '...' : ''}
              {n > 1 && <> Ultima: {itDate(dataRata(inizio, frequenza, n))}.</>}
            </p>
          )}

          <div className="flex justify-end">
            <button onClick={crea} disabled={saving} className="px-4 py-2 rounded-lg text-sm font-semibold bg-dr7-gold text-white hover:opacity-90 disabled:opacity-50">
              {saving ? 'Salvataggio...' : 'Crea acconto ricorrente'}
            </button>
          </div>
        </div>
      )}

      {!manca && piani.length === 0 && <p className="text-sm text-theme-text-muted">Nessun acconto ricorrente.</p>}
      {piani.length > 0 && (
        <div className="divide-y divide-theme-border rounded-lg border border-theme-border">
          {piani.map(p => (
            <div key={p.id} className="px-3 py-2.5 text-sm space-y-1">
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                <span className="font-medium text-theme-text-primary">{p.operatore_nome || 'Dipendente'}</span>
                <span className="text-theme-text-secondary">{p.causale}</span>
                <span className="tabular-nums text-theme-text-primary">{eur(p.importo_cents)}</span>
                <span className="text-xs text-theme-text-muted">{ETICHETTA_FREQUENZA[p.frequenza]} · {ETICHETTA_METODO[p.metodo]}{p.carta_label ? ` (${p.carta_label})` : ''}</span>
                <span className="ml-auto text-xs px-2 py-0.5 rounded-full border border-theme-border text-theme-text-secondary">{ETICHETTA_STATO[p.stato]}</span>
              </div>
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-theme-text-muted">
                <span>Rate {p.rate_fatte}/{p.numero_rate} · pagato {eur(p.importo_cents * p.rate_fatte)} di {eur(p.importo_cents * p.numero_rate)}</span>
                {p.prossima_data && p.stato !== 'concluso' && p.stato !== 'annullato' && <span>Prossima: {itDate(p.prossima_data)}</span>}
                {p.metodo === 'carta' && p.stato === 'in_attesa' && (
                  <span>
                    {!p.firma_inviata_at ? 'Autorizzazione da mandare'
                      : !p.firmato_il ? `Autorizzazione in firma dal ${itDate(p.firma_inviata_at)}`
                      : !p.contract_id ? (p.link_carta_inviato_at ? `Firmata · link carta mandato il ${itDate(p.link_carta_inviato_at)}` : 'Firmata · link carta in partenza')
                      : 'Firmata'}
                  </span>
                )}
                {p.documento_url && <a href={p.documento_url} target="_blank" rel="noreferrer" className="underline">Autorizzazione</a>}
                {p.errore_avvio && <span className="text-red-600 dark:text-red-400">{p.errore_avvio}</span>}
                {p.ultimo_esito && <span className={p.ultimo_esito.startsWith('Carta rifiutata') || p.ultimo_esito.startsWith('Esito') ? 'text-red-600 dark:text-red-400' : ''}>{p.ultimo_esito}</span>}
                <span className="ml-auto flex flex-wrap gap-2">
                  {p.metodo === 'carta' && p.stato === 'in_attesa' && !p.firmato_il && (
                    <button className={btnSm} disabled={lavoro !== null} onClick={() => void avvia(p.id, 'firma')}>
                      {lavoro === 'firma:' + p.id ? 'Invio...' : p.firma_inviata_at ? 'Rimanda autorizzazione' : 'Manda autorizzazione'}
                    </button>
                  )}
                  {p.metodo === 'carta' && p.stato !== 'concluso' && p.stato !== 'annullato' && (p.firmato_il || p.stato !== 'in_attesa') && (
                    <button className={btnSm} disabled={lavoro !== null} onClick={() => void avvia(p.id, 'link_carta')}>
                      {lavoro === 'link_carta:' + p.id ? 'Invio...' : p.contract_id ? 'Cambia carta (link)' : 'Manda link carta'}
                    </button>
                  )}
                  {p.stato === 'attivo' && <button className={btnSm} onClick={() => void aggiorna(p, { stato: 'in_pausa' }, 'Piano in pausa')}>Pausa</button>}
                  {p.stato === 'in_pausa' && (
                    <button className={btnSm} onClick={() => {
                      if (p.metodo === 'carta' && p.ultimo_esito?.startsWith('Esito') && !window.confirm('Hai verificato su Nexi che la rata NON e\' stata addebitata? Se e\' passata usa "Rata gia\' pagata".')) return
                      void aggiorna(p, { stato: 'attivo', ultimo_tentativo: null, in_lavorazione_at: null } as Partial<PianoAccontoRicorrente>, 'Piano riattivato')
                    }}>Riattiva</button>
                  )}
                  {(p.stato === 'attivo' || p.stato === 'in_pausa') && <button className={btnSm} onClick={() => saltaRata(p)}>Rata gia' pagata</button>}
                  {p.metodo === 'carta' && (p.stato === 'attivo' || p.stato === 'in_pausa') && (
                    <button className={btnSm} onClick={() => {
                      if (window.confirm('Le prossime rate verranno scalate dalla busta paga invece che dalla carta. Confermi?')) {
                        void aggiorna(p, { metodo: 'busta_paga', ultimo_tentativo: null } as Partial<PianoAccontoRicorrente>, 'Ora in busta paga')
                      }
                    }}>Passa a busta paga</button>
                  )}
                  {(p.stato === 'attivo' || p.stato === 'in_pausa' || p.stato === 'in_attesa') && (
                    <button className="text-[11px] px-2 py-1 rounded border border-red-500/30 text-red-600 dark:text-red-400 hover:bg-red-500/10"
                      onClick={() => { if (window.confirm('Annullare il piano? Le rate gia\' fatte restano.')) void aggiorna(p, { stato: 'annullato' }, 'Piano annullato') }}>
                      Annulla
                    </button>
                  )}
                </span>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  )
}
