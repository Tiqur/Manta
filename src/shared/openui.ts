export const OPENUI_MAX_CHARS = 16000

export const OPENUI_MARKDOWN_DESCRIPTION =
  'Renders markdown text with LaTeX math. Use $...$ for inline math and $$...$$ on their own lines for display math. Optional variant: clear, card, or sunk.'

export const openuiPromptPreamble =
  'You can show the learner one interactive visual by calling the present_openui tool with a complete OpenUI Lang program in its ui argument. Write your normal explanations in Markdown/LaTeX prose; never put OpenUI Lang in assistant text or other tool arguments. The ui program must be valid OpenUI Lang using only the listed components and functions, with no markdown fences.'

export const openuiAdditionalRules = [
  'Every program must start with `root = Stack([...])`. Every other statement must be reachable from root.',
  'Use MarkDownRenderer for any explanatory text containing LaTeX math ($...$ inline, $$...$$ display). Use TextContent for plain text.',
  'Keep the visual compact and self-contained. Do not embed private study data, credentials, or external image URLs.',
  'Slider binds a number array: declare $x = [2], pass $x as the last Slider argument, read $x[0] in expressions, and use @Set($x, [3]) to change it.',
  'Use a Button action for interactivity: @Set($var, value), @Reset($var), @ToAssistant("follow-up question"), @OpenUrl("https://..."), or Action([...]).',
  'Keep the explanation in normal assistant prose and mention what the learner can try in the visual. Do not give away an unattempted solution.',
]
