import assert from 'node:assert/strict'
import { chromium } from 'playwright-core'

const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH ?? '/usr/bin/chromium', headless: true, args: ['--no-sandbox', '--disable-dev-shm-usage'] })
const page = await browser.newPage({ viewport: { width: 1440, height: 950 } })
const pageErrors = []
page.on('pageerror', error => pageErrors.push(error.message))
try {
  await page.goto('http://127.0.0.1:5173/', { waitUntil: 'domcontentloaded' })
  await page.getByRole('button', { name: 'Novo bot' }).click()
  assert.equal(await page.locator('.modal select').first().inputValue(), 'rsi')
  assert.equal(await page.getByLabel('Período RSI').inputValue(), '14')
  assert.equal(await page.getByLabel('Compra ao superar').inputValue(), '30')
  assert.equal(await page.getByLabel('Venda ao alcançar').inputValue(), '70')
  await page.locator('.modal').getByRole('button', { name: 'Cancelar' }).click()
  console.log('PASS: formulário de bot RSI com parâmetros 14/30/70, sem criar dados de teste')
  await page.getByRole('button', { name: 'Laboratório', exact: true }).click()
  await page.getByText('Teste RSI, EMA e muito mais').waitFor({ timeout: 15000 })
  const strategySelect = page.locator('.quant-config-body > label.quant-field select').first()
  const options = await strategySelect.locator('option').allTextContents()
  assert(options.some(value => value.includes('RSI')))
  assert(options.some(value => value.includes('EMA')))
  assert(options.some(value => value.includes('ATR')))
  await page.screenshot({ path: 'dist/research-preview.png', fullPage: true })

  await page.getByRole('button', { name: 'Executar backtest' }).click()
  await page.getByText('Validação fora da amostra').waitFor({ timeout: 60000 })
  assert(await page.getByText('Sharpe', { exact: true }).count() > 0)
  console.log('PASS: RSI backtest renderizado com Sharpe e teste fora da amostra')

  await strategySelect.selectOption('ema')
  await page.getByText('Média rápida').waitFor()
  await page.getByRole('button', { name: 'Executar backtest' }).click()
  await page.getByText('Validação fora da amostra').waitFor({ timeout: 60000 })
  console.log('PASS: EMA com parâmetros específicos')

  await page.getByRole('button', { name: /Comparar/ }).first().click()
  await page.getByRole('button', { name: 'Comparar estratégias' }).click()
  await page.getByText('Desempenho fora da amostra').waitFor({ timeout: 60000 })
  assert(await page.getByText('RSI · Força relativa').count() > 0)
  console.log('PASS: comparação de cinco estratégias')

  await page.getByRole('button', { name: 'Análises avançadas' }).click()
  await page.getByRole('button', { name: /Otimizar/ }).first().click()
  await page.getByRole('button', { name: 'Otimizar estratégia' }).click()
  await page.getByText('Configuração selecionada no treino').waitFor({ timeout: 60000 })
  console.log('PASS: otimização com resultado de validação')

  await page.getByRole('button', { name: /Walk-forward/ }).first().click()
  await page.getByRole('button', { name: 'Executar walk-forward' }).click()
  await page.getByText('Resumo walk-forward').waitFor({ timeout: 60000 })
  console.log('PASS: walk-forward e folds')

  await page.getByRole('button', { name: /^Pares/ }).first().click()
  await page.getByRole('button', { name: 'Analisar par Kalman' }).click()
  await page.getByText('Diagnóstico estatístico').waitFor({ timeout: 60000 })
  console.log('PASS: pares Kalman')

  await page.setViewportSize({ width: 430, height: 900 })
  await page.screenshot({ path: 'dist/research-mobile.png', fullPage: true })
  const dimensions = await page.evaluate(() => ({ body: document.documentElement.scrollWidth, view: window.innerWidth }))
  assert(dimensions.body <= dimensions.view + 1, 'Conteúdo ultrapassa a largura de tela no mobile')
  console.log('PASS: layout responsivo')

  assert.deepEqual(pageErrors, [], 'Erro não tratado no navegador')
  console.log('PASS: nenhum erro JavaScript')
} finally {
  await browser.close()
}
