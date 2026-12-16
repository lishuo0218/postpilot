import { useEffect, useRef, useState } from 'react'
import {
  Bell, Check, ChevronRight, CircleCheck, ContactRound, FilePenLine, Files, Inbox,
  LayoutGrid, Mail, Menu, Monitor, Moon, PanelLeft, Search, Send, Settings2, Sparkles,
  SquarePen, Star, Sun, X,
} from 'lucide-react'
import { Avatar, Home, Mailbox } from './Mail'
import { Assistant, Composer } from './Writing'
import { account, inbox as sampleInbox, sampleAnswer, initialTasks, templates } from './sample'

const sections = [
  ['', [['home', '工作台', LayoutGrid], ['assistant', 'AI 助手', Sparkles]]],
  ['邮箱', [['inbox', '收件箱', Inbox], ['stars', '星标邮件', Star], ['sent', '已发送', Send], ['drafts', '草稿箱', FilePenLine]]],
  ['工具', [['contacts', '通讯录', ContactRound], ['templates', '邮件模板', Files]]],
]
const names = Object.fromEntries(sections.flatMap(([, items]) => items))
const themes = [['light', '浅色', Sun], ['dark', '深色', Moon], ['system', '跟随系统', Monitor]]
const overlays = { contacts: '通讯录', templates: '邮件模板', drafts: '草稿箱', tasks: '今日待办', settings: '外观设置' }

function Overlay({ title, close, children }) {
  const ref = useRef(null)
  useEffect(() => {
    const dialog = ref.current
    dialog.showModal()
    return () => dialog.close()
  }, [])
  return <dialog className="overlay" ref={ref} onCancel={close} onClick={e => { if (e.target === ref.current) close() }}>
    <div><header><h2>{title}</h2><button className="icon push" aria-label="关闭" onClick={close}><X/></button></header>
      <div className="options">{children}</div>
    </div>
  </dialog>
}

function preference(key, fallback) {
  try { return localStorage.getItem('pilot-' + key) || fallback } catch { return fallback }
}

export default function App() {
  const [theme, setTheme] = useState(() => preference('theme', 'system'))
  const [split, setSplit] = useState(() => preference('layout', 'split') === 'split')
  const [collapsed, setCollapsed] = useState(false)
  const [mobile, setMobile] = useState(false)
  const [page, setPage] = useState('home')
  const [overlay, show] = useState('')
  const [panel, setPanel] = useState(false)
  const [chat, setChat] = useState([])
  const [messages, setMessages] = useState(sampleInbox)
  const [tasks, setTasks] = useState(initialTasks)
  const [selectedId, setSelected] = useState(null)
  const [unreadOnly, setUnreadOnly] = useState(false)
  const [query, setQuery] = useState('')
  const [draft, setDraft] = useState(null)
  const [drafts, setDrafts] = useState([])
  const [toast, notify] = useState('')
  const search = useRef(null)
  const main = useRef(null)

  const inbox = messages.filter(m => !m.sent)
  const counts = { inbox: inbox.filter(m => m.unread).length, drafts: drafts.length }
  const selected = messages.find(m => m.id === selectedId)
  const ThemeIcon = themes.find(t => t[0] === theme)?.[2] || Monitor
  const filtered = messages.filter(m => {
    if (page === 'search') return [m.from, m.email, m.subject, m.body].join(' ').toLowerCase().includes(query.trim().toLowerCase())
    if (page === 'stars') return m.star
    return page === 'sent' ? m.sent : !m.sent
  })

  useEffect(() => {
    document.documentElement.dataset.theme = theme
    try {
      localStorage.setItem('pilot-theme', theme)
      localStorage.setItem('pilot-layout', split ? 'split' : 'list')
    } catch { /* Browsers can disable storage for file URLs. */ }
  }, [theme, split])
  useEffect(() => { main.current.scrollTop = 0 }, [page])
  useEffect(() => {
    if (!toast) return
    const timer = setTimeout(() => notify(''), 2800)
    return () => clearTimeout(timer)
  }, [toast])
  useEffect(() => {
    function keys(e) {
      if (document.querySelector('dialog[open]')) return
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault()
        search.current.select()
      }
      if (e.key === 'Escape') {
        if (mobile) setMobile(false)
        else if (panel) setPanel(false)
        else setSelected(null)
      }
    }
    window.addEventListener('keydown', keys)
    return () => window.removeEventListener('keydown', keys)
  }, [mobile, panel])

  function go(target, unread = false) {
    setMobile(false)
    setPanel(false)
    if (overlays[target]) { show(target); return }
    show('')
    setPage(target)
    setSelected(null)
    setUnreadOnly(unread)
    if (target !== 'search') setQuery('')
  }
  function update(id, patch) {
    setMessages(list => list.map(m => m.id === id ? { ...m, ...patch } : m))
  }
  function open(mail, fromList = false) {
    if (!fromList) go(mail.sent ? 'sent' : 'inbox')
    setSelected(mail.id)
    update(mail.id, { unread: false })
  }
  function compose(values = {}) {
    show('')
    setMobile(false)
    if (draft && draft.id !== values.id) stash()
    else if (draft) {
      setDraft({ ...draft, revision: Date.now() })
      return
    }
    setDraft({ id: Date.now(), to: '', body: '', subject: '', ...values })
  }
  function stash() {
    if (!draft) return
    const filled = draft.body || draft.to || draft.subject || draft.file
    setDrafts(list => [...(filled ? [draft] : []), ...list.filter(m => m.id !== draft.id)])
    if (filled) notify('已存入本次预览的草稿箱')
    setDraft(null)
  }
  function discard() {
    setDrafts(list => list.filter(m => m.id !== draft.id))
    setDraft(null)
  }
  function send() {
    setMessages(list => [{ ...draft, from: draft.to, email: draft.to, sent: true, time: '刚刚', color: 'blue' }, ...list])
    discard()
    notify('模拟发送完成，可在已发送中查看')
  }
  function ask(prompt, mail) {
    setChat(items => [...items, { prompt, ...sampleAnswer(prompt, { mail, inbox, tasks }) }])
    if (page !== 'assistant') setPanel(true)
  }
  const assistant = <Assistant panel={page !== 'assistant'} close={() => setPanel(false)}
    expand={() => go('assistant')} chat={chat} setChat={setChat} mail={selected?.sent ? null : selected}
    ask={ask} compose={compose} open={open}/>
  const close = () => show('')
  const logo = document.querySelector('link[rel="icon"]').href

  return <div className={'app' + (collapsed ? ' collapsed' : '') + (mobile ? ' mobile' : '')}>
    {mobile && <button className="shade" aria-label="收起菜单" onClick={() => setMobile(false)}/>}
    <aside className="sidebar">
      <button className="brand" onClick={() => go('home')}><img src={logo} alt=""/>PostPilot</button>
      <button className="action primary new" onClick={() => compose()}><SquarePen/>写邮件</button>
      <nav>{sections.map(([group, items]) => <section key={group}>
        {group && <h3>{group}</h3>}
        {items.map(([id, label, Icon]) => <button key={id} aria-current={id === page ? 'page' : undefined} onClick={() => go(id)}>
          <Icon/>{label}{counts[id] > 0 && <span className="count push">{counts[id]}</span>}
        </button>)}
      </section>)}</nav>
      <button className="profile" onClick={() => go('settings')} data-tooltip="外观设置">
        <span className="avatar blue">S</span><span>Shuo<small>预览账号</small></span><Settings2 className="push"/>
      </button>
    </aside>
    <div className="workspace">
      <div className="toolbar">
        <button className="icon desktop-toggle" aria-label="切换侧栏" onClick={() => setCollapsed(!collapsed)}><PanelLeft/></button>
        <button className="icon mobile-toggle" aria-label="打开菜单" onClick={() => setMobile(true)}><Menu/></button>
        <label className="search"><Search/><input ref={search} data-tooltip="搜索邮件和联系人" data-shortcut={navigator.platform.includes('Mac') ? '⌘ K' : 'Ctrl K'} placeholder="搜索邮件、联系人…" value={query}
          onChange={e => { const value = e.target.value; setQuery(value); go(value.trim() ? 'search' : 'home') }}/>
          {query ? <button className="icon" aria-label="清空搜索" onClick={() => go('home')}><X/></button> : <kbd>{navigator.platform.includes('Mac') ? '⌘ K' : 'Ctrl K'}</kbd>}
        </label>
        <div className="push"/>
        <button className="mobile-write icon" aria-label="写邮件" onClick={() => compose()}><SquarePen/></button>
        <button className="icon theme-button" aria-label="切换外观" onClick={() => show('settings')}><ThemeIcon/></button>
        <button className="icon bell" aria-label="待办提醒" onClick={() => show('tasks')}><Bell/>{tasks.some(t => !t.done) && <span className="dot"/>}</button>
        <span className="divider"/>
        <button className="action tinted ai-toggle" aria-pressed={panel} aria-label={page === 'assistant' ? '工作台' : 'AI 助手'} data-tip-detail={page === 'assistant' ? undefined : '查询邮件、生成摘要或起草回复。'} onClick={() => page === 'assistant' ? go('home') : setPanel(!panel)}>
          {page === 'assistant' ? <><LayoutGrid/><span>工作台</span></> : <><Sparkles/><span>AI 助手</span></>}
        </button>
      </div>
      <div className="content">
        <main ref={main}>
          {page === 'home' ? <Home {...{ inbox, tasks, setTasks, go, open, update, ask, show, compose }}/> :
            page === 'assistant' ? assistant :
            <Mailbox title={names[page] || '搜索结果'} items={filtered} open={m => open(m, true)}
              toggleSplit={() => setSplit(!split)} {...{ selected, setSelected, update, split, unreadOnly, setUnreadOnly, compose, ask, notify }}/>}
        </main>
        {panel && <><button className="shade ai-shade" aria-label="关闭对话" onClick={() => setPanel(false)}/>{assistant}</>}
      </div>
    </div>
    {overlay && <Overlay title={overlays[overlay]} close={close}>
      {overlay === 'settings' && <>
        {themes.map(([id, label, Icon]) => <button key={id} onClick={() => setTheme(id)}><Icon/>{label}{id === theme && <Check className="push"/>}</button>)}
        <p>{account} · 本地预览<br/>使用示例数据，刷新后邮件和待办将重置。</p>
      </>}
      {overlay === 'contacts' && inbox.filter(m => !['figma', 'notion'].includes(m.color)).map(m =>
        <button key={m.id} onClick={() => compose({ to: m.email })}><Avatar mail={m}/>{m.from}<small>{m.email}</small><Mail className="push"/></button>)}
      {overlay === 'templates' && templates.map(t => <button key={t.subject} onClick={() => compose(t)}><Files/>{t.subject}<ChevronRight className="push"/></button>)}
      {overlay === 'tasks' && tasks.map(task => <button key={task.id} data-tooltip={!task.mail ? '此待办未关联邮件' : undefined} disabled={!task.mail} onClick={() => open(inbox.find(m => m.id === task.mail))}>
        {task.done ? <CircleCheck/> : <Bell/>}{task.name}<small className="push">{task.time}</small></button>)}
      {overlay === 'drafts' && (drafts.length ? drafts.map(d => <button key={d.id} onClick={() => compose(d)}><FilePenLine/>{d.subject || '无主题'}<ChevronRight className="push"/></button>) : <p>暂无草稿，关闭写信窗口时会自动保存。</p>)}
    </Overlay>}
    {draft && <Composer key={draft.revision ?? draft.id} {...{ draft, setDraft, save: stash, discard, send }}/>}
    {toast && <div className="toast" role="status">{toast}</div>}
  </div>
}
