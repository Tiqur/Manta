import { createParser, defineComponent } from '@openuidev/lang-core'
import { openuiLibrary } from '@openuidev/react-ui'
import { openuiPromptOptions } from '@openuidev/react-ui/genui-lib/prompt-options'
import {
  OPENUI_MARKDOWN_DESCRIPTION,
  openuiAdditionalRules,
  openuiPromptPreamble,
} from '../shared/openui.ts'

const markdown = openuiLibrary.components.MarkDownRenderer

// Keep the browser and server libraries structurally identical. The server
// only needs schemas/descriptions for prompt generation and validation.
const ServerMarkdown = defineComponent({
  name: markdown.name,
  description: OPENUI_MARKDOWN_DESCRIPTION,
  props: markdown.props,
  component: null,
}) as unknown as typeof markdown

export const openuiLibraryServer = openuiLibrary.extend({
  components: { override: [ServerMarkdown] },
})

export const openuiInstructions = openuiLibraryServer.prompt({
  ...openuiPromptOptions,
  preamble: openuiPromptPreamble,
  additionalRules: [...(openuiPromptOptions.additionalRules ?? []), ...openuiAdditionalRules],
})

const parser = createParser(openuiLibraryServer.toJSONSchema(), openuiLibraryServer.root)

export function validateOpenUI(ui: string) {
  const result = parser.parse(ui)
  const errors = result.meta.errors.filter((error) => error.severity !== 'warning')
  const valid =
    result.root !== null &&
    !result.meta.incomplete &&
    errors.length === 0 &&
    result.meta.unresolved.length === 0 &&
    result.meta.orphaned.length === 0
  if (valid) return { valid: true as const }
  const details = errors
    .slice(0, 4)
    .map((error) => error.message)
    .join('; ')
  return {
    valid: false as const,
    error:
      details ||
      (result.meta.unresolved.length
        ? `Unresolved references: ${result.meta.unresolved.slice(0, 6).join(', ')}`
        : result.meta.orphaned.length
          ? `Unreachable statements: ${result.meta.orphaned.slice(0, 6).join(', ')}`
          : 'The program does not define a renderable root = Stack(...).'),
  }
}
