import assert from 'node:assert/strict'
import { chromium } from 'playwright-core'

const browser = await chromium.launch({
  executablePath: process.env.CHROMIUM_PATH ?? '/usr/bin/chromium',
  headless: true, args: ['--no-sandbox', '--disable-dev-shm-usage'],
})
const page = await browser.newPage({ viewport: { width: 1440, height: 930 } })
const pageErrors = []
page.on('pageerror', error => pageErrors.push(error.message))
try {
  await page.goto('http://127.0.0.1:5173/', { waitUntil: 'domcontentloaded' })
  await page.getByRole('button', { name: 'Laboratório', exact: true }).click()
  await page.getByRole('button', { name: /Ranking em lote/ }).click()
  await page.getByRole('heading', { name: 'Varredura de parâmetros' }).waitFor()
  assert((await page.locator('.batch-title p').textContent()).includes('cinco famílias'))
  assert.equal(await page.locator('.batch-form select').first().inputValue(), 'BTCUSDT')
  assert.equal(await page.locator('.batch-form select').nth(1).inputValue(), '4h')

  await page.getByRole('button', { name: 'Executar comparação em lote' }).click()
  await page.getByRole('heading', { name: 'Ranking por desempenho no treinamento' }).waitFor({ timeout: 90000 })
  const rows = page.locator('.batch-table tbody tr')
  assert.equal(await rows.count(), 20)
  const stats = await page.locator('.batch-stats strong').allTextContents()
  const count = Number(stats[0])
  assert(count >= 60 && count <= 90, 'Grade real deve conter dezenas de configurações')
  await page.getByRole('button', { name: 'Mostrar mais', exact: false }).click()
  assert.equal(await rows.count(), 40)

  await rows.first().locator('button').first().click()
  await page.getByText('DETALHES · TREINO #1').waitFor()
  assert.equal(await page.locator('.batch-fold').count(), 4)
  console.log('PASS: lote, ranking por treino e quatro janelas OOS')

  await page.locator('.batch-filters select').first().selectOption('rsi')
  assert((await rows.count()) > 0)
  assert((await page.locator('.batch-strategy').allTextContents()).every(text => text.includes('RSI')))
  await page.locator('.batch-filters select').first().selectOption('all')
  await page.locator('.batch-filters select').nth(1).selectOption('stable')
  console.log('PASS: filtros por família e consistência')

  await page.setViewportSize({ width: 430, height: 900 })
  await page.screenshot({ path: 'dist/batch-mobile.png', fullPage: true })
  const dimensions = await page.evaluate(() => ({
    document: document.documentElement.scrollWidth, viewport: window.innerWidth,
  }))
  assert(dimensions.document <= dimensions.viewport + 1, 'Layout mobile não deve rolar horizontalmente')
  console.log('PASS: ranking responsivo')
  assert.deepEqual(pageErrors, [], 'Nenhum erro não tratado no navegador')
  console.log('PASS: sem erros de JavaScript')
} finally {
  await browser.close()
}
