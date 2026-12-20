import { describe, expect, it } from 'vitest'
import type { CourseView } from '../../src/shared/curriculum.ts'
import {
  buildCurriculumTree,
  deriveWorkflowState,
  extractChapterKey,
  extractSubsectionChapterKey,
  filterCount,
} from '../../src/client/curriculum-tree.ts'

type Topic = CourseView['topics'][number]

function makeTopic(overrides: Partial<Topic> & { id: string; title: string }): Topic {
  return {
    scope: 'included',
    effective: 'included',
    reason: 'Textbook heading',
    stale: false,
    attempts: 0,
    targets: [],
    history: [],
    ...overrides,
  }
}

function makeView(overrides: Partial<CourseView> = {}): CourseView {
  return {
    revision: 'rev-1',
    known: false,
    title: 'MATH 110',
    files: [{ id: 'f1', name: 'LADR4e.pdf', role: 'material', pages: 350, stamp: 's1' }],
    topics: [],
    skills: [],
    history: [],
    warnings: [],
    recommendations: [],
    ...overrides,
  }
}

describe('curriculum-tree', () => {
  it('extracts chapter keys and subsection keys without false nesting between chapters', () => {
    expect(extractChapterKey('Chapter 1 Vector Spaces')).toBe('1')
    expect(extractChapterKey('Chapter 10 Inner Product Spaces')).toBe('10')
    expect(extractChapterKey('Appendix A Complex Numbers')).toBe('a')
    expect(extractChapterKey('1A R^n and C^n')).toBeNull()

    expect(extractSubsectionChapterKey('1A R^n and C^n')).toBe('1')
    expect(extractSubsectionChapterKey('2.3 Linear Maps')).toBe('2')
    expect(extractSubsectionChapterKey('Section 4B Polynomials')).toBe('4')
    expect(extractSubsectionChapterKey('Chapter 2 Finite-Dimensional Vector Spaces')).toBeNull()
    expect(extractSubsectionChapterKey('Chapter 3 Sequences')).toBeNull()
  })

  it('visually groups flat textbook sections under chapters and tucks away front matter', () => {
    const src = { file: 'f1', from: 1, to: 10, stamp: 's1' }
    const topics: Topic[] = [
      makeTopic({ id: 'fm1', title: 'About the Author', scope: 'uncertain', effective: 'uncertain', source: src }),
      makeTopic({ id: 'fm2', title: 'Contents', scope: 'uncertain', effective: 'uncertain', source: src }),
      makeTopic({ id: 'fm3', title: 'Preface for Students', scope: 'uncertain', effective: 'uncertain', source: src }),
      makeTopic({ id: 'ch1', title: 'Chapter 1 Vector Spaces', detail: 'mapped', targets: ['sk1'], source: src }),
      makeTopic({ id: 's1a', title: '1A R^n and C^n', source: src }),
      makeTopic({ id: 's1b', title: '1B Definition of Vector Space', source: src }),
      makeTopic({ id: 'ch2', title: 'Chapter 2 Finite-Dimensional Vector Spaces', source: src }),
      makeTopic({ id: 's2a', title: '2A Span and Linear Independence', source: src }),
    ]

    const tree = buildCurriculumTree(topics, 'All', '')
    expect(tree.hasVisualGrouping).toBe(true)
    expect(tree.matter.map((t) => t.id)).toEqual(['fm1', 'fm2', 'fm3'])
    expect(tree.branches).toHaveLength(2)
    expect(tree.branches[0].root.id).toBe('ch1')
    expect(tree.branches[0].visualOnly).toBe(true)
    expect(tree.branches[0].children.map((c) => c.id)).toEqual(['s1a', 's1b'])
    expect(tree.branches[1].root.id).toBe('ch2')
    expect(tree.branches[1].children.map((c) => c.id)).toEqual(['s2a'])
  })

  it('keeps explicitly included preface in main tree and respects persisted parent links', () => {
    const topics: Topic[] = [
      makeTopic({ id: 'p', title: 'Preface for Students', scope: 'included', effective: 'included' }),
      makeTopic({ id: 'ch1', title: 'Chapter 1 Vector Spaces' }),
      makeTopic({ id: 's1a', title: 'Custom Subtopic', parent: 'ch1' }),
    ]

    const tree = buildCurriculumTree(topics, 'All', '')
    expect(tree.hasVisualGrouping).toBe(false)
    expect(tree.matter).toHaveLength(0)
    expect(tree.branches.map((b) => b.root.id)).toEqual(['p', 'ch1'])
    expect(tree.branches[1].visualOnly).toBe(false)
    expect(tree.branches[1].children.map((c) => c.id)).toEqual(['s1a'])
  })

  it('filters by status and searches across topic and skill titles', () => {
    const topics: Topic[] = [
      makeTopic({ id: 'ch1', title: 'Chapter 1 Vector Spaces', detail: 'mapped' }),
      makeTopic({ id: 's1a', title: '1A R^n and C^n', parent: 'ch1', targets: ['sk1'] }),
      makeTopic({ id: 's1b', title: '1B Subspaces', parent: 'ch1', scope: 'uncertain', effective: 'uncertain' }),
    ]
    const skillsByTopic = new Map([['s1a', ['Verify vector space axioms']]])

    expect(filterCount(topics, 'Included')).toBe(2)
    expect(filterCount(topics, 'Unmapped')).toBe(1)
    expect(filterCount(topics, 'Uncertain')).toBe(1)

    const searchTree = buildCurriculumTree(topics, 'All', 'axioms', skillsByTopic)
    expect(searchTree.branches).toHaveLength(1)
    expect(searchTree.branches[0].visibleChildren.map((c) => c.id)).toEqual(['s1a'])

    const uncertainTree = buildCurriculumTree(topics, 'Uncertain', '')
    expect(uncertainTree.branches).toHaveLength(1)
    expect(uncertainTree.branches[0].visibleChildren.map((c) => c.id)).toEqual(['s1b'])
  })

  it('derives accurate next-step workflow guidance across stages', () => {
    const noFiles = deriveWorkflowState(makeView({ files: [] }), false)
    expect(noFiles.action).toBe('materials')

    const noTopics = deriveWorkflowState(makeView(), false)
    expect(noTopics.headline).toMatch(/Build your course outline/)

    const flatWithSource = deriveWorkflowState(
      makeView({
        topics: [
          makeTopic({
            id: 'ch1',
            title: 'Chapter 1',
            source: { file: 'f1', from: 1, to: 10, stamp: 's1' },
          }),
        ],
      }),
      true,
    )
    expect(flatWithSource.action).toBe('regroup')

    const withUncertain = deriveWorkflowState(
      makeView({
        topics: [makeTopic({ id: 'u1', title: 'Extra', scope: 'uncertain', effective: 'uncertain' })],
      }),
      false,
    )
    expect(withUncertain.action).toBe('uncertain')

    const ready = deriveWorkflowState(
      makeView({
        known: true,
        topics: [makeTopic({ id: 'c1', title: 'Ch 1', detail: 'mapped' })],
      }),
      false,
    )
    expect(ready.headline).toBe('Ready to study')
    expect(ready.steps.every((s) => s.done)).toBe(true)
  })
})
