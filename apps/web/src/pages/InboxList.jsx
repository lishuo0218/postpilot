import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useNavigate, useSearchParams } from 'react-router-dom'
import {
  CalendarDays, ChevronDown, ChevronRight, CircleCheck, CirclePlus,
  Ellipsis, Forward, List, Mail, MailOpen, PanelRight, RefreshCw, Reply, ReplyAll,
  Search, Settings, Star, Trash2, UserRound, UserRoundPlus, X,
} from 'lucide-react'
import { SenderAvatar } from '../components/SenderAvatar'
import { ConfirmDialog } from '../components/ConfirmDialog'
import { EmptyState } from '../components/EmptyState'
import { Spinner } from '../components/Spinner'
import { useWorkspace } from '../lib/workspace'
import { useToast } from '../lib/useToast'
import { fetchSmtpConfigs } from '../lib/smtpApi'
import { createContact, fetchContacts } from '../lib/contactsApi'
import { batchMarkRead, deleteInboxEmails, markEmailRead } from '../lib/inboxApi'
import { useInboxPages } from './useInboxPages'
import { InboxMenu } from './InboxMenu'
import { InboxRow } from './InboxRow'
import styles from './InboxList.module.css'

const modes = [
  { value: 'sender', label: '按发件人', icon: UserRound },
  { value: 'time', label: '按时间', icon: CalendarDays },
  { value: 'none', label: '不分组', icon: List },
]
const modeKey = 'pilot-inbox-grouping'

function timeGroup(value) {
  const date = new Date(value)
  if (!value || Number.isNaN(+date)) return '日期未知'
  const today = new Date()
  today.setHours(0, 0, 0, 0)
  if (date >= today) return '今天'
  const yesterday = new Date(today)
  yesterday.setDate(today.getDate() - 1)
  if (date >= yesterday) return '昨天'
  const monday = new Date(today)
  monday.setDate(today.getDate() - (today.getDay() + 6) % 7)
  return date >= monday ? '本周' : '更早'
}

function groupEmails(emails, mode) {
  const groups = new Map()
  for (const mail of emails) {
    const key = mode === 'sender' ? mail.senderKey : mode === 'time' ? timeGroup(mail.received_at) : 'all'
    if (!groups.has(key)) groups.set(key, { key, mails: [], total: Number(mail.senderTotal), unread: Number(mail.senderUnread) })
    groups.get(key).mails.push(mail)
  }
  return Array.from(groups.values())
}

export function InboxList(props) {
  const [params, setParams] = useSearchParams()
  const [mode, setMode] = useState(() => modes.find(m => m.value === localStorage.getItem(modeKey)) || modes[0])
  const [accounts, setAccounts] = useState([])
  const sender = params.get('sender') ?? undefined
  const keyword = params.get('q') || ''
  const accountId = params.get('account') || ''
  const filter = params.get('filter') === 'unread' ? 'unread' : 'all'
  const groupBy = sender === undefined ? mode.value : 'none'
  const filters = useMemo(() => ({ sender, keyword, accountId, filter, groupBy }), [sender, keyword, accountId, filter, groupBy])

  useEffect(() => {
    fetchSmtpConfigs().then(rows => setAccounts(rows.filter(row => row.imap_host))).catch(() => {})
  }, [])

  function change(key, value) {
    const next = new URLSearchParams(params)
    next.delete('id')
    next.delete('page')
    if (value == null) next.delete(key)
    else next.set(key, value)
    setParams(next)
  }

  function chooseMode(next) {
    localStorage.setItem(modeKey, next.value)
    setMode(next)
  }

  return <Results key={JSON.stringify(filters)} {...props} filters={filters} mode={mode} accounts={accounts}
    change={change} chooseMode={chooseMode}/>
}

function Results({ starred, listRef, detailId, split, toggleLayout, onOpen, onReply, onForward, onTask,
  onRead, onSettings, onAutoForward, onSync, syncing, filters, mode, accounts, change, chooseMode }) {
  const { stars, toggleStar, setStars, refreshMail, revision } = useWorkspace()
  const toast = useToast()
  const navigate = useNavigate()
  const { sender, keyword, accountId, filter, groupBy } = filters
  const ids = starred ? stars : undefined
  const query = useMemo(() => ({ ...filters, ids }), [filters, ids])
  const { data, error, busy, load, sentinel, markOpening } = useInboxPages(query, revision, listRef)
  const groups = useMemo(() => groupEmails(data?.emails || [], groupBy), [data, groupBy])
  const [expanded, setExpanded] = useState(new Map())
  const [selection, setSelection] = useState(null)
  const [deleting, setDeleting] = useState(null)
  const [menu, setMenu] = useState(null)
  const [swipe, setSwipe] = useState(null)
  const menuClose = useCallback(() => setMenu(null), [])
  const starredSet = useMemo(() => new Set(stars), [stars])
  const multi = selection !== null
  const isGrouped = groupBy === 'sender'
  const selectAll = useRef(null)

  useEffect(() => {
    listRef.current.scrollTop = 0
  }, [listRef])

  function isOpen(group) {
    return !isGrouped || (expanded.get(group.key) ?? (group.unread > 0 || group.mails.some(m => m.id === detailId)))
  }
  const visible = groups.filter(isOpen).flatMap(group => group.mails)
  const selected = visible.filter(m => selection?.has(m.id)).map(m => m.id)
  const selectedAll = !!visible.length && selected.length === Math.min(200, visible.length)
  useEffect(() => {
    if (selectAll.current) selectAll.current.indeterminate = selected.length > 0 && !selectedAll
  }, [selected.length, selectedAll])

  function toggleGroup(group) {
    const open = isOpen(group)
    setExpanded(prev => new Map(prev).set(group.key, !open))
    if (multi && open) setSelection(prev => new Set([...prev].filter(id => !group.mails.some(m => m.id === id))))
    setSwipe(null)
  }

  function select(id) {
    const next = new Set(selection)
    if (next.has(id)) next.delete(id)
    else if (next.size < 200) next.add(id)
    else return toast.warning('每次最多选择 200 封邮件')
    setSelection(next)
  }

  function openMail(mail) {
    setSwipe(null)
    if (isGrouped) setExpanded(prev => new Map(prev).set(mail.senderKey, true))
    markOpening(mail)
    onOpen(mail.id)
  }

  function showMenu(event, type, mail) {
    setSwipe(null)
    const target = event.currentTarget
    const rect = target.getBoundingClientRect()
    const context = event.type === 'contextmenu' && (event.clientX || event.clientY)
    const next = {
      type, mail, target, context,
      x: context ? event.clientX : rect.right,
      y: context ? event.clientY : rect.bottom + 5,
      above: context ? event.clientY : rect.top - 5,
    }
    setMenu(prev => prev?.target === next.target && !next.context ? null : next)
  }

  async function perform(action) {
    try { await action() }
    catch (err) { toast.error(err.message || '操作失败') }
  }

  async function setRead(mailIds, read) {
    const result = mailIds.length === 1 ? await markEmailRead(mailIds[0], read) : await batchMarkRead(mailIds, read)
    onRead(mailIds, read)
    if (result?.warnings?.length) toast.warning('本地状态已修改，部分邮箱同步失败')
    setSelection(null)
    refreshMail()
  }
  const toggleRead = mail => perform(() => setRead([mail.id], !mail.is_read))

  async function remove() {
    const result = await deleteInboxEmails(deleting)
    const count = result.deletedCount
    if (count === deleting.length) {
      setStars(prev => prev.filter(id => !deleting.includes(id)))
      if (deleting.includes(detailId)) onOpen(null)
      toast.success('已删除 ' + count + ' 封邮件')
    } else {
      toast.warning('已删除 ' + count + ' 封，其余邮件删除失败')
    }
    setSelection(null)
    refreshMail()
  }

  async function addContact(mail) {
    const email = mail.from_email.trim()
    const contacts = await fetchContacts({ search: email })
    if (contacts.some(c => c.email?.toLowerCase() === email.toLowerCase())) return toast.info('该发件人已在通讯录中')
    await createContact({ email, name: (mail.from_name?.trim() || email).slice(0, 100) })
    toast.success('已加入通讯录')
  }

  function mailActions(mail) {
    const marked = starredSet.has(mail.id)
    const address = mail.from_email?.trim()
    return [
      { label: '回复', icon: Reply, action: () => perform(() => onReply(mail, false)) },
      { label: '回复全部', icon: ReplyAll, action: () => perform(() => onReply(mail, true)) },
      { label: '转发', icon: Forward, action: () => onForward(mail.id) },
      { label: mail.is_read ? '标为未读' : '标为已读', icon: mail.is_read ? Mail : MailOpen, divided: true, action: () => toggleRead(mail) },
      { label: marked ? '取消星标' : '添加星标', icon: Star, action: () => toggleStar(mail.id) },
      { label: '加入待办', icon: CirclePlus, action: () => onTask(mail) },
      { label: '加入通讯录', icon: UserRoundPlus, divided: true, disabled: !address, action: () => perform(() => addContact(mail)) },
      { label: '查看该发件人的全部邮件', icon: Search, disabled: !address, action: () => navigate('/inbox?' + new URLSearchParams({ sender: address })) },
      { label: '删除邮件', icon: Trash2, divided: true, danger: true, action: () => setDeleting([mail.id]) },
    ]
  }

  const menuItems = menu?.mail ? mailActions(menu.mail) : menu?.type === 'mode'
    ? modes.map(item => ({ ...item, checked: item === mode, action: () => chooseMode(item) }))
    : [
      { label: '同步设置', icon: Settings, action: onSettings },
      { label: '自动转发', icon: Forward, action: onAutoForward },
    ]

  return <>
    <div className={styles.toolbar}>
      <div className={styles.titlebar}>
        <h2>{starred ? '星标邮件' : '收件箱'}</h2>
        {data && <span className={styles.count} aria-label={data.total + ' 封邮件'}>{data.total}</span>}
        <span className="push"/>
        <button className="icon" aria-label={multi ? '退出选择' : '批量选择'} aria-pressed={multi}
          onClick={() => { setSwipe(null); setSelection(multi ? null : new Set()) }}><CircleCheck/></button>
        <button className="icon" aria-label="同步邮件" disabled={syncing} onClick={onSync}>
          <RefreshCw className={syncing ? styles.spin : undefined}/></button>
        <button className="icon layout-button" aria-label={split ? '切换为单栏' : '切换为分栏'} onClick={toggleLayout}>
          {split ? <List/> : <PanelRight/>}
        </button>
        <button className="icon" aria-label="收件箱设置" aria-haspopup="menu" aria-expanded={menu?.type === 'settings'}
          onClick={e => showMenu(e, 'settings')}><Ellipsis/></button>
      </div>
      {multi ? <div className={styles.batch}>
        <label><input ref={selectAll} type="checkbox" aria-label={visible.length > 200 ? '选择前 200 封邮件' : '全选当前可见邮件'} checked={selectedAll}
          disabled={!visible.length} onChange={() => {
            if (!selectedAll && visible.length > 200) toast.info('已选择前 200 封邮件')
            setSelection(new Set(selectedAll ? [] : visible.slice(0, 200).map(m => m.id)))
          }}/>已选 {selected.length}</label>
        <span className="push"/>
        <button className="icon" aria-label="标记已读" disabled={!selected.length} onClick={() => perform(() => setRead(selected, true))}><MailOpen/></button>
        <button className="icon" aria-label="标记未读" disabled={!selected.length} onClick={() => perform(() => setRead(selected, false))}><Mail/></button>
        <button className={`icon ${styles.trash}`} aria-label="删除所选邮件" disabled={!selected.length} onClick={() => setDeleting(selected)}><Trash2/></button>
        <button className="icon" aria-label="取消选择" onClick={() => setSelection(null)}><X/></button>
      </div> : <div className={styles.filters}>
        <div className={styles.segment}>
          <button aria-pressed={filter === 'all'} onClick={() => change('filter', null)}>全部</button>
          <button aria-pressed={filter === 'unread'} onClick={() => change('filter', 'unread')}>未读</button>
        </div>
        <label className={styles.account}>
          <select aria-label="筛选账号" value={accountId} onChange={event => change('account', event.target.value || null)}>
            <option value="">全部账号</option>{accounts.map(a => <option key={a.id} value={a.id}>{a.name}</option>)}
          </select>
          <ChevronDown size={14}/>
        </label>
        {sender === undefined && <button className={styles.mode} aria-haspopup="menu" aria-label="分组方式" aria-expanded={menu?.type === 'mode'}
          onClick={e => showMenu(e, 'mode')}><mode.icon size={15}/>{mode.label}<ChevronDown size={14}/></button>}
      </div>}
      {keyword && <button className={styles.chip} onClick={() => change('q', null)}><Search size={14}/><span>{keyword}</span><X size={14}/></button>}
      {sender !== undefined && <button className={styles.chip} onClick={() => change('sender', null)}>
        <UserRound size={14}/><span>{sender || '未知发件人'}</span><X size={14}/></button>}
    </div>
    {!data ? error ? <div className="empty"><button className="link" onClick={() => load()}>加载失败，重试</button></div> :
      <Skeleton/> : !data.emails.length ? <EmptyState icon="inbox"
        title={sender !== undefined || keyword || accountId ? '未找到匹配的邮件' : filter === 'unread' ? '没有未读邮件' : starred ? '暂无星标邮件' : '收件箱为空'}/> :
      <div className={styles.results}>
        {groups.map(group => {
          const first = group.mails[0]
          const open = isOpen(group)
          return <div key={group.key} className={styles.group}>
            {isGrouped && <button className={styles.groupTitle} aria-expanded={open} onClick={() => toggleGroup(group)}>
              <ChevronRight size={15} className={styles.disclosure}/>
              <SenderAvatar email={first.from_email} name={first.from_name}/>
              <span className={styles.sender}>
                <strong>{first.from_name || first.from_email || '未知发件人'}</strong>
                {first.from_email && first.from_name && <span>{first.from_email}</span>}
              </span>
              <span className={styles.badge} aria-hidden={!group.unread} aria-label={group.unread + ' 封未读'}>
                {group.unread > 0 && <span key={group.unread}>{group.unread}</span>}
              </span>
              <span className={styles.total}>{group.total} 封</span>
            </button>}
            {groupBy === 'time' && <h3 className={styles.date}>{group.key}</h3>}
            <div className={isGrouped ? styles.fold : undefined} inert={!open} aria-hidden={!open}>
              <div className={styles.rows}>
                {group.mails.map((mail, index) => <InboxRow key={mail.id} mail={mail} grouped={isGrouped} index={index}
                  active={mail.id === detailId} marked={starredSet.has(mail.id)}
                  selecting={multi} checked={!!selection?.has(mail.id)} onSelect={select} onOpen={openMail}
                  onMenu={(event, row) => showMenu(event, 'mail', row)} menuOpen={menu?.mail?.id === mail.id}
                  onRead={toggleRead} onStar={toggleStar} onDelete={setDeleting}
                  swipe={swipe?.id === mail.id ? swipe.value : 0} setSwipe={setSwipe}/>)}
                {isGrouped && group.total > group.mails.length &&
                  <button className={styles.allFrom} onClick={() => change('sender', group.key)}>查看全部 {group.total} 封<ChevronRight size={14}/></button>}
              </div>
            </div>
          </div>
        })}
        <div ref={sentinel} className={styles.footer}>
          {error ? <button className="link" onClick={() => load(false)}>加载失败，重试</button> :
            busy ? <Spinner size="sm"/> : data.hasMore ? <button onClick={() => load(true)}>加载更多</button> :
              starred ? '星标仅保存在此浏览器' : '共 ' + data.total + ' 封邮件'}
        </div>
      </div>}
    {menu && <InboxMenu anchor={menu} items={menuItems} close={menuClose}
      label={menu.mail ? '邮件操作' : menu.type === 'mode' ? '分组方式' : '收件箱设置'}/>}
    <ConfirmDialog open={!!deleting} onClose={() => setDeleting(null)}
      onConfirm={async () => {
        try { await remove() }
        catch (err) { toast.error(err.message || '删除失败'); throw err }
      }}
      title="删除邮件" message={`确定删除这 ${deleting?.length || 0} 封邮件吗？邮件将从服务器和本地同时删除。`}
      confirmText="删除" tone="danger"/>
  </>
}

function Skeleton() {
  return <div className={styles.skeleton} role="status" aria-label="正在加载邮件">
    {Array.from({ length: 8 }, (_, i) => <div key={i}><i/><span/><span/></div>)}
  </div>
}
