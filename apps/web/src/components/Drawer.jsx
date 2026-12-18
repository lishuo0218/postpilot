/**
 * 侧边抽屉
 *
 * 从右侧滑出的面板，用于表单编辑等需要较大空间的操作。
 * 使用 createPortal 渲染到 document.body。
 *
 * @param {Object} props
 * @param {boolean} props.open
 * @param {Function} props.onClose
 * @param {string} [props.title] - 标题
 * @param {React.ReactNode} props.children - 内容
 * @param {React.ReactNode} [props.footer] - 底部操作区
 * @param {'md'|'lg'|'xl'} [props.size='md'] - 宽度: md(480px) / lg(640px) / xl(880px)
 * @param {boolean} [props.closeOnOverlay=true] - 点击遮罩关闭
 */
import { useEffect } from 'react';
import { createPortal } from 'react-dom';
import { Icon } from './Icon';
import styles from './Drawer.module.css';

export function Drawer({
  open,
  onClose,
  title,
  children,
  footer,
  size = 'md',
  closeOnOverlay = true,
}) {
  useEffect(() => {
    if (!open) return;

    function handleKeyDown(e) {
      if (e.key === 'Escape' && onClose) onClose();
    }

    document.addEventListener('keydown', handleKeyDown);
    document.body.style.overflow = 'hidden';

    return () => {
      document.removeEventListener('keydown', handleKeyDown);
      document.body.style.overflow = '';
    };
  }, [open, onClose]);

  if (!open) return null;

  return createPortal(
    <div
      className={styles.overlay}
      onClick={(e) => {
        if (closeOnOverlay && e.target === e.currentTarget && onClose) {
          onClose();
        }
      }}
      role="dialog"
      aria-modal="true"
      aria-label={title}
    >
      <div className={`${styles.drawer} ${styles[size]}`}>
        {title && (
          <header className={styles.header}>
            <h3 className={styles.title}>{title}</h3>
            <button
              type="button"
              className={styles.closeBtn}
              onClick={onClose}
              aria-label="关闭"
            >
              <Icon name="close" size={18} />
            </button>
          </header>
        )}
        <div className={styles.body}>
          {children}
        </div>
        {footer && (
          <footer className={styles.footer}>
            {footer}
          </footer>
        )}
      </div>
    </div>,
    document.body
  );
}
