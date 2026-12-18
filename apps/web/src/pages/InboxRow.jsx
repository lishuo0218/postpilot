import { useEffect, useRef, useState } from 'react'
import { Check, Ellipsis, Mail, MailOpen, Star, Trash2 } from 'lucide-react'
import { SenderAvatar } from '../components/SenderAvatar'
import { mailTime } from '../lib/workspace'
import styles from './InboxList.module.css'

export function InboxRow({ mail, grouped, index, active, marked, checked, selecting, onSelect,
  onOpen, onMenu, menuOpen, onRead, onStar, onDelete, swipe, setSwipe }) {
  const gesture = useRef(null)
  const row = useRef(null)
  const suppressClick = useRef(false)
  const [drag, setDrag] = useState(null)
  const offset = drag ?? swipe
  const subject = mail.subject || '无主题'
  const sender = mail.from_name || mail.from_email || '未知发件人'
  const readLabel = mail.is_read ? '标为未读' : '标为已读'
  const ReadIcon = mail.is_read ? Mail : MailOpen

  useEffect(() => () => clearTimeout(gesture.current?.timer), [])
  useEffect(() => {
    if (!swipe) return
    const controller = new AbortController()
    const options = { capture: true, signal: controller.signal }
    const close = () => setSwipe(null)
    document.addEventListener('pointerdown', event => {
      if (!row.current?.contains(event.target)) close()
    }, options)
    document.addEventListener('scroll', close, options)
    window.addEventListener('resize', close, options)
    return () => controller.abort()
  }, [swipe, setSwipe])

  function start(event) {
    suppressClick.current = false
    if (event.pointerType !== 'touch' || !event.isPrimary || selecting) return
    const state = { x: event.clientX, y: event.clientY, id: event.pointerId, horizontal: false }
    state.timer = setTimeout(() => {
      suppressClick.current = true
      gesture.current = null
      setSwipe(null)
      onSelect(mail.id)
    }, 500)
    gesture.current = state
  }

  function move(event) {
    const state = gesture.current
    if (!state || state.id !== event.pointerId) return
    const dx = event.clientX - state.x
    const dy = event.clientY - state.y
    if (!state.horizontal) {
      if (Math.hypot(dx, dy) < 9) return
      clearTimeout(state.timer)
      if (Math.abs(dx) <= Math.abs(dy)) {
        gesture.current = null
        return
      }
      state.horizontal = true
      suppressClick.current = true
      event.currentTarget.setPointerCapture(event.pointerId)
    }
    setDrag(Math.min(86, Math.max(-130, swipe + dx)))
  }

  function finish(event) {
    const state = gesture.current
    if (!state || state.id !== event.pointerId) return
    clearTimeout(state.timer)
    if (state.horizontal) {
      const dx = swipe + event.clientX - state.x
      const value = event.type === 'pointercancel' ? 0 : dx < -38 ? -128 : dx > 36 ? 84 : 0
      setSwipe(value ? { id: mail.id, value } : null)
    }
    setDrag(null)
    gesture.current = null
  }

  function open(event) {
    if (event.detail && suppressClick.current) {
      suppressClick.current = false
      return
    }
    if (swipe) return setSwipe(null)
    if (selecting) onSelect(mail.id)
    else onOpen(mail)
  }

  return <div ref={row} className={styles.row} data-grouped={grouped} data-selected={checked || active}
    style={grouped ? { '--order': index } : undefined}
    onContextMenu={event => {
      event.preventDefault()
      if (!selecting && event.nativeEvent.pointerType !== 'touch' && !gesture.current && !suppressClick.current) onMenu(event, mail)
    }}>
    {!!offset && <div className={styles.swipeActions} aria-hidden={drag !== null}>
      {offset > 0 ? <button onClick={() => { setSwipe(null); onRead(mail) }}><ReadIcon/>{readLabel}</button> :
        <>
          <button onClick={() => { setSwipe(null); onStar(mail.id) }}><Star/>{marked ? '取消星标' : '星标'}</button>
          <button onClick={() => { setSwipe(null); onDelete([mail.id]) }}><Trash2/>删除</button>
        </>}
    </div>}
    <div className={styles.rowFace} data-dragging={drag !== null}
      style={{ transform: 'translateX(' + Math.max(0, offset) + 'px)', width: 'calc(100% - ' + Math.abs(offset) + 'px)' }}>
      {(selecting || !grouped) && <button className={styles.pick} role="checkbox" aria-checked={checked}
        aria-label={'选择邮件 ' + subject} onClick={() => onSelect(mail.id)}>
        {selecting ? <span>{checked && <Check size={15}/>}</span> :
          <SenderAvatar email={mail.from_email} name={mail.from_name}/>}
      </button>}
      <button className={styles.message} aria-current={active || undefined}
        onClick={open} onPointerDown={start} onPointerMove={move} onPointerUp={finish} onPointerCancel={finish}>
        {!mail.is_read && <span className={styles.unread} aria-label="未读"/>}
        <span className={styles.line}>
          <strong>{sender}</strong>
          {marked && <Star size={14} className={styles.star} aria-label="星标"/>}
          <time>{mailTime(mail.received_at)}</time>
        </span>
        <span className={styles.subject}>{subject}</span>
      </button>
      {!selecting && !offset && <button className={styles.more} aria-haspopup="menu" aria-expanded={menuOpen}
        aria-label={'邮件操作：' + subject} onClick={event => onMenu(event, mail)}><Ellipsis/></button>}
    </div>
  </div>
}
