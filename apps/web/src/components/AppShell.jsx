import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react'
import { Outlet, useLocation, useNavigate } from 'react-router-dom'
import {
  Bell, Check, ChevronRight, CircleCheck, Expand, LayoutGrid, LogOut, Menu, Monitor,
  Moon, PanelLeft, Search, ShieldCheck, Sparkles, SquarePen, Sun, X,
} from 'lucide-react'
import { useAuth } from '../lib/useAuth'
import { api, logout } from '../lib/api'
import { applyTheme, readTheme, Workspace, useAccountList } from '../lib/workspace'
import { fetchUnreadCount } from '../lib/inboxApi'
import { fetchContacts } from '../lib/contactsApi'
import { subscribe } from '../lib/wsClient'
import { useToast } from '../lib/useToast'
import { Modal } from './Modal'
import { Spinner } from './Spinner'
import { Sidebar } from './Sidebar'
import Assistant from '../pages/Assistant'

const Compose = lazy(() => import('../pages/Compose'))
const modes = [['light', '浅色', Sun], ['dark', '深色', Moon], ['system', '跟随系统', Monitor]]

function GlobalSearch() {
  const navigate = useNavigate()
  const { pathname, search } = useLocation()
  const [value, setValue] = useState('')
  const [focused, focus] = useState(false)
  const [contacts, setContacts] = useState([])
  const input = useRef(null)
  const query = value.trim()
  useEffect(() => {
    setValue(pathname === '/inbox' ? new URLSearchParams(search).get('q') || '' : '')
    focus(false)
  }, [pathname, search])
  useEffect(() => {
    function shortcut(e) {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k' && !document.querySelector('[role=dialog]')) {
        e.preventDefault()
        input.current.select()
      }
    }
    window.addEventListener('keydown', shortcut)
    return () => window.removeEventListener('keydown', shortcut)
  }, [])
  useEffect(() => {
    let active = true
    setContacts([])
    if (!query || !focused) return
    const timer = setTimeout(() => {
      fetchContacts({ search: query }).then(rows => {
        if (active) setContacts(rows.slice(0, 4))
      }).catch(() => {})
    }, 300)
    return () => { active = false; clearTimeout(timer) }
  }, [query, focused])
  function find() {
    focus(false)
    navigate('/inbox' + (query ? '?q=' + encodeURIComponent(query) : ''))
  }
  return <form className="search" onSubmit={e => { e.preventDefault(); find() }}
    onBlur={e => { if (!e.currentTarget.contains(e.relatedTarget)) focus(false) }}>
    <Search/><input ref={input} value={value} maxLength={100} placeholder="搜索邮件、联系人…"
      data-tooltip="搜索邮件和联系人" data-shortcut={navigator.platform.includes('Mac') ? '⌘ K' : 'Ctrl K'}
      onFocus={() => focus(true)} onChange={e => { setValue(e.target.value); focus(true) }}
      onKeyDown={e => { if (e.key === 'Escape') input.current.blur() }}/>
    {value ? <button type="button" className="icon" aria-label="清空搜索" onClick={() => {
      setValue(''); if (pathname === '/inbox') navigate('/inbox')
    }}><X/></button> : <kbd>{navigator.platform.includes('Mac') ? '⌘ K' : 'Ctrl K'}</kbd>}
    {focused && query && <div className="search-results options">
      <button><Search/>搜索邮件「{query}」</button>
      {contacts.map(c => <button key={c.id} type="button" onClick={() => {
        focus(false); navigate('/contacts?q=' + encodeURIComponent(c.email))
      }}>{c.name}<small>{c.email}</small><ChevronRight className="push"/></button>)}
    </div>}
  </form>
}

export function AppShell() {
  const { user } = useAuth()
  return <AccountShell key={user.id} />
}

function AccountShell() {
  const { user, authMode, securityUrl } = useAuth()
  const location = useLocation()
  const navigate = useNavigate()
  const toast = useToast()
  const [theme, setTheme] = useState(readTheme)
  const [collapsed, collapse] = useState(() => localStorage.getItem('sidebar_collapsed') === 'true')
  const [mobile, menu] = useState(false)
  const [overlay, show] = useState('')
  const [panel, setPanel] = useState(false)
  const [unread, setUnread] = useState(null)
  const [revision, refresh] = useState(0)
  const [editor, setEditor] = useState(null)
  const [minimized, minimize] = useState(false)
  const [tasks, setTasks] = useAccountList(user.id, 'tasks')
  const [stars, setStars] = useAccountList(user.id, 'stars')
  const [drafts, setDrafts] = useAccountList(user.id, 'drafts', true)
  const [pwdForm, setPwdForm] = useState({ currentPassword: '', newPassword: '', confirmPassword: '' })
  const [pwdSaving, setPwdSaving] = useState(false)
  const agent = useRef(null)
  const content = useRef(null)
  const standalone = location.pathname === '/assistant'
  const direct = location.pathname === '/compose'
  const ThemeIcon = modes.find(item => item[0] === theme)[2]

  useEffect(() => {
    const media = matchMedia('(prefers-color-scheme: dark)')
    const update = () => applyTheme(theme)
    localStorage.setItem('theme_mode', theme)
    update()
    media.addEventListener('change', update)
    return () => media.removeEventListener('change', update)
  }, [theme])
  useEffect(() => {
    menu(false)
    setPanel(false)
    content.current.scrollTop = 0
    if (direct) {
      setEditor(prev => prev || { id: Date.now() })
      minimize(false)
    }
  }, [location.key, direct])
  const refreshMail = useCallback(() => refresh(n => n + 1), [])
  useEffect(() => subscribe('new_email', data => {
    toast.info(data?.newCount ? '收到 ' + data.newCount + ' 封新邮件' : '收到新邮件')
    refreshMail()
  }), [refreshMail, toast])
  useEffect(() => {
    let active = true
    fetchUnreadCount().then(count => { if (active) setUnread(count) }).catch(() => {})
    return () => { active = false }
  }, [revision])
  useEffect(() => {
    function key(e) {
      if (e.key !== 'Escape' || document.querySelector('[role=dialog]')) return
      if (mobile) menu(false)
      else if (panel) setPanel(false)
    }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  }, [mobile, panel])

  function compose(seed = {}) {
    menu(false)
    show('')
    setPanel(false)
    setEditor({ id: Date.now(), ...seed })
    minimize(false)
  }
  function saveDraft(draft) {
    setDrafts(prev => [draft, ...prev.filter(d => d.id !== draft.id)])
  }
  function removeDraft(id) {
    setDrafts(prev => prev.filter(d => d.id !== id))
    setEditor(prev => prev?.id === id ? null : prev)
  }
  function closeEditor() {
    setEditor(null)
    if (direct) navigate('/', { replace: true })
  }
  function ask(prompt, reply) {
    if (!standalone) setPanel(true)
    if (prompt) agent.current?.send(prompt, reply)
  }
  function toggleStar(id) {
    setStars(ids => ids.includes(id) ? ids.filter(item => item !== id) : [id, ...ids])
  }
  const context = { unread, revision, refreshMail, compose, ask, stars, toggleStar, setStars,
    drafts, removeDraft, tasks, setTasks }
  const close = () => {
    show('')
    setPwdForm({ currentPassword: '', newPassword: '', confirmPassword: '' })
  }
  async function submitPasswordChange(e) {
    e.preventDefault()
    if (!pwdForm.currentPassword || !pwdForm.newPassword) {
      toast.error('请填写当前密码和新密码')
      return
    }
    if (pwdForm.newPassword !== pwdForm.confirmPassword) {
      toast.error('两次输入的新密码不一致')
      return
    }
    setPwdSaving(true)
    try {
      await api('/api/auth/local/password', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          currentPassword: pwdForm.currentPassword,
          newPassword: pwdForm.newPassword,
        }),
      })
      toast.success('密码修改成功')
      close()
    } catch (err) {
      toast.error(err.message || '修改密码失败')
    } finally {
      setPwdSaving(false)
    }
  }
  return <Workspace.Provider value={context}>
    <div className={'app' + (collapsed ? ' collapsed' : '') + (mobile ? ' mobile' : '')}>
      {mobile && <button className="shade" aria-label="收起菜单" onClick={() => menu(false)}/>}
      <Sidebar inert={!!editor && !minimized} close={() => menu(false)} profile={() => { menu(false); show('profile') }}/>
      <div className="workspace" inert={(!!editor && !minimized) || mobile}>
        <div className="toolbar">
          <button className="icon desktop-toggle" aria-label="切换侧栏" onClick={() => {
            localStorage.setItem('sidebar_collapsed', String(!collapsed)); collapse(!collapsed)
          }}><PanelLeft/></button>
          <button className="icon mobile-toggle" aria-label="打开菜单" onClick={() => menu(true)}><Menu/></button>
          <GlobalSearch/><div className="push"/>
          <button className="mobile-write icon" aria-label="写邮件" onClick={() => compose()}><SquarePen/></button>
          <button className="icon theme-button" aria-label="切换外观" onClick={() => show('profile')}><ThemeIcon/></button>
          <button className="icon bell" aria-label="待办提醒" onClick={() => show('tasks')}><Bell/>{tasks.some(t => !t.done) && <span className="dot"/>}</button>
          <span className="divider"/>
          <button className="action tinted ai-toggle" aria-label={standalone ? '工作台' : 'AI 助手'}
            data-tip-detail={standalone ? undefined : '查询邮件、生成摘要或起草回复。'}
            aria-pressed={panel} onClick={() => standalone ? navigate('/') : setPanel(!panel)}>
            {standalone ? <><LayoutGrid/><span>工作台</span></> : <><Sparkles/><span>AI 助手</span></>}
          </button>
        </div>
        <div className="content">
          <main id="mainContent" ref={content} hidden={standalone} className={['/', '/inbox', '/starred', '/compose'].includes(location.pathname) ? '' : 'page-space'}>
            <Suspense fallback={<Spinner/>}><Outlet/></Suspense>
          </main>
          {panel && <button className="shade ai-shade" aria-label="关闭对话" onClick={() => setPanel(false)}/>}
          <div className={standalone ? 'assistant expanded' : 'assistant panel'} hidden={!panel && !standalone}>
            <header><h2><Sparkles/>AI 助手</h2>
              <button className="icon push" aria-label="新对话" onClick={() => agent.current.clear()}><SquarePen/></button>
              {!standalone && <><button className="icon" aria-label="独立对话" onClick={() => navigate('/assistant')}><Expand/></button>
                <button className="icon" aria-label="关闭助手" onClick={() => setPanel(false)}><X/></button></>}
            </header>
            <Assistant ref={agent} visible={panel || standalone}/>
          </div>
        </div>
      </div>
      <Modal open={!!overlay} title={overlay === 'tasks' ? '我的待办' : overlay === 'password' ? '修改密码' : '账号与外观'} onClose={close} size="sm">
        <div className="options">
          {overlay === 'profile' ? <>
            {modes.map(([id, label, Symbol]) => <button key={id} onClick={() => setTheme(id)}>
              <Symbol/>{label}{theme === id && <Check className="push"/>}</button>)}
            {securityUrl && (
              <a href={securityUrl} target="_blank" rel="noopener noreferrer"><ShieldCheck/>安全设置</a>
            )}
            {authMode === 'local' && (
              <button onClick={() => show('password')}><ShieldCheck/>修改密码</button>
            )}
            <button onClick={logout}><LogOut/>退出登录</button>
          </> : overlay === 'password' ? (
            <form onSubmit={submitPasswordChange} style={{ display: 'flex', flexDirection: 'column', gap: 10, padding: 4 }}>
              <input
                type="password"
                autoComplete="current-password"
                placeholder="当前密码"
                value={pwdForm.currentPassword}
                onChange={e => setPwdForm(p => ({ ...p, currentPassword: e.target.value }))}
                style={{ padding: '9px 11px', borderRadius: 8, border: '1px solid var(--border-strong)', background: 'var(--input-bg)', color: 'var(--text)' }}
              />
              <input
                type="password"
                autoComplete="new-password"
                placeholder="新密码（至少 8 位）"
                value={pwdForm.newPassword}
                onChange={e => setPwdForm(p => ({ ...p, newPassword: e.target.value }))}
                style={{ padding: '9px 11px', borderRadius: 8, border: '1px solid var(--border-strong)', background: 'var(--input-bg)', color: 'var(--text)' }}
              />
              <input
                type="password"
                autoComplete="new-password"
                placeholder="确认新密码"
                value={pwdForm.confirmPassword}
                onChange={e => setPwdForm(p => ({ ...p, confirmPassword: e.target.value }))}
                style={{ padding: '9px 11px', borderRadius: 8, border: '1px solid var(--border-strong)', background: 'var(--input-bg)', color: 'var(--text)' }}
              />
              <button type="submit" disabled={pwdSaving}>
                <ShieldCheck/>{pwdSaving ? '保存中…' : '确认修改密码'}
              </button>
            </form>
          ) : <>
            {tasks.map(t => <button key={t.id} onClick={() => setTasks(tasks.map(item => item === t ? { ...t, done: !t.done } : item))}>
              {t.done ? <CircleCheck/> : <Bell/>}{t.name}</button>)}
            <button onClick={() => { close(); navigate('/#tasks') }}>前往工作台管理待办<ChevronRight/></button>
          </>}
        </div>
      </Modal>
      {editor && <Suspense fallback={<Spinner/>}>
        <div className="write-layer" hidden={minimized} role={minimized ? undefined : 'dialog'} aria-label="写邮件" aria-modal="true">
          <Compose key={editor.id} draft={editor} onSave={saveDraft} onClose={closeEditor}
            onMinimize={() => { minimize(true); if (direct) navigate('/', { replace: true }) }} full={direct}/>
        </div>
        {minimized && <button className="minimized action" onClick={() => minimize(false)}><SquarePen/>
          {drafts.find(d => d.id === editor.id)?.subject || '新邮件'}<Expand/></button>}
      </Suspense>}
    </div>
  </Workspace.Provider>
}
