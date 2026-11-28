// Fixed-parameter chronological holdout. Choosing parameters after inspecting the test
// segment would invalidate the out-of-sample interpretation; there is no optimizer here.
record ResearchRequest(
    string? Symbol = "BTCUSDT", string? Interval = "1h",
    int FastPeriod = 9, int SlowPeriod = 21,
    decimal InitialCapital = 10000, decimal FeeRate = 0.001m,
    decimal SlippageBps = 5m, int LookbackCandles = 2000,
    int TrainPercent = 70);

record RiskMetrics(
    double? SharpeRatio, double? SortinoRatio, double? CalmarRatio,
    double? AnnualizedVolatilityPercent, int ReturnObservations);

record ResearchSample(
    BacktestStats Stats, RiskMetrics Risk,
    List<EquityPoint> EquityCurve, List<BacktestTrade> Trades, List<SignalPoint> Signals,
    int CandleCount, long FromTime, long ToTime);

record ResearchAssumptions(
    string Execution, string RiskFreeRate, string MarketHours,
    string Benchmark, string DrawdownFrequency, decimal FeeRate,
    decimal SlippageBps, bool IncludesSpread, bool IncludesFunding);

record ResearchReport(
    string Symbol, string Interval, string Source, string Strategy,
    int FastPeriod, int SlowPeriod, int RequestedCandles, int AvailableClosedCandles,
    int TrainPercent, long TrainEndTime, long TestStartTime,
    ResearchAssumptions Assumptions, ResearchSample Train, ResearchSample Test,
    ResearchSample Full, string[] Warnings);

static class ResearchEngine {
    public static ResearchReport Run(List<Candle> candles, string symbol, string interval, ResearchRequest request) {
        if (candles.Count < 300 || candles.Count < request.SlowPeriod + 150)
            throw new ArgumentException("Histórico insuficiente para separar treino e teste. Tente outro intervalo.");

        // Do not re-optimize the SMA parameters on the holdout data. Test starts with
        // an empty portfolio but carries the historical SMA warm-up from training.
        var split = (int)Math.Floor(candles.Count * request.TrainPercent / 100.0);
        if (split < request.SlowPeriod + 3 || candles.Count - split < 100)
            throw new ArgumentException("A divisão exige ao menos 100 candles de validação e histórico suficiente para as médias.");

        var train = Strategy.Backtest(candles, request.FastPeriod, request.SlowPeriod,
            request.InitialCapital, request.FeeRate, request.SlippageBps, 0, split);
        var test = Strategy.Backtest(candles, request.FastPeriod, request.SlowPeriod,
            request.InitialCapital, request.FeeRate, request.SlippageBps, split, candles.Count);
        var full = Strategy.Backtest(candles, request.FastPeriod, request.SlowPeriod,
            request.InitialCapital, request.FeeRate, request.SlippageBps);

        ResearchSample Sample(BacktestResult data) => new(
            data.Stats, Metrics(data.EquityCurve, data.Stats, interval), data.EquityCurve,
            data.Trades, data.Signals, data.Candles.Count,
            data.Candles[0].Time, data.Candles[^1].Time);

        var warnings = new List<string>();
        if (test.Stats.CompletedTrades < 5) warnings.Add("A validação teve menos de 5 operações fechadas; as métricas podem ser pouco informativas.");
        if (train.Stats.CompletedTrades < 5) warnings.Add("O treinamento teve menos de 5 operações fechadas.");
        if (candles.Count < request.LookbackCandles) warnings.Add("A Binance retornou menos candles fechados do que o solicitado.");
        if ((candles[^1].Time - candles[split].Time) < 30L * 86400)
            warnings.Add("O período de validação tem menos de 30 dias. Razões anualizadas podem oscilar muito.");
        warnings.Add("Os parâmetros são fixos: ajustar médias após observar o teste compromete a independência da validação.");

        return new ResearchReport(symbol, interval, "binance", "sma-crossover-long-only",
            request.FastPeriod, request.SlowPeriod, request.LookbackCandles,
            candles.Count, request.TrainPercent, candles[split - 1].Time, candles[split].Time,
            new ResearchAssumptions("next-candle-open", "0%", "24/7",
                "buy-and-hold bruto, sem taxas", "fechamento de candle", request.FeeRate,
                request.SlippageBps, false, false), Sample(train), Sample(test), Sample(full),
            warnings.ToArray());
    }

    // Crypto is traded continuously: 365 days per year, risk-free benchmark 0%.
    // Ratios include the first execution bar, from initial capital to its close,
    // so fees/slippage paid at the first open are not silently omitted.
    public static RiskMetrics Metrics(IReadOnlyList<EquityPoint> curve, BacktestStats stats, string interval) {
        var periodsPerYear = 365.0 * 86400 / Rules.IntervalSeconds(interval);
        var returns = new List<double>(curve.Count);
        if (curve.Count > 0 && stats.InitialCapital > 0)
            returns.Add((double)(curve[0].Equity / stats.InitialCapital - 1));
        for (var i = 1; i < curve.Count; i++) {
            if (curve[i - 1].Equity > 0)
                returns.Add((double)(curve[i].Equity / curve[i - 1].Equity - 1));
        }
        if (returns.Count < 2) return new(null, null, null, null, returns.Count);

        var mean = returns.Average();
        var variance = returns.Sum(value => Math.Pow(value - mean, 2)) / (returns.Count - 1);
        var deviation = Math.Sqrt(variance);
        var downsideDeviation = Math.Sqrt(returns.Sum(value => Math.Pow(Math.Min(value, 0), 2)) / returns.Count);
        var annualization = Math.Sqrt(periodsPerYear);
        var sharpe = deviation > 1e-12 ? mean / deviation * annualization : (double?)null;
        var sortino = downsideDeviation > 1e-12 ? mean / downsideDeviation * annualization : (double?)null;
        var volatility = deviation * annualization * 100;

        double? calmar = null;
        // Annualize from actual time elapsed (using candle opening timestamps).
        var years = curve.Count > 1
            ? (curve[^1].Time - curve[0].Time + Rules.IntervalSeconds(interval)) / (365.0 * 86400)
            : 0;
        if (stats.MaxDrawdownPercent > 0 && years > 0 && stats.InitialCapital > 0 && curve[^1].Equity > 0) {
            var ratio = (double)(curve[^1].Equity / stats.InitialCapital);
            var annualReturn = Math.Pow(ratio, 1 / years) - 1;
            calmar = annualReturn / ((double)stats.MaxDrawdownPercent / 100);
        }

        static double? Finite(double? x) => x is double n && double.IsFinite(n) ? Math.Round(n, 3) : null;
        return new(Finite(sharpe), Finite(sortino), Finite(calmar), Finite(volatility), returns.Count);
    }
}
