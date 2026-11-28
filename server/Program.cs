using System.Globalization;
using System.Net.Http.Json;
using System.Text.Json;
using System.Text.Json.Serialization;

var builder = WebApplication.CreateBuilder(args);
// API de pesquisa/paper trading sem login: nunca expor os endpoints diretamente
// na rede. Uma publicação externa exige autenticação antes de mudar essa regra.
var bindUrls = Environment.GetEnvironmentVariable("TRADELAB_URLS") ?? "http://localhost:5080";
var configuredUrls = builder.Configuration["urls"];
if (!LocalBinding.IsLoopbackOnly(bindUrls) ||
    (!string.IsNullOrWhiteSpace(configuredUrls) && !LocalBinding.IsLoopbackOnly(configuredUrls)))
    throw new InvalidOperationException(
        "TradeLab sem autenticação deve escutar somente em localhost. " +
        "Não publique esta API diretamente na internet.");
builder.WebHost.UseUrls(bindUrls);
builder.Services.ConfigureHttpJsonOptions(o => o.SerializerOptions.Converters.Add(new JsonStringEnumConverter(JsonNamingPolicy.CamelCase)));
builder.Services.AddHttpClient<MarketService>(c => { c.BaseAddress = new Uri("https://data-api.binance.vision"); c.Timeout = TimeSpan.FromSeconds(12); });
builder.Services.AddSingleton<PaperStore>();
builder.Services.AddHostedService<PaperWorker>();

var app = builder.Build();
app.Use(async (context, next) => {
    try { await next(); }
    catch (ArgumentException ex) { context.Response.StatusCode = 400; await context.Response.WriteAsJsonAsync(new { error = ex.Message }); }
    catch (HttpRequestException) { context.Response.StatusCode = 502; await context.Response.WriteAsJsonAsync(new { error = "Falha ao obter dados da Binance. Tente novamente." }); }
    catch (TaskCanceledException) { context.Response.StatusCode = 504; await context.Response.WriteAsJsonAsync(new { error = "A consulta ao mercado expirou." }); }
});

app.MapGet("/api/health", () => Results.Ok(new { status = "ok", mode = "paper" }));
app.MapGet("/api/market/candles", async (string? symbol, string? interval, int? limit, MarketService market, CancellationToken ct) => {
    var pair = Rules.Symbol(symbol);
    var frame = Rules.Interval(interval);
    var data = await market.Candles(pair, frame, Math.Clamp(limit ?? 400, 50, 1000), ct);
    return Results.Ok(new { symbol = pair, interval = frame, source = "binance", candles = data });
});
app.MapPost("/api/backtests", async (BacktestRequest request, MarketService market, CancellationToken ct) => {
    var pair = Rules.Symbol(request.Symbol);
    var frame = Rules.Interval(request.Interval);
    Rules.Strategy(request.FastPeriod, request.SlowPeriod, request.InitialCapital);
    if (request.FeeRate is < 0 or > 0.02m) throw new ArgumentException("Taxa deve estar entre 0 e 2% (0 até 0,02).");
    Rules.Slippage(request.SlippageBps);
    var candles = await market.Candles(pair, frame, 1000, ct);
    var closed = MarketService.ClosedCandles(candles, frame);
    return Results.Ok(Strategy.Backtest(closed, request.FastPeriod, request.SlowPeriod, request.InitialCapital, request.FeeRate, request.SlippageBps));
});
app.MapPost("/api/research/backtests", async (ResearchRequest request, MarketService market, CancellationToken ct) => {
    var pair = Rules.Symbol(request.Symbol);
    var frame = Rules.Interval(request.Interval);
    Rules.Strategy(request.FastPeriod, request.SlowPeriod, request.InitialCapital);
    if (request.FeeRate is < 0 or > 0.02m) throw new ArgumentException("Taxa deve estar entre 0 e 2% (0 até 0,02).");
    Rules.Slippage(request.SlippageBps);
    if (request.LookbackCandles is < 400 or > 3000) throw new ArgumentException("O histórico deve conter de 400 a 3000 candles.");
    if (request.TrainPercent is < 50 or > 85) throw new ArgumentException("O período de treinamento deve ficar entre 50% e 85%.");
    var history = await market.HistoricalCandles(pair, frame, request.LookbackCandles, ct);
    var closed = MarketService.ClosedCandles(history, frame);
    return Results.Ok(ResearchEngine.Run(closed, pair, frame, request));
});
app.MapGet("/api/research/strategies", () =>
    Results.Ok(QuantRules.Strategies.Select(s => new { id = s.Id, name = s.Name, description = s.Description })));
app.MapPost("/api/research/quant", async (QuantRequest request, MarketService market, CancellationToken ct) => {
    var symbol = Rules.Symbol(request.Symbol);
    var interval = Rules.Interval(request.Interval);
    QuantRules.Request(symbol, interval, request.LookbackCandles, request.TrainPercent);
    var config = request.Config ?? new QuantConfig();
    QuantRules.Validate(config);
    if (config.Strategy == "pairs-kalman")
        throw new ArgumentException("Para Kalman utilize /api/research/pairs.");
    var history = MarketService.ClosedCandles(
        await market.HistoricalCandles(symbol, interval, request.LookbackCandles, ct), interval);
    return Results.Ok(QuantLab.Run(history, symbol, interval,
        request.LookbackCandles, request.TrainPercent, config));
});
app.MapPost("/api/research/compare", async (QuantComparisonRequest request, MarketService market, CancellationToken ct) => {
    var symbol = Rules.Symbol(request.Symbol);
    var interval = Rules.Interval(request.Interval);
    QuantRules.Request(symbol, interval, request.LookbackCandles, request.TrainPercent);
    var configs = request.Configs ?? [
        new QuantConfig(Strategy: "sma"),
        new QuantConfig(Strategy: "ema"),
        new QuantConfig(Strategy: "rsi"),
        new QuantConfig(Strategy: "mean-reversion"),
        new QuantConfig(Strategy: "atr-breakout", UseAtrSizing: true)
    ];
    if (configs.Any(c => c.Strategy == "pairs-kalman"))
        throw new ArgumentException("Compare apenas estratégias de ativo único; pares em /api/research/pairs.");
    var history = MarketService.ClosedCandles(
        await market.HistoricalCandles(symbol, interval, request.LookbackCandles, ct), interval);
    return Results.Ok(QuantLab.Compare(history, symbol, interval, request.TrainPercent, configs));
});
app.MapPost("/api/research/batch", async (QuantBatchRequest request, MarketService market, CancellationToken ct) => {
    QuantBatch.Validate(request);
    var symbol = Rules.Symbol(request.Symbol);
    var interval = Rules.Interval(request.Interval);
    var history = await market.HistoricalCandles(symbol, interval, request.LookbackCandles, ct);
    return Results.Ok(QuantBatch.Run(history, symbol, interval, request));
});
app.MapPost("/api/research/optimize", async (QuantOptimizationRequest request, MarketService market, CancellationToken ct) => {
    var symbol = Rules.Symbol(request.Symbol);
    var interval = Rules.Interval(request.Interval);
    QuantRules.Request(symbol, interval, request.LookbackCandles, request.TrainPercent);
    QuantOptimization.ValidateObjective(request.Objective);
    var history = MarketService.ClosedCandles(
        await market.HistoricalCandles(symbol, interval, request.LookbackCandles, ct), interval);
    return Results.Ok(QuantOptimization.Optimize(history, symbol, interval, request));
});
app.MapPost("/api/research/walk-forward", async (QuantWalkForwardRequest request, MarketService market, CancellationToken ct) => {
    var symbol = Rules.Symbol(request.Symbol);
    var interval = Rules.Interval(request.Interval);
    QuantRules.Request(symbol, interval, request.LookbackCandles, request.InitialTrainPercent);
    QuantOptimization.ValidateObjective(request.Objective);
    var history = MarketService.ClosedCandles(
        await market.HistoricalCandles(symbol, interval, request.LookbackCandles, ct), interval);
    return Results.Ok(QuantOptimization.WalkForward(history, symbol, interval, request));
});
app.MapPost("/api/research/pairs", async (QuantPairsRequest request, MarketService market, CancellationToken ct) => {
    var symbol = Rules.Symbol(request.Symbol);
    var pairedSymbol = Rules.Symbol(request.PairedSymbol);
    var interval = Rules.Interval(request.Interval);
    QuantRules.Request(symbol, interval, request.LookbackCandles, request.TrainPercent);
    if (symbol == pairedSymbol) throw new ArgumentException("Escolha dois ativos diferentes.");
    var first = market.HistoricalCandles(symbol, interval, request.LookbackCandles, ct);
    var second = market.HistoricalCandles(pairedSymbol, interval, request.LookbackCandles, ct);
    await Task.WhenAll(first, second);
    return Results.Ok(QuantPairs.Run(
        MarketService.ClosedCandles(await first, interval),
        MarketService.ClosedCandles(await second, interval),
        symbol, pairedSymbol, interval, request));
});
app.MapGet("/api/bots", (PaperStore store) => store.Bots());
app.MapGet("/api/trades", (PaperStore store) => store.Trades());
app.MapGet("/api/overview", (PaperStore store) => store.Overview());
app.MapPost("/api/bots", (CreateBotRequest request, PaperStore store) => {
    var pair = Rules.Symbol(request.Symbol);
    var frame = Rules.Interval(request.Interval);
    if (request.Strategy is not ("sma" or "rsi"))
        throw new ArgumentException("Bots em tempo real disponíveis para SMA ou RSI.");
    if (request.Strategy == "sma")
        Rules.Strategy(request.FastPeriod, request.SlowPeriod, request.StartingCapital);
    else
        QuantRules.Validate(new QuantConfig(Strategy: "rsi", RsiPeriod: request.RsiPeriod,
            RsiBuy: request.RsiBuy, RsiSell: request.RsiSell, InitialCapital: request.StartingCapital));
    if (request.Allocation is <= 0 or > 100) throw new ArgumentException("Alocação deve estar entre 0 e 100%.");
    if (string.IsNullOrWhiteSpace(request.Name) || request.Name.Trim().Length > 60) throw new ArgumentException("Nome do bot deve ter entre 1 e 60 caracteres.");
    return Results.Created("/api/bots", store.Create(request with { Name = request.Name.Trim(), Symbol = pair, Interval = frame }));
});
app.MapPatch("/api/bots/{id:guid}/status", (Guid id, BotStatusRequest request, PaperStore store) => {
    if (request.Status is not ("running" or "paused")) throw new ArgumentException("Status deve ser running ou paused.");
    var bot = store.SetStatus(id, request.Status);
    return bot is null ? Results.NotFound(new { error = "Bot não encontrado." }) : Results.Ok(bot);
});

app.Run();

record Candle(long Time, decimal Open, decimal High, decimal Low, decimal Close, decimal Volume);
record BacktestRequest(string? Symbol = "BTCUSDT", string? Interval = "1h", int FastPeriod = 9, int SlowPeriod = 21, decimal InitialCapital = 10000, decimal FeeRate = 0.001m, decimal SlippageBps = 0);
record CreateBotRequest(string Name, string? Symbol = "BTCUSDT", string? Interval = "1h", int FastPeriod = 9, int SlowPeriod = 21, decimal Allocation = 90, decimal StartingCapital = 10000,
    string Strategy = "sma", int RsiPeriod = 14, decimal RsiBuy = 30, decimal RsiSell = 70);
record BotStatusRequest(string Status);
record PaperTrade(Guid Id, Guid BotId, string BotName, long Time, string Side, decimal Price, decimal Quantity, decimal Fee, decimal Notional);
record BacktestTrade(long Time, string Side, decimal Price, decimal Quantity, decimal Fee, decimal Notional);
record EquityPoint(long Time, decimal Equity);
record SignalPoint(long Time, string Side, decimal Price);
record BacktestStats(decimal InitialCapital, decimal FinalEquity, decimal ReturnPercent, decimal MaxDrawdownPercent, decimal WinRatePercent, int CompletedTrades, int TotalTrades, decimal BuyAndHoldPercent);
record BacktestResult(BacktestStats Stats, List<EquityPoint> EquityCurve, List<BacktestTrade> Trades, List<Candle> Candles, List<SignalPoint> Signals);

static class LocalBinding {
    public static bool IsLoopbackOnly(string urls) {
        var entries = urls.Split(';', StringSplitOptions.TrimEntries);
        return entries.Length > 0 && entries.All(value =>
            Uri.TryCreate(value, UriKind.Absolute, out var uri) &&
            uri.Scheme is "http" or "https" && uri.IsLoopback);
    }
}

static class Rules {
    public static string Symbol(string? symbol) {
        var value = (symbol ?? "BTCUSDT").Trim().ToUpperInvariant();
        if (value is not ("BTCUSDT" or "ETHUSDT" or "SOLUSDT")) throw new ArgumentException("Pares disponíveis: BTCUSDT, ETHUSDT, SOLUSDT.");
        return value;
    }
    public static string Interval(string? interval) {
        var value = interval ?? "1h";
        if (value is not ("15m" or "1h" or "4h" or "1d")) throw new ArgumentException("Intervalos disponíveis: 15m, 1h, 4h, 1d.");
        return value;
    }
    public static long IntervalSeconds(string interval) => interval switch {
        "15m" => 900, "1h" => 3600, "4h" => 14400, "1d" => 86400,
        _ => throw new ArgumentException("Intervalo inválido.")
    };
    public static void Slippage(decimal bps) {
        if (bps is < 0 or > 200) throw new ArgumentException("Slippage deve ficar entre 0 e 200 pontos-base (bps).");
    }
    public static void Strategy(int fast, int slow, decimal capital) {
        if (fast < 2 || slow > 150 || slow <= fast) throw new ArgumentException("Use 2 ≤ média rápida < média lenta ≤ 150.");
        if (capital is < 100 or > 10000000) throw new ArgumentException("Capital deve estar entre 100 e 10.000.000 USDT.");
    }
}

class MarketService(HttpClient client) {
    public async Task<List<Candle>> Candles(string symbol, string interval, int limit, CancellationToken ct = default) {
        return await Fetch(symbol, interval, limit, null, ct);
    }
    public async Task<List<Candle>> HistoricalCandles(string symbol, string interval, int count, CancellationToken ct = default) {
        // Binance caps each request at 1000 klines. Fetch older pages backwards, then sort and deduplicate.
        var result = new List<Candle>(count);
        long? endTimeMs = null;
        while (result.Count < count) {
            var requested = Math.Min(1000, count - result.Count);
            var page = await Fetch(symbol, interval, requested, endTimeMs, ct);
            if (page.Count == 0) break;
            result.AddRange(page);
            if (page.Count < requested) break;
            endTimeMs = page[0].Time * 1000 - 1;
        }
        return result.DistinctBy(c => c.Time).OrderBy(c => c.Time).TakeLast(count).ToList();
    }
    public static List<Candle> ClosedCandles(IEnumerable<Candle> candles, string interval, long? nowUnix = null) {
        var now = nowUnix ?? DateTimeOffset.UtcNow.ToUnixTimeSeconds();
        var duration = Rules.IntervalSeconds(interval);
        return candles.Where(c => c.Time + duration <= now).OrderBy(c => c.Time).ToList();
    }
    private async Task<List<Candle>> Fetch(string symbol, string interval, int limit, long? endTimeMs, CancellationToken ct) {
        var uri = $"/api/v3/klines?symbol={symbol}&interval={interval}&limit={limit}";
        if (endTimeMs.HasValue) uri += $"&endTime={endTimeMs.Value}";
        using var response = await client.GetAsync(uri, ct);
        response.EnsureSuccessStatusCode();
        using var json = await response.Content.ReadFromJsonAsync<JsonDocument>(cancellationToken: ct) ?? throw new HttpRequestException();
        var candles = new List<Candle>();
        foreach (var row in json.RootElement.EnumerateArray()) {
            var c = row.EnumerateArray().ToArray();
            decimal Parse(int i) => decimal.Parse(c[i].GetString()!, CultureInfo.InvariantCulture);
            candles.Add(new Candle(c[0].GetInt64() / 1000, Parse(1), Parse(2), Parse(3), Parse(4), Parse(5)));
        }
        return candles;
    }
}

static class Strategy {
    public static decimal[] Sma(IReadOnlyList<Candle> candles, int period) {
        var values = new decimal[candles.Count];
        decimal sum = 0;
        for (var i = 0; i < candles.Count; i++) {
            sum += candles[i].Close;
            if (i >= period) sum -= candles[i - period].Close;
            values[i] = i >= period - 1 ? sum / period : 0;
        }
        return values;
    }
    public static string? Crossing(decimal[] fast, decimal[] slow, int i) {
        if (i < 1 || fast[i - 1] == 0 || slow[i - 1] == 0) return null;
        if (fast[i - 1] <= slow[i - 1] && fast[i] > slow[i]) return "buy";
        if (fast[i - 1] >= slow[i - 1] && fast[i] < slow[i]) return "sell";
        return null;
    }
    public static BacktestResult Backtest(List<Candle> candles, int fastPeriod, int slowPeriod, decimal startingCapital, decimal feeRate, decimal slippageBps = 0, int startIndex = 0, int? endIndex = null) {
        var fast = Sma(candles, fastPeriod); var slow = Sma(candles, slowPeriod);
        decimal cash = startingCapital, qty = 0, peak = startingCapital, maxDrawdown = 0, lastBuyCost = 0;
        int completed = 0, wins = 0;
        var trades = new List<BacktestTrade>(); var curve = new List<EquityPoint>(); var signals = new List<SignalPoint>();
        // A crossing at candle i is known only after its close. Enter/exit at next candle's open.
        var end = Math.Min(endIndex ?? candles.Count, candles.Count);
        if (startIndex < 0 || startIndex >= end) throw new ArgumentException("Período do backtest inválido.");
        for (int i = startIndex; i < end; i++) {
            var candle = candles[i];
            if (i > 0) {
                var signal = Crossing(fast, slow, i - 1);
                if (signal == "buy" && qty == 0 && cash > 0) {
                    var price = candle.Open * (1 + slippageBps / 10000m);
                    var notional = cash / (1 + feeRate); var fee = notional * feeRate;
                    qty = notional / price; cash -= notional + fee; lastBuyCost = notional + fee;
                    trades.Add(new(candle.Time, "buy", price, qty, fee, notional)); signals.Add(new(candle.Time, "buy", price));
                } else if (signal == "sell" && qty > 0) {
                    var price = candle.Open * (1 - slippageBps / 10000m);
                    var notional = qty * price; var fee = notional * feeRate;
                    cash += notional - fee; if (notional - fee > lastBuyCost) wins++; completed++;
                    trades.Add(new(candle.Time, "sell", price, qty, fee, notional)); signals.Add(new(candle.Time, "sell", price));
                    qty = 0; lastBuyCost = 0;
                }
            }
            var equity = cash + qty * candle.Close;
            peak = Math.Max(peak, equity);
            maxDrawdown = Math.Max(maxDrawdown, peak > 0 ? (peak - equity) / peak * 100 : 0);
            curve.Add(new(candle.Time, equity));
        }
        var finalEquity = cash + qty * candles[end - 1].Close;
        var hold = end - startIndex > 1 ? (candles[end - 1].Close / candles[startIndex].Open - 1) * 100 : 0;
        return new(new(startingCapital, Math.Round(finalEquity, 2), Math.Round((finalEquity / startingCapital - 1) * 100, 2), Math.Round(maxDrawdown, 2), completed > 0 ? Math.Round((decimal)wins / completed * 100, 2) : 0, completed, trades.Count, Math.Round(hold, 2)), curve, trades, candles.GetRange(startIndex, end - startIndex), signals);
    }
}

class PaperBot {
    public Guid Id { get; set; } = Guid.NewGuid();
    public string Name { get; set; } = "";
    public string Symbol { get; set; } = "BTCUSDT";
    public string Interval { get; set; } = "1h";
    public int FastPeriod { get; set; } = 9;
    public int SlowPeriod { get; set; } = 21;
    public string Strategy { get; set; } = "sma";
    public int RsiPeriod { get; set; } = 14;
    public decimal RsiBuy { get; set; } = 30;
    public decimal RsiSell { get; set; } = 70;
    public decimal? LastRsi { get; set; }
    public decimal Allocation { get; set; } = 90;
    public decimal StartingCapital { get; set; } = 10000;
    public string Status { get; set; } = "paused";
    public decimal Cash { get; set; } = 10000;
    public decimal Quantity { get; set; }
    public decimal LastPrice { get; set; }
    public decimal Equity => Cash + Quantity * LastPrice;
    public decimal Pnl => Equity - StartingCapital;
    public decimal PnlPercent => StartingCapital > 0 ? Math.Round(Pnl / StartingCapital * 100, 2) : 0;
    public string LastSignal { get; set; } = "Aguardando";
    public long? LastProcessedCandle { get; set; }
    public DateTimeOffset? LastCheckAt { get; set; }
    public DateTimeOffset CreatedAt { get; set; } = DateTimeOffset.UtcNow;
}
class PaperState { public List<PaperBot> Bots { get; set; } = []; public List<PaperTrade> Trades { get; set; } = []; }
class PaperStore {
    readonly object gate = new();
    readonly string path;
    readonly JsonSerializerOptions options = new(JsonSerializerDefaults.Web) { WriteIndented = true };
    PaperState state;
    public PaperStore() : this(null) { }
    public PaperStore(string? statePath) {
        path = statePath ?? Path.Combine(AppContext.BaseDirectory, "..", "..", "..", "data", "paper-state.json");
        try { state = File.Exists(path) ? JsonSerializer.Deserialize<PaperState>(File.ReadAllText(path), options) ?? new() : new(); }
        catch (JsonException) { state = new(); }
    }
    void Save() {
        Directory.CreateDirectory(Path.GetDirectoryName(Path.GetFullPath(path))!);
        var temporary = path + ".tmp";
        File.WriteAllText(temporary, JsonSerializer.Serialize(state, options));
        File.Move(temporary, path, overwrite: true);
    }
    public List<PaperBot> Bots() { lock (gate) return state.Bots.Select(Clone).ToList(); }
    public List<PaperTrade> Trades() { lock (gate) return state.Trades.OrderByDescending(t => t.Time).Take(100).ToList(); }
    public object Overview() { lock (gate) {
        var initial = state.Bots.Sum(b => b.StartingCapital); var equity = state.Bots.Sum(b => b.Equity);
        return new { mode = "paper", totalEquity = Math.Round(equity, 2), startingCapital = initial, pnl = Math.Round(equity - initial, 2), pnlPercent = initial > 0 ? Math.Round((equity - initial) / initial * 100, 2) : 0, activeBots = state.Bots.Count(b => b.Status == "running"), totalBots = state.Bots.Count, totalTrades = state.Trades.Count, bots = state.Bots.Select(Clone).ToList(), recentTrades = state.Trades.OrderByDescending(t => t.Time).Take(10).ToList() };
    } }
    static PaperBot Clone(PaperBot b) => new() { Id = b.Id, Name = b.Name, Symbol = b.Symbol, Interval = b.Interval, FastPeriod = b.FastPeriod, SlowPeriod = b.SlowPeriod,
        Strategy = b.Strategy, RsiPeriod = b.RsiPeriod, RsiBuy = b.RsiBuy, RsiSell = b.RsiSell, LastRsi = b.LastRsi,
        Allocation = b.Allocation, StartingCapital = b.StartingCapital, Cash = b.Cash, Quantity = b.Quantity, LastPrice = b.LastPrice, Status = b.Status, LastSignal = b.LastSignal, LastCheckAt = b.LastCheckAt, LastProcessedCandle = b.LastProcessedCandle, CreatedAt = b.CreatedAt };
    public PaperBot Create(CreateBotRequest r) { lock (gate) {
        var bot = new PaperBot { Name = r.Name, Symbol = r.Symbol!, Interval = r.Interval!, FastPeriod = r.FastPeriod, SlowPeriod = r.SlowPeriod,
            Strategy = r.Strategy, RsiPeriod = r.RsiPeriod, RsiBuy = r.RsiBuy, RsiSell = r.RsiSell,
            StartingCapital = r.StartingCapital, Cash = r.StartingCapital, Allocation = r.Allocation };
        state.Bots.Add(bot); Save(); return Clone(bot);
    } }
    public PaperBot? SetStatus(Guid id, string status) { lock (gate) {
        var bot = state.Bots.FirstOrDefault(b => b.Id == id); if (bot is null) return null;
        if (bot.Status != status && status == "running") {
            // On resume, start observing from a fresh closed candle. Do not execute
            // a signal that could have happened while the bot was paused.
            bot.LastProcessedCandle = null;
            bot.LastSignal = "Aguardando sincronização";
        }
        bot.Status = status; Save(); return Clone(bot);
    } }
    public void Process(Guid botId, List<Candle> candles, long? observedAtUnix = null) { lock (gate) {
        var bot = state.Bots.FirstOrDefault(b => b.Id == botId);
        if (bot is null || bot.Status != "running") return;
        var now = observedAtUnix ?? DateTimeOffset.UtcNow.ToUnixTimeSeconds();
        var duration = Rules.IntervalSeconds(bot.Interval);
        var closed = MarketService.ClosedCandles(candles, bot.Interval, now);
        var requiredCandles = bot.Strategy == "rsi" ? bot.RsiPeriod + 2 : bot.SlowPeriod + 2;
        if (closed.Count < requiredCandles) return;
        // The still-forming candle's last public trade is only an approximation
        // of an executable current price, but unlike the preceding closed candle's
        // close it can be observed when the bot actually processes the signal.
        var current = candles.LastOrDefault(c => c.Time <= now && c.Time + duration > now);
        if (current != null && current.Close > 0) bot.LastPrice = current.Close;
        else if (bot.LastPrice == 0) bot.LastPrice = closed[^1].Close;
        var currentIndex = closed.Count - 1;
        string? signal;
        if (bot.Strategy == "rsi") {
            // Reuse exactly the same Wilder RSI and crossing rules as the research engine.
            var rsi = QuantIndicators.Rsi(closed, bot.RsiPeriod);
            bot.LastRsi = Math.Round(rsi[currentIndex], 2);
            signal = QuantIndicators.Signals(closed, new QuantConfig(
                Strategy: "rsi", RsiPeriod: bot.RsiPeriod, RsiBuy: bot.RsiBuy, RsiSell: bot.RsiSell))[currentIndex];
        } else {
            var fast = Strategy.Sma(closed, bot.FastPeriod);
            var slow = Strategy.Sma(closed, bot.SlowPeriod);
            signal = Strategy.Crossing(fast, slow, currentIndex);
        }
        if (bot.LastProcessedCandle == null) {
            // Do not retroactively execute a signal that occurred before the bot was started.
            bot.LastProcessedCandle = closed[currentIndex].Time;
            bot.LastSignal = "Monitorando próximo candle";
            bot.LastCheckAt = DateTimeOffset.UtcNow;
            Save();
            return;
        }
        if (closed[currentIndex].Time <= bot.LastProcessedCandle) { bot.LastCheckAt = DateTimeOffset.UtcNow; Save(); return; }
        // Do not book an order if a fresh, observable price is unavailable.
        // Keep this closed candle unprocessed until the current candle appears.
        if (current == null || current.Close <= 0) {
            bot.LastSignal = "Aguardando preço atual";
            bot.LastCheckAt = DateTimeOffset.UtcNow;
            Save();
            return;
        }
        bot.LastProcessedCandle = closed[currentIndex].Time;
        bot.LastCheckAt = DateTimeOffset.UtcNow;
        // A late poll is not equivalent to an order placed at the intended candle
        // transition. Discard stale signals instead of fabricating a historical fill.
        if (now - (closed[currentIndex].Time + duration) > 120) {
            bot.LastSignal = "Sinal expirado; aguardando próximo fechamento";
            Save();
            return;
        }
        bot.LastSignal = signal ?? "Sem novo sinal";
        const decimal feeRate = 0.001m;
        const decimal slippageBps = 5m;
        // 5 bps adverse simulated execution cost. Paper trading does not send orders.
        if (signal == "buy" && bot.Quantity == 0) {
            var price = current.Close * (1 + slippageBps / 10000m);
            var budget = bot.Cash * bot.Allocation / 100;
            var notional = budget / (1 + feeRate); var qty = notional / price; var fee = notional * feeRate;
            bot.Cash -= notional + fee; bot.Quantity += qty;
            state.Trades.Add(new(Guid.NewGuid(), bot.Id, bot.Name, now, "buy", price, qty, fee, notional));
        } else if (signal == "sell" && bot.Quantity > 0) {
            var price = current.Close * (1 - slippageBps / 10000m);
            var notional = bot.Quantity * price; var fee = notional * feeRate;
            state.Trades.Add(new(Guid.NewGuid(), bot.Id, bot.Name, now, "sell", price, bot.Quantity, fee, notional));
            bot.Cash += notional - fee; bot.Quantity = 0;
        }
        Save();
    } }
}

class PaperWorker(IServiceScopeFactory scopeFactory, PaperStore store, ILogger<PaperWorker> logger) : BackgroundService {
    protected override async Task ExecuteAsync(CancellationToken stoppingToken) {
        using var timer = new PeriodicTimer(TimeSpan.FromSeconds(30));
        try {
            do {
                foreach (var bot in store.Bots().Where(b => b.Status == "running")) {
                    try {
                        using var scope = scopeFactory.CreateScope();
                        var market = scope.ServiceProvider.GetRequiredService<MarketService>();
                    var limit = bot.Strategy == "rsi" ? Math.Max(300, bot.RsiPeriod + 5) : Math.Max(160, bot.SlowPeriod + 5);
                    var data = await market.Candles(bot.Symbol, bot.Interval, limit, stoppingToken);
                        store.Process(bot.Id, data);
                    } catch (OperationCanceledException) when (stoppingToken.IsCancellationRequested) { return; }
                    catch (Exception ex) { logger.LogWarning(ex, "Erro ao atualizar o bot {BotId}", bot.Id); }
                }
            } while (await timer.WaitForNextTickAsync(stoppingToken));
        } catch (OperationCanceledException) when (stoppingToken.IsCancellationRequested) {
            // Normal application shutdown while waiting on the periodic timer.
        }
    }
}
