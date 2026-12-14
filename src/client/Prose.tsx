import Markdown from 'react-markdown'
import math from 'remark-math'
import katex from 'rehype-katex'

function envBalanced(segment: string) {
  const begins = segment.split('\\begin{').length - 1
  const ends = segment.split('\\end{').length - 1
  return begins === ends
}

/**
 * Drop a trailing unterminated math segment instead of rendering it raw.
 * Study titles are truncated (200 chars), which can cut a $...$ pair or a
 * \begin/\end environment in half; completed model prose is balanced and
 * passes through unchanged.
 */
export function balanceMath(text: string): string {
  let open: { start: number; display: boolean } | null = null
  const drop = (start: number) => {
    const kept = text.slice(0, start).trimEnd()
    return kept ? kept + '…' : kept
  }
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]
    if (ch === '\\') {
      i++
      continue
    }
    if (ch !== '$') continue
    if (text[i + 1] === '$') {
      if (open?.display) {
        if (!envBalanced(text.slice(open.start, i))) return drop(open.start)
        open = null
      } else if (!open) {
        open = { start: i, display: true }
      }
      i++
      continue
    }
    if (open && !open.display) {
      if (!envBalanced(text.slice(open.start, i))) return drop(open.start)
      open = null
    } else if (!open) {
      open = { start: i, display: false }
    }
  }
  return open ? drop(open.start) : text
}

export function Prose({ text, className }: { text: string; className?: string }) {
  return (
    <div className={className ? `prose ${className}` : 'prose'}>
      <Markdown
        remarkPlugins={[math]}
        rehypePlugins={[katex]}
        skipHtml
        components={{
          img: () => null,
          a: (props) => (
            <a href={props.href} target="_blank" rel="noreferrer">
              {props.children}
            </a>
          ),
        }}
      >
        {balanceMath(text)}
      </Markdown>
    </div>
  )
}
