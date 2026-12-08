import type { LineString, Point } from 'geojson'

/** Format a document was read from. Kept so export can round-trip faithfully. */
export type SourceFormat = 'gpx' | 'kml' | 'kmz' | 'geojson'

/** Per-point data GPX/KML carry alongside coordinates (elevation lives in the coord). */
export interface PointProps {
  /** ISO timestamps, index-aligned with the coordinates. Sparse arrays allowed. */
  times?: (string | null)[]
}

export interface Track {
  id: string
  name: string
  /** Colour used on the map, `#rrggbb`. */
  color: string
  visible: boolean
  geometry: LineString
  props: PointProps
  /** Unrecognised tags from the source file, re-emitted on export where possible. */
  extra?: Record<string, unknown>
}

export interface Waypoint {
  id: string
  name: string
  description?: string
  visible: boolean
  geometry: Point
  extra?: Record<string, unknown>
}

/** A georeferenced image pinned to the map (KML GroundOverlay, or user-supplied). */
export interface Overlay {
  id: string
  name: string
  visible: boolean
  opacity: number
  /** Corners in clockwise order from top-left: [nw, ne, se, sw]. */
  corners: [number, number][]
  /** Object URL for display. */
  url: string
  /** Original bytes, so the image can be repacked into a KMZ on export. */
  blob?: Blob
}

/**
 * An XYZ raster layer, as Google Earth writes it in a GroundOverlay's
 * gx:MapTilePyramid. This is how the historical-map and 魯地圖 KMLs work.
 */
export interface TileLayer {
  id: string
  name: string
  visible: boolean
  opacity: number
  /** Template with {z}/{x}/{y} placeholders. */
  url: string
  /** [west, south, east, north], when the source declares an extent. */
  bounds?: [number, number, number, number]
  minzoom: number
  maxzoom: number
  /** Some pyramids number rows from the south; this flips y. */
  tms: boolean
  /** Where it came from — a built-in name, or the file that defined it. */
  origin: string
}

/** One opened file. */
export interface Doc {
  id: string
  name: string
  sourceFormat: SourceFormat
  tracks: Track[]
  waypoints: Waypoint[]
  overlays: Overlay[]
}

export type Selection =
  | { kind: 'track'; docId: string; id: string }
  | { kind: 'waypoint'; docId: string; id: string }
  | { kind: 'overlay'; docId: string; id: string }

/** A route being drawn by hand, not yet written into any document. */
/** Tap to place points, or drag to draw freehand. */
export type DrawMode = 'tap' | 'free'

export interface Drawing {
  points: [number, number][]
  /** How many points each tap or stroke added, so undo removes a whole stroke. */
  steps: number[]
  /** Drawing on from the end of this track; null starts a new one. */
  target: { docId: string; trackId: string } | null
  /** Waiting on terrain heights before the route is written; the draft is frozen. */
  saving: boolean
}

export interface AppState {
  docs: Doc[]
  /**
   * Raster layers stacked over the basemap, shared across files: built-ins
   * plus anything an imported KML defined. First in the array draws lowest.
   */
  layers: TileLayer[]
  selection: Selection | null
  basemapId: string
  /** Tile URL for the "custom" basemap entry, when the user supplied one. */
  customBasemapUrl: string | null
  /** Editing is a mode: it changes what taps on the map do. */
  editing: boolean
  /** 3D terrain view. Editing is disabled while it is on. */
  terrain: boolean
  /** Global waypoint switch. Separate from each waypoint's own `visible`, so
   * flipping it off and on again does not forget what was hidden by hand. */
  showWaypoints: boolean
  /** Draw waypoint names next to their markers. */
  showWaypointLabels: boolean
  /** The bundled list of Taiwanese peaks, shown as background reference. */
  showPeaks: boolean
  /**
   * Image overlays — dropped pictures and KML GroundOverlays — off by default.
   * Files still keep theirs, so turning this on brings them back.
   */
  imageOverlays: boolean
  /** Index of the point being worked on inside the selected track. */
  vertex: number | null
  /** Drawing mode, and its draft. Exclusive with `editing`. */
  drawing: Drawing | null
  /** Remembered between drawings. */
  drawMode: DrawMode
}

export function selectionKey(s: Selection): string {
  return `${s.kind}:${s.docId}:${s.id}`
}

export function findTrack(state: AppState, docId: string, id: string): Track | undefined {
  return state.docs.find((d) => d.id === docId)?.tracks.find((t) => t.id === id)
}

export function findWaypoint(state: AppState, docId: string, id: string): Waypoint | undefined {
  return state.docs.find((d) => d.id === docId)?.waypoints.find((w) => w.id === id)
}

export function findOverlay(state: AppState, docId: string, id: string): Overlay | undefined {
  return state.docs.find((d) => d.id === docId)?.overlays.find((o) => o.id === id)
}

export function findLayer(state: AppState, id: string): TileLayer | undefined {
  return state.layers.find((t) => t.id === id)
}
