/**
 * 按钮组件
 *
 * @param {Object} props
 * @param {'primary'|'danger'|'outline'|'ghost'|'subtle'} [props.variant='primary'] - 样式变体
 * @param {'sm'|'md'|'lg'} [props.size='md'] - 尺寸
 * @param {string} [props.icon] - 左侧图标名
 * @param {string} [props.iconRight] - 右侧图标名
 * @param {boolean} [props.loading] - 加载中状态
 * @param {boolean} [props.block] - 占满宽度
 * @param {React.ReactNode} [props.children] - 按钮内容
 */

import { Icon } from './Icon';
import { Spinner } from './Spinner';
import styles from './Button.module.css';

export function Button({
  variant = 'primary',
  size = 'md',
  icon,
  iconRight,
  loading = false,
  block = false,
  disabled = false,
  children,
  className = '',
  ...rest
}) {
  const isDisabled = disabled || loading;
  const classes = [
    styles.btn,
    styles[variant],
    styles[size],
    block ? styles.block : '',
    loading ? styles.loading : '',
    className,
  ].filter(Boolean).join(' ');

  const iconSize = size === 'sm' ? 14 : size === 'lg' ? 18 : 16;

  return (
    <button
      type="button"
      className={classes}
      disabled={isDisabled}
      data-disabled-reason={loading ? '正在处理，请稍候' : undefined}
      {...rest}
    >
      {loading && <Spinner size={size === 'sm' ? 'sm' : 'md'} className={styles.spinner} />}
      {!loading && icon && <Icon name={icon} size={iconSize} />}
      {children && <span className={styles.label}>{children}</span>}
      {!loading && iconRight && <Icon name={iconRight} size={iconSize} />}
    </button>
  );
}
