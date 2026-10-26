/**
 * 表单组件
 *
 * FormField: 包裹 label + 控件 + hint/error
 * Input / Textarea / Select: 基础表单控件
 */

import { useMemo } from 'react';
import { Select as CustomSelect } from './Select';
import styles from './FormField.module.css';

/**
 * 表单字段容器
 * @param {Object} props
 * @param {string} [props.label] - 标签
 * @param {string} [props.hint] - 提示文字
 * @param {boolean} [props.required] - 是否必填
 * @param {string} [props.error] - 错误信息
 */
export function FormField({ label, hint, required, error, children, className = '' }) {
  return (
    <div className={`${styles.field} ${className}`}>
      {label && (
        <label className={styles.label}>
          {label}
          {required && <span className={styles.required} aria-hidden="true">*</span>}
        </label>
      )}
      {children}
      {error ? (
        <p className={styles.error}>{error}</p>
      ) : hint ? (
        <p className={styles.hint}>{hint}</p>
      ) : null}
    </div>
  );
}

/**
 * 文本输入框
 */
export function Input({ invalid = false, size = 'md', className = '', ...rest }) {
  const classes = [
    styles.control,
    styles[`size_${size}`],
    invalid ? styles.invalid : '',
    className,
  ].filter(Boolean).join(' ');
  return <input className={classes} {...rest} />;
}

/**
 * 多行文本框
 */
export function Textarea({ invalid = false, className = '', ...rest }) {
  const classes = [
    styles.control,
    styles.textarea,
    invalid ? styles.invalid : '',
    className,
  ].filter(Boolean).join(' ');
  return <textarea className={classes} {...rest} />;
}

/**
 * 下拉选择框（基于自定义 Select 组件，保持原生 <option> children API 兼容）
 */
export function Select({ invalid = false, size = 'md', className = '', children, ...rest }) {
  // 把 children 中的 <option> 解析成 options 数组，传给自定义 Select
  const options = useMemo(() => {
    const arr = Array.isArray(children) ? children : [children];
    return arr
      .filter(Boolean)
      .map((child) => {
        if (child && child.type === 'option') {
          return {
            value: child.props.value,
            label: child.props.children,
          };
        }
        return null;
      })
      .filter(Boolean);
  }, [children]);

  return (
    <CustomSelect
      options={options}
      invalid={invalid}
      size={size}
      className={className}
      {...rest}
    />
  );
}

/**
 * 表单行（横向排列多个字段）
 */
export function FormRow({ children, className = '' }) {
  return <div className={`${styles.row} ${className}`}>{children}</div>;
}
