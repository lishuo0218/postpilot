import { Paperclip, Star } from 'lucide-react'
import { mailTime, useWorkspace } from '../lib/workspace'

export function StarButton({ id }) {
  const { stars, toggleStar } = useWorkspace()
  const active = stars.includes(id)
  return <button className={'icon star' + (active ? ' marked' : '')} aria-pressed={active}
    aria-label={active ? '取消星标' : '添加星标'} data-tip-detail="星标只保存在当前浏览器中。" onClick={() => toggleStar(id)}><Star size={16}/></button>
}

export function MailRow({ mail, open, selected, checked, onCheck }) {
  const sender = mail.from_name || mail.from_email || '?'
  const tone = ['blue', 'mint', 'orange', 'purple'][sender.charCodeAt(0) % 4]
  return <div className={'mail-row' + (selected || checked ? ' selected' : '')}>
    {onCheck && <input type="checkbox" checked={checked} onChange={onCheck} aria-label={'选择 ' + mail.subject}/>}
    <button className="mail-link" onClick={() => open(mail)}>
      {!mail.is_read && <span className="dot" aria-label="未读"/>}
      <span className={'avatar ' + tone}>{sender[0].toUpperCase()}</span>
      <span className="mail-text"><b>{sender}</b><span>{mail.subject || '无主题'}</span>
        <span className="snippet">{mail.account_name || mail.to_email}</span>
      </span>
      <span className="timestamp">{mail.hasAttachments && <Paperclip size={14}/>}{mailTime(mail.received_at)}</span>
    </button>
    <StarButton id={mail.id}/>
  </div>
}
