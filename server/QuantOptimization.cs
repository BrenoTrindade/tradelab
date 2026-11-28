static class QuantOptimization {
    public static void ValidateObjective(string objective) {
        if (objective is not ("return" or "sharpe" or "calmar"))
            throw new ArgumentException("Objetivo permitido: return, sharpe ou calmar.");
    }

    public static List<QuantConfig> CandidateGrid(QuantConfig input) {
        QuantRules.Validate(input);
        var list = new List<QuantConfig> { input };
        switch (input.Strategy) {
            case "sma":
            case "ema":
                foreach (var fast in new[] { 5, 9, 13, 21 })
                    foreach (var slow in new[] { 21, 34, 55, 89 })
                        if (slow > fast) list.Add(input with { FastPeriod = fast, SlowPeriod = slow });
                break;
            case "rsi":
                foreach (var period in new[] { 7, 14, 21 })
                    foreach (var buy in new[] { 20m, 30m, 35m })
                        foreach (var sell in new[] { 65m, 75m })
                            list.Add(input with { RsiPeriod = period, RsiBuy = buy, RsiSell = sell });
                break;
            case "mean-reversion":
                foreach (var period in new[] { 20, 40, 80 })
                    foreach (var entry in new[] { 1.25m, 1.75m, 2.25m })
                        foreach (var exit in new[] { 0m, 0.5m })
                            list.Add(input with { MeanPeriod = period, EntryZ = entry, ExitZ = exit });
                break;
            case "atr-breakout":
                foreach (var period in new[] { 10, 20, 40 })
                    foreach (var slow in new[] { 21, 34, 55 })
                        foreach (var multiplier in new[] { 2m, 3m })
                            list.Add(input with { BreakoutPeriod = period, SlowPeriod = slow,
                                AtrMultiplier = multiplier, UseAtrSizing = true });
                break;
            case "pairs-kalman":
                foreach (var window in new[] { 40, 60, 100 })
                    foreach (var entry in new[] { 1.5m, 2m, 2.5m })
                        list.Add(input with { MeanPeriod = window, EntryZ = entry, ExitZ = 0.5m });
                break;
        }
        // Exact duplicates are removed; the user-provided configuration always appears.
        return list.Distinct().ToList();
    }

    public static double? Score(QuantSample sample, string objective) {
        ValidateObjective(objective);
        // A mathematical score from one profitable open position can make a
        // completely untested strategy look optimal. Require closed trades.
        if (sample.Stats.CompletedTrades < 2) return null;
        return objective switch {
            "return" => (double)sample.Stats.ReturnPercent,
            "sharpe" => sample.Risk.SharpeRatio,
            "calmar" => sample.Risk.CalmarRatio,
            _ => null
        };
    }

    public static (QuantConfig Config, List<QuantOptimizationCandidate> Ranking,
        int CandidatesWithTrades) Pick(List<Candle> trainCandles, string interval,
            QuantConfig config, string objective, int maxCandidates = 30) {
        ValidateObjective(objective);
        var candidates = CandidateGrid(config).Take(maxCandidates).ToList();
        var ranked = new List<QuantOptimizationCandidate>();
        var enoughTrades = 0;
        foreach (var candidate in candidates) {
            var sig = QuantIndicators.Signals(trainCandles, candidate);
            var sample = QuantSimulator.Run(trainCandles, candidate, interval, sig);
            var score = Score(sample, objective);
            if (score.HasValue) enoughTrades++;
            ranked.Add(new(candidate, score, sample.Stats, sample.Risk));
        }
        // No valid result => preserve the original params instead of presenting
        // a pseudo-optimal config selected by unreliable zero-trade metrics.
        var winner = ranked.Where(c => c.Score.HasValue)
            .OrderByDescending(c => c.Score).ThenByDescending(c => c.TrainStats.CompletedTrades)
            .FirstOrDefault()?.Config ?? config;
        return (winner, ranked.OrderByDescending(c => c.Score.HasValue)
            .ThenByDescending(c => c.Score).ToList(), enoughTrades);
    }

    public static QuantOptimizationReport Optimize(List<Candle> candles,
        string symbol, string interval, QuantOptimizationRequest request) {
        QuantRules.Request(symbol, interval, request.LookbackCandles, request.TrainPercent);
        var config = request.Config ?? new QuantConfig();
        QuantRules.Validate(config);
        if (config.Strategy == "pairs-kalman")
            throw new ArgumentException("Pares Kalman utiliza o endpoint /api/research/pairs.");
        var split = (int)Math.Floor(candles.Count * request.TrainPercent / 100.0);
        if (split < 210 || candles.Count - split < 90)
            throw new ArgumentException("Histórico insuficiente para otimização e teste independente.");
        var trainCandles = candles.GetRange(0, split);
        var (best, ranking, sufficient) = Pick(trainCandles, interval, config, request.Objective);
        var report = QuantLab.Run(candles, symbol, interval,
            request.LookbackCandles, request.TrainPercent, best);
        var warnings = new List<string>(report.Warnings) {
            "O período de teste jamais é usado na escolha do melhor parâmetro.",
            "Após observar a validação, não reajuste a estratégia sem uma nova amostra independente."
        };
        if (sufficient == 0)
            warnings.Add("Nenhum candidato teve pelo menos duas operações encerradas; mantidos os parâmetros originais.");
        return new(symbol, interval, request.Objective, ranking.Count, best,
            ranking.Take(12).ToList(), report, warnings.ToArray());
    }

    public static QuantWalkForwardReport WalkForward(List<Candle> candles,
        string symbol, string interval, QuantWalkForwardRequest request) {
        QuantRules.Request(symbol, interval, request.LookbackCandles, request.InitialTrainPercent);
        var config = request.Config ?? new QuantConfig();
        QuantRules.Validate(config);
        ValidateObjective(request.Objective);
        if (config.Strategy == "pairs-kalman")
            throw new ArgumentException("Pares Kalman utiliza o endpoint de pares.");
        if (request.Folds is < 2 or > 8) throw new ArgumentException("Configure entre 2 e 8 folds.");
        if (candles.Count < 500) throw new ArgumentException("Walk-forward requer ao menos 500 candles fechados.");
        var firstTrain = (int)(candles.Count * request.InitialTrainPercent / 100.0);
        var validationCount = candles.Count - firstTrain;
        if (firstTrain < 210 || validationCount / request.Folds < 45)
            throw new ArgumentException("Cada fold precisa de pelo menos 45 candles de validação.");
        var foldSize = validationCount / request.Folds;
        var folds = new List<QuantWalkForwardFold>();
        var combined = new List<EquityPoint>();
        decimal compoundedCapital = config.InitialCapital;
        decimal completedTrades = 0;
        var warnings = new List<string> {
            "Treinamento expansivo: cada fold incorpora somente dados disponíveis antes de sua validação.",
            "Portfólios reiniciados em caixa a cada fold; retorno composto é hipotético, sem custo entre folds.",
            "Selecionar parâmetros após ver os resultados dos folds exige novo teste independente."
        };

        for (int fold = 0; fold < request.Folds; fold++) {
            var trainEnd = firstTrain + fold * foldSize;
            var testEnd = fold == request.Folds - 1
                ? candles.Count : trainEnd + foldSize;
            var prior = candles.GetRange(0, trainEnd);
            var (best, ranking, sufficient) = Pick(prior, interval, config, request.Objective);
            if (sufficient == 0)
                warnings.Add($"Fold {fold + 1}: candidatos com menos de duas operações encerradas.");

            // Crucially, indicators are computed on the prefix ending at the fold's
            // final test candle. Later folds cannot change earlier signals.
            var available = candles.GetRange(0, testEnd);
            var signals = QuantIndicators.Signals(available, best);
            var test = QuantSimulator.Run(available, best, interval, signals, trainEnd, testEnd);
            var trainSig = QuantIndicators.Signals(prior, best);
            var train = QuantSimulator.Run(prior, best, interval, trainSig);
            completedTrades += test.Stats.CompletedTrades;

            // Concatenated OOS equity is normalized by independent starting capital,
            // without inserting any in-sample equity between validation folds.
            foreach (var point in test.EquityCurve)
                combined.Add(new(point.Time, compoundedCapital * point.Equity / config.InitialCapital));
            compoundedCapital *= test.Stats.FinalEquity / config.InitialCapital;

            folds.Add(new(fold + 1, candles[0].Time, prior[^1].Time,
                candles[trainEnd].Time, candles[testEnd - 1].Time, best,
                train.Stats, test.Stats, train.Risk, test.Risk, ranking.Count, test.EquityCurve));
        }
        var returns = folds.Select(f => f.TestStats.ReturnPercent).OrderBy(v => v).ToArray();
        var summary = new QuantWalkForwardSummary(folds.Count, returns.Count(r => r > 0),
            Math.Round((compoundedCapital / config.InitialCapital - 1) * 100, 2),
            returns.Length % 2 == 0
                ? (returns[returns.Length / 2 - 1] + returns[returns.Length / 2]) / 2
                : returns[returns.Length / 2],
            returns[0], returns[^1], (int)completedTrades,
            "Retorno OOS composto hipotético entre folds de carteiras independentes; apenas simulação.");
        return new(symbol, interval, request.Objective, candles.Count, "binance",
            summary, folds, warnings.ToArray(), QuantLab.Provenance(candles));
    }
}
