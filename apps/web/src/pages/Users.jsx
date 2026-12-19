import { Invites } from "./Invites";
import { Segments } from '../components/Segments'
/**
 * 用户管理页面（仅管理员可见）
 *
 * - 多用户白名单审批：待审批用户批准 / 拉黑 / 移出白名单
 * - 拉黑与移除仅禁止登录，该用户全部业务数据保留，可随时恢复
 */

import { useState, useEffect, useCallback } from 'react';
import { PageHeader } from '../components/PageHeader';
import { Button } from '../components/Button';
import { Icon } from '../components/Icon';
import { Spinner } from '../components/Spinner';
import { EmptyState } from '../components/EmptyState';
import { Badge } from '../components/Badge';
import { ConfirmDialog } from '../components/ConfirmDialog';
import { useToast } from '../lib/useToast';
import { useAuth } from '../lib/useAuth';
import {
  fetchAllowedUsers,
  approveUser,
  blockUser,
  removeUser,
} from '../lib/usersApi';
import styles from './Users.module.css';

const STATUS_META = {
  pending: { label: '待审批', variant: 'warning' },
  approved: { label: '已批准', variant: 'success' },
  blocked: { label: '已拉黑', variant: 'danger' },
};

export default function UsersPage() {
  const toast = useToast();
  const { user } = useAuth();
  const isAdmin = parseInt(user?.id, 10) === 1;

  const [filter, setFilter] = useState('all')
  const [term, setTerm] = useState('')
  const [users, setUsers] = useState([]);
  const [loading, setLoading] = useState(true);

  const [actingId, setActingId] = useState(null);
  const [removeTarget, setRemoveTarget] = useState(null);

  const loadUsers = useCallback(async () => {
    setLoading(true);
    try {
      const data = await fetchAllowedUsers();
      setUsers(data);
    } catch (err) {
      toast.error(err.message || '加载用户列表失败');
    } finally {
      setLoading(false);
    }
  }, [toast]);

  useEffect(() => {
    if (isAdmin) loadUsers();
    else setLoading(false);
  }, [loadUsers, isAdmin]);

  const handleAction = async (u, action) => {
    setActingId(u.user_id);
    try {
      if (action === 'approve') {
        await approveUser(u.user_id);
        toast.success(`已批准 ${u.username || '用户 ' + u.user_id}`);
      } else if (action === 'block') {
        await blockUser(u.user_id);
        toast.success(`已拉黑 ${u.username || '用户 ' + u.user_id}`);
      }
      loadUsers();
    } catch (err) {
      toast.error(err.message || '操作失败');
    } finally {
      setActingId(null);
    }
  };

  const handleRemove = async () => {
    if (!removeTarget) return;
    try {
      await removeUser(removeTarget.user_id);
      toast.success('已移出白名单（数据已保留）');
      setRemoveTarget(null);
      loadUsers();
    } catch (err) {
      toast.error(err.message || '移除失败');
    }
  };

  if (!isAdmin) {
    return (
      <div className={styles.page}>
        <EmptyState
          icon="shield"
          title="无权访问"
          description="用户管理仅限管理员操作"
        />
      </div>
    );
  }

  const visible = users.filter(u => (filter === 'all' || filter === u.status) &&
    [u.username, u.nickname, u.email].join(' ').toLowerCase().includes(term.trim().toLowerCase()))
  const pendingCount = users.filter((u) => u.status === 'pending').length;

  return (
    <div className={styles.page}>
      <PageHeader
        title="用户管理"
        description="批准访问申请或限制账号登录。移出白名单后仍保留业务数据。"
        actions={
          <div className={styles.headerActions}>
            {pendingCount > 0 && (
              <span className={styles.pendingCount}>{pendingCount} 人待审批</span>
            )}
            <Button variant="outline" size="sm" icon="refresh" onClick={loadUsers}>
              刷新
            </Button>
          </div>
        }
      />

      <Invites />
      <div className="control-line">
        <Segments label="审批状态" value={filter} onChange={setFilter}
          options={[[ 'all','全部'],['pending','待审批'],['approved','已批准'],['blocked','已拉黑']]}/>
        <input aria-label="查找用户" placeholder="查找用户名或邮箱" value={term} onChange={e => setTerm(e.target.value)}/>
      </div>
      {loading ? (
        <div className={styles.loadingState}><Spinner /></div>
      ) : visible.length === 0 ? (
        <EmptyState
          icon="user"
          title={users.length ? "没有匹配的用户" : "白名单为空"}
          description="新用户首次登录后会自动出现在这里等待审批"
        />
      ) : (
        <div className={styles.table}>
          <div className={`${styles.row} ${styles.headRow}`}>
            <span>用户</span>
            <span>邮箱</span>
            <span>状态</span>
            <span>申请/更新时间</span>
            <span className={styles.actionsCol}>操作</span>
          </div>
          {visible.map((u) => (
            <UserRow
              key={u.user_id}
              u={u}
              acting={actingId === u.user_id}
              onApprove={() => handleAction(u, 'approve')}
              onBlock={() => handleAction(u, 'block')}
              onRemove={() => setRemoveTarget(u)}
            />
          ))}
        </div>
      )}

      <ConfirmDialog
        open={!!removeTarget}
        onClose={() => setRemoveTarget(null)}
        onConfirm={handleRemove}
        title="移出白名单"
        message={`确定将「${removeTarget?.username || '用户 ' + removeTarget?.user_id}」移出白名单吗？该用户将无法登录，但其全部业务数据会保留，重新登录后需再次审批。`}
        confirmText="移除"
        tone="danger"
      />
    </div>
  );
}

function UserRow({ u, acting, onApprove, onBlock, onRemove }) {
  const meta = STATUS_META[u.status] || { label: u.status, variant: 'neutral' };
  const isSelf = u.user_id === 1;
  return (
    <div className={styles.row}>
      <span className={styles.userCell}>
        <span className={styles.userName}>{u.nickname || u.username || '-'}</span>
        <span className={styles.userMeta}>
          @{u.username || '-'} · ID {u.user_id}
          {isSelf && <Badge variant="primary" size="xs">管理员</Badge>}
        </span>
      </span>
      <span className={styles.emailCell}>{u.email || '-'}</span>
      <span>
        <Badge variant={meta.variant} size="xs" dot>{meta.label}</Badge>
      </span>
      <span className={styles.timeCell}>{formatDateTime(u.updated_at) || '-'}</span>
      <span className={styles.actionsCol}>
        {isSelf ? (
          <span className={styles.selfHint}>—</span>
        ) : (
          <div className={styles.actions}>
            {u.status !== 'approved' && (
              <Button variant="primary" size="sm" icon="check" onClick={onApprove} loading={acting}>
                批准
              </Button>
            )}
            {u.status === 'approved' && (
              <Button variant="outline" size="sm" icon="close" onClick={onBlock} loading={acting}>
                拉黑
              </Button>
            )}
            {u.status === 'blocked' && (
              <button type="button" className={styles.removeBtn} onClick={onRemove} aria-label="移出白名单">
                <Icon name="trash" size={14} />
              </button>
            )}
          </div>
        )}
      </span>
    </div>
  );
}

function formatDateTime(s) {
  if (!s) return null;
  const d = new Date(s);
  if (isNaN(d.getTime())) return null;
  return d.toLocaleString('zh-CN');
}
