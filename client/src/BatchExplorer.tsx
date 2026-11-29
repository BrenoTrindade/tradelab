import { useMemo, useState } from 'react'
import { Activity, BarChart3, ChevronDown, CircleAlert, Layers, Play, RefreshCw, ShieldCheck, SlidersHorizontal } from 'lucide-react'
import './BatchExplorer.css'

type Family = 'sma' | 'ema' | 'rsi' | 'mean-reversion' | 'atr-breakout'
type Config = {
  strategy: Family; fastPeriod: number; slowPeriod: number;
  rsiPeriod: number; rsiBuy: number; rsiSell: number;
  meanPeriod: number; entryZ: number; exitZ: number;
  atrPeriod: number; breakoutPeriod: number; atrMultiplier: number;
  initialCapital: number; feeRate: number; spreadBps: number;
  slippageBps: number; variableSpread: boolean; allocationPercent: number
}
type Fold = { index: number; fromTime: number; toTime: number; returnPercent: number; maxDrawdownPercent: number; sharpeRatio: number | null; completedTrades: number }
type Row = {
  trainRank: number; config: Config; trainScore: number | null; trainStats: { returnPercent: number; completedTrades: number };
  trainRisk: { sharpeRatio: number | null };
  positiveFolds: number; tradedFolds: number; evaluatedFolds: number;
  oosCompletedTrades: number; compoundedOosReturnPercent: number;
  worstFoldReturnPercent: number; medianFoldReturnPercent: number;
  maxOosDrawdownPercent: number; medianOosSharpe: number | null;
  consistency: 'stable' | 'unstable' | 'insufficient'; folds: Fold[]
}
type Report = {
  symbol: string; interval: string; objective: string;
  requestedCandles: number; availableClosedCandles: number;
  trainPercent: number; trainCandidateCount: number;
  evaluatedCandidates: number; trainEligibleCandidates: number;
  stableCandidates: number; folds: number;
  trainEndTime: number; oosStartTime: number;
  results: Row[]; warnings: string[];
  provenance: { candleSha256: string; firstTime: number; lastTime: number; generatedAt: string }
}
const names: Record<Family,string> = {
  sma: 'SMA', ema: 'EMA', rsi: 'RSI',
  'mean-reversion': 'Reversão à média', 'atr-breakout': 'Rompimento ATR'
}
const num = (n: number, decimals = 2) => n.toLocaleString('pt-BR', { maximumFractionDigits: decimals, minimumFractionDigits: decimals })
const signed = (n: number | null) => n == null ? '—' : `${n > 0 ? '+' : ''}${num(n)}%`
const date = (ts: number) => new Date(ts * 1000).toLocaleDateString('pt-BR', { day: '2-digit', month: 'short', year: 'numeric' })
const optionName = (c: Config) => {
  if (c.strategy === 'sma' || c.strategy === 'ema') return `${names[c.strategy]} ${c.fastPeriod}/${c.slowPeriod}`
  if (c.strategy === 'rsi') return `RSI ${c.rsiPeriod} · ${c.rsiBuy}/${c.rsiSell}`
  if (c.strategy === 'mean-reversion') return `Reversão ${c.meanPeriod} · Z ${c.entryZ}/${c.exitZ}`
  return `ATR ${c.breakoutPeriod}/${c.slowPeriod} · ${c.atrMultiplier}×`
}
const status = (value: Row['consistency']) => ({
  stable: 'Consistência indicativa', unstable: 'Instável', insufficient: 'Dados insuficientes'
})[value]

export default function BatchExplorer() {
  const [symbol, setSymbol] = useState('BTCUSDT')
  const [interval, setInterval] = useState('4h')
  const [lookback, setLookback] = useState(2400)
  const [train, setTrain] = useState(60)
  const [folds, setFolds] = useState(4)
  const [maxCandidates, setMaxCandidates] = useState(90)
  const [objective, setObjective] = useState('sharpe')
  const [capital, setCapital] = useState(10000)
  const [fee, setFee] = useState(.1)
  const [spread, setSpread] = useState(5)
  const [slippage, setSlippage] = useState(5)
  const [variableSpread, setVariableSpread] = useState(true)
  const [result, setResult] = useState<Report | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [family, setFamily] = useState('all')
  const [filter, setFilter] = useState('all')
  const [visible, setVisible] = useState(20)
  const [selected, setSelected] = useState<number | null>(null)

  const reset = () => { setResult(null); setSelected(null); setError('') }
  const rows = useMemo(() => (result?.results ?? []).filter(row =>
    (family === 'all' || row.config.strategy === family) &&
    (filter === 'all' || row.consistency === filter)
  ), [result, family, filter])
  const selectedRow = result?.results.find(row => row.trainRank === selected)

  async function run() {
    setBusy(true); setError(''); setResult(null); setSelected(null)
    try {
      const payload = {
        symbol, interval, lookbackCandles: lookback, trainPercent: train,
        folds, maxCandidates, objective,
        config: {
          strategy: 'rsi', initialCapital: capital,
          feeRate: fee / 100, spreadBps: spread, slippageBps: slippage,
          variableSpread,
        },
      }
      const response = await fetch('/api/research/batch', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload),
      })
      if (!response.ok) {
        const body = await response.json().catch(() => null)
        throw new Error(body?.error ?? body?.title ?? `Falha HTTP ${response.status}.`)
      }
      const data = await response.json() as Report
      setResult(data)
      setVisible(20)
      setFamily('all')
      setFilter('all')
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Não foi possível consultar o motor quantitativo.')
    } finally { setBusy(false) }
  }
  return <div className="batch-lab">
    <section className="panel batch-configuration">
      <div className="batch-title">
        <div><span className="panel-overline">PESQUISA SISTEMÁTICA</span><h2>Varredura de parâmetros</h2>
          <p>Uma grade reprodutível de cinco famílias. O ranking depende somente do treino.</p></div>
        <Layers size={22}/>
      </div>
      <div className="batch-form">
        <label>Ativo<select value={symbol} onChange={e => {setSymbol(e.target.value);reset()}}>
          <option value="BTCUSDT">BTC / USDT</option><option value="ETHUSDT">ETH / USDT</option><option value="SOLUSDT">SOL / USDT</option>
        </select></label>
        <label>Timeframe<select value={interval} onChange={e => {setInterval(e.target.value);reset()}}>
          <option value="1h">1 hora</option><option value="4h">4 horas</option><option value="1d">1 dia</option>
        </select></label>
        <label>Candles fechados<input type="number" min={1200} max={3000} step={100} value={lookback} onChange={e => {setLookback(+e.target.value);reset()}}/></label>
        <label>Treinamento (%)<select value={train} onChange={e => {setTrain(+e.target.value);reset()}}>
          <option value={55}>55%</option><option value={60}>60%</option><option value={65}>65%</option><option value={70}>70%</option>
        </select></label>
        <label>Janelas OOS<select value={folds} onChange={e => {setFolds(+e.target.value);reset()}}>
          <option value={3}>3 janelas</option><option value={4}>4 janelas</option>
        </select></label>
        <label>Configurações (máximo)<select value={maxCandidates} onChange={e => {setMaxCandidates(+e.target.value);reset()}}>
          <option value={20}>20</option><option value={40}>40</option><option value={60}>60</option><option value={90}>90</option><option value={100}>100</option>
        </select></label>
      </div>
      <details className="batch-advanced"><summary><SlidersHorizontal size={16}/> Critérios e custos avançados <ChevronDown size={16}/></summary>
        <div className="batch-form batch-advanced-grid">
          <label>Classificar treino por<select value={objective} onChange={e => {setObjective(e.target.value);reset()}}>
            <option value="sharpe">Sharpe</option><option value="return">Retorno líquido</option><option value="calmar">Calmar</option>
          </select></label>
          <label>Capital fictício (USDT)<input type="number" min={100} max={10000000} value={capital} onChange={e => {setCapital(+e.target.value);reset()}}/></label>
          <label>Taxa por ordem (%)<input type="number" step=".01" min={0} max={2} value={fee} onChange={e => {setFee(+e.target.value);reset()}}/></label>
          <label>Spread estimado (bps)<input type="number" min={0} max={200} value={spread} onChange={e => {setSpread(+e.target.value);reset()}}/></label>
          <label>Slippage estimado (bps)<input type="number" min={0} max={200} value={slippage} onChange={e => {setSlippage(+e.target.value);reset()}}/></label>
          <label className="batch-checkbox"><input type="checkbox" checked={variableSpread} onChange={e => {setVariableSpread(e.target.checked);reset()}}/> Spread variável simulado</label>
        </div>
      </details>
      <div className="batch-start">
        <div><ShieldCheck size={17}/><span>Sem ordens reais · SMA, EMA, RSI, reversão e ATR</span></div>
        <button className="primary-btn" onClick={() => void run()} disabled={busy}>
          {busy ? <RefreshCw size={17} className="spinning"/> : <Play size={17}/>}
          {busy ? 'Analisando configurações…' : 'Executar comparação em lote'}
        </button>
      </div>
    </section>

    {error && <div className="quant-error" role="alert"><CircleAlert size={18}/>{error}</div>}
    {!result && !busy && <div className="batch-intro">
      <div className="batch-icon"><Activity size={31}/></div>
      <h2>Quais estratégias sobrevivem ao teste?</h2>
      <p>O TradeLab avaliará combinações em candles reais. A ordem dos candidatos será definida pelo treino e congelada antes de revelar os resultados das janelas futuras.</p>
      <div className="batch-steps"><span><b>01</b> Treinar</span><span>→</span><span><b>02</b> Congelar ranking</span><span>→</span><span><b>03</b> Examinar OOS</span></div>
    </div>}
    {busy && <div className="batch-intro"><RefreshCw size={32} className="spinning" color="#34d6b0"/><h2>Calculando resultados</h2><p>Os dados históricos são carregados uma vez e cada configuração é analisada em múltiplos períodos. O processo pode levar alguns segundos.</p></div>}
    {result && <div className="batch-results">
      <div className="batch-result-heading"><div><span className="panel-overline">RESULTADO DO LOTE</span><h2>{result.symbol.replace('USDT','/USDT')} · {result.interval}</h2><p>Treino até {date(result.trainEndTime)} · OOS a partir de {date(result.oosStartTime)} · {result.availableClosedCandles} candles</p></div><span className="quant-result-pill"><ShieldCheck size={14}/> Histórico simulado</span></div>
      <div className="batch-stats">
        <div><span>Configurações testadas</span><strong>{result.evaluatedCandidates}</strong><small>5 famílias de estratégia</small></div>
        <div><span>Aptas no treinamento</span><strong>{result.trainEligibleCandidates}</strong><small>≥ 4 trades fechados</small></div>
        <div><span>Consistência indicativa</span><strong className={result.stableCandidates > 0 ? 'quant-up' : ''}>{result.stableCandidates}</strong><small>Critérios de estabilidade OOS</small></div>
        <div><span>Janelas fora da amostra</span><strong>{result.folds}</strong><small>Sem sobreposição</small></div>
      </div>
      <div className="batch-metric-guide"><strong>Como interpretar:</strong> <span><b>Configurações</b> = regras simuladas</span><span><b>Aptas</b> = tiveram pelo menos 4 operações no treino</span><span><b>Consistência</b> = passaram em filtros adicionais nos testes posteriores, sem garantia de lucro</span></div>
      <div className="batch-guard"><CircleAlert size={20}/><div><strong>O ranking usa apenas o treino.</strong><p>As janelas posteriores servem para diagnóstico. Escolher um candidato após observar esses resultados também causa viés de seleção. Uma confirmação real exige dados novos, ainda não vistos.</p></div></div>
      <section className="panel batch-ranking">
        <div className="batch-ranking-head"><div><span className="panel-overline">AVALIAÇÃO DE ROBUSTEZ</span><h2>Ranking por desempenho no treinamento</h2><p>Selecione uma linha para examinar cada janela fora da amostra.</p></div><div className="batch-filters">
          <label>Estratégia<select value={family} onChange={e => {setFamily(e.target.value);setVisible(20);setSelected(null)}}>
            <option value="all">Todas</option>{Object.entries(names).map(([value,label]) => <option value={value} key={value}>{label}</option>)}
          </select></label>
          <label>Consistência<select value={filter} onChange={e => {setFilter(e.target.value);setVisible(20);setSelected(null)}}>
            <option value="all">Todos</option><option value="stable">Consistência indicativa</option>
            <option value="unstable">Instável</option><option value="insufficient">Dados insuficientes</option>
          </select></label>
        </div></div>
        <div className="batch-table"><table><thead><tr><th>Rank treino</th><th>Configuração</th><th>Retorno treino</th><th>OOS composto*</th><th>Janelas positivas</th><th>Pior janela</th><th>DD máx. OOS</th><th>Trades OOS</th><th>Diagnóstico</th></tr></thead>
          <tbody>{rows.slice(0,visible).map(row => <tr key={row.trainRank} className={selected === row.trainRank ? 'selected' : ''}>
            <td><button className="batch-rank" onClick={() => setSelected(row.trainRank === selected ? null : row.trainRank)}>#{row.trainRank}<ChevronDown size={13}/></button></td>
            <td><button className="batch-strategy" onClick={() => setSelected(row.trainRank === selected ? null : row.trainRank)}>{optionName(row.config)}</button></td>
            <td className={row.trainStats.returnPercent >= 0 ? 'quant-up' : 'quant-down'}>{signed(row.trainStats.returnPercent)}</td>
            <td className={row.compoundedOosReturnPercent >= 0 ? 'quant-up' : 'quant-down'}>{signed(row.compoundedOosReturnPercent)}</td>
            <td>{row.positiveFolds}/{row.evaluatedFolds}</td>
            <td className={row.worstFoldReturnPercent < 0 ? 'quant-down' : 'quant-up'}>{signed(row.worstFoldReturnPercent)}</td>
            <td>{num(row.maxOosDrawdownPercent)}%</td>
            <td>{row.oosCompletedTrades}</td>
            <td><span className={`batch-status ${row.consistency}`}>{status(row.consistency)}</span></td>
          </tr>)}
          {!rows.length && <tr><td colSpan={9} className="empty-cell">Nenhum resultado corresponde aos filtros.</td></tr>}</tbody>
        </table></div>
        {rows.length > visible && <button className="batch-more" onClick={() => setVisible(v => v + 20)}>Mostrar mais ({rows.length - visible} restantes) <ChevronDown size={14}/></button>}
        <div className="batch-table-footnote">* Retorno composto hipotético: cada janela é simulada com capital inicial independente. O rótulo de consistência exige negociações suficientes, ≥75% de janelas positivas, pior janela ≥−8%, drawdown ≤25% e Sharpe mediano positivo.</div>
      </section>
      {selectedRow && <section className="panel batch-detail"><div className="batch-ranking-head"><div><span className="panel-overline">DETALHES · TREINO #{selectedRow.trainRank}</span><h2>{optionName(selectedRow.config)}</h2><p>Critério de seleção no treino: {objective === 'sharpe' ? 'Sharpe' : objective === 'return' ? 'Retorno' : 'Calmar'} = {selectedRow.trainScore == null ? 'indefinido' : num(selectedRow.trainScore)} · {selectedRow.trainStats.completedTrades} trades fechados</p></div><span className={`batch-status ${selectedRow.consistency}`}>{status(selectedRow.consistency)}</span></div>
        <div className="batch-folds">{selectedRow.folds.map(f => <div className="batch-fold" key={f.index}>
          <span className="batch-fold-index">Janela {f.index}</span><span className="batch-fold-period">{date(f.fromTime)} – {date(f.toTime)}</span>
          <strong className={f.returnPercent >= 0 ? 'quant-up' : 'quant-down'}>{signed(f.returnPercent)}</strong>
          <span>Sharpe {f.sharpeRatio == null ? '—' : num(f.sharpeRatio)}</span>
          <span>DD {num(f.maxDrawdownPercent)}%</span><span>{f.completedTrades} trades</span>
        </div>)}</div>
      </section>}
      <div className="batch-provenance"><BarChart3 size={16}/><div><strong>Rastreabilidade</strong><p>Origem: Binance · SHA256 dos candles: <code>{result.provenance.candleSha256.slice(0,24)}…</code> · {date(result.provenance.firstTime)} a {date(result.provenance.lastTime)}</p></div></div>
      {result.warnings.length > 0 && <div className="quant-warnings"><CircleAlert size={18}/><div><strong>Limites da interpretação</strong>{result.warnings.map((warning,i) => <p key={i}>{warning}</p>)}</div></div>}
    </div>}
  </div>
}
