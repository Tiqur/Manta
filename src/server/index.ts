import Fastify from 'fastify'
import {registerStudy} from './study-store.ts'
import serveStatic from '@fastify/static'
import { resolve } from 'node:path'
import { providers, isChat } from '../shared/chat.ts'
import { credentialStore } from './storage.ts'
import { tutor, tutorModels } from './runtime.ts'

process.umask(0o077)
const port = Number(process.env.MANTA_PORT ?? 4317)
const credentials = credentialStore(process.env.MANTA_DATA || 'data')
const models = tutorModels(credentials)
const app = Fastify({ bodyLimit: 1_000_000 })
app.addHook('onRequest', async (req, res) => {
  const hosts = [`127.0.0.1:${port}`, `localhost:${port}`]
  if (
    !hosts.includes(req.host) ||
    (req.headers.origin && req.headers.origin !== `http://${req.host}`)
  )
    return res.code(403).send()
  if (req.url.startsWith('/api/')) {
    res.header('Cache-Control', 'no-store')
    if (req.headers['x-manta'] !== '1') return res.code(403).send()
  }
})
registerStudy(app, process.env.MANTA_DATA || 'data')
app.register(serveStatic, { root: resolve('dist') })
let login: AbortController | undefined
let loginError = false
app.get('/api/providers', async () => {
  const catalog = Object.fromEntries(
    await Promise.all(
      providers.map(async (p) => [
        p,
        {
          models: models.getModels(p).map((m) => m.id),
          connected: !!(await models.checkAuth(p)),
          environment: p === 'openrouter' && !!process.env.OPENROUTER_API_KEY,
        },
      ]),
    ),
  )
  return { catalog, login: login ? 'waiting' : loginError ? 'failed' : 'idle' }
})
app.post('/api/login', async (_, res) => {
  if (login) return res.code(409).send()
  const controller = new AbortController()
  login = controller
  loginError = false
  const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(180000)])
  const { promise, resolve: ready } = Promise.withResolvers<string>()
  void models
    .login('openai-codex', 'oauth', {
      signal,
      notify(event) {
        if (event.type === 'auth_url') ready(event.url)
      },
      async prompt(prompt) {
        if (prompt.type === 'select') return prompt.options[0].id
        if (prompt.type !== 'manual_code') throw Error('Unexpected login step')
        // Pi races manual entry with the local callback. Use only the callback.
        return new Promise<string>((_, reject) => {
          const cancel = prompt.signal ?? signal
          cancel.throwIfAborted()
          cancel.addEventListener('abort', () => reject(cancel.reason), { once: true })
        })
      },
    })
    .catch(() => {
      loginError = !controller.signal.aborted
    })
    .finally(() => {
      login = undefined
      ready('')
    })
  return { url: await promise }
})
app.post('/api/cancel', async () => {
  login?.abort()
  return { ok: true }
})
app.post('/api/key', async (req, res) => {
  const key = (req.body as { key?: string })?.key
  if (typeof key !== 'string' || !key.trim()) return res.code(400).send()
  await credentials.modify('openrouter', async () => ({ type: 'api_key', key: key.trim() }))
  return { ok: true }
})
app.post('/api/logout', async (req, res) => {
  const provider = providers.find((p) => p === (req.body as { provider?: string })?.provider)
  if (!provider) return res.code(400).send()
  await credentials.delete(provider)
  return { ok: true }
})
app.post('/api/chat', async (req, res) => {
  const chat = req.body
  if (!isChat(chat) || !models.getModel(chat.provider, chat.model)) return res.code(400).send()
  if (!(await models.checkAuth(chat.provider))) return res.code(401).send()
  const controller = new AbortController()
  res.hijack()
  res.raw.on('close', () => controller.abort())
  res.raw.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store' })
  const send = (data: object) => res.raw.write(`data: ${JSON.stringify(data)}\n\n`)
  try {
    await tutor(
      models,
      chat,
      controller.signal,
      (text) => send({ text }),
      (summary) => send({ summary }),
    )
    send({ done: true })
  } catch {
    send({ error: 'Tutor request failed. Check your account, selected model, or usage limits.' })
  } finally {
    res.raw.end()
  }
})
console.log('Manta:', await app.listen({ host: '127.0.0.1', port }))
