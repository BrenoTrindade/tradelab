using System.Globalization;

var checks = new (string Name, Action Check)[] {
    ("Sinal gerado no fechamento executa na abertura seguinte com custos", CheckBacktestTiming),
    ("O preço futuro do candle não altera uma ordem anterior", CheckNoLookahead),
    ("Treino e teste são segmentos cronológicos com histórico para médias", CheckResearchSplit),
    ("Retornos constantes não produzem razões de risco fictícias", CheckFlatRisk),
    ("Paper trade usa preço contemporâneo, nunca fechamento passado", CheckPaperPrice),
    ("Paper trade não usa candles abertos para sinais e sincroniza ao retomar", CheckPaperSynchronization),
    ("Paper trade descarta sinais que chegaram tarde", CheckPaperStaleSignal),
    ("Bot RSI 14/30/70 sincroniza, opera sem duplicação e respeita fechamentos", CheckPaperRsi),
    ("EMA e RSI usam apenas dados anteriores ao candle", CheckIndicators),
    ("Spread fixo e variável, taxas e slippage pioram o resultado", CheckQuantCosts),
    ("Dimensionamento ATR limita alocação e stop executa", CheckAtrStop),
    ("Otimizador usa exclusivamente histórico de treinamento", CheckOptimizerIsolation),
    ("Walk-forward tem folds cronológicos sem sobreposição", CheckWalkForward),
    ("Kalman é causal e regressão do par confere", CheckPairs),
    ("Validação de parâmetros e ausência de reais", CheckQuantValidation),
    ("API sem autenticação só permite escutar em localhost", CheckLocalBinding),
    ("Ranking em lote ignora futuro e calcula folds OOS independentes", CheckQuantBatchIsolation),
};

foreach (var (name, check) in checks) {
    check();
    Console.WriteLine($"PASS {name}");
}
Console.WriteLine($"{checks.Length} verificações aprovadas.");

static void Must(bool condition, string description) {
    if (!condition) throw new Exception(description);
}

static void Close(decimal actual, decimal expected, string description, decimal tolerance = 0.000001m) {
    Must(Math.Abs(actual - expected) <= tolerance, $"{description}: esperado {expected}, obtido {actual}");
}

static List<Candle> Synthetic(decimal[] closes, int start = 1_700_000_000) {
    var baseTime = start - start % 3600;
    return closes.Select((price, index) => new Candle(baseTime + index * 3600L,
        price, price + 2, Math.Max(0.01m, price - 2), price, 100)).ToList();
}

static void CheckBacktestTiming() {
    var c = Synthetic([10, 10, 10, 9, 8, 14, 26, 10, 5, 6]);
    c[6] = c[6] with { Open = 25 };
    c[9] = c[9] with { Open = 6 };
    var withCosts = Strategy.Backtest(c, 2, 3, 10000, 0.01m, 100);
    var withoutCosts = Strategy.Backtest(c, 2, 3, 10000, 0, 0);
    Must(withCosts.Trades.Count == 2, "Deveria comprar e vender.");
    Must(withCosts.Trades[0].Time == c[6].Time, "Compra deve ocorrer no candle seguinte ao cruzamento.");
    Close(withCosts.Trades[0].Price, 25.25m, "Preço de compra com 100 bps de slippage");
    Must(withCosts.Trades[1].Time == c[9].Time, "Venda deve ocorrer após o fechamento do candle com sinal.");
    Close(withCosts.Trades[1].Price, 5.94m, "Preço de venda com slippage adverso");
    Must(withCosts.Stats.FinalEquity < withoutCosts.Stats.FinalEquity, "Taxas e slippage devem piorar o resultado.");
}

static void CheckNoLookahead() {
    var candles = Synthetic([10, 10, 10, 9, 8, 14, 26, 10, 5, 6]);
    candles[6] = candles[6] with { Open = 25 };
    var before = Strategy.Backtest(candles, 2, 3, 10000, 0.001m);
    candles[6] = candles[6] with { Close = 1000, High = 1001 };
    var after = Strategy.Backtest(candles, 2, 3, 10000, 0.001m);
    Must(before.Trades.Count > 0 && after.Trades.Count > 0, "Ambas séries devem gerar uma entrada.");
    Close(before.Trades[0].Price, after.Trades[0].Price, "Preço da compra deve independer do futuro candle");
    Must(before.Trades[0].Time == after.Trades[0].Time, "Horário da compra não pode mudar com informação futura.");
}

static void CheckResearchSplit() {
    var c = Synthetic(Enumerable.Range(0, 400).Select(i => 100m + (decimal)Math.Sin(i / 8d) * 6).ToArray());
    var request = new ResearchRequest(FastPeriod: 9, SlowPeriod: 21, TrainPercent: 70, LookbackCandles: 400);
    var result = ResearchEngine.Run(c, "BTCUSDT", "1h", request);
    Must(result.Train.CandleCount == 280 && result.Test.CandleCount == 120, "Divisão 70/30 deveria ser exata.");
    Must(result.Train.ToTime < result.Test.FromTime, "Treino e teste não devem compartilhar candles.");
    Must(result.Test.EquityCurve[0].Time == c[280].Time, "Validação deve começar no candle 280.");
    Must(result.Test.Stats.InitialCapital == 10000 && result.Train.Stats.InitialCapital == 10000,
        "Cada amostra tem patrimônio inicial independente.");
    Must(result.Full.CandleCount == 400, "Análise completa deve cobrir todo o histórico.");
}

static void CheckFlatRisk() {
    var curve = Enumerable.Range(0, 100).Select(i => new EquityPoint(i * 3600L, 10000)).ToList();
    var stats = new BacktestStats(10000, 10000, 0, 0, 0, 0, 0, 0);
    var risk = ResearchEngine.Metrics(curve, stats, "1h");
    Must(risk.SharpeRatio == null && risk.SortinoRatio == null && risk.CalmarRatio == null,
        "Sem volatilidade/drawdown, as razões não estão definidas.");
    Must(risk.AnnualizedVolatilityPercent == 0, "Volatilidade de retornos constantes deve ser zero.");
}

static void CheckPaperPrice() {
    var path = Path.Combine(Path.GetTempPath(), $"tradelab-test-{Guid.NewGuid()}.json");
    try {
        var store = new PaperStore(path);
        var bot = store.Create(new CreateBotRequest("Teste", "BTCUSDT", "1h", 2, 3, 90, 10000));
        store.SetStatus(bot.Id, "running");
        var c = Synthetic([10, 10, 10, 9, 8, 14, 30]);
        var atFifth = c[5].Time + 30;
        store.Process(bot.Id, c.Take(6).ToList(), atFifth);
        Must(store.Trades().Count == 0, "A sincronização inicial não pode executar ordem histórica.");
        var atSixth = c[6].Time + 30;
        store.Process(bot.Id, c, atSixth);
        Must(store.Trades().Count == 1, "O novo fechamento deve gerar uma compra.");
        var trade = store.Trades()[0];
        Close(trade.Price, 30 * 1.0005m, "Fill deve usar último preço observado, mais slippage");
        Must(trade.Time == atSixth, "Horário deve ser o da observação/execução, não fechamento anterior.");
    } finally {
        if (File.Exists(path)) File.Delete(path);
        if (File.Exists(path + ".tmp")) File.Delete(path + ".tmp");
    }
}

static void CheckPaperSynchronization() {
    var path = Path.Combine(Path.GetTempPath(), $"tradelab-test-{Guid.NewGuid()}.json");
    try {
        var store = new PaperStore(path);
        var bot = store.Create(new CreateBotRequest("Teste sync", "BTCUSDT", "1h", 2, 3, 90, 10000));
        store.SetStatus(bot.Id, "running");
        var c = Synthetic([10, 10, 10, 9, 8, 14, 30]);
        store.Process(bot.Id, c.Take(6).ToList(), c[5].Time + 30);
        store.Process(bot.Id, c.Take(6).ToList(), c[6].Time + 30);
        Must(store.Trades().Count == 0, "Não pode executar sem preço atual disponível.");
        store.SetStatus(bot.Id, "paused");
        store.SetStatus(bot.Id, "running");
        store.Process(bot.Id, c, c[6].Time + 30);
        Must(store.Trades().Count == 0, "Retomada não pode executar sinais produzidos durante a pausa.");
    } finally {
        if (File.Exists(path)) File.Delete(path);
        if (File.Exists(path + ".tmp")) File.Delete(path + ".tmp");
    }
}

static void CheckPaperStaleSignal() {
    var path = Path.Combine(Path.GetTempPath(), $"tradelab-test-{Guid.NewGuid()}.json");
    try {
        var store = new PaperStore(path);
        var bot = store.Create(new CreateBotRequest("Teste atraso", "BTCUSDT", "1h", 2, 3, 90, 10000));
        store.SetStatus(bot.Id, "running");
        var c = Synthetic([10, 10, 10, 9, 8, 14, 30]);
        store.Process(bot.Id, c.Take(6).ToList(), c[5].Time + 30);
        store.Process(bot.Id, c, c[6].Time + 180);
        Must(store.Trades().Count == 0, "Sinal processado 3 minutos após o fechamento deve expirar.");
        Must(store.Bots()[0].LastSignal.Contains("expirado", StringComparison.OrdinalIgnoreCase),
            "Bot deve explicar por que a execução foi descartada.");
    } finally {
        if (File.Exists(path)) File.Delete(path);
        if (File.Exists(path + ".tmp")) File.Delete(path + ".tmp");
    }
}

static void CheckPaperRsi() {
    var path = Path.Combine(Path.GetTempPath(), $"tradelab-rsi-{Guid.NewGuid()}.json");
    try {
        var store = new PaperStore(path);
        // Waveform produces RSI crossings while allowing the paper engine
        // to observe one newly closed candle at a time.
        var candles = Synthetic(Enumerable.Range(0, 120)
            .Select(i => 100m + 12m * (decimal)Math.Sin(i / 6d)).ToArray());
        var signals = QuantIndicators.Signals(candles,
            new QuantConfig(Strategy: "rsi", RsiPeriod: 14, RsiBuy: 30, RsiSell: 70));
        var buyIndex = Array.FindIndex(signals, signal => signal == "buy");
        var sellIndex = Array.FindIndex(signals, buyIndex + 1, signal => signal == "sell");
        Must(buyIndex > 15 && sellIndex > buyIndex + 1, "Dados devem gerar uma compra e venda do RSI.");
        var bot = store.Create(new CreateBotRequest(
            "Teste RSI", "BTCUSDT", "1h", Allocation: 100, StartingCapital: 10000,
            Strategy: "rsi", RsiPeriod: 14, RsiBuy: 30, RsiSell: 70));
        store.SetStatus(bot.Id, "running");
        store.Process(bot.Id, candles.Take(buyIndex + 1).ToList(), candles[buyIndex].Time + 30);
        Must(store.Trades().Count == 0, "Primeira sincronização não executa sinal histórico.");
        Must(store.Bots()[0].LastRsi.HasValue, "RSI fechado deve aparecer no status.");
        store.Process(bot.Id, candles.Take(buyIndex + 2).ToList(), candles[buyIndex + 1].Time + 30);
        Must(store.Trades().Count == 1 && store.Trades()[0].Side == "buy", "RSI deve comprar no novo cruzamento de 30.");
        Close(store.Trades()[0].Price, candles[buyIndex + 1].Close * 1.0005m, "Compra usa cotação atual e slippage.");
        store.Process(bot.Id, candles.Take(buyIndex + 2).ToList(), candles[buyIndex + 1].Time + 60);
        Must(store.Trades().Count == 1, "Repetir poll no mesmo candle não duplica ordens.");
        for (var i = buyIndex + 2; i <= sellIndex + 1; i++)
            store.Process(bot.Id, candles.Take(i + 1).ToList(), candles[i].Time + 30);
        Must(store.Trades().Count == 2 && store.Trades()[0].Side == "sell", "RSI deve vender no cruzamento de 70.");
        Must(store.Bots()[0].Quantity == 0, "A venda RSI deve zerar a posição.");
        var restored = new PaperStore(path).Bots().Single();
        Must(restored.Strategy == "rsi" && restored.RsiPeriod == 14 && restored.LastRsi.HasValue,
            "Configuração e valor RSI devem sobreviver ao reinício.");
    } finally {
        if (File.Exists(path)) File.Delete(path);
        if (File.Exists(path + ".tmp")) File.Delete(path + ".tmp");
    }
}

static void CheckIndicators() {
    var c = Synthetic([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16]);
    var ema = QuantIndicators.Ema(c, 3);
    Close(ema[2], 2, "EMA inicial = SMA");
    Close(ema[3], 3, "EMA seguinte usa apenas fechamento atual e anterior");
    var rsi = QuantIndicators.Rsi(c, 14);
    Close(rsi[14], 100, "RSI cresce sem perdas");
    var reversed = Synthetic(Enumerable.Range(0, 20).Select(i => 50m - i).ToArray());
    Close(QuantIndicators.Rsi(reversed, 14)[14], 0, "RSI só perdas = zero");
    var flat = Synthetic(Enumerable.Repeat(100m, 30).ToArray());
    Close(QuantIndicators.Rsi(flat, 14)[14], 50, "RSI estável = neutro");
    Must(QuantIndicators.ZScore(flat, 20).All(v => !v.HasValue),
        "Z-score sem volatilidade deve ser indefinido.");
}

static void CheckQuantCosts() {
    var candles = Synthetic(Enumerable.Repeat(100m, 9).ToArray());
    var signals = new string?[candles.Count];
    signals[3] = "buy"; signals[5] = "sell";
    var noCosts = new QuantConfig(FeeRate: 0, SpreadBps: 0, SlippageBps: 0,
        VariableSpread: false);
    var cost = noCosts with { SpreadBps = 20, SlippageBps = 10, FeeRate = 0.001m };
    var first = QuantSimulator.Run(candles, noCosts, "1h", signals);
    var second = QuantSimulator.Run(candles, cost, "1h", signals);
    Must(second.Stats.FinalEquity < first.Stats.FinalEquity,
        "Custos devem reduzir o patrimônio.");
    Close(second.Trades[0].Price, 100.2m, "Compra com metade do spread e slippage");
    Close(second.Trades[1].Price, 99.8m, "Venda com metade do spread e slippage");
    Must(second.Execution.TotalFees > 0 && second.Execution.EstimatedSpreadCost > 0,
        "Relatório deve discriminar os custos.");
    // Variable spread is based on the PRIOR candle true range only, never today's high/low.
    var variable = cost with { VariableSpread = true, SpreadVolatilityFactor = 0.1m };
    var spread1 = QuantSimulator.Run(candles, variable, "1h", signals);
    var changed = candles.ToList();
    changed[4] = changed[4] with { High = changed[4].High * 5, Low = 1 };
    var spread2 = QuantSimulator.Run(changed, variable, "1h", signals);
    Close(spread1.Trades[0].Price, spread2.Trades[0].Price,
        "Abertura não pode depender da máxima futura do próprio candle.");
    changed[5] = changed[5] with { High = changed[5].High * 5, Low = 1 };
    var spread3 = QuantSimulator.Run(changed, variable, "1h", signals);
    Must(spread3.Trades[1].Price < spread2.Trades[1].Price,
        "Spread variável usa a volatilidade do candle ANTERIOR já conhecido.");
}

static void CheckAtrStop() {
    var closes = Enumerable.Repeat(100m, 36).ToArray();
    var c = Synthetic(closes);
    c[32] = c[32] with { High = 102, Low = 80, Close = 95 };
    var signals = new string?[c.Count];
    signals[30] = "buy";
    var cfg = new QuantConfig(Strategy: "atr-breakout", UseAtrSizing: true,
        FeeRate: 0, SpreadBps: 0, SlippageBps: 0, VariableSpread: false,
        AtrPeriod: 14, AtrMultiplier: 2.5m, RiskPercent: 1m);
    var result = QuantSimulator.Run(c, cfg, "1h", signals);
    Must(result.Trades.Count == 2, "Deve comprar e sair pelo stop.");
    Must(result.Trades[0].Notional < 2000,
        "Alocação pelo ATR deve reduzir risco abaixo do capital total.");
    Must(result.Execution.StopExecutions == 1, "Stop deve estar explícito na execução.");
    Must(result.Trades[1].Time == c[32].Time, "Stop acionado na vela 32.");
}

static void CheckOptimizerIsolation() {
    var prices = Enumerable.Range(0, 900)
        .Select(i => 100m + (decimal)Math.Sin(i / 9d) * 8 + i / 120m).ToArray();
    var original = Synthetic(prices);
    var train = original.Take(600).ToList();
    var cfg = new QuantConfig(Strategy: "ema");
    var (selected, ranking, _) = QuantOptimization.Pick(train, "1h", cfg, "sharpe");
    Must(ranking.Count > 1 && ranking.Count <= 30, "Busca limitada a 30 candidatos.");
    var corrupted = original.ToList();
    for (var i = 600; i < corrupted.Count; i++)
        corrupted[i] = corrupted[i] with { Close = 800 + i, Open = 800 + i };
    var (other, _, _) = QuantOptimization.Pick(corrupted.Take(600).ToList(), "1h", cfg, "sharpe");
    Must(selected == other, "A alteração no futuro não pode mudar o parâmetro escolhido.");
}

static void CheckWalkForward() {
    var candles = Synthetic(Enumerable.Range(0, 960)
        .Select(i => 100m + (decimal)Math.Sin(i / 10d) * 6).ToArray());
    var req = new QuantWalkForwardRequest(
        LookbackCandles: 960, InitialTrainPercent: 50, Folds: 4,
        Config: new QuantConfig(Strategy: "sma"));
    var wf = QuantOptimization.WalkForward(candles, "BTCUSDT", "1h", req);
    Must(wf.Folds.Count == 4, "Deve criar 4 folds.");
    Must(wf.Folds[0].TrainEndTime < wf.Folds[0].TestStartTime,
        "O primeiro teste inicia depois do treino.");
    for (int i = 1; i < wf.Folds.Count; i++) {
        Must(wf.Folds[i].TestStartTime > wf.Folds[i - 1].TestEndTime,
            "Conjuntos fora de amostra não podem se sobrepor.");
        Must(wf.Folds[i].TrainEndTime == wf.Folds[i - 1].TestEndTime,
            "Treinamento seguinte incorpora resultados já observáveis do fold anterior.");
    }
    Must(wf.Summary.Folds == 4 && wf.Summary.CompoundedOutOfSampleReturnPercent.HasValue,
        "Resumo deve refletir os folds OOS.");
}

static void CheckPairs() {
    var x = Enumerable.Range(0, 400).Select(i => 3d + i * 0.05d).ToArray();
    var y = x.Select(v => 1.1 + 2.5 * v).ToArray();
    var (alpha, beta) = QuantPairs.Ols(y, x);
    Must(alpha.HasValue && beta.HasValue &&
         Math.Abs(alpha.Value - 1.1) < 1e-9 && Math.Abs(beta.Value - 2.5) < 1e-9,
        "OLS recupera intercepto e inclinação.");
    var first = Synthetic(Enumerable.Range(0, 440)
        .Select(i => 100m + i / 7m + (decimal)Math.Sin(i / 5d)).ToArray());
    var second = Synthetic(Enumerable.Range(0, 440)
        .Select(i => 80m + i / 8m + (decimal)Math.Cos(i / 6d)).ToArray());
    var cfg = new QuantConfig(Strategy: "pairs-kalman", MeanPeriod: 40);
    var (signals1, _) = QuantPairs.KalmanSignals(first, second, cfg);
    var transformed = second.ToList();
    for (int i = 300; i < transformed.Count; i++)
        transformed[i] = transformed[i] with { Close = 500m };
    var (signals2, _) = QuantPairs.KalmanSignals(first, transformed, cfg);
    Must(signals1.Take(300).SequenceEqual(signals2.Take(300)),
        "Kalman não pode refazer sinais históricos com preços futuros.");
    var report = QuantPairs.Run(first, second, "BTCUSDT", "ETHUSDT", "1h",
        new QuantPairsRequest(LookbackCandles: 440, Config: cfg));
    Must(report.Research.Test.CandleCount > 90 && report.Spreads.Count == 440,
        "Relatório contém validação e z-score temporal.");
    Must(report.Diagnostics.AdfLag1TStatistic.HasValue,
        "Diagnóstico deve computar ADF com lag 1 em série não degenerada.");
}

static void CheckQuantValidation() {
    bool Throws(Action action) {
        try { action(); return false; } catch (ArgumentException) { return true; }
    }
    Must(Throws(() => QuantRules.Validate(new QuantConfig(Strategy: "fake"))),
        "Não aceitar estratégias arbitrárias.");
    Must(Throws(() => QuantRules.Validate(new QuantConfig(RiskPercent: 50))),
        "Não aceitar risco excessivo.");
    Must(Throws(() => QuantRules.Validate(new QuantConfig(SpreadBps: -1))),
        "Não aceitar spread negativo.");
    Must(Throws(() => QuantRules.Request("BTCUSDT", "1h", 50000, 70)),
        "Proibir backtest descontrolado.");
    Must(Throws(() => QuantOptimization.ValidateObjective("future-profit")),
        "Não aceitar otimização de objetivos desconhecidos.");
}

static void CheckLocalBinding() {
    Must(LocalBinding.IsLoopbackOnly("http://localhost:5080"), "localhost deve funcionar.");
    Must(LocalBinding.IsLoopbackOnly("http://127.0.0.1:5080;https://[::1]:5443"),
        "Somente loopback IPv4 e IPv6 deve funcionar.");
    foreach (var unsafeBind in new[] {
        "http://0.0.0.0:5080", "http://+:5080", "http://*:5080",
        "http://192.168.1.10:5080", "https://example.com:5080",
        "http://localhost:5080;http://0.0.0.0:5081", ""
    }) Must(!LocalBinding.IsLoopbackOnly(unsafeBind), $"O endereço público foi aceito: {unsafeBind}");
}

static void CheckQuantBatchIsolation() {
    var settings = new QuantBatchRequest(
        Symbol: "BTCUSDT", Interval: "1h", LookbackCandles: 1400,
        TrainPercent: 60, Folds: 3, MaxCandidates: 20, Objective: "return");
    var closePrices = Enumerable.Range(0, 1400)
        .Select(i => 100m + 15m * (decimal)Math.Sin(i / 15.0) + i / 180m)
        .ToArray();
    var first = Synthetic(closePrices);
    var changed = Synthetic(closePrices.Select((price, i) =>
        i < 840 ? price : price * (i % 23 < 12 ? 0.55m : 1.55m)).ToArray());
    var initial = QuantBatch.Run(first, "BTCUSDT", "1h", settings);
    var afterChange = QuantBatch.Run(changed, "BTCUSDT", "1h", settings);
    Must(initial.EvaluatedCandidates == 20 && initial.Results.Count == 20,
        "Lote deve respeitar limite de 20 candidatos.");
    Must(initial.TrainCandidateCount >= 20 && initial.Folds == 3,
        "Grade e janelas de validação devem estar presentes.");
    Must(initial.TrainEndTime == first[839].Time &&
        initial.OosStartTime == first[840].Time,
        "Separação de treino deve ocorrer antes da validação.");
    Must(initial.Results.All(row => row.EvaluatedFolds == 3 && row.Folds.Count == 3 &&
        row.Folds[0].ToTime < row.Folds[1].FromTime &&
        row.Folds[1].ToTime < row.Folds[2].FromTime),
        "As janelas OOS não podem se sobrepor.");
    for (int i = 0; i < initial.Results.Count; i++) {
        var a = initial.Results[i]; var b = afterChange.Results[i];
        Must(a.Config == b.Config && a.TrainRank == b.TrainRank &&
            a.TrainScore == b.TrainScore && a.TrainStats == b.TrainStats,
            "Mudar só o futuro não pode mudar pontuação nem ranking de treino.");
    }
    Must(initial.Results.Zip(afterChange.Results).Any(item =>
        item.First.CompoundedOosReturnPercent != item.Second.CompoundedOosReturnPercent),
        "Mudar dados de teste deve afetar ao menos uma avaliação OOS.");
    Must(initial.Warnings.Any(w => w.Contains("viés de seleção")),
        "O comparador deve alertar sobre reutilização de dados OOS.");
    bool invalid = false;
    try {
        QuantBatch.Validate(settings with { MaxCandidates = 1000 });
    } catch (ArgumentException) { invalid = true; }
    Must(invalid, "Rejeitar lotes descontrolados.");
}
