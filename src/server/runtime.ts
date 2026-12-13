import { createModels, type CredentialStore } from '@earendil-works/pi-ai'
import { openaiCodexProvider } from '@earendil-works/pi-ai/providers/openai-codex'
import { openrouterProvider } from '@earendil-works/pi-ai/providers/openrouter'
import { Agent, type AgentTool } from '@earendil-works/pi-agent-core'
import { isVisualSpec, type Chat, type VisualSpec } from '../shared/chat.ts'

export function tutorModels(credentials: CredentialStore) {
  const models = createModels({ credentials })
  models.setProvider(openaiCodexProvider())
  models.setProvider(openrouterProvider())
  return models
}

const instructions = `You are Manta, a concise university math tutor. Explain purpose and object types before algebra. Use small numbers, examples and nonexamples. For practice, protect the student's first move. A requested hint gives just one useful cue. Diagnose the first concrete obstacle, teach missing prerequisites directly, and hand the next step back. When explicitly asked to teach or give a full solution, do so. Give specific feedback and accept valid alternative arguments. Never claim you've saved, graded or scheduled anything in the app. Use $...$ and $$...$$ for math.`

export async function tutor(
  models: ReturnType<typeof tutorModels>,
  chat: Chat,
  signal: AbortSignal,
  emit: (text: string) => void,
  summary: (text: string) => void,
  onVisual?: (spec: VisualSpec) => void,
) {
  const model = models.getModel(chat.provider, chat.model)
  if (!model) throw Error('Unknown model')
  const turns = chat.messages.slice(0, -1)
  const agent = new Agent({
    onProviderStreamEvent(raw) {
      const event = raw as { type?: string; delta?: unknown } | null
      if (
        event?.type === 'response.reasoning_summary_text.delta' &&
        typeof event.delta === 'string'
      )
        summary(event.delta)
    },
    streamFn: models.streamSimple.bind(models),
    initialState: {
      model,
      thinkingLevel: model.reasoning ? chat.effort : 'off',
      systemPrompt:
        instructions +
        `\nTopic: ${chat.topic}. ${chat.scratch ? 'Temporary side discussion; answer only the immediate question.' : ''}` +
        (onVisual
          ? '\nWhen a vector transformation or eigenvector would help, call visualize once with a small-number 2x2 matrix and a starting angle, then continue in text without giving away the discovery.'
          : ''),
      tools: onVisual
        ? [
            {
              name: 'visualize',
              label: 'Visualize',
              description:
                'Show an interactive eigenvector exploration: a 2x2 matrix, a starting direction in degrees, and an optional question for the learner.',
              parameters: {
                type: 'object',
                properties: {
                  version: { type: 'integer', enum: [1] },
                  kind: { type: 'string', enum: ['eigen'] },
                  matrix: {
                    type: 'array',
                    items: { type: 'number' },
                    minItems: 4,
                    maxItems: 4,
                    description: 'Row-major [[a,b],[c,d]] as [a,b,c,d].',
                  },
                  angleDeg: { type: 'number' },
                  question: { type: 'string' },
                },
                required: ['version', 'kind', 'matrix', 'angleDeg'],
                additionalProperties: false,
              },
              execute: async (_id: string, params: unknown) => {
                const p = params as Record<string, unknown>
                const spec = {
                  version: p.version,
                  kind: p.kind,
                  matrix: p.matrix,
                  angleDeg: p.angleDeg,
                  ...(typeof p.question === 'string' ? { question: p.question } : {}),
                }
                if (!isVisualSpec(spec))
                  return {
                    content: [
                      { type: 'text' as const, text: 'Visual rejected: invalid specification.' },
                    ],
                    details: { error: 'invalid' },
                    isError: true,
                  }
                onVisual({ ...spec, matrix: [...spec.matrix] as VisualSpec['matrix'] })
                return {
                  content: [
                    { type: 'text' as const, text: 'Interactive visual shown to the learner.' },
                  ],
                  details: { ok: true },
                }
              },
            } satisfies AgentTool,
          ]
        : undefined,
      messages: turns.map(({ role, text }) =>
        role === 'user'
          ? { role, content: text, timestamp: Date.now() }
          : {
              role,
              content: [{ type: 'text', text }],
              timestamp: Date.now(),
              provider: model.provider,
              model: model.id,
              api: model.api,
              stopReason: 'stop',
              usage: {
                input: 0,
                output: 0,
                cacheRead: 0,
                cacheWrite: 0,
                totalTokens: 0,
                cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
              },
            },
      ),
    },
  })
  const abort = () => agent.abort()
  signal.throwIfAborted()
  signal.addEventListener('abort', abort, { once: true })
  agent.subscribe((event) => {
    if (event.type === 'message_update' && event.assistantMessageEvent.type === 'text_delta')
      emit(event.assistantMessageEvent.delta)
  })
  try {
    await agent.prompt(chat.messages.at(-1)!.text)
    signal.throwIfAborted()
    const last = agent.state.messages.at(-1)
    if (agent.state.errorMessage || last?.role !== 'assistant' || last.stopReason !== 'stop')
      throw Error('Incomplete response')
  } finally {
    signal.removeEventListener('abort', abort)
  }
}
