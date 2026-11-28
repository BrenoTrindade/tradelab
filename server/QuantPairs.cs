// Pesquisa de relação estatística entre dois criptoativos. O modelo de negociação
// é deliberadamente long-only no ativo base: não simula uma perna vendida inexistente
// no Spot. Kalman e estatística Engle-Granger são diagnósticos, não prova de arbitragem.
record QuantPairsRequest(
    string? Symbol = "BTCUSDT", string? PairedSymbol = "ETHUSDT",
    string? Interval = "4h", int LookbackCandles = 1500, int TrainPercent = 70,
    QuantConfig? Config = null);

record QuantPairDiagnostics(
    string Method, string DataTransformation,
    int TrainObservations, double? ReturnCorrelation,
    double? EngleGrangerIntercept, double? EngleGrangerBeta,
    double? AdfLag1TStatistic, double? ApproximateFivePercentCriticalValue,
    bool? StationaritySuggested,
    string Interpretation);

record QuantPairSpread(long Time, double? ZScore, double HedgeRatio,
    double Residual, decimal BaseClose, decimal ReferenceClose);

record QuantPairsReport(
    string Symbol, string PairedSymbol, string Interval,
    int AvailableClosedCandles, QuantPairDiagnostics Diagnostics,
    QuantReport Research, List<QuantPairSpread> Spreads, string[] Warnings);

static class QuantPairs {
    public static QuantPairsReport Run(List<Candle> first, List<Candle> second,
        string symbol, string pairedSymbol, string interval, QuantPairsRequest request) {
        if (symbol == pairedSymbol)
            throw new ArgumentException("Pares requerem dois símbolos diferentes.");
        var cfg = request.Config ?? new QuantConfig(Strategy: "pairs-kalman", MeanPeriod: 60);
        if (cfg.Strategy != "pairs-kalman")
            throw new ArgumentException("Use strategy = pairs-kalman para pesquisar dois ativos.");
        QuantRules.Validate(cfg);
        var reference = second.ToDictionary(c => c.Time);
        var aligned = first.Where(c => reference.ContainsKey(c.Time)).ToList();
        var compared = aligned.Select(c => reference[c.Time]).ToList();
        if (aligned.Count < 400)
            throw new ArgumentException("Há menos de 400 candles sincronizados entre os ativos.");
        var split = (int)Math.Floor(aligned.Count * request.TrainPercent / 100m);
        if (split < 210 || aligned.Count - split < 90)
            throw new ArgumentException("Histórico sincronizado insuficiente para treino/teste.");

        var y = aligned.Select(c => Math.Log((double)c.Close)).ToArray();
        var x = compared.Select(c => Math.Log((double)c.Close)).ToArray();
        var (alpha, beta) = Ols(y.Take(split).ToArray(), x.Take(split).ToArray());
        double? adf = null;
        if (alpha.HasValue && beta.HasValue) {
            var residuals = new double[split];
            for (int i = 0; i < split; i++)
                residuals[i] = y[i] - alpha.Value - beta.Value * x[i];
            adf = AdfLag1(residuals);
        }
        var returnsY = Enumerable.Range(1, split - 1)
            .Select(i => y[i] - y[i - 1]).ToArray();
        var returnsX = Enumerable.Range(1, split - 1)
            .Select(i => x[i] - x[i - 1]).ToArray();
        var corr = Correlation(returnsY, returnsX);
        var diagnostics = new QuantPairDiagnostics("Engle-Granger (OLS + ADF lag 1)",
            "logaritmo dos fechamentos", split, corr, alpha, beta,
            adf, -3.34, adf.HasValue ? adf.Value < -3.34 : null,
            "Corte -3,34 apenas indicativo para Engle-Granger com constante; sem p-valor calibrado nem teste de I(1) para cada série. Não demonstra cointegração.");

        var (signals, spreads) = KalmanSignals(aligned, compared, cfg);
        var report = QuantLab.WithSignals(aligned, symbol, interval,
            request.LookbackCandles, request.TrainPercent, cfg, signals);
        var warnings = report.Warnings.Concat([
            "Estratégia Spot long-only no ativo base: o par é uma referência; não há short/hedge nem neutralidade de mercado.",
            "Engle-Granger é triagem estatística. Requer confirmação com testes de raízes unitárias, múltiplas amostras e custos.",
            "O filtro de Kalman usa parâmetros de ruído fixos e só pode observar candles já fechados.",
            "Os pares são sincronizados pela abertura dos candles; barras sem correspondente são excluídas."
        ]).ToArray();
        return new(symbol, pairedSymbol, interval, aligned.Count, diagnostics,
            report, spreads, warnings);
    }

    public static (string?[] Signals, List<QuantPairSpread> Spreads) KalmanSignals(
        IReadOnlyList<Candle> baseCandles, IReadOnlyList<Candle> referenceCandles,
        QuantConfig cfg) {
        if (baseCandles.Count != referenceCandles.Count)
            throw new ArgumentException("Séries precisam ter quantidades iguais.");
        var signals = new string?[baseCandles.Count];
        var spreads = new List<QuantPairSpread>(baseCandles.Count);
        if (baseCandles.Count == 0) return (signals, spreads);

        // Observation y_t = intercept_t + beta_t * x_t + noise.
        // Random-walk states; innovations are recorded BEFORE updating with y_t.
        // Sizing is entirely in the quoted base asset, no synthetic short.
        var beta = 1d;
        var intercept = Math.Log((double)baseCandles[0].Close) -
            Math.Log((double)referenceCandles[0].Close);
        double p00 = 0.5, p01 = 0, p11 = 0.0025;
        const double processVarIntercept = 0.0000005;
        const double processVarSlope = 0.00000005;
        const double observationVar = 0.00001;
        var innovations = new List<double>(baseCandles.Count);
        double? priorZ = null;
        for (int i = 0; i < baseCandles.Count; i++) {
            var c = baseCandles[i];
            var r = referenceCandles[i];
            if (c.Time != r.Time || c.Close <= 0 || r.Close <= 0)
                throw new ArgumentException("Preços/sincronização inválidos no par.");
            double y = Math.Log((double)c.Close), x = Math.Log((double)r.Close);
            p00 += processVarIntercept;
            p11 += processVarSlope;
            var residual = y - intercept - beta * x;

            double? z = null;
            // Previous errors only: even a sudden current outlier cannot change
            // its own reference mean and variance.
            if (innovations.Count >= cfg.MeanPeriod) {
                var history = innovations.Skip(innovations.Count - cfg.MeanPeriod).ToArray();
                var mean = history.Average();
                var variance = history.Sum(v => Math.Pow(v - mean, 2)) / (history.Length - 1);
                if (variance > 1e-12) z = (residual - mean) / Math.Sqrt(variance);
            }
            if (z.HasValue && priorZ.HasValue) {
                if (priorZ.Value > -(double)cfg.EntryZ && z.Value <= -(double)cfg.EntryZ)
                    signals[i] = "buy";
                else if (priorZ.Value < -(double)cfg.ExitZ && z.Value >= -(double)cfg.ExitZ)
                    signals[i] = "sell";
            }
            if (z.HasValue) priorZ = z;
            spreads.Add(new(c.Time, z.HasValue && double.IsFinite(z.Value)
                ? Math.Round(z.Value, 4) : null, Math.Round(beta, 6),
                Math.Round(residual, 8), c.Close, r.Close));
            innovations.Add(residual);

            // Kalman update from the closed candle, valid only for the NEXT signal.
            var s = p00 + 2 * p01 * x + p11 * x * x + observationVar;
            if (s <= 1e-16) continue;
            var k0 = (p00 + p01 * x) / s;
            var k1 = (p01 + p11 * x) / s;
            intercept += k0 * residual;
            beta += k1 * residual;
            var new00 = p00 - k0 * (p00 + p01 * x);
            var new01a = p01 - k0 * (p01 + p11 * x);
            var new01b = p01 - k1 * (p00 + p01 * x);
            var new11 = p11 - k1 * (p01 + p11 * x);
            p00 = Math.Max(1e-12, new00);
            p01 = (new01a + new01b) / 2;
            p11 = Math.Max(1e-12, new11);
        }
        return (signals, spreads);
    }

    public static (double? Intercept, double? Beta) Ols(double[] y, double[] x) {
        if (y.Length != x.Length || y.Length < 3) return (null, null);
        var xm = x.Average();
        var ym = y.Average();
        var cov = 0d; var variance = 0d;
        for (int i = 0; i < x.Length; i++) {
            cov += (x[i] - xm) * (y[i] - ym);
            variance += (x[i] - xm) * (x[i] - xm);
        }
        if (variance < 1e-15) return (null, null);
        var beta = cov / variance;
        return (ym - beta * xm, beta);
    }

    public static double? Correlation(double[] x, double[] y) {
        if (x.Length != y.Length || x.Length < 3) return null;
        var (a, b) = Ols(y, x);
        if (!a.HasValue || !b.HasValue) return null;
        var xm = x.Average();
        var ym = y.Average();
        var covariance = x.Select((v, i) => (v - xm) * (y[i] - ym)).Sum();
        var sx = Math.Sqrt(x.Sum(v => (v - xm) * (v - xm)));
        var sy = Math.Sqrt(y.Sum(v => (v - ym) * (v - ym)));
        return sx > 1e-12 && sy > 1e-12
            ? Math.Round(covariance / (sx * sy), 4) : null;
    }

    // ADF(1) auxiliary regression: Δu_t = α + γ u_{t-1} + δ Δu_{t-1} + ε_t.
    // Returns t(γ). We DO NOT expose a p-value because Engle-Granger has special
    // finite-sample critical values and needs series integration-order checks.
    public static double? AdfLag1(IReadOnlyList<double> residual) {
        var n = residual.Count;
        if (n < 30) return null;
        var xtx = new double[3, 3];
        var xty = new double[3];
        var rows = new List<(double[] X, double Y)>();
        for (int i = 2; i < n; i++) {
            double[] x = [1, residual[i - 1], residual[i - 1] - residual[i - 2]];
            double y = residual[i] - residual[i - 1];
            rows.Add((x, y));
            for (var a = 0; a < 3; a++) {
                xty[a] += x[a] * y;
                for (var b = 0; b < 3; b++) xtx[a, b] += x[a] * x[b];
            }
        }
        var inverse = Invert3(xtx);
        if (inverse == null) return null;
        var coef = new double[3];
        for (var a = 0; a < 3; a++)
            for (var b = 0; b < 3; b++) coef[a] += inverse[a, b] * xty[b];
        var squaredResidual = rows.Sum(row =>
            Math.Pow(row.Y - row.X[0] * coef[0] - row.X[1] * coef[1] - row.X[2] * coef[2], 2));
        var seSq = squaredResidual / (rows.Count - 3) * inverse[1, 1];
        if (seSq <= 1e-16) return null;
        var t = coef[1] / Math.Sqrt(seSq);
        return double.IsFinite(t) ? Math.Round(t, 4) : null;
    }

    static double[,]? Invert3(double[,] source) {
        double[,] a = new double[3, 6];
        for (int i = 0; i < 3; i++) {
            for (int j = 0; j < 3; j++) a[i, j] = source[i, j];
            a[i, 3 + i] = 1;
        }
        for (int i = 0; i < 3; i++) {
            var pivot = i;
            for (var row = i + 1; row < 3; row++)
                if (Math.Abs(a[row, i]) > Math.Abs(a[pivot, i])) pivot = row;
            if (Math.Abs(a[pivot, i]) < 1e-12) return null;
            if (pivot != i)
                for (int col = 0; col < 6; col++)
                    (a[i, col], a[pivot, col]) = (a[pivot, col], a[i, col]);
            var norm = a[i, i];
            for (int col = 0; col < 6; col++) a[i, col] /= norm;
            for (int row = 0; row < 3; row++) {
                if (row == i) continue;
                var factor = a[row, i];
                for (int col = 0; col < 6; col++) a[row, col] -= factor * a[i, col];
            }
        }
        double[,] inv = new double[3, 3];
        for (int i = 0; i < 3; i++)
            for (int j = 0; j < 3; j++) inv[i, j] = a[i, 3 + j];
        return inv;
    }
}
