/**
 * 空状态
 *
 * @param {Object} props
 * @param {string} [props.icon] - 图标名
 * @param {string} [props.title] - 标题
 * @param {string} [props.description] - 描述
 * @param {React.ReactNode} [props.action] - 操作按钮
 */

import { Icon } from './Icon';
import styles from './EmptyState.module.css';

export function EmptyState({ icon = 'inbox', title, description, action, className = '' }) {
  return (
    <div className={`${styles.empty} ${className}`}>
      <div className={styles.iconWrap}>
        <Icon name={icon} size={40} strokeWidth={1.5} />
      </div>
      {title && <h3 className={styles.title}>{title}</h3>}
      {description && <p className={styles.description}>{description}</p>}
      {action && <div className={styles.action}>{action}</div>}
    </div>
  );
}
