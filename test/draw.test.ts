import { beforeEach, describe, expect, it } from 'vitest'
import { simplifyIndices } from '../src/model/geometry'
import {
  addDrawPoint,
  addDrawStroke,
  getState,
  startDrawing,
  stopDrawing,
  undoDrawStep,
} from '../src/model/store'

describe('simplifyIndices', () => {
  it('keeps both ends of a short line', () => {
    expect(simplifyIndices([{ x: 0, y: 0 }], 2)).toEqual([0])
    expect(simplifyIndices([{ x: 0, y: 0 }, { x: 5, y: 5 }], 2)).toEqual([0, 1])
  })

  it('drops points within tolerance of a straight line', () => {
    const line = [0, 1, 2, 3, 4, 5].map((x) => ({ x: x * 10, y: x % 2 ? 1 : 0 }))
    expect(simplifyIndices(line, 2)).toEqual([0, 5])
  })

  it('keeps a corner', () => {
    const corner = [
      { x: 0, y: 0 },
      { x: 10, y: 0 },
      { x: 20, y: 0 },
      { x: 20, y: 10 },
      { x: 20, y: 20 },
    ]
    expect(simplifyIndices(corner, 2)).toEqual([0, 2, 4])
  })
})

describe('draft steps', () => {
  beforeEach(() => {
    stopDrawing()
    startDrawing(null)
  })

  it('undoes a tap one point at a time and a stroke all at once', () => {
    addDrawPoint([0, 0])
    addDrawStroke([
      [1, 1],
      [2, 2],
      [3, 3],
    ])
    addDrawPoint([4, 4])
    expect(getState().drawing!.points).toHaveLength(5)

    undoDrawStep()
    expect(getState().drawing!.points).toHaveLength(4)
    undoDrawStep()
    expect(getState().drawing!.points).toEqual([[0, 0]])
    undoDrawStep()
    expect(getState().drawing!.points).toEqual([])
    undoDrawStep()
    expect(getState().drawing!.points).toEqual([])
  })

  it('ignores an empty stroke', () => {
    addDrawStroke([])
    expect(getState().drawing!.steps).toEqual([])
  })
})
