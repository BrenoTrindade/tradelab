# TradeLab — laboratório de trading automatizado

Aplicação experimental para analisar o mercado BTC/USDT Spot, criar estratégias, executar backtests e observar bots com capital **100% fictício**. A interface oferece quatro espaços: **Início**, **Laboratório**, **Agentes de pesquisa** e **Meus bots**.

## O que a primeira versão faz

- Lê candles públicos da Binance e apresenta um gráfico de mercado; o endpoint não precisa de credenciais.
- Analisa estratégias **SMA, EMA, RSI, reversão à média, rompimento ATR** e **pares Kalman** no Laboratório.
- Executa backtests com taxas, spread sintético e slippage simulados; gera ordens na abertura após o candle que gerou o sinal.
- Separa treino e teste cronologicamente; mostra retorno, drawdown, Sharpe, Sortino, Calmar, volatilidade, taxa de acerto e comparação com compra e manutenção.
- O Laboratório oferece **comparação de cinco estratégias, Ranking em lote de dezenas de combinações, otimização de parâmetros, walk-forward e estudo de pares**. Consulte premissas no [manual técnico do motor](server/README.md).
- O painel **Agentes de pesquisa** executa uma pesquisa em lote e interpreta a mesma resposta através de três leituras determinísticas: **Explorador** (treinamento), **Validador** (OOS) e **Risco** (drawdown/custos). Esses componentes **não são LLMs nem IA autônoma**; não criam, alteram ou iniciam bots e não têm acesso a ordens reais.
- Permite criar, iniciar, pausar e retomar **bots SMA e RSI** em paper trading, com saldo, posições e histórico fictícios. As demais estratégias continuam disponíveis no laboratório de pesquisa.
- Mantém o modo de operação **paper**. Não existe integração para enviar ordens com dinheiro real nesta versão.

## Experiência de uso e interface

O frontend utiliza **React, Mantine 9, Lucide e Lightweight Charts**. O arquivo `client/src/design-system.css` centraliza tokens e estilos de cartões, campos, tabelas, modais e navegação responsiva. O tema Mantine é configurado em `client/src/main.tsx`; as páginas compartilham a mesma tipografia, paleta clara e estados de interface.

**Fluxo para começar:** na página **Início**, siga as três etapas: **Testar uma ideia** (Laboratório), **Analisar resultados** (Agentes) e **Acompanhar um bot** (Meus bots). Os modos e parâmetros mais complexos ficam em seções recolhíveis. Os indicadores mostram explicações curtas; abrir e fechar essas seções **não altera o cálculo do motor**.

**Agentes:** abra **Agentes → Iniciar pesquisa**. Uma chamada `POST /api/research/batch` consulta o motor com BTC/USDT 4h, 2.400 candles, 60% de treino e quatro janelas OOS. As três leituras usam exatamente o mesmo relatório, com números verificáveis e SHA256 do conjunto de candles. **Nenhum agente aprende sozinho, conversa com um modelo de linguagem ou opera fundos**. A seleção de estratégias após observar o teste OOS ainda exige validação prospectiva nova.

## Pré-requisitos

- Node.js 20.19+ (ou 22.12+) e npm.
- SDK .NET 8.
- Internet para obter os preços históricos públicos.

## Segurança e privacidade

- A API **não tem autenticação** e **bloqueia inicialização em interfaces de rede públicas**: só permite endereços de loopback (`localhost`, `127.0.0.1` e `::1`). É uma aplicação de pesquisa local, **não está pronta para ser publicada como serviço na internet**.
- Não execute o Vite com `--host 0.0.0.0`, nem configure um proxy público para a API. Para acesso remoto no futuro, será necessário autenticação e autorização, HTTPS, limitação de requisições e controle de execução dos bots.
- O estado dos bots em `server/data/` permanece local e está ignorado pelo Git; arquivos `.env`, chaves e certificados também estão ignorados.
- A interface usa fontes do sistema e não precisa consultar provedores externos de fontes; dados de mercado são buscados no backend pela API pública da Binance.
- Não existem ordens reais nesta versão, nem integração com chaves de negociação.
- Para verificar localmente: execute `npm ci && npm run lint && npm run build && npm audit --audit-level=moderate` em `client/` e `dotnet run --project server/Specs/TradeLab.Specs.csproj` na raiz. Para os testes de navegador, inicie frontend e backend e execute `npm run test:smoke` em `client/`. Não há execução automática no GitHub Actions.

## Iniciar localmente

Em um terminal:

```bash
cd server
dotnet run
```

Em outro terminal:

```bash
cd client
npm install
npm run dev
```

Acesse **http://localhost:5173**. O frontend redireciona `/api` para a API em **http://localhost:5080**.

## Mostrar na rede local (somente demonstração)

O backend permanece restrito a `127.0.0.1:5080`. Um gateway Node, que
serve o frontend compilado e encaminha chamadas `/api`, permite uma
apresentação protegida por senha na **rede privada**, sem publicar a API na
internet. O gateway bloqueia alterações nos bots simulados, mas permite
pesquisas e backtests.

1. Inicie a API em loopback: `TRADELAB_URLS=http://127.0.0.1:5080 dotnet run --project server/TradeLab.Api.csproj`.
2. Compile o frontend: `cd client && npm run build`.
3. Descubra o IPv4 privado do PC com `ip -4 -br addr` (por exemplo, `192.168.15.3`).
4. Inicie o gateway na pasta `client` com uma senha temporária de pelo menos 12 caracteres:

   ```bash
   TRADELAB_LAN_HOST=192.168.15.3 \
     TRADELAB_LAN_PASSWORD='crie-uma-senha-temporaria' npm run serve:lan
   ```

5. Pelo celular conectado à mesma rede, abra `http://192.168.15.3:5180`.
   Informe usuário `demo` e a senha configurada. Ajuste o endereço ao IP real.

O firewall Linux deve permitir TCP 5180 **somente da sua sub-rede**, nunca
globalmente. Exemplo para uma rede `192.168.15.0/24` usando UFW:
`sudo ufw allow from 192.168.15.0/24 to 192.168.15.3 port 5180 proto tcp`.
Para revogar depois, execute `sudo ufw delete allow from 192.168.15.0/24 to 192.168.15.3 port 5180 proto tcp`.

**Importante:** a conexão é HTTP, sem criptografia; use apenas em um Wi-Fi/LAN
confiável e nunca encaminhe a porta pelo roteador. Pare o gateway após mostrar
o aplicativo. O serviço não sobe automaticamente depois de desligar o PC.

## API

| Método | Caminho | Finalidade |
| --- | --- | --- |
| GET | `/api/market/candles?symbol=BTCUSDT&interval=1h&limit=400` | Histórico de preços OHLCV |
| GET | `/api/overview` | Resumo da carteira simulada |
| GET | `/api/bots` | Bots simulados |
| POST | `/api/bots` | Criação de bot simulado |
| PATCH | `/api/bots/{id}/status` | Pausar/retomar bot |
| GET | `/api/trades` | Histórico de operações fictícias |
| POST | `/api/backtests` | Simular estratégia de cruzamento SMA |
| GET | `/api/research/strategies` | Estratégias disponíveis |
| POST | `/api/research/quant` | Backtest de SMA, EMA, RSI, reversão e ATR; treino/teste |
| POST | `/api/research/compare` | Comparar estratégias fora da amostra |
| POST | `/api/research/batch` | Varredura determinística de até 100 configurações; ranking exclusivo do treino e folds OOS |
| POST | `/api/research/optimize` | Otimizar parâmetros apenas com dados de treino |
| POST | `/api/research/walk-forward` | Validação temporal em folds sucessivos |
| POST | `/api/research/pairs` | Pesquisa de pares com diagnóstico aproximado e Kalman |

## Como usar o Laboratório

1. Na barra lateral, entre em **Laboratório**.
2. Escolha uma aba: **Backtest**, **Comparar**, **Ranking em lote**, **Otimizar**, **Walk-forward** ou **Pares**.
3. Para pesquisar **RSI**, escolha essa estratégia e ajuste período, limite de compra e limite de venda. Para **EMA**, selecione médias exponenciais; para ATR, configure rompimento, stop e risco.
4. Escolha o par (BTC/USDT, ETH/USDT ou SOL/USDT), intervalo e quantidade de candles; clique em executar.
5. Confira principalmente a aba **Teste fora da amostra**, os custos, o drawdown e as advertências do motor.

### Comparar dezenas de configurações no Bitcoin

1. Abra **Laboratório → Ranking em lote**. O padrão é **BTC/USDT, 4h, 2.400 candles, treino 60%, quatro janelas OOS**.
2. Clique em **Executar comparação em lote**. O backend prepara até 100 configurações de SMA, EMA, RSI, reversão à média e rompimento ATR. A grade padrão contém 87 combinações distintas.
3. O ranking é definido **apenas pelos dados de treinamento**, usando Sharpe, retorno ou Calmar, exigindo ao menos quatro trades fechados. As janelas posteriores não alteram a ordem do ranking.
4. Filtre por família e estabilidade; selecione uma configuração para ver retornos, drawdown, Sharpe e número de trades em cada janela posterior.
5. O rótulo **Consistência indicativa** exige trades suficientes, pelo menos 75% das janelas positivas, pior janela de pelo menos −8%, drawdown OOS máximo de 25%, retorno composto positivo e Sharpe mediano positivo. São **critérios heurísticos**, não evidência de lucro futuro.

**Limite metodológico:** inspecionar dezenas de resultados OOS e escolher um deles contamina a independência desses dados para decisões futuras. Depois da pesquisa, uma estratégia selecionada precisa ser validada em **dados novos e realmente não utilizados**, por exemplo paper trading prospectivo. As carteiras de cada janela começam em caixa; o retorno composto é hipotético.

## Monitorar o RSI em dados ao vivo (somente simulação)

1. Na barra lateral, abra **Meus bots** → **Criar bot**, escolha **RSI**.
2. Configure **BTC/USDT, 4h, RSI 14, compra 30, venda 70**, capital fictício de 10.000 USDT e alocação de 100%.
3. Após criar, clique em **Iniciar bot**. O worker sincroniza o histórico ao ligar, sem realizar operações retroativas.
4. O card mostra o RSI do último candle concluído, o último preço observado, o estado do bot e o próximo fechamento. A cada 30 segundos, o backend consulta os dados públicos da Binance. A operação simulada só é considerada se um candle recém-fechado gerar sinal válido; o preenchimento considera taxa de 0,1% e slippage de 5 bps.
5. Use **Pausar bot** para interromper novas operações. A API precisa continuar rodando; o navegador pode ser fechado.

Em RSI 4h, pode demorar dias para aparecer uma compra ou venda. **Não há envio de ordens reais.** O modo atual não modela book real de ofertas ou proteção de risco adequada para investimento.

## Verificação

Na pasta `client`, execute `npm run build`, `npm run lint` e, com API/frontend em execução, `npm run test:smoke`. O teste usa Chromium instalado no sistema e percorre RSI, EMA, comparação, ranking em lote, otimização, walk-forward e Kalman pelo navegador.

Na pasta `server`, execute `dotnet run --project Specs/TradeLab.Specs.csproj` para validar o motor com casos determinísticos.

## Observações e limitações

O modo de paper trading não reproduz completamente as condições de execução reais. O Laboratório modela taxas, spread **aproximado** e slippage, mas não reconstitui o livro de ofertas e a latência. O backtest histórico não prevê lucro futuro. O motor evita usar informações futuras do candle para gerar um sinal, mas a execução e os resultados permanecem aproximados. Antes de qualquer integração com ordens reais, serão necessários testes de robustez, controles rígidos de risco, proteção de credenciais e reconciliação de ordens e saldos.

Esta aplicação é experimental e não constitui recomendação de investimento.
