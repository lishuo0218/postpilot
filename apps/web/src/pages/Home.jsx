import { useState, useEffect } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import { ArrowRight, Check, ChevronRight, FileText, PencilLine, Plus, Sparkles, Users, WandSparkles, X } from 'lucide-react'
import { useAuth } from '../lib/useAuth'
import { displayName, useWorkspace } from '../lib/workspace'
import { fetchInboxEmails } from '../lib/inboxApi'
import { MailRow } from '../components/MailRow'
import { Spinner } from '../components/Spinner'

function Tasks() {
  const { tasks, setTasks } = useWorkspace()
  const navigate = useNavigate()
  const [adding, add] = useState(false)
  const { hash } = useLocation()
  useEffect(() => {
    if (hash === '#tasks') document.getElementById('tasks')?.scrollIntoView()
  }, [hash])
  return <section className="card tasks" id="tasks">
    <header><h2>我的待办</h2><small>{tasks.filter(t => t.done).length} / {tasks.length}</small>
      <button className="icon push" aria-label={adding ? '取消添加' : '添加待办'} onClick={() => add(!adding)}>{adding ? <X/> : <Plus/>}</button>
    </header>
    {adding && <form className="add-task" onSubmit={e => {
      e.preventDefault()
      const name = e.currentTarget.elements.task.value.trim()
      if (!name) return
      setTasks([{ id: Date.now(), name }, ...tasks])
      add(false)
    }}><input name="task" placeholder="新的待办事项" required maxLength={100} autoFocus/>
      <button className="icon" aria-label="保存待办"><Check/></button></form>}
    {!tasks.length && !adding && <button className="task-empty" onClick={() => add(true)}><Plus/>添加第一项待办</button>}
    {tasks.map(task => <div key={task.id} className={'task' + (task.done ? ' done' : '')}>
      <button className="tick" role="checkbox" aria-checked={!!task.done} aria-label={task.name} data-tooltip={task.done ? '标为未完成' : '标为已完成'} onClick={() =>
        setTasks(tasks.map(t => t === task ? { ...t, done: !t.done } : t))}>{task.done && <Check size={12}/>}</button>
      {task.mail ? <button className="task-name" data-tooltip="查看关联邮件" onClick={() => navigate('/inbox?id=' + task.mail)}>{task.name}</button>
        : <span className="task-name">{task.name}</span>}
      <button className="icon" aria-label="移除待办" onClick={() => setTasks(tasks.filter(t => t !== task))}><X size={15}/></button>
    </div>)}
    <small className="local-note">仅在此浏览器保存</small>
  </section>
}

export default function Home() {
  const { user } = useAuth()
  const { unread, revision, tasks, ask, compose, refreshMail } = useWorkspace()
  const [unreadOnly, setUnreadOnly] = useState(false)
  const [result, setResult] = useState(null)
  const navigate = useNavigate()
  const inboxUrl = unreadOnly ? '/inbox?filter=unread' : '/inbox'
  useEffect(() => {
    let active = true
    setResult(null)
    fetchInboxEmails({ pageSize: 6, filter: unreadOnly ? 'unread' : 'all' })
      .then(data => { if (active) setResult(data) })
      .catch(error => { if (active) setResult({ error: error.message }) })
    return () => { active = false }
  }, [unreadOnly, revision])
  const today = new Date()
  const hour = today.getHours()
  const greeting = hour < 6 ? '夜深了' : hour < 12 ? '上午好' : hour < 18 ? '下午好' : '晚上好'
  const pending = tasks.filter(t => !t.done)
  return <div className="home">
    <div className="greeting">
      <h1>{greeting}，{displayName(user)}</h1>
      <span>{today.toLocaleDateString('zh-CN', { month: 'long', day: 'numeric', weekday: 'long' }).replace('日', '日 ')}</span>
    </div>
    <section className="brief">
      <h2><Sparkles/>AI 今日简报</h2>
      <p><button onClick={() => navigate('/inbox?filter=unread')}>{unread === null ? '查看未读邮件' : unread + ' 封未读邮件'}</button>，<button onClick={() => navigate('/#tasks')}>{pending.length} 项待办</button>。<br/>
        {pending.length ? '下一项 · ' + pending[0].name : '让 AI 梳理今天的来信，找出需要优先回复的邮件。'}</p>
      <button className="action" data-tooltip="生成完整简报" data-tip-detail="按优先级整理待回复事项和截止时间。" onClick={() => ask('生成今日邮件简报，按优先级列出待回复事项和截止时间，仅总结，不执行任何邮件操作。')}>生成完整简报 <ArrowRight size={16}/></button>
    </section>
    <div className="dashboard">
      <section className="card recent">
        <header><h2>最近邮件</h2>
          <div className="switch"><button aria-pressed={!unreadOnly} onClick={() => setUnreadOnly(false)}>全部</button>
            <button aria-pressed={unreadOnly} onClick={() => setUnreadOnly(true)}>未读</button></div>
          <button className="link push" onClick={() => navigate(inboxUrl)}>查看全部 <ChevronRight size={15}/></button>
        </header>
        {!result ? <div className="empty"><Spinner/></div> :
          result.error ? <div className="empty">{result.error}<button className="link" onClick={refreshMail}>重试</button></div> :
          result.emails.length ? result.emails.map(m => <MailRow key={m.id} mail={m} open={() => navigate('/inbox?id=' + m.id)}/>) :
          <div className="empty">{unreadOnly ? '所有邮件都已读完' : '还没有收到邮件'}
            <button className="link" onClick={() => navigate(unreadOnly ? '/inbox' : '/settings')}>{unreadOnly ? '浏览收件箱' : '管理收发账号'}</button></div>}
      </section>
      <aside>
        <Tasks/>
        <section className="card shortcuts">
          <header><h2>快捷操作</h2></header>
          <div>
            <button onClick={() => compose({ ai: true })}><WandSparkles className="purple"/>AI 起草</button>
            <button onClick={() => compose()}><PencilLine className="blue"/>写邮件</button>
            <button onClick={() => navigate('/templates')}><FileText className="orange"/>邮件模板</button>
            <button onClick={() => navigate('/contacts')}><Users className="mint"/>通讯录</button>
          </div>
        </section>
      </aside>
    </div>
  </div>
}
