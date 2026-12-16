import { useState } from 'react'
import {
  ArrowLeft, ArrowRight, Check, ChevronRight, FileText, Forward,
  List, Mail, MailOpen, PanelRight, Paperclip, PencilLine, Plus, Reply, Sparkles,
  Star, Users, WandSparkles, X,
} from 'lucide-react'
import { account } from './sample'

export function Avatar({ mail }) {
  return <span className={'avatar ' + mail.color} aria-hidden="true">
    {mail.color === 'figma' ? <svg viewBox="0 0 20 30" width="17">
      <rect width="12" height="10" rx="5" fill="#f24e1e"/><path fill="#ff7262" d="M10 0h5a5 5 0 1 1 0 10h-5Z"/>
      <path fill="#a259ff" d="M10 10H5a5 5 0 1 0 0 10h5Z"/><circle cx="15" cy="15" r="5" fill="#1abcfe"/>
      <path fill="#0acf83" d="M10 20H5a5 5 0 1 0 5 5Z"/>
    </svg> : mail.from.slice(0, 1).toUpperCase()}
  </span>
}

function StarButton({ mail, update }) {
  return <button className={'icon star' + (mail.star ? ' marked' : '')}
    aria-pressed={!!mail.star} aria-label={mail.star ? '取消星标' : '添加星标'}
    onClick={() => update(mail.id, { star: !mail.star })}><Star size={16}/></button>
}

export function MailRows({ items, selected, open, update }) {
  return <div className="rows">{items.length ? items.map(mail =>
    <div className={'mail-row' + (selected === mail.id ? ' selected' : '')} key={mail.id}>
      <button className="mail-link" onClick={() => open(mail)}>
        {mail.unread && <span className="dot" aria-label="未读"/>}
        <Avatar mail={mail}/>
        <span className="mail-text">
          <b>{mail.from}</b>
          <span>{mail.subject || '无主题'}</span>
          <span className="snippet">{mail.body.replaceAll('\n', ' ')}</span>
        </span>
        <span className="timestamp">{mail.file && <Paperclip size={14}/>}{mail.time}</span>
      </button>
      <StarButton mail={mail} update={update}/>
    </div>) : <div className="empty"><MailOpen/>没有符合条件的邮件</div>}</div>
}

function Tasks({ tasks, setTasks, openById }) {
  const [adding, setAdding] = useState(false)
  const done = tasks.filter(task => task.done).length
  return <section className="card tasks">
    <header><h2>今日待办</h2><small>{done} / {tasks.length}</small>
      <button className="icon push" aria-label={adding ? '取消添加' : '添加待办'} onClick={() => setAdding(!adding)}>{adding ? <X/> : <Plus/>}</button>
    </header>
    {adding && <form className="add-task" onSubmit={e => {
      e.preventDefault()
      const name = e.target.elements.task.value.trim()
      if (!name) return
      setTasks([{ id: Date.now(), name }, ...tasks])
      setAdding(false)
    }}><input name="task" placeholder="新的待办事项" required maxLength={60} autoFocus/>
      <button className="icon" aria-label="保存待办"><Check/></button></form>}
    {tasks.map(task => <div key={task.id} className={'task' + (task.done ? ' done' : '')}>
      <button className="tick" role="checkbox" aria-checked={!!task.done} aria-label={task.name} data-tooltip={task.done ? '标为未完成' : '标为已完成'} onClick={() =>
        setTasks(tasks.map(t => t === task ? { ...t, done: !t.done } : t))}>{task.done && <Check size={12} strokeWidth={3}/>}</button>
      {task.mail ? <button className="task-name" data-tooltip="查看关联邮件" onClick={() => openById(task.mail)}>{task.name}</button>
        : <span className="task-name">{task.name}</span>}
      {task.time && <time>{task.time}</time>}
      {!task.mail && <button className="icon" aria-label="删除待办" onClick={() => setTasks(tasks.filter(t => t !== task))}><X size={15}/></button>}
    </div>)}
  </section>
}

export function Home({ inbox, tasks, setTasks, go, open, update, ask, show, compose }) {
  const [unreadOnly, setUnreadOnly] = useState(false)
  const today = new Date()
  const hour = today.getHours()
  const greeting = hour < 6 ? '夜深了' : hour < 12 ? '上午好' : hour < 18 ? '下午好' : '晚上好'
  const unread = inbox.filter(m => m.unread)
  const pending = tasks.filter(task => !task.done)
  const priority = pending.find(task => task.time && task.mail)
  const urgent = inbox.find(m => m.id === priority?.mail)
  const now = today.toTimeString().slice(0, 5)
  return <div className="home">
    <div className="greeting">
      <h1>{greeting}，Shuo</h1>
      <span>{today.toLocaleDateString('zh-CN', { month: 'long', day: 'numeric', weekday: 'long' }).replace('日', '日 ')}</span>
    </div>
    <section className="brief">
      <h2><Sparkles/>AI 今日简报</h2>
      <p>你有 <button onClick={() => go('inbox', true)}>{unread.length} 封未读邮件</button>，今天还有 <button onClick={() => show('tasks')}>{pending.length} 项待办</button>。<br/>
        {urgent ? <>{priority.time} 的「{priority.name}」{now > priority.time ? '已超时' : '待处理'}，<button onClick={() => open(urgent)}>查看邮件</button>。</> : '没有临近截止时间的事项。'}</p>
      <button className="action" onClick={() => ask('生成今日简报')}>查看完整简报 <ArrowRight size={16}/></button>
    </section>
    <div className="dashboard">
      <section className="card recent">
        <header><h2>最近邮件</h2>
          <div className="switch"><button aria-pressed={!unreadOnly} onClick={() => setUnreadOnly(false)}>全部</button>
            <button aria-pressed={unreadOnly} onClick={() => setUnreadOnly(true)}>未读</button></div>
          <button className="link push" onClick={() => go('inbox', unreadOnly)}>查看全部 <ChevronRight size={15}/></button>
        </header>
        <MailRows items={(unreadOnly ? unread : inbox).slice(0, 6)} open={open} update={update}/>
      </section>
      <aside>
        <Tasks tasks={tasks} setTasks={setTasks} openById={id => open(inbox.find(m => m.id === id))}/>
        <section className="card shortcuts">
          <header><h2>快捷操作</h2></header>
          <div>
            <button onClick={() => ask('帮我起草一封邮件')}><WandSparkles className="purple"/>AI 起草</button>
            <button onClick={() => compose()}><PencilLine className="blue"/>写邮件</button>
            <button onClick={() => show('templates')}><FileText className="orange"/>邮件模板</button>
            <button onClick={() => show('contacts')}><Users className="mint"/>通讯录</button>
          </div>
        </section>
      </aside>
    </div>
  </div>
}

function Reader({ mail, close, update, compose, ask, notify }) {
  return <article className="reader">
    <div className="reader-tools">
      <button className="icon" aria-label="返回列表" onClick={close}><ArrowLeft/></button>
      <div className="push"/>
      {!mail.sent && <button className="icon" aria-label={mail.unread ? '标为已读' : '标为未读'}
        onClick={() => { update(mail.id, { unread: !mail.unread }); close() }}>{mail.unread ? <MailOpen/> : <Mail/>}</button>}
      <StarButton mail={mail} update={update}/>
      <button className="icon" aria-label="转发" onClick={() => compose({ subject: '转发：' + mail.subject, body: '\n\n---------- 转发邮件 ----------\n' + mail.body })}><Forward/></button>
    </div>
    <h1>{mail.subject || '无主题'}</h1>
    <div className="sender"><Avatar mail={mail}/><div><b>{mail.sent ? 'Shuo' : mail.from}</b>
      <small>收件人：{mail.sent ? mail.email : account}</small></div><small className="push">{mail.time}</small></div>
    {!mail.sent && <div className="summary">
      <h3><Sparkles/>AI 摘要</h3>{mail.summary}
    </div>}
    <div className="body">{mail.body}</div>
    {mail.file && <button className="action" onClick={() => notify('预览仅展示附件名称，没有实际文件')}><Paperclip/>{mail.file}</button>}
    {!mail.sent && <div className="reply-bar">
      <button className="action" onClick={() => compose({ to: mail.email, subject: '回复：' + mail.subject })}><Reply/>回复</button>
      <button className="action tinted" onClick={() => ask('帮我回复这封邮件', mail)}><Sparkles/>AI 回复</button>
    </div>}
  </article>
}

export function Mailbox({ title, items, selected, setSelected, open, update, split, toggleSplit, unreadOnly, setUnreadOnly, ...actions }) {
  const visible = unreadOnly ? items.filter(m => m.unread) : items
  return <div className={'mailbox ' + (selected ? 'reading ' : '') + (split ? 'split' : '')}>
    <section className="mail-list">
      <header><h2>{title}</h2><small>{visible.length}</small>
        <div className="push"/>
        {title !== '已发送' && <button className="filter" aria-pressed={unreadOnly} onClick={() => { setSelected(null); setUnreadOnly(!unreadOnly) }}>未读</button>}
        <button className="icon layout-button" aria-label={split ? '切换为单栏' : '切换为分栏'} onClick={toggleSplit}>{split ? <List/> : <PanelRight/>}</button>
      </header>
      <MailRows items={visible} selected={selected?.id} open={open} update={update}/>
    </section>
    {selected ? <Reader key={selected.id} mail={selected} update={update} close={() => setSelected(null)} {...actions}/> :
      <div className="empty reader-placeholder"><MailOpen size={38}/>选择一封邮件阅读</div>}
  </div>
}
