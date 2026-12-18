/**
 * 徽章/标签
 *
 * 用于状态标记、计数、分类标识等。
 *
 * @param {Object} props
 * @param {string} [props.variant='neutral'] - 颜色变体: neutral|primary|success|warning|danger|info
 * @param {string} [props.size='sm'] - 尺寸: xs|sm
 * @param {boolean} [props.dot=false] - 是否显示圆点前缀
 * @param {React.ReactNode} props.children
 */
import styles from './Badge.module.css';

export function Badge({
  variant = 'neutral',
  size = 'sm',
  dot = false,
  children,
}) {
  return (
    <span
      className={`${styles.badge} ${styles[variant]} ${styles[size]}`}
    >
      {dot && <span className={styles.dot} />}
      {children}
    </span>
  );
}
