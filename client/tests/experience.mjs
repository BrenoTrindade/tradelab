import assert from 'node:assert/strict'
import { chromium } from 'playwright-core'

// Teste de experiência: não cria bots, não altera estado e não envia ordens.
const browser = await chromium.launch({
  executablePath: process.env.CHROMIUM_PATH ?? '/usr/bin/chromium',
  headless: true, args: ['--no-sandbox', '--disable-dev-shm-usage'],
})

try {
  const page = await browser.newPage({ viewport: { width: 1366, height: 900 } })
  const errors = []
  const unsafeRequests = []
  page.on('pageerror', error => errors.push(error.message))
  page.on('request', request => {
    if (request.url().includes('/api/bots') && ['POST', 'PATCH', 'DELETE'].includes(request.method())) {
      unsafeRequests.push(request.url())
    }
  })
  await page.goto('http://127.0.0.1:5173/', { waitUntil: 'domcontentloaded' })
  await page.getByRole('heading', { name: 'Aprenda fazendo, do seu jeito.' }).waitFor()
  assert.equal(await page.getByRole('button', { name: 'Início', exact: true }).getAttribute('aria-current'), 'page')
  console.log('PASS: navegação e orientação inicial')

  await page.getByRole('button', { name: 'Laboratório', exact: true }).click()
  await page.getByRole('heading', { name: 'Comece por um teste simples' }).waitFor()
  assert.equal(await page.locator('.quant-more-settings').getAttribute('open'), null)
  await page.locator('.quant-more-settings summary').click()
  assert.notEqual(await page.locator('.quant-more-settings').getAttribute('open'), null)
  await page.getByRole('button', { name: 'Análises avançadas' }).click()
  await page.getByRole('button', { name: /Otimizar/ }).waitFor()
  await page.getByRole('button', { name: /Ranking em lote/ }).click()
  await page.getByRole('heading', { name: 'Varredura de parâmetros' }).waitFor()
  assert.equal(await page.locator('.batch-advanced').getAttribute('open'), null)
  await page.locator('.batch-advanced summary').click()
  assert.notEqual(await page.locator('.batch-advanced').getAttribute('open'), null)
  console.log('PASS: detalhes avançados disponíveis sem sobrecarregar a tela')

  await page.getByRole('button', { name: 'Agentes', exact: true }).click()
  await page.getByRole('heading', { name: 'Agentes de pesquisa' }).waitFor()
  await page.getByText('São análises determinísticas, baseadas em regras.').waitFor()
  await page.getByRole('button', { name: 'Iniciar pesquisa' }).click()
  await page.locator('.aw-agent-card').first().getByText(/78|configurações|SMA|EMA/).first().waitFor({ timeout: 60000 })
  assert.equal(await page.locator('.aw-agent-card').count(), 3)
  console.log('PASS: agentes de pesquisa usam resultados reais e deixam claras as limitações')

  await page.getByRole('button', { name: 'Meus bots', exact: true }).click()
  await page.getByRole('button', { name: 'Novo bot' }).click()
  await page.locator('.modal select').first().selectOption('sma')
  await page.getByLabel('SMA rápida').fill('30')
  await page.getByLabel('SMA lenta').fill('21')
  await page.getByRole('button', { name: 'Criar bot de simulação' }).click()
  await page.getByText('A média rápida precisa ser menor que a média lenta.').waitFor()
  await page.getByRole('button', { name: 'Cancelar' }).click()
  console.log('PASS: formulário validado antes de alterar o backend')

  await page.setViewportSize({ width: 390, height: 844 })
  const nav = page.getByRole('button', { name: 'Início', exact: true })
  await nav.click()
  const dimensions = await page.evaluate(() => ({ viewport: window.innerWidth, document: document.documentElement.scrollWidth }))
  assert(dimensions.document <= dimensions.viewport + 1, 'A interface móvel excede a largura.')
  console.log('PASS: navegação móvel sem rolagem horizontal')
  assert.deepEqual(unsafeRequests, [], 'A análise não pode criar ou alterar bots.')
  assert.deepEqual(errors, [], 'O navegador não deve reportar erros não tratados.')
  console.log('PASS: sem ordens, sem mutações e sem erros JavaScript')
} finally {
  await browser.close()
}
