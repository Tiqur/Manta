const addTaskPatterns = [
  /^add\s+(.+?)\s+to (?:my |the )?(?:to[- ]?do list|plan)[.!]?$/i,
  /^add\s+(?:a\s+|new\s+)?(?:task|todo|to[- ]?do)(?:\s*[:\-]\s*|\s+(?:to|for)\s+|\s+)(.+?)[.!]?$/i,
]

// Local composer command: never sent to the model and never invents a target.
export function parseAddTaskCommand(input: string): string | null {
  for (const [index, pattern] of addTaskPatterns.entries()) {
    const match = pattern.exec(input.trim())
    if (!match) continue
    const title = match[1].trim().replace(/[.!]+$/g, '').trim()
    if (!title) continue
    if (index === 1 && /^(?:to|for)$/i.test(title)) continue
    return title
  }
  return null
}
