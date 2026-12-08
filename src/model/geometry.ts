import type { Position } from 'geojson'
import { haversine } from './stats'

export interface NearestSegment {
  /** Index of the segment's first point. */
  index: number
  /** Point on the segment closest to the query, in lng/lat. */
  position: [number, number]
  /** Metres from the query point. */
  distance: number
}

/**
 * Closest point on a polyline. Works in a locally flat projection: longitudes
 * are scaled by cos(lat) so the projection stays near-conformal over the short
 * spans this is used for.
 */
export function nearestOnLine(coords: Position[], query: [number, number]): NearestSegment | null {
  if (coords.length < 2) return null
  const latScale = Math.cos((query[1] * Math.PI) / 180) || 1
  const px = query[0] * latScale
  const py = query[1]

  let best: NearestSegment | null = null
  for (let i = 0; i < coords.length - 1; i++) {
    const a = coords[i]!
    const b = coords[i + 1]!
    const ax = (a[0] ?? 0) * latScale
    const ay = a[1] ?? 0
    const bx = (b[0] ?? 0) * latScale
    const by = b[1] ?? 0
    const dx = bx - ax
    const dy = by - ay
    const lenSq = dx * dx + dy * dy
    const t = lenSq === 0 ? 0 : Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / lenSq))
    const position: [number, number] = [(ax + dx * t) / latScale, ay + dy * t]
    const distance = haversine(query, position)
    if (!best || distance < best.distance) best = { index: i, position, distance }
  }
  return best
}

/** Index of the polyline point nearest the query, or null for an empty line. */
export function nearestVertex(coords: Position[], query: [number, number]): number | null {
  let best: number | null = null
  let bestDistance = Infinity
  coords.forEach((c, i) => {
    const d = haversine(query, c)
    if (d < bestDistance) {
      bestDistance = d
      best = i
    }
  })
  return best
}

/**
 * Douglas–Peucker over screen points: the indices worth keeping so the line
 * never strays more than `tolerance` pixels from the original. The first and
 * last points are always kept. Iterative, so a long stroke cannot overflow
 * the stack.
 */
export function simplifyIndices(points: { x: number; y: number }[], tolerance: number): number[] {
  if (points.length <= 2) return points.map((_, i) => i)
  const keep = new Uint8Array(points.length)
  keep[0] = 1
  keep[points.length - 1] = 1
  const stack: [number, number][] = [[0, points.length - 1]]
  while (stack.length) {
    const [first, last] = stack.pop()!
    const a = points[first]!
    const b = points[last]!
    const dx = b.x - a.x
    const dy = b.y - a.y
    const len = Math.hypot(dx, dy)
    let worst = -1
    let worstDistance = tolerance
    for (let i = first + 1; i < last; i++) {
      const p = points[i]!
      // Distance to the segment's line; to the endpoint when it collapses to a point.
      const d = len === 0 ? Math.hypot(p.x - a.x, p.y - a.y) : Math.abs(dy * p.x - dx * p.y + b.x * a.y - b.y * a.x) / len
      if (d > worstDistance) {
        worst = i
        worstDistance = d
      }
    }
    if (worst < 0) continue
    keep[worst] = 1
    stack.push([first, worst], [worst, last])
  }
  const out: number[] = []
  keep.forEach((k, i) => k && out.push(i))
  return out
}
