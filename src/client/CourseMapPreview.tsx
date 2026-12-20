import { useState } from 'react'
import { ArrowRight, BookOpen, ChevronRight, Search, X } from 'lucide-react'
import { Prose } from './Prose.tsx'
import './course-map.css'

// Fixed walkthrough data. Nothing here is dispatched to a model or written to the course.
const chapters = [
  ['Vector Spaces', '$\\mathbb R^n$ and $\\mathbb C^n$', 'Definition of Vector Space', 'Subspaces'],
  ['Finite-Dimensional Vector Spaces', 'Span and Linear Independence', 'Bases', 'Dimension'],
  [
    'Linear Maps',
    'Vector Space of Linear Maps',
    'Null Spaces and Ranges',
    'Matrices',
    'Invertibility and Isomorphisms',
    'Products and Quotients of Vector Spaces',
    'Duality',
  ],
  [
    'Polynomials',
    'Zeros of Polynomials',
    'Division Algorithm for Polynomials',
    'Factorization over $\\mathbb C$',
    'Factorization over $\\mathbb R$',
    'Exercises',
  ],
  [
    'Eigenvalues and Eigenvectors',
    'Invariant Subspaces',
    'The Minimal Polynomial',
    'Upper-Triangular Matrices',
    'Diagonalizable Operators',
    'Commuting Operators',
  ],
  [
    'Inner Product Spaces',
    'Inner Products and Norms',
    'Orthonormal Bases',
    'Orthogonal Complements and Minimization Problems',
  ],
  [
    'Operators on Inner Product Spaces',
    'Self-Adjoint and Normal Operators',
    'Spectral Theorem',
    'Positive Operators',
    'Isometries, Unitary Operators, and Matrix Factorization',
    'Singular Value Decomposition',
    'Consequences of Singular Value Decomposition',
  ],
  [
    'Operators on Complex Vector Spaces',
    'Generalized Eigenvectors and Nilpotent Operators',
    'Generalized Eigenspace Decomposition',
    'Consequences of Generalized Eigenspace Decomposition',
    'Trace',
  ],
  [
    'Multilinear Algebra and Determinants',
    'Bilinear Forms and Quadratic Forms',
    'Alternating Multilinear Forms',
    'Determinants',
    'Tensor Products',
  ],
].map(([name, ...titles], i) => ({
  name,
  n: i + 1,
  sections: titles.map((title, j) => ({ title, id: `${i + 1}${String.fromCharCode(65 + j)}` })),
}))
const samples: Record<string, [string, string]> = {
  '1A': [
    'Express a vector as a sum of coordinate vectors',
    'Write $(3,-2,1)$ as a linear combination of the standard basis vectors.',
  ],
  '1B': [
    'Check the vector space axioms',
    'What fails if the scalars are real and the vectors are positive reals with ordinary addition?',
  ],
  '1C': [
    'Prove a set is a subspace',
    'Is $U=\\{(x,y,z)\\in\\mathbb R^3:x+2y=z\\}$ a subspace? Justify your answer.',
  ],
  '2A': [
    'Test a list for linear independence',
    'Are $(1,2),(2,4)$ linearly independent? Prove it.',
  ],
  '2B': [
    'Extend a linearly independent list to a basis',
    'Extend $(1,1,0),(0,1,1)$ to a basis of $\\mathbb R^3$.',
  ],
  '2C': [
    'Determine dimension from a basis',
    'Find the dimension of the space of real polynomials of degree at most four.',
  ],
}
import { Preparation, type Suggestion } from './PreparationPreview.tsx'
export function CourseMapPreview() {
  const [mode, setMode] = useState('Sections'),
    [query, search] = useState('')
  const [scope, setScope] = useState<Record<number, boolean>>({ 1: true, 2: true })
  const [expanded, expand] = useState<Record<number, boolean>>({ 1: true })
  const [open, select] = useState(''),
    [study, start] = useState(''),
    [drafts, write] = useState<Record<string, string>>({})
  const [batch, pick] = useState<string[] | null>(null),
    [hidden, hide] = useState(false),
    [prepared, save] = useState<Suggestion[]>([])
  const skills = (id: string) => prepared.filter((s) => s.section === id)
  const preparing = batch !== null && !hidden
  const pending = chapters.filter((c) => scope[c.n] === undefined)
  const q = query.trim().toLowerCase()
  const editing = mode === 'Edit course'
  const visible = chapters
    .filter((c) => editing || scope[c.n] || q)
    .map((c) => ({
      ...c,
      sections: c.sections.filter((s) =>
        `${c.name} ${s.id} ${s.title} ${skills(s.id)
          .map((x) => x.title)
          .join(' ')}`
          .toLowerCase()
          .includes(q),
      ),
    }))
    .filter((c) => c.sections.length)
  function change(next: string) {
    setMode(next)
    search('')
    select('')
    start('')
  }
  function begin(id: string) {
    select(id)
    start(id)
  }
  const active = chapters.flatMap((c) => c.sections).find((s) => s.id === study)
  function prepare(ids: string[]) {
    pick(ids)
    hide(false)
    select('')
  }
  return (
    <div className="mapDemo">
      <div className="mapSheet">
        <div className="mapLine">
          <span>MATH 110　 /　 Course map</span>
          <a href="?course-map">Reset preview</a>
        </div>
        <h1>Linear Algebra</h1>
        <div className="mapLine">
          <span>
            <BookOpen size={16} /> Linear Algebra Done Right
          </span>
          <small>Preview · No charges or saved changes</small>
        </div>
        {batch !== null && (
          <Preparation
            initial={batch}
            hidden={hidden}
            minimize={hide}
            chapters={chapters.filter((c) => scope[c.n])}
            existing={prepared}
            examples={samples}
            finish={(rows) => {
              pick(null)
              hide(false)
              change('Sections')
              save([...prepared, ...rows])
              if (rows.length) {
                select(rows[0].section)
                expand({ ...expanded, [Number(rows[0].section[0])]: true })
              }
            }}
          />
        )}
        {!preparing && (
          <>
            <nav>
              {['Sections', 'Progress', 'Edit course'].map((m) => (
                <button
                  key={m}
                  disabled={batch !== null && m === 'Edit course'}
                  aria-pressed={mode === m}
                  onClick={() => change(m)}
                >
                  {m}
                </button>
              ))}
            </nav>
            {active ? (
              <section className="mapFocus">
                <button onClick={() => start('')}>← Back to sections</button>
                <h2>
                  {active.id} · <Prose text={active.title} />
                </h2>
                <Prose
                  text={
                    samples[study]?.[1] ??
                    'What is the central claim of this section? Give an example and explain why it fits.'
                  }
                />
                <textarea
                  autoFocus
                  placeholder="Try it without notes…"
                  aria-label="Your attempt"
                  value={drafts[study] ?? ''}
                  onChange={(e) => write({ ...drafts, [study]: e.target.value })}
                />
                <small>Sample study block · Your draft stays here until reload. No grading.</small>
              </section>
            ) : mode === 'Progress' ? (
              <section className="mapFocus">
                <h2>No independent checks yet</h2>
                <p>
                  After your first check, you’ll see what you can solve and what to revisit here.
                </p>
                <button onClick={() => change('Sections')}>Browse sections →</button>
              </section>
            ) : (
              <>
                {!editing && !q && scope[1] && (
                  <section className="mapHero">
                    <div>
                      <small>Try a question · 1C</small>
                      <h2>Subspaces</h2>
                      <p>Can you prove a set is a subspace?</p>
                    </div>
                    <button className="primary" onClick={() => begin('1C')}>
                      Study <ArrowRight size={16} />
                    </button>
                  </section>
                )}
                {editing && (
                  <p>
                    Seven chapter headings were excluded while sections inside them were included.
                    Choose which chapters to study. Changes here are previews.
                  </p>
                )}
                <div className="mapLine mapTools">
                  <label>
                    <Search size={16} />
                    <input
                      aria-label="Find a section"
                      placeholder="Find a section or skill"
                      value={query}
                      onChange={(e) => search(e.target.value)}
                    />
                    {query && (
                      <button aria-label="Clear search" onClick={() => search('')}>
                        <X size={16} />
                      </button>
                    )}
                  </label>
                  {!editing && batch === null && (
                    <button className="prepLaunch" onClick={() => prepare([])}>
                      Prepare skills
                    </button>
                  )}
                  {!editing && batch === null && pending.length > 0 && (
                    <button onClick={() => change('Edit course')}>
                      Review {pending.length} chapter conflicts →
                    </button>
                  )}
                </div>
                {!visible.length && <p>No matching sections.</p>}
                {visible.map(({ n, name, sections }) => {
                  const isOpen = q ? true : (expanded[n] ?? false)
                  const ids = sections
                    .map((s) => s.id)
                    .filter((id) => batch === null && !skills(id).length)
                  return (
                    <section className="mapChapter" key={n}>
                      <button
                        className="mapHead"
                        aria-expanded={isOpen}
                        onClick={() => {
                          expand({ ...expanded, [n]: !isOpen })
                          search('')
                        }}
                      >
                        <ChevronRight size={16} />
                        <small>{String(n).padStart(2, '0')}</small>
                        {name}
                        <small>
                          {scope[n] === undefined
                            ? 'Check scope'
                            : scope[n]
                              ? `${sections.length} sections`
                              : 'Excluded'}
                        </small>
                      </button>
                      {isOpen && (
                        <div className="mapChildren">
                          {(editing || !scope[n]) && (
                            <div className="mapLine">
                              <span>
                                {scope[n] === undefined
                                  ? 'Include this chapter and its sections?'
                                  : 'Chapter scope'}
                              </span>
                              <div>
                                {[true, false].map((v) => (
                                  <button
                                    key={String(v)}
                                    aria-pressed={scope[n] === v}
                                    onClick={() => setScope({ ...scope, [n]: v })}
                                  >
                                    {v ? 'Include' : 'Exclude'}
                                  </button>
                                ))}
                              </div>
                            </div>
                          )}
                          {sections.map(({ id, title }) => (
                            <div key={id} className={open === id ? 'mapSelected' : ''}>
                              <button
                                className="mapSection"
                                aria-expanded={open === id}
                                onClick={() => select(open === id ? '' : id)}
                              >
                                <small>{id}</small>
                                <Prose text={title} />
                                <small>
                                  {skills(id).length
                                    ? `${skills(id).length} untested`
                                    : drafts[id]
                                      ? 'Draft'
                                      : ''}
                                </small>
                                <ChevronRight size={15} />
                              </button>
                              {open === id && (
                                <div className="mapDetail">
                                  {skills(id).map((s) => (
                                    <details key={s.key}>
                                      <summary>
                                        <Prose text={s.title} />
                                      </summary>
                                      Untested · {s.level} · {s.source}
                                      <p>{s.criteria}</p>
                                    </details>
                                  ))}
                                  {scope[n] ? (
                                    <>
                                      <button className="primary" onClick={() => begin(id)}>
                                        Study {id}
                                      </button>
                                      {ids.includes(id) && (
                                        <button onClick={() => prepare([id])}>
                                          Identify skills
                                        </button>
                                      )}
                                    </>
                                  ) : (
                                    <small>Include the chapter above to study it.</small>
                                  )}
                                </div>
                              )}
                            </div>
                          ))}
                          {scope[n] && ids.length > 1 && !editing && (
                            <button onClick={() => prepare(ids)}>
                              Prepare {ids.length} sections together →
                            </button>
                          )}
                        </div>
                      )}
                    </section>
                  )
                })}
                {editing && (
                  <details>
                    <summary>Front &amp; back matter · 10 items</summary>Title, author, contents,
                    two prefaces, acknowledgments, photo credits, symbol index, index and colophon.
                  </details>
                )}
              </>
            )}
          </>
        )}
      </div>
    </div>
  )
}
