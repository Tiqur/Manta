export const roles = [
  'material',
  'textbook',
  'syllabus',
  'past_exam',
  'homework',
  'solutions',
] as const
export type SourceRole = (typeof roles)[number]
export const visionModel = 'deepseek/deepseek-v4.1-flash-1214'
// USD per million tokens. Use fixed routing ceilings, not optimistic catalog prices.
export const visionModels = [
  { id: visionModel, label: 'DeepSeek V4.1 Flash', context: 1048576, prompt: 0.3, completion: 1.2 },
  {
    id: 'openai/gpt-4.1-mini',
    label: 'GPT-4.1 Mini',
    context: 1047576,
    prompt: 0.4,
    completion: 1.6,
  },
] as const
export type VisionModel = (typeof visionModels)[number]
export const transcriptOutputLimit = 4096
export const AUTO_VISION_MAX_PAGES = 20

export type OutlineSource = 'bookmarks' | 'headings' | 'toc_vision' | 'none'

export type OutlineSection = {
  title: string
  chapter: string
  from: number
  to: number
}

export type TocCandidate = {
  title: string
  chapter: string
  printedPage: number
}

export type ConversionMode = 'pages' | 'toc-probe'

export type ConversionQuote = {
  token: string
  model: string
  pages: number
  estimateUsd: number
  ceilingUsd: number
  seconds: number
  measured: number
  mode?: ConversionMode
  skipped?: number
  pageNumbers?: number[]
}
export type ConversionProgress = {
  total: number
  done: number
  failed: number
  active: boolean
  currentPage?: number
  mode?: ConversionMode
}
