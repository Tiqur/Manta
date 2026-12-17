import type { AgentTool } from '@earendil-works/pi-agent-core'
import type { DatabaseSync } from 'node:sqlite'
import type { Change, CourseWrite } from '../shared/curriculum.ts'
import type { ToolArtifact } from '../shared/chat.ts'
import { applyCourse, courseView, courseRevision, requireValid } from './curriculum.ts'

type Receipt = Extract<ToolArtifact, { type: 'course-change' }>
export function courseChat(db: DatabaseSync, turn: string, learner: string) {
  let staged: { id: string; write: CourseWrite; receipt: Receipt } | undefined
  const tool: AgentTool = {
    name: 'change_course',
    label: 'Correct curriculum',
    description:
      'Stage one explicit learner correction. First call list_course_coverage with courseId and outlineOffset:0 for current section IDs and revision. Use a verbatim quote from this message. Never infer changes, apply assessment-only statements, or change dates. Ask about ambiguity.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['courseId', 'revision', 'quote', 'action'],
      properties: {
        courseId: { type: 'string' },
        revision: { type: 'string' },
        quote: { type: 'string' },
        action: {
          type: 'string',
          enum: ['include', 'exclude', 'partial', 'through', 'familiar', 'add'],
        },
        section: { type: 'string' },
        title: { type: 'string', maxLength: 200 },
      },
    },
    execute: async (_, raw: unknown) => {
      const a = raw as Record<string, string>
      const result = (text: string, isError = false) => ({
        content: [{ type: 'text' as const, text }],
        details: {},
        isError,
      })
      try {
        requireValid(
          !staged &&
            typeof a.quote === 'string' &&
            a.quote.trim().length > 2 &&
            learner.includes(a.quote),
        )
        if (['include', 'exclude'].includes(a.action))
          requireValid(
            !/\b(maybe|perhaps|possibly|might|midterm|quiz|final|exam|assessment)\b|\?/i.test(
              learner,
            ),
          )
        const view = courseView(db, a.courseId)
        requireValid(view.revision === a.revision)
        const topic = view.topics.find((t) => t.id === a.section)
        let change: Change, description: string
        if (a.action === 'add') {
          requireValid(
            typeof a.title === 'string' &&
              a.title.trim() &&
              a.title.length <= 200 &&
              (!a.section || (topic && !topic.parent)),
          )
          change = { op: 'add', title: a.title, parent: a.section || undefined }
          description = `Added ${a.title} to course scope`
        } else {
          requireValid(topic)
          const duplicates = db
            .prepare('SELECT DISTINCT courseId FROM outline_nodes WHERE lower(title)=lower(?)')
            .all(topic.title)
          if (duplicates.length > 1)
            requireValid(learner.toLowerCase().includes(view.title.toLowerCase()))
          const id = topic.id
          switch (a.action) {
            case 'include':
            case 'exclude':
              change = { op: 'edit', id, scope: a.action === 'include' ? 'included' : 'excluded' }
              description = `${topic.title} ${change.scope} for future planning`
              break
            case 'partial':
            case 'through':
              change = { op: 'edit', id, pace: a.action }
              description = `Lectures ${a.action} · ${topic.title} · no study credit`
              break
            case 'familiar':
              change = { op: 'edit', id, familiar: true }
              description = `Reported familiarity · ${topic.title} · check independently`
              break
            default:
              return result('Unknown correction', true)
          }
        }
        const key = `chat:${turn}`
        staged = {
          id: a.courseId,
          write: { key, revision: view.revision, changes: [change] },
          receipt: {
            type: 'course-change',
            courseId: a.courseId,
            key,
            text: `${view.title} · ${description}`,
            revision: '',
          },
        }
        return result(
          'Staged for completion: ' + description + '. The change receipt confirms saving.',
        )
      } catch {
        return result(
          'Could not stage. Check current course and section, learner quote, and revision. Ask if ambiguous.',
          true,
        )
      }
    },
  }
  return {
    tool,
    get receipt() {
      return staged?.receipt
    },
    commit(id: string, now: number) {
      if (!staged) return
      requireValid(
        turn === id &&
          db
            .prepare(
              "SELECT 1 FROM turns t JOIN blocks b ON b.id=t.blockId WHERE t.id=? AND b.status='active' AND t.intent='message'",
            )
            .get(id),
      )
      applyCourse(db, staged.id, staged.write, now, id)
    },
    prepare() {
      if (staged) staged.receipt.revision = courseRevision(db, staged.id)
    },
  }
}
