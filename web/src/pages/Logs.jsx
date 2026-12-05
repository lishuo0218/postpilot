/**
 * 发送日志页面
 *
 * 功能：
 * - 卡片列表展示发送批次（按 batch_id 分组）
 * - 筛选：全部 / 普通发送 / 自动转发
 * - 分页 + 批量删除
 * - 详情抽屉：完整主题、收件人追踪、邮件正文预览、附件列表
 */

import { useState, useEffect, useCallback, useRef } from 'react';
import { PageHeader } from '../components/PageHeader';
import { Button } from '../components/Button';
import { Icon } from '../components/Icon';
import { Spinner } from '../components/Spinner';
import { EmptyState } from '../components/EmptyState';
import { Badge } from '../components/Badge';
import { Pagination } from '../components/Pagination';
import { Drawer } from '../components/Drawer';
import { ConfirmDialog } from '../components/ConfirmDialog';
import { HtmlPreview } from '../components/HtmlPreview';
import { PreviewModal } from '../components/PreviewModal';
import { useToast } from '../components/Toast';
import {
  fetchEmailLogs,
  fetchTrackingDetail,
  fetchSingleTracking,
  fetchTrackingEvents,
  deleteEmailLogs,
} from '../lib/logsApi';
import styles from './Logs.module.css';

const PAGE_SIZE = 20;

export default function LogsPage() {
  const toast = useToast();

  /* ---------- 列表数据 ---------- */
  const [logs, setLogs] = useState([]);
  const [pagination, setPagination] = useState({ page: 1, pageSize: PAGE_SIZE, total: 0 });
  const [loading, setLoading] = useState(true);

  /* ---------- 筛选与分页 ---------- */
  const [filter, setFilter] = useState('all'); // 'all' | 'normal' | 'forward'
  const [page, setPage] = useState(1);

  /* ---------- 选中 ---------- */
  const [selected, setSelected] = useState(new Set());

  /* ---------- 详情 ---------- */
  const [detailOpen, setDetailOpen] = useState(false);
  const [detailLog, setDetailLog] = useState(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailRefreshKey, setDetailRefreshKey] = useState(0);
  // 请求序号，防止快速切换卡片时旧请求覆盖当前详情
  const detailReqIdRef = useRef(0);
  // 正文全屏预览（复用 PreviewModal 的渲染/源码/打印能力）
  const [previewOpen, setPreviewOpen] = useState(false);

  /* ---------- 删除确认 ---------- */
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState(null); // { batchIds: number[] }

  /* ---------- 加载列表 ---------- */
  const loadLogs = useCallback(async () => {
    setLoading(true);
    try {
      const data = await fetchEmailLogs({ page, pageSize: PAGE_SIZE, filter });
      setLogs(data.logs);
      setPagination(data.pagination);
    } catch (err) {
      toast.error(err.message || '加载发送日志失败');
    } finally {
      setLoading(false);
    }
  }, [page, filter, toast]);

  useEffect(() => {
    loadLogs();
  }, [loadLogs]);

  /* ---------- 筛选变更时重置页码与选中 ---------- */
  useEffect(() => {
    setPage(1);
    setSelected(new Set());
  }, [filter]);

  /* ---------- 选中操作 ---------- */
  const toggleSelect = (key) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const toggleSelectAll = () => {
    setSelected((prev) => {
      if (prev.size === logs.length) return new Set();
      return new Set(logs.map(logKey));
    });
  };

  const allSelected = logs.length > 0 && logs.every((log) => selected.has(logKey(log)));
  const someSelected = selected.size > 0;

  /* ---------- 打开与刷新详情 ---------- */
  const loadDetailTracking = useCallback(async (log, { silentError = true } = {}) => {
    if (!log) return;
    const reqId = ++detailReqIdRef.current;
    const targetKey = logKey(log);
    setDetailLoading(true);
    try {
      // 列表按 20 行分页，大收件人批次的头部统计可能只覆盖分页内的部分记录；
      // 追踪接口会返回整个批次的完整数据，用它重算统计值。
      // 无 batch_id 的旧记录（单条）走 tracking-single。
      let recipients = null;
      if (log.batchId) {
        const data = await fetchTrackingDetail(log.batchId);
        recipients = data.recipients || null;
      } else if (log.recipients && log.recipients[0] && log.recipients[0].id) {
        const data = await fetchSingleTracking(log.recipients[0].id);
        recipients = data.recipients || null;
      }

      if (reqId !== detailReqIdRef.current) return;

      if (recipients && recipients.length > 0) {
        const readCount = recipients.filter((r) => isRecipientTrackable(r) && r.is_read === 1).length;
        const trackableCount = recipients.filter((r) => isRecipientTrackable(r)).length;
        const patch = {
          recipients,
          readCount,
          trackableCount,
          totalRecipients: recipients.length,
        };
        setDetailLog((prev) => (prev && logKey(prev) === targetKey ? { ...prev, ...patch } : prev));
        setLogs((prevLogs) =>
          prevLogs.map((item) => (logKey(item) === targetKey ? { ...item, ...patch } : item))
        );
        setDetailRefreshKey((k) => k + 1);
      }
    } catch (err) {
      if (reqId === detailReqIdRef.current && !silentError) {
        toast.error(err.message || '刷新追踪状态失败');
      }
    } finally {
      if (reqId === detailReqIdRef.current) {
        setDetailLoading(false);
      }
    }
  }, [toast]);

  const openDetail = (log) => {
    setDetailOpen(true);
    setDetailLog(log);
    loadDetailTracking(log, { silentError: true });
  };

  const refreshDetail = () => {
    if (!detailLog || detailLoading) return;
    loadDetailTracking(detailLog, { silentError: false });
  };

  /* ---------- 删除入口 ---------- */
  // batch 用 UUID、无 batch_id 的旧记录用行 id：
  // 绝不能把 UUID 塞进行 id（MySQL 会把 '5b9b-...' 转成 5，删掉无关记录）。
  const buildDeleteTarget = (groups) => {
    const batchIds = [];
    const ids = [];
    groups.forEach((log) => {
      if (!log) return;
      if (log.batchId) {
        batchIds.push(log.batchId);
        return;
      }
      const rowId = log.recipients && log.recipients[0] && log.recipients[0].id;
      if (rowId) ids.push(rowId);
    });
    return { batchIds, ids, count: groups.length };
  };

  const openBatchDelete = () => {
    const groups = logs.filter((log) => selected.has(logKey(log)));
    setDeleteTarget(buildDeleteTarget(groups));
    setDeleteOpen(true);
  };

  const openSingleDelete = (log) => {
    setDetailOpen(false);
    setPreviewOpen(false);
    setDeleteTarget(buildDeleteTarget([log]));
    setDeleteOpen(true);
  };

  const handleDelete = async () => {
    if (!deleteTarget) return;
    const count = deleteTarget.count;
    try {
      const result = await deleteEmailLogs({
        ids: deleteTarget.ids,
        batchIds: deleteTarget.batchIds,
      });
      toast.success(`已删除 ${result?.deletedCount ?? count} 条发送记录`);
      setDeleteOpen(false);
      setSelected(new Set());
      setDetailLog(null);
      // 当前页删空且非首页时回到上一页，否则重新加载
      if (logs.length === count && page > 1) {
        setPage(page - 1);
      } else {
        loadLogs();
      }
    } catch (err) {
      toast.error(err.message || '删除失败');
    }
  };

  /* ---------- 渲染 ---------- */
  return (
    <div className={styles.page}>
      <PageHeader
        title="发送日志"
        description="查看邮件发送历史与阅读追踪"
        actions={
          <Button
            variant="outline"
            size="sm"
            icon="refresh"
            onClick={loadLogs}
            loading={loading}
          >
            刷新
          </Button>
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
            className={`${styles.filterBtn} ${filter === 'normal' ? styles.filterActive : ''}`}
            onClick={() => setFilter('normal')}
          >
            普通发送
          </button>
          <button
            className={`${styles.filterBtn} ${filter === 'forward' ? styles.filterActive : ''}`}
            onClick={() => setFilter('forward')}
          >
            自动转发
          </button>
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
            <Button variant="danger" size="sm" icon="trash" onClick={openBatchDelete}>
              删除
            </Button>
          </div>
        </div>
      )}

      {/* ============ 列表 ============ */}
      {loading ? (
        <div className={styles.loadingState}><Spinner /></div>
      ) : logs.length === 0 ? (
        <EmptyState
          icon="send"
          title="暂无发送记录"
          description="发送邮件后，这里会显示发送历史和阅读追踪"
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

          <div className={styles.cardGrid}>
            {logs.map((log) => (
              <LogCard
                key={logKey(log)}
                log={log}
                selected={selected.has(logKey(log))}
                onSelect={() => toggleSelect(logKey(log))}
                onOpen={() => openDetail(log)}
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

      {/* ============ 详情抽屉 ============ */}
      <Drawer
        open={detailOpen}
        onClose={() => {
          detailReqIdRef.current += 1;
          setDetailOpen(false);
          setPreviewOpen(false);
        }}
        title="发送详情"
        size="xl"
        footer={
          detailLog && (
            <Button
              variant="danger"
              icon="trash"
              onClick={() => openSingleDelete(detailLog)}
            >
              删除记录
            </Button>
          )
        }
      >
        {detailLog ? (
          <LogDetail
            key={logKey(detailLog)}
            log={detailLog}
            loading={detailLoading}
            refreshKey={detailRefreshKey}
            onRefresh={refreshDetail}
            onExpand={() => setPreviewOpen(true)}
          />
        ) : (
          <div className={styles.detailLoading}><Spinner /></div>
        )}
      </Drawer>

      {/* 正文全屏预览 */}
      <PreviewModal
        open={previewOpen}
        onClose={() => setPreviewOpen(false)}
        mode="body"
        html={detailLog?.bodyHtml || ''}
        subject={detailLog?.subject || ''}
      />

      {/* ============ 删除确认 ============ */}
      <ConfirmDialog
        open={deleteOpen}
        onClose={() => setDeleteOpen(false)}
        onConfirm={handleDelete}
        title="删除发送记录"
        message={`确定要删除选中的 ${deleteTarget?.count || 0} 条发送记录吗？此操作不可撤销。`}
        confirmText="删除"
        tone="danger"
      />
    </div>
  );
}

/* ---------- 发送批次卡片 ---------- */

function LogCard({ log, selected, onSelect, onOpen }) {
  const status = log.status || 'pending';
  const statusVariant =
    status === 'success' ? 'success' : status === 'failed' ? 'danger' : 'warning';
  const statusText =
    status === 'success' ? '成功' : status === 'failed' ? '失败' : '发送中';
  const attachments = Array.isArray(log.attachments) ? log.attachments : [];

  return (
    <div
      className={`${styles.card} ${selected ? styles.cardSelected : ''}`}
      onClick={onOpen}
      role="button"
      tabIndex={0}
    >
      <div className={styles.cardHeader}>
        <input
          type="checkbox"
          checked={selected}
          onChange={(e) => {
            e.stopPropagation();
            onSelect();
          }}
          onClick={(e) => e.stopPropagation()}
          className={styles.cardCheckbox}
        />
        <div className={styles.cardIcon}>
          <Icon name={log.isForward ? 'external' : 'send'} size={18} />
        </div>
        <div className={styles.cardInfo}>
          <div className={styles.cardSubject}>{log.subject || '(无主题)'}</div>
          <div className={styles.cardFrom}>{log.fromEmail}</div>
        </div>
      </div>

      <div className={styles.cardBadges}>
        <Badge variant={statusVariant} size="xs" dot>{statusText}</Badge>
        {log.isForward && <Badge variant="info" size="xs">自动转发</Badge>}
        {attachments.length > 0 && (
          <Badge variant="neutral" size="xs">附件 {attachments.length}</Badge>
        )}
      </div>

      <div className={styles.cardMeta}>
        <span className={styles.metaItem}>
          <Icon name="user" size={12} />
          {log.totalRecipients ?? 0} 个收件人
        </span>
        <span className={styles.metaItem}>
          <Icon name="eye" size={12} />
          已读 {log.readCount ?? 0}/{log.trackableCount ?? 0}
        </span>
      </div>

      <div className={styles.cardFooter}>
        <span className={styles.cardDate}>
          <Icon name="clock" size={12} />
          {formatLogDate(log.sentAt || log.scheduledAt)}
        </span>
        <span className={styles.cardOpenHint}>
          查看详情 <Icon name="chevronRight" size={12} />
        </span>
      </div>
    </div>
  );
}

/* ---------- 详情内容 ---------- */

function LogDetail({ log, loading, refreshKey, onRefresh, onExpand }) {
  const status = log.status || 'pending';
  const statusVariant =
    status === 'success' ? 'success' : status === 'failed' ? 'danger' : 'warning';
  const statusText =
    status === 'success' ? '发送成功' : status === 'failed' ? '发送失败' : '发送中';
  const recipients = Array.isArray(log.recipients) ? log.recipients : [];
  const attachments = Array.isArray(log.attachments) ? log.attachments : [];
  const singleRecipient = recipients.length === 1 ? recipients[0] : null;
  const ccEmail = singleRecipient?.cc_email || log.ccEmail || '';
  const bccEmail = singleRecipient?.bcc_email || log.bccEmail || '';

  return (
    <div className={styles.detail}>
      <h2 className={styles.detailSubject}>{log.subject || '(无主题)'}</h2>

      <div className={styles.detailBadges}>
        <Badge variant={statusVariant} size="sm" dot>{statusText}</Badge>
        {log.isForward && <Badge variant="info" size="sm">自动转发</Badge>}
        {log.source && <Badge variant="neutral" size="sm">{sourceText(log.source)}</Badge>}
      </div>

      {log.errorMessage && (
        <div className={styles.detailError}>
          <Icon name="alertTriangle" size={14} />
          <span>{log.errorMessage}</span>
        </div>
      )}

      <div className={styles.detailMeta}>
        <div className={styles.metaRow}>
          <span className={styles.metaLabel}><Icon name="send" size={13} /> 发件人</span>
          <span className={styles.metaValue}>{log.fromEmail || '—'}</span>
        </div>
        <div className={styles.metaRow}>
          <span className={styles.metaLabel}>
            <Icon name="clock" size={13} /> {log.sentAt ? '发送时间' : '计划时间'}
          </span>
          <span className={styles.metaValue}>{formatLogDate(log.sentAt || log.scheduledAt)}</span>
        </div>
        {ccEmail && (
          <div className={styles.metaRow}>
            <span className={styles.metaLabel}><Icon name="mail" size={13} /> 抄送</span>
            <span className={styles.metaValue}>{ccEmail}</span>
          </div>
        )}
        {bccEmail && (
          <div className={styles.metaRow}>
            <span className={styles.metaLabel}><Icon name="mail" size={13} /> 密送</span>
            <span className={styles.metaValue}>{bccEmail}</span>
          </div>
        )}
        {log.folderName && (
          <div className={styles.metaRow}>
            <span className={styles.metaLabel}><Icon name="mail" size={13} /> 文件夹</span>
            <span className={styles.metaValue}>{log.folderName}</span>
          </div>
        )}
        <div className={styles.metaRow}>
          <span className={styles.metaLabel}><Icon name="user" size={13} /> 收件人</span>
          <span className={styles.metaValue}>{log.totalRecipients ?? 0} 人</span>
        </div>
        <div className={styles.metaRow}>
          <span className={styles.metaLabel}><Icon name="eye" size={13} /> 阅读</span>
          <span className={styles.metaValue}>
            {log.readCount ?? 0} 已读 / {log.trackableCount ?? 0} 可追踪
          </span>
        </div>
      </div>

      {/* 收件人追踪 */}
      <div className={styles.detailSection}>
        <div className={styles.sectionHead}>
          <div className={styles.sectionTitle}>
            <Icon name="user" size={14} />
            <span>收件人追踪</span>
            {loading && <Spinner size="sm" />}
          </div>
          <button
            type="button"
            className={styles.expandBtn}
            onClick={onRefresh}
            disabled={loading}
          >
            <Icon name="refresh" size={13} />
            <span>刷新</span>
          </button>
        </div>
        {recipients.length === 0 ? (
          <p className={styles.emptyHint}>无收件人数据</p>
        ) : (
          <div className={styles.recipientList}>
            {recipients.map((r) => (
              <RecipientRow
                key={r.id ?? r.to_email}
                recipient={r}
                refreshKey={refreshKey}
              />
            ))}
          </div>
        )}
      </div>

      {/* 附件 */}
      {attachments.length > 0 && (
        <div className={styles.detailSection}>
          <div className={styles.sectionTitle}>
            <Icon name="attach" size={14} />
            <span>附件 ({attachments.length})</span>
          </div>
          <div className={styles.attachmentList}>
            {attachments.map((att, i) => (
              <div key={i} className={styles.attachmentItem}>
                <Icon name="file" size={14} />
                <span className={styles.attachmentName}>{att.filename || att.name}</span>
                {att.size != null && (
                  <span className={styles.attachmentSize}>{formatFileSize(att.size)}</span>
                )}
              </div>
            ))}
          </div>
        </div>
      )}

      {/* 邮件正文 */}
      <div className={styles.detailSection}>
        <div className={styles.detailHead}>
          <span className={styles.sectionTitle}>
            <Icon name="mail" size={14} />
            <span>邮件正文</span>
          </span>
          {log.bodyHtml && (
            <button type="button" className={styles.expandBtn} onClick={onExpand}>
              <Icon name="external" size={13} />
              <span>全屏查看</span>
            </button>
          )}
        </div>
        <div className={styles.detailBody}>
          {log.bodyHtml ? (
            <HtmlPreview
              html={log.bodyHtml}
              minHeight={480}
              fitToWidth
              title="邮件正文"
              className={styles.detailPreview}
            />
          ) : (
            <pre className={styles.detailText}>{log.bodyText || '(无内容)'}</pre>
          )}
        </div>
      </div>
    </div>
  );
}

/* ---------- 收件人追踪行 ---------- */

function RecipientRow({ recipient, refreshKey }) {
  const trackable = isRecipientTrackable(recipient);
  const read = recipient.is_read === 1;
  const status = recipient.status || 'success';
  const hasFailed = status === 'failed';
  const canExpand = Boolean(recipient.id) && (trackable || (hasFailed && Boolean(recipient.error_message)));

  const [expanded, setExpanded] = useState(false);
  const [eventsState, setEventsState] = useState({
    loading: false,
    loaded: false,
    error: '',
    events: [],
    total: 0,
  });
  const reqIdRef = useRef(0);

  const loadEvents = useCallback(async () => {
    if (!recipient.id || !trackable) return;
    const reqId = ++reqIdRef.current;
    setEventsState((prev) => ({ ...prev, loading: true, error: '' }));
    try {
      const data = await fetchTrackingEvents(recipient.id);
      if (reqId !== reqIdRef.current) return;
      setEventsState({
        loading: false,
        loaded: true,
        error: '',
        events: Array.isArray(data.events) ? data.events : [],
        total: Number(data.total) || 0,
      });
    } catch (err) {
      if (reqId !== reqIdRef.current) return;
      setEventsState((prev) => ({
        ...prev,
        loading: false,
        error: err.message || '加载追踪明细失败',
      }));
    }
  }, [recipient.id, trackable]);

  useEffect(() => {
    if (expanded && trackable) {
      loadEvents();
    }
  }, [expanded, trackable, refreshKey, loadEvents]);

  const handleToggle = () => {
    if (!canExpand) return;
    setExpanded((prev) => !prev);
  };

  let statusBadge = null;
  if (status === 'failed') {
    statusBadge = <Badge variant="danger" size="xs" dot>发送失败</Badge>;
  } else if (status === 'pending') {
    statusBadge = <Badge variant="warning" size="xs" dot>待发送</Badge>;
  } else if (status === 'cancelled') {
    statusBadge = <Badge variant="neutral" size="xs">已取消</Badge>;
  } else if (!trackable) {
    statusBadge = <Badge variant="neutral" size="xs">不可追踪</Badge>;
  } else if (read) {
    statusBadge = <Badge variant="success" size="xs" dot>已读</Badge>;
  } else {
    statusBadge = <Badge variant="neutral" size="xs">未读</Badge>;
  }

  const showLastRead =
    recipient.last_read_at &&
    recipient.last_read_at !== recipient.first_read_at &&
    (recipient.read_count ?? 0) > 1;

  const headerContent = (
    <div className={styles.recipientInfo}>
      <Icon name="mail" size={13} />
      <span className={styles.recipientEmail} title={recipient.to_email}>
        {recipient.to_email}
      </span>
      {statusBadge}
      {canExpand && (
        <span className={`${styles.recipientChevron} ${expanded ? styles.recipientChevronOpen : ''}`}>
          <Icon name="chevronRight" size={14} />
        </span>
      )}
    </div>
  );

  return (
    <div className={`${styles.recipientRow} ${expanded ? styles.recipientRowExpanded : ''}`}>
      {canExpand ? (
        <button
          type="button"
          className={styles.recipientHeaderBtn}
          onClick={handleToggle}
          aria-expanded={expanded}
        >
          {headerContent}
          {trackable && read && (
            <div className={styles.recipientStats}>
              <span className={styles.recipientStat}>阅读 {recipient.read_count ?? 0} 次</span>
              {recipient.first_read_at && (
                <span className={styles.recipientStat}>首次 {formatLogDate(recipient.first_read_at)}</span>
              )}
              {showLastRead && (
                <span className={styles.recipientStat}>最近 {formatLogDate(recipient.last_read_at)}</span>
              )}
            </div>
          )}
        </button>
      ) : (
        <>
          {headerContent}
          {trackable && read && (
            <div className={styles.recipientStats}>
              <span className={styles.recipientStat}>阅读 {recipient.read_count ?? 0} 次</span>
              {recipient.first_read_at && (
                <span className={styles.recipientStat}>首次 {formatLogDate(recipient.first_read_at)}</span>
              )}
              {showLastRead && (
                <span className={styles.recipientStat}>最近 {formatLogDate(recipient.last_read_at)}</span>
              )}
            </div>
          )}
        </>
      )}

      {expanded && (
        <div className={styles.recipientDetail}>
          {hasFailed && recipient.error_message && (
            <div className={styles.recipientFailBox}>
              <Icon name="alertTriangle" size={13} />
              <span>失败原因：{recipient.error_message}</span>
            </div>
          )}

          {trackable && (
            eventsState.loading && !eventsState.loaded ? (
              <div className={styles.detailEventsLoading}>
                <Spinner size="sm" />
                <span>正在加载追踪明细...</span>
              </div>
            ) : eventsState.error ? (
              <div className={styles.detailEventsError}>
                <span>{eventsState.error}</span>
                <button type="button" className={styles.retryLink} onClick={loadEvents}>
                  重试
                </button>
              </div>
            ) : eventsState.events.length > 0 ? (
              <div className={styles.timelineWrap}>
                <div className={styles.timelineSummary}>
                  <span>
                    {eventsState.total > eventsState.events.length
                      ? `展示最近 ${eventsState.events.length} 条记录（共 ${eventsState.total} 条）`
                      : `共 ${eventsState.events.length} 条阅读记录`}
                  </span>
                  {eventsState.loading && <Spinner size="sm" />}
                </div>
                <div className={styles.timeline}>
                  {eventsState.events.map((ev, idx) => {
                    const seq = (eventsState.total || eventsState.events.length) - idx;
                    const clientLabel = [ev.client_name || '未知客户端', ev.os_name]
                      .filter(Boolean)
                      .join(' · ');
                    const locLabel = formatEventLocation(ev.location, ev.ip_address);

                    return (
                      <div key={ev.id} className={styles.timelineItem}>
                        <span className={styles.timelineDot} />
                        <div className={styles.timelineBody}>
                          <div className={styles.timelineTop}>
                            <span className={styles.timelineSeq}>#{seq}</span>
                            <span className={styles.timelineTime}>{formatEventDate(ev.read_at)}</span>
                            {ev.is_proxy === 1 && (
                              <Badge variant="info" size="xs">
                                {ev.proxy_name || '隐私代理'}
                              </Badge>
                            )}
                          </div>
                          <div className={styles.timelineMeta}>
                            <span className={styles.timelineClient} title={ev.user_agent || ''}>
                              {clientLabel}
                            </span>
                            <span className={styles.timelineSep}>·</span>
                            <span className={styles.timelineLoc}>{locLabel}</span>
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            ) : read ? (
              <div className={styles.legacyHint}>
                <Icon name="info" size={13} />
                <span>
                  历史记录产生于逐次明细上线之前，仅保留汇总数据；后续新阅读将自动记录详细时间线、IP 归属地与客户端信息。
                </span>
              </div>
            ) : (
              <div className={styles.unreadHint}>
                <Icon name="clock" size={13} />
                <span>收件人尚未打开邮件，打开后将自动记录每次阅读时间、IP 归属地与客户端信息。</span>
              </div>
            )
          )}
        </div>
      )}
    </div>
  );
}

/* ---------- 工具函数 ---------- */

function isRecipientTrackable(r) {
  return Boolean(
    r &&
      r.trackable === 1 &&
      r.tracking_id &&
      r.status !== 'failed' &&
      r.status !== 'cancelled' &&
      r.status !== 'pending'
  );
}

function formatEventLocation(location, ip) {
  if (location && ip) return `${location} · ${ip}`;
  if (location) return location;
  if (ip) return `归属地未知 · ${ip}`;
  return 'IP 与归属地未知';
}

function formatEventDate(dateStr) {
  if (!dateStr) return '—';
  const d = new Date(dateStr);
  if (isNaN(d.getTime())) return '—';
  return d.toLocaleString('zh-CN', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
}

// 列表分组 key：有 batch_id 用 UUID，旧的无 batch 记录用 single_<行id>
function logKey(log) {
  if (!log) return 'unknown';
  if (log.batchId) return log.batchId;
  const first = log.recipients && log.recipients[0];
  return 'single_' + (first ? first.id : 'unknown');
}

function formatLogDate(dateStr) {
  if (!dateStr) return '—';
  const d = new Date(dateStr);
  if (isNaN(d.getTime())) return '—';
  return d.toLocaleString('zh-CN', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function formatFileSize(bytes) {
  if (!bytes && bytes !== 0) return '';
  if (bytes < 1024) return bytes + ' B';
  if (bytes < 1048576) return (bytes / 1024).toFixed(1) + ' KB';
  return (bytes / 1048576).toFixed(1) + ' MB';
}

function sourceText(source) {
  const map = { manual: '手动', api: 'API', forward: '转发', schedule: '定时' };
  return map[source] || source;
}

