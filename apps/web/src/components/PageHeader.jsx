/**
 * 页面标题栏
 *
 * @param {Object} props
 * @param {string} props.title - 标题
 * @param {string} [props.description] - 描述
 * @param {React.ReactNode} [props.actions] - 右侧操作区
 */

import styles from './PageHeader.module.css';

export function PageHeader({ title, description, actions, className = '' }) {
  return (
    <div className={`${styles.header} ${className}`}>
      <div className={styles.info}>
        <h1 className={styles.title}>{title}</h1>
        {description && <p className={styles.description}>{description}</p>}
      </div>
      {actions && <div className={styles.actions}>{actions}</div>}
    </div>
  );
}
