export const lessons = [
  {
    title: 'Eigenvalues & eigenvectors',
    group: 'In progress',
    section: '4.1',
    time: 25,
    prompt: String.raw`Let’s start with the picture. The white arrow is your vector $\mathbf v$. The blue one shows where it lands after this transformation:

$$
A=\begin{pmatrix}2 & 1 \\ 1 & 2\end{pmatrix},\qquad A\mathbf v=\lambda\mathbf v.
$$

Can you find a direction where the matrix **stretches the vector without turning it**?`,
    hint: 'Compare the two arrows. Can one be a scalar multiple of the other if they point along different lines?',
    review:
      'A scalar multiple of a nonzero vector stays on the same line through the origin (or becomes zero). Try rotating to 45°. What scale factor do you see?',
  },
  {
    title: 'Determinants & cofactors',
    group: 'Review due',
    section: '3.2',
    time: 5,
    prompt: String.raw`Expand along the second row. Write the signs before evaluating the minors.
$$\begin{vmatrix} 1&0&2\\ 3&4&5\\ 0&1&2\end{vmatrix}$$`,
    hint: 'What sign does $(-1)^{i+j}$ give at position $(2,1)$?',
    review:
      'In the second row the signs alternate $-,+, -$. The expansion is $-3(-2)+4(2)-5(1)=9$.',
  },
  {
    title: 'Null space & rank',
    group: 'Review due',
    section: '2.4',
    time: 5,
    prompt:
      'A $3 \\times 5$ matrix has two pivots. How many vectors are in a basis for its null space? Justify your answer.',
    hint: 'Which dimension tells you how many variables you started with?',
    review:
      'There are five variables and two pivots, leaving three free variables. Rank–nullity gives $5-2=3$.',
  },
  {
    title: 'Orthogonal projections',
    group: 'Up next',
    section: '4.2',
    time: 20,
    prompt:
      'Project $(3,1)$ onto the line spanned by $(1,1)$. How could you check your answer geometrically?',
    hint: 'What should the residual be perpendicular to?',
    review: 'The projection is $(2,2)$. The residual $(1,-1)$ is orthogonal to $(1,1)$.',
  },
  {
    title: 'Spectral theorem',
    group: 'Up next',
    section: '4.3',
    time: 20,
    prompt:
      'What does the spectral theorem guarantee for a real symmetric matrix? State the conclusion in terms of a basis.',
    hint: 'What extra property can the basis of eigenvectors have?',
    review:
      'There is an orthonormal basis of real eigenvectors. Equivalently, $A=QDQ^T$ for orthogonal $Q$ and real diagonal $D$.',
  },
  {
    title: 'Gaussian elimination',
    group: 'History',
    section: '2.1',
    time: 10,
    prompt:
      'Give a two-equation system with infinitely many solutions. How does its echelon form tell you this?',
    hint: 'Try two equations describing the same line.',
    review:
      'For example, $x+y=1$ and $2x+2y=2$ give one pivot, a free variable and no inconsistency.',
  },
]
export const general = {
  title: 'Today',
  time: 0,
  section: '',
  group: '',
  prompt: 'What would you like to work on? Choose a topic from your study list or send a question.',
  hint: 'Pick one problem you couldn’t start yesterday.',
  review: 'Choose a review from your study list to try an example.',
}
