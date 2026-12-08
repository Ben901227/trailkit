import type { Position } from 'geojson'
import { finishDrawing } from '../edit/drawTool'
import { formatDistance, haversine } from '../model/stats'
import { setDrawMode, stopDrawing, undoDrawStep } from '../model/store'
import { findTrack, type AppState, type DrawMode } from '../model/types'
import { clear, h } from './dom'

/** Length of the draft, including the join to the track it continues. */
function draftLength(state: AppState): number {
  const drawing = state.drawing
  if (!drawing) return 0
  const target = drawing.target && findTrack(state, drawing.target.docId, drawing.target.trackId)
  const last = target?.geometry.coordinates.at(-1)
  const line: Position[] = [...(last ? [last] : []), ...drawing.points]
  let total = 0
  for (let i = 1; i < line.length; i++) total += haversine(line[i - 1]!, line[i]!)
  return total
}

/**
 * Floating controls for drawing mode. Every action has a button here, because
 * on a phone there is no Enter, Esc or double-click to fall back on.
 */
export function renderDrawBar(host: HTMLElement, state: AppState): void {
  clear(host)
  const drawing = state.drawing
  host.hidden = !drawing
  if (!drawing) return

  const count = drawing.points.length
  const saving = drawing.saving
  const status = saving
    ? '補上高度並儲存中…'
    : count
      ? `${count} 點 · ${formatDistance(draftLength(state))}`
      : state.drawMode === 'free'
        ? '拖曳畫線；兩指或按住空白鍵拖曳可移動地圖'
        : drawing.target
          ? '點地圖，從終點接著畫'
          : '點地圖加入第一個點'

  const modeButton = (mode: DrawMode, label: string, title: string) =>
    h(
      'button',
      {
        'aria-pressed': String(state.drawMode === mode),
        title,
        disabled: saving,
        onclick: () => setDrawMode(mode),
      },
      label,
    )

  host.append(
    h(
      'div.draw-mode',
      { role: 'group', 'aria-label': '繪製方式' },
      modeButton('tap', '點選', '點一下加一個點，拖曳移動地圖'),
      modeButton('free', '手繪', '拖曳畫線，兩指或空白鍵+拖曳移動地圖'),
    ),
    h('span.draw-status', {}, status),
    h(
      'button',
      { onclick: () => undoDrawStep(), disabled: count === 0 || saving, title: '撤銷上一步 (⌘Z)' },
      '撤銷上一步',
    ),
    h('button', { onclick: () => stopDrawing(), disabled: saving, title: '放棄這次繪製 (Esc)' }, '取消'),
    h(
      'button.primary',
      { onclick: () => void finishDrawing(), disabled: saving, title: '完成 (Enter)' },
      '完成',
    ),
  )
}
