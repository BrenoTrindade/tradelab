import { useCallback, useEffect, useRef, useState } from 'react'
import { createChart, CandlestickSeries, AreaSeries, ColorType } from 'lightweight-charts'
import type { UTCTimestamp } from 'lightweight-charts'
import { Activity, ArrowUpRight, BarChart3, Bot, CircleHelp, FlaskConical, LayoutDashboard, Plus, RefreshCw, ShieldCheck, Signal, TrendingUp, Wallet, X } from 'lucide-react'
import './App.css'
import QuantLaboratory from './QuantLaboratory'
import { BotCard, BotForm } from './BotPanel'
import { botSetup } from './botTypes'
import type { BotData, NewBot } from './botTypes'

type Candle = { time: number; open: number; high: number; low: number; close: number; volume: number }
type Market = { symbol: string; interval: string; source: string; candles: Candle[] }
type Trade = { id?: string; botId?: string; botName?: string; time: number; side: string; price: number; quantity: number; fee: number; notional: number }
type Overview = { mode: string; totalEquity: number; startingCapital: number; pnl: number; pnlPercent: number; activeBots: number; totalBots: number; totalTrades: number; bots: BotData[]; recentTrades: Trade[] }
type Page = 'dashboard' | 'lab' | 'bots'

const money = (v: number, digits = 2) => new Intl.NumberFormat('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits }).format(v || 0)
const pct = (v: number) => `${v >= 0 ? '+' : ''}${money(v)}%`
const shortDate = (time: number) => new Date(time * 1000).toLocaleString('pt-BR', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' })
const fullPair = (s: string) => s.replace('USDT', ' / USDT')
const navItems: { key: Page; label: string; icon: typeof Activity }[] = [
  { key: 'dashboard', label: 'Visão geral', icon: LayoutDashboard },
  { key: 'lab', label: 'Laboratório', icon: FlaskConical },
  { key: 'bots', label: 'Meus bots', icon: Bot },
]
async function api<T>(path: string, options?: RequestInit): Promise<T> {
  let response: Response
  try {
    response = await fetch(path, { ...options, headers: { 'Content-Type': 'application/json', ...options?.headers } })
  } catch {
    throw new Error('Não foi possível conectar à API. Inicie o servidor .NET na porta 5080.')
  }
  if (!response.ok) {
    let message = 'Erro ao consultar o servidor.'
    try { const body = await response.json(); message = body.error ?? body.title ?? message } catch { /* fallback */ }
    throw new Error(message)
  }
  return response.json() as Promise<T>
}

function PriceChart({ candles, mode = 'candles', equity }: { candles?: Candle[]; mode?: 'candles' | 'equity'; equity?: { time: number; equity: number }[] }) {
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!ref.current) return
    const chart = createChart(ref.current, {
      width: ref.current.clientWidth, height: mode === 'equity' ? 275 : 350,
      layout: { background: { type: ColorType.Solid, color: '#111a24' }, textColor: '#7d8b9c', attributionLogo: true },
      grid: { vertLines: { color: '#1b2733' }, horzLines: { color: '#1b2733' } },
      rightPriceScale: { borderColor: '#263341' }, timeScale: { borderColor: '#263341', timeVisible: true },
      crosshair: { vertLine: { color: '#587581' }, horzLine: { color: '#587581' } },
    })
    if (mode === 'equity') {
      const series = chart.addSeries(AreaSeries, { lineColor: '#22d3ac', topColor: 'rgba(34,211,172,.24)', bottomColor: 'rgba(34,211,172,0)', lineWidth: 2, priceFormat: { type: 'price', precision: 2, minMove: 0.01 } })
      series.setData((equity ?? []).map(p => ({ time: p.time as UTCTimestamp, value: p.equity })))
    } else {
      const series = chart.addSeries(CandlestickSeries, { upColor: '#20cca8', downColor: '#f07480', borderVisible: false, wickUpColor: '#20cca8', wickDownColor: '#f07480' })
      series.setData((candles ?? []).map(p => ({ time: p.time as UTCTimestamp, open: p.open, high: p.high, low: p.low, close: p.close })))
    }
    chart.timeScale().fitContent()
    const observer = new ResizeObserver(() => chart.applyOptions({ width: ref.current?.clientWidth ?? 600 }))
    observer.observe(ref.current)
    return () => { observer.disconnect(); chart.remove() }
  }, [candles, equity, mode])
  return <div className="price-chart" ref={ref} role="img" aria-label={mode === 'candles' ? 'Gráfico de velas do mercado' : 'Curva de patrimônio do backtest'} />
}

function Metric({ label, value, sub, positive, icon: Icon }: { label: string; value: string; sub?: string; positive?: boolean; icon?: typeof Activity }) {
  return <div className="metric"><div className="metric-head"><span>{label}</span>{Icon && <Icon size={17} />}</div><div className="metric-value">{value}</div>{sub && <div className={positive === undefined ? 'metric-sub' : positive ? 'metric-sub green' : 'metric-sub red'}>{sub}</div>}</div>
}
function StatusPill({ status }: { status: string }) {
  const running = status === 'running'
  return <span className={`status-pill ${running ? 'running' : ''}`}><span className="status-dot" />{running ? 'Em execução' : 'Pausado'}</span>
}
function TradesTable({ trades }: { trades: Trade[] }) {
  return <div className="table-wrap"><table><thead><tr><th>Data e hora</th><th>Bot</th><th>Ordem</th><th>Preço</th><th>Quantidade</th><th>Taxa</th></tr></thead><tbody>{trades.length ? trades.slice(0, 12).map((trade, i) => <tr key={trade.id ?? i}><td>{shortDate(trade.time)}</td><td>{trade.botName ?? 'Estratégia SMA'}</td><td><span className={`side ${trade.side}`}>{trade.side === 'buy' ? 'Compra' : 'Venda'}</span></td><td>$ {money(trade.price)}</td><td>{money(trade.quantity, 5)}</td><td>$ {money(trade.fee, 3)}</td></tr>) : <tr><td colSpan={6} className="empty-cell">Nenhuma operação registrada ainda.</td></tr>}</tbody></table></div>
}

function App() {
  const [page, setPage] = useState<Page>('dashboard')
  const [market, setMarket] = useState<Market | null>(null)
  const [pair, setPair] = useState('BTCUSDT')
  const [interval, setInterval] = useState('1h')
  const [overview, setOverview] = useState<Overview | null>(null)
  const [bots, setBots] = useState<BotData[]>([])
  const [trades, setTrades] = useState<Trade[]>([])
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(true)
  const [refreshing, setRefreshing] = useState(false)
  const [showBotForm, setShowBotForm] = useState(false)
  const [savingBot, setSavingBot] = useState(false)

  const refresh = useCallback(async (showSpin = false) => {
    if (showSpin) setRefreshing(true)
    try {
      const results = await Promise.allSettled([
        api<Market>(`/api/market/candles?symbol=${pair}&interval=${interval}&limit=400`),
        api<Overview>('/api/overview'), api<BotData[]>('/api/bots'), api<Trade[]>('/api/trades'),
      ])
      if (results[0].status === 'fulfilled') setMarket(results[0].value)
      if (results[1].status === 'fulfilled') setOverview(results[1].value)
      if (results[2].status === 'fulfilled') setBots(results[2].value)
      if (results[3].status === 'fulfilled') setTrades(results[3].value)
      const failure = results.find(r => r.status === 'rejected')
      setError(failure?.status === 'rejected' ? (failure.reason as Error).message : '')
    } catch (e) { setError((e as Error).message) }
    finally { setLoading(false); setRefreshing(false) }
  }, [pair, interval])
  useEffect(() => {
    const initial = window.setTimeout(() => void refresh(), 0)
    const timer = window.setInterval(() => void refresh(), 30000)
    return () => { window.clearTimeout(initial); window.clearInterval(timer) }
  }, [refresh])

  async function createBot(payload: NewBot) {
    setSavingBot(true); setError('')
    try {
      await api('/api/bots', { method: 'POST', body: JSON.stringify(payload) })
      setShowBotForm(false)
      await refresh()
      setPage('bots')
    } catch (e) { setError((e as Error).message) }
    finally { setSavingBot(false) }
  }
  async function toggleBot(bot: BotData) {
    setError('')
    try { await api(`/api/bots/${bot.id}/status`, { method: 'PATCH', body: JSON.stringify({ status: bot.status === 'running' ? 'paused' : 'running' }) }); await refresh() }
    catch (e) { setError((e as Error).message) }
  }
  const last = market?.candles.at(-1)
  const previous = market?.candles.at(-2)
  const change = last && previous ? (last.close / previous.close - 1) * 100 : 0
  const p = overview?.pnlPercent ?? 0

  return <div className="app">
    <aside className="sidebar">
      <div className="brand"><div className="brand-mark"><Activity size={22} strokeWidth={2.5} /></div><div><strong>tradelab<span>.</span></strong><small>QUANT TRADING</small></div></div>
      <div className="sidebar-caption">WORKSPACE</div>
      <nav className="side-nav">{navItems.map(item => <button key={item.key} onClick={() => setPage(item.key)} className={page === item.key ? 'selected' : ''}><item.icon size={19} /><span>{item.label}</span>{item.key === 'bots' && bots.length > 0 && <em>{bots.length}</em>}</button>)}</nav>
      <div className="sidebar-bottom"><div className="side-info"><ShieldCheck size={18}/><div><b>Ambiente seguro</b><span>Somente simulação</span></div></div><div className="sidebar-footer">v0.1.0 · PAPER TRADING</div></div>
    </aside>
    <div className="workspace">
      <header className="topbar"><div className="top-left"><span className="breadcrumb">Workspace</span><span className="slash">/</span><b>{page === 'dashboard' ? 'Visão geral' : page === 'lab' ? 'Laboratório' : 'Meus bots'}</b></div><div className="top-right"><span className="connection"><span /> Dados públicos Binance</span><div className="mode-pill"><ShieldCheck size={14}/> PAPER MODE</div><div className="avatar">TL</div></div></header>
      <main>
        <div className="page-header"><div><div className="eyebrow"><span className="eyebrow-line"/> TRADING WORKSPACE</div><h1>{page === 'dashboard' ? 'Visão geral' : page === 'lab' ? 'Laboratório de estratégias' : 'Bots automatizados'}</h1><p>{page === 'dashboard' ? 'Acompanhe o mercado e o desempenho da sua operação simulada.' : page === 'lab' ? 'Teste hipóteses nos dados históricos antes de colocar um bot para operar.' : 'Gerencie seus algoritmos e acompanhe operações com capital fictício.'}</p></div><div className="header-actions"><button className="ghost-btn" onClick={() => void refresh(true)} disabled={refreshing}><RefreshCw size={16} className={refreshing ? 'spinning' : ''} /> Atualizar</button><button className="primary-btn" onClick={() => setShowBotForm(true)}><Plus size={18}/> Novo bot</button></div></div>
        {error && <div className="error-banner" role="alert"><CircleHelp size={17}/><span>{error}</span><button onClick={() => setError('')} aria-label="Fechar aviso"><X size={16}/></button></div>}
        <div className="notice"><span className="notice-dot"/><strong>Ambiente de simulação</strong><span>·</span> Todos os saldos e operações são fictícios. Nenhuma ordem real será enviada.</div>
        {page === 'dashboard' && <>
          <div className="metrics-grid">
            <Metric label="Patrimônio simulado" value={overview?.totalBots ? `$ ${money(overview.totalEquity)}` : '—'} sub={overview?.totalBots ? 'Saldo total dos bots' : 'Crie seu primeiro bot'} icon={Wallet} />
            <Metric label="Lucro / prejuízo" value={overview?.totalBots ? `$ ${money(overview.pnl)}` : '—'} sub={overview?.totalBots ? pct(p) + ' sobre o capital' : 'Aguardando operações'} positive={p >= 0} icon={TrendingUp}/>
            <Metric label="Bots ativos" value={`${overview?.activeBots ?? 0} / ${overview?.totalBots ?? 0}`} sub="Operando em paper trading" icon={Bot}/>
            <Metric label="Ordens simuladas" value={String(overview?.totalTrades ?? 0)} sub="Histórico acumulado" icon={BarChart3}/>
          </div>
          <div className="content-grid"><section className="panel market-panel"><div className="panel-header"><div><div className="panel-overline">MERCADO SPOT</div><h2>{fullPair(pair)} <span className="symbol-tag">Binance</span></h2><div className="price-line"><strong>{last ? `$ ${money(last.close)}` : loading ? 'Carregando…' : 'Indisponível'}</strong><span className={change >= 0 ? 'green' : 'red'}>{last ? pct(change) : ''} <small>último candle</small></span></div></div><div className="toolbar"><select value={pair} onChange={e => { setPair(e.target.value) }} aria-label="Ativo"><option value="BTCUSDT">BTC/USDT</option><option value="ETHUSDT">ETH/USDT</option><option value="SOLUSDT">SOL/USDT</option></select><select value={interval} onChange={e => { setInterval(e.target.value) }} aria-label="Intervalo"><option value="15m">15m</option><option value="1h">1h</option><option value="4h">4h</option><option value="1d">1D</option></select></div></div>{market?.candles?.length ? <PriceChart candles={market.candles} /> : <div className="chart-placeholder">{loading ? 'Carregando candles…' : 'Não foi possível carregar o gráfico.'}</div>}<div className="chart-note"><Signal size={14}/> Dados de mercado fornecidos pela Binance · Atualização a cada 30s</div></section>
          <section className="panel activity-panel"><div className="panel-header"><div><div className="panel-overline">AUTOMAÇÃO</div><h2>Status dos bots</h2></div><button className="text-btn" onClick={() => setPage('bots')}>Ver todos →</button></div>{bots.length ? <div className="mini-bots">{bots.slice(0, 4).map(bot => <div className="mini-bot" key={bot.id}><div className="bot-icon"><Bot size={19}/></div><div className="mini-bot-info"><strong>{bot.name}</strong><span>{fullPair(bot.symbol)} · {botSetup(bot)}</span></div><div className="mini-bot-right"><StatusPill status={bot.status}/><span className={bot.pnl >= 0 ? 'green' : 'red'}>{pct(bot.pnlPercent)}</span></div></div>)}</div> : <div className="empty-state"><div className="empty-icon"><Bot size={25}/></div><h3>Nenhum bot por aqui</h3><p>Crie seu primeiro bot e acompanhe a estratégia operando em simulação.</p><button className="secondary-btn" onClick={() => setShowBotForm(true)}><Plus size={16}/> Criar bot</button></div>}<div className="quick-link" onClick={() => setPage('lab')} role="button" tabIndex={0} onKeyDown={e => e.key === 'Enter' && setPage('lab')}><div className="quick-icon"><FlaskConical size={19}/></div><div><strong>Testar uma estratégia</strong><span>Explore resultados históricos no laboratório</span></div><ArrowUpRight size={18}/></div></section></div>
          <section className="panel table-panel"><div className="panel-header"><div><div className="panel-overline">ATIVIDADE</div><h2>Operações recentes</h2></div><span className="muted-count">{trades.length} registradas</span></div><TradesTable trades={trades}/></section>
        </>}
        {page === 'lab' && <QuantLaboratory/>}
        {page === 'bots' && <><div className="bots-head"><div><h2>Seus algoritmos <span>{bots.length}</span></h2><p>Os bots consultam candles fechados a cada 30 segundos.</p></div><button className="primary-btn" onClick={() => setShowBotForm(true)}><Plus size={17}/> Criar bot</button></div>{bots.length ? <div className="bots-grid">{bots.map(bot => <BotCard key={bot.id} bot={bot} toggle={b => void toggleBot(b)}/>)}</div> : <div className="no-bots"><div className="no-results-icon"><Bot size={32}/></div><h2>Automatize sua primeira estratégia</h2><p>Crie um bot RSI ou SMA e acompanhe operações simuladas com preços de mercado.</p><button className="primary-btn" onClick={() => setShowBotForm(true)}><Plus size={17}/> Criar primeiro bot</button></div>}</>}
        <footer className="footer"><span>TradeLab © 2026 · Laboratório de trading quantitativo</span><span><ShieldCheck size={13}/> Apenas para fins educacionais · TradingView Lightweight Charts™</span></footer>
      </main>
    </div>
    {showBotForm && <BotForm defaultSymbol={pair} onClose={() => setShowBotForm(false)} saving={savingBot} onCreate={createBot} error={error}/>}

  </div>
}
export default App
