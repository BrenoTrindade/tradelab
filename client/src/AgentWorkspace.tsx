import { useEffect, useRef, useState } from 'react'
import { Alert, Badge, Button, Group, Paper, Progress, Skeleton, Text, ThemeIcon } from '@mantine/core'
import { ArrowRight, ChartNoAxesCombined, CircleAlert, Database, Info, ListChecks, Play, Search, ShieldAlert, ShieldCheck } from 'lucide-react'
import './AgentWorkspace.css'

type Strategy = 'sma' | 'ema' | 'rsi' | 'mean-reversion' | 'atr-breakout'
type Consistency = 'stable' | 'unstable' | 'insufficient'

type StrategyConfig = {
  strategy: Strategy
  fastPeriod: number
  slowPeriod: number
  rsiPeriod: number
  rsiBuy: number
  rsiSell: number
  meanPeriod: number
  entryZ: number
  exitZ: number
  breakoutPeriod: number
  atrMultiplier: number
}

type Candidate = {
  trainRank: number
  config: StrategyConfig
  trainScore: number | null
  trainStats: { returnPercent: number; completedTrades: number }
  positiveFolds: number
  evaluatedFolds: number
  oosCompletedTrades: number
  compoundedOosReturnPercent: number
  worstFoldReturnPercent: number
  maxOosDrawdownPercent: number
  consistency: Consistency
}

type BatchReport = {
  symbol: string
  interval: string
  objective: string
  availableClosedCandles: number
  trainPercent: number
  evaluatedCandidates: number
  trainEligibleCandidates: number
  stableCandidates: number
  folds: number
  trainEndTime: number
  oosStartTime: number
  results: Candidate[]
  warnings: string[]
  provenance: {
    exchange: string
    candleSha256: string
    firstTime: number
    lastTime: number
    generatedAt: string
  }
}

// Uma requisição por execução. Os três agentes somente interpretam a mesma resposta.
const RESEARCH_REQUEST = {
  symbol: 'BTCUSDT',
  interval: '4h',
  lookbackCandles: 2400,
  trainPercent: 60,
  folds: 4,
  maxCandidates: 90,
  objective: 'sharpe',
  config: {
    strategy: 'rsi',
    initialCapital: 10000,
    feeRate: 0.001,
    spreadBps: 5,
    slippageBps: 5,
    variableSpread: true,
    spreadVolatilityFactor: 0.04,
    allocationPercent: 100,
  },
} as const

const numberFormat = new Intl.NumberFormat('pt-BR', { maximumFractionDigits: 2, minimumFractionDigits: 2 })

function value(n: number | null | undefined): string {
  return typeof n === 'number' && Number.isFinite(n) ? numberFormat.format(n) : '—'
}

function percentage(n: number | null | undefined): string {
  return typeof n === 'number' && Number.isFinite(n)
    ? `${n > 0 ? '+' : ''}${value(n)}%`
    : '—'
}

function date(timestamp: number): string {
  const parsed = new Date(timestamp * 1000)
  return Number.isFinite(parsed.getTime())
    ? parsed.toLocaleDateString('pt-BR', { day: '2-digit', month: 'short', year: 'numeric' })
    : '—'
}

function strategyName(config: StrategyConfig): string {
  switch (config.strategy) {
    case 'sma': return `SMA ${config.fastPeriod}/${config.slowPeriod}`
    case 'ema': return `EMA ${config.fastPeriod}/${config.slowPeriod}`
    case 'rsi': return `RSI ${config.rsiPeriod} (${config.rsiBuy}/${config.rsiSell})`
    case 'mean-reversion': return `Reversão ${config.meanPeriod} (Z ${config.entryZ}/${config.exitZ})`
    case 'atr-breakout': return `ATR ${config.breakoutPeriod} (${config.atrMultiplier}×)`
    default: return 'Estratégia desconhecida'
  }
}

function consistencyName(status: Consistency): string {
  switch (status) {
    case 'stable': return 'consistência indicativa'
    case 'unstable': return 'instabilidade'
    case 'insufficient': return 'dados insuficientes'
  }
}

function isReport(input: unknown): input is BatchReport {
  if (!input || typeof input !== 'object') return false
  const report = input as Partial<BatchReport>
  return typeof report.symbol === 'string'
    && typeof report.interval === 'string'
    && typeof report.evaluatedCandidates === 'number'
    && typeof report.trainEligibleCandidates === 'number'
    && typeof report.stableCandidates === 'number'
    && typeof report.folds === 'number'
    && Array.isArray(report.results)
    && Array.isArray(report.warnings)
    && report.results.every(row => row && typeof row.trainRank === 'number'
      && typeof row.trainStats?.completedTrades === 'number'
      && typeof row.config?.strategy === 'string'
      && typeof row.consistency === 'string')
    && typeof report.provenance?.candleSha256 === 'string'
}

async function responseError(response: Response): Promise<string> {
  const body: unknown = await response.json().catch(() => null)
  if (body && typeof body === 'object') {
    const payload = body as { error?: unknown; title?: unknown; detail?: unknown }
    for (const candidate of [payload.error, payload.detail, payload.title]) {
      if (typeof candidate === 'string' && candidate.trim()) return candidate
    }
  }
  return `O servidor respondeu com erro HTTP ${response.status}.`
}

function Evidence({ label, content }: { label: string; content: string | number }) {
  return <div className="aw-evidence-row"><span>{label}</span><strong>{content}</strong></div>
}

function AgentHeading({ icon: Icon, id, title, subtitle, tone }: {
  icon: typeof Search
  id: string
  title: string
  subtitle: string
  tone: 'teal' | 'blue' | 'amber'
}) {
  return <div className="aw-agent-heading">
    <ThemeIcon size={43} radius="md" variant="light" className={`aw-agent-icon aw-agent-icon--${tone}`}>
      <Icon size={21} strokeWidth={1.8} />
    </ThemeIcon>
    <div className="aw-heading-copy"><span className="aw-agent-id">AGENTE {id}</span><h3>{title}</h3><p>{subtitle}</p></div>
  </div>
}

function Pending({ loading, copy }: { loading: boolean; copy: string }) {
  if (loading) return <div className="aw-pending" role="status">
    <Skeleton width="46%" height={32} radius="sm" />
    <Skeleton width="95%" height={12} radius="sm" mt="md" />
    <Skeleton width="77%" height={12} radius="sm" mt="xs" />
    <Skeleton width="100%" height={58} radius="md" mt="xl" />
    <Text size="xs" c="dimmed">Interpretando a resposta do mesmo lote...</Text>
  </div>
  return <div className="aw-awaiting"><div className="aw-awaiting-mark"><ArrowRight size={20}/></div><p>{copy}</p></div>
}

export default function AgentWorkspace() {
  const [report, setReport] = useState<BatchReport | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const activeRequest = useRef<AbortController | null>(null)

  useEffect(() => () => { activeRequest.current?.abort() }, [])

  async function runResearch() {
    if (activeRequest.current) return
    const controller = new AbortController()
    activeRequest.current = controller
    setBusy(true)
    setError('')
    setReport(null)
    try {
      const response = await fetch('/api/research/batch', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(RESEARCH_REQUEST),
        signal: controller.signal,
      })
      if (!response.ok) throw new Error(await responseError(response))
      const data: unknown = await response.json()
      if (!isReport(data)) throw new Error('A API retornou um relatório incompleto ou inesperado.')
      if (!controller.signal.aborted) setReport(data)
    } catch (cause) {
      if (!controller.signal.aborted) {
        setError(cause instanceof TypeError
          ? 'Não foi possível conectar à API. Verifique se o servidor .NET está disponível na porta 5080.'
          : cause instanceof Error
            ? cause.message
            : 'Não foi possível realizar a pesquisa. Verifique se a API está disponível.')
      }
    } finally {
      if (activeRequest.current === controller) activeRequest.current = null
      if (!controller.signal.aborted) setBusy(false)
    }
  }

  // A posição é a calculada no treino pela API. OOS nunca determina qual linha aparece aqui.
  const topTrained = report?.results.find(candidate => candidate.trainRank === 1)
  const topEligible = topTrained && topTrained.trainScore != null && topTrained.trainStats.completedTrades >= 4
  const tested = report?.evaluatedCandidates ?? 0
  const eligible = report?.trainEligibleCandidates ?? 0
  const stability = report?.stableCandidates ?? 0
  const unstable = report?.results.filter(candidate => candidate.consistency === 'unstable').length ?? 0
  const insufficient = report?.results.filter(candidate => candidate.consistency === 'insufficient').length ?? 0
  const barTotal = tested || 1
  const eligibleShare = tested ? Math.min(100, (eligible / tested) * 100) : 0
  const highDrawdown = topTrained != null && topTrained.maxOosDrawdownPercent >= 20

  return <section className="agent-workspace" aria-label="Agentes de pesquisa">
    <Paper className="aw-hero" radius="lg" withBorder>
      <div className="aw-hero-main">
        <div className="aw-eyebrow"><span className="aw-pulse" /> PESQUISA ASSISTIDA POR REGRAS</div>
        <h2>Três agentes. <span>Uma pesquisa verificável.</span></h2>
        <p>Explorador, Validador e Risco leem o mesmo estudo histórico de BTC/USDT. Cada conclusão mostra os números que a sustentam.</p>
        <Group gap="sm" wrap="wrap" className="aw-request-tags">
          <Badge variant="light" color="gray">BTC / USDT · 4h</Badge>
          <Badge variant="light" color="gray">2.400 candles solicitados</Badge>
          <Badge variant="light" color="gray">60% treino · 4 janelas OOS</Badge>
          <Badge variant="light" color="gray">Até 90 configurações · Sharpe</Badge>
        </Group>
      </div>
      <div className="aw-hero-action">
        <div className="aw-hero-illustration" aria-hidden="true"><div className="aw-orbit aw-orbit--a"/><div className="aw-orbit aw-orbit--b"/><ChartNoAxesCombined size={35} strokeWidth={1.5}/></div>
        <Button onClick={() => void runResearch()} disabled={busy} loading={busy} loaderProps={{ size: 'xs' }} size="md" radius="md" color="teal" leftSection={!busy && <Play size={16} fill="currentColor"/>} fullWidth>
          {busy ? 'Pesquisando histórico...' : report ? 'Executar novamente' : 'Iniciar pesquisa'}
        </Button>
        <span className="aw-single-call">1 consulta ao motor · 3 interpretações locais</span>
      </div>
    </Paper>

    <Alert className="aw-disclosure" variant="light" color="cyan" radius="md" icon={<Info size={18}/>} title="Como funcionam estes agentes">
      São <strong>análises determinísticas, baseadas em regras</strong>. Não são IAs ou LLMs conversando. A tela apenas consulta estatísticas de backtests históricos; <strong>não cria nem envia ordens reais ou paper, não inicia bots e não salva estratégias</strong>.
    </Alert>

    {error && <Alert variant="light" color="red" radius="md" icon={<CircleAlert size={18}/>} title="Não foi possível concluir o estudo" role="alert">
      {error} <span className="aw-error-tip">Use “Iniciar pesquisa” para tentar novamente. Se a API estiver offline, inicie o servidor .NET.</span>
    </Alert>}

    <div className="aw-heading-line"><div><span className="aw-section-caption">PAINEL DOS AGENTES</span><h2>Leituras do mesmo lote</h2></div><Badge color={busy ? 'yellow' : report ? 'teal' : 'gray'} variant="light" radius="sm">{busy ? 'Análise em andamento' : report ? 'Relatório disponível' : 'Aguardando execução'}</Badge></div>

    <div className="aw-agent-grid">
      <Paper className="aw-agent-card aw-agent-card--teal" withBorder radius="lg" component="article">
        <AgentHeading icon={Search} id="01" title="Explorador" subtitle="O que se destacou no treino" tone="teal" />
        {!report ? <Pending loading={busy} copy="Vou contar as configurações avaliadas, quantas passaram no treino e quem ficou em primeiro no ranking de treino." /> : <>
          <Badge color="teal" variant="light" size="sm">Somente dados de treino</Badge>
          <div className="aw-hero-metric"><strong>{eligible}<span> / {tested}</span></strong><p>configurações aptas no treinamento</p></div>
          <Progress value={eligibleShare} color="teal" radius="xl" size="sm" aria-label={`${eligible} de ${tested} configurações aptas no treino`} />
          <div className="aw-analysis-text">{topEligible
            ? <>Pelo <strong>Sharpe do treino</strong>, a configuração em 1º lugar foi <strong>{strategyName(topTrained.config)}</strong>, com nota {value(topTrained.trainScore)} e retorno de {percentage(topTrained.trainStats.returnPercent)} no treino.</>
            : <>Nenhuma configuração apresentou evidência suficiente para apontar uma primeira colocada apta no treino (mínimo de 4 operações encerradas e nota válida).</>}
          </div>
          <div className="aw-evidence" aria-label="Evidências do Explorador">
            <Evidence label="Configurações avaliadas" content={tested}/>
            <Evidence label="Aptas no treino (≥4 trades)" content={eligible}/>
            {topEligible && <Evidence label="Trades da primeira no treino" content={topTrained.trainStats.completedTrades}/>}
          </div>
          <p className="aw-method"><ListChecks size={14}/> O ranking foi calculado e congelado antes de examinar as janelas OOS. A primeira colocada não é uma recomendação.</p>
        </>}
      </Paper>

      <Paper className="aw-agent-card aw-agent-card--blue" withBorder radius="lg" component="article">
        <AgentHeading icon={ListChecks} id="02" title="Validador" subtitle="O que aconteceu fora do treino" tone="blue" />
        {!report ? <Pending loading={busy} copy="Vou separar consistência indicativa, instabilidade e falta de dados nas quatro janelas fora da amostra (OOS)." /> : <>
          <Badge color="blue" variant="light" size="sm">Triagem fora da amostra</Badge>
          <div className="aw-hero-metric"><strong>{stability}<span> / {tested}</span></strong><p>com consistência indicativa OOS</p></div>
          <div className="aw-segments" role="img" aria-label={`${stability} com consistência indicativa, ${unstable} instáveis e ${insufficient} com dados insuficientes`}>
            <span className="aw-segment--stable" style={{ width: `${stability / barTotal * 100}%` }}/>
            <span className="aw-segment--unstable" style={{ width: `${unstable / barTotal * 100}%` }}/>
            <span className="aw-segment--insufficient" style={{ width: `${insufficient / barTotal * 100}%` }}/>
          </div>
          <div className="aw-legend"><span><i className="aw-dot--stable"/>Indicativa {stability}</span><span><i className="aw-dot--unstable"/>Instável {unstable}</span><span><i className="aw-dot--insufficient"/>Insuficiente {insufficient}</span></div>
          <div className="aw-analysis-text">{topTrained
            ? <>A configuração <strong>#1 no treino</strong> teve <strong>{topTrained.positiveFolds} de {topTrained.evaluatedFolds}</strong> janelas positivas e recebeu a classificação <strong>{consistencyName(topTrained.consistency)}</strong>. Isso descreve apenas a amostra analisada.</>
            : <>Não há primeira colocada do treino disponível para conferir as janelas posteriores.</>}
          </div>
          <div className="aw-evidence" aria-label="Evidências do Validador">
            <Evidence label="Janelas independentes" content={report.folds}/>
            <Evidence label="Configurações instáveis" content={unstable}/>
            <Evidence label="Com dados insuficientes" content={insufficient}/>
          </div>
          <p className="aw-method"><ListChecks size={14}/> “Consistência” é um filtro heurístico: exige trades suficientes, ≥75% das janelas positivas, composto positivo, pior janela ≥−8%, drawdown ≤25% e Sharpe mediano positivo.</p>
        </>}
      </Paper>

      <Paper className="aw-agent-card aw-agent-card--amber" withBorder radius="lg" component="article">
        <AgentHeading icon={ShieldAlert} id="03" title="Risco" subtitle="Limites e pontos de atenção" tone="amber" />
        {!report ? <Pending loading={busy} copy="Vou conferir perdas históricas, drawdown, quantidade de trades e o que os custos simplificados deixam de fora." /> : <>
          <Badge color="orange" variant="light" size="sm">Diagnóstico histórico</Badge>
          {topTrained ? <>
            <div className="aw-hero-metric"><strong>{topTrained.oosCompletedTrades === 0 ? '—' : value(topTrained.maxOosDrawdownPercent)}{topTrained.oosCompletedTrades > 0 && <span>%</span>}</strong><p>maior drawdown OOS da #1 no treino{topTrained.oosCompletedTrades === 0 ? ' · sem trades fechados' : ''}</p></div>
            <div className="aw-risk-callout">
              <ShieldAlert size={18}/>
              <div>{topTrained.oosCompletedTrades < 5
                ? `A primeira do treino teve só ${topTrained.oosCompletedTrades} operações fechadas OOS: a amostra é pequena para avaliar risco.`
                : highDrawdown
                  ? 'O recuo observado na primeira do treino merece atenção; não representa um limite para perdas futuras.'
                  : 'O drawdown observado é histórico; perdas futuras podem ser maiores.'}</div>
            </div>
            <div className="aw-evidence" aria-label="Evidências do agente de Risco">
              <Evidence label="Pior janela da #1 no treino" content={percentage(topTrained.worstFoldReturnPercent)}/>
              <Evidence label="Trades fechados OOS da #1" content={topTrained.oosCompletedTrades}/>
              <Evidence label="Retorno OOS composto hipotético" content={percentage(topTrained.compoundedOosReturnPercent)}/>
            </div>
          </> : <div className="aw-analysis-text">Sem candidato classificado no treino, não há métricas individuais suficientes para emitir um diagnóstico de drawdown.</div>}
          <div className="aw-analysis-text aw-risk-context">{stability === 0
            ? 'Nenhuma configuração passou pela triagem de consistência deste lote.'
            : `${stability} configuração(ões) passaram pela triagem indicativa. Isso ainda não comprova retorno futuro.`}
          </div>
          <p className="aw-method"><ShieldCheck size={14}/> Taxa de 0,1% por ordem, spread de 5 bps e slippage de 5 bps são hipóteses. O modelo não reproduz livro de ofertas, latência nem impacto das ordens.</p>
        </>}
      </Paper>
    </div>

    <Paper className="aw-audit" withBorder radius="lg">
      <div className="aw-audit-head"><div className="aw-audit-icon"><Database size={19}/></div><div><h3>Como verificar este resultado</h3><p>Fonte e parâmetros utilizados pela mesma chamada ao motor quantitativo.</p></div></div>
      <div className="aw-audit-list">
        <div><span>Origem</span><strong>{report ? `${report.provenance.exchange || 'Binance'} · ${report.symbol} · ${report.interval}` : 'Binance · BTCUSDT · 4h'}</strong></div>
        <div><span>Amostra</span><strong>{report ? `${report.availableClosedCandles} candles fechados · treino até ${date(report.trainEndTime)}` : '2.400 candles solicitados · 60% treino'}</strong></div>
        <div><span>Separação temporal</span><strong>{report ? `OOS desde ${date(report.oosStartTime)} · ${report.folds} janelas` : '4 janelas OOS independentes'}</strong></div>
        <div><span>Custos no teste</span><strong>Taxa 0,1% · spread 5 bps variável · slippage 5 bps</strong></div>
      </div>
      {report && <div className="aw-fingerprint"><span>SHA-256 dos candles</span><code>{report.provenance.candleSha256}</code></div>}
      <Text size="xs" className="aw-audit-note"><Info size={14}/> Cada janela OOS começa com capital hipotético independente; selecionar uma configuração depois de ler estes resultados exige outra amostra futura intocada.</Text>
    </Paper>

    {report && report.warnings.length > 0 && <Alert className="aw-warnings" radius="md" variant="light" color="orange" icon={<CircleAlert size={18}/>} title="Limitações informadas pelo motor">
      <ul>{report.warnings.map((warning, index) => <li key={`${index}-${warning}`}>{warning}</li>)}</ul>
    </Alert>}
  </section>
}
