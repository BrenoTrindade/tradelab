# Motor de pesquisa quantitativa — TradeLab

API ASP.NET Core (.NET 8) com cotações públicas **Binance Spot**, backtests e bots exclusivamente simulados. Nenhuma rota aceita credenciais ou envia ordens à corretora.

## Executar

```bash
dotnet run --project TradeLab.Api.csproj
dotnet run --project Specs/TradeLab.Specs.csproj
```

API em `http://localhost:5080` por padrão; para testes isolados, configure `TRADELAB_URLS=http://localhost:5091`. A inicialização **rejeita configurações públicas** como `http://0.0.0.0:5080` ou `http://+:5080`: os endpoints ainda não têm autenticação. Não exponha o serviço diretamente (nem por proxy) sem implementar controles de acesso.

## Pesquisa histórica

`POST /api/research/backtests` com JSON:

```json
{
  "symbol": "BTCUSDT",
  "interval": "1h",
  "fastPeriod": 9,
  "slowPeriod": 21,
  "initialCapital": 10000,
  "feeRate": 0.001,
  "slippageBps": 5,
  "lookbackCandles": 2000,
  "trainPercent": 70
}
```

O servidor baixa até **3.000 candles** (paginação Binance com no máximo 1.000 por solicitação), elimina o candle ainda aberto, ordena cronologicamente os preços e separa **70% para treinamento e 30% para validação**. Essa proporção é configurável entre 50% e 85%. A resposta contém `train`, `test` e `full`, cada uma com estatísticas, curva patrimonial, sinais, ordens e métricas de risco. Inclui as datas `trainEndTime` e `testStartTime` em segundos Unix, além de premissas e advertências.

**Definição da execução:** SMA rápida e lenta usam apenas fechamentos concluídos. Um cruzamento detectado no fechamento do candle `i` gera ordem na **abertura do candle `i+1`**, com slippage adverso: compras usam `open × (1 + bps/10.000)`; vendas, `open × (1 - bps/10.000)`. Aplicam-se taxas por ordem; o backtest investe todo o caixa disponível e opera apenas comprado, sem alavancagem, short ou funding. Os períodos de treinamento e teste possuem carteiras independentes com o mesmo capital inicial. O teste utiliza o histórico anterior somente para aquecer as médias, sem usar dados futuros para a decisão.

**Métricas:** retorno líquido do portfólio, drawdown máximo pelos fechamentos (sem extremos intrabar), win rate de operações encerradas, benchmark buy-and-hold **bruto**; Sharpe anualizado (média dos retornos por candle / desvio padrão amostral × raiz dos períodos por ano), Sortino com desvio inferior em relação ao alvo zero, volatilidade anualizada e Calmar (CAGR / drawdown máximo). Mercado cripto é tratado como 24×7, ano de 365 dias e taxa livre de risco zero. A ausência de volatilidade ou de drawdown produz `null` quando a razão é indefinida. Amostras curtas tornam razões anualizadas pouco confiáveis; a API devolve alertas.

**Limitações da rota legada:** esse split cronológico com parâmetros SMA fixos continua disponível para compatibilidade. Para otimização e walk-forward, use os novos endpoints abaixo. Ajustar parâmetros depois de observar o teste contamina a amostra. A rota legada não simula spread.

## Laboratório quantitativo (versão ampliada)

O contrato novo utiliza um objeto comum `config` com todos os parâmetros da estratégia; campos omitidos recebem valores padrão do servidor. Os backtests são apenas **Spot comprado ou em caixa**, sem margem ou ordens reais.

| Endpoint | Resultado |
| --- | --- |
| `GET /api/research/strategies` | Estratégias cadastradas e descrições |
| `POST /api/research/quant` | Backtest de uma estratégia com treino, teste e curva integral |
| `POST /api/research/compare` | Métricas lado a lado, com o mesmo histórico |
| `POST /api/research/batch` | Até 100 configurações; ranking por treino congelado antes de quatro testes temporais |
| `POST /api/research/optimize` | Seleção automática de hiperparâmetros apenas no treino |
| `POST /api/research/walk-forward` | Otimização repetida com janelas de treino expansivas e validações sucessivas |
| `POST /api/research/pairs` | Regressão de Engle–Granger, ADF aproximado, Kalman causal e backtest long-only |

### Estratégias disponíveis

- `sma`: cruzamento de médias móveis simples (`fastPeriod`, `slowPeriod`).
- `ema`: cruzamento de médias exponenciais, inicializadas pelo primeiro SMA completo.
- `rsi`: RSI de Wilder (`rsiPeriod`, `rsiBuy`, `rsiSell`), entrada quando sai da sobrevenda.
- `mean-reversion`: z-score móvel (`meanPeriod`, `entryZ`, `exitZ`).
- `atr-breakout`: rompe o maior high anterior dos últimos `breakoutPeriod` candles e confirma tendência via EMA lenta; dimensiona risco por ATR e executa stop.
- `pairs-kalman`: comparador de dois ativos com regressão e filtro de Kalman. Compra somente o **ativo base** quando seu resíduo padronizado fica relativamente baixo, sem abrir short no ativo de referência. Não é uma estratégia de arbitragem neutra ao mercado.

Exemplo funcional de pesquisa:

```bash
curl -X POST http://localhost:5080/api/research/quant -H 'Content-Type: application/json' -d '{
  "symbol": "BTCUSDT", "interval": "4h", "lookbackCandles": 1500, "trainPercent": 70,
  "config": {
    "strategy": "ema", "fastPeriod": 9, "slowPeriod": 34,
    "initialCapital": 10000, "feeRate": 0.001,
    "spreadBps": 5, "slippageBps": 5,
    "variableSpread": true, "spreadVolatilityFactor": 0.04,
    "useAtrSizing": false, "atrPeriod": 14, "atrMultiplier": 2.5, "riskPercent": 1
  }
}'
```

As séries são OHLCV públicos da Binance; consulta com paginação até 3.000 barras, desprezando candles ainda em formação. O relatório contém `config`, `train`, `test`, `full`, `assumptions`, `warnings` e `provenance` com SHA256 do dataset de candles fechados, período e versão do motor para auditoria. Cada amostra traz `stats`, `risk`, `equityCurve`, `trades`, `signals`, `execution`, intervalo e contagem de candles.

**Execução e custos.** Um sinal no fechamento gera ordem na abertura da barra seguinte. Compra usa `open × (1 + slippage + metadeSpread)`; venda faz o contrário, tudo em pontos-base/10.000. Taxas são debitadas separadamente. O spread dinâmico **é sintético**, obtido a partir do true range do **candle anterior** vezes `spreadVolatilityFactor`, somado ao spread base e limitado a 200 bps. Não se trata de cotação bid/ask histórica real. A profundidade do livro e a latência de execução não são modeladas. O tamanho da posição por ATR limita o prejuízo *estimado* a `riskPercent` do caixa ao stop inicial, mas gaps e execução podem aumentar a perda. Stops conhecidos antes da abertura podem executar no open se houver gap; caso contrário, o motor assume execução no nível do stop ao tocar a mínima da barra. Não há custos de funding nem de empréstimo por não haver short.

**Otimização.** O backend escolhe, entre grades pequenas e explícitas (até 30 candidatos), a configuração com maior retorno, Sharpe ou Calmar **apenas na amostra de treino**. Exige pelo menos dois trades encerrados para pontuar; sem candidatos válidos, preserva a configuração original e emite alerta. A configuração selecionada é então avaliada sem ajustes no teste cronológico separado. Isso reduz vazamento temporal, mas não elimina viés de seleção por múltiplos testes ou mudança de regime.

**Walk-forward.** `initialTrainPercent` (50–85%), `folds` (2–8) e `objective` controlam a sequência. O treino se expande até cada fold; o otimizador observa **somente** esse prefixo e executa a configuração em barras posteriores nunca utilizadas naquela seleção. Os folds fora da amostra não se sobrepõem; a carteira é reiniciada em caixa no início de cada fold. O relatório apresenta cada fold, métricas, parâmetros e um retorno hipotético composto entre os resultados independentes. Cada fold precisa de ao menos 45 barras de validação. Isso é walk-forward baseado em treino expansivo, não uma previsão.

**Ranking em lote.** `POST /api/research/batch` recebe `symbol`, `interval`, `lookbackCandles` (1200–3000), `trainPercent` (55–70), `folds` (3–4), `maxCandidates` (20–100), `objective` (`sharpe`, `return` ou `calmar`) e `config` com capital e custos. Usa cinco grades fixas do otimizador, combinando diferentes configurações SMA, EMA, RSI, reversão à média e ATR (87 variantes únicas com o template padrão). Cada candidato recebe uma nota calculada **apenas no treino**, exigindo ao menos 4 operações fechadas; somente depois da ordenação são avaliadas as janelas OOS não sobrepostas, com os mesmos parâmetros fixos e sinais causais. Cada janela começa com capital independente. O resultado inclui retorno composto hipotético, pior janela, drawdown máximo, Sharpe mediano, operações e contagem de janelas positivas. `consistency: stable` é uma **triagem indicativa**, não uma seleção validada: ler vários resultados OOS e escolher uma configuração também introduz viés. Exige-se um período prospectivo não utilizado para confirmar qualquer hipótese.

**Cointegração e Kalman.** `/api/research/pairs` recebe `symbol`, `pairedSymbol`, `interval`, `lookbackCandles`, `trainPercent` e `config: {"strategy":"pairs-kalman","meanPeriod":60,"entryZ":2,"exitZ":0.5}`. Os candles de ambos ativos são alinhados por timestamp. O diagnóstico Engle–Granger ajusta OLS dos log-fechamentos **somente no treino** e apresenta o t de ADF com uma defasagem. O limite -3,34 é meramente indicativo, sem p-valor calibrado; não substitui verificar ordem de integração e estabilidade. O filtro de Kalman atualiza intercepto/beta causalmente a cada candle fechado, calculando z-score de inovações contra resíduos **anteriores**. A operação simulada permanece long-only no ativo base e o segundo ativo funciona como referência relativa.

**Interpretação:** Sharpe, Sortino, Calmar e volatilidade anualizados usam convenção cripto 365 dias/24 horas e taxa livre de risco zero. Razões indefinidas retornam `null`. Win rate conta somente operações encerradas; posição ainda aberta entra no patrimônio, mas não no win rate. O benchmark buy-and-hold é bruto, enquanto a estratégia tem custos. Reproduzir uma execução exige comparar também o SHA256 do histórico — a última barra da Binance pode mudar. Observação de resultados fora da amostra e escolha humana repetida geram novo sobreajuste.

## Paper trading

O endpoint `POST /api/bots` aceita `strategy: "sma" | "rsi"`. Para `rsi`, acrescente `rsiPeriod: 14`, `rsiBuy: 30` e `rsiSell: 70`. Esses são os mesmos sinais do motor `QuantIndicators.Signals`: compra ao recuperar acima de 30; venda ao cruzar 70, se existir uma posição. O último RSI calculado apenas com candles fechados é exposto no campo `lastRsi`, além do `lastCheckAt` e do candle de sincronização.

O worker executa a cada 30 segundos; somente candles concluídos geram sinais. Após a primeira sincronização, ele marca o patrimônio com o último preço publicado do candle ainda em formação e, se encontrar um sinal recém-confirmado, simula a ordem nesse preço observado, com **taxa de 0,1% e slippage adverso de 5 bps**. Uma ordem fica registrada no instante da consulta, e não retroativamente na hora do fechamento anterior. Sinais mais antigos que 120 segundos são descartados. Ao retomar um bot pausado, a primeira consulta apenas sincroniza o histórico. Não há stop de proteção no bot RSI e seu uso fica restrito a simulação.

O estado fica em `server/data/paper-state.json` (ignorado no Git) e é salvo com substituição atômica do arquivo.

## Verificações

`Specs/` contém um console com 17 testes determinísticos sem pacotes NuGet adicionais. Eles verificam a abertura do candle seguinte, custos adversos, ausência de lookahead, divisão cronológica, ratios indefinidos, execução/retomada de bots, negociação simulada RSI sem duplicação, RSI/EMA, spread variável causal, stop ATR, otimização restrita ao treino, ranking em lote imune a mudanças nos preços futuros, folds OOS sem sobreposição, Kalman e regressão.
