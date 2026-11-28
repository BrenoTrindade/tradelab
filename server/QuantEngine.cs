// Motor de backtests causais. Todas as decisões no candle i só podem utilizar
// informação conhecida após seu fechamento; a ordem ocorre no open de i+1.
// O estudo é long-only Spot, com caixa não alavancado e capital fictício.
using System.Globalization;
using System.Security.Cryptography;
using System.Text;

record QuantConfig(
    string Strategy = "sma",
    int FastPeriod = 9, int SlowPeriod = 21,
    int RsiPeriod = 14, decimal RsiBuy = 30, decimal RsiSell = 70,
    int MeanPeriod = 30, decimal EntryZ = 2m, decimal ExitZ = 0.5m,
    int AtrPeriod = 14, int BreakoutPeriod = 20,
    decimal AtrMultiplier = 2.5m, decimal RiskPercent = 1m,
    decimal AllocationPercent = 100m, bool UseAtrSizing = false,
    decimal InitialCapital = 10000, decimal FeeRate = 0.001m,
    decimal SpreadBps = 5m, decimal SlippageBps = 5m,
    bool VariableSpread = true, decimal SpreadVolatilityFactor = 0.04m
);

record QuantRequest(
    string? Symbol = "BTCUSDT", string? Interval = "4h",
    int LookbackCandles = 1500, int TrainPercent = 70,
    QuantConfig? Config = null);

record QuantComparisonRequest(
    string? Symbol = "BTCUSDT", string? Interval = "4h",
    int LookbackCandles = 1500, int TrainPercent = 70,
    List<QuantConfig>? Configs = null);

record QuantOptimizationRequest(
    string? Symbol = "BTCUSDT", string? Interval = "4h",
    int LookbackCandles = 1500, int TrainPercent = 70,
    QuantConfig? Config = null, string Objective = "sharpe");

record QuantWalkForwardRequest(
    string? Symbol = "BTCUSDT", string? Interval = "4h",
    int LookbackCandles = 2500, int InitialTrainPercent = 50,
    int Folds = 4, QuantConfig? Config = null, string Objective = "sharpe");

record QuantExecution(
    decimal TotalFees, decimal EstimatedSpreadCost,
    decimal EstimatedSlippageCost, int StopExecutions, int CompletedTrades,
    decimal? AverageTradeReturnPercent, decimal AverageSpreadBps);

record QuantSample(
    BacktestStats Stats, RiskMetrics Risk,
    List<EquityPoint> EquityCurve, List<BacktestTrade> Trades, List<SignalPoint> Signals,
    int CandleCount, long FromTime, long ToTime, QuantExecution Execution);

record QuantAssumptions(string Execution, string SignalTiming, string Mode, string MarketHours,
    string RiskFreeRate, string Benchmark, string DrawdownFrequency,
    decimal FeeRate, decimal SpreadBps, decimal SlippageBps,
    bool IncludesOrderBook, bool IncludesLatency, bool IncludesFunding,
    string Sizing, string SpreadModel);

record QuantProvenance(string AlgorithmVersion, string Exchange, string CandleSha256,
    long FirstTime, long LastTime, int ClosedCandles, DateTimeOffset GeneratedAt);

record QuantReport(
    string Symbol, string Interval, string Source, QuantConfig Config,
    int RequestedCandles, int AvailableClosedCandles, int TrainPercent,
    long TrainEndTime, long TestStartTime, QuantAssumptions Assumptions,
    QuantSample Train, QuantSample Test, QuantSample Full, string[] Warnings,
    QuantProvenance Provenance);

record QuantComparisonRow(QuantConfig Config,
    BacktestStats TrainStats, RiskMetrics TrainRisk,
    BacktestStats TestStats, RiskMetrics TestRisk,
    int TrainTrades, int TestTrades);

record QuantComparisonReport(string Symbol, string Interval, int AvailableClosedCandles,
    long TrainEndTime, long TestStartTime, List<QuantComparisonRow> Results,
    string[] Warnings, QuantProvenance Provenance);

record QuantOptimizationCandidate(QuantConfig Config, double? Score,
    BacktestStats TrainStats, RiskMetrics TrainRisk);

record QuantOptimizationReport(string Symbol, string Interval, string Objective,
    int CandidateCount, QuantConfig BestConfig, List<QuantOptimizationCandidate> Candidates,
    QuantReport Research, string[] Warnings);

record QuantWalkForwardFold(int Fold, long TrainStartTime, long TrainEndTime,
    long TestStartTime, long TestEndTime,
    QuantConfig BestConfig, BacktestStats TrainStats, BacktestStats TestStats,
    RiskMetrics TrainRisk, RiskMetrics TestRisk,
    int TestedCandidates, List<EquityPoint> TestEquityCurve);

record QuantWalkForwardSummary(int Folds, int PositiveFolds,
    decimal? CompoundedOutOfSampleReturnPercent,
    decimal? MedianFoldReturnPercent, decimal? WorstFoldReturnPercent,
    decimal? BestFoldReturnPercent,
    int CompletedTrades, string Interpretation);

record QuantWalkForwardReport(string Symbol, string Interval, string Objective,
    int AvailableClosedCandles, string Source,
    QuantWalkForwardSummary Summary, List<QuantWalkForwardFold> Folds,
    string[] Warnings, QuantProvenance Provenance);

static class QuantRules {
    public static readonly (string Id, string Name, string Description)[] Strategies = [
        ("sma", "Cruzamento SMA", "Tendência, cruzamento de médias móveis simples."),
        ("ema", "Cruzamento EMA", "Tendência, cruzamento de médias exponenciais."),
        ("rsi", "RSI de Wilder", "Compra na recuperação de sobrevenda e sai em sobrecompra."),
        ("mean-reversion", "Reversão à média", "Z-score do preço em janela móvel."),
        ("atr-breakout", "Rompimento com ATR", "Rompimento da máxima anterior, stop e tamanho pelo ATR."),
        ("pairs-kalman", "Pares Kalman", "Filtro de Kalman entre dois ativos; exposição comprada apenas no ativo base.")
    ];

    public static void Validate(QuantConfig c) {
        if (!Strategies.Any(s => s.Id == c.Strategy)) throw new ArgumentException("Estratégia inválida.");
        if (c.Strategy == "pairs-kalman") {
            if (c.MeanPeriod is < 20 or > 250) throw new ArgumentException("Janela Kalman deve ser de 20 a 250 candles.");
        } else if (c.Strategy is "sma" or "ema") {
            if (c.FastPeriod < 2 || c.SlowPeriod > 200 || c.SlowPeriod <= c.FastPeriod)
                throw new ArgumentException("Use média rápida ≥2 e menor que a lenta (máximo 200).");
        }
        if (c.RsiPeriod is < 2 or > 100 || c.RsiBuy is < 5 or > 50 ||
            c.RsiSell is < 50 or > 95 || c.RsiBuy >= c.RsiSell)
            throw new ArgumentException("RSI exige período 2-100 e limites consistentes.");
        if (c.MeanPeriod is < 10 or > 250 || c.EntryZ is < 0.5m or > 5 ||
            c.ExitZ is < 0 or >= 2.5m || c.ExitZ >= c.EntryZ)
            throw new ArgumentException("Configure janela 10-250 e 0 ≤ z de saída < z de entrada ≤ 5.");
        if (c.AtrPeriod is < 2 or > 100 || c.BreakoutPeriod is < 5 or > 200 ||
            c.AtrMultiplier is < 0.5m or > 10)
            throw new ArgumentException("ATR, rompimento ou multiplicador fora dos limites.");
        if (c.RiskPercent is <= 0 or > 10 || c.AllocationPercent is <= 0 or > 100)
            throw new ArgumentException("Risco permitido 0-10% e alocação 0-100%.");
        if (c.InitialCapital is < 100 or > 10000000 || c.FeeRate is < 0 or > 0.02m ||
            c.SpreadBps is < 0 or > 200 || c.SlippageBps is < 0 or > 200)
            throw new ArgumentException("Capital, taxa, spread ou slippage fora do limite.");
        if (c.SpreadVolatilityFactor is < 0 or > 1)
            throw new ArgumentException("Fator de spread variável deve ficar entre zero e 1.");
    }

    public static void Request(string? symbol, string? interval, int lookback, int trainPercent) {
        Rules.Symbol(symbol); Rules.Interval(interval);
        if (lookback is < 400 or > 3000)
            throw new ArgumentException("Histórico deve conter entre 400 e 3000 candles.");
        if (trainPercent is < 50 or > 85)
            throw new ArgumentException("A proporção do treino deve ficar entre 50 e 85%.");
    }
}

static class QuantIndicators {
    public static decimal[] Ema(IReadOnlyList<Candle> c, int n) {
        var result = new decimal[c.Count];
        if (c.Count < n) return result;
        decimal seed = 0;
        for (int i = 0; i < n; i++) seed += c[i].Close;
        result[n - 1] = seed / n;
        var alpha = 2m / (n + 1);
        for (int i = n; i < c.Count; i++)
            result[i] = alpha * c[i].Close + (1 - alpha) * result[i - 1];
        return result;
    }

    public static decimal[] Rsi(IReadOnlyList<Candle> c, int n) {
        var result = new decimal[c.Count];
        if (c.Count <= n) return result;
        decimal avgGain = 0, avgLoss = 0;
        for (int i = 1; i <= n; i++) {
            var delta = c[i].Close - c[i - 1].Close;
            avgGain += Math.Max(0, delta);
            avgLoss += Math.Max(0, -delta);
        }
        avgGain /= n; avgLoss /= n;
        static decimal RsiValue(decimal gain, decimal loss) =>
            loss == 0 ? (gain == 0 ? 50 : 100) : 100 - 100 / (1 + gain / loss);
        result[n] = RsiValue(avgGain, avgLoss);
        for (var i = n + 1; i < c.Count; i++) {
            var delta = c[i].Close - c[i - 1].Close;
            avgGain = (avgGain * (n - 1) + Math.Max(0, delta)) / n;
            avgLoss = (avgLoss * (n - 1) + Math.Max(0, -delta)) / n;
            result[i] = RsiValue(avgGain, avgLoss);
        }
        return result;
    }

    public static decimal[] Atr(IReadOnlyList<Candle> c, int n) {
        var result = new decimal[c.Count];
        if (c.Count < n) return result;
        var tr = new decimal[c.Count];
        for (var i = 0; i < c.Count; i++) {
            var priorClose = i > 0 ? c[i - 1].Close : c[i].Close;
            tr[i] = Math.Max(c[i].High - c[i].Low,
                Math.Max(Math.Abs(c[i].High - priorClose), Math.Abs(c[i].Low - priorClose)));
        }
        decimal sum = 0;
        for (var i = 0; i < n; i++) sum += tr[i];
        result[n - 1] = sum / n;
        for (int i = n; i < c.Count; i++)
            result[i] = (result[i - 1] * (n - 1) + tr[i]) / n;
        return result;
    }

    public static double?[] ZScore(IReadOnlyList<Candle> c, int window) {
        var result = new double?[c.Count];
        for (var i = window - 1; i < c.Count; i++) {
            double sum = 0, sumSq = 0;
            for (var j = i - window + 1; j <= i; j++) {
                var v = (double)c[j].Close;
                sum += v; sumSq += v * v;
            }
            var mean = sum / window;
            var variance = (sumSq - sum * sum / window) / (window - 1);
            var sd = Math.Sqrt(Math.Max(0, variance));
            if (sd > 1e-9) result[i] = ((double)c[i].Close - mean) / sd;
        }
        return result;
    }

    public static string?[] Signals(IReadOnlyList<Candle> c, QuantConfig cfg) {
        var signals = new string?[c.Count];
        if (cfg.Strategy is "sma" or "ema") {
            var fast = cfg.Strategy == "sma" ? Strategy.Sma(c, cfg.FastPeriod) : Ema(c, cfg.FastPeriod);
            var slow = cfg.Strategy == "sma" ? Strategy.Sma(c, cfg.SlowPeriod) : Ema(c, cfg.SlowPeriod);
            for (var i = cfg.SlowPeriod; i < c.Count; i++)
                signals[i] = Strategy.Crossing(fast, slow, i);
        } else if (cfg.Strategy == "rsi") {
            var rsi = Rsi(c, cfg.RsiPeriod);
            for (var i = cfg.RsiPeriod + 1; i < c.Count; i++) {
                if (rsi[i - 1] <= cfg.RsiBuy && rsi[i] > cfg.RsiBuy) signals[i] = "buy";
                else if (rsi[i - 1] < cfg.RsiSell && rsi[i] >= cfg.RsiSell) signals[i] = "sell";
            }
        } else if (cfg.Strategy == "mean-reversion") {
            var z = ZScore(c, cfg.MeanPeriod);
            for (var i = cfg.MeanPeriod; i < c.Count; i++) {
                if (!z[i].HasValue || !z[i - 1].HasValue) continue;
                if (z[i - 1] > -(double)cfg.EntryZ && z[i] <= -(double)cfg.EntryZ) signals[i] = "buy";
                else if (z[i - 1] < -(double)cfg.ExitZ && z[i] >= -(double)cfg.ExitZ)
                    signals[i] = "sell";
            }
        } else if (cfg.Strategy == "atr-breakout") {
            var trend = Ema(c, cfg.SlowPeriod);
            for (var i = Math.Max(cfg.BreakoutPeriod + 1, cfg.SlowPeriod); i < c.Count; i++) {
                decimal previousHigh = 0;
                for (var j = i - cfg.BreakoutPeriod; j < i; j++)
                    previousHigh = Math.Max(previousHigh, c[j].High);
                if (c[i].Close > previousHigh && c[i].Close > trend[i]) signals[i] = "buy";
                else if (trend[i] > 0 && c[i].Close < trend[i]) signals[i] = "sell";
            }
        } else if (cfg.Strategy != "pairs-kalman") {
            throw new ArgumentException("Estratégia de sinal desconhecida.");
        }
        return signals;
    }
}

static class QuantSimulator {
    public static QuantSample Run(List<Candle> candles, QuantConfig cfg, string interval,
        string?[] signals, int start = 0, int? endExclusive = null) {
        var end = endExclusive ?? candles.Count;
        if (start < 0 || end > candles.Count || end <= start ||
            signals.Length != candles.Count) throw new ArgumentException("Faixa da simulação inválida.");
        decimal cash = cfg.InitialCapital, quantity = 0, maxDrawdown = 0, peak = cfg.InitialCapital;
        decimal lastEntryCost = 0, stop = 0, totalFees = 0, spreadCosts = 0, slippageCosts = 0;
        decimal sumTradeReturns = 0;
        decimal spreadSamples = 0;
        int completed = 0, won = 0, stopCount = 0, spreadCount = 0;
        var trades = new List<BacktestTrade>();
        var curve = new List<EquityPoint>();
        var signalTrades = new List<SignalPoint>();
        var atr = QuantIndicators.Atr(candles, cfg.AtrPeriod);
        bool useStop = cfg.UseAtrSizing || cfg.Strategy == "atr-breakout";
        decimal feeMultiplier = 1 + cfg.FeeRate;

        decimal ModeledSpread(int index) {
            if (!cfg.VariableSpread || index <= 0) return cfg.SpreadBps;
            var previous = candles[index - 1];
            if (previous.Close <= 0) return cfg.SpreadBps;
            var priorPriorClose = index >= 2 ? candles[index - 2].Close : previous.Close;
            // Volatility proxy from PREVIOUS closed candle, not bid/ask history.
            var tr = Math.Max(previous.High - previous.Low,
                Math.Max(Math.Abs(previous.High - priorPriorClose),
                    Math.Abs(previous.Low - priorPriorClose)));
            return Math.Min(200m,
                cfg.SpreadBps + tr / previous.Close * 10000m * cfg.SpreadVolatilityFactor);
        }

        void Exit(Candle candle, decimal reference, string reason, decimal spread) {
            if (quantity <= 0) return;
            var adverse = (cfg.SlippageBps + spread / 2) / 10000m;
            var price = reference * (1 - adverse);
            var notional = price * quantity;
            var fee = notional * cfg.FeeRate;
            var amount = notional - fee;
            cash += amount;
            totalFees += fee;
            spreadCosts += reference * quantity * spread / 20000m;
            slippageCosts += reference * quantity * cfg.SlippageBps / 10000m;
            spreadSamples += spread; spreadCount++;
            if (lastEntryCost > 0) {
                var percent = (amount / lastEntryCost - 1) * 100;
                sumTradeReturns += percent;
                if (percent > 0) won++;
            }
            completed++;
            if (reason == "stop") stopCount++;
            trades.Add(new(candle.Time, "sell", price, quantity, fee, notional));
            signalTrades.Add(new(candle.Time, "sell", price));
            quantity = 0; lastEntryCost = 0; stop = 0;
        }

        void Enter(Candle candle, decimal priorAtr, decimal spread) {
            if (quantity > 0 || cash <= 0) return;
            var adverse = (cfg.SlippageBps + spread / 2) / 10000m;
            var price = candle.Open * (1 + adverse);
            var budget = cash * cfg.AllocationPercent / 100 / feeMultiplier;
            if (useStop) {
                if (priorAtr <= 0) return;
                var distance = cfg.AtrMultiplier * priorAtr;
                // Include estimated round trip trading friction in risk sizing.
                var unitRisk = distance + price * (cfg.FeeRate * 2 + adverse * 2);
                var maxUnits = cash * cfg.RiskPercent / 100 / unitRisk;
                budget = Math.Min(budget, maxUnits * price);
            }
            if (budget <= 0) return;
            var qty = budget / price;
            var fee = budget * cfg.FeeRate;
            cash -= budget + fee;
            quantity = qty;
            lastEntryCost = budget + fee;
            totalFees += fee;
            spreadCosts += candle.Open * qty * spread / 20000m;
            slippageCosts += candle.Open * qty * cfg.SlippageBps / 10000m;
            spreadSamples += spread; spreadCount++;
            stop = useStop ? price - cfg.AtrMultiplier * priorAtr : 0;
            trades.Add(new(candle.Time, "buy", price, qty, fee, budget));
            signalTrades.Add(new(candle.Time, "buy", price));
        }

        for (var i = start; i < end; i++) {
            var candle = candles[i];
            if (candle.Open <= 0 || candle.High < candle.Low || candle.Close <= 0)
                throw new ArgumentException("O histórico contém OHLC inválido.");
            if (i > 0) {
                var spread = ModeledSpread(i);
                // Stop known before current candle opens: lagged ATR and lagged close.
                if (quantity > 0 && useStop && atr[i - 1] > 0) {
                    var trailing = candles[i - 1].Close - cfg.AtrMultiplier * atr[i - 1];
                    stop = Math.Max(stop, trailing);
                }
                // A gap through stop exits at current open; otherwise the resting
                // intrabar stop is filled at stop price (a model, not a real quote).
                if (quantity > 0 && useStop && stop > 0 && candle.Open <= stop) {
                    Exit(candle, candle.Open, "stop", spread);
                } else if (quantity > 0 && signals[i - 1] == "sell") {
                    Exit(candle, candle.Open, "signal", spread);
                } else if (quantity == 0 && signals[i - 1] == "buy") {
                    Enter(candle, atr[i - 1], spread);
                }
                if (quantity > 0 && useStop && stop > 0 && candle.Low <= stop)
                    Exit(candle, Math.Min(candle.Open, stop), "stop", spread);
            }
            var equity = cash + quantity * candle.Close;
            peak = Math.Max(peak, equity);
            if (peak > 0) maxDrawdown = Math.Max(maxDrawdown, (peak - equity) / peak * 100);
            curve.Add(new(candle.Time, equity));
        }

        var finalEquity = cash + quantity * candles[end - 1].Close;
        var benchmark = (candles[end - 1].Close / candles[start].Open - 1) * 100;
        var stats = new BacktestStats(cfg.InitialCapital, Math.Round(finalEquity, 2),
            Math.Round((finalEquity / cfg.InitialCapital - 1) * 100, 2),
            Math.Round(maxDrawdown, 2),
            completed > 0 ? Math.Round(100m * won / completed, 2) : 0,
            completed, trades.Count, Math.Round(benchmark, 2));
        return new QuantSample(stats, ResearchEngine.Metrics(curve, stats, interval),
            curve, trades, signalTrades, end - start,
            candles[start].Time, candles[end - 1].Time,
            new QuantExecution(Math.Round(totalFees, 4), Math.Round(spreadCosts, 4),
                Math.Round(slippageCosts, 4), stopCount, completed,
                completed > 0 ? Math.Round(sumTradeReturns / completed, 3) : null,
                spreadCount > 0 ? Math.Round(spreadSamples / spreadCount, 3) : cfg.SpreadBps));
    }
}

static class QuantLab {
    public static QuantProvenance Provenance(IReadOnlyList<Candle> candles) {
        if (candles.Count == 0) throw new ArgumentException("Histórico vazio.");
        // Stable audit fingerprint of the original OHLCV inputs, irrespective of
        // local decimal culture or JSON serialization/rounding choices.
        var data = new StringBuilder(candles.Count * 90);
        foreach (var c in candles) {
            data.Append(c.Time.ToString(CultureInfo.InvariantCulture)).Append(',');
            data.Append(c.Open.ToString(CultureInfo.InvariantCulture)).Append(',');
            data.Append(c.High.ToString(CultureInfo.InvariantCulture)).Append(',');
            data.Append(c.Low.ToString(CultureInfo.InvariantCulture)).Append(',');
            data.Append(c.Close.ToString(CultureInfo.InvariantCulture)).Append(',');
            data.Append(c.Volume.ToString(CultureInfo.InvariantCulture)).Append('\n');
        }
        var fingerprint = Convert.ToHexString(
            SHA256.HashData(Encoding.UTF8.GetBytes(data.ToString()))).ToLowerInvariant();
        return new("quant-lab-v1", "binance", fingerprint, candles[0].Time,
            candles[^1].Time, candles.Count, DateTimeOffset.UtcNow);
    }

    public static QuantAssumptions Assumptions(QuantConfig c) => new(
        "next-candle-open; gap stops use current open; intrabar stops modeled at level",
        "closed-candle-only", "spot-long-only-paper", "24/7", "0%",
        "buy-and-hold bruto, sem custos", "fechamento de candle",
        c.FeeRate, c.SpreadBps, c.SlippageBps, false, false, false,
        c.UseAtrSizing || c.Strategy == "atr-breakout"
            ? "ATR com risco por posição e stop; alocação máxima"
            : "Alocação máxima do caixa",
        c.VariableSpread
            ? "Spread sintético = mínimo(200bps, spread base + true range do candle anterior / close anterior × 10.000 × fator). Não é spread bid/ask observado."
            : "Spread fixo sintético informado pelo usuário; não é cotação bid/ask observada.");

    public static QuantReport Run(List<Candle> candles, string symbol, string interval,
        int requestedCandles, int trainPercent, QuantConfig config) {
        QuantRules.Validate(config);
        if (candles.Count < 300)
            throw new ArgumentException("Histórico insuficiente: são necessários ao menos 300 candles fechados.");
        var split = (int)Math.Floor(candles.Count * trainPercent / 100.0);
        if (split < 210 || candles.Count - split < 90)
            throw new ArgumentException("Treino/teste precisam ter no mínimo 210 e 90 candles.");
        var sig = QuantIndicators.Signals(candles, config);
        return WithSignals(candles, symbol, interval, requestedCandles, trainPercent, config, sig);
    }

    public static QuantReport WithSignals(List<Candle> candles, string symbol, string interval,
        int requestedCandles, int trainPercent, QuantConfig config, string?[] signals) {
        var split = (int)Math.Floor(candles.Count * trainPercent / 100.0);
        if (split < 210 || candles.Count - split < 90) throw new ArgumentException("Split insuficiente.");
        var train = QuantSimulator.Run(candles, config, interval, signals, 0, split);
        var test = QuantSimulator.Run(candles, config, interval, signals, split);
        var full = QuantSimulator.Run(candles, config, interval, signals);
        var warnings = new List<string>();
        if (test.Stats.CompletedTrades < 5)
            warnings.Add("A validação contém menos de 5 trades fechados: retorno e Sharpe têm elevada incerteza.");
        if (train.Stats.CompletedTrades < 5)
            warnings.Add("Treinamento com poucas operações: evite tomar decisão usando apenas este resultado.");
        if (candles.Count < requestedCandles)
            warnings.Add("A fonte retornou menos candles fechados do que solicitado.");
        if (candles[^1].Time - candles[split].Time < 30 * 86400)
            warnings.Add("Validação inferior a 30 dias; métricas anualizadas são instáveis.");
        warnings.Add("O histórico não modela livro de ofertas, impacto, latência e financiamento.");
        return new(symbol, interval, "binance", config, requestedCandles, candles.Count,
            trainPercent, candles[split - 1].Time, candles[split].Time,
            Assumptions(config), train, test, full, warnings.ToArray(), Provenance(candles));
    }

    public static QuantComparisonReport Compare(List<Candle> candles, string symbol,
        string interval, int trainPercent, List<QuantConfig> configs) {
        if (configs.Count is < 1 or > 10) throw new ArgumentException("Compare 1 a 10 estratégias.");
        var reports = configs.Select(c => Run(candles, symbol, interval, candles.Count, trainPercent, c)).ToList();
        return new(symbol, interval, candles.Count, reports[0].TrainEndTime, reports[0].TestStartTime,
            reports.Select(r => new QuantComparisonRow(r.Config, r.Train.Stats, r.Train.Risk,
                r.Test.Stats, r.Test.Risk, r.Train.Stats.CompletedTrades, r.Test.Stats.CompletedTrades)).ToList(),
            ["Resultados de validação não autorizam escolher repetidamente o vencedor sem novo teste independente."],
            Provenance(candles));
    }
}
