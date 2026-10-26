/**
 * 模态弹窗
 *
 * 使用 createPortal 渲染到 document.body，逃脱父级 stacking context。
 * 支持 ESC 关闭、点击遮罩关闭、body 滚动锁定。
 *
 * @param {Object} props
 * @param {boolean} props.open - 是否打开
 * @param {Function} [props.onClose] - 关闭回调
 * @param {string} [props.title] - 标题
 * @param {React.ReactNode} [props.children] - 内容
 * @param {'sm'|'md'|'lg'|'xl'} [props.size='md'] - 尺寸
 * @param {boolean} [props.closeOnOverlay=true] - 点击遮罩关闭
 */

import { useEffect } from 'react';
import { createPortal } from 'react-dom';
import { Icon } from './Icon';
import styles from './Modal.module.css';

export function Modal({
  open,
  onClose,
  title,
  children,
  size = 'md',
  closeOnOverlay = true,
  footer,
}) {
  // ESC 关闭 + body 滚动锁定
  useEffect(() => {
    if (!open) return;

    function handleKeyDown(e) {
      if (e.key === 'Escape' && onClose) {
        onClose();
      }
    }

    document.addEventListener('keydown', handleKeyDown);
    document.body.style.overflow = 'hidden';

    return () => {
      document.removeEventListener('keydown', handleKeyDown);
      document.body.style.overflow = '';
    };
  }, [open, onClose]);

  if (!open) return null;

  const handleOverlayClick = (e) => {
    if (closeOnOverlay && e.target === e.currentTarget && onClose) {
      onClose();
    }
  };

  return createPortal(
    <div
      className={styles.overlay}
      onClick={handleOverlayClick}
      role="dialog"
      aria-modal="true"
      aria-label={title}
    >
      <div className={`${styles.modal} ${styles[size]}`}>
        {title && (
          <div className={styles.header}>
            <h3 className={styles.title}>{title}</h3>
            {onClose && (
              <button
                type="button"
                className={styles.closeBtn}
                onClick={onClose}
                aria-label="关闭弹窗"
              >
                <Icon name="close" size={18} />
              </button>
            )}
          </div>
        )}
        <div className={styles.body}>
          {children}
        </div>
        {footer && (
          <div className={styles.footer}>
            {footer}
          </div>
        )}
      </div>
    </div>,
    document.body
  );
}
