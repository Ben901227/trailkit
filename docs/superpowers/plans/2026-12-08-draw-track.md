# 手繪軌跡 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 新增「繪製」模式：在地圖上點出新軌跡，或從既有軌跡的終點接著畫。

**Architecture:** 草稿放在 `AppState.drawing`，用獨立的 GeoJSON 圖層顯示，不寫進 `docs`。按「完成」時才用純函式寫進檔案，並記一次 checkpoint；寫入後再非同步用 DEM 補高度，這次更新不另記復原。

**Tech Stack:** TypeScript、MapLibre GL 4、Vite、Vitest。

**Spec:** `docs/superpowers/specs/2026-12-08-draw-track-design.md`

## Global Constraints

- 介面文字一律用繁體中文。按鈕文字：「繪製」「撤銷上一點」「完成」「取消」「從終點繼續畫」。
- 復原標籤：新軌跡用「繪製軌跡」，接著畫用「延伸軌跡」。
- 新檔案命名為「手繪路線 N」，N 是目前已有的同名前綴檔案數 + 1；`sourceFormat: 'gpx'`。
- 3D 開啟時不能繪製；繪製模式與編輯模式互斥。
- 不新增任何套件。

## Review Focus

- 手機上拖曳平移不會加點：靠 MapLibre 的 `click` 只在沒有拖曳時觸發。在瀏覽器裡驗證。
- 繪製中點到既有軌跡或航點，應該加點，不能改變選取：`main.ts` 的 click handler 在 `drawing` 時要直接 return。
- 繪製中按 ⌘Z 只撤銷草稿的上一點，不能動到檔案的復原紀錄。
- 補高度回來之前使用者就按了復原：`setElevations` 找不到軌跡時要原樣回傳，不能讓軌跡復活。這個情況要有測試。
- 接著畫的目標軌跡在繪製途中被刪除了：完成時找不到目標，就改成存為新檔案。

---

### Task 1: 純函式指令

**Files:** Modify `src/model/commands.ts`; Test `test/commands.test.ts`

**Produces:**
- `appendPoints(docs: Doc[], docId: string, trackId: string, points: [number, number][]): Doc[]`：把點接在尾端；原本有 `times` 的話，用 `null` 補齊長度。
- `drawnDoc(name: string, points: [number, number][], color: string): Doc`：建立一個檔案，裡面一條同名、visible 的軌跡，`props: {}`。
- `setElevations(docs: Doc[], docId: string, trackId: string, from: number, heights: (number | null)[]): Doc[]`：從 index `from` 開始寫入高度。`null` 的點維持原樣。找不到軌跡時回傳原本的 `docs`（同一個參照）。

- [ ] 寫測試：appendPoints 的長度和 times 補 null、drawnDoc 的形狀、setElevations 寫入與跳過 null、找不到軌跡時 `toBe(docs)`
- [ ] 跑 `npx vitest run test/commands.test.ts`，確認新測試失敗
- [ ] 實作
- [ ] 再跑一次，確認全部通過

### Task 2: 繪製狀態

**Files:** Modify `src/model/types.ts`、`src/model/store.ts`

**Produces:**
- `interface Drawing { points: [number, number][]; target: { docId: string; trackId: string } | null }`，並在 `AppState` 加上 `drawing: Drawing | null`，初始值 `null`
- `startDrawing(target: Drawing['target'])`：同時把 `editing` 設成 false、`vertex` 設成 null
- `addDrawPoint(p)`、`undoDrawPoint()`、`stopDrawing()`
- `setEditing(true)` 和 `setTerrain(true)` 會把 `drawing` 清成 null

- [ ] 實作，跑 `npx tsc --noEmit` 確認通過

### Task 3: 草稿圖層

**Files:** Modify `src/map/mapView.ts`（新增 source `SRC_DRAFT = 'draft'`，以及圖層 `draft-line`（`#2f6fed`、寬 3、dasharray [2,1]）和 `draft-point`（白底藍框、半徑 5），放在 `vertex-hit` 之前）；`src/map/trackLayers.ts` 新增 `syncDraftLayer(map, state)`；`src/main.ts` 的 `syncMap` 呼叫它

- 接著畫時，草稿線的第一個點是目標軌跡的最後一個點。

### Task 4: 繪製工具與完成流程

**Files:** Create `src/edit/drawTool.ts`；Modify `src/main.ts`

**Produces:**
- `installDrawTool(map)`：繪製中點一下就呼叫 `addDrawPoint`
- `finishDrawing(): Promise<void>`：少於兩個點時，用 toast 提示「至少需要兩個點」並停止繪製。有目標軌跡時呼叫 `checkpoint('延伸軌跡')` + `appendPoints`；沒有目標，或目標已經不存在時，呼叫 `checkpoint('繪製軌跡')` + `addDocs(drawnDoc(...))`。完成後選取這條軌跡，再用 `terrainElevation(lng, lat, 14)` 平行取得高度，最後 `setDocs(setElevations(...))`。
- 快捷鍵（只在繪製中生效）：Enter 呼叫 finishDrawing、Esc 呼叫 stopDrawing、⌘Z 呼叫 undoDrawPoint。在 `main.ts` 的 `installShortcuts` 裡優先處理。
- `main.ts` 的 map click handler 在 `state.drawing` 時直接 return。
- 繪製中地圖游標設為 `crosshair`。

### Task 5: 介面與文件

**Files:** Create `src/ui/drawBar.ts`；Modify `index.html`（新增 `<div id="drawbar"></div>`）、`src/ui/toolbar.ts`、`src/ui/trackEditor.ts` 或 inspector、`src/styles.css`、`README.md`

- 工具列：「繪製」按鈕，手機也顯示。3D 時停用，繪製中變成 primary 樣式。
- drawBar：浮在地圖上方中央，顯示「N 點 · 距離」，以及三顆按鈕：撤銷上一點（沒有點時停用）、完成、取消。只在繪製中顯示。
- 軌跡資訊：在編輯動作旁加「從終點繼續畫」按鈕。
- README：在「編輯軌跡」之後新增「繪製軌跡」一節。

### Task 6: 驗證

- [ ] `npm test`、`npm run build` 都通過
- [ ] 在瀏覽器預覽中，分別用桌面和手機尺寸：畫一條新軌跡、撤銷上一點、完成後確認有高度、按 ⌘Z 整條消失、從終點繼續畫、確認拖曳平移不會加點
