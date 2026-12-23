import { memo, useEffect, useRef, useState } from 'react'
import { Expand, Sparkles, SquarePen, X } from 'lucide-react'
import Assistant from '../pages/Assistant'
import styles from './AssistantPanel.module.css'

const Conversation = memo(Assistant)
const WIDTH_KEY = 'pilot-assistant-panel-width'
const DEFAULT_WIDTH = 385
const MIN_WIDTH = 320
const KEYBOARD_STEP = 16

export function AssistantPanel({ agent, visible, standalone, onExpand, onClose }) {
  const panel = useRef(null)
  const drag = useRef(null)
  const [workspaceWidth, setWorkspaceWidth] = useState(0)
  const [preferred, setPreferred] = useState(() => {
    const saved = Number(localStorage.getItem(WIDTH_KEY))
    return Number.isFinite(saved) && saved >= MIN_WIDTH ? saved : DEFAULT_WIDTH
  })
  const [dragWidth, setDragWidth] = useState(null)
  const resizable = visible && !standalone

  useEffect(() => {
    if (!resizable) return
    const workspace = panel.current.parentElement
    const observer = new ResizeObserver(([entry]) => setWorkspaceWidth(entry.contentRect.width))
    observer.observe(workspace)
    return () => {
      observer.disconnect()
      if (drag.current) {
        drag.current = null
        setDragWidth(null)
      }
    }
  }, [resizable])

  const max = workspaceWidth ? Math.floor(workspaceWidth / 2) : Math.max(DEFAULT_WIDTH, preferred)
  const min = Math.min(MIN_WIDTH, max)
  const clamp = (value) => Math.min(max, Math.max(min, Math.round(value)))
  const width = clamp(dragWidth ?? preferred)

  function saveWidth(value) {
    setPreferred(value)
    if (value === DEFAULT_WIDTH) localStorage.removeItem(WIDTH_KEY)
    else localStorage.setItem(WIDTH_KEY, String(value))
  }

  function startDrag(event) {
    if (!event.isPrimary || event.button !== 0) return
    event.currentTarget.setPointerCapture(event.pointerId)
    drag.current = { id: event.pointerId, startX: event.clientX, startWidth: width }
    setDragWidth(width)
  }

  function moveDrag(event) {
    if (drag.current?.id !== event.pointerId) return
    setDragWidth(clamp(drag.current.startWidth + drag.current.startX - event.clientX))
  }

  function cancelDrag(event) {
    if (drag.current?.id !== event.pointerId) return
    drag.current = null
    setDragWidth(null)
  }

  function finishDrag(event) {
    if (drag.current?.id !== event.pointerId) return
    const { startWidth, startX } = drag.current
    if (event.clientX !== startX) {
      const endingWidth = clamp(startWidth + startX - event.clientX)
      if (endingWidth !== startWidth) saveWidth(endingWidth)
    }
    cancelDrag(event)
  }

  function adjustWithKeyboard(event) {
    const widths = {
      ArrowLeft: clamp(width + KEYBOARD_STEP),
      ArrowRight: clamp(width - KEYBOARD_STEP),
      Home: min,
      End: max,
      Enter: DEFAULT_WIDTH,
    }
    if (!Object.hasOwn(widths, event.key)) return
    event.preventDefault()
    saveWidth(widths[event.key])
  }

  return (
    <>
      {resizable && <button className={`shade ai-shade ${styles.shade}`} aria-label="关闭对话" onClick={onClose}/>}
      <div
        ref={panel}
        id="workspace-assistant"
        className={standalone ? 'assistant expanded' : `assistant panel ${styles.panel}`}
        style={standalone ? undefined : { '--assistant-panel-width': `${width}px` }}
        hidden={!visible}
      >
        {resizable && (
          <div
            className={styles.divider}
            data-dragging={dragWidth !== null}
            role="separator"
            tabIndex={0}
            aria-label="调整 AI 助手宽度"
            aria-controls="workspace-assistant"
            aria-orientation="vertical"
            aria-valuemin={min}
            aria-valuemax={max}
            aria-valuenow={width}
            aria-valuetext={width + ' 像素'}
            data-tip-detail="拖动或按左右方向键调整，双击恢复默认宽度。"
            onPointerDown={startDrag}
            onPointerMove={moveDrag}
            onPointerUp={finishDrag}
            onPointerCancel={cancelDrag}
            onLostPointerCapture={cancelDrag}
            onKeyDown={adjustWithKeyboard}
            onDoubleClick={() => saveWidth(DEFAULT_WIDTH)}
          />
        )}
        <header>
          <h2><Sparkles/>AI 助手</h2>
          <button className="icon push" aria-label="新对话" onClick={() => agent.current.clear()}><SquarePen/></button>
          {!standalone && <>
            <button className="icon" aria-label="独立对话" onClick={onExpand}><Expand/></button>
            <button className="icon" aria-label="关闭助手" onClick={onClose}><X/></button>
          </>}
        </header>
        <Conversation ref={agent} visible={visible}/>
      </div>
    </>
  )
}
