import Markdown from 'react-markdown'
import math from 'remark-math'
import katex from 'rehype-katex'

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
        {text}
      </Markdown>
    </div>
  )
}
