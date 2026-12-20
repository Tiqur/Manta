import type { CourseView } from '../shared/curriculum.ts'

export type CourseTopic = CourseView['topics'][number]
export type FilterKey = 'All' | 'Included' | 'Uncertain' | 'Unmapped' | 'Excluded'

export const CURRICULUM_FILTERS: FilterKey[] = [
  'All',
  'Included',
  'Uncertain',
  'Unmapped',
  'Excluded',
]

const BOILERPLATE_RE =
  /^(?:front matter|contents|table of contents|preface\b.*|about the author|acknowledg(?:e)?ments?|photo credits|symbol index|notation index|index|colophon\b.*|bibliography|references|copyright|dedication)$/i

const CHAPTER_HEADING_RE = /^(?:chapter|part|unit|module|appendix)\s+(\d+|[ivxlcdm]+|[a-z])\b/i
const SUBSECTION_KEY_RE = /^(?:section\s+)?(\d+)(?:[a-z]|\.\d+)\b/i
const APPENDIX_SUB_RE = /^([a-z])\.\d+\b/i

export function extractChapterKey(title: string): string | null {
  const m = title.trim().match(CHAPTER_HEADING_RE)
  return m ? m[1].toLowerCase() : null
}

export function extractSubsectionChapterKey(title: string): string | null {
  const trimmed = title.trim()
  if (CHAPTER_HEADING_RE.test(trimmed)) return null
  const num = trimmed.match(SUBSECTION_KEY_RE)
  if (num) return num[1].toLowerCase()
  const app = trimmed.match(APPENDIX_SUB_RE)
  if (app) return app[1].toLowerCase()
  return null
}

export function isBookMatter(topic: CourseTopic): boolean {
  if (topic.effective === 'excluded' && topic.reason.startsWith('Front/back matter')) return true
  if (!topic.parent && topic.effective !== 'included' && BOILERPLATE_RE.test(topic.title.trim())) {
    return true
  }
  return false
}

export function matchesFilter(topic: CourseTopic, filter: FilterKey): boolean {
  if (filter === 'All') return true
  if (filter === 'Unmapped') return topic.effective === 'included' && topic.detail !== 'mapped'
  return topic.effective === filter.toLowerCase()
}

export function matchesQuery(
  topic: CourseTopic,
  query: string,
  skillTitles?: string[],
): boolean {
  const q = query.trim().toLowerCase()
  if (!q) return true
  if (topic.title.toLowerCase().includes(q)) return true
  if (topic.reason.toLowerCase().includes(q)) return true
  if (skillTitles?.some((s) => s.toLowerCase().includes(q))) return true
  return false
}

export function filterCount(topics: CourseTopic[], filter: FilterKey): number {
  if (filter === 'All') return topics.length
  return topics.filter((t) => matchesFilter(t, filter)).length
}

export type TreeBranch = {
  root: CourseTopic
  children: CourseTopic[]
  visibleChildren: CourseTopic[]
  rootMatches: boolean
  visualOnly: boolean
}

export type CurriculumTree = {
  branches: TreeBranch[]
  matter: CourseTopic[]
  hasVisualGrouping: boolean
  totalMatched: number
}

export function buildCurriculumTree(
  topics: CourseTopic[],
  filter: FilterKey,
  searchQuery: string,
  skillsByTopic?: Map<string, string[]>,
): CurriculumTree {
  const byId = new Map(topics.map((t) => [t.id, t]))
  const explicitChildren = new Map<string, CourseTopic[]>()
  for (const t of topics) {
    if (t.parent && byId.has(t.parent)) {
      const list = explicitChildren.get(t.parent) ?? []
      list.push(t)
      explicitChildren.set(t.parent, list)
    }
  }

  const matterAll: CourseTopic[] = []
  const mainRoots: CourseTopic[] = []
  for (const t of topics) {
    if (t.parent && byId.has(t.parent)) continue
    const hasKids = (explicitChildren.get(t.id)?.length ?? 0) > 0
    if (!hasKids && isBookMatter(t)) {
      matterAll.push(t)
    } else {
      mainRoots.push(t)
    }
  }

  // Visual fallback grouping for flat outlines where parent IDs have not been persisted yet.
  const visualChildren = new Map<string, CourseTopic[]>()
  const visuallyAttached = new Set<string>()
  const activeChapters = new Map<string, CourseTopic>()
  let hasVisualGrouping = false

  for (const t of mainRoots) {
    const chapterKey = extractChapterKey(t.title)
    if (chapterKey) {
      activeChapters.set(chapterKey, t)
      continue
    }
    const hasKids = (explicitChildren.get(t.id)?.length ?? 0) > 0
    if (hasKids) continue
    const subKey = extractSubsectionChapterKey(t.title)
    if (!subKey) continue
    const chapter = activeChapters.get(subKey)
    if (!chapter) continue
    const sameFile =
      !chapter.source?.file || !t.source?.file || chapter.source.file === t.source.file
    if (!sameFile) continue
    const list = visualChildren.get(chapter.id) ?? []
    list.push(t)
    visualChildren.set(chapter.id, list)
    visuallyAttached.add(t.id)
    hasVisualGrouping = true
  }

  if (matterAll.some((t) => t.effective !== 'excluded')) {
    hasVisualGrouping = true
  }

  const matches = (t: CourseTopic) =>
    matchesFilter(t, filter) && matchesQuery(t, searchQuery, skillsByTopic?.get(t.id))

  const branches: TreeBranch[] = []
  let totalMatched = 0

  for (const root of mainRoots) {
    if (visuallyAttached.has(root.id)) continue
    const explicit = (explicitChildren.get(root.id) ?? []).filter((c) => !isBookMatter(c))
    const visual = visualChildren.get(root.id) ?? []
    const children = [...explicit, ...visual]
    const visibleChildren = children.filter(matches)
    const rootMatches = matches(root)
    if (!rootMatches && !visibleChildren.length) continue
    if (rootMatches) totalMatched++
    totalMatched += visibleChildren.length
    branches.push({
      root,
      children,
      visibleChildren,
      rootMatches,
      visualOnly: visual.length > 0 && explicit.length === 0,
    })
  }

  const matter = matterAll.filter(matches)
  totalMatched += matter.length

  return { branches, matter, hasVisualGrouping, totalMatched }
}

export type WorkflowState = {
  steps: {
    id: 'outline' | 'scope' | 'study'
    label: string
    done: boolean
    active: boolean
    meta: string
  }[]
  headline: string
  detail: string
  action?: 'materials' | 'regroup' | 'uncertain'
}

export function deriveWorkflowState(
  view: CourseView,
  hasVisualGrouping: boolean,
): WorkflowState {
  const included = view.topics.filter((t) => t.effective === 'included')
  const uncertain = view.topics.filter((t) => t.effective === 'uncertain')
  const mapped = included.filter((t) => t.detail === 'mapped')
  const hasOutline = view.topics.length > 0
  const scopeConfirmed = hasOutline && view.known && uncertain.length === 0
  const hasMapped = mapped.length > 0

  const steps: WorkflowState['steps'] = [
    {
      id: 'outline',
      label: '1. Build outline',
      done: hasOutline,
      active: !hasOutline,
      meta: hasOutline ? `${view.topics.length} sections` : `${view.files.length} files`,
    },
    {
      id: 'scope',
      label: '2. Confirm scope',
      done: scopeConfirmed,
      active: hasOutline && !scopeConfirmed,
      meta: !hasOutline
        ? 'Pending'
        : uncertain.length
          ? `${uncertain.length} uncertain`
          : view.known
            ? `${included.length} included`
            : 'Unconfirmed',
    },
    {
      id: 'study',
      label: '3. Map skills & study',
      done: hasOutline && included.length > 0 && mapped.length === included.length,
      active: scopeConfirmed,
      meta: included.length ? `${mapped.length}/${included.length} mapped` : 'Not started',
    },
  ]

  if (!view.files.length && !hasOutline) {
    return {
      steps,
      headline: 'Start by adding course materials',
      detail: 'Upload a syllabus, textbook, or lecture notes in Materials, or add sections manually below.',
      action: 'materials',
    }
  }
  if (!hasOutline) {
    return {
      steps,
      headline: 'Build your course outline',
      detail: 'Use “Build course” for a reviewable outline; detected chapters or transcribed pages are reused without extra vision calls, or “Use headings offline” reads headings with no model calls.',
    }
  }
  if (hasVisualGrouping && view.topics.some((t) => t.source)) {
    return {
      steps,
      headline: 'Clean up flat sections into chapters',
      detail:
        'Your outline has ungrouped sections or book matter. Preview local regrouping to nest chapters and exclude front/back matter with zero model calls.',
      action: 'regroup',
    }
  }
  if (uncertain.length > 0) {
    return {
      steps,
      headline: `Review ${uncertain.length} uncertain section${uncertain.length === 1 ? '' : 's'}`,
      detail: 'Mark each uncertain item as included or excluded so Manta only plans what counts for your class.',
      action: 'uncertain',
    }
  }
  if (!view.known) {
    return {
      steps,
      headline: 'Confirm your course boundaries',
      detail: 'Check “I’ve confirmed the course boundaries” once the included chapters match your syllabus.',
    }
  }
  if (included.length > 0 && !hasMapped) {
    return {
      steps,
      headline: 'Pick a section to map skills or study',
      detail: 'Expand any chapter below, open an included section, and click “Map skills for study” or “Study directly”.',
    }
  }
  return {
    steps,
    headline: 'Ready to study',
    detail: `${mapped.length} of ${included.length} included sections are mapped. Expand any chapter to study or map more skills.`,
  }
}
