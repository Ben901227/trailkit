import { canRedo, canUndo, redo, undo } from '../model/history'
import { setEditing, setTerrain, startDrawing, stopDrawing, undoDrawStep } from '../model/store'
import type { AppState } from '../model/types'
import { HELP_URL, clear, h } from './dom'
import { icon } from './icons'
import { isSidebarCollapsed } from './sidebar'

export interface ToolbarHooks {
  exportDocs: () => void
  mergeTracks: () => void
  openLayers: () => void
  openFiles: (files: File[]) => void
  fitAll: () => void
  togglePanel: () => void
  toggleSidebar: () => void
}

export function renderToolbar(host: HTMLElement, state: AppState, hooks: ToolbarHooks): void {
  clear(host)

  const input = h('input', {
    type: 'file',
    multiple: true,
    // Mobile pickers filter unreliably, so accept anything and sniff the content.
    accept: '.gpx,.kml,.kmz,.geojson,.json,.png,.jpg,.jpeg,image/*',
    style: 'display:none',
  }) as HTMLInputElement
  input.addEventListener('change', () => {
    if (input.files?.length) hooks.openFiles(Array.from(input.files))
    input.value = ''
  })

  // While drawing, undo means the draft's last tap or stroke — as ⌘Z does — so a phone
  // user never reverts an earlier file change with a draft still on the map.
  const drawing = state.drawing
  const undoBtn = h(
    'button.icon',
    {
      title: drawing ? '撤銷上一步 (⌘Z)' : '復原 (⌘Z)',
      onclick: () => (drawing ? undoDrawStep() : undo()),
    },
    icon('undo'),
  )
  const redoBtn = h('button.icon', { title: '重做 (⇧⌘Z)', onclick: () => redo() }, icon('redo'))
  ;(undoBtn as HTMLButtonElement).disabled = drawing
    ? !drawing.points.length || drawing.saving
    : !canUndo()
  ;(redoBtn as HTMLButtonElement).disabled = drawing !== null || !canRedo()

  const collapsed = isSidebarCollapsed()

  host.append(
    h(
      'button.icon.desktop-only',
      {
        title: collapsed ? '展開側邊欄' : '收合側邊欄',
        'aria-expanded': String(!collapsed),
        'aria-controls': 'panel',
        onclick: hooks.toggleSidebar,
      },
      icon(collapsed ? 'chevronRight' : 'chevronLeft'),
    ),
    h('span.title', {}, 'trailkit'),
    h('button.primary', { onclick: () => input.click() }, '開啟檔案'),
    input,
    h('button.desktop-only', { onclick: hooks.mergeTracks, title: '合併多條軌跡' }, '合併'),
    h('button.desktop-only', { onclick: hooks.exportDocs, title: '匯出檔案' }, '匯出'),
    undoBtn,
    redoBtn,
    h(
      'button' + (state.editing ? '.primary' : ''),
      {
        title: state.terrain ? '3D 檢視下無法編輯' : '編輯選取的項目',
        onclick: () => setEditing(!state.editing),
        disabled: state.terrain || state.drawing !== null,
      },
      state.editing ? '編輯中' : '編輯',
    ),
    h(
      'button' + (state.drawing ? '.primary' : ''),
      {
        title: state.terrain ? '3D 檢視下無法繪製' : '在地圖上點出新路線',
        onclick: () => (state.drawing ? stopDrawing() : startDrawing(null)),
        disabled: state.terrain || state.drawing?.saving === true,
      },
      state.drawing ? '繪製中' : '繪製',
    ),
    h(
      'button' + (state.terrain ? '.primary' : ''),
      {
        title: state.drawing ? '繪製中無法切換 3D' : '3D 地形檢視（只能瀏覽）',
        onclick: () => setTerrain(!state.terrain),
        disabled: state.drawing !== null,
      },
      '3D',
    ),
    h('button', { onclick: hooks.fitAll, title: '縮放到全部內容' }, '全覽'),
    h('span.spacer'),
    h('button.layers-shortcut', { onclick: hooks.openLayers, title: '底圖與疊加圖層' }, '圖層'),
    h(
      'button.desktop-only',
      {
        title: '使用說明',
        onclick: () => window.open(HELP_URL, '_blank', 'noreferrer'),
      },
      '說明',
    ),
    h('button.sheet-toggle', { onclick: hooks.togglePanel }, '面板'),
  )
}
