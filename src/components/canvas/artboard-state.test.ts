import { describe, expect, it } from 'vitest'
import { artboardState } from './artboard-state'

describe('artboard visual state', () => {
  it('marks the grid owner active without an explicit selection', () => {
    expect(artboardState('first', 'first', null)).toBe('active')
    expect(artboardState('second', 'first', null)).toBe('inactive')
  })

  it('moves the active state when grid ownership changes', () => {
    expect(artboardState('first', 'second', null)).toBe('inactive')
    expect(artboardState('second', 'second', null)).toBe('active')
  })

  it('gives explicit selection precedence over grid ownership', () => {
    expect(artboardState('first', 'first', 'first')).toBe('selected')
    expect(artboardState('second', 'first', 'second')).toBe('selected')
  })
})
