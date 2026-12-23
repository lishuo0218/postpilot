import { useState, useEffect, useCallback, useId, useLayoutEffect, useRef } from 'react'
import { useSearchParams } from 'react-router-dom'
import {
  BookOpenText, ChevronDown, ChevronLeft, CirclePlus, Download, FileText, Forward, LoaderCircle,
  Mail, MailOpen, Reply, ReplyAll, Sparkles,
} from 'lucide-react'
import { StarButton } from '../components/MailRow'
import { InboxList } from './InboxList'
import { InboxSummary } from './InboxSummary'
import { SenderAvatar } from '../components/SenderAvatar'
import { useWorkspace } from '../lib/workspace'
import { escapeHtml } from '../lib/utils'
import { Button } from '../components/Button';
import { Spinner } from '../components/Spinner';
import { Drawer } from '../components/Drawer';
import { HtmlPreview } from '../components/HtmlPreview';
import { ConfirmDialog } from '../components/ConfirmDialog';
import { FormField, Input } from '../components/FormField';
import { useToast } from '../lib/useToast';
import {
  fetchInboxEmail,
  generateInboxSummary,
  downloadInboxAttachment,
  markEmailRead,
  syncInbox,
  fetchInboxSettings,
  saveInboxSettings,
  fetchForwardSettings,
  saveForwardSettings,
  forwardEmail,
} from '../lib/inboxApi';
import { ingestEmailAttachment } from '../lib/knowledgeApi';
import styles from './Inbox.module.css';

const PARSEABLE_ATT_RE = /\.(pdf|docx|xlsx|md|txt|csv|json)$/i;
const EMPTY_SUMMARY = { open: false, loading: false, data: null, error: '', preview: '', progress: '' };

export default function InboxPage({ starred = false }) {
  const toast = useToast();
  const [params, setParams] = useSearchParams()
  const { refreshMail, compose, ask, setTasks } = useWorkspace()
  const [split, layout] = useState(() => localStorage.getItem('pilot-layout') !== 'list')
  const listRef = useRef(null)
  const detailRequest = useRef(0)
  const summaryRequest = useRef(null)
  const summaryId = useId()
  const detailId = Number(params.get('id'))
  function openMessage(id) {
    const next = new URLSearchParams(params)
    if (id) next.set('id', id)
    else next.delete('id')
    setParams(next)
  }
  /* ---------- 邮件详情 ---------- */
  const detailOpen = detailId > 0;
  const [requestedId, setRequestedId] = useState(detailId)
  const [detailEmail, setDetailEmail] = useState(undefined)
  const [summary, setSummary] = useState(EMPTY_SUMMARY)
  // 切换邮件时，避免把上一封的正文和操作短暂挂到新的邮件 ID 上。
  if (!Object.is(requestedId, detailId)) {
    setRequestedId(detailId)
    setDetailEmail(undefined)
    setSummary(EMPTY_SUMMARY)
  }
  const detailLoading = detailEmail === undefined

  useEffect(() => {
    const request = summaryRequest
    return () => {
      request.current?.abort()
      request.current = null
    }
  }, [detailId])

  async function loadSummary() {
    if (summaryRequest.current) return
    const controller = new AbortController()
    summaryRequest.current = controller
    setSummary(prev => ({ ...prev, open: true, loading: true, error: '', preview: '', progress: '正在生成摘要…' }))

    try {
      const data = await generateInboxSummary(detailId, {
        signal: controller.signal,
        onUpdate(update) {
          if (!controller.signal.aborted) setSummary(prev => ({ ...prev, ...update }))
        },
      })
      if (!controller.signal.aborted) {
        setSummary(prev => ({ ...prev, data, loading: false, preview: '', progress: '' }))
      }
    } catch (err) {
      if (!controller.signal.aborted) {
        setSummary(prev => ({ ...prev, loading: false, preview: '', progress: '', error: err.message || '生成摘要失败' }))
      }
    } finally {
      if (summaryRequest.current === controller) summaryRequest.current = null
    }
  }

  function toggleSummary() {
    if (!summary.open && !summary.data && !summary.error && !summary.loading) loadSummary()
    else setSummary(prev => ({ ...prev, open: !prev.open }))
  }

  /* ---------- 同步 ---------- */
  const [syncing, setSyncing] = useState(false);

  /* ---------- 同步设置 ---------- */
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [inboxSettings, setInboxSettings] = useState(null);
  const [settingsSaving, setSettingsSaving] = useState(false);

  /* ---------- 自动转发 ---------- */
  const [forwardOpen, setForwardOpen] = useState(false);
  const [forwardSettings, setForwardSettings] = useState(null);
  const [forwardSaving, setForwardSaving] = useState(false);

  /* ---------- 手动转发 ---------- */
  const [forwardId, setForwardId] = useState(null)
  const [forwardTo, setForwardTo] = useState('');
  /* ---------- 邮件详情 ---------- */
  useEffect(() => {
    const version = ++detailRequest.current
    if (!detailOpen) return
    fetchInboxEmail(detailId).then(full => {
      if (version !== detailRequest.current) return
      setDetailEmail(full)
      if (!full.is_read) {
        markEmailRead(full.id, true).then(() => {
          if (version === detailRequest.current) setDetailEmail({ ...full, is_read: 1 })
          refreshMail()
        }).catch(() => {
          if (version === detailRequest.current) {
            setDetailEmail(prev => prev && prev.id === full.id ? { ...prev, is_read: 0 } : prev)
            toast.warning('未能同步已读状态')
          }
          refreshMail()
        })
      }
    }).catch(err => {
      if (version !== detailRequest.current) return
      setDetailEmail(null)
      refreshMail()
      toast.error(err.message)
    })
    const request = detailRequest
    return () => { request.current++ }
  }, [detailId, detailOpen, toast, refreshMail])

  async function toggleRead() {
    try {
      await markEmailRead(detailEmail.id, !detailEmail.is_read)
      openMessage(null)
      refreshMail()
    } catch (err) { toast.error(err.message) }
  }

  /* ---------- 手动同步 ---------- */
  const handleSync = async () => {
    setSyncing(true);
    try {
      await syncInbox();
      toast.success('同步完成');
      refreshMail();
    } catch (err) {
      toast.error(err.message || '同步失败');
    } finally {
      setSyncing(false);
    }
  };

  /* ---------- 同步设置 ---------- */
  const openSettings = async () => {
    setSettingsOpen(true);
    try {
      const data = await fetchInboxSettings();
      setInboxSettings(data.settings);
    } catch (err) {
      toast.error(err.message || '加载设置失败');
    }
  };

  const handleSaveSettings = async () => {
    setSettingsSaving(true);
    try {
      await saveInboxSettings({
        sync_interval: Number(inboxSettings.sync_interval),
        auto_sync: !!inboxSettings.auto_sync,
        sync_range_days: Number(inboxSettings.sync_range_days),
        use_idle: !!inboxSettings.use_idle,
      });
      toast.success('设置已保存');
      setSettingsOpen(false);
    } catch (err) {
      toast.error(err.message || '保存设置失败');
    } finally {
      setSettingsSaving(false);
    }
  };

  /* ---------- 自动转发 ---------- */
  const openForward = async () => {
    setForwardOpen(true);
    try {
      const data = await fetchForwardSettings();
      setForwardSettings(data.settings);
    } catch (err) {
      toast.error(err.message || '加载转发设置失败');
    }
  };

  const handleSaveForward = async () => {
    setForwardSaving(true);
    try {
      await saveForwardSettings({
        auto_forward_enabled: !!forwardSettings.auto_forward_enabled,
        forward_to_email: forwardSettings.forward_to_email || undefined,
      });
      toast.success('转发设置已保存');
      setForwardOpen(false);
    } catch (err) {
      toast.error(err.message || '保存转发设置失败');
    } finally {
      setForwardSaving(false);
    }
  };

  function openForwardModal(id) {
    setForwardTo('')
    setForwardId(id)
  }

  const handleForward = async () => {
    try {
      if (!forwardTo.trim()) throw new Error('请输入转发邮箱')
      await forwardEmail(forwardId, forwardTo.trim())
      toast.success('邮件已转发')
    } catch (err) {
      toast.error(err.message || '转发失败')
      throw err
    }
  }

  function addTask(mail) {
    setTasks(prev => [{ id: Date.now(), name: mail.subject || '回复邮件', mail: mail.id }, ...prev.filter(t => t.mail !== mail.id)])
    toast.success('已加入工作台待办')
  }

  async function replyFromList(mail, all) {
    const full = detailEmail?.id === mail.id ? detailEmail : await fetchInboxEmail(mail.id)
    compose(buildReplyDraft(full, all))
  }

  function updateReadStatus(ids, isRead) {
    if (ids.includes(detailId)) setDetailEmail(prev => prev && ({ ...prev, is_read: Number(isRead) }))
  }

  const reply = detailEmail && buildReplyDraft(detailEmail, false)
  return (
    <div className={'mailbox live-mail ' + (detailOpen ? 'reading ' : '') + (split ? 'split' : '')}>
      <section className={`mail-list ${styles.mailList}`} id="inbox-list" ref={listRef}>
        <InboxList starred={starred} listRef={listRef} detailId={detailId}
          split={split} toggleLayout={() => {
            localStorage.setItem('pilot-layout', split ? 'list' : 'split')
            layout(!split)
          }}
          onOpen={openMessage} onReply={replyFromList} onForward={openForwardModal}
          onRead={updateReadStatus} onTask={addTask} onSettings={openSettings} onAutoForward={openForward}
          onSync={handleSync} syncing={syncing}/>
      </section>
      {split && <ListDivider listRef={listRef}/>}
      {detailOpen ? <article className={styles.reader} key={detailId} aria-label="阅读邮件">
        <div className={styles.tools} role="group" aria-label="邮件操作">
          <button className="icon" aria-label="返回列表" onClick={() => openMessage(null)}><ChevronLeft/></button>
          {detailEmail && <>
            <span className={styles.rule}/>
            <StarButton id={detailId}/>
            <button className="icon" aria-label={detailEmail.is_read ? '标为未读' : '标为已读'} onClick={toggleRead}>
              {detailEmail.is_read ? <Mail/> : <MailOpen/>}</button>
            <button className="icon" data-tip-detail="将这封邮件关联到工作台的待办列表。" aria-label="加入待办" onClick={() => addTask(detailEmail)}><CirclePlus/></button>
            <span className="push"/>
            <button className="icon" aria-label="回复" onClick={() => compose(reply)}><Reply/></button>
            <button className="icon" aria-label="回复全部" onClick={() => compose(buildReplyDraft(detailEmail, true))}><ReplyAll/></button>
            <button className="icon" aria-label="转发" onClick={() => openForwardModal(detailId)}><Forward/></button>
            <span className={styles.rule}/>
            <button className={styles.summary} aria-label="AI 摘要" aria-expanded={summary.open}
              aria-controls={summaryId} data-tip-detail="查看这封邮件的主要内容和明确的行动要求。"
              onClick={toggleSummary}>
              <Sparkles size={16}/><span>AI 摘要</span><ChevronDown className={styles.summaryChevron} size={13}/>
            </button>
          </>}
        </div>
        {detailLoading ? <div className={styles.detailLoading}><Spinner/></div> : detailEmail ? <>
          <EmailDetail email={detailEmail} summary={
            <InboxSummary id={summaryId} state={summary} onRetry={loadSummary}/>
          }/>
          <footer className={styles.replies}>
            <button onClick={() => compose(reply)}><Reply size={16}/>回复</button>
            <button onClick={() => compose(buildReplyDraft(detailEmail, true))}><ReplyAll size={16}/>回复全部</button>
            <button onClick={() => ask('请读取收件箱邮件 ID ' + detailId + '，仅起草回复正文，不发送，也不要包含主题、解释或引用。', reply)}><Sparkles size={16}/>AI 回复</button>
          </footer>
        </> : <div className="empty">无法加载此邮件</div>}
      </article> : <div className="empty reader-placeholder"><MailOpen/>选择一封邮件阅读</div>}

      {/* ============ 同步设置抽屉 ============ */}
      <Drawer
        open={settingsOpen}
        onClose={() => setSettingsOpen(false)}
        title="同步设置"
        size="md"
        footer={
          <>
            <Button variant="ghost" onClick={() => setSettingsOpen(false)}>取消</Button>
            <Button variant="primary" onClick={handleSaveSettings} loading={settingsSaving}>
              保存
            </Button>
          </>
        }
      >
        {inboxSettings ? (
          <div className={styles.formBody}>
            <FormField label="IMAP IDLE 实时推送" hint="启用后服务器收到新邮件即实时入库并通知（收件箱唯一的自动同步通道）">
              <label className={styles.switch}>
                <input
                  type="checkbox"
                  checked={!!inboxSettings.use_idle}
                  onChange={(e) =>
                    setInboxSettings({ ...inboxSettings, use_idle: e.target.checked ? 1 : 0 })
                  }
                />
                <span className={styles.slider} />
              </label>
            </FormField>

            {!inboxSettings.use_idle && (
              <div className={styles.syncError}>
                警告：关闭实时推送后收件箱将完全停止自动同步，仅能通过列表上方的"同步"按钮手动拉取新邮件。
              </div>
            )}

            <FormField label="同步范围（天）" hint="0 表示同步全部历史邮件">
              <Input
                type="number"
                value={inboxSettings.sync_range_days}
                onChange={(e) =>
                  setInboxSettings({ ...inboxSettings, sync_range_days: e.target.value })
                }
                min={0}
                max={3650}
              />
            </FormField>

            {inboxSettings.last_sync_at && (
              <div className={styles.syncInfo}>
                <p>上次同步：{new Date(inboxSettings.last_sync_at).toLocaleString('zh-CN')}</p>
                {inboxSettings.last_sync_status && (
                  <p>状态：{inboxSettings.last_sync_status}</p>
                )}
                {inboxSettings.last_sync_error && (
                  <p className={styles.syncError}>错误：{inboxSettings.last_sync_error}</p>
                )}
              </div>
            )}
          </div>
        ) : (
          <div className={styles.detailLoading}><Spinner /></div>
        )}
      </Drawer>

      {/* ============ 自动转发抽屉 ============ */}
      <Drawer
        open={forwardOpen}
        onClose={() => setForwardOpen(false)}
        title="自动转发"
        size="md"
        footer={
          <>
            <Button variant="ghost" onClick={() => setForwardOpen(false)}>取消</Button>
            <Button variant="primary" onClick={handleSaveForward} loading={forwardSaving}>
              保存
            </Button>
          </>
        }
      >
        {forwardSettings ? (
          <div className={styles.formBody}>
            <FormField label="启用自动转发" hint="收到新邮件时自动转发到指定邮箱">
              <label className={styles.switch}>
                <input
                  type="checkbox"
                  checked={!!forwardSettings.auto_forward_enabled}
                  onChange={(e) =>
                    setForwardSettings({
                      ...forwardSettings,
                      auto_forward_enabled: e.target.checked ? 1 : 0,
                    })
                  }
                />
                <span className={styles.slider} />
              </label>
            </FormField>

            <FormField label="转发目标邮箱" required>
              <Input
                type="email"
                value={forwardSettings.forward_to_email || ''}
                onChange={(e) =>
                  setForwardSettings({ ...forwardSettings, forward_to_email: e.target.value })
                }
                placeholder="forward@example.com"
              />
            </FormField>
          </div>
        ) : (
          <div className={styles.detailLoading}><Spinner /></div>
        )}
      </Drawer>

      {/* ============ 手动转发弹窗 ============ */}
      <ConfirmDialog
        open={!!forwardId}
        onClose={() => setForwardId(null)}
        onConfirm={handleForward}
        title="转发邮件"
        message={
          <div className={styles.forwardForm}>
            <p className={styles.forwardHint}>输入转发目标邮箱地址</p>
            <Input
              type="email"
              value={forwardTo}
              onChange={(e) => setForwardTo(e.target.value)}
              placeholder="forward@example.com"
              autoFocus
            />
          </div>
        }
        confirmText="转发"
      />

    </div>
  );
}

const widthKey = 'pilot-inbox-list-width'
const minList = 316

function ListDivider({ listRef }) {
  const [preferred, setPreferred] = useState(() => Number(localStorage.getItem(widthKey)) || 0)
  const [available, setAvailable] = useState(0)
  const drag = useRef(null)
  const maxList = Math.max(minList, Math.min(620, available - 430))
  const clamp = value => Math.min(maxList, Math.max(minList, Math.round(value)))
  const width = clamp(preferred || Math.min(440, Math.max(327, available * 0.34)))

  useLayoutEffect(() => {
    const box = listRef.current.parentElement
    const observer = new ResizeObserver(() => setAvailable(box.clientWidth))
    setAvailable(box.clientWidth)
    observer.observe(box)
    return () => observer.disconnect()
  }, [listRef])

  useLayoutEffect(() => {
    const list = listRef.current
    list.style.setProperty('--list-width', width + 'px')
    return () => list.style.removeProperty('--list-width')
  }, [listRef, width])

  function save(value) {
    setPreferred(value)
    if (value) localStorage.setItem(widthKey, String(value))
    else localStorage.removeItem(widthKey)
  }

  return <div className={styles.divider} role="separator" tabIndex={0}
    aria-label="调整邮件列表宽度" aria-orientation="vertical" aria-controls="inbox-list"
    aria-valuenow={width} aria-valuemin={minList} aria-valuemax={maxList} aria-valuetext={width + ' 像素'}
    data-tip-detail="拖动或按左右方向键调整，双击恢复默认宽度。"
    onPointerDown={event => {
      if (event.button !== 0 || !event.isPrimary) return
      drag.current = { id: event.pointerId, offset: event.clientX - width, initial: preferred }
      event.currentTarget.setPointerCapture(event.pointerId)
    }}
    onPointerMove={event => {
      if (drag.current?.id === event.pointerId) setPreferred(clamp(event.clientX - drag.current.offset))
    }}
    onPointerUp={event => {
      if (drag.current?.id !== event.pointerId) return
      if (preferred !== drag.current.initial) save(clamp(event.clientX - drag.current.offset))
      drag.current = null
    }}
    onLostPointerCapture={() => {
      if (drag.current) setPreferred(drag.current.initial)
      drag.current = null
    }}
    onDoubleClick={() => save(0)}
    onKeyDown={event => {
      const widths = { ArrowLeft: clamp(width - 16), ArrowRight: clamp(width + 16), Home: minList, End: maxList, Enter: 0 }
      if (!Object.hasOwn(widths, event.key)) return
      event.preventDefault()
      save(widths[event.key])
    }}
  />
}

function EmailDetail({ email, summary }) {
  const toast = useToast();
  const [downloadingIndex, setDownloadingIndex] = useState(-1);
  const [ingestingIndex, setIngestingIndex] = useState(-1);

  /** 下载附件（内容从 IMAP 服务器实时拉取） */
  const handleDownloadAttachment = useCallback(async (index, name) => {
    try {
      setDownloadingIndex(index);
      await downloadInboxAttachment(email.id, index, name);
      toast.success('附件已开始下载');
    } catch (err) {
      toast.error(err.message || '附件下载失败');
    } finally {
      setDownloadingIndex(-1);
    }
  }, [email.id, toast]);

  /** AI 解析附件并存入知识库 */
  const handleSaveAttachmentToKb = useCallback(async (index) => {
    try {
      setIngestingIndex(index);
      const res = await ingestEmailAttachment(email.id, index);
      toast.success(res.message || '已存入知识库');
    } catch (err) {
      toast.error(err.message || '解析存入知识库失败');
    } finally {
      setIngestingIndex(-1);
    }
  }, [email.id, toast]);

  const date = new Date(email.received_at)
  const recipients = parseEmailList(email.to_email)
  const recipient = recipients[0]?.name || recipients[0]?.email
  const attachments = Array.isArray(email.attachments) ? email.attachments : []

  return (
    <div className={styles.detail}>
      <h1 className={styles.subject}>{email.subject || '(无主题)'}</h1>
      <div className={styles.meta}>
        <SenderAvatar email={email.from_email} name={email.from_name}/>
        <div className={styles.sender}>
          <div className={styles.identity}>
            <strong>{email.from_name || email.from_email || '未知发件人'}</strong>
            {email.from_name && email.from_email && <span>{email.from_email}</span>}
          </div>
          {email.received_at && !Number.isNaN(+date) &&
            <time dateTime={date.toISOString()} title={date.toLocaleString('zh-CN')}>
              {date.toLocaleString('zh-CN', { dateStyle: 'medium', timeStyle: 'short', hour12: false })}
            </time>}
        </div>
        <details className={styles.addresses}>
          <summary>
            <span>{recipient ? '收件人：' + recipient : email.from_email || '邮件详情'}</span>
            {recipients.length > 1 && <span>等 {recipients.length} 人</span>}
            <ChevronDown size={14}/>
          </summary>
          <dl>
            {[
              ['发件人', email.from_email], ['收件人', email.to_email],
              ['抄送', email.cc_email], ['收件账号', email.account_name],
            ].filter(([, value]) => value).map(([label, value]) =>
              <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}
          </dl>
        </details>
      </div>

      {attachments.length > 0 && (
        <div className={styles.attachments} role="group" aria-label={`附件，共 ${attachments.length} 个`}>
          {attachments.map((att, i) => {
            const name = att.filename || att.name || '未命名附件'
            const busy = downloadingIndex === i
            const ingestBusy = ingestingIndex === i
            const parseable = PARSEABLE_ATT_RE.test(name)
            return (
              <div key={i} className={styles.attachmentGroup}>
                <button className={styles.attachment} aria-label={`下载 ${name}`}
                  disabled={downloadingIndex !== -1} aria-busy={busy} onClick={() => handleDownloadAttachment(i, name)}>
                  <FileText/>
                  <span>
                    <span className={styles.filename}>{name}</span>
                    {att.size > 0 && <small>{formatFileSize(att.size)}</small>}
                  </span>
                  {busy ? <LoaderCircle className={styles.spinner} size={16}/> : <Download size={16}/>}
                </button>
                {parseable && (
                  <button
                    type="button"
                    className={styles.attachmentKbBtn}
                    aria-label={`将 ${name} 解析存入知识库`}
                    data-tooltip="AI 解析存入知识库"
                    disabled={ingestingIndex !== -1}
                    aria-busy={ingestBusy}
                    onClick={() => handleSaveAttachmentToKb(i)}
                  >
                    {ingestBusy ? <LoaderCircle className={styles.spinner} size={15}/> : <BookOpenText size={15}/>}
                    <span>存入知识库</span>
                  </button>
                )}
              </div>
            )
          })}
        </div>
      )}

      {summary}
      <div className={styles.body}>
        {email.body_html ? (
          <HtmlPreview html={email.body_html} openWebLinks fitToWidth mailReader minHeight={1} title="邮件正文"/>
        ) : (
          <pre className={styles.text}>{email.body_text || '(无内容)'}</pre>
        )}
      </div>
    </div>
  )
}

/* ---------- 工具函数 ---------- */

/**
 * 构造回复草稿数据，供写邮件页预填
 * @param {Object} email 原邮件详情
 * @param {boolean} replyAll 是否回复全部
 * @returns {Object} { to, cc, subject, quote, smtpConfigId }
 */
function buildReplyDraft(email, replyAll) {
  // 收件人：原发件人
  const to = [];
  if (email.from_email) {
    to.push({ email: email.from_email, name: email.from_name || '' });
  }

  // 回复全部：抄送 = 原 to（除自己）+ 原 cc（除自己）
  const cc = [];
  if (replyAll) {
    const selfEmail = (email.account_email || '').toLowerCase();
    const allRecipients = [];
    if (email.to_email) allRecipients.push(...parseEmailList(email.to_email));
    if (email.cc_email) allRecipients.push(...parseEmailList(email.cc_email));
    allRecipients.forEach((r) => {
      // 去除发件人（已在 to 中）和自己
      if (r.email && r.email.toLowerCase() !== selfEmail &&
          !to.some((t) => t.email.toLowerCase() === r.email.toLowerCase())) {
        cc.push(r);
      }
    });
  }

  // 主题：Re: 前缀（避免重复）
  const origSubject = email.subject || '';
  const subject = /^re:\s*/i.test(origSubject) ? origSubject : `Re: ${origSubject}`;

  // 引用原文
  const quote = buildQuoteBlock(email);

  return {
    to,
    cc,
    subject,
    quote,
    smtpConfigId: email.smtp_config_id ? String(email.smtp_config_id) : '',
  };
}

/**
 * 构造引用原文 HTML 块
 */
function buildQuoteBlock(email) {
  const date = email.received_at
    ? new Date(email.received_at).toLocaleString('zh-CN', {
        year: 'numeric', month: '2-digit', day: '2-digit',
        hour: '2-digit', minute: '2-digit',
      })
    : '';
  const sender = email.from_name || email.from_email || '';
  const origBody = email.body_html || escapeHtml(email.body_text || '').replaceAll('\n', '<br>');

  return `<blockquote style="margin:16px 0 0;padding:8px 16px;border-left:3px solid #ddd;color:#666;">
<p style="margin:0 0 8px;font-size:13px;">${date ? `在 ${date}，` : ''}${escapeHtml(sender)} 写道：</p>
${origBody}
</blockquote>`;
}

/**
 * 解析邮件地址字符串（支持 "Name" &lt;email&gt; 和纯 email 格式）
 * @returns {Array<{email, name}>}
 */
function parseEmailList(str) {
  if (!str) return [];
  return str.split(',').map((part) => {
    const trimmed = part.trim();
    const match = trimmed.match(/^(.*?)\s*<([^>]+)>\s*$/);
    if (match) {
      return { email: match[2].trim(), name: match[1].replace(/"/g, '').trim() };
    }
    return { email: trimmed, name: '' };
  }).filter((r) => r.email);
}

function formatFileSize(bytes) {
  if (!bytes) return '';
  if (bytes < 1024) return bytes + ' B';
  if (bytes < 1048576) return (bytes / 1024).toFixed(1) + ' KB';
  return (bytes / 1048576).toFixed(1) + ' MB';
}
