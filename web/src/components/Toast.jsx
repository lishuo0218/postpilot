/**
 * Toast 全局通知
 *
 * 用法：
 *   const toast = useToast();
 *   toast.success('保存成功');
 *   toast.error('发送失败');
 *   toast.info('提示信息');
 */

import { createContext, useContext, useState, useCallback, useRef } from 'react';
import { Icon } from './Icon';
import styles from './Toast.module.css';

const ToastContext = createContext(null);

let idCounter = 0;

export function ToastProvider({ children }) {
  const [toasts, setToasts] = useState([]);
  const timersRef = useRef({});

  const remove = useCallback((id) => {
    // 先标记退出动画，延迟移除
    setToasts((prev) => prev.map((t) => t.id === id ? { ...t, leaving: true } : t));
    setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== id));
      delete timersRef.current[id];
    }, 250);
  }, []);

  const show = useCallback((message, type = 'info', duration = 3000) => {
    const id = ++idCounter;
    setToasts((prev) => [...prev, { id, message, type, leaving: false }]);

    if (duration > 0) {
      timersRef.current[id] = setTimeout(() => remove(id), duration);
    }
    return id;
  }, [remove]);

  const toast = {
    show,
    success: (msg, duration) => show(msg, 'success', duration),
    error: (msg, duration) => show(msg, 'error', duration),
    info: (msg, duration) => show(msg, 'info', duration),
    warning: (msg, duration) => show(msg, 'warning', duration),
    remove,
  };

  return (
    <ToastContext.Provider value={toast}>
      {children}
      <ToastContainer toasts={toasts} onClose={remove} />
    </ToastContext.Provider>
  );
}

function ToastContainer({ toasts, onClose }) {
  return (
    <div className={styles.container} aria-live="polite" aria-atomic="true">
      {toasts.map((t) => (
        <ToastItem key={t.id} toast={t} onClose={onClose} />
      ))}
    </div>
  );
}

function ToastItem({ toast, onClose }) {
  const iconName = {
    success: 'check',
    error: 'alert',
    info: 'info',
    warning: 'alertTriangle',
  }[toast.type] || 'info';

  return (
    <div
      className={`${styles.toast} ${styles[toast.type]} ${toast.leaving ? styles.leaving : styles.entering}`}
      role="alert"
    >
      <span className={styles.icon}>
        <Icon name={iconName} size={18} />
      </span>
      <span className={styles.message}>{toast.message}</span>
      <button
        type="button"
        className={styles.closeBtn}
        onClick={() => onClose(toast.id)}
        aria-label="关闭通知"
      >
        <Icon name="close" size={14} />
      </button>
    </div>
  );
}

export function useToast() {
  const ctx = useContext(ToastContext);
  if (!ctx) {
    throw new Error('useToast 必须在 ToastProvider 内使用');
  }
  return ctx;
}
