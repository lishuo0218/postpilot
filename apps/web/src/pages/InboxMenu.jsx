import { useLayoutEffect, useRef } from 'react'
import { createPortal } from 'react-dom'
import { Check } from 'lucide-react'
import styles from './InboxList.module.css'

export function InboxMenu({ anchor, items, close, label }) {
  const ref = useRef(null)
  useLayoutEffect(() => {
    const menu = ref.current
    const { x, y, above, context, target } = anchor
    const { width, height } = menu.getBoundingClientRect()
    const left = context ? x : x - width
    const top = y + height <= innerHeight - 8 ? y : above - height
    menu.style.left = Math.max(8, Math.min(left, innerWidth - width - 8)) + 'px'
    menu.style.top = Math.max(8, Math.min(top, innerHeight - height - 8)) + 'px'
    menu.querySelector('button:not(:disabled)')?.focus({ preventScroll: true })
    const controller = new AbortController()
    const options = { capture: true, signal: controller.signal }
    function outside(event) {
      if (!menu.contains(event.target) && (context || !target.contains(event.target))) close()
    }
    document.addEventListener('pointerdown', outside, options)
    document.addEventListener('scroll', event => {
      if (!menu.contains(event.target)) close()
    }, options)
    window.addEventListener('resize', close, options)
    window.addEventListener('blur', close, { signal: controller.signal })
    return () => controller.abort()
  }, [anchor, close])

  function keyDown(event) {
    if (event.key === 'Escape' || event.key === 'Tab') {
      event.stopPropagation()
      close()
      anchor.target.focus({ preventScroll: true })
      return
    }
    const buttons = Array.from(ref.current.querySelectorAll('button:not(:disabled)'))
    const index = buttons.indexOf(document.activeElement)
    const steps = { ArrowDown: index + 1, ArrowUp: index - 1, Home: 0, End: buttons.length - 1 }
    if (!Object.hasOwn(steps, event.key)) return
    event.preventDefault()
    buttons[(steps[event.key] + buttons.length) % buttons.length].focus()
  }

  return createPortal(<div role="menu" aria-label={label} className={styles.menu} ref={ref} onKeyDown={keyDown}
    onContextMenu={event => event.preventDefault()}>
    {items.map(({ label: text, icon: Icon, action, danger, divided, disabled, checked }) =>
      <button key={text} role={checked == null ? 'menuitem' : 'menuitemradio'} aria-checked={checked}
        tabIndex={-1} disabled={disabled} data-danger={danger} data-divided={divided}
        onClick={() => {
          close()
          anchor.target.focus({ preventScroll: true })
          action()
        }}>
        <Icon size={16}/>{text}{checked && <Check size={16} className="push"/>}
      </button>)}
  </div>, document.body)
}
