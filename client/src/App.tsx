import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react'
import { createChart, CandlestickSeries, ColorType } from 'lightweight-charts'
import type { UTCTimestamp } from 'lightweight-charts'
import { Alert, Badge, Button, Tooltip } from '@mantine/core'
import { Activity, ArrowRight, BarChart3, BookOpen, Bot, CircleHelp, FlaskConical, LayoutDashboard, Plus, RefreshCw, ShieldCheck, Signal, TrendingUp, Wallet, ChartNoAxesCombined, CircleCheck, Lightbulb, Clock3, Sparkles } from 'lucide-react'
import './App.css'
import { BotCard, BotForm } from './BotPanel'
import { botSetup } from './botTypes'
import type { BotData, NewBot } from './botTypes'

type Candle = { time: number; open: number; high: number; low: number; close: number; volume: number }
type Market = { symbol: string; interval: string; source: string; candles: Candle[] }
type Trade = { id?: string; botId?: string; botName?: string; time: number; side: string; price: number; quantity: number; fee: number; notional: number }
type Overview = { mode: string; totalEquity: number; startingCapital: number; pnl: number; pnlPercent: number; activeBots: number; totalBots: number; totalTrades: number; bots: BotData[]; recentTrades: Trade[] }
type Page = 'dashboard' | 'lab' | 'agents' | 'bots'
const QuantLaboratory = lazy(() => import('./QuantLaboratory'))
const AgentWorkspace = lazy(() => import('./AgentWorkspace'))
const money = (v: number, digits = 2) => new Intl.NumberFormat('pt-BR', { minimumFractionDigits: digits, maximumFractionDigits: digits }).format(Number.isFinite(v) ? v : 0)
const pct = (v: number) => `${v > 0 ? '+' : ''}${money(v)}%`
const shortDate = (time: number) => new Date(time * 1000).toLocaleString('pt-BR', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' })
const fullPair = (s: string) => s.replace('USDT', ' / USDT')
const navItems: { key: Page; label: string; hint: string; icon: typeof Activity }[] = [
  { key: 'dashboard', label: 'Início', hint: 'Seu resumo', icon: LayoutDashboard },
  { key: 'lab', label: 'Laboratório', hint: 'Testar ideias', icon: FlaskConical },
  { key: 'agents', label: 'Agentes', hint: 'Análise assistida', icon: Sparkles },
  { key: 'bots', label: 'Meus bots', hint: 'Simulações ativas', icon: Bot },
]
const pageInfo: Record<Page, { eyebrow: string; title: string; description: string }> = {
  dashboard: { eyebrow: 'SEU PONTO DE PARTIDA', title: 'Bom ter você por aqui.', description: 'Explore o mercado, teste suas ideias e acompanhe suas simulações. Tudo no seu ritmo.' },
  lab: { eyebrow: 'ETAPA 1 · PESQUISAR', title: 'Laboratório de estratégias', description: 'Descubra como uma regra teria se comportado, sem arriscar dinheiro.' },
  agents: { eyebrow: 'ETAPA 2 · ANALISAR', title: 'Agentes de pesquisa', description: 'Análises automáticas e transparentes para ajudar a entender seus testes.' },
  bots: { eyebrow: 'ETAPA 3 · ACOMPANHAR', title: 'Meus bots', description: 'Acompanhe suas estratégias executadas com saldo e ordens fictícios.' },
}

async function api<T>(path: string, options?: RequestInit): Promise<T> {
  let response: Response
  try { response = await fetch(path, { ...options, headers: { 'Content-Type': 'application/json', ...options?.headers } }) }
  catch { throw new Error('Não foi possível conectar à API. Inicie o servidor .NET na porta 5080.') }
  if (!response.ok) {
    let message = 'Erro ao consultar o servidor.'
    try { const body = await response.json(); message = body.error ?? body.title ?? message } catch { /* fallback */ }
    throw new Error(message)
  }
  return response.json() as Promise<T>
}

function PriceChart({ candles }: { candles: Candle[] }) {
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!ref.current) return
    const chart = createChart(ref.current, {
      width: ref.current.clientWidth, height: 324,
      layout: { background: { type: ColorType.Solid, color: '#ffffff' }, textColor: '#8b97a7', attributionLogo: true, fontFamily: 'Inter, system-ui, sans-serif' },
      grid: { vertLines: { color: '#f2f5f9' }, horzLines: { color: '#edf1f5' } },
      rightPriceScale: { borderColor: '#e7edf2' }, timeScale: { borderColor: '#e7edf2', timeVisible: true },
      crosshair: { vertLine: { color: '#96a9b7' }, horzLine: { color: '#96a9b7' } },
    })
    const series = chart.addSeries(CandlestickSeries, { upColor: '#0fa77b', downColor: '#eb6a77', borderVisible: false, wickUpColor: '#0fa77b', wickDownColor: '#eb6a77' })
    series.setData(candles.map(p => ({ time: p.time as UTCTimestamp, open: p.open, high: p.high, low: p.low, close: p.close })))
    chart.timeScale().fitContent()
    const observer = new ResizeObserver(() => chart.applyOptions({ width: ref.current?.clientWidth ?? 600 }))
    observer.observe(ref.current)
    return () => { observer.disconnect(); chart.remove() }
  }, [candles])
  return <div className="price-chart" ref={ref} role="img" aria-label="Gráfico de velas do mercado" />
}

function Metric({ label, value, sub, positive, icon: Icon, tip }: { label: string; value: string; sub: string; positive?: boolean; icon: typeof Activity; tip: string }) {
  return <div className="metric">
    <div className="metric-head"><span>{label}</span><Tooltip label={tip} multiline w={235} withArrow><span className="help-icon"><CircleHelp size={15}/></span></Tooltip></div>
    <div className="metric-value">{value}</div>
    <div className={`metric-sub ${positive === undefined ? '' : positive ? 'green' : 'red'}`}><Icon size={14}/>{sub}</div>
  </div>
}
function StatusPill({ status }: { status: string }) { return <Badge color={status === 'running' ? 'teal' : 'gray'} variant="light" size="sm" leftSection={<span className="status-dot"/>}>{status === 'running' ? 'Monitorando' : 'Pausado'}</Badge> }
function TradesTable({ trades }: { trades: Trade[] }) {
  return <div className="table-wrap"><table><thead><tr><th>Quando</th><th>Bot</th><th>Ação</th><th>Preço (USDT)</th><th>Quantidade</th><th>Taxa</th></tr></thead><tbody>{trades.length ? trades.slice(0, 12).map((trade, i) => <tr key={trade.id ?? i}><td>{shortDate(trade.time)}</td><td>{trade.botName ?? 'Estratégia'}</td><td><span className={`side ${trade.side}`}>{trade.side === 'buy' ? 'Compra' : 'Venda'}</span></td><td>{money(trade.price)}</td><td>{money(trade.quantity, 5)}</td><td>{money(trade.fee, 3)}</td></tr>) : <tr><td colSpan={6} className="empty-cell"><div className="empty-illustration"><Clock3 size={22}/></div>Ainda não houve operações. Seu bot pode estar aguardando um sinal.</td></tr>}</tbody></table></div>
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
  const info = pageInfo[page]
  return <div className="app">
    <aside className="sidebar" aria-label="Navegação principal">
      <button className="brand" onClick={() => setPage('dashboard')} aria-label="TradeLab, ir para o início"><div className="brand-mark"><ChartNoAxesCombined size={23}/></div><div><strong>tradelab<span>.</span></strong><small>RESEARCH STUDIO</small></div></button>
      <div className="sidebar-caption">ESPAÇO DE TRABALHO</div>
      <nav className="side-nav" aria-label="Páginas">{navItems.map(item => <button key={item.key} onClick={() => setPage(item.key)} aria-label={item.label} aria-current={page === item.key ? 'page' : undefined} className={page === item.key ? 'selected' : ''}><item.icon size={19} strokeWidth={1.9}/><span className="nav-copy"><strong>{item.label}</strong><small>{item.hint}</small></span>{item.key === 'bots' && bots.length > 0 && <em>{bots.length}</em>}</button>)}</nav>
      <div className="sidebar-bottom"><div className="side-info"><ShieldCheck size={19}/><div><b>Ambiente de aprendizagem</b><span>Somente dinheiro fictício</span></div></div><div className="sidebar-footer">TRADELAB · VERSÃO EXPERIMENTAL</div></div>
    </aside>
    <div className="workspace">
      <header className="topbar">
        <div className="top-left"><span className="breadcrumb">TradeLab</span><span className="slash">/</span><b>{navItems.find(item => item.key === page)?.label}</b></div>
        <div className="top-right"><span className="connection"><span/> Binance · dados públicos</span><Badge color="teal" variant="light" size="lg" leftSection={<ShieldCheck size={13}/>}>Modo simulação</Badge></div>
      </header>
      <main className="app-content">
        <div className="page-header"><div><div className="eyebrow"><span className="eyebrow-line"/>{info.eyebrow}</div><h1>{info.title}</h1><p>{info.description}</p></div><div className="header-actions"><Button variant="default" leftSection={<RefreshCw size={15} className={refreshing ? 'spinning' : ''}/>} onClick={() => void refresh(true)} loading={refreshing}>Atualizar</Button><Button color="teal" leftSection={<Plus size={17}/>} onClick={() => setShowBotForm(true)}>Novo bot</Button></div></div>
        {error && <Alert variant="light" color="red" icon={<CircleHelp size={18}/>} title="Não foi possível concluir a ação" withCloseButton onClose={() => setError('')} mb="md">{error}</Alert>}
        <div className="notice"><ShieldCheck size={17}/><strong>Você está em simulação</strong><span>Os valores e as operações são fictícios. Nenhuma ordem real é enviada.</span></div>
        {page === 'dashboard' && <>
          <section className="welcome-journey"><div className="journey-intro"><div className="journey-kicker"><Sparkles size={15}/> COMEÇAR É SIMPLES</div><h2>Aprenda fazendo, do seu jeito.</h2><p>O melhor caminho é experimentar uma estratégia, entender os riscos e acompanhar um bot simulado. Não é preciso investir dinheiro.</p></div><div className="journey-actions"><button onClick={() => setPage('lab')}><span className="journey-step">01</span><div><strong>Teste uma ideia</strong><small>Backtest com dados do Bitcoin</small></div><ArrowRight size={17}/></button><button onClick={() => setPage('agents')}><span className="journey-step">02</span><div><strong>Analise os resultados</strong><small>Verifique desempenho e riscos</small></div><ArrowRight size={17}/></button><button onClick={() => setPage('bots')}><span className="journey-step">03</span><div><strong>Acompanhe um bot</strong><small>Operações com capital fictício</small></div><ArrowRight size={17}/></button></div></section>
          <div className="section-heading"><div><span className="section-eyebrow">SEU AMBIENTE</span><h2>Resumo das simulações</h2></div><Tooltip label="Esses números são simulados; não representam saldo real na Binance." withArrow><span className="section-help"><CircleHelp size={17}/> O que estou vendo?</span></Tooltip></div>
          <div className="metrics-grid">
            <Metric label="Patrimônio simulado" value={overview?.totalBots ? `${money(overview.totalEquity)} USDT` : '—'} sub={overview?.totalBots ? 'Saldo de todos os bots' : 'Crie um bot para começar'} icon={Wallet} tip="Dinheiro fictício disponível somado ao valor das posições simuladas."/>
            <Metric label="Resultado acumulado" value={overview?.totalBots ? `${pct(p)}` : '—'} sub={overview?.totalBots ? `${money(overview.pnl)} USDT` : 'Ainda sem resultados'} positive={p >= 0} icon={TrendingUp} tip="Diferença entre o patrimônio simulado atual e o capital inicial dos bots."/>
            <Metric label="Bots monitorando" value={`${overview?.activeBots ?? 0} de ${overview?.totalBots ?? 0}`} sub="Estratégias em acompanhamento" icon={Bot} tip="Um bot ativo só processa sinais enquanto a API .NET estiver ligada."/>
            <Metric label="Operações simuladas" value={String(overview?.totalTrades ?? 0)} sub="Compras e vendas fictícias" icon={BarChart3} tip="Total de ordens fictícias registradas pelos seus bots."/>
          </div>
          <div className="content-grid"><section className="panel market-panel"><div className="panel-header"><div><div className="panel-overline">MERCADO · DADOS REAIS</div><h2>{fullPair(pair)} <span className="symbol-tag">Spot · Binance</span></h2><div className="price-line"><strong>{last ? `${money(last.close)} USDT` : loading ? 'Carregando…' : 'Indisponível'}</strong>{last && <span className={change >= 0 ? 'green' : 'red'}>{pct(change)} <small>última vela</small></span>}</div></div><div className="toolbar"><select value={pair} onChange={e => setPair(e.target.value)} aria-label="Ativo"><option value="BTCUSDT">BTC/USDT</option><option value="ETHUSDT">ETH/USDT</option><option value="SOLUSDT">SOL/USDT</option></select><select value={interval} onChange={e => setInterval(e.target.value)} aria-label="Intervalo"><option value="15m">15 min</option><option value="1h">1 hora</option><option value="4h">4 horas</option><option value="1d">1 dia</option></select></div></div>{market?.candles?.length ? <PriceChart candles={market.candles}/> : <div className="chart-placeholder">{loading ? 'Carregando preços…' : 'Não foi possível carregar o gráfico.'}</div>}<div className="chart-note"><Signal size={15}/> Candles públicos da Binance · Atualização a cada 30 segundos</div></section>
            <section className="panel activity-panel"><div className="panel-header"><div><div className="panel-overline">AUTOMAÇÃO</div><h2>Seus bots</h2></div><button className="text-btn" onClick={() => setPage('bots')}>Ver todos <ArrowRight size={15}/></button></div>{bots.length ? <div className="mini-bots">{bots.slice(0,4).map(bot => <div className="mini-bot" key={bot.id}><div className="bot-icon"><Bot size={19}/></div><div className="mini-bot-info"><strong>{bot.name}</strong><span>{fullPair(bot.symbol)} · {botSetup(bot)}</span></div><div className="mini-bot-right"><StatusPill status={bot.status}/><span className={bot.pnl >= 0 ? 'green' : 'red'}>{pct(bot.pnlPercent)}</span></div></div>)}</div> : <div className="empty-state"><div className="empty-icon"><Bot size={25}/></div><h3>Nenhum bot por enquanto</h3><p>Comece uma simulação para entender quando uma estratégia compra ou vende.</p><Button variant="light" onClick={() => setShowBotForm(true)} leftSection={<Plus size={16}/>}>Criar primeiro bot</Button></div>}<button className="quick-link" onClick={() => setPage('lab')}><div className="quick-icon"><Lightbulb size={19}/></div><div><strong>Como descobrir uma estratégia?</strong><span>Abra o laboratório e teste dados históricos.</span></div><ArrowRight size={17}/></button></section></div>
          <section className="panel table-panel"><div className="panel-header"><div><div className="panel-overline">HISTÓRICO</div><h2>Últimas operações</h2></div><Badge color="gray" variant="light">{trades.length} registradas</Badge></div><TradesTable trades={trades}/></section>
          <div className="glossary-strip"><BookOpen size={21}/><div><strong>Termos que vale conhecer</strong><p><b>Backtest:</b> simulação no passado. <b>RSI:</b> indicador de força do preço. <b>Drawdown:</b> maior queda do patrimônio. <b>Paper trading:</b> operação sem dinheiro real.</p></div><Button variant="light" color="teal" rightSection={<ArrowRight size={15}/>} onClick={() => setPage('lab')}>Aprender no laboratório</Button></div>
        </>}
        {page === 'lab' && <Suspense fallback={<div className="page-skeleton">Preparando laboratório…</div>}><QuantLaboratory/></Suspense>}
        {page === 'agents' && <Suspense fallback={<div className="page-skeleton">Preparando agentes de pesquisa…</div>}><AgentWorkspace/></Suspense>}
        {page === 'bots' && <><div className="bots-head"><div><h2>Suas estratégias simuladas <Badge variant="light" color="teal" size="lg">{bots.length}</Badge></h2><p>Os bots verificam candles fechados a cada 30 segundos, enquanto a API estiver ligada.</p></div></div>{bots.length ? <div className="bots-grid">{bots.map(bot => <BotCard key={bot.id} bot={bot} toggle={b => void toggleBot(b)}/>)}</div> : <div className="no-bots"><div className="no-results-icon"><Bot size={32}/></div><h2>Seu primeiro bot começa aqui</h2><p>Escolha RSI ou SMA e acompanhe sinais de compra e venda com preços reais, mas dinheiro fictício.</p><Button onClick={() => setShowBotForm(true)} leftSection={<Plus size={17}/>}>Criar primeiro bot</Button></div>}<div className="bots-tip"><CircleCheck size={17}/><span><b>Importante:</b> para continuar monitorando quando o PC estiver desligado, será necessário hospedar o worker em um servidor. Aqui nada é enviado à corretora.</span></div></>}
        <footer className="footer"><span>TradeLab © 2026 · Pesquisa quantitativa experimental</span><span><ShieldCheck size={14}/> 100% simulação · Gráficos TradingView Lightweight Charts™</span></footer>
      </main>
    </div>
    {showBotForm && <BotForm defaultSymbol={pair} onClose={() => setShowBotForm(false)} saving={savingBot} onCreate={createBot} error={error}/>}
  </div>
}
export default App
