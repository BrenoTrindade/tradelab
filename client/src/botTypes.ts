export type BotData = {
  id: string; name: string; symbol: string; interval: string; strategy: 'sma' | 'rsi';
  fastPeriod: number; slowPeriod: number; rsiPeriod: number; rsiBuy: number; rsiSell: number;
  lastRsi: number | null; lastProcessedCandle: number | null; lastCheckAt: string | null;
  allocation: number; startingCapital: number; status: string; cash: number; quantity: number;
  lastPrice: number; equity: number; pnl: number; pnlPercent: number; lastSignal: string; createdAt: string;
}
export type NewBot = {
  name: string; symbol: string; interval: string; strategy: 'sma' | 'rsi'; fastPeriod: number; slowPeriod: number;
  rsiPeriod: number; rsiBuy: number; rsiSell: number; allocation: number; startingCapital: number;
}

export const botSetup = (bot: BotData) => bot.strategy === 'rsi' ? `RSI ${bot.rsiPeriod} · ${bot.rsiBuy}/${bot.rsiSell}` : `SMA ${bot.fastPeriod}/${bot.slowPeriod}`
