import type { FastifyInstance, FastifyReply } from 'fastify'
import { isSubmission, isChat, isVisualSpec, type Chat, type VisualSpec } from '../shared/chat.ts'
import type { registerStudy } from './study-store.ts'
import type { tutor, tutorModels } from './runtime.ts'

export function registerChat(
  app: FastifyInstance,
  store: ReturnType<typeof registerStudy>,
  models: ReturnType<typeof tutorModels>,
  run: typeof tutor,
) {
  const running = new Map<string, AbortController>()
  type Params = { Params: { id: string } }
  app.get<Params>('/api/turns/:id', async (req) => store.get(req.params.id))
  app.post<Params>('/api/turns/:id/stop', async (req) => {
    const winner = store.finish(req.params.id, 'stopped')
    if (winner.status === 'stopped') running.get(winner.id)?.abort()
    return winner
  })
  app.post('/api/chat', async (req, res) => {
    const s = req.body
    if (!isSubmission(s)) return res.code(400).send()
    const existing = store.replay(s)
    if (existing) return existing
    if (!models.getModel(s.provider, s.model)) return res.code(400).send()
    if (!(await models.checkAuth(s.provider))) return res.code(401).send()
    if (res.raw.destroyed) return
    const start = store.begin(s)
    if (start.existing) return start.existing
    const chat: Chat = {
      provider: s.provider,
      model: s.model,
      effort: s.effort,
      topic: start.topic,
      scratch: false,
      messages: [
        ...(start.problem ? [{ role: 'assistant' as const, text: start.problem }] : []),
        ...start.history.flatMap((t) => [
          { role: 'user' as const, text: String(t.userText) },
          { role: 'assistant' as const, text: String(t.tutorText) },
        ]),
        { role: 'user', text: s.text },
      ],
    }
    return stream(res, chat, { turnId: s.turnId, blockId: s.blockId, revision: start.revision })
  })
  for (const path of ['scratch', 'demo'])
    app.post('/api/' + path, async (req, res) => {
      const chat = req.body
      if (
        !isChat(chat) ||
        chat.scratch !== (path === 'scratch') ||
        !models.getModel(chat.provider, chat.model)
      )
        return res.code(400).send()
      if (!(await models.checkAuth(chat.provider))) return res.code(401).send()
      if (!res.raw.destroyed) return stream(res, chat)
    })
  async function stream(
    res: FastifyReply,
    chat: Chat,
    accepted?: { turnId: string; blockId: string; revision: number },
  ) {
    const controller = new AbortController(),
      id = accepted?.turnId
    if (id) running.set(id, controller)
    res.hijack()
    const disconnect = () => {
      if (id) store.finish(id, 'interrupted')
      controller.abort()
    }
    res.raw.once('close', disconnect)
    const send = (data: object) => {
      if (!res.raw.destroyed) res.raw.write(`data: ${JSON.stringify(data)}\n\n`)
    }
    let answer = ''
    const visuals: VisualSpec[] = []
    try {
      res.raw.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store' })
      if (accepted) send({ accepted: true, ...accepted })
      await run(
        models,
        chat,
        controller.signal,
        (text) => {
          answer += text
          send({ text })
        },
        (summary) => send({ summary }),
        id
          ? (spec) => {
              if (isVisualSpec(spec) && visuals.length < 4) {
                visuals.push(spec)
                send({ visual: spec })
              }
            }
          : undefined,
      )
      if (!answer.trim() || controller.signal.aborted) throw Error('Incomplete')
      const turn = id ? store.finish(id, 'complete', answer, visuals) : undefined
      send({ done: true, turn })
    } catch {
      if (id) send({ done: true, turn: store.finish(id, 'interrupted') })
      else
        send({
          error: 'Tutor request failed. Check your account, selected model, or usage limits.',
        })
    } finally {
      if (id) running.delete(id)
      res.raw.off('close', disconnect)
      res.raw.end()
    }
  }
}
