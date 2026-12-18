import { FilePenLine, Trash2 } from 'lucide-react'
import { useState } from 'react'
import { useWorkspace } from '../lib/workspace'
import { PageHeader } from '../components/PageHeader'
import { Button } from '../components/Button'
import { ConfirmDialog } from '../components/ConfirmDialog'
import { EmptyState } from '../components/EmptyState'

export default function Drafts() {
  const { drafts, removeDraft, compose } = useWorkspace()
  const [target, setTarget] = useState(null)
  return <div className="drafts">
    <PageHeader title="草稿箱" description="草稿保存在当前标签页，关闭标签页或退出登录后清除。刷新后需要重新添加附件。"
      actions={<Button icon="compose" onClick={() => compose()}>写邮件</Button>}/>
    {!drafts.length ? <EmptyState icon="edit" title="还没有草稿" description="关闭写信窗口时，已编辑的内容会自动保存。"/> :
      drafts.map(d => <div className="draft-line" key={d.id}>
        <button onClick={() => compose(d)}><FilePenLine/><span>{d.subject || '无主题'}
          <small>{d.to?.map(item => item.email).join('，') || '未填写收件人'}</small></span></button>
        <button className="icon" aria-label="删除草稿" onClick={() => setTarget(d.id)}><Trash2/></button>
      </div>)}
    <ConfirmDialog open={target !== null} onClose={() => setTarget(null)} title="删除草稿" message="删除后无法恢复这封草稿。" tone="danger" confirmText="删除"
      onConfirm={() => { removeDraft(target); setTarget(null) }}/>
  </div>
}
