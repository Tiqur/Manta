import { test, expect } from 'vitest'
import { openuiInstructions, validateOpenUI } from '../../src/server/openui.ts'

const valid = `root = Stack([title, note, xSlider, readout, reset])
title = MarkDownRenderer("**Explore a parabola**")
note = MarkDownRenderer("Move the slider to see how $f(x)=x^2$ changes.")
$x = [2]
xSlider = Slider("x", "continuous", -5, 5, 0.5, [2], "x value", null, $x)
readout = MarkDownRenderer("$f(" + @Round($x[0], 1) + ") = " + @Round($x[0] * $x[0], 2) + "$")
reset = Button("Reset to 2", @Set($x, [2]), "secondary")`

test('server OpenUI prompt and validation accept valid programs', () => {
  expect(openuiInstructions).toContain('present_openui')
  expect(openuiInstructions).toContain('Stack(children')
  expect(openuiInstructions).toContain('MarkDownRenderer')
  expect(validateOpenUI(valid)).toEqual({ valid: true })
})

test('server OpenUI validation rejects unknown components and bad references', () => {
  const unknown = validateOpenUI('root = Stack([x])\nx = Nope("hi")')
  expect(unknown.valid).toBe(false)
  if (!unknown.valid) expect(unknown.error).toContain('Unknown component')
  expect(validateOpenUI('root = Stack([missing])').valid).toBe(false)
  expect(validateOpenUI('root = Stack([title])\ntitle = TextContent("Unused")\nextra = TextContent("Orphan")').valid).toBe(false)
})
