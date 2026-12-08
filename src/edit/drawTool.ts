import type { Position } from 'geojson'
import type { Map as MLMap, MapMouseEvent, MapTouchEvent } from 'maplibre-gl'
import { isCameraModifier } from './cameraTool'
import { syncDraftLayer } from '../map/trackLayers'
import { simplifyIndices } from '../model/geometry'
import { colorForIndex } from '../io/ids'
import { terrainElevation } from '../map/elevation'
import { appendPoints, drawnDoc } from '../model/commands'
import { checkpoint } from '../model/history'
import {
  addDocs,
  addDrawPoint,
  addDrawStroke,
  getState,
  setDocs,
  setDrawMode,
  setDrawingSaving,
  setSelection,
  stopDrawing,
  subscribe,
  undoDrawStep,
} from '../model/store'
import { findTrack, type DrawMode, type Drawing } from '../model/types'
import { setTab } from '../ui/panel'
import { toast } from '../ui/toasts'

/** A freehand stroke may stray this far, in screen pixels, from what was drawn. */
const STROKE_TOLERANCE_PX = 2

/** Pointer samples closer than this to the previous one add nothing but noise. */
const SAMPLE_SPACING_PX = 2

/** A stroke whose whole path is shorter than this was meant as a tap. */
const TAP_PATH_PX = 4

const MODE_KEY = 'gpx-editor:draw-mode:v1'

function loadDrawMode(): void {
  try {
    const saved = localStorage.getItem(MODE_KEY)
    if (saved === 'tap' || saved === 'free') setDrawMode(saved as DrawMode)
  } catch {
    // Private mode: start in tap mode every time.
  }
}

function saveDrawMode(mode: DrawMode): void {
  try {
    localStorage.setItem(MODE_KEY, mode)
  } catch {
    // Not remembered; harmless.
  }
}

/** DEM zoom for drawn points: ~10 m cells, the finest the terrain tiles offer here. */
const ELEVATION_ZOOM = 14

/** Past this, save without the heights still missing rather than keep the user waiting. */
const ELEVATION_TIMEOUT_MS = 4000

const DRAWN_PREFIX = '手繪路線'

/** Highest number in use plus one, so deleting an earlier route never repeats a name. */
function nextDrawnName(): string {
  const pattern = new RegExp(`^${DRAWN_PREFIX} (\\d+)$`)
  let highest = 0
  for (const doc of getState().docs) {
    const n = Number(pattern.exec(doc.name)?.[1] ?? 0)
    if (n > highest) highest = n
  }
  return `${DRAWN_PREFIX} ${highest + 1}`
}

/** Points with terrain heights where the DEM answers in time, 2D where it does not. */
async function withElevations(points: [number, number][]): Promise<Position[]> {
  const timeout = new Promise<null>((resolve) => setTimeout(() => resolve(null), ELEVATION_TIMEOUT_MS))
  const heights = await Promise.all(
    points.map(([lng, lat]) => Promise.race([terrainElevation(lng, lat, ELEVATION_ZOOM), timeout])),
  )
  return points.map((p, i) => {
    const ele = heights[i]
    return ele === null || ele === undefined ? [p[0], p[1]] : [p[0], p[1], ele]
  })
}

/**
 * Write the draft into a document, as one undo step, and leave drawing mode.
 * Heights are fetched first so the history snapshot already carries them: a
 * height patched in afterwards would be missing from undo and redo.
 */
export async function finishDrawing(): Promise<void> {
  const drawing = getState().drawing
  if (!drawing || drawing.saving) return

  const hasTarget = (d: Drawing) =>
    d.target !== null && findTrack(getState(), d.target.docId, d.target.trackId) !== undefined
  // Drawing on needs one new point; a new track needs two to be a line.
  const needed = hasTarget(drawing) ? 1 : 2
  if (drawing.points.length < needed) {
    toast(needed === 1 ? '至少需要一個點' : '至少需要兩個點')
    stopDrawing()
    return
  }

  setDrawingSaving()
  const points = await withElevations(drawing.points)

  // Left drawing mode while waiting (3D can still be toggled from elsewhere).
  if (!getState().drawing?.saving) return
  stopDrawing()

  // A target deleted while drawing just means the route becomes a new file.
  const target = hasTarget(drawing) ? drawing.target : null
  let docId: string
  let trackId: string
  if (target) {
    checkpoint('延伸軌跡')
    setDocs(appendPoints(getState().docs, target.docId, target.trackId, points))
    docId = target.docId
    trackId = target.trackId
  } else {
    const trackCount = getState().docs.reduce((n, d) => n + d.tracks.length, 0)
    const doc = drawnDoc(nextDrawnName(), points, colorForIndex(trackCount))
    checkpoint('繪製軌跡')
    addDocs([doc])
    docId = doc.id
    trackId = doc.tracks[0]!.id
  }

  // Tab first: setSelection is what triggers the re-render that shows it.
  setTab('info')
  setSelection({ kind: 'track', docId, id: trackId })
  toast(target ? `已延伸 ${points.length} 個點` : '已建立軌跡，可按「編輯」調整')
}

interface Stroke {
  screen: { x: number; y: number }[]
  lngLat: [number, number][]
  /** Screen distance covered, to tell a tap from a short stroke. */
  path: number
}

function isTouch(e: MapMouseEvent | MapTouchEvent): e is MapTouchEvent {
  return 'touches' in e.originalEvent
}

/**
 * Drawing mode. In tap mode each tap adds a point; MapLibre only raises
 * `click` for a press that did not pan, so dragging still moves the map.
 * In freehand mode a one-finger or mouse drag draws a stroke instead, and the
 * map moves with two fingers, Space+drag or the wheel.
 */
export function installDrawTool(map: MLMap): void {
  loadDrawMode()

  map.on('click', (e) => {
    const state = getState()
    if (!state.drawing || state.drawMode !== 'tap') return
    addDrawPoint([e.lngLat.lng, e.lngLat.lat])
  })

  let stroke: Stroke | null = null
  let spaceHeld = false
  let frame = 0

  const drawLive = () => {
    if (frame) return
    frame = requestAnimationFrame(() => {
      frame = 0
      syncDraftLayer(map, getState(), stroke?.lngLat ?? [])
    })
  }

  /** Drop the stroke in progress, e.g. when a second finger turns it into a pinch. */
  const abort = () => {
    if (!stroke) return
    stroke = null
    map.dragPan.enable()
    drawLive()
  }

  const begin = (e: MapMouseEvent | MapTouchEvent) => {
    const state = getState()
    if (!state.drawing || state.drawing.saving || state.drawMode !== 'free') return
    if (isTouch(e)) {
      // Two fingers mean pan or zoom, never a stroke.
      if (e.originalEvent.touches.length !== 1) return abort()
    } else if (e.originalEvent.button !== 0 || spaceHeld || isCameraModifier(e.originalEvent)) {
      return
    }
    e.preventDefault()
    map.dragPan.disable()
    stroke = { screen: [e.point], lngLat: [[e.lngLat.lng, e.lngLat.lat]], path: 0 }
    drawLive()
  }

  const move = (e: MapMouseEvent | MapTouchEvent) => {
    if (!stroke) return
    if (isTouch(e) && e.originalEvent.touches.length !== 1) return abort()
    const last = stroke.screen[stroke.screen.length - 1]!
    const step = Math.hypot(e.point.x - last.x, e.point.y - last.y)
    if (step < SAMPLE_SPACING_PX) return
    stroke.path += step
    stroke.screen.push(e.point)
    stroke.lngLat.push([e.lngLat.lng, e.lngLat.lat])
    drawLive()
  }

  const end = () => {
    if (!stroke) return
    const done = stroke
    stroke = null
    map.dragPan.enable()
    if (done.path < TAP_PATH_PX) {
      addDrawStroke([done.lngLat[0]!])
      return
    }
    // Simplify in screen space, so "close enough" means what the user could see.
    const keep = simplifyIndices(done.screen, STROKE_TOLERANCE_PX)
    addDrawStroke(keep.map((i) => done.lngLat[i]!))
  }

  map.on('mousedown', begin)
  map.on('touchstart', begin)
  map.on('mousemove', move)
  map.on('touchmove', move)
  // On the window, so a stroke released outside the map still ends.
  window.addEventListener('mouseup', end)
  map.on('touchend', end)
  map.on('touchcancel', abort)

  // Space+drag pans while drawing freehand, as in drawing apps.
  const setSpace = (held: boolean) => {
    if (spaceHeld === held) return
    spaceHeld = held
    map.getCanvas().style.cursor = held ? 'grab' : getState().drawing ? 'crosshair' : ''
  }
  window.addEventListener('keydown', (e) => {
    if (e.code !== 'Space' || getState().drawMode !== 'free' || !getState().drawing) return
    const target = e.target as HTMLElement | null
    // Space on a focused button must still press it.
    if (target && target !== document.body && !target.closest('#map')) return
    e.preventDefault()
    setSpace(true)
  })
  window.addEventListener('keyup', (e) => {
    if (e.code === 'Space') setSpace(false)
  })
  window.addEventListener('blur', () => setSpace(false))

  // Double-tap and double-click would zoom and add two points at once.
  let wasDrawing = false
  let savedMode = getState().drawMode
  subscribe((state) => {
    if (state.drawMode !== savedMode) {
      savedMode = state.drawMode
      saveDrawMode(savedMode)
    }
    const drawing = state.drawing !== null
    if (!drawing) {
      abort()
      setSpace(false)
    }
    if (drawing === wasDrawing) return
    wasDrawing = drawing
    if (drawing) map.doubleClickZoom.disable()
    else map.doubleClickZoom.enable()
  })

  // Capture phase, ahead of the app-wide ⌘Z: while drawing, undo means the last tap or stroke.
  window.addEventListener(
    'keydown',
    (e) => {
      if (!getState().drawing) return
      const target = e.target as HTMLElement | null
      if (target && (/^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName) || target.isContentEditable)) {
        return
      }
      // Enter on a focused button or link must still press it.
      const onMap = !target || target === document.body || target.closest('#map') !== null
      const mod = e.metaKey || e.ctrlKey
      if (mod && e.key.toLowerCase() === 'z') {
        // Redo has nothing to redo inside a draft; swallow it so files stay put.
        if (!e.shiftKey) undoDrawStep()
      } else if (e.key === 'Enter' && onMap) void finishDrawing()
      else if (e.key === 'Escape' && !getState().drawing?.saving) stopDrawing()
      else return
      e.preventDefault()
      e.stopPropagation()
    },
    true,
  )
}
