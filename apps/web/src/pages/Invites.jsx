import { useCallback, useEffect, useState } from 'react';
import { api } from '../lib/api';
import { useToast } from '../lib/useToast';
import { Button } from '../components/Button';
import { Badge } from '../components/Badge';
import { Icon } from '../components/Icon';
import styles from './Users.module.css';

export function Invites() {
  const [items, setItems] = useState(null);
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const toast = useToast();
  const refresh = useCallback(async () => {
    try {
      const data = await api('/api/auth/invites');
      setItems(data.enabled ? data.items : null);
    } catch (err) { toast.error(err.message); }
  }, [toast]);
  useEffect(() => {
    let active = true;
    api('/api/auth/invites').then(data => {
      if (active && data.enabled) setItems(data.items);
    }).catch(err => { if (active) toast.error(err.message); });
    return () => { active = false; };
  }, [toast]);

  async function change(id) {
    setBusy(true);
    try {
      if (id) {
        await api('/api/auth/invites/' + id, { method: 'DELETE' });
        setCode(current => current.endsWith(items.find(item => item.id === id).suffix) ? '' : current);
      } else {
        const data = await api('/api/auth/invites', { method: 'POST' });
        setCode(data.code);
      }
      await refresh();
    } catch (err) { toast.error(err.message); }
    finally { setBusy(false); }
  }

  if (!items) return null;
  return <section className={styles.invites} aria-label="内测邀请码">
    <div className={styles.inviteHeader}>
      <h2><Icon name="key" size={18} />内测邀请码</h2>
      <Button variant="primary" icon="plus" size="sm" disabled={busy} onClick={() => change()}>生成邀请码</Button>
    </div>
    <p className={styles.inviteDesc}>每个邀请码限用一次，7 天内有效。受邀用户在统一登录后输入即可开通。</p>
    {code && <div className={styles.newCode} aria-live="polite">
      <div className={styles.newCodeMeta}>
        <Icon name="check" size={14} />
        <strong>已生成，请立即复制（完整邀请码仅显示一次）</strong>
      </div>
      <div className={styles.newCodeRow}>
        <code className={styles.newCodeValue}>{code}</code>
        <Button size="sm" icon="copy" variant="outline" onClick={async () => {
          try { await navigator.clipboard.writeText(code); toast.success('邀请码已复制'); }
          catch { toast.error('请手动复制邀请码'); }
        }}>复制</Button>
      </div>
    </div>}
    <details className={styles.history}>
      <summary onClick={refresh}>
        <span>发放记录</span>
        <Badge size="xs">{items.length}</Badge>
        <Icon name="chevronDown" size={16} />
      </summary>
      <div className={styles.records}>
        {!items.length && <p className={styles.recordsEmpty}>还没有发放记录</p>}
        {items.map(item => {
          const [label, variant] = item.used_by ? ['已兑换', 'success'] : item.revoked_at
            ? ['已撤销', 'neutral'] : item.expired ? ['已过期', 'neutral'] : ['待兑换', 'primary'];
          const date = item.used_at || item.revoked_at || item.expires_at;
          return <div className={styles.record} key={item.id}>
            <code className={styles.recordCode}>•••• {item.suffix}</code>
            <Badge variant={variant} size="xs" dot>{label}</Badge>
            <span className={styles.recordInfo}>
              {item.used_by && '用户 #' + item.used_by + ' · '}
              {new Date(date).toLocaleString('zh-CN', { dateStyle: 'medium', timeStyle: 'short', hour12: false })}
              {!item.used_by && !item.revoked_at && ' 到期'}
            </span>
            {variant === 'primary' && <Button size="sm" variant="ghost" disabled={busy}
              aria-label={'撤销尾号 ' + item.suffix + ' 的邀请码'} onClick={() => change(item.id)}>撤销</Button>}
          </div>;
        })}
      </div>
    </details>
  </section>;
}
