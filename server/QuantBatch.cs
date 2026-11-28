// Pesquisa em lote de parâmetros em candles fechados.
// A classificação é congelada no TREINO; as janelas OOS não entram na ordenação.
// Ao visualizar os resultados OOS de muitos candidatos, elas deixam de ser
// uma amostra independente para futuras decisões humanas de seleção.
record QuantBatchRequest(
    string? Symbol = "BTCUSDT", string? Interval = "4h",
    int LookbackCandles = 2400, int TrainPercent = 60,
    int Folds = 4, int MaxCandidates = 90,
    string Objective = "sharpe", QuantConfig? Config = null);

record QuantBatchFold(
    int Index, long FromTime, long ToTime,
    decimal ReturnPercent, decimal MaxDrawdownPercent,
    double? SharpeRatio, int CompletedTrades);

record QuantBatchRow(
    int TrainRank, QuantConfig Config, double? TrainScore,
    BacktestStats TrainStats, RiskMetrics TrainRisk,
    int PositiveFolds, int TradedFolds, int EvaluatedFolds,
    int OosCompletedTrades, decimal CompoundedOosReturnPercent,
    decimal WorstFoldReturnPercent, decimal MedianFoldReturnPercent,
    decimal MaxOosDrawdownPercent, double? MedianOosSharpe,
    string Consistency, List<QuantBatchFold> Folds);

record QuantBatchReport(
    string Symbol, string Interval, string Objective,
    int RequestedCandles, int AvailableClosedCandles,
    int TrainPercent, int TrainCandidateCount,
    int EvaluatedCandidates, int TrainEligibleCandidates,
    int StableCandidates, int Folds,
    long TrainEndTime, long OosStartTime,
    List<QuantBatchRow> Results,
    string[] Warnings, QuantProvenance Provenance);

static class QuantBatch {
    static readonly string[] Families = ["sma", "ema", "rsi", "mean-reversion", "atr-breakout"];

    public static void Validate(QuantBatchRequest request) {
        QuantRules.Request(Rules.Symbol(request.Symbol), Rules.Interval(request.Interval),
            request.LookbackCandles, request.TrainPercent);
        QuantOptimization.ValidateObjective(request.Objective);
        if (request.LookbackCandles < 1200)
            throw new ArgumentException("Pesquisa em lote exige ao menos 1.200 candles fechados.");
        if (request.TrainPercent is < 55 or > 70)
            throw new ArgumentException("O treino em lote deve ficar entre 55% e 70%.");
        if (request.Folds is < 3 or > 4)
            throw new ArgumentException("Escolha 3 ou 4 janelas de validação.");
        if (request.MaxCandidates is < 20 or > 100)
            throw new ArgumentException("O lote aceita de 20 a 100 configurações.");
        var cfg = request.Config ?? new QuantConfig();
        QuantRules.Validate(cfg);
        if (cfg.Strategy == "pairs-kalman")
            throw new ArgumentException("Esta pesquisa avalia apenas estratégias de um ativo.");
    }

    public static List<QuantConfig> CandidateGrid(QuantConfig template) {
        QuantRules.Validate(template);
        return Families.SelectMany(family => {
            var baseline = template with {
                Strategy = family, UseAtrSizing = family == "atr-breakout"
            };
            return QuantOptimization.CandidateGrid(baseline);
        }).Distinct().ToList();
    }

    static decimal Median(decimal[] ordered) {
        if (ordered.Length == 0) return 0m;
        return ordered.Length % 2 == 0
            ? (ordered[ordered.Length / 2 - 1] + ordered[ordered.Length / 2]) / 2
            : ordered[ordered.Length / 2];
    }

    static double? MedianNullable(IEnumerable<double?> values) {
        var items = values.Where(value => value.HasValue && double.IsFinite(value.Value))
            .Select(value => value!.Value).OrderBy(value => value).ToArray();
        if (items.Length == 0) return null;
        return items.Length % 2 == 0
            ? (items[items.Length / 2 - 1] + items[items.Length / 2]) / 2
            : items[items.Length / 2];
    }

    public static QuantBatchReport Run(
        List<Candle> candles, string symbol, string interval, QuantBatchRequest request) {
        Validate(request);
        var closed = MarketService.ClosedCandles(candles, interval);
        if (closed.Count < 1200)
            throw new ArgumentException("Histórico disponível insuficiente: mínimo 1.200 candles fechados.");
        var split = (int)Math.Floor(closed.Count * request.TrainPercent / 100.0);
        var remaining = closed.Count - split;
        if (split < 600 || remaining / request.Folds < 90)
            throw new ArgumentException("Dados insuficientes para manter pelo menos 90 candles por janela fora da amostra.");

        // Configurações geradas em ordem estável; nenhuma informação OOS participa
        // de sua geração ou da classificação por desempenho de treinamento.
        var configs = CandidateGrid(request.Config ?? new QuantConfig())
            .Take(request.MaxCandidates).ToList();
        var trainCandles = closed.GetRange(0, split);
        var scored = configs.Select(config => {
            var signals = QuantIndicators.Signals(trainCandles, config);
            var train = QuantSimulator.Run(trainCandles, config, interval, signals);
            var score = QuantOptimization.Score(train, request.Objective);
            // Duas operações é pouco para uma comparação massiva.
            if (train.Stats.CompletedTrades < 4) score = null;
            return (Config: config, Train: train, Score: score);
        }).OrderByDescending(row => row.Score.HasValue)
          .ThenByDescending(row => row.Score)
          .ThenByDescending(row => row.Train.Stats.CompletedTrades)
          .ToList();

        var output = new List<QuantBatchRow>(scored.Count);
        for (int rank = 0; rank < scored.Count; rank++) {
            var current = scored[rank];
            // Somente após congelar os ranks pelo treino calculamos resultados OOS.
            // Cálculo de sinais em série completa é causal (sem uso de futuros).
            var signals = QuantIndicators.Signals(closed, current.Config);
            var foldSize = remaining / request.Folds;
            var folds = new List<QuantBatchFold>();
            decimal compounded = 1m;
            int positive = 0, traded = 0, completedTrades = 0;
            decimal maxDrawdown = 0;
            for (int k = 0; k < request.Folds; k++) {
                var start = split + k * foldSize;
                var end = k == request.Folds - 1 ? closed.Count : start + foldSize;
                var sample = QuantSimulator.Run(closed, current.Config, interval, signals, start, end);
                if (sample.Stats.ReturnPercent > 0) positive++;
                if (sample.Stats.CompletedTrades > 0) traded++;
                completedTrades += sample.Stats.CompletedTrades;
                compounded *= sample.Stats.FinalEquity / current.Config.InitialCapital;
                maxDrawdown = Math.Max(maxDrawdown, sample.Stats.MaxDrawdownPercent);
                folds.Add(new(k + 1, closed[start].Time, closed[end - 1].Time,
                    sample.Stats.ReturnPercent, sample.Stats.MaxDrawdownPercent,
                    sample.Risk.SharpeRatio, sample.Stats.CompletedTrades));
            }
            var returns = folds.Select(f => f.ReturnPercent).OrderBy(value => value).ToArray();
            var medianSharpe = MedianNullable(folds.Select(f => f.SharpeRatio));
            var compoundedPercent = Math.Round((compounded - 1m) * 100m, 2);
            var enough = current.Score.HasValue && completedTrades >= 5 &&
                traded >= (int)Math.Ceiling(request.Folds * 0.75);
            var stable = enough && positive >= (int)Math.Ceiling(request.Folds * 0.75) &&
                compoundedPercent > 0 && maxDrawdown <= 25m &&
                returns[0] >= -8m && medianSharpe > 0;
            var label = !enough ? "insufficient" : stable ? "stable" : "unstable";
            output.Add(new(rank + 1, current.Config, current.Score,
                current.Train.Stats, current.Train.Risk, positive, traded,
                folds.Count, completedTrades, compoundedPercent,
                returns[0], Median(returns), maxDrawdown, medianSharpe,
                label, folds));
        }
        var warnings = new List<string> {
            "A classificação está ordenada SOMENTE pelo desempenho no treino. Resultados fora da amostra não participam do ranking.",
            "Inspecionar dezenas de resultados fora da amostra também gera viés de seleção: depois de escolher um vencedor, é necessário um período futuro realmente intocado.",
            "Rótulo 'estável' é uma triagem heurística, não prova de lucratividade. Cada janela reinicia em caixa e o composto é hipotético.",
            "Custos de spread e slippage são modelos aproximados. Não há book, latência, market impact ou ordens reais."
        };
        if (scored.All(row => !row.Score.HasValue))
            warnings.Add("Nenhum candidato registrou quatro operações encerradas no treino; nenhum ranking tem evidência suficiente.");
        if (scored.Count < request.MaxCandidates)
            warnings.Add($"A grade determinística gerou apenas {scored.Count} configurações distintas.");
        return new(symbol, interval, request.Objective, request.LookbackCandles,
            closed.Count, request.TrainPercent, configs.Count, output.Count,
            scored.Count(row => row.Score.HasValue),
            output.Count(row => row.Consistency == "stable"),
            request.Folds, closed[split - 1].Time, closed[split].Time,
            output, warnings.ToArray(), QuantLab.Provenance(closed));
    }
}
