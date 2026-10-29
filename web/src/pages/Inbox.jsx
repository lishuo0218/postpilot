/**
 * 收件箱页面
 *
 * 功能：
 * - 邮件列表（分页 + 筛选：全部/未读 + 账号 + 搜索）
 * - 邮件详情（Drawer 抽屉，iframe 渲染 HTML）
 * - 批量操作（选中 + 标记已读/未读 + 删除）
 * - 手动同步按钮
 * - 同步设置（Drawer：IDLE 实时推送开关、同步范围）
 * - 自动转发（Drawer：启用、目标邮箱、手动转发）
 */

import { useState, useEffect, useCallback, useMemo } from 'react';
import { useNavigate } from 'react-router-dom';
import { PageHeader } from '../components/PageHeader';
import { Button } from '../components/Button';
import { Icon } from '../components/Icon';
import { Spinner } from '../components/Spinner';
import { EmptyState } from '../components/EmptyState';
import { SearchInput } from '../components/SearchInput';
import { Badge } from '../components/Badge';
import { Pagination } from '../components/Pagination';
import { Drawer } from '../components/Drawer';
import { HtmlPreview } from '../components/HtmlPreview';
import { ConfirmDialog } from '../components/ConfirmDialog';
import { FormField, Input } from '../components/FormField';
import { Select } from '../components/Select';
import { useToast } from '../components/Toast';
import {
  fetchInboxEmails,
  fetchInboxEmail,
  downloadInboxAttachment,
  markEmailRead,
  batchMarkRead,
  deleteInboxEmails,
  syncInbox,
  fetchUnreadCount,
  fetchInboxSettings,
  saveInboxSettings,
  fetchForwardSettings,
  saveForwardSettings,
  forwardEmail,
} from '../lib/inboxApi';
import { fetchSmtpConfigs } from '../lib/smtpApi';
import { subscribe } from '../lib/wsClient';
import styles from './Inbox.module.css';

const PAGE_SIZE = 20;

export default function InboxPage() {
  const toast = useToast();
  const navigate = useNavigate();

  /* ---------- 列表数据 ---------- */
  const [emails, setEmails] = useState([]);
  const [pagination, setPagination] = useState({ page: 1, pageSize: PAGE_SIZE, total: 0 });
  const [loading, setLoading] = useState(true);
  const [unreadCount, setUnreadCount] = useState(0);

  /* ---------- 筛选 ---------- */
  const [filter, setFilter] = useState('all'); // 'all' | 'unread'
  const [accountId, setAccountId] = useState('');
  const [keyword, setKeyword] = useState('');
  const [page, setPage] = useState(1);

  /* ---------- SMTP 账号（筛选用） ---------- */
  const [accounts, setAccounts] = useState([]);

  /* ---------- 选中 ---------- */
  const [selected, setSelected] = useState(new Set());

  /* ---------- 邮件详情 ---------- */
  const [detailOpen, setDetailOpen] = useState(false);
  const [detailEmail, setDetailEmail] = useState(null);
  const [detailLoading, setDetailLoading] = useState(false);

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
  const [forwarding, setForwarding] = useState(false);

  /* ---------- 批量删除确认 ---------- */
  const [deleteOpen, setDeleteOpen] = useState(false);

  /* ---------- 加载列表 ---------- */
  const loadEmails = useCallback(async () => {
    setLoading(true);
    try {
      const data = await fetchInboxEmails({
        page,
        pageSize: PAGE_SIZE,
        filter,
        accountId: accountId || undefined,
        keyword: keyword || undefined,
      });
      setEmails(data.emails);
      setPagination(data.pagination);
    } catch (err) {
      toast.error(err.message || '加载邮件失败');
    } finally {
      setLoading(false);
    }
  }, [page, filter, accountId, keyword, toast]);

  const loadUnreadCount = useCallback(async () => {
    try {
      const count = await fetchUnreadCount();
      setUnreadCount(count);
    } catch (err) {
      // 静默
    }
  }, []);

  useEffect(() => {
    loadEmails();
  }, [loadEmails]);

  useEffect(() => {
    loadUnreadCount();
  }, [loadUnreadCount]);

  /* ---------- 实时推送：IMAP IDLE 收到新邮件时刷新列表与未读数 ---------- */
  useEffect(() => {
    const unsubscribe = subscribe('new_email', (data) => {
      const account = (data && (data.accountName || data.accountEmail)) || '';
      const count = (data && data.newCount) || 0;
      toast.info(count > 0 ? `收到 ${count} 封新邮件${account ? '（' + account + '）' : ''}` : '收到新邮件');
      loadEmails();
      loadUnreadCount();
    });
    return unsubscribe;
  }, [loadEmails, loadUnreadCount, toast]);

  /* ---------- 加载账号列表 ---------- */
  useEffect(() => {
    fetchSmtpConfigs()
      .then((configs) => setAccounts(configs.filter((c) => c.imap_host)))
      .catch(() => {});
  }, []);

  /* ---------- 筛选变更时重置页码 ---------- */
  useEffect(() => {
    setPage(1);
    setSelected(new Set());
  }, [filter, accountId, keyword]);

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

  /* ---------- 邮件详情 ---------- */
  const openDetail = async (email) => {
    setDetailOpen(true);
    setDetailEmail(email);
    setDetailLoading(true);
    try {
      const full = await fetchInboxEmail(email.id);
      setDetailEmail(full);
      // 自动标记已读
      if (email.is_read === 0) {
        try {
          await markEmailRead(email.id, true);
          loadUnreadCount();
          // 更新列表中的已读状态
          setEmails((prev) =>
            prev.map((e) => (e.id === email.id ? { ...e, is_read: 1 } : e))
          );
        } catch (err) {
          // 标记已读失败不阻塞查看
        }
      }
    } catch (err) {
      toast.error(err.message || '加载邮件详情失败');
    } finally {
      setDetailLoading(false);
    }
  };

  /* ---------- 手动同步 ---------- */
  const handleSync = async () => {
    setSyncing(true);
    try {
      await syncInbox();
      toast.success('同步完成');
      loadEmails();
      loadUnreadCount();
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
      loadEmails();
      loadUnreadCount();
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
      setSelected(new Set());
      loadEmails();
      loadUnreadCount();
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
  const replyToEmail = useCallback((replyAll) => {
    if (!detailEmail) return;
    const data = buildReplyDraft(detailEmail, replyAll);
    try {
      sessionStorage.setItem('replyDraft', JSON.stringify(data));
    } catch (e) {
      // 忽略存储失败
    }
    setDetailOpen(false);
    navigate('/compose');
  }, [detailEmail, navigate]);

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

  /* ---------- 渲染 ---------- */
  return (
    <div className={styles.page}>
      <PageHeader
        title="收件箱"
        description={
          unreadCount > 0 ? `${unreadCount} 封未读邮件` : '查看收到的邮件'
        }
        actions={
          <div className={styles.headerActions}>
            <Button
              variant="ghost"
              size="sm"
              icon="settings"
              onClick={openSettings}
            >
              同步设置
            </Button>
            <Button
              variant="ghost"
              size="sm"
              icon="external"
              onClick={openForward}
            >
              自动转发
            </Button>
            <Button
              variant="primary"
              size="sm"
              icon="refresh"
              onClick={handleSync}
              loading={syncing}
            >
              同步邮件
            </Button>
          </div>
        }
      />

      {/* ============ 筛选栏 ============ */}
      <div className={styles.toolbar}>
        <div className={styles.filterGroup}>
          <button
            className={`${styles.filterBtn} ${filter === 'all' ? styles.filterActive : ''}`}
            onClick={() => setFilter('all')}
          >
            全部
          </button>
          <button
            className={`${styles.filterBtn} ${filter === 'unread' ? styles.filterActive : ''}`}
            onClick={() => setFilter('unread')}
          >
            未读
            {unreadCount > 0 && <Badge variant="danger" size="xs">{unreadCount}</Badge>}
          </button>
        </div>

        <div className={styles.filterRight}>
          {accounts.length > 0 && (
            <div className={styles.accountSelectWrap}>
              <Select
                options={[
                  { value: '', label: '全部账号' },
                  ...accounts.map((a) => ({ value: a.id, label: a.name })),
                ]}
                value={accountId}
                onChange={setAccountId}
                searchable={true}
                searchPlaceholder="搜索账号..."
                ariaLabel="筛选账号"
                size="sm"
              />
            </div>
          )}
          <div className={styles.searchWrap}>
            <SearchInput
              value={keyword}
              onChange={setKeyword}
              placeholder="搜索主题、发件人..."
            />
          </div>
        </div>
      </div>

      {/* ============ 批量操作栏 ============ */}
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

      {/* ============ 邮件列表 ============ */}
      {loading ? (
        <div className={styles.loadingState}><Spinner /></div>
      ) : emails.length === 0 ? (
        <EmptyState
          icon="inbox"
          title={keyword ? '未找到匹配的邮件' : '收件箱为空'}
          description={keyword ? '尝试调整搜索条件' : '点击「同步邮件」拉取新邮件'}
          action={
            !keyword && (
              <Button variant="primary" size="sm" icon="refresh" onClick={handleSync} loading={syncing}>
                同步邮件
              </Button>
            )
          }
        />
      ) : (
        <>
          {!someSelected && (
            <label className={styles.selectAllRow}>
              <input
                type="checkbox"
                checked={allSelected}
                onChange={toggleSelectAll}
              />
              <span>全选当前页</span>
            </label>
          )}

          <div className={styles.mailList}>
            {emails.map((email) => (
              <MailItem
                key={email.id}
                email={email}
                selected={selected.has(email.id)}
                onSelect={() => toggleSelect(email.id)}
                onOpen={() => openDetail(email)}
              />
            ))}
          </div>

          <Pagination
            page={pagination.page}
            pageSize={pagination.pageSize}
            total={pagination.total}
            onChange={setPage}
          />
        </>
      )}

      {/* ============ 邮件详情抽屉 ============ */}
      <Drawer
        open={detailOpen}
        onClose={() => setDetailOpen(false)}
        title="邮件详情"
        size="lg"
        footer={
          detailEmail && (
            <>
              <Button variant="outline" size="sm" icon="reply" onClick={() => replyToEmail(false)}>
                回复
              </Button>
              <Button variant="outline" size="sm" icon="replyAll" onClick={() => replyToEmail(true)}>
                回复全部
              </Button>
              <Button variant="ghost" size="sm" icon="external" onClick={openForwardModal}>
                转发
              </Button>
            </>
          )
        }
      >
        {detailLoading ? (
          <div className={styles.detailLoading}><Spinner /></div>
        ) : detailEmail ? (
          <EmailDetail email={detailEmail} />
        ) : null}
      </Drawer>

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

/* ---------- 邮件列表项 ---------- */

function MailItem({ email, selected, onSelect, onOpen }) {
  const isUnread = email.is_read === 0;

  return (
    <div
      className={`${styles.mailItem} ${isUnread ? styles.mailUnread : ''} ${selected ? styles.mailSelected : ''}`}
      onClick={onOpen}
      role="button"
      tabIndex={0}
    >
      <input
        type="checkbox"
        checked={selected}
        onChange={(e) => {
          e.stopPropagation();
          onSelect();
        }}
        onClick={(e) => e.stopPropagation()}
        className={styles.mailCheckbox}
      />

      <div className={styles.mailAvatar}>
        {(email.from_name || email.from_email || '?').charAt(0).toUpperCase()}
      </div>

      <div className={styles.mailContent}>
        <div className={styles.mailTopRow}>
          <span className={styles.mailFrom}>
            {email.from_name || email.from_email}
          </span>
          {email.hasAttachments && (
            <Icon name="attach" size={12} className={styles.mailAttachIcon} />
          )}
          <span className={styles.mailDate}>
            {formatMailDate(email.received_at)}
          </span>
        </div>
        <div className={styles.mailSubject}>
          {isUnread && <span className={styles.unreadDot} />}
          {email.subject || '(无主题)'}
        </div>
        <div className={styles.mailPreview}>
          {email.account_name && (
            <Badge variant="neutral" size="xs">{email.account_name}</Badge>
          )}
        </div>
      </div>
    </div>
  );
}

/* ---------- 邮件详情 ---------- */

function EmailDetail({ email }) {
  const toast = useToast();
  const [downloadingIndex, setDownloadingIndex] = useState(-1);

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

  return (
    <div className={styles.detail}>
      <h2 className={styles.detailSubject}>{email.subject || '(无主题)'}</h2>

      <div className={styles.detailMeta}>
        <div className={styles.detailSender}>
          <div className={styles.detailAvatar}>
            {(email.from_name || email.from_email || '?').charAt(0).toUpperCase()}
          </div>
          <div>
            <div className={styles.detailFromName}>
              {email.from_name || email.from_email}
            </div>
            <div className={styles.detailFromEmail}>
              {email.from_email}
            </div>
          </div>
        </div>
        <div className={styles.detailMetaRight}>
          {email.account_name && (
            <Badge variant="neutral" size="xs">{email.account_name}</Badge>
          )}
          <span className={styles.detailDate}>
            {new Date(email.received_at).toLocaleString('zh-CN')}
          </span>
        </div>
      </div>

      {email.to_email && (
        <div className={styles.detailRecipients}>
          <span className={styles.detailLabel}>收件人：</span>
          <span>{email.to_email}</span>
          {email.cc_email && (
            <>
              <span className={styles.detailLabel}>抄送：</span>
              <span>{email.cc_email}</span>
            </>
          )}
        </div>
      )}

      {Array.isArray(email.attachments) && email.attachments.length > 0 && (
        <div className={styles.detailAttachments}>
          <div className={styles.detailLabel}>
            <Icon name="attach" size={13} /> 附件 ({email.attachments.length})
          </div>
          <div className={styles.attachmentList}>
            {email.attachments.map((att, i) => {
              const name = att.filename || att.name || 'attachment';
              return (
                <div
                  key={i}
                  className={`${styles.attachmentItem} ${downloadingIndex === i ? styles.attachmentDownloading : ''}`}
                  onClick={() => handleDownloadAttachment(i, name)}
                  role="button"
                  tabIndex={0}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      handleDownloadAttachment(i, name);
                    }
                  }}
                  title={`下载 ${name}`}
                >
                  <Icon name="download" size={14} />
                  <span className={styles.attachmentName}>{name}</span>
                  {att.size && (
                    <span className={styles.attachmentSize}>
                      {formatFileSize(att.size)}
                    </span>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}

      <div className={styles.detailBody}>
        {email.body_html ? (
          <HtmlPreview
            html={email.body_html}
            minHeight={400}
            title="邮件正文"
          />
        ) : (
          <pre className={styles.detailText}>{email.body_text || '(无内容)'}</pre>
        )}
      </div>
    </div>
  );
}

/* ---------- 工具函数 ---------- */

/**
 * 构造回复草稿数据，供写邮件页预填
 * @param {Object} email 原邮件详情
 * @param {boolean} replyAll 是否回复全部
 * @returns {Object} { to, cc, subject, body, smtpConfigId }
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
  const body = buildQuoteBlock(email);

  return {
    to,
    cc,
    subject,
    body,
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
  const origBody = email.body_html || email.body_text || '';

  return `<blockquote style="margin:16px 0 0;padding:8px 16px;border-left:3px solid #ddd;color:#666;">
<p style="margin:0 0 8px;font-size:13px;">${date ? `在 ${date}，` : ''}${sender} 写道：</p>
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

function formatMailDate(dateStr) {
  if (!dateStr) return '';
  const d = new Date(dateStr);
  const now = new Date();
  const diff = now - d;
  if (diff < 60000) return '刚刚';
  if (diff < 3600000) return Math.floor(diff / 60000) + '分钟前';
  if (diff < 86400000) return Math.floor(diff / 3600000) + '小时前';
  if (diff < 604800000) return Math.floor(diff / 86400000) + '天前';
  return d.toLocaleDateString('zh-CN', { month: 'short', day: 'numeric' });
}

function formatFileSize(bytes) {
  if (!bytes) return '';
  if (bytes < 1024) return bytes + ' B';
  if (bytes < 1048576) return (bytes / 1024).toFixed(1) + ' KB';
  return (bytes / 1048576).toFixed(1) + ' MB';
}
