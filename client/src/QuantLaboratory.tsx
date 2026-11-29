import { useState, useEffect, useRef } from 'react'
import { createChart, AreaSeries, ColorType } from 'lightweight-charts'
import type { UTCTimestamp } from 'lightweight-charts'
import { Check, ChevronDown, CircleHelp, FlaskConical, Play, RefreshCw, ShieldCheck, SlidersHorizontal, WandSparkles } from 'lucide-react'
import BatchExplorer from './BatchExplorer'
import './QuantLaboratory.css'

type Strategy = 'sma' | 'ema' | 'rsi' | 'mean-reversion' | 'atr-breakout' | 'pairs-kalman'
type Mode = 'backtest' | 'compare' | 'batch' | 'optimize' | 'walk-forward' | 'pairs'
type Config = {
  strategy: Strategy; fastPeriod: number; slowPeriod: number; rsiPeriod: number; rsiBuy: number; rsiSell: number;
  meanPeriod: number; entryZ: number; exitZ: number; atrPeriod: number; breakoutPeriod: number;
  atrMultiplier: number; riskPercent: number; allocationPercent: number; useAtrSizing: boolean;
  initialCapital: number; feeRate: number; spreadBps: number; slippageBps: number;
  variableSpread: boolean; spreadVolatilityFactor: number
}
type Stats = { initialCapital: number; finalEquity: number; returnPercent: number; maxDrawdownPercent: number; winRatePercent: number; completedTrades: number; totalTrades: number; buyAndHoldPercent: number }
type Risk = { sharpeRatio: number | null; sortinoRatio: number | null; calmarRatio: number | null; annualizedVolatilityPercent: number | null; returnObservations: number }
type Trade = { time: number; side: string; price: number; quantity: number; fee: number; notional: number }
type Sample = { stats: Stats; risk: Risk; equityCurve: { time: number; equity: number }[]; trades: Trade[]; candleCount: number; fromTime: number; toTime: number; execution: { totalFees: number; estimatedSpreadCost: number; estimatedSlippageCost: number } }
type Report = { symbol: string; interval: string; config: Config; train: Sample; test: Sample; full: Sample; warnings: string[]; requestedCandles: number; availableClosedCandles: number; trainEndTime: number; testStartTime: number }
type Comparison = { results: { config: Config; trainStats: Stats; trainRisk: Risk; testStats: Stats; testRisk: Risk; trainTrades: number; testTrades: number }[]; warnings: string[] }
type Optimized = { bestConfig: Config; candidateCount: number; research: Report; candidates: { config: Config; score: number | null }[]; warnings: string[] }
type Forward = { summary: { folds: number; positiveFolds: number; compoundedOutOfSampleReturnPercent: number | null; medianFoldReturnPercent: number | null; worstFoldReturnPercent: number | null; bestFoldReturnPercent: number | null; completedTrades: number }; folds: { fold: number; trainStartTime: number; trainEndTime: number; testStartTime: number; testEndTime: number; bestConfig: Config; trainStats: Stats; testStats: Stats; trainRisk: Risk; testRisk: Risk; testEquityCurve: { time: number; equity: number }[] }[]; warnings: string[] }
type Pairs = { pairedSymbol: string; diagnostics: { returnCorrelation: number | null; adfLag1TStatistic: number | null; stationaritySuggested: boolean | null; interpretation: string }; research: Report; warnings: string[] }
type Result = { mode: 'backtest'; data: Report } | { mode: 'compare'; data: Comparison } | { mode: 'optimize'; data: Optimized } | { mode: 'walk-forward'; data: Forward } | { mode: 'pairs'; data: Pairs }

const LABELS: Record<Strategy, string> = {
  sma: 'SMA · Médias simples', ema: 'EMA · Médias exponenciais', rsi: 'RSI · Força relativa',
  'mean-reversion': 'Reversão à média', 'atr-breakout': 'Rompimento ATR', 'pairs-kalman': 'Pares · Kalman',
}
const MODES: { id: Mode; label: string; subtitle: string }[] = [
  { id: 'backtest', label: 'Backtest', subtitle: 'Treino e teste' },
  { id: 'compare', label: 'Comparar', subtitle: 'Cinco estratégias' },
  { id: 'batch', label: 'Ranking em lote', subtitle: 'Dezenas de testes' },
  { id: 'optimize', label: 'Otimizar', subtitle: 'Busca de parâmetros' },
  { id: 'walk-forward', label: 'Walk-forward', subtitle: 'Janelas sucessivas' },
  { id: 'pairs', label: 'Pares', subtitle: 'Kalman e regressão' },
]
const DEFAULT: Config = {
  strategy: 'rsi', fastPeriod: 9, slowPeriod: 21, rsiPeriod: 14, rsiBuy: 30, rsiSell: 70,
  meanPeriod: 30, entryZ: 2, exitZ: .5, atrPeriod: 14, breakoutPeriod: 20,
  atrMultiplier: 2.5, riskPercent: 1, allocationPercent: 100, useAtrSizing: false,
  initialCapital: 10000, feeRate: .001, spreadBps: 5, slippageBps: 5,
  variableSpread: true, spreadVolatilityFactor: .04,
}
const fmt = (value: number, digits = 2) => new Intl.NumberFormat('en-US', { maximumFractionDigits: digits, minimumFractionDigits: digits }).format(value)
const signed = (value: number | null | undefined) => value == null ? '—' : `${value > 0 ? '+' : ''}${fmt(value)}%`
const ratio = (value: number | null | undefined) => value == null ? '—' : fmt(value)
const day = (ts: number) => ts ? new Date(ts * 1000).toLocaleDateString('pt-BR', { day: '2-digit', month: 'short', year: 'numeric' }) : '—'
const positive = (v: number) => v >= 0 ? 'quant-up' : 'quant-down'

async function post<T>(url: string, body: unknown): Promise<T> {
  let response: Response
  try { response = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }) }
  catch { throw new Error('Não foi possível conectar ao motor quantitativo. Verifique a API .NET.') }
  if (!response.ok) {
    const message = await response.json().catch(() => null)
    throw new Error(message?.error ?? message?.title ?? `A API retornou HTTP ${response.status}.`)
  }
  return response.json() as Promise<T>
}

function EquityChart({ points }: { points: { time: number; equity: number }[] }) {
  const element = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!element.current || !points.length) return
    const chart = createChart(element.current, {
      width: element.current.clientWidth, height: 260,
      layout: { background: { type: ColorType.Solid, color: '#111a24' }, textColor: '#93a5af', attributionLogo: true },
      grid: { vertLines: { color: '#1c2935' }, horzLines: { color: '#1c2935' } },
      rightPriceScale: { borderColor: '#2c3c48' }, timeScale: { borderColor: '#2c3c48', timeVisible: true },
    })
    const series = chart.addSeries(AreaSeries, { lineColor: '#34d6b0', topColor: 'rgba(52,214,176,.25)', bottomColor: 'rgba(52,214,176,0)', lineWidth: 2 })
    series.setData(points.map(p => ({ time: p.time as UTCTimestamp, value: p.equity })))
    chart.timeScale().fitContent()
    const observer = new ResizeObserver(() => chart.applyOptions({ width: element.current?.clientWidth ?? 600 }))
    observer.observe(element.current)
    return () => { observer.disconnect(); chart.remove() }
  }, [points])
  return <div className="quant-equity-chart" ref={element} role="img" aria-label="Evolução do patrimônio simulado" />
}

function NumberField({ label, value, onChange, min, max, step = 1, hint }: {
  label: string; value: number; onChange: (value: number) => void; min?: number; max?: number; step?: number; hint?: string
}) {
  return <label className="quant-field"><span>{label}</span><input type="number" value={value} min={min} max={max} step={step} onChange={e => onChange(Number(e.target.value))}/>{hint && <small>{hint}</small>}</label>
}

function Stat({ label, value, note, sign }: { label: string; value: string; note?: string; sign?: number | null }) {
  return <div className="quant-stat"><span>{label}</span><strong className={sign == null ? '' : positive(sign)}>{value}</strong>{note && <small>{note}</small>}</div>
}

function SampleView({ sample, title, mode }: { sample: Sample; title: string; mode: string }) {
  return <div className="quant-sample">
    <div className="quant-sample-title"><div><div className="panel-overline">{mode}</div><h3>{title}</h3><small>{day(sample.fromTime)} → {day(sample.toTime)} · {sample.candleCount} candles</small></div><span className="quant-result-pill">Somente simulação</span></div>
    <div className="quant-stat-grid">
      <Stat label="Retorno líquido" value={signed(sample.stats.returnPercent)} sign={sample.stats.returnPercent} note={`Final: $ ${fmt(sample.stats.finalEquity)}`}/>
      <Stat label="Drawdown máximo" value={`${fmt(sample.stats.maxDrawdownPercent)}%`} note="Queda máxima"/>
      <Stat label="Sharpe" value={ratio(sample.risk.sharpeRatio)} note="Ajustado ao risco"/>
      <Stat label="Operações concluídas" value={String(sample.stats.completedTrades)} note="Compras e vendas completas"/>
    </div>
    <details className="quant-more-results">
      <summary>Ver métricas avançadas de risco e desempenho <ChevronDown size={16}/></summary>
      <div className="quant-stat-grid">
      <Stat label="Sortino" value={ratio(sample.risk.sortinoRatio)} note="Risco de perdas"/>
      <Stat label="Calmar" value={ratio(sample.risk.calmarRatio)} note="Retorno / drawdown"/>
      <Stat label="Volatilidade anualizada" value={sample.risk.annualizedVolatilityPercent == null ? '—' : `${fmt(sample.risk.annualizedVolatilityPercent)}%`} />
      <Stat label="Acerto" value={`${fmt(sample.stats.winRatePercent)}%`} note={`${sample.stats.completedTrades} operações fechadas`}/>
      <Stat label="Comprar e manter" value={signed(sample.stats.buyAndHoldPercent)} sign={sample.stats.buyAndHoldPercent} note="Benchmark bruto"/>
      </div>
    </details>
    {!!sample.equityCurve.length && <div className="quant-curve"><div className="quant-section-head"><h3>Curva de patrimônio</h3><span>{sample.equityCurve.length} pontos</span></div><EquityChart points={sample.equityCurve}/></div>}
    <div className="quant-section-head"><h3>Execuções simuladas</h3><span>{sample.trades.length} ordens</span></div>
    <div className="quant-trades"><table><thead><tr><th>Data</th><th>Lado</th><th>Preço (USDT)</th><th>Quantidade</th><th>Taxa</th></tr></thead><tbody>
      {sample.trades.length ? sample.trades.slice(-12).reverse().map((t,i) => <tr key={i}><td>{day(t.time)}</td><td className={t.side === 'buy' ? 'quant-up' : 'quant-down'}>{t.side === 'buy' ? 'Compra' : 'Venda'}</td><td>{fmt(t.price)}</td><td>{fmt(t.quantity,5)}</td><td>{fmt(t.fee,3)}</td></tr>) : <tr><td colSpan={5}>Sem ordens nessa amostra.</td></tr>}
    </tbody></table></div>
    <div className="quant-cost-note">Taxas: $ {fmt(sample.execution.totalFees)} · Spread estimado: $ {fmt(sample.execution.estimatedSpreadCost)} · Slippage estimado: $ {fmt(sample.execution.estimatedSlippageCost)}</div>
  </div>
}

export default function QuantLaboratory() {
  const [mode, setMode] = useState<Mode>('backtest')
  const [advancedOpen, setAdvancedOpen] = useState(false)
  const [config, setConfig] = useState<Config>({ ...DEFAULT })
  const [symbol, setSymbol] = useState('BTCUSDT')
  const [pairedSymbol, setPairedSymbol] = useState('ETHUSDT')
  const [interval, setInterval] = useState('4h')
  const [lookback, setLookback] = useState(1500)
  const [trainPercent, setTrainPercent] = useState(70)
  const [objective, setObjective] = useState('sharpe')
  const [folds, setFolds] = useState(4)
  const [sample, setSample] = useState<'test' | 'train' | 'full'>('test')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [result, setResult] = useState<Result | null>(null)
  const [strategies, setStrategies] = useState<{id: Strategy; name: string; description: string}[]>([])

  useEffect(() => {
    fetch('/api/research/strategies').then(r => r.ok ? r.json() : []).then(setStrategies).catch(() => {})
  }, [])
  const change = <K extends keyof Config>(key: K, value: Config[K]) => {
    setConfig(prev => ({ ...prev, [key]: value }))
    setResult(null)
  }
  const selectMode = (next: Mode) => { setMode(next); setResult(null); setError(''); if (next === 'pairs') change('strategy', 'pairs-kalman'); else if (config.strategy === 'pairs-kalman') change('strategy', 'rsi') }

  async function execute() {
    setBusy(true); setError(''); setResult(null)
    try {
      if (lookback < 400 || lookback > 3000) throw new Error('Histórico deve ser de 400 a 3.000 candles.')
      if (trainPercent < 50 || trainPercent > 85) throw new Error('Treino deve ficar entre 50% e 85%.')
      const common = { symbol, interval, lookbackCandles: lookback, trainPercent }
      let next: Result
      if (mode === 'backtest') {
        next = { mode, data: await post<Report>('/api/research/quant', { ...common, config }) }
      } else if (mode === 'compare') {
        const variants: Strategy[] = ['sma', 'ema', 'rsi', 'mean-reversion', 'atr-breakout']
        next = { mode, data: await post<Comparison>('/api/research/compare', { ...common, configs: variants.map(strategy => ({ ...config, strategy, useAtrSizing: strategy === 'atr-breakout' })) }) }
      } else if (mode === 'optimize') {
        next = { mode, data: await post<Optimized>('/api/research/optimize', { ...common, config, objective }) }
      } else if (mode === 'walk-forward') {
        next = { mode, data: await post<Forward>('/api/research/walk-forward', { ...common, initialTrainPercent: trainPercent, config, objective, folds }) }
      } else if (mode === 'pairs') {
        if (symbol === pairedSymbol) throw new Error('Selecione dois ativos diferentes para análise de pares.')
        next = { mode, data: await post<Pairs>('/api/research/pairs', { ...common, pairedSymbol, config: { ...config, strategy: 'pairs-kalman', meanPeriod: Math.max(20, config.meanPeriod) } }) }
      } else {
        throw new Error('Use a aba Ranking em lote para pesquisar dezenas de configurações.')
      }
      setResult(next); setSample('test')
    } catch (e) { setError(e instanceof Error ? e.message : 'Erro ao executar a pesquisa.') }
    finally { setBusy(false) }
  }

  const report = result?.mode === 'backtest' ? result.data : result?.mode === 'optimize' ? result.data.research : result?.mode === 'pairs' ? result.data.research : null
  const notes = result?.data.warnings ?? []
  const strategy = strategies.find(s => s.id === config.strategy)
  return <div className="quant-lab">
    <div className="lab-intro"><div><span className="section-eyebrow">ESCOLHA O QUE VOCÊ QUER FAZER</span><h2>Comece por um teste simples</h2><p>Explore uma estratégia ou compare dezenas de regras. Os métodos mais técnicos estão em Análises avançadas.</p></div></div>
    <div className="quant-mode-bar">{MODES.filter(tab => ['backtest','batch','compare'].includes(tab.id)).map(tab => <button key={tab.id} className={mode === tab.id ? 'active' : ''} type="button" onClick={() => selectMode(tab.id)}>
      <span>{tab.label}</span><small>{tab.subtitle}</small></button>)}</div>
    <div className="lab-advanced-wrap"><button type="button" className="lab-advanced-toggle" onClick={() => setAdvancedOpen(v => !v)} aria-expanded={advancedOpen}>Análises avançadas <ChevronDown size={16}/></button>
      {advancedOpen && <div className="quant-mode-bar quant-mode-advanced">{MODES.filter(tab => ['optimize','walk-forward','pairs'].includes(tab.id)).map(tab => <button key={tab.id} className={mode === tab.id ? 'active' : ''} type="button" onClick={() => selectMode(tab.id)}><span>{tab.label}</span><small>{tab.subtitle}</small></button>)}</div>}
    </div>
    {mode === 'batch' ? <BatchExplorer/> : <div className="quant-layout">
      <section className="panel quant-config"><div className="panel-header"><div><div className="panel-overline">PESQUISA QUANTITATIVA</div><h2>Configurar análise</h2></div><SlidersHorizontal size={19}/></div>
        <div className="quant-config-body">
          <label className="quant-field"><span>Estratégia</span><select value={mode === 'pairs' ? 'pairs-kalman' : config.strategy} disabled={mode === 'pairs' || mode === 'compare'} onChange={e => change('strategy', e.target.value as Strategy)}>
            {Object.entries(LABELS).filter(([s]) => mode === 'pairs' ? s === 'pairs-kalman' : s !== 'pairs-kalman').map(([id,label]) => <option value={id} key={id}>{label}</option>)}
          </select></label>
          <div className="quant-strategy-note">{mode === 'compare' ? 'Compara SMA, EMA, RSI, reversão à média e rompimento ATR com o mesmo histórico.' : strategy?.description ?? 'Estratégia long-only no mercado Spot.'}</div>
          <div className="quant-two"><label className="quant-field"><span>Ativo</span><select value={symbol} onChange={e => setSymbol(e.target.value)}><option value="BTCUSDT">BTC/USDT</option><option value="ETHUSDT">ETH/USDT</option><option value="SOLUSDT">SOL/USDT</option></select></label>
            <label className="quant-field"><span>Intervalo</span><select value={interval} onChange={e => setInterval(e.target.value)}><option value="15m">15 min</option><option value="1h">1 hora</option><option value="4h">4 horas</option><option value="1d">1 dia</option></select></label></div>
          {mode === 'pairs' && <label className="quant-field"><span>Ativo de referência (Kalman)</span><select value={pairedSymbol} onChange={e => setPairedSymbol(e.target.value)}><option value="BTCUSDT">BTC/USDT</option><option value="ETHUSDT">ETH/USDT</option><option value="SOLUSDT">SOL/USDT</option></select></label>}
          {(config.strategy === 'sma' || config.strategy === 'ema') && mode !== 'compare' && <div className="quant-two"><NumberField label="Média rápida" min={2} max={199} value={config.fastPeriod} onChange={n => change('fastPeriod', n)}/><NumberField label="Média lenta" min={3} max={200} value={config.slowPeriod} onChange={n => change('slowPeriod', n)}/></div>}
          {config.strategy === 'rsi' && mode !== 'compare' && <><NumberField label="Período RSI" min={2} max={100} value={config.rsiPeriod} onChange={n => change('rsiPeriod', n)}/><div className="quant-two"><NumberField label="Saída da sobrevenda (compra)" min={5} max={50} value={config.rsiBuy} onChange={n => change('rsiBuy', n)}/><NumberField label="Sobrecompra (venda)" min={50} max={95} value={config.rsiSell} onChange={n => change('rsiSell', n)}/></div></>}
          {(config.strategy === 'mean-reversion' || mode === 'pairs') && mode !== 'compare' && <><NumberField label={mode === 'pairs' ? 'Janela Kalman' : 'Janela da média'} min={mode === 'pairs' ? 20 : 10} max={250} value={config.meanPeriod} onChange={n => change('meanPeriod', n)}/><div className="quant-two"><NumberField label="Z de entrada" step={.25} min={.5} max={5} value={config.entryZ} onChange={n => change('entryZ', n)}/><NumberField label="Z de saída" step={.25} min={0} max={2.5} value={config.exitZ} onChange={n => change('exitZ', n)}/></div></>}
          {config.strategy === 'atr-breakout' && mode !== 'compare' && <><div className="quant-two"><NumberField label="Período ATR" min={2} max={100} value={config.atrPeriod} onChange={n => change('atrPeriod', n)}/><NumberField label="Janela rompimento" min={5} max={200} value={config.breakoutPeriod} onChange={n => change('breakoutPeriod', n)}/></div><div className="quant-two"><NumberField label="Multiplicador ATR" step={.5} min={.5} max={10} value={config.atrMultiplier} onChange={n => change('atrMultiplier', n)}/><NumberField label="Risco (%)" step={.25} min={.1} max={10} value={config.riskPercent} onChange={n => change('riskPercent', n)}/></div><label className="quant-check"><input type="checkbox" checked={config.useAtrSizing} onChange={e => change('useAtrSizing', e.target.checked)}/> Dimensionar posição pelo ATR</label></>}
          <div className="quant-divider"/>
          <div className="quant-two"><NumberField label="Candles históricos" min={400} max={3000} step={100} value={lookback} onChange={setLookback}/><NumberField label={mode === 'walk-forward' ? 'Treino inicial (%)' : 'Treino (%)'} min={50} max={85} value={trainPercent} onChange={setTrainPercent}/></div>
          <details className="quant-more-settings"><summary>Custos e controles avançados <ChevronDown size={16}/></summary><div className="quant-advanced-content">
          <NumberField label="Capital inicial (USDT)" min={100} max={10000000} value={config.initialCapital} onChange={n => change('initialCapital', n)}/>
          <div className="quant-two"><NumberField label="Taxa (%)" min={0} max={2} step={.01} value={Number((config.feeRate * 100).toFixed(4))} onChange={n => change('feeRate', n / 100)}/><NumberField label="Slippage (bps)" min={0} max={200} value={config.slippageBps} onChange={n => change('slippageBps', n)}/></div>
          <div className="quant-two"><NumberField label="Spread base (bps)" min={0} max={200} value={config.spreadBps} onChange={n => change('spreadBps', n)}/><NumberField label="Alocação (%)" min={1} max={100} value={config.allocationPercent} onChange={n => change('allocationPercent', n)}/></div>
          <label className="quant-check"><input type="checkbox" checked={config.variableSpread} onChange={e => change('variableSpread', e.target.checked)}/> Spread variável simulado</label>
          </div></details>
          {(mode === 'optimize' || mode === 'walk-forward') && <label className="quant-field"><span>Objetivo da otimização</span><select value={objective} onChange={e => setObjective(e.target.value)}><option value="sharpe">Maior Sharpe</option><option value="return">Maior retorno</option><option value="calmar">Maior Calmar</option></select></label>}
          {mode === 'walk-forward' && <NumberField label="Quantidade de folds" min={2} max={8} value={folds} onChange={setFolds}/>}
          <div className="quant-help"><CircleHelp size={15}/> Histórico dividido cronologicamente, com custos simulados e ordens na abertura seguinte ao sinal.</div>
          <button type="button" className="primary-btn quant-run" onClick={() => void execute()} disabled={busy}>{busy ? <RefreshCw size={17} className="spinning"/> : <Play size={17}/>} {busy ? 'Calculando análise…' : mode === 'compare' ? 'Comparar estratégias' : mode === 'optimize' ? 'Otimizar estratégia' : mode === 'walk-forward' ? 'Executar walk-forward' : mode === 'pairs' ? 'Analisar par Kalman' : 'Executar backtest'}</button>
        </div>
      </section>
      <div className="quant-results">
        {error && <div className="quant-error" role="alert"><CircleHelp size={17}/>{error}</div>}
        {!result && !busy && <div className="quant-empty"><div className="quant-empty-icon"><FlaskConical size={30}/></div><span className="panel-overline">MOTOR DE PESQUISA ATIVO</span><h2>{mode === 'backtest' ? 'Teste RSI, EMA e muito mais' : MODES.find(m => m.id === mode)?.label}</h2><p>{mode === 'backtest' ? 'Escolha uma estratégia à esquerda, ajuste os parâmetros e analise resultados em períodos separados de treino e teste.' : mode === 'compare' ? 'Compare cinco estratégias no mesmo intervalo, com métricas calculadas fora da amostra.' : mode === 'optimize' ? 'Pesquise parâmetros apenas no treino e avalie a configuração escolhida em dados não utilizados na seleção.' : mode === 'walk-forward' ? 'Simule múltiplas validações sequenciais para avaliar estabilidade diante de diferentes períodos.' : 'Estude BTC, ETH ou SOL com regressão e filtro de Kalman em operações simuladas long-only.'}</p><div className="quant-capabilities"><span><Check size={14}/> Sharpe, Sortino, Calmar</span><span><Check size={14}/> Treino / teste</span><span><Check size={14}/> Custos e slippage</span><span><Check size={14}/> Dados Binance</span></div></div>}
        {busy && <div className="quant-empty"><RefreshCw size={30} className="spinning quant-up"/><h2>Executando pesquisa quantitativa</h2><p>Consultando candles fechados e simulando sinais com os parâmetros escolhidos.</p></div>}
        {result && <div className="quant-output">
          <div className="quant-output-heading"><div><div className="panel-overline">RESULTADO DA PESQUISA</div><h2>{result.mode === 'compare' ? 'Comparação de estratégias' : result.mode === 'optimize' ? 'Otimização de parâmetros' : result.mode === 'walk-forward' ? 'Validação walk-forward' : result.mode === 'pairs' ? 'Pares e Kalman' : LABELS[report?.config.strategy ?? config.strategy]}</h2><small>{(report?.symbol ?? symbol).replace('USDT','/USDT')} · {report?.interval ?? interval} · {report?.requestedCandles ?? lookback} candles solicitados</small></div><div className="quant-result-pill"><ShieldCheck size={15}/> Paper research</div></div>
          {result.mode === 'compare' && <section className="panel quant-report-panel"><div className="quant-section-head"><h3>Desempenho fora da amostra</h3><span>Teste cronológico</span></div><div className="quant-trades"><table><thead><tr><th>Estratégia</th><th>Retorno treino</th><th>Retorno teste</th><th>Sharpe teste</th><th>Drawdown teste</th><th>Operações</th></tr></thead><tbody>{result.data.results.map(row => <tr key={row.config.strategy}><td>{LABELS[row.config.strategy]}</td><td className={positive(row.trainStats.returnPercent)}>{signed(row.trainStats.returnPercent)}</td><td className={positive(row.testStats.returnPercent)}>{signed(row.testStats.returnPercent)}</td><td>{ratio(row.testRisk.sharpeRatio)}</td><td>{fmt(row.testStats.maxDrawdownPercent)}%</td><td>{row.testTrades}</td></tr>)}</tbody></table></div><p className="quant-footnote">As métricas de teste usam o mesmo período histórico. Compare risco, quantidade de operações e drawdown além do retorno.</p></section>}
          {result.mode === 'optimize' && <><div className="quant-highlight"><WandSparkles size={20}/><div><strong>Configuração selecionada no treino</strong><span>{LABELS[result.data.bestConfig.strategy]} · {result.data.candidateCount} candidatos · Critério: {objective}</span><span>{result.data.bestConfig.strategy === 'rsi' ? `RSI ${result.data.bestConfig.rsiPeriod} · Compra ${result.data.bestConfig.rsiBuy} / Venda ${result.data.bestConfig.rsiSell}` : result.data.bestConfig.strategy === 'sma' || result.data.bestConfig.strategy === 'ema' ? `Médias ${result.data.bestConfig.fastPeriod}/${result.data.bestConfig.slowPeriod}` : `Janela ${result.data.bestConfig.meanPeriod}`}</span></div></div></>}
          {result.mode === 'walk-forward' && <section className="panel quant-report-panel"><div className="quant-section-head"><h3>Resumo walk-forward</h3><span>Folds independentes</span></div><div className="quant-stat-grid quant-summary"><Stat label="Retorno composto simulado" value={signed(result.data.summary.compoundedOutOfSampleReturnPercent)} sign={result.data.summary.compoundedOutOfSampleReturnPercent}/><Stat label="Folds positivos" value={`${result.data.summary.positiveFolds} / ${result.data.summary.folds}`}/><Stat label="Pior fold" value={signed(result.data.summary.worstFoldReturnPercent)}/><Stat label="Melhor fold" value={signed(result.data.summary.bestFoldReturnPercent)}/></div><div className="quant-trades"><table><thead><tr><th>Fold</th><th>Janela de teste</th><th>Retorno</th><th>Sharpe</th><th>Drawdown</th></tr></thead><tbody>{result.data.folds.map(f => <tr key={f.fold}><td>#{f.fold}</td><td>{day(f.testStartTime)} → {day(f.testEndTime)}</td><td className={positive(f.testStats.returnPercent)}>{signed(f.testStats.returnPercent)}</td><td>{ratio(f.testRisk.sharpeRatio)}</td><td>{fmt(f.testStats.maxDrawdownPercent)}%</td></tr>)}</tbody></table></div></section>}
          {result.mode === 'pairs' && <section className="panel quant-report-panel"><div className="quant-section-head"><h3>Diagnóstico estatístico</h3><span>{symbol.replace('USDT','')} / {result.data.pairedSymbol.replace('USDT','')}</span></div><div className="quant-stat-grid quant-summary"><Stat label="Correlação dos retornos" value={ratio(result.data.diagnostics.returnCorrelation)}/><Stat label="ADF (t aproximado)" value={ratio(result.data.diagnostics.adfLag1TStatistic)}/><Stat label="Estacionariedade sugerida" value={result.data.diagnostics.stationaritySuggested == null ? 'Indefinida' : result.data.diagnostics.stationaritySuggested ? 'Sim' : 'Não'}/></div><p className="quant-footnote">{result.data.diagnostics.interpretation}</p></section>}
          {report && <><div className="quant-sample-tabs"><button className={sample === 'test' ? 'active' : ''} onClick={() => setSample('test')}>Teste fora da amostra</button><button className={sample === 'train' ? 'active' : ''} onClick={() => setSample('train')}>Treinamento</button><button className={sample === 'full' ? 'active' : ''} onClick={() => setSample('full')}>Histórico completo</button></div><SampleView sample={report[sample]} title={sample === 'test' ? 'Validação fora da amostra' : sample === 'train' ? 'Treinamento histórico' : 'Resultado integral'} mode={sample === 'test' ? 'DADOS NÃO UTILIZADOS NA ESCOLHA' : 'SIMULAÇÃO HISTÓRICA'}/></>}
          {notes.length > 0 && <div className="quant-warnings"><CircleHelp size={18}/><div><strong>Alertas do motor de pesquisa</strong>{notes.map((note,i) => <p key={i}>{note}</p>)}</div></div>}
          <div className="quant-disclaimer"><ShieldCheck size={17}/><div><strong>Resultados de pesquisa, sem execução real.</strong><p>Os bots na seção “Meus bots” permitem SMA e RSI; EMA, ATR e Kalman continuam disponíveis para pesquisa no Laboratório. Desempenho histórico não prevê retorno futuro.</p></div></div>
        </div>}
      </div>
    </div>}
  </div>
}
