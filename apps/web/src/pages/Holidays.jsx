import { Segments } from '../components/Segments'
/**
 * 节日祝福页面
 *
 * 功能：
 * - 卡片网格展示节日，按类型分组（公历节日 / 农历节日 / 二十四节气）
 * - 每张卡片：节日名、日期、启用开关、发送时间、今年已发送标记
 * - 编辑配置（Drawer）：选择 SMTP 配置、发送时间、启用开关
 * - 排除联系人（Drawer）：多选联系人和分组
 * - 预览模板（Modal）：iframe 渲染 HTML 模板
 * - 手动发送（ConfirmDialog 确认后调用）
 * - 发送记录抽屉：分页查看历史发送记录
 */

import { useState, useEffect, useCallback } from 'react';
import { PageHeader } from '../components/PageHeader';
import { Button } from '../components/Button';
import { Icon } from '../components/Icon';
import { Spinner } from '../components/Spinner';
import { Badge } from '../components/Badge';
import { Pagination } from '../components/Pagination';
import { Drawer } from '../components/Drawer';
import { Modal } from '../components/Modal';
import { HtmlPreview } from '../components/HtmlPreview';
import { ConfirmDialog } from '../components/ConfirmDialog';
import { FormField, Input, Select } from '../components/FormField';
import { useToast } from '../lib/useToast';
import {
  fetchHolidays,
  updateHolidayConfig,
  fetchHolidayExclusions,
  updateHolidayExclusions,
  sendHolidayGreeting,
  fetchHolidayTemplate,
  fetchHolidayLogs,
} from '../lib/holidaysApi';
import { fetchSmtpConfigs } from '../lib/smtpApi';
import { fetchContactGroups } from '../lib/contactsApi';
import { fetchAllContacts } from '../lib/composeApi';
import styles from './Holidays.module.css';

const LOGS_PAGE_SIZE = 10;

// 节日类型分组配置
const TYPE_GROUPS = [
  { type: 'solar', title: '公历节日', icon: 'calendar' },
  { type: 'lunar', title: '农历节日', icon: 'bell' },
  { type: 'solar_term', title: '二十四节气', icon: 'star' },
];

export default function HolidaysPage() {
  const [tab, setTab] = useState('all')
  const toast = useToast();

  /* ---------- 列表数据 ---------- */
  const [holidays, setHolidays] = useState([]);
  const [smtpConfigs, setSmtpConfigs] = useState([]);
  const [loading, setLoading] = useState(true);

  /* ---------- 编辑配置抽屉 ---------- */
  const [editOpen, setEditOpen] = useState(false);
  const [editHoliday, setEditHoliday] = useState(null);
  const [editForm, setEditForm] = useState({ enabled: false, smtpConfigId: '', sendTime: '09:00' });
  const [editSaving, setEditSaving] = useState(false);

  /* ---------- 排除联系人抽屉 ---------- */
  const [contacts, setContacts] = useState([]);
  const [groups, setGroups] = useState([]);
  const [exclOpen, setExclOpen] = useState(false);
  const [exclHoliday, setExclHoliday] = useState(null);
  const [exclContactIds, setExclContactIds] = useState(new Set());
  const [exclGroupIds, setExclGroupIds] = useState(new Set());
  const [exclLoading, setExclLoading] = useState(false);
  const [exclSaving, setExclSaving] = useState(false);

  /* ---------- 模板预览 ---------- */
  const [tplOpen, setTplOpen] = useState(false);
  const [tplHoliday, setTplHoliday] = useState(null);
  const [tplHtml, setTplHtml] = useState('');
  const [tplLoading, setTplLoading] = useState(false);

  /* ---------- 手动发送 ---------- */
  const [sendOpen, setSendOpen] = useState(false);
  const [sendHoliday, setSendHoliday] = useState(null);

  /* ---------- 发送记录抽屉 ---------- */
  const [logsOpen, setLogsOpen] = useState(false);
  const [logs, setLogs] = useState([]);
  const [logsPagination, setLogsPagination] = useState({ page: 1, pageSize: LOGS_PAGE_SIZE, total: 0 });
  const [logsLoading, setLogsLoading] = useState(false);

  /* ---------- 加载节日列表 ---------- */
  const loadHolidays = useCallback(async () => {
    setLoading(true);
    try {
      const data = await fetchHolidays();
      setHolidays(data);
    } catch (err) {
      toast.error(err.message || '加载节日列表失败');
    } finally {
      setLoading(false);
    }
  }, [toast]);

  /* ---------- 加载 SMTP 配置 ---------- */
  const loadSmtpConfigs = useCallback(async () => {
    try {
      const data = await fetchSmtpConfigs();
      setSmtpConfigs(data);
    } catch {
      // 静默失败，编辑时再提示
    }
  }, []);

  /* ---------- 加载联系人与分组（排除列表用） ---------- */
  const loadContactsAndGroups = useCallback(async () => {
    try {
      const [c, g] = await Promise.all([fetchAllContacts(), fetchContactGroups()]);
      setContacts(c);
      setGroups(g);
    } catch {
      // 静默失败
    }
  }, []);

  useEffect(() => {
    loadHolidays();
    loadSmtpConfigs();
    loadContactsAndGroups();
  }, [loadHolidays, loadSmtpConfigs, loadContactsAndGroups]);

  /* ---------- 卡片快速开关 ---------- */
  const handleToggleEnabled = async (holiday, nextEnabled) => {
    // 乐观更新
    setHolidays((prev) =>
      prev.map((h) => (h.key === holiday.key ? { ...h, enabled: nextEnabled } : h))
    );
    try {
      await updateHolidayConfig(holiday.key, {
        enabled: nextEnabled,
        smtpConfigId: holiday.smtpConfigId ?? null,
        sendTime: holiday.sendTime || '09:00',
      });
      toast.success(nextEnabled ? '已启用' : '已禁用');
    } catch (err) {
      // 回滚
      setHolidays((prev) =>
        prev.map((h) => (h.key === holiday.key ? { ...h, enabled: !nextEnabled } : h))
      );
      toast.error(err.message || '更新失败');
    }
  };

  /* ---------- 编辑配置 ---------- */
  const openEdit = (holiday) => {
    setEditHoliday(holiday);
    setEditForm({
      enabled: !!holiday.enabled,
      smtpConfigId: holiday.smtpConfigId != null ? String(holiday.smtpConfigId) : '',
      sendTime: holiday.sendTime || '09:00',
    });
    setEditOpen(true);
  };

  const handleSaveEdit = async () => {
    if (!editHoliday) return;
    if (editForm.enabled && !editForm.smtpConfigId) {
      toast.error('启用发送前请先选择 SMTP 配置');
      return;
    }
    setEditSaving(true);
    try {
      await updateHolidayConfig(editHoliday.key, {
        enabled: editForm.enabled,
        smtpConfigId: editForm.smtpConfigId ? Number(editForm.smtpConfigId) : null,
        sendTime: editForm.sendTime || '09:00',
      });
      toast.success('配置已保存');
      setEditOpen(false);
      loadHolidays();
    } catch (err) {
      toast.error(err.message || '保存配置失败');
    } finally {
      setEditSaving(false);
    }
  };

  /* ---------- 排除联系人 ---------- */
  const openExclusions = async (holiday) => {
    setExclHoliday(holiday);
    setExclOpen(true);
    setExclContactIds(new Set());
    setExclGroupIds(new Set());
    setExclLoading(true);
    try {
      const data = await fetchHolidayExclusions(holiday.key);
      setExclContactIds(new Set((data.contacts || []).map((c) => c.contact_id)));
      setExclGroupIds(new Set((data.groups || []).map((g) => g.group_id)));
    } catch (err) {
      toast.error(err.message || '加载排除列表失败');
    } finally {
      setExclLoading(false);
    }
  };

  const toggleExclContact = (id) => {
    setExclContactIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const toggleExclGroup = (id) => {
    setExclGroupIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const handleSaveExclusions = async () => {
    if (!exclHoliday) return;
    setExclSaving(true);
    try {
      await updateHolidayExclusions(exclHoliday.key, {
        contactIds: Array.from(exclContactIds),
        groupIds: Array.from(exclGroupIds),
      });
      toast.success('排除列表已更新');
      setExclOpen(false);
    } catch (err) {
      toast.error(err.message || '保存排除列表失败');
    } finally {
      setExclSaving(false);
    }
  };

  /* ---------- 预览模板 ---------- */
  const openTemplate = async (holiday) => {
    if (!holiday.templateFile) {
      toast.info('该节日未配置模板');
      return;
    }
    setTplHoliday(holiday);
    setTplOpen(true);
    setTplHtml('');
    setTplLoading(true);
    try {
      const data = await fetchHolidayTemplate(holiday.templateFile);
      setTplHtml(extractTemplateHtml(data));
    } catch (err) {
      toast.error(err.message || '加载模板失败');
    } finally {
      setTplLoading(false);
    }
  };

  /* ---------- 手动发送 ---------- */
  const openSend = (holiday) => {
    setSendHoliday(holiday);
    setSendOpen(true);
  };

  const handleSend = async () => {
    if (!sendHoliday) return;
    try {
      const result = await sendHolidayGreeting(sendHoliday.key);
      if (result.sent) {
        const parts = [];
        if (result.totalContacts != null) parts.push(`共 ${result.totalContacts} 人`);
        if (result.successCount != null) parts.push(`成功 ${result.successCount}`);
        if (result.failCount != null && result.failCount > 0) parts.push(`失败 ${result.failCount}`);
        toast.success(result.message || (parts.length ? `发送完成（${parts.join('，')}）` : '发送完成'));
      } else {
        toast.info(result.message || '未发送');
      }
      setSendOpen(false);
      loadHolidays();
    } catch (err) {
      toast.error(err.message || '发送失败');
    }
  };

  /* ---------- 发送记录 ---------- */
  const loadLogs = useCallback(async (page) => {
    setLogsLoading(true);
    try {
      const data = await fetchHolidayLogs({ page, pageSize: LOGS_PAGE_SIZE });
      setLogs(data.logs || []);
      setLogsPagination(data.pagination || { page, pageSize: LOGS_PAGE_SIZE, total: 0 });
    } catch (err) {
      toast.error(err.message || '加载发送记录失败');
    } finally {
      setLogsLoading(false);
    }
  }, [toast]);

  const openLogs = () => {
    setLogsOpen(true);
    loadLogs(1);
  };

  const handleLogsPageChange = (page) => {
    loadLogs(page);
  };

  /* ---------- 渲染 ---------- */
  return (
    <div className={styles.page}>
      <PageHeader
        title="节日祝福"
        description={holidays.filter(h => h.enabled).length + " 项自动祝福已启用 · 发送前可预览模板或排除联系人"}
        actions={
          <>
            <Button variant="outline" size="sm" icon="refresh" onClick={loadHolidays} loading={loading}>
              刷新
            </Button>
            <Button variant="subtle" size="sm" icon="clock" onClick={openLogs}>
              发送记录
            </Button>
          </>
        }
      />

      <Segments label="节日分类" value={tab} onChange={setTab}
        options={[[ 'all','全部'],['active','已启用'],...TYPE_GROUPS.map(g => [g.type,g.title])]}/>
      {!loading && !holidays.some(h => tab === 'all' || tab === h.type || (tab === 'active' && h.enabled)) && <div className="empty">暂无符合条件的节日</div>}
      {loading ? (
        <div className={styles.loadingState}><Spinner /></div>
      ) : (
        TYPE_GROUPS.map((group) => {
          const items = holidays.filter(h => h.type === group.type && (tab === "all" || h.type === tab || (tab === "active" && h.enabled)));
          if (items.length === 0) return null;
          return (
            <section key={group.type} className={styles.section}>
              <div className={styles.sectionTitle}>
                <Icon name={group.icon} size={18} />
                <span>{group.title}</span>
                <span className={styles.sectionCount}>{items.length} 个</span>
              </div>
              <div className={styles.cardGrid}>
                {items.map((holiday) => (
                  <HolidayCard
                    key={holiday.key || holiday.id}
                    holiday={holiday}
                    smtpConfigs={smtpConfigs}
                    onToggle={(next) => handleToggleEnabled(holiday, next)}
                    onEdit={() => openEdit(holiday)}
                    onExclusions={() => openExclusions(holiday)}
                    onPreview={() => openTemplate(holiday)}
                    onSend={() => openSend(holiday)}
                  />
                ))}
              </div>
            </section>
          );
        })
      )}

      {/* ============ 编辑配置抽屉 ============ */}
      <Drawer
        open={editOpen}
        onClose={() => setEditOpen(false)}
        title={editHoliday ? `编辑「${editHoliday.name}」` : '编辑配置'}
        size="md"
        footer={
          <>
            <Button variant="ghost" onClick={() => setEditOpen(false)}>取消</Button>
            <Button variant="primary" onClick={handleSaveEdit} loading={editSaving}>
              保存
            </Button>
          </>
        }
      >
        <div className={styles.formBody}>
          {/* 启用开关 */}
          <div className={styles.formEnableRow}>
            <div className={styles.formEnableText}>
              <span className={styles.formEnableTitle}>启用节日祝福</span>
              <span className={styles.formEnableHint}>启用后将按发送时间自动发送</span>
            </div>
            <label className={styles.switch}>
              <input
                type="checkbox"
                checked={editForm.enabled}
                onChange={(e) => setEditForm({ ...editForm, enabled: e.target.checked })}
              />
              <span className={styles.slider} />
            </label>
          </div>

          <FormField label="SMTP 发件配置" required={editForm.enabled} hint="选择用于发送祝福邮件的账号">
            <Select
              value={editForm.smtpConfigId}
              onChange={(e) => setEditForm({ ...editForm, smtpConfigId: e.target.value })}
            >
              <option value="">请选择 SMTP 配置</option>
              {smtpConfigs.map((c) => (
                <option key={c.id} value={c.id}>{c.name}</option>
              ))}
            </Select>
          </FormField>

          <FormField label="发送时间" hint="节日当天发送邮件的时间">
            <Input
              type="time"
              value={editForm.sendTime}
              onChange={(e) => setEditForm({ ...editForm, sendTime: e.target.value })}
            />
          </FormField>
        </div>
      </Drawer>

      {/* ============ 排除联系人抽屉 ============ */}
      <Drawer
        open={exclOpen}
        onClose={() => setExclOpen(false)}
        title={exclHoliday ? `排除联系人「${exclHoliday.name}」` : '排除联系人'}
        size="md"
        footer={
          <>
            <Button variant="ghost" onClick={() => setExclOpen(false)}>取消</Button>
            <Button variant="primary" onClick={handleSaveExclusions} loading={exclSaving}>
              保存
            </Button>
          </>
        }
      >
        {exclLoading ? (
          <div className={styles.exclusionsLoading}><Spinner /></div>
        ) : (
          <div className={styles.exclusionsBody}>
            {/* 分组多选 */}
            <div className={styles.exclusionGroup}>
              <div className={styles.exclusionGroupTitle}>
                <Icon name="filter" size={14} />
                <span>按分组排除</span>
                <span className={styles.exclusionCount}>已选 {exclGroupIds.size}</span>
              </div>
              {groups.length === 0 ? (
                <p className={styles.exclusionEmpty}>暂无分组</p>
              ) : (
                <div className={styles.exclusionList}>
                  {groups.map((g) => (
                    <label key={g.id} className={styles.exclusionItem}>
                      <input
                        type="checkbox"
                        className={styles.exclusionCheckbox}
                        checked={exclGroupIds.has(g.id)}
                        onChange={() => toggleExclGroup(g.id)}
                      />
                      <div className={styles.exclusionItemMain}>
                        <span className={styles.exclusionItemName}>{g.name}</span>
                        <span className={styles.exclusionItemSub}>{g.contactCount ?? 0} 个联系人</span>
                      </div>
                    </label>
                  ))}
                </div>
              )}
            </div>

            {/* 联系人多选 */}
            <div className={styles.exclusionGroup}>
              <div className={styles.exclusionGroupTitle}>
                <Icon name="user" size={14} />
                <span>按联系人排除</span>
                <span className={styles.exclusionCount}>已选 {exclContactIds.size}</span>
              </div>
              {contacts.length === 0 ? (
                <p className={styles.exclusionEmpty}>暂无联系人</p>
              ) : (
                <div className={styles.exclusionList}>
                  {contacts.map((c) => (
                    <label key={c.id} className={styles.exclusionItem}>
                      <input
                        type="checkbox"
                        className={styles.exclusionCheckbox}
                        checked={exclContactIds.has(c.id)}
                        onChange={() => toggleExclContact(c.id)}
                      />
                      <div className={styles.exclusionItemMain}>
                        <span className={styles.exclusionItemName}>{c.name}</span>
                        <span className={styles.exclusionItemSub}>{c.email}</span>
                      </div>
                    </label>
                  ))}
                </div>
              )}
            </div>
          </div>
        )}
      </Drawer>

      {/* ============ 模板预览弹窗 ============ */}
      <Modal
        open={tplOpen}
        onClose={() => setTplOpen(false)}
        title={tplHoliday ? `模板预览「${tplHoliday.name}」` : '模板预览'}
        size="lg"
      >
        {tplLoading ? (
          <div className={styles.templateLoading}><Spinner /></div>
        ) : (
          <HtmlPreview
            html={tplHtml}
            minHeight={300}
            title="节日祝福模板"
          />
        )}
      </Modal>

      {/* ============ 手动发送确认 ============ */}
      <ConfirmDialog
        open={sendOpen}
        onClose={() => setSendOpen(false)}
        onConfirm={handleSend}
        title="手动发送节日祝福"
        message={sendHoliday ? `确定要立即向联系人发送「${sendHoliday.name}」祝福邮件吗？` : ''}
        confirmText="立即发送"
      />

      {/* ============ 发送记录抽屉 ============ */}
      <Drawer
        open={logsOpen}
        onClose={() => setLogsOpen(false)}
        title="发送记录"
        size="lg"
      >
        {logsLoading ? (
          <div className={styles.logsLoading}><Spinner /></div>
        ) : logs.length === 0 ? (
          <p className={styles.logsEmpty}>暂无发送记录</p>
        ) : (
          <>
            <div className={styles.logsList}>
              {logs.map((log) => (
                <LogItem key={log.batchId} log={log} />
              ))}
            </div>
            <div className={styles.logsFooter}>
              <Pagination
                page={logsPagination.page}
                pageSize={logsPagination.pageSize}
                total={logsPagination.total}
                onChange={handleLogsPageChange}
              />
            </div>
          </>
        )}
      </Drawer>
    </div>
  );
}

/* ---------- 节日卡片 ---------- */

function HolidayCard({ holiday, smtpConfigs, onToggle, onEdit, onExclusions, onPreview, onSend }) {
  const currentYear = new Date().getFullYear();
  const sentThisYear = holiday.lastSentYear === currentYear;
  const smtpConfig = smtpConfigs.find((c) => c.id === holiday.smtpConfigId);

  return (
    <div className={`${styles.card} ${!holiday.enabled ? styles.cardDisabled : ''}`}>
      <div className={styles.cardHeader}>
        <div className={styles.cardIcon}>
          <Icon name="holidays" size={18} />
        </div>
        <div className={styles.cardInfo}>
          <div className={styles.cardName}>
            {holiday.name}
            {sentThisYear && <Badge variant="success" size="xs" dot>今年已发送</Badge>}
          </div>
          <div className={styles.cardFrom}>{formatHolidayDate(holiday)}</div>
        </div>
        <div className={styles.cardActions}>
          <button type="button" className={styles.cardActionBtn} onClick={onExclusions} aria-label="排除联系人">
            <Icon name="user" size={14} />
          </button>
          <button type="button" className={styles.cardActionBtn} onClick={onPreview} aria-label="预览模板">
            <Icon name="eye" size={14} />
          </button>
          <button type="button" className={styles.cardActionBtn} onClick={onEdit} aria-label="编辑配置">
            <Icon name="edit" size={14} />
          </button>
        </div>
      </div>

      <div className={styles.cardMeta}>
        <span className={styles.metaItem}>
          <Icon name="clock" size={12} />
          {holiday.sendTime || '09:00'}
        </span>
        {smtpConfig ? (
          <span className={styles.metaItem}>
            <Icon name="mail" size={12} />
            {smtpConfig.name}
          </span>
        ) : (
          <span className={styles.metaItem}>
            <Icon name="alertTriangle" size={12} />
            未配置 SMTP
          </span>
        )}
      </div>

      <div className={styles.cardFooter}>
        <label className={styles.cardEnable}>
          <span className={styles.switch}>
            <input
              type="checkbox"
              checked={!!holiday.enabled}
              onChange={(e) => onToggle(e.target.checked)}
            />
            <span className={styles.slider} />
          </span>
          <span className={styles.cardEnableLabel}>{holiday.enabled ? '已启用' : '已禁用'}</span>
        </label>
        <Button variant="primary" size="sm" icon="send" onClick={onSend}>
          发送
        </Button>
      </div>
    </div>
  );
}

/* ---------- 发送记录条目 ---------- */

function LogItem({ log }) {
  const status = log.status || 'pending';
  const statusVariant =
    status === 'success' ? 'success' : status === 'failed' ? 'danger' : 'warning';
  const statusText =
    status === 'success' ? '成功' : status === 'failed' ? '失败' : '发送中';

  return (
    <div className={styles.logItem}>
      <div className={styles.logItemHead}>
        <span className={styles.logItemSubject}>{log.subject || '(无主题)'}</span>
        <Badge variant={statusVariant} size="xs" dot>{statusText}</Badge>
      </div>
      <span className={styles.logItemFrom}>{log.fromEmail || '—'}</span>
      <div className={styles.logItemMeta}>
        <span className={styles.metaItem}>
          <Icon name="user" size={12} />
          {log.totalRecipients ?? 0} 个收件人
        </span>
        {log.trackable && (
          <span className={styles.metaItem}>
            <Icon name="eye" size={12} />
            已读 {log.readCount ?? 0}/{log.trackableCount ?? 0}
          </span>
        )}
        <span className={styles.metaItem}>
          <Icon name="clock" size={12} />
          {formatLogDate(log.sentAt || log.scheduledAt)}
        </span>
      </div>
      {log.errorMessage && (
        <div className={styles.logItemError}>
          <Icon name="alertTriangle" size={13} />
          <span>{log.errorMessage}</span>
        </div>
      )}
    </div>
  );
}

/* ---------- 工具函数 ---------- */

// 格式化节日日期：公历/节气显示「X月X日」，农历显示「农历X月X日」
function formatHolidayDate(holiday) {
  if (!holiday.date) return '—';
  const parts = String(holiday.date).split('-');
  const month = parseInt(parts[1], 10);
  const day = parseInt(parts[2], 10);
  if (!month || !day) return holiday.date;
  if (holiday.type === 'lunar') {
    return `农历${month}月${day}日`;
  }
  return `${month}月${day}日`;
}

// 格式化日志时间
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

// 从模板接口返回值中提取 HTML 字符串
function extractTemplateHtml(data) {
  if (typeof data === 'string') return data;
  if (data && typeof data === 'object') {
    return data.html || data.content || data.template || '';
  }
  return '';
}
