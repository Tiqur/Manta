export const roles = ['material', 'textbook', 'syllabus', 'past_exam', 'homework', 'solutions'] as const
export type SourceRole = (typeof roles)[number]
export const visionModel = 'deepseek/deepseek-v4.1-flash-1214'
export const reserveCents = 17 // ceil((1048576 × $0.15 + 4096 × $0.60) / 1M in cents)
export type Conversion = {
  enabled: boolean
  provider: 'openrouter'
  model: string
  pages: number
  cents: number
  used: number
}
