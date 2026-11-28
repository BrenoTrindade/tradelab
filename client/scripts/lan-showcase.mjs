// Preview efêmero para rede privada. Mantém a API .NET em loopback e exige
// senha para HTML, recursos estáticos e chamadas proxied /api.
// ATENÇÃO: HTTP na rede local não cifra as credenciais. Use apenas numa LAN confiável.
import { createServer, request as proxyRequest } from 'node:http'
import { createReadStream, existsSync, statSync } from 'node:fs'
import { dirname, extname, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { timingSafeEqual } from 'node:crypto'
import { isIP } from 'node:net'

const host = process.env.TRADELAB_LAN_HOST
const password = process.env.TRADELAB_LAN_PASSWORD
const port = Number(process.env.TRADELAB_LAN_PORT || 5180)
const publicDirectory = resolve(dirname(fileURLToPath(import.meta.url)), '../dist')
const internalApiHost = '127.0.0.1'
const internalApiPort = 5080

function isPrivateIpv4(value) {
  if (isIP(value) !== 4) return false
  const parts = value.split('.').map(Number)
  return parts[0] === 10 ||
    (parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31) ||
    (parts[0] === 192 && parts[1] === 168)
}

if (!isPrivateIpv4(host) || !password || password.length < 12 ||
    !Number.isInteger(port) || port < 1024 || port > 65535 ||
    !existsSync(resolve(publicDirectory, 'index.html'))) {
  throw new Error(
    'Configure TRADELAB_LAN_HOST com o IPv4 privado da máquina e ' +
    'TRADELAB_LAN_PASSWORD (mínimo de 12 caracteres). ' +
    'Execute npm run build antes de iniciar a apresentação.'
  )
}

const expectedAuth = Buffer.from('Basic ' + Buffer.from('demo:' + password).toString('base64'))
const mime = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.json': 'application/json; charset=utf-8',
}

function send(response, status, message, contentType = 'text/plain; charset=utf-8') {
  response.writeHead(status, { 'Content-Type': contentType, 'Cache-Control': 'no-store' })
  response.end(message)
}

const server = createServer((req, res) => {
  res.setHeader('X-Content-Type-Options', 'nosniff')
  res.setHeader('Referrer-Policy', 'no-referrer')
  res.setHeader('X-Frame-Options', 'DENY')
  res.setHeader('Cache-Control', 'no-store')
  const supplied = Buffer.from(req.headers.authorization ?? '')
  if (supplied.length !== expectedAuth.length || !timingSafeEqual(supplied, expectedAuth)) {
    res.setHeader('WWW-Authenticate', 'Basic realm="TradeLab LAN (somente demonstracao)", charset="UTF-8"')
    return send(res, 401, 'Acesso protegido ao TradeLab. Informe usuario demo e a senha temporaria.')
  }

  let url
  try { url = new URL(req.url ?? '/', 'http://localhost') }
  catch { return send(res, 400, 'URL invalida.') }

  if (url.pathname === '/api' || url.pathname.startsWith('/api/')) {
    // A demonstração permite pesquisas POST, mas impede alterar bots existentes.
    if (url.pathname.startsWith('/api/bots') && req.method !== 'GET') {
      return send(res, 403, JSON.stringify({ error: 'Demonstração na rede local: edição de bots desativada.' }), 'application/json; charset=utf-8')
    }
    if (!['GET', 'HEAD', 'POST'].includes(req.method ?? '')) {
      return send(res, 405, 'Metodo nao permitido no modo demonstracao.')
    }
    const headers = { ...req.headers, host: `${internalApiHost}:${internalApiPort}` }
    delete headers.authorization
    delete headers.cookie
    delete headers.connection
    const upstream = proxyRequest({
      host: internalApiHost, port: internalApiPort, path: url.pathname + url.search,
      method: req.method, headers, timeout: 30000,
    }, backendResponse => {
      // Nunca envie cookies ou cabeçalhos hop-by-hop do backend ao navegador.
      const responseHeaders = { ...backendResponse.headers, 'Cache-Control': 'no-store' }
      delete responseHeaders['set-cookie']
      delete responseHeaders.connection
      res.writeHead(backendResponse.statusCode ?? 502, responseHeaders)
      backendResponse.pipe(res)
    })
    upstream.on('timeout', () => upstream.destroy(new Error('API demorou para responder.')))
    upstream.on('error', () => {
      if (!res.headersSent) send(res, 502, JSON.stringify({ error: 'Backend indisponível.' }), 'application/json; charset=utf-8')
      else res.destroy()
    })
    req.pipe(upstream)
    return
  }

  if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, 'Metodo nao permitido.')
  let pathname
  try { pathname = decodeURIComponent(url.pathname) }
  catch { return send(res, 400, 'Caminho invalido.') }
  const pathnameRelative = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '')
  let filename = resolve(publicDirectory, pathnameRelative)
  if (filename !== publicDirectory && !filename.startsWith(publicDirectory + sep))
    return send(res, 403, 'Caminho invalido.')
  if (!existsSync(filename) || !statSync(filename).isFile()) {
    // Suporte a rotas do frontend, sem devolver HTML para assets inexistentes.
    if (extname(filename)) return send(res, 404, 'Arquivo inexistente.')
    filename = resolve(publicDirectory, 'index.html')
  }
  res.writeHead(200, { 'Content-Type': mime[extname(filename)] ?? 'application/octet-stream', 'Cache-Control': 'no-store' })
  if (req.method === 'HEAD') return res.end()
  createReadStream(filename).pipe(res)
})

server.listen(port, host, () => {
  console.log(`TradeLab LAN (autenticado, somente leitura de bots): http://${host}:${port}`)
  console.log('Usuario: demo | Senha: TRADELAB_LAN_PASSWORD | Encerrar: Ctrl+C')
})
