/**
 * 卡片容器
 *
 * 设计原则（来自 impeccable skill）：
 * - 卡片不是默认答案，只在真正需要时使用
 * - 禁止嵌套卡片
 * - hover 效果需显式开启
 *
 * @param {Object} props
 * @param {'default'|'compact'|'none'} [props.padding='default'] - 内边距
 * @param {boolean} [props.hover=false] - 是否启用 hover 阴影
 * @param {boolean} [props.border=true] - 是否显示边框
 */

import styles from './Card.module.css';

export function Card({
  padding = 'default',
  hover = false,
  border = true,
  as: Tag = 'div',
  className = '',
  children,
  ...rest
}) {
  const classes = [
    styles.card,
    styles[`pad_${padding}`],
    hover ? styles.hover : '',
    border ? styles.bordered : '',
    className,
  ].filter(Boolean).join(' ');

  return (
    <Tag className={classes} {...rest}>
      {children}
    </Tag>
  );
}

/**
 * 卡片头部
 */
export function CardHeader({ className = '', children, ...rest }) {
  return (
    <div className={`${styles.header} ${className}`} {...rest}>
      {children}
    </div>
  );
}

/**
 * 卡片标题
 */
export function CardTitle({ className = '', children, ...rest }) {
  return (
    <h3 className={`${styles.title} ${className}`} {...rest}>
      {children}
    </h3>
  );
}

/**
 * 卡片底部
 */
export function CardFooter({ className = '', children, ...rest }) {
  return (
    <div className={`${styles.footer} ${className}`} {...rest}>
      {children}
    </div>
  );
}
