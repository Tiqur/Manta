import { useState } from 'react'
import {
  BuiltinActionType,
  Renderer,
  defineComponent,
  type ActionEvent,
  type OpenUIError,
} from '@openuidev/react-lang'
import { ThemeProvider, createTheme, openuiLibrary } from '@openuidev/react-ui'
import type { OpenUIVisual } from '../shared/chat.ts'
import { OPENUI_MARKDOWN_DESCRIPTION } from '../shared/openui.ts'
import { Prose } from './Prose.tsx'

const markdown = openuiLibrary.components.MarkDownRenderer

// Keep OpenUI's MarkDownRenderer contract (same name, props, and prompt
// signature) but render through Manta's Prose so $...$ and $$...$$ math use
// the same KaTeX setup as the rest of the app.
const MantaMarkdown = defineComponent({
  name: markdown.name,
  description: OPENUI_MARKDOWN_DESCRIPTION,
  props: markdown.props,
  component: ({ props }) => <Prose text={String((props as { textMarkdown?: unknown }).textMarkdown ?? '')} />,
})

export const openuiClientLibrary = openuiLibrary.extend({
  components: { override: [MantaMarkdown] },
})

const mantaOpenUITheme = createTheme({
  background: 'var(--main)',
  foreground: 'var(--raised)',
  popoverBackground: 'var(--elevated)',
  sunkLight: 'var(--hover)',
  sunk: 'var(--hover)',
  sunkDeep: 'var(--selected)',
  elevatedLight: 'var(--raised)',
  elevated: 'var(--elevated)',
  elevatedStrong: 'var(--selected)',
  elevatedIntense: 'var(--edge)',
  highlightSubtle: 'var(--hover)',
  highlight: 'var(--hover)',
  highlightStrong: 'var(--selected)',
  textNeutralPrimary: 'var(--text)',
  textNeutralSecondary: 'var(--sub)',
  textNeutralTertiary: 'var(--muted)',
  textNeutralLink: 'var(--link)',
  textBrand: 'var(--link)',
  textAccentPrimary: 'var(--accent-text)',
  textAccentSecondary: 'var(--sub)',
  textAccentTertiary: 'var(--muted)',
  textSuccessPrimary: 'var(--green)',
  textAlertPrimary: 'var(--gold)',
  textDangerPrimary: 'var(--danger)',
  textInfoPrimary: 'var(--study-text)',
  interactiveAccentDefault: 'var(--accent)',
  interactiveAccentHover: 'var(--accent-hover)',
  interactiveAccentPressed: 'var(--accent-hover)',
  interactiveAccentDisabled: 'var(--edge)',
  borderDefault: 'var(--line)',
  borderInteractive: 'var(--edge)',
  borderInteractiveEmphasis: 'var(--focus)',
  borderInteractiveSelected: 'var(--accent)',
  borderAccent: 'var(--accent)',
  borderAccentEmphasis: 'var(--accent-hover)',
  borderSuccessEmphasis: 'var(--green)',
  borderAlertEmphasis: 'var(--gold)',
  borderDangerEmphasis: 'var(--danger)',
  borderInfoEmphasis: 'var(--study-rail)',
  successBackground: 'color-mix(in srgb, var(--green) 14%, transparent)',
  alertBackground: 'color-mix(in srgb, var(--gold) 14%, transparent)',
  dangerBackground: 'color-mix(in srgb, var(--danger) 14%, transparent)',
  infoBackground: 'color-mix(in srgb, var(--study-rail) 14%, transparent)',
  chatUserResponseBg: 'var(--user-bg)',
  chatUserResponseText: 'var(--user-text)',
  fontBody: 'var(--reading)',
  fontHeading: 'var(--reading)',
  fontLabel: 'var(--chrome)',
  fontNumbers: 'var(--chrome)',
  fontCode: 'var(--chrome)',
  textBodySm: '400 13px/1.5 var(--reading)',
  textBodySmHeavy: '560 13px/1.5 var(--reading)',
  textBodyDefault: '400 15px/1.5 var(--reading)',
  textBodyDefaultHeavy: '560 15px/1.5 var(--reading)',
  textBodyLg: '400 17px/1.5 var(--reading)',
  textBodyLgHeavy: '560 17px/1.5 var(--reading)',
  textHeadingXs: '600 15px/1.25 var(--reading)',
  textHeadingSm: '600 17px/1.3 var(--reading)',
  textHeadingMd: '600 20px/1.25 var(--reading)',
  textHeadingLg: '600 24px/1.2 var(--reading)',
  textHeadingXl: '700 28px/1.2 var(--reading)',
  textLabelXs: '400 11px/1.25 var(--chrome)',
  textLabelXsHeavy: '600 11px/1.25 var(--chrome)',
  textLabelSm: '400 12px/1.25 var(--chrome)',
  textLabelSmHeavy: '600 12px/1.25 var(--chrome)',
  textLabelDefault: '400 13px/1.25 var(--chrome)',
  textLabelDefaultHeavy: '600 13px/1.25 var(--chrome)',
  textCodeSm: '400 12px/1.5 var(--chrome)',
  textCodeDefault: '400 13px/1.5 var(--chrome)',
  radiusM: '8px',
  radiusL: '10px',
  radiusXl: '12px',
  radius2xl: '14px',
  radius3xl: '16px',
})

export function OpenUIView({
  spec,
  onAsk,
}: {
  spec: OpenUIVisual
  onAsk?: (text: string) => void
}) {
  const [errors, setErrors] = useState<OpenUIError[]>([])
  const handleAction = (event: ActionEvent) => {
    if (event.type === BuiltinActionType.ContinueConversation) {
      const parts = [event.humanFriendlyMessage]
      const formState = event.formState
        ? Object.fromEntries(Object.entries(event.formState).filter(([key]) => !key.startsWith('$')))
        : undefined
      if (formState && Object.keys(formState).length > 0)
        parts.push(`Form values: ${JSON.stringify(formState)}`)
      onAsk?.(parts.join('\n'))
    } else if (event.type === BuiltinActionType.OpenUrl) {
      const url = typeof event.params?.url === 'string' ? event.params.url : ''
      if (/^https?:\/\//i.test(url)) window.open(url, '_blank', 'noopener,noreferrer')
    }
  }
  const failures = errors.filter((error) => error.severity !== 'warning')
  return (
    <ThemeProvider mode="dark" darkTheme={mantaOpenUITheme}>
      <section className="openuiVisual" aria-label="Interactive visual">
        <Renderer
          response={spec.ui}
          library={openuiClientLibrary}
          isStreaming={false}
          onAction={handleAction}
          onError={setErrors}
        />
        {failures.length > 0 && (
          <p className="openuiError" role="alert">
            This interactive visual could not fully render.
          </p>
        )}
      </section>
    </ThemeProvider>
  )
}
