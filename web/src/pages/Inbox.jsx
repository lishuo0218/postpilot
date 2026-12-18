import { useState, useEffect, useCallback, useLayoutEffect, useRef } from 'react'
import { useSearchParams } from 'react-router-dom'
import {
  BookOpenText, ChevronDown, ChevronLeft, CirclePlus, Download, FileText, Forward, List, LoaderCircle,
  Mail, MailOpen, PanelRight, RefreshCw, Reply, ReplyAll, Settings, Sparkles,
} from 'lucide-react'
import { MailRow, StarButton } from '../components/MailRow'
import { SenderAvatar } from '../components/SenderAvatar'
import { useWorkspace } from '../lib/workspace'
import { escapeHtml } from '../lib/utils'
import { Button } from '../components/Button';
import { Spinner } from '../components/Spinner';
import { EmptyState } from '../components/EmptyState';
import { Drawer } from '../components/Drawer';
import { HtmlPreview } from '../components/HtmlPreview';
import { ConfirmDialog } from '../components/ConfirmDialog';
import { FormField, Input } from '../components/FormField';
import { useToast } from '../lib/useToast';
import {
  fetchInboxEmails,
  fetchInboxEmail,
  downloadInboxAttachment,
  markEmailRead,
  batchMarkRead,
  deleteInboxEmails,
  syncInbox,
  fetchInboxSettings,
  saveInboxSettings,
  fetchForwardSettings,
  saveForwardSettings,
  forwardEmail,
} from '../lib/inboxApi';
import { fetchSmtpConfigs } from '../lib/smtpApi';
import { ingestEmailAttachment } from '../lib/knowledgeApi';
import styles from './Inbox.module.css';

const PARSEABLE_ATT_RE = /\.(pdf|docx|xlsx|md|txt|csv|json)$/i;

const PAGE_SIZE = 20;

export default function InboxPage({ starred = false }) {
  const toast = useToast();
  const [params, setParams] = useSearchParams()
  const { stars, setStars, revision, refreshMail, compose, ask, setTasks } = useWorkspace()
  const [split, layout] = useState(() => localStorage.getItem('pilot-layout') !== 'list')
  const [hasError, setError] = useState(false)
  const listRequest = useRef(0)
  const detailRequest = useRef(0)
  const keyword = params.get('q') || ''
  const filter = params.get('filter') === 'unread' ? 'unread' : 'all'
  const accountId = params.get('account') || ''
  const detailId = Number(params.get('id'))
  function change(key, value, reset = false) {
    const next = new URLSearchParams(params)
    if (reset) { next.delete('page'); next.delete('id') }
    if (value) next.set(key, value)
    else next.delete(key)
    setParams(next)
  }
  const queryKey = starred
    ? 'starred:' + stars.join(',')
    : [filter, accountId, keyword].join('|')


  /* ---------- 列表数据（无限滚动） ---------- */
  const [emails, setEmails] = useState([]);
  const [pagination, setPagination] = useState({ page: 1, pageSize: PAGE_SIZE, total: 0 });
  const [loading, setLoading] = useState(true);
  const [hasMore, setHasMore] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [loadMoreError, setLoadMoreError] = useState(false);
  const listRef = useRef(null);
  const sentinelRef = useRef(null);
  const loadedPages = useRef(0);
  const hasMoreRef = useRef(false);
  const loadingMoreRef = useRef(false);
  const lastQueryKey = useRef(null);


  /* ---------- SMTP 账号（筛选用） ---------- */
  const [accounts, setAccounts] = useState([]);

  /* ---------- 选中 ---------- */
  const [selected, setSelected] = useState(new Set());

  /* ---------- 邮件详情 ---------- */
  const detailOpen = detailId > 0;
  const [requestedId, setRequestedId] = useState(detailId)
  const [detailEmail, setDetailEmail] = useState(undefined)
  // 切换邮件时，避免把上一封的正文和操作短暂挂到新的邮件 ID 上。
  if (!Object.is(requestedId, detailId)) {
    setRequestedId(detailId)
    setDetailEmail(undefined)
  }
  const detailLoading = detailEmail === undefined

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
  const [forwardModalOpen, setForwardModalOpen] = useState(false);
  const [forwardTo, setForwardTo] = useState('');
  const [, setForwarding] = useState(false);

  /* ---------- 批量删除确认 ---------- */
  const [deleteOpen, setDeleteOpen] = useState(false);

  /* ---------- 加载列表 ---------- */
  const starredIds = starred ? stars : null
  const fetchPage = useCallback(async (pageNum) => {
    if (starredIds) {
      const ids = starredIds.slice((pageNum - 1) * PAGE_SIZE, pageNum * PAGE_SIZE)
      const pagination = { page: pageNum, pageSize: PAGE_SIZE, total: starredIds.length }
      if (ids.length === 0) return { emails: [], pagination }
      const data = await fetchInboxEmails({
        page: 1, pageSize: ids.length, filter, accountId, keyword, ids,
      })
      return { emails: data.emails || [], pagination }
    }
    return fetchInboxEmails({ page: pageNum, pageSize: PAGE_SIZE, filter, accountId, keyword })
  }, [starredIds, filter, accountId, keyword])

  const loadFirstPage = useCallback(async () => {
    const version = ++listRequest.current
    loadedPages.current = 0
    hasMoreRef.current = false
    loadingMoreRef.current = false
    setLoading(true)
    setLoadingMore(false)
    setLoadMoreError(false)
    setHasMore(false)
    setError(false)
    try {
      const data = await fetchPage(1)
      if (version !== listRequest.current) return
      const total = data.pagination?.total || 0
      const more = data.emails.length > 0 && data.emails.length < total
      loadedPages.current = 1
      hasMoreRef.current = more
      setEmails(data.emails)
      setPagination(data.pagination || { page: 1, pageSize: PAGE_SIZE, total: data.emails.length })
      setHasMore(more)
    } catch (err) {
      if (version !== listRequest.current) return
      setError(true)
      toast.error(err.message || '加载邮件失败')
    } finally {
      if (version === listRequest.current) setLoading(false)
    }
  }, [fetchPage, toast])

  const refreshLoadedPages = useCallback(async () => {
    const pageCount = Math.max(1, loadedPages.current)
    const version = ++listRequest.current
    setLoadMoreError(false)
    try {
      const results = await Promise.all(
        Array.from({ length: pageCount }, (_, index) => fetchPage(index + 1))
      )
      if (version !== listRequest.current) return
      const merged = []
      const seen = new Set()
      results.forEach((result) => {
        ;(result.emails || []).forEach((mail) => {
          if (!seen.has(mail.id)) {
            seen.add(mail.id)
            merged.push(mail)
          }
        })
      })
      const last = results[results.length - 1]
      const nextPagination = last?.pagination || { page: pageCount, pageSize: PAGE_SIZE, total: merged.length }
      const total = nextPagination.total || 0
      const more = merged.length < total && (last?.emails?.length || 0) > 0
      loadedPages.current = pageCount
      hasMoreRef.current = more
      setEmails(merged)
      setPagination(nextPagination)
      setHasMore(more)
      setSelected(prev => new Set(merged.filter(mail => prev.has(mail.id)).map(mail => mail.id)))
    } catch (err) {
      if (version !== listRequest.current) return
      toast.error(err.message || '刷新邮件失败')
    }
  }, [fetchPage, toast])

  const loadMore = useCallback(async () => {
    if (loading || loadingMoreRef.current || !hasMoreRef.current) return
    const version = listRequest.current
    const nextPage = loadedPages.current + 1
    loadingMoreRef.current = true
    setLoadingMore(true)
    setLoadMoreError(false)
    try {
      const data = await fetchPage(nextPage)
      if (version !== listRequest.current) return
      if (!data.emails || data.emails.length === 0) {
        hasMoreRef.current = false
        setHasMore(false)
        return
      }
      loadedPages.current = nextPage
      setEmails((prev) => {
        const seen = new Set(prev.map(mail => mail.id))
        const appended = data.emails.filter(mail => !seen.has(mail.id))
        return prev.concat(appended)
      })
      const nextPagination = data.pagination || { page: nextPage, pageSize: PAGE_SIZE, total: 0 }
      setPagination(nextPagination)
      const total = nextPagination.total || 0
      const more = nextPage * PAGE_SIZE < total && data.emails.length > 0
      hasMoreRef.current = more
      setHasMore(more)
    } catch (err) {
      if (version !== listRequest.current) return
      setLoadMoreError(true)
      toast.error(err.message || '加载更多邮件失败')
    } finally {
      if (version === listRequest.current) {
        loadingMoreRef.current = false
        setLoadingMore(false)
      }
    }
  }, [fetchPage, loading, toast])

  useEffect(() => {
    const queryChanged = lastQueryKey.current !== queryKey
    lastQueryKey.current = queryKey
    if (queryChanged) {
      setSelected(new Set())
      if (listRef.current) listRef.current.scrollTop = 0
      loadFirstPage()
    } else if (loadedPages.current === 0) {
      loadFirstPage()
    } else {
      refreshLoadedPages()
    }
    const request = listRequest
    return () => { request.current++ }
  }, [queryKey, revision, loadFirstPage, refreshLoadedPages])

  /* ---------- 滚动到底部自动加载下一页 ---------- */
  useEffect(() => {
    if (!hasMore || loading || loadingMore || hasError || emails.length === 0) return
    const root = listRef.current
    const target = sentinelRef.current
    if (!root || !target) return
    const observer = new IntersectionObserver((entries) => {
      if (entries.some(entry => entry.isIntersecting)) loadMore()
    }, { root, rootMargin: '240px 0px' })
    observer.observe(target)
    return () => observer.disconnect()
  }, [hasMore, loading, loadingMore, hasError, emails.length, loadMore])

  /* ---------- 加载账号列表 ---------- */
  useEffect(() => {
    fetchSmtpConfigs()
      .then((configs) => setAccounts(configs.filter((c) => c.imap_host)))
      .catch(() => {});
  }, []);

  /* ---------- 选中操作 ---------- */
  const toggleSelect = (id) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const toggleSelectAll = () => {
    setSelected((prev) => {
      if (prev.size === emails.length) return new Set();
      return new Set(emails.map((e) => e.id));
    });
  };

  const allSelected = emails.length > 0 && selected.size === emails.length;
  const someSelected = selected.size > 0;

  /* ---------- 打开邮件（未读先乐观更新列表，避免等待 IMAP 同步） ---------- */
  function openEmail(mail) {
    if (!mail.is_read) {
      setEmails(prev => prev.map(m => m.id === mail.id ? { ...m, is_read: 1 } : m))
    }
    change('id', mail.id)
  }

  /* ---------- 邮件详情 ---------- */
  useEffect(() => {
    const version = ++detailRequest.current
    if (!detailOpen) return
    fetchInboxEmail(detailId).then(full => {
      if (version !== detailRequest.current) return
      setDetailEmail(full)
      if (!full.is_read) {
        // 先乐观更新列表未读徽标，IMAP 同步完成后再以服务器状态为准
        setEmails(prev => prev.map(m => m.id === full.id ? { ...m, is_read: 1 } : m))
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
      toast.error(err.message)
    })
    const request = detailRequest
    return () => { request.current++ }
  }, [detailId, detailOpen, toast, refreshMail])

  async function toggleRead() {
    try {
      await markEmailRead(detailEmail.id, !detailEmail.is_read)
      change('id', null)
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

  /* ---------- 批量标记 ---------- */
  const handleBatchRead = async (isRead) => {
    const ids = Array.from(selected);
    if (ids.length === 0) return;
    try {
      await batchMarkRead(ids, isRead);
      toast.success(`已${isRead ? '标记已读' : '标记未读'} ${ids.length} 封邮件`);
      setSelected(new Set());
      if (ids.includes(detailId)) setDetailEmail(prev => prev && ({...prev, is_read: Number(isRead)}))
      refreshMail();
    } catch (err) {
      toast.error(err.message || '操作失败');
    }
  };

  /* ---------- 批量删除 ---------- */
  const handleBatchDelete = async () => {
    const ids = Array.from(selected);
    if (ids.length === 0) return;
    try {
      await deleteInboxEmails(ids);
      toast.success(`已删除 ${ids.length} 封邮件`);
      setDeleteOpen(false);
      setStars(prev => prev.filter(id => !ids.includes(id)))
      if (ids.includes(detailId)) change('id', null)
      setSelected(new Set());
      refreshMail();
    } catch (err) {
      toast.error(err.message || '删除失败');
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

  /* ---------- 回复 / 回复全部 ---------- */
  /* ---------- 手动转发 ---------- */
  const openForwardModal = () => {
    setForwardTo('');
    setForwardModalOpen(true);
  };

  const handleForward = async () => {
    if (!detailEmail) return;
    if (!forwardTo.trim()) {
      toast.error('请输入转发邮箱');
      return;
    }
    setForwarding(true);
    try {
      await forwardEmail(detailEmail.id, forwardTo.trim());
      toast.success('邮件已转发');
      setForwardModalOpen(false);
    } catch (err) {
      toast.error(err.message || '转发失败');
    } finally {
      setForwarding(false);
    }
  };

  const reply = detailEmail && buildReplyDraft(detailEmail, false)
  return (
    <div className={'mailbox live-mail ' + (detailOpen ? 'reading ' : '') + (split ? 'split' : '')}>
      <section className={`mail-list ${styles.mailList}`} id="inbox-list" ref={listRef}>
        <header>
          <h2>{starred ? '星标邮件' : '收件箱'}</h2>
          <small>{pagination.total}</small><div className="push"/>
          {!starred && <>
            <button className="filter" aria-pressed={filter === 'unread'}
              onClick={() => change('filter', filter === 'all' ? 'unread' : '', true)}>未读</button>
            <button className="icon" aria-label="同步邮件" data-disabled-reason="正在同步，请稍候" disabled={syncing} onClick={handleSync}><RefreshCw/></button>
          </>}
          <button className="icon layout-button" aria-label={split ? '切换为单栏' : '切换为分栏'}
            onClick={() => { localStorage.setItem('pilot-layout', split ? 'list' : 'split'); layout(!split) }}>
            {split ? <List/> : <PanelRight/>}
          </button>
        </header>
        <div className="list-filters">
          <input type="checkbox" aria-label="全选已加载邮件" checked={allSelected} onChange={toggleSelectAll}/>
          {starred ? <small>星标仅在此浏览器保存</small> : <>
            <select aria-label="筛选账号" value={accountId} onChange={e => change('account', e.target.value, true)}>
              <option value="">全部账号</option>{accounts.map(a => <option key={a.id} value={a.id}>{a.name}</option>)}
            </select>
            <button className="icon push" data-tip-detail="设置收到新邮件时的转发规则。" aria-label="自动转发" onClick={openForward}><Forward/></button>
            <button className="icon" aria-label="同步设置" onClick={openSettings}><Settings/></button>
          </>}
        </div>
        {keyword && <button className="query-chip" onClick={() => change('q', null, true)}>搜索「{keyword}」 ×</button>}
      {someSelected && (
        <div className={styles.batchBar}>
          <label className={styles.selectAllLabel}>
            <input
              type="checkbox"
              checked={allSelected}
              onChange={toggleSelectAll}
            />
            已选 {selected.size} 项
          </label>
          <div className={styles.batchActions}>
            <Button variant="outline" size="sm" icon="check" onClick={() => handleBatchRead(true)}>
              标记已读
            </Button>
            <Button variant="outline" size="sm" icon="mail" onClick={() => handleBatchRead(false)}>
              标记未读
            </Button>
            <Button variant="danger" size="sm" icon="trash" onClick={() => setDeleteOpen(true)}>
              删除
            </Button>
          </div>
        </div>
      )}


        {loading ? <div className="empty"><Spinner/></div> : hasError ?
          <div className="empty"><button className="link" onClick={loadFirstPage}>加载失败，重新加载</button></div> :
          emails.length === 0 ? <EmptyState icon="inbox" title={starred ? '暂无星标邮件' : keyword ? '未找到匹配的邮件' : filter === 'unread' ? '没有未读邮件' : '收件箱为空'}
            action={!starred && !keyword && filter === 'all' && <Button onClick={handleSync} loading={syncing}>同步邮件</Button>}/> : <>
          <div className="rows">{emails.map(mail => <MailRow key={mail.id} mail={mail}
            selected={detailId === mail.id} open={() => openEmail(mail)}
            checked={selected.has(mail.id)} onCheck={() => toggleSelect(mail.id)}/>)}</div>
          <div className={styles.listFooter} ref={sentinelRef}>
            {loadingMore ? <><Spinner size="sm"/>加载中…</> :
              loadMoreError ? <button className="link" onClick={() => { setLoadMoreError(false); loadMore() }}>加载失败，点击重试</button> :
              hasMore ? <span>继续向下滚动加载更多</span> :
              <span>已加载全部 {pagination.total} 封邮件</span>}
          </div>
        </>}
      </section>
      {split && <ListDivider listRef={listRef}/>}
      {detailOpen ? <article className={styles.reader} key={detailId} aria-label="阅读邮件">
        <div className={styles.tools} role="group" aria-label="邮件操作">
          <button className="icon" aria-label="返回列表" onClick={() => change('id', null)}><ChevronLeft/></button>
          {detailEmail && <>
            <span className={styles.rule}/>
            <StarButton id={detailId}/>
            <button className="icon" aria-label={detailEmail.is_read ? '标为未读' : '标为已读'} onClick={toggleRead}>
              {detailEmail.is_read ? <Mail/> : <MailOpen/>}</button>
            <button className="icon" data-tip-detail="将这封邮件关联到工作台的待办列表。" aria-label="加入待办" onClick={() => {
              setTasks(prev => [{ id: Date.now(), name: detailEmail.subject || '回复邮件', mail: detailId }, ...prev.filter(t => t.mail !== detailId)])
              toast.success('已加入工作台待办')
            }}><CirclePlus/></button>
            <span className="push"/>
            <button className="icon" aria-label="回复" onClick={() => compose(reply)}><Reply/></button>
            <button className="icon" aria-label="回复全部" onClick={() => compose(buildReplyDraft(detailEmail, true))}><ReplyAll/></button>
            <button className="icon" aria-label="转发" onClick={openForwardModal}><Forward/></button>
            <span className={styles.rule}/>
            <button className={styles.summary} aria-label="AI 摘要" data-tip-detail="提取这封邮件的要点和待办事项。"
              onClick={() => ask('请读取收件箱邮件 ID ' + detailId + ' 并概括主要内容、截止时间与待办。只做分析。')}>
              <Sparkles size={16}/><span>AI 摘要</span>
            </button>
          </>}
        </div>
        {detailLoading ? <div className={styles.detailLoading}><Spinner/></div> : detailEmail ? <>
          <EmailDetail email={detailEmail}/>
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
        open={forwardModalOpen}
        onClose={() => setForwardModalOpen(false)}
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

      {/* ============ 批量删除确认 ============ */}
      <ConfirmDialog
        open={deleteOpen}
        onClose={() => setDeleteOpen(false)}
        onConfirm={handleBatchDelete}
        title="删除邮件"
        message={`确定要删除选中的 ${selected.size} 封邮件吗？邮件将从服务器和本地同时删除。`}
        confirmText="删除"
        tone="danger"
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

function EmailDetail({ email }) {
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
