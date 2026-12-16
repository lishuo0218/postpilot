/**
 * 确认对话框
 *
 * 用于删除等危险操作的二次确认。
 * 基于 Modal 组件，提供确认/取消按钮和加载状态。
 *
 * @param {Object} props
 * @param {boolean} props.open
 * @param {Function} props.onClose
 * @param {Function} props.onConfirm - 确认回调（可返回 Promise）
 * @param {string} [props.title='确认操作']
 * @param {string} [props.message] - 提示消息
 * @param {string} [props.confirmText='确认']
 * @param {string} [props.cancelText='取消']
 * @param {'primary'|'danger'} [props.tone='primary'] - 确认按钮色调
 */
import { useState, useCallback } from 'react';
import { Modal } from './Modal';
import { Button } from './Button';
import { Icon } from './Icon';
import styles from './ConfirmDialog.module.css';

export function ConfirmDialog({
  open,
  onClose,
  onConfirm,
  title = '确认操作',
  message,
  confirmText = '确认',
  cancelText = '取消',
  tone = 'primary',
}) {
  const [loading, setLoading] = useState(false);

  const handleConfirm = useCallback(async () => {
    try {
      setLoading(true);
      await onConfirm?.();
      onClose();
    } catch {
      // 错误由调用方处理（通常已 toast），这里只关闭 loading
    } finally {
      setLoading(false);
    }
  }, [onConfirm, onClose]);

  return (
    <Modal open={open} onClose={onClose} title={title} size="sm">
      <div className={styles.body}>
        {tone === 'danger' && (
          <div className={styles.iconWrap}>
            <Icon name="alertTriangle" size={24} />
          </div>
        )}
        {message && <div className={styles.message}>{message}</div>}
      </div>
      <div className={styles.footer}>
        <Button variant="ghost" onClick={onClose} disabled={loading} data-disabled-reason="正在处理，请稍候">
          {cancelText}
        </Button>
        <Button
          variant={tone === 'danger' ? 'danger' : 'primary'}
          onClick={handleConfirm}
          loading={loading}
        >
          {confirmText}
        </Button>
      </div>
    </Modal>
  );
}
