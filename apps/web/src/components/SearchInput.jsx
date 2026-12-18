/**
 * 搜索输入框
 *
 * 带搜索图标的输入框，支持防抖。
 *
 * @param {Object} props
 * @param {string} props.value - 搜索关键词
 * @param {Function} props.onChange - 值变更回调 (value) => void
 * @param {number} [props.debounce=300] - 防抖延迟（ms）
 * @param {string} [props.placeholder='搜索...'] - 占位文本
 * @param {Function} [props.onSearch] - 回车或防抖触发搜索回调
 */
import { useState, useEffect, useRef, useCallback } from 'react';
import { Icon } from './Icon';
import styles from './SearchInput.module.css';

export function SearchInput({
  value: controlledValue,
  onChange,
  debounce = 300,
  placeholder = '搜索...',
  onSearch,
}) {
  const [inner, setInner] = useState(controlledValue || '');
  const timerRef = useRef(null);
  const isInternal = !onChange; // 无 onChange 时为非受控

  // 外部 value 变化时同步内部
  useEffect(() => {
    if (!isInternal) {
      setInner(controlledValue || '');
    }
  }, [controlledValue, isInternal]);

  const fireChange = useCallback(
    (val) => {
      if (timerRef.current) clearTimeout(timerRef.current);
      timerRef.current = setTimeout(() => {
        if (onChange) onChange(val);
        if (onSearch) onSearch(val);
      }, debounce);
    },
    [debounce, onChange, onSearch]
  );

  const handleChange = (e) => {
    const val = e.target.value;
    setInner(val);
    fireChange(val);
  };

  const handleKeyDown = (e) => {
    if (e.key === 'Enter') {
      if (timerRef.current) clearTimeout(timerRef.current);
      if (onChange) onChange(inner);
      if (onSearch) onSearch(inner);
    }
  };

  const handleClear = () => {
    setInner('');
    if (timerRef.current) clearTimeout(timerRef.current);
    if (onChange) onChange('');
    if (onSearch) onSearch('');
  };

  return (
    <div className={styles.wrap}>
      <Icon name="search" size={15} className={styles.icon} />
      <input
        type="text"
        className={styles.input}
        value={inner}
        onChange={handleChange}
        onKeyDown={handleKeyDown}
        placeholder={placeholder}
      />
      {inner && (
        <button
          type="button"
          className={styles.clearBtn}
          onClick={handleClear}
          aria-label="清除搜索"
        >
          <Icon name="close" size={13} />
        </button>
      )}
    </div>
  );
}
