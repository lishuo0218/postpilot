import styles from './Spinner.module.css';

/**
 * 加载旋转图标
 * @param {Object} props
 * @param {'sm'|'md'|'lg'} [props.size='md'] - 尺寸
 * @param {string} [props.className] - 额外类名
 */
export function Spinner({ size = 'md', className = '' }) {
  return (
    <span
      className={`${styles.spinner} ${styles[size]} ${className}`}
      role="status"
      aria-label="加载中"
    />
  );
}
