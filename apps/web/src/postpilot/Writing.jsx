import { useEffect, useRef, useState } from 'react'
import {
  ArrowUp, Check, Expand, FileText, Maximize2, Minimize2, Minus, Paperclip,
  PenLine, Plus, Send, Sparkles, Trash2, WandSparkles, X,
} from 'lucide-react'
import { account, templates } from './sample'

export function Assistant({ panel, close, expand, chat, setChat, mail, ask, compose, open }) {
  const [value, setValue] = useState('')
  const end = useRef(null)
  useEffect(() => { end.current?.scrollIntoView({ block: 'nearest' }) }, [chat])
  const prompts = mail ? ['总结这封邮件', '帮我回复这封邮件', '生成今日简报'] :
    ['生成今日简报', '查看未读邮件', '起草会议邀请', '帮我写项目周报']
  return <section className={'assistant' + (panel ? ' panel' : '')}>
    <header><h2><Sparkles/>AI 助手</h2><small>模拟对话</small>
      <button className="icon push" aria-label="新对话" onClick={() => setChat([])}><Plus/></button>
      {panel && <><button className="icon" aria-label="独立对话" onClick={expand}><Expand/></button>
        <button className="icon" aria-label="关闭助手" onClick={close}><X/></button></>}
    </header>
    <div className="dialog-scroll">
      {!chat.length ? <div className="welcome">
        <Sparkles/><h1>Shuo，需要我帮你做什么？</h1>
        <p>整理收件箱，或一起写一封邮件。</p>
        <div>{prompts.map(p => <button key={p} className="action" onClick={() => ask(p, mail)}>{p}</button>)}</div>
      </div> : <div className="history">
        {chat.map((item, i) => <section key={i}>
          <div className="question">{item.prompt}</div>
          <h3><Sparkles/>PostPilot</h3>
          <div className="answer">{item.text}</div>
          {item.links?.map(m => <button className="source" key={m.id} onClick={() => { close(); open(m) }}><FileText/>{m.subject}</button>)}
          {item.draft && <button className="action tinted" onClick={() => compose(item.draft)}><PenLine/>放入写信窗口</button>}
        </section>)}<div ref={end}/>
      </div>}
    </div>
    <form className="prompt" onSubmit={e => { e.preventDefault(); if (value.trim()) { ask(value.trim(), mail); setValue('') } }}>
      {mail && <small>当前邮件 · {mail.subject}</small>}
      <div><input placeholder="问问 PostPilot…" value={value} onChange={e => setValue(e.target.value)}/>
        <button className="icon primary" aria-label="发送问题" data-disabled-reason="先输入问题再发送" data-shortcut="Enter" disabled={!value.trim()}><ArrowUp/></button></div>
    </form>
  </section>
}

export function Composer({ draft, setDraft, save, discard, send }) {
  const [mode, setMode] = useState('window')
  const [tools, setTools] = useState('')
  const [confirm, setConfirm] = useState(false)
  const [original, setOriginal] = useState('')
  const change = patch => setDraft({ ...draft, ...patch })
  const dialog = useRef(null)
  useEffect(() => {
    const node = dialog.current
    if (!node) return
    node.showModal()
    return () => node.close()
  }, [mode])
  if (mode === 'min') return <button className="minimized action" onClick={() => setMode('window')}><PenLine/>{draft.subject || '新邮件'}<Maximize2/></button>
  function polish() {
    if (!draft.body.trim()) return
    setOriginal(draft.body)
    const text = draft.body.trim().replace(/你好/g, '您好').replace(/尽快/g, '在方便时').replace(/麻烦/g, '烦请')
    change({ body: (/^(大家好|您好|Hi|.*，您好)/.test(text) ? '' : '您好！\n\n') + text + (/Shuo$/.test(text) ? '' : '\n\n感谢您的时间，期待回复。\nShuo') })
    setTools('')
  }
  return <dialog ref={dialog} className={'composer ' + mode} onCancel={e => { e.preventDefault(); if (confirm) setConfirm(false); else save() }}>
    <header inert={confirm}><h2>新邮件</h2><small>模拟发送</small>
      <button className="icon push" aria-label="最小化" onClick={() => setMode('min')}><Minus/></button>
      <button className="icon resize" aria-label={mode === 'full' ? '还原' : '全屏编辑'} onClick={() => setMode(mode === 'full' ? 'window' : 'full')}>{mode === 'full' ? <Minimize2/> : <Maximize2/>}</button>
      <button className="icon" aria-label="关闭并存为草稿" onClick={save}><X/></button>
    </header>
    <form inert={confirm} onSubmit={e => { e.preventDefault(); setConfirm(true) }}>
      <div className="field">发件人 <span>Shuo &lt;{account}&gt;</span></div>
      <label className="field">收件人<input type="email" required multiple autoFocus placeholder="添加邮箱地址" value={draft.to} onChange={e => change({ to: e.target.value })}/></label>
      <label className="field">主题<input placeholder="填写邮件主题" value={draft.subject} onChange={e => change({ subject: e.target.value })}/></label>
      <textarea required placeholder="写下邮件正文…" value={draft.body} onChange={e => change({ body: e.target.value })}/>
      {draft.file && <div className="file"><Paperclip/>{draft.file}<button type="button" className="icon" aria-label="移除附件" onClick={() => change({ file: '' })}><X/></button></div>}
      {tools && <div className="writer-tools">
        {tools === 'ai' && <button type="button" data-tooltip={!draft.body.trim() ? '先填写正文再润色' : undefined} disabled={!draft.body.trim()} onClick={polish}>润色正文（示例）</button>}
        {templates.map(t => <button key={t.subject} type="button" onClick={() => {
          change({ subject: draft.subject || t.subject, body: (draft.body ? draft.body + '\n\n' : '') + t.body })
          setTools('')
        }}>{tools === 'ai' ? '起草' : '插入'}{t.subject}</button>)}
      </div>}
      <footer>
        <button className="action primary"><Send/>发送</button>
        <label className="icon" aria-label="添加附件"><Paperclip/><input className="attachment" type="file" onChange={e => change({ file: e.target.files[0]?.name || '' })}/></label>
        <button type="button" className="icon" aria-label="插入模板" onClick={() => setTools(tools === 'templates' ? '' : 'templates')}><FileText/></button>
        <button type="button" className="action tinted" onClick={() => setTools(tools === 'ai' ? '' : 'ai')}><WandSparkles/>AI 写作</button>
        {original && <button type="button" className="link" onClick={() => { change({ body: original }); setOriginal('') }}>撤销润色</button>}
        <button type="button" className="icon push" aria-label="丢弃草稿" onClick={discard}><Trash2/></button>
      </footer>
    </form>
    {confirm && <div className="confirmation">
      <h2>确认模拟发送？</h2><p>{draft.to} 不会收到真实邮件。</p>
      <div><button className="action" onClick={() => setConfirm(false)}>取消</button>
        <button className="action primary" onClick={send}><Check/>确认发送</button></div>
    </div>}
  </dialog>
}
