import 'maplibre-gl/dist/maplibre-gl.css'
import './styles.css'

import type { Map as MLMap } from 'maplibre-gl'
import { colorForIndex } from './io/ids'
import { docFromOverlays, isImageFile, overlayFromImage } from './io/imageOverlay'
import { loadFiles } from './io/loadFile'
import { applyBasemap, createMap, fitTo, setTerrain } from './map/mapView'
import { syncOverlayLayers } from './map/overlayLayers'
import { PEAK_LAYERS, ensurePeaks } from './map/peaks'
import { closeWaypointPopup, showPeakPopup, showPointPopup, showWaypointPopup } from './map/waypointPopup'
import { distanceAlong, elevationOf, nearestPointOnTrack, terrainElevation } from './map/elevation'
import { syncTileLayers } from './map/tileLayers'
import { syncCornerLayer, syncDraftLayer, syncTrackLayers, syncVertexLayer, visiblePositions } from './map/trackLayers'
import { bounds, formatDistance, formatTime } from './model/stats'
import { checkpoint, onHistoryChange, redo, undo } from './model/history'
import { loadLayerPreferences, saveLayerPreferences } from './model/persist'
import { loadSession, saveSession } from './model/session'
import { addDocs, addLayers, getState, setSelection, subscribe } from './model/store'
import { findTrack, findWaypoint, selectionKey, type AppState, type Selection } from './model/types'
import { installCameraTool } from './edit/cameraTool'
import { installVertexTool } from './edit/vertexTool'
import { installDrawTool } from './edit/drawTool'
import { renderDrawBar } from './ui/drawBar'
import { openExportDialog } from './ui/exportDialog'
import { openMergeDialog } from './ui/mergeDialog'
import { renderPanel, setTab, togglePanel } from './ui/panel'
import { initSidebar, toggleSidebar } from './ui/sidebar'
import { initDropZone } from './ui/dropZone'
import { initToasts, toast } from './ui/toasts'
import { renderToolbar } from './ui/toolbar'

const mapEl = document.getElementById('map') as HTMLElement
const panelEl = document.getElementById('panel') as HTMLElement
const toolbarEl = document.getElementById('toolbar') as HTMLElement
const drawBarEl = document.getElementById('drawbar') as HTMLElement
initToasts(document.getElementById('toasts') as HTMLElement)

let lastBasemapId = `${getState().basemapId}|`
let map: MLMap | null = null
// Map sources only exist once the style has loaded; renders before that are UI-only.
let styleReady = false
let terrainOn = false
let drawingCursor = false

function positionsFor(state: AppState, sel: Selection) {
  const doc = state.docs.find((d) => d.id === sel.docId)
  if (!doc) return []
  if (sel.kind === 'track') return doc.tracks.find((t) => t.id === sel.id)?.geometry.coordinates ?? []
  if (sel.kind === 'waypoint') {
    const w = doc.waypoints.find((x) => x.id === sel.id)
    return w ? [w.geometry.coordinates] : []
  }
  return doc.overlays.find((o) => o.id === sel.id)?.corners ?? []
}

const hooks = {
  mergeTracks: () => openMergeDialog(),
  exportDocs: () => openExportDialog(),
  exportDoc: (docId: string, filename: string) => openExportDialog({ docId, filename }),
  zoomTo(sel: Selection) {
    const box = bounds(positionsFor(getState(), sel))
    if (box && map) fitTo(map, box)
  },
  viewportBounds(): [number, number, number, number] | null {
    if (!map) return null
    const b = map.getBounds()
    return [b.getWest(), b.getSouth(), b.getEast(), b.getNorth()]
  },
}

function fitAll(): void {
  const box = bounds(visiblePositions(getState()))
  if (!box) {
    toast('目前沒有可顯示的內容')
    return
  }
  if (map) fitTo(map, box)
}

/** Images are not a file format to parse — they are placed on the map. */
function openImages(images: File[]): boolean {
  if (!images.length || !map) return false
  if (!getState().imageOverlays) {
    toast(`已忽略 ${images.length} 張圖片：圖片疊圖預設關閉，可在「圖層」面板開啟`, 'error')
    return false
  }
  const box = hooks.viewportBounds()
  if (!box) return false
  const overlays = images.map((file) => overlayFromImage(file, box))
  checkpoint(`加入疊圖 ${overlays.length} 張`)
  addDocs([docFromOverlays(overlays.length === 1 ? overlays[0]!.name : '疊圖', overlays)])
  toast('已加入疊圖。進入編輯模式後拖曳四角校正位置。')
  return true
}

async function openFiles(all: File[]): Promise<void> {
  const images = all.filter(isImageFile)
  const files = all.filter((f) => !isImageFile(f))
  const placedImages = openImages(images)

  if (!files.length) return
  const { results, errors } = await loadFiles(files)
  for (const err of errors) toast(`${err.name}：${err.message}`, 'error')

  for (const warning of results.flatMap((r) => r.warnings)) toast(warning)

  const overlaysFound = results.reduce((n, r) => n + r.doc.overlays.length, 0)
  if (overlaysFound && !getState().imageOverlays) {
    toast(`檔案內有 ${overlaysFound} 個圖片疊圖，可在「圖層」面板開啟顯示`)
  }

  const skipped = results.flatMap((r) => r.skipped)
  if (skipped.length) {
    const more = skipped.length > 1 ? `，另有 ${skipped.length - 1} 項` : ''
    toast(`略過：${skipped[0]}${more}`, 'error')
  }

  const importedLayers = addLayers(results.flatMap((r) => r.tiles))
  if (importedLayers.length) toast(`已加入 ${importedLayers.length} 個圖磚圖層`)

  // A KML that only defines raster layers has no geometry to list as a file.
  const docs = results
    .map((r) => r.doc)
    .filter((d) => d.tracks.length || d.waypoints.length || d.overlays.length)
  if (!docs.length) {
    if (!placedImages && !importedLayers.length) toast('檔案裡沒有可顯示的內容', 'error')
    return
  }
  checkpoint('開啟檔案')

  // Continue the palette across files so two documents don't both open in red.
  let colorIndex = getState().docs.reduce((n, d) => n + d.tracks.length, 0)
  for (const doc of docs) {
    for (const track of doc.tracks) track.color = colorForIndex(colorIndex++)
  }
  addDocs(docs)

  const box = bounds(
    docs.flatMap((d) => [
      ...d.tracks.flatMap((t) => t.geometry.coordinates),
      ...d.waypoints.map((w) => w.geometry.coordinates),
      ...d.overlays.flatMap((o) => o.corners),
    ]),
  )
  if (box && map) fitTo(map, box)
  toast(`已開啟 ${docs.length} 個檔案`)
}

/**
 * Pointer moves arrive faster than the screen refreshes, and each map sync
 * re-uploads whole track geometries. Collapse them to one per frame: the user
 * cannot see the intermediate states anyway.
 */
let queuedState: AppState | null = null
let queuedFrame = 0

function scheduleMapSync(state: AppState): void {
  queuedState = state
  if (queuedFrame) return
  queuedFrame = requestAnimationFrame(() => {
    queuedFrame = 0
    const next = queuedState
    queuedState = null
    if (next) syncMap(next)
  })
}

let peakError = false

function syncPeaks(map: MLMap, state: AppState): void {
  for (const layer of PEAK_LAYERS) {
    map.setLayoutProperty(layer, 'visibility', state.showPeaks ? 'visible' : 'none')
  }
  if (!state.showPeaks || peakError) return
  // Relative to the page, so it resolves under the GitHub Pages subpath too.
  void ensurePeaks(map, new URL('data/peaks.json', document.baseURI).toString()).catch(() => {
    peakError = true
    toast('山頭清單載入失敗', 'error')
  })
}

function syncMap(state: AppState): void {
  if (!map || !styleReady) return

  const basemapKey = `${state.basemapId}|${state.customBasemapUrl ?? ''}`
  if (basemapKey !== lastBasemapId) {
    lastBasemapId = basemapKey
    applyBasemap(map, state.basemapId, state.customBasemapUrl)
  }
  if (state.terrain !== terrainOn) {
    terrainOn = state.terrain
    setTerrain(map, state.terrain)
  }
  // A popup left open over hidden waypoints is just a stray label.
  if (!state.showWaypoints) closeWaypointPopup()

  syncPeaks(map, state)
  syncTrackLayers(map, state)
  syncVertexLayer(map, state)
  syncCornerLayer(map, state)
  syncDraftLayer(map, state)
  // Only on a change of mode, so a hover pointer set meanwhile is left alone.
  const drawing = state.drawing !== null
  if (drawing !== drawingCursor) {
    drawingCursor = drawing
    map.getCanvas().style.cursor = drawing ? 'crosshair' : ''
  }
  syncTileLayers(map, state)
  syncOverlayLayers(map, state)
}

function render(state: AppState): void {
  renderToolbar(toolbarEl, state, {
    openFiles: (files) => void openFiles(files),
    exportDocs: openExportDialog,
    mergeTracks: openMergeDialog,
    fitAll,
    togglePanel: () => togglePanel(panelEl),
    // Re-render so the chevron flips; the panel keeps its own lock.
    toggleSidebar: () => {
      toggleSidebar()
      render(getState())
    },
    openLayers: () => {
      setTab('layers')
      togglePanel(panelEl, true)
      renderPanel(panelEl, getState(), hooks)
    },
  })
  renderPanel(panelEl, state, hooks)
  renderDrawBar(drawBarEl, state)
  scheduleMapSync(state)
}

function selectFromMap(features: maplibregl.MapGeoJSONFeature[], at?: maplibregl.LngLat): void {
  const key = features[0]?.properties?.['key']
  if (typeof key !== 'string') return
  const [kind, docId, id] = key.split(':')
  if (!kind || !docId || !id) return
  setSelection({ kind, docId, id } as Selection)
  setTab('info')
  renderPanel(panelEl, getState(), hooks)

  if (kind === 'waypoint' && at && map) showWaypointPopup(map, getState(), key, at)
  else closeWaypointPopup()
}

/**
 * Right-click reads a height without disturbing the selection. Anything the
 * file supplied a height for wins; bare ground falls back to the DEM.
 */
function elevationFromFile(
  features: maplibregl.MapGeoJSONFeature[],
  at: maplibregl.LngLat,
): { elevation: number; detail?: string } | null {
  const key = features[0]?.properties?.['key']
  if (typeof key !== 'string') return null
  const [kind, docId, id] = key.split(':')
  if (!docId || !id) return null
  const state = getState()

  if (kind === 'waypoint') {
    const wpt = findWaypoint(state, docId, id)
    const ele = elevationOf(wpt?.geometry.coordinates)
    return ele === null ? null : { elevation: ele, detail: wpt?.name }
  }

  if (kind !== 'track') return null
  const track = findTrack(state, docId, id)
  const point = track ? nearestPointOnTrack(track, at.lng, at.lat) : null
  const ele = elevationOf(point?.position)
  if (!track || !point || ele === null) return null

  const parts = [`${track.name}　${formatDistance(distanceAlong(track, point.index))} 處`]
  const time = track.props.times?.[point.index]
  if (time) parts.push(formatTime(time))
  return { elevation: ele, detail: parts.join('\n') }
}

/**
 * The DEM fetch is async and the user may right-click again meanwhile, so only
 * the newest request is allowed to open a popup.
 */
let elevationRequest = 0

async function showElevationAt(
  features: maplibregl.MapGeoJSONFeature[],
  at: maplibregl.LngLat,
): Promise<void> {
  if (!map) return
  const mine = ++elevationRequest

  const fromFile = elevationFromFile(features, at)
  if (fromFile) {
    showPointPopup(map, at, { ...fromFile, source: 'file' })
    return
  }

  // Coordinates need nothing but the click, so show them at once rather than
  // making the user wait on a DEM tile that may never arrive.
  showPointPopup(map, at, { elevation: null, source: 'terrain' })
  const ele = await terrainElevation(at.lng, at.lat, map.getZoom())
  if (ele === null || mine !== elevationRequest || !map) return
  showPointPopup(map, at, { elevation: ele, source: 'terrain' })
}

async function restoreSession(): Promise<void> {
  const docs = await loadSession()
  if (!docs.length || getState().docs.length) return
  addDocs(docs)
  const box = bounds(visiblePositions(getState()))
  if (box && map) fitTo(map, box)
  toast(`已還原上次的 ${docs.length} 個檔案`)
}

function installShortcuts(): void {
  document.addEventListener('keydown', (e) => {
    const mod = e.metaKey || e.ctrlKey
    if (!mod || e.key.toLowerCase() !== 'z') return
    const target = e.target as HTMLElement | null
    if (target && /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName)) return
    e.preventDefault()
    const label = e.shiftKey ? redo() : undo()
    if (label) toast(`${e.shiftKey ? '重做' : '復原'}：${label}`)
  })
}

function start(): void {
  // Before the map so the grid settles at its final width on the first frame.
  initSidebar()

  map = createMap(mapEl, getState().basemapId)
  // 'style.load' fires as soon as the style is applied; 'load' also waits for
  // the first tiles, which never arrive when the tile host is unreachable.
  map.on('style.load', () => {
    styleReady = true
    render(getState())
  })

  // The map is created before the grid has laid out, and the mobile sheet
  // changes the viewport; keep the canvas matched to its container.
  new ResizeObserver(() => map?.resize()).observe(mapEl)

  // Which editing handles are drawn depends on what is on screen, and panning
  // is not a state change — so recompute them when the camera settles.
  map.on('moveend', () => {
    if (map && styleReady) syncVertexLayer(map, getState())
  })

  /**
   * Waypoints win over tracks. queryRenderedFeatures orders by draw order, not
   * by the layers you ask for, so a waypoint sitting on its own track would
   * otherwise be unselectable — and it is much the smaller target.
   */
  // queryRenderedFeatures throws on a layer that does not exist, and the hit
  // layers are only added once there is something to draw.
  const query = (point: maplibregl.Point, layer: string) =>
    map!.getLayer(layer) ? map!.queryRenderedFeatures(point, { layers: [layer] }) : []

  const hitTest = (point: maplibregl.Point) => {
    const waypoints = query(point, 'waypoint-hit')
    return waypoints.length ? waypoints : query(point, 'track-hit')
  }

  map.on('click', (e) => {
    const state = getState()
    // The draw tool owns every tap while drawing, tracks and waypoints included.
    if (state.drawing) return
    const hits = hitTest(e.point)

    if (state.editing) {
      // In editing mode the vertex tool owns taps on the current track; only
      // a tap on a *different* feature should change the selection.
      const current = state.selection ? selectionKey(state.selection) : ''
      const other = hits.find((f) => f.properties?.['key'] !== current)
      if (other) selectFromMap([other], e.lngLat)
      return
    }

    if (hits.length) {
      selectFromMap(hits, e.lngLat)
      return
    }

    setSelection(null)
    // Peaks are reference data, not something to select — just name them.
    const peak = query(e.point, 'peak-hit')[0]
    if (peak && getState().showPeaks) showPeakPopup(map!, peak, e.lngLat)
    else closeWaypointPopup()
  })
  // Right-click asks "how high is this?" without touching the selection.
  // MapLibre raises contextmenu for a touch long-press too, so this works on
  // mobile as well; the browser's own menu would otherwise cover the popup.
  map.getCanvasContainer().addEventListener('contextmenu', (e) => e.preventDefault())
  map.on('contextmenu', (e) => {
    void showElevationAt(hitTest(e.point), e.lngLat)
  })

  for (const layer of ['waypoint-hit', 'track-hit']) {
    // While drawing, a tap on a track adds a point rather than selecting it.
    const idle = () => (getState().drawing ? 'crosshair' : '')
    map.on('mouseenter', layer, () => (map!.getCanvas().style.cursor = getState().drawing ? 'crosshair' : 'pointer'))
    map.on('mouseleave', layer, () => (map!.getCanvas().style.cursor = idle()))
  }

  // Handy for poking at the map from the dev console; never shipped.
  if (import.meta.env.DEV) (window as unknown as Record<string, unknown>)['__map'] = map

  installCameraTool(map)
  installVertexTool(map)
  installDrawTool(map)
  // On a phone the open sheet covers most of the map you are about to tap on.
  let wasDrawing = false
  subscribe((state) => {
    const drawing = state.drawing !== null
    if (drawing && !wasDrawing) togglePanel(panelEl, false)
    wasDrawing = drawing
  })
  loadLayerPreferences()
  void restoreSession()

  let saveTimer: number | undefined
  let savedDocs = getState().docs
  subscribe((state) => {
    // Sliders and drags fire continuously; write at most once per idle moment.
    window.clearTimeout(saveTimer)
    saveTimer = window.setTimeout(() => {
      saveLayerPreferences(state)
      if (state.docs !== savedDocs) {
        savedDocs = state.docs
        void saveSession(state.docs)
      }
    }, 600)
  })
  initDropZone(document.body, (files) => void openFiles(files))
  onHistoryChange(() => render(getState()))
  installShortcuts()
  subscribe(render)
  render(getState())
}

start()
