import { useState } from 'react'
import type { FormEvent } from 'react'
import { Button, Modal } from '@mantine/core'
import { Bot, CircleHelp, Pause, Play, ShieldCheck, X } from 'lucide-react'

import type { BotData, NewBot } from './botTypes'
import { botSetup } from './botTypes'

const money = (n: number, digits = 2) => n.toLocaleString('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits })
const percent = (n: number) => `${n > 0 ? '+' : ''}${money(n)}%`
const nextClose = (bot: BotData) => {
  if (bot.lastProcessedCandle == null) return 'Sincronizando mercado'
  const seconds = ({ '15m': 900, '1h': 3600, '4h': 14400, '1d': 86400 } as Record<string,number>)[bot.interval]
  if (!seconds) return 'Indisponível'
  const timestamp = (bot.lastProcessedCandle + seconds * 2) * 1000
  if (timestamp <= Date.now()) return 'Conferindo fechamento…'
  return new Date(timestamp).toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })
}

export function BotCard({ bot, toggle }: { bot: BotData; toggle: (bot: BotData) => void }) {
  return <section className="bot-card">
    <div className="bot-card-head"><div className="bot-badge"><Bot size={21}/></div><span className={`status-pill ${bot.status === 'running' ? 'running' : ''}`}><span className="status-dot"/>{bot.status === 'running' ? 'Em execução' : 'Pausado'}</span></div>
    <h3>{bot.name}</h3>
    <p>{bot.symbol.replace('USDT', '/USDT')} <span>·</span> {bot.interval} <span>·</span> {botSetup(bot)}</p>
    <div className="bot-numbers"><div><span>Patrimônio fictício</span><strong>$ {money(bot.equity)}</strong></div><div><span>Resultado</span><strong className={bot.pnl >= 0 ? 'green' : 'red'}>{percent(bot.pnlPercent)}</strong></div></div>
    {bot.strategy === 'rsi' && <div className="bot-rsi-display">
      <div className="bot-rsi-title"><span>RSI {bot.rsiPeriod} · último candle fechado</span><strong>{bot.lastRsi == null ? 'Aguardando' : money(bot.lastRsi)}</strong></div>
      <div className="bot-rsi-bar"><span style={{left:`${bot.rsiBuy}%`}}/><span style={{left:`${bot.rsiSell}%`}}/>{bot.lastRsi != null && <i style={{left:`${bot.lastRsi}%`}}/>}</div>
      <small>Compra: cruza acima de {bot.rsiBuy} · Venda: alcança {bot.rsiSell}</small>
    </div>}
    <div className="bot-details">
      <div><span>Alocação por compra</span><b>{bot.allocation}%</b></div>
      <div><span>Caixa disponível</span><b>$ {money(bot.cash)}</b></div>
      {bot.lastPrice > 0 && <div><span>Preço observado</span><b>$ {money(bot.lastPrice)}</b></div>}
      <div><span>Último sinal</span><b>{bot.lastSignal === 'buy' ? 'Compra' : bot.lastSignal === 'sell' ? 'Venda' : bot.lastSignal}</b></div>
      {bot.status === 'running' && <div><span>Próximo candle fechado</span><b>{nextClose(bot)}</b></div>}
      <div><span>Última consulta</span><b>{bot.lastCheckAt ? new Date(bot.lastCheckAt).toLocaleTimeString('pt-BR') : 'Aguardando'}</b></div>
      <div><span>Posição em ativo</span><b>{bot.quantity > 0 ? `${money(bot.quantity,6)} ${bot.symbol.replace('USDT','')}` : 'Nenhuma'}</b></div>
    </div>
    <button className={`bot-control ${bot.status === 'running' ? 'pause' : 'play'}`} onClick={() => toggle(bot)}>{bot.status === 'running' ? <Pause size={16}/> : <Play size={16}/>} {bot.status === 'running' ? 'Pausar bot' : 'Iniciar bot'}</button>
  </section>
}

export function BotForm({ onClose, onCreate, saving, defaultSymbol = 'BTCUSDT', error = '' }: {
  onClose: () => void; onCreate: (payload: NewBot) => Promise<void>; saving: boolean; defaultSymbol?: string; error?: string
}) {
  const [strategy, setStrategy] = useState<'rsi' | 'sma'>('rsi')
  const [name, setName] = useState('RSI 14/30/70 · Bitcoin')
  const [symbol, setSymbol] = useState(defaultSymbol)
  const [interval, setInterval] = useState('4h')
  const [fastPeriod, setFastPeriod] = useState(9)
  const [slowPeriod, setSlowPeriod] = useState(21)
  const [rsiPeriod, setRsiPeriod] = useState(14)
  const [rsiBuy, setRsiBuy] = useState(30)
  const [rsiSell, setRsiSell] = useState(70)
  const [startingCapital, setStartingCapital] = useState(10000)
  const [allocation, setAllocation] = useState(100)
  const [validationError, setValidationError] = useState('')
  const submit = (event: FormEvent) => {
    event.preventDefault()
    if (strategy === 'sma' && fastPeriod >= slowPeriod) {
      setValidationError('A média rápida precisa ser menor que a média lenta.')
      return
    }
    if (strategy === 'rsi' && rsiBuy >= rsiSell) {
      setValidationError('O nível de compra deve ser menor que o de venda.')
      return
    }
    setValidationError('')
    void onCreate({ name, symbol, interval, strategy, fastPeriod, slowPeriod, rsiPeriod, rsiBuy, rsiSell, startingCapital, allocation })
  }
  return <Modal opened onClose={onClose} centered size="lg" padding={0} withCloseButton={false} title={null} closeOnClickOutside={!saving} closeOnEscape={!saving} overlayProps={{ backgroundOpacity: 0.54, blur: 3 }}>
    <form className="modal" onSubmit={submit}>
      <div className="modal-head"><div><div className="panel-overline">SIMULAÇÃO AUTOMATIZADA</div><h2>Crie seu bot</h2><p>Escolha uma regra, ajuste os parâmetros e acompanhe os sinais.</p></div><button type="button" className="icon-btn" onClick={onClose} aria-label="Fechar"><X size={19}/></button></div>
      <div className="modal-body">
        <div className="paper-warning"><ShieldCheck size={18}/> Sem chaves de corretora nem ordens reais.</div>
        {error && <div role="alert" className="error-banner"><CircleHelp size={17}/>{error}</div>}
        {validationError && <div role="alert" className="error-banner"><CircleHelp size={17}/>{validationError}</div>}
        <label>Nome do bot<input required maxLength={60} value={name} onChange={e => setName(e.target.value)}/></label>
        <label>Estratégia<select value={strategy} onChange={e => { const v = e.target.value as 'rsi' | 'sma'; setStrategy(v); setName(v === 'rsi' ? 'RSI 14/30/70 · Bitcoin' : 'SMA 9/21 · Bitcoin') }}><option value="rsi">RSI · Recuperação de sobrevenda</option><option value="sma">SMA · Cruzamento de médias</option></select></label>
        <div className="field-grid"><label>Par de negociação<select value={symbol} onChange={e => setSymbol(e.target.value)}><option value="BTCUSDT">BTC/USDT</option><option value="ETHUSDT">ETH/USDT</option><option value="SOLUSDT">SOL/USDT</option></select></label><label>Intervalo<select value={interval} onChange={e => setInterval(e.target.value)}><option value="15m">15m</option><option value="1h">1h</option><option value="4h">4h</option><option value="1d">1D</option></select></label></div>
        {strategy === 'rsi' ? <><label>Período RSI<input type="number" min={2} max={100} value={rsiPeriod} onChange={e => setRsiPeriod(Number(e.target.value))}/></label><div className="field-grid"><label>Compra ao superar<input type="number" min={5} max={50} value={rsiBuy} onChange={e => setRsiBuy(Number(e.target.value))}/></label><label>Venda ao alcançar<input type="number" min={50} max={95} value={rsiSell} onChange={e => setRsiSell(Number(e.target.value))}/></label></div></> : <div className="field-grid"><label>SMA rápida<input type="number" min={2} max={199} value={fastPeriod} onChange={e => setFastPeriod(Number(e.target.value))}/></label><label>SMA lenta<input type="number" min={3} max={200} value={slowPeriod} onChange={e => setSlowPeriod(Number(e.target.value))}/></label></div>}
        <div className="field-grid"><label>Capital fictício (USDT)<input type="number" min={100} max={10000000} value={startingCapital} onChange={e => setStartingCapital(Number(e.target.value))}/></label><label>Alocação por compra (%)<input type="number" min={1} max={100} value={allocation} onChange={e => setAllocation(Number(e.target.value))}/></label></div>
        <div className="help-text"><CircleHelp size={15}/> Depois de iniciar, o bot espera um novo sinal confirmado no fechamento de um candle. Ele só funciona enquanto o servidor estiver ligado.</div>
      </div>
      <div className="modal-actions"><Button type="button" color="gray" variant="default" onClick={onClose} disabled={saving}>Cancelar</Button><Button type="submit" loading={saving} color="teal">Criar bot de simulação</Button></div>
    </form>
  </Modal>
}
