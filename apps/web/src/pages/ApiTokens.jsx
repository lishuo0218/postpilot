import { Segments } from '../components/Segments'
/**
 * API Token 管理页面
 *
 * - 卡片网格展示所有令牌（名称、App ID、状态、创建/过期/最后使用时间）
 * - 新建令牌（Drawer 表单）→ 创建成功后 Modal 展示明文 token，提示仅显示一次
 * - 启用/禁用切换、删除（二次确认）
 * - 按服务端配额限制令牌数量，达到上限时禁用创建按钮
 */

import { useState, useEffect, useCallback } from 'react';
import { PageHeader } from '../components/PageHeader';
import { Button } from '../components/Button';
import { Icon } from '../components/Icon';
import { Spinner } from '../components/Spinner';
import { EmptyState } from '../components/EmptyState';
import { Badge } from '../components/Badge';
import { Drawer } from '../components/Drawer';
import { ConfirmDialog } from '../components/ConfirmDialog';
import { Modal } from '../components/Modal';
import { FormField, Input } from '../components/FormField';
import { useToast } from '../lib/useToast';
import {
  fetchApiTokens,
  createApiToken,
  toggleApiToken,
  deleteApiToken,
} from '../lib/apiTokensApi';
import styles from './ApiTokens.module.css';


export default function ApiTokensPage() {
  const [filter, setFilter] = useState('all')
  const toast = useToast();

  /* ---------- 列表数据 ---------- */
  const [tokenLimit, setTokenLimit] = useState(10);
  const [tokens, setTokens] = useState([]);
  const [loading, setLoading] = useState(true);

  /* ---------- 创建表单 ---------- */
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [form, setForm] = useState({ name: '', appId: '', expiresAt: '' });
  const [saving, setSaving] = useState(false);

  /* ---------- 明文令牌展示 ---------- */
  const [newToken, setNewToken] = useState('');
  const [tokenModalOpen, setTokenModalOpen] = useState(false);

  /* ---------- 删除确认 ---------- */
  const [deleteTarget, setDeleteTarget] = useState(null);

  /* ---------- 切换中状态 ---------- */
  const [togglingId, setTogglingId] = useState(null);

  const loadTokens = useCallback(async () => {
    setLoading(true);
    try {
      const data = await fetchApiTokens();
      setTokens(data.tokens);
      setTokenLimit(data.limit);
    } catch (err) {
      toast.error(err.message || '加载令牌列表失败');
    } finally {
      setLoading(false);
    }
  }, [toast]);

  useEffect(() => {
    loadTokens();
  }, [loadTokens]);

  /* ---------- 打开新建抽屉 ---------- */
  const openNew = () => {
    setForm({ name: '', appId: '', expiresAt: '' });
    setDrawerOpen(true);
  };

  /* ---------- 创建令牌 ---------- */
  const handleCreate = async () => {
    if (!form.name.trim()) {
      toast.error('请输入令牌名称');
      return;
    }
    const payload = { name: form.name.trim() };
    if (form.appId.trim()) payload.appId = form.appId.trim();
    if (form.expiresAt) payload.expiresAt = form.expiresAt;

    setSaving(true);
    try {
      const res = await createApiToken(payload);
      setDrawerOpen(false);
      setNewToken(res.token || '');
      setTokenModalOpen(true);
      toast.success('令牌已创建');
      loadTokens();
    } catch (err) {
      toast.error(err.message || '创建令牌失败');
    } finally {
      setSaving(false);
    }
  };

  /* ---------- 复制明文令牌 ---------- */
  const handleCopyToken = async () => {
    if (!newToken) return;
    try {
      await navigator.clipboard.writeText(newToken);
      toast.success('令牌已复制到剪贴板');
    } catch {
      toast.error('复制失败，请手动选择文本复制');
    }
  };

  /* ---------- 关闭令牌弹窗 ---------- */
  const handleCloseTokenModal = () => {
    setTokenModalOpen(false);
    setNewToken('');
  };

  /* ---------- 启用/禁用切换 ---------- */
  const handleToggle = async (token) => {
    setTogglingId(token.id);
    try {
      const res = await toggleApiToken(token.id);
      setTokens((prev) =>
        prev.map((t) =>
          t.id === token.id ? { ...t, is_active: res.isActive ? 1 : 0 } : t
        )
      );
      toast.success(res.isActive ? '令牌已启用' : '令牌已禁用');
    } catch (err) {
      toast.error(err.message || '操作失败');
    } finally {
      setTogglingId(null);
    }
  };

  /* ---------- 删除令牌 ---------- */
  const handleDelete = async () => {
    if (!deleteTarget) return;
    try {
      await deleteApiToken(deleteTarget.id);
      toast.success('令牌已删除');
      setDeleteTarget(null);
      loadTokens();
    } catch (err) {
      toast.error(err.message || '删除令牌失败');
    }
  };

  const visible = tokens.filter(t => filter === 'all' || (filter === 'active') === (t.is_active === 1))
  const atLimit = tokens.length >= tokenLimit;

  /* ---------- 渲染 ---------- */
  return (
    <div className={styles.page}>
      <PageHeader
        title="API 令牌"
        description="管理外部应用的访问权限。新令牌仅在创建时完整显示一次。"
        actions={
          <div className={styles.headerActions}>
            {!loading && <Badge variant={atLimit ? 'warning' : 'neutral'} dot={atLimit}>
              {atLimit ? '已达上限' : '已用'} {tokens.length} / {tokenLimit}
            </Badge>}
            <Button
              variant="primary"
              size="sm"
              icon="plus"
              onClick={openNew}
              disabled={atLimit}
              data-disabled-reason={`最多可保留 ${tokenLimit} 个令牌，请先删除不用的令牌。`}
            >
              新建令牌
            </Button>
          </div>
        }
      />

      <Segments label="令牌状态" value={filter} onChange={setFilter}
        options={[[ 'all','全部'],['active','已启用'],['inactive','已停用']]}/>
      {loading ? (
        <div className={styles.loadingState}><Spinner /></div>
      ) : tokens.length === 0 ? (
        <EmptyState
          icon="key"
          title="暂无 API 令牌"
          description="创建令牌后，可通过 API 安全访问邮局服务"
          action={
            <Button variant="primary" size="sm" icon="plus" onClick={openNew}>
              创建第一个令牌
            </Button>
          }
        />
      ) : (
        <div className={styles.cardGrid}>
          {!visible.length && <p>没有符合此状态的令牌</p>}
          {visible.map((t) => (
            <TokenCard
              key={t.id}
              token={t}
              onToggle={handleToggle}
              onDelete={setDeleteTarget}
              toggling={togglingId === t.id}
            />
          ))}
        </div>
      )}

      {/* ============ 新建令牌抽屉 ============ */}
      <Drawer
        open={drawerOpen}
        onClose={() => setDrawerOpen(false)}
        title="新建 API 令牌"
        size="md"
        footer={
          <>
            <Button variant="ghost" onClick={() => setDrawerOpen(false)}>取消</Button>
            <Button variant="primary" onClick={handleCreate} loading={saving}>创建</Button>
          </>
        }
      >
        <div className={styles.formBody}>
          <FormField label="令牌名称" required hint="用于辨识该令牌的用途">
            <Input
              value={form.name}
              onChange={(e) => setForm({ ...form, name: e.target.value })}
              placeholder="如：定时任务同步"
              maxLength={100}
              autoFocus
            />
          </FormField>
          <FormField label="App ID" hint="可选，绑定到指定应用">
            <Input
              value={form.appId}
              onChange={(e) => setForm({ ...form, appId: e.target.value })}
              placeholder="留空表示不绑定"
            />
          </FormField>
          <FormField label="过期时间" hint="可选，留空则永久有效">
            <Input
              type="date"
              value={form.expiresAt}
              onChange={(e) => setForm({ ...form, expiresAt: e.target.value })}
            />
          </FormField>
        </div>
      </Drawer>

      {/* ============ 明文令牌展示弹窗 ============ */}
      <Modal
        open={tokenModalOpen}
        onClose={handleCloseTokenModal}
        title="令牌已创建"
        size="md"
        footer={
          <>
            <Button variant="ghost" onClick={handleCloseTokenModal}>我已保存</Button>
            <Button variant="primary" icon="copy" onClick={handleCopyToken}>复制令牌</Button>
          </>
        }
      >
        <div className={styles.tokenModalBody}>
          <div className={styles.alert}>
            <Icon name="alertTriangle" size={18} />
            <p>此令牌仅显示一次，请立即复制并妥善保存。关闭后将无法再次查看。</p>
          </div>
          <div className={styles.tokenBox}>{newToken}</div>
        </div>
      </Modal>

      {/* ============ 删除确认 ============ */}
      <ConfirmDialog
        open={!!deleteTarget}
        onClose={() => setDeleteTarget(null)}
        onConfirm={handleDelete}
        title="删除 API 令牌"
        message={`确定要删除令牌「${deleteTarget?.name}」吗？此操作不可撤销，相关接口将立即失效。`}
        confirmText="删除"
        tone="danger"
      />
    </div>
  );
}

/* ---------- 令牌卡片 ---------- */

function TokenCard({ token, onToggle, onDelete, toggling }) {
  const active = token.is_active === 1;
  return (
    <div className={styles.card}>
      <div className={styles.cardHeader}>
        <div className={styles.cardIcon}>
          <Icon name="key" size={18} />
        </div>
        <div className={styles.cardInfo}>
          <div className={styles.cardName}>
            <span className={styles.nameText}>{token.name}</span>
            <Badge variant={active ? 'success' : 'neutral'} size="xs" dot>
              {active ? '启用' : '禁用'}
            </Badge>
          </div>
          {token.app_id && (
            <div className={styles.appId}>
              <span className={styles.appIdLabel}>App ID</span>
              <code className={styles.appIdCode}>{token.app_id}</code>
            </div>
          )}
        </div>
      </div>

      <div className={styles.cardMeta}>
        <span className={styles.metaItem}>
          <Icon name="calendar" size={12} />
          创建：{formatDateTime(token.created_at) || '-'}
        </span>
        <span className={styles.metaItem}>
          <Icon name="clock" size={12} />
          {token.expires_at ? `过期：${formatDateTime(token.expires_at)}` : '永久有效'}
        </span>
        <span className={styles.metaItem}>
          <Icon name="refresh" size={12} />
          {token.last_used_at ? `最后使用：${formatDateTime(token.last_used_at)}` : '未使用'}
        </span>
      </div>

      <div className={styles.cardFooter}>
        <Button
          variant={active ? 'outline' : 'primary'}
          size="sm"
          icon={active ? 'close' : 'check'}
          onClick={() => onToggle(token)}
          loading={toggling}
        >
          {active ? '禁用' : '启用'}
        </Button>
        <button
          type="button"
          className={styles.deleteBtn}
          onClick={() => onDelete(token)}
          aria-label="删除"
        >
          <Icon name="trash" size={14} />
        </button>
      </div>
    </div>
  );
}

/* ---------- 工具：格式化日期时间 ---------- */

function formatDateTime(s) {
  if (!s) return null;
  const d = new Date(s);
  if (isNaN(d.getTime())) return null;
  return d.toLocaleString('zh-CN');
}
