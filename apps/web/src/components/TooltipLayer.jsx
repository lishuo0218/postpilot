import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { autoUpdate, computePosition, flip, offset, shift } from '@floating-ui/dom'
import './tooltip.css'

// 有可见文字时用 data-tooltip 补充操作名称，图标按钮直接复用无障碍名称。
const triggers = [
  '[data-tooltip]', 'button[aria-label]:not(.shade)', 'button:disabled[data-disabled-reason]',
  '[role="button"][aria-label]', '[role="separator"][aria-label]', 'label.icon[aria-label]',
  'input[type="checkbox"][aria-label]',
].join(',')

function getHint(target) {
  const control = target.closest(triggers)
  // 只在实际发生省略时展示全文，避免读取输入框中的密码或令牌。
  for (let node = target; node && node !== document.body; node = node.parentElement) {
    if (node instanceof HTMLElement && !node.matches('input,textarea,select') &&
        (node.scrollWidth > node.clientWidth || node.scrollHeight > node.clientHeight)) {
      const style = getComputedStyle(node)
      if (style.textOverflow === 'ellipsis' || Number(style.webkitLineClamp) > 0) {
        const text = node.textContent.trim()
        // 多行邮件中，全文气泡避开整行，避免盖住同一封邮件的发件人。
        if (text) return { anchor: node, reference: node.closest('.mail-link'), label: text }
      }
    }
    if (node === control || node.matches('button,a,input,textarea,[role="button"]')) break
  }
  if (!control) return
  const { tooltip, tipDetail, shortcut, disabledReason } = control.dataset
  const disabled = control.matches(':disabled,[aria-disabled="true"]')
  const label = tooltip || control.getAttribute('aria-label') || (disabled && control.textContent.trim())
  if (!label) return
  return {
    anchor: control, label,
    detail: disabled && disabledReason ? disabledReason : tipDetail,
    shortcut: disabled ? null : shortcut,
  }
}

// 页面只保留一组委托事件，弹窗、动态列表和禁用的原生按钮都可触发。
export function TooltipLayer() {
  const [hint, setHint] = useState(null)
  const id = useId()
  const bubble = useRef(null)
  useEffect(() => {
    const events = new AbortController()
    const listen = (type, fn) => document.addEventListener(type, fn, { capture: true, signal: events.signal })
    let active, pending, leave, remove, touch, held, focus

    function close() {
      clearTimeout(leave)
      focus = null
      if (!active) return
      active = null
      bubble.current?.removeAttribute('data-open')
      remove = setTimeout(() => setHint(null), 120)
    }

    function dismiss() {
      clearTimeout(pending)
      close()
    }

    function show(target) {
      if (!target.isConnected || target.closest('[inert]')) return
      const next = getHint(target)
      if (!next) return
      clearTimeout(remove)
      active = next.anchor
      setHint({ ...next, dismiss })
    }

    listen('pointerover', e => {
      if (e.pointerType === 'touch' || e.buttons || touch) return
      if (bubble.current?.contains(e.target) || active?.contains(e.target)) {
        clearTimeout(leave)
        return
      }
      clearTimeout(pending)
      if (!focus) pending = setTimeout(() => show(e.target), 400)
    })
    listen('pointerout', e => {
      if (e.pointerType === 'touch' || focus) return
      clearTimeout(pending)
      if (active && !active.contains(e.relatedTarget)) {
        clearTimeout(leave)
        leave = setTimeout(close, 100)
      }
    })
    listen('focusin', e => {
      if (!e.target.matches(':focus-visible') || e.target.matches('input:not([type="checkbox"]),textarea,select')) return
      dismiss()
      show(e.target)
      focus = active
    })
    listen('focusout', () => {
      if (focus) dismiss()
      focus = null
    })
    listen('keydown', e => {
      if (e.key === 'Escape' && active) {
        e.preventDefault()
        e.stopPropagation()
      }
      focus = null
      dismiss()
    })
    listen('pointerdown', e => {
      held = touch = focus = null
      if (bubble.current?.contains(e.target)) return
      dismiss()
      if (e.pointerType !== 'touch' || !e.isPrimary) return
      const button = e.target.closest(triggers)
      if (!button?.matches('button:not([role="checkbox"]),label.icon,[role="button"]')) return
      touch = e
      pending = setTimeout(() => {
        show(button)
        if (active) held = button
      }, 500)
    })
    listen('pointermove', e => {
      if (touch && Math.hypot(e.clientX - touch.clientX, e.clientY - touch.clientY) > 10) {
        touch = null
        dismiss()
      }
    })
    listen('pointercancel', () => { touch = null; dismiss() })
    listen('pointerup', () => {
      if (touch) clearTimeout(pending)
      touch = null
    })
    listen('contextmenu', e => {
      if (touch || held?.contains(e.target)) e.preventDefault()
    })
    listen('click', e => {
      if (held?.contains(e.target) && e.detail) {
        e.preventDefault()
        e.stopPropagation()
      }
      held = null
    })
    listen('scroll', e => {
      if (!bubble.current?.contains(e.target)) dismiss()
    })
    window.addEventListener('blur', dismiss, { signal: events.signal })
    return () => {
      events.abort()
      clearTimeout(pending)
      clearTimeout(leave)
      clearTimeout(remove)
    }
  }, [])

  useLayoutEffect(() => {
    if (!hint) return
    const { anchor, dismiss } = hint
    const reference = hint.reference || anchor
    const el = bubble.current
    const previous = anchor.getAttribute('aria-describedby')
    anchor.setAttribute('aria-describedby', [previous, id].filter(Boolean).join(' '))
    let disposed = false
    let placed = false
    const update = async () => {
      if (!anchor.isConnected || !anchor.getClientRects().length) {
        dismiss()
        return
      }
      const { x, y, placement } = await computePosition(reference, el, {
        strategy: 'fixed',
        placement: 'top',
        middleware: [offset(8), flip({ padding: 8, fallbackAxisSideDirection: 'end' }), shift({ padding: 8 })],
      })
      if (disposed || (placed && !el.hasAttribute('data-open'))) return
      placed = true
      el.style.left = Math.round(x) + 'px'
      el.style.top = Math.round(y) + 'px'
      el.dataset.open = placement
    }
    const stop = autoUpdate(reference, el, update)
    // 异步操作结束时及时移除过期的禁用原因或状态。
    const observer = new MutationObserver(dismiss)
    observer.observe(anchor, {
      attributes: true,
      attributeFilter: ['disabled', 'aria-label', 'aria-disabled', 'data-tooltip', 'data-disabled-reason', 'data-tip-detail'],
    })
    return () => {
      disposed = true
      observer.disconnect()
      stop()
      if (previous) anchor.setAttribute('aria-describedby', previous)
      else anchor.removeAttribute('aria-describedby')
    }
  }, [hint, id])

  if (!hint) return null
  return createPortal(
    <div className="pp-tooltip" role="tooltip" id={id} ref={bubble}>
      <div className="pp-tooltip-label">
        <span>{hint.label}</span>
        {hint.shortcut && <kbd>{hint.shortcut}</kbd>}
      </div>
      {hint.detail && <div className="pp-tooltip-detail">{hint.detail}</div>}
    </div>,
    hint.anchor.closest('dialog[open]') || document.body,
  )
}
