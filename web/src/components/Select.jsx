/**
 * 自定义 Select 组件（完全替代原生 <select>）
 *
 * 特性：
 * - 完全自定义下拉组件，用 div + 浮层模拟
 * - 富内容选项：label 可为字符串或 React 节点（图标、副标题、徽章等）
 * - 完整键盘导航：上下箭头切换、Enter 确认、Esc 关闭、Tab 聚焦
 * - 内置搜索过滤：下拉顶部带搜索框，输入关键词过滤选项
 * - 视觉与现有输入框一致：玻璃态背景、4px 聚焦环、相同边框/圆角/内边距
 * - 点击外部关闭、无障碍（aria-* 属性）
 *
 * @param {Object} props
 * @param {Array} props.options 选项数组，每项 { value, label, description?, searchableText? }
 *   - value: 选项值（唯一）
 *   - label: 显示内容（字符串或 React 节点）
 *   - description: 可选，仅在展开的下拉菜单中显示
 *   - searchableText: 可选，搜索时匹配的文本（默认用 label 的字符串形式）
 * @param {string|number} props.value 当前选中的值
 * @param {Function} props.onChange 选择回调 (value) => void
 * @param {string} [props.placeholder] 占位文字（无选中时显示）
 * @param {boolean} [props.invalid] 是否无效（错误态）
 * @param {string} [props.size='md'] 尺寸 'sm' | 'md' | 'lg'
 * @param {boolean} [props.searchable=true] 是否启用搜索过滤
 * @param {string} [props.searchPlaceholder] 搜索框占位文字
 * @param {boolean} [props.disabled] 是否禁用
 * @param {string} [props.className] 自定义类名
 * @param {string} [props.ariaLabel] 无障碍标签
 */
import { useState, useRef, useEffect, useMemo, useCallback } from 'react';
import { Icon } from './Icon';
import styles from './Select.module.css';

export function Select({
  options = [],
  value,
  onChange,
  placeholder = '请选择',
  invalid = false,
  size = 'md',
  searchable = true,
  searchPlaceholder = '搜索...',
  disabled = false,
  className = '',
  ariaLabel,
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [activeIndex, setActiveIndex] = useState(-1);
  // 下拉定位与宽度（智能测量后写入，避免靠底部被裁切 / 富内容被截断）
  const [placement, setPlacement] = useState('bottom'); // 'bottom' | 'top'
  const [dropdownWidth, setDropdownWidth] = useState(null); // null 表示沿用触发器宽度

  const wrapRef = useRef(null);
  const triggerRef = useRef(null);
  const searchRef = useRef(null);
  const listRef = useRef(null);
  const dropdownRef = useRef(null);
  const rafRef = useRef(0);

  // 当前选中项
  const selected = useMemo(
    () => options.find((o) => String(o.value) === String(value)),
    [options, value]
  );

  // 选项的搜索文本
  const getSearchText = useCallback((opt) => {
    if (opt.searchableText) return String(opt.searchableText);
    if (typeof opt.label === 'string') return opt.label;
    // label 是 React 节点时，尝试提取文本（粗略降级）
    return '';
  }, []);

  // 过滤后的选项
  const filtered = useMemo(() => {
    if (!query.trim()) return options;
    const q = query.trim().toLowerCase();
    return options.filter((o) => getSearchText(o).toLowerCase().includes(q));
  }, [options, query, getSearchText]);

  // 打开时聚焦搜索框、重置 query 和 activeIndex
  useEffect(() => {
    if (open) {
      setQuery('');
      // 初始 activeIndex 定位到当前选中项
      const idx = filtered.findIndex((o) => String(o.value) === String(value));
      setActiveIndex(idx >= 0 ? idx : 0);
      // 延迟聚焦搜索框
      requestAnimationFrame(() => {
        searchRef.current?.focus();
      });
    }
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps

  // 智能定位 + 自适应宽度：
  // - 下方空间不足且上方更宽裕时，向上展开
  // - 内容比触发器宽时撑开下拉（受 CSS max-width: 80vw 限制）
  useEffect(() => {
    if (!open) {
      setPlacement('bottom');
      setDropdownWidth(null);
      return;
    }
    const trigger = triggerRef.current;
    if (!trigger) return;

    const measure = () => {
      const rect = trigger.getBoundingClientRect();
      const viewportH = window.innerHeight;
      const spaceBelow = viewportH - rect.bottom;
      const spaceAbove = rect.top;
      const EST_HEIGHT = 340; // 320 max-height + 间距/搜索框余量

      // 下方放不下且上方更宽裕 → 向上
      if (spaceBelow < EST_HEIGHT && spaceAbove > spaceBelow) {
        setPlacement('top');
      } else {
        setPlacement('bottom');
      }

      // 测量内容自然宽度，决定是否撑开下拉
      const dropdown = dropdownRef.current;
      if (dropdown) {
        const triggerWidth = rect.width;
        // 临时切换为 max-content 测量真实宽度
        const prevWidth = dropdown.style.width;
        dropdown.style.width = 'max-content';
        const contentWidth = dropdown.scrollWidth;
        dropdown.style.width = prevWidth;
        if (contentWidth > triggerWidth + 1) {
          // 上限为视口宽度的 80%（与 CSS max-width 一致）
          const maxW = window.innerWidth * 0.8;
          setDropdownWidth(Math.min(contentWidth, maxW));
        } else {
          setDropdownWidth(null);
        }
      }
    };

    // 双 rAF：等下拉挂载完成后再测量
    const raf1 = requestAnimationFrame(() => {
      const raf2 = requestAnimationFrame(measure);
      rafRef.current = raf2;
    });
    rafRef.current = raf1;

    // 滚动/缩放时重新测量
    window.addEventListener('resize', measure);
    window.addEventListener('scroll', measure, true);

    return () => {
      cancelAnimationFrame(rafRef.current);
      window.removeEventListener('resize', measure);
      window.removeEventListener('scroll', measure, true);
    };
  }, [open]);

  // 滚动 activeIndex 到可视区
  useEffect(() => {
    if (!open || activeIndex < 0) return;
    const list = listRef.current;
    if (!list) return;
    const item = list.children[activeIndex];
    if (item) {
      item.scrollIntoView({ block: 'nearest' });
    }
  }, [activeIndex, open]);

  // 点击外部关闭
  useEffect(() => {
    if (!open) return;
    const handleClick = (e) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target)) {
        setOpen(false);
      }
    };
    const handleEscape = (e) => {
      if (e.key === 'Escape') {
        setOpen(false);
        triggerRef.current?.focus();
      }
    };
    document.addEventListener('mousedown', handleClick);
    document.addEventListener('keydown', handleEscape);
    return () => {
      document.removeEventListener('mousedown', handleClick);
      document.removeEventListener('keydown', handleEscape);
    };
  }, [open]);

  // 选中某项
  const selectItem = useCallback(
    (opt) => {
      onChange?.(opt.value);
      setOpen(false);
      triggerRef.current?.focus();
    },
    [onChange]
  );

  // 触发器键盘事件
  const handleTriggerKeyDown = (e) => {
    if (disabled) return;
    if (e.key === 'Enter' || e.key === ' ' || e.key === 'ArrowDown') {
      e.preventDefault();
      setOpen(true);
    }
  };

  // 下拉面板键盘事件（在搜索框或列表上）
  const handlePanelKeyDown = (e) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setActiveIndex((prev) => Math.min(prev + 1, filtered.length - 1));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setActiveIndex((prev) => Math.max(prev - 1, 0));
    } else if (e.key === 'Enter') {
      e.preventDefault();
      if (activeIndex >= 0 && activeIndex < filtered.length) {
        selectItem(filtered[activeIndex]);
      }
    }
  };

  const sizeClass = styles[`size_${size}`] || styles.size_md;
  const wrapClass = [
    styles.wrapper,
    sizeClass,
    invalid ? styles.invalid : '',
    disabled ? styles.disabled : '',
    open ? styles.open : '',
    className,
  ]
    .filter(Boolean)
    .join(' ');

  return (
    <div className={wrapClass} ref={wrapRef}>
      <button
        type="button"
        ref={triggerRef}
        className={styles.trigger}
        onClick={() => !disabled && setOpen((v) => !v)}
        onKeyDown={handleTriggerKeyDown}
        disabled={disabled}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={ariaLabel}
      >
        <span className={styles.triggerContent}>
          {selected ? (
            <span className={styles.selectedLabel}>{selected.label}</span>
          ) : (
            <span className={styles.placeholder}>{placeholder}</span>
          )}
        </span>
        <span className={`${styles.chevron} ${open ? styles.chevronOpen : ''}`}>
          <Icon name="chevronDown" size={14} />
        </span>
      </button>

      {open && (
        <div
          ref={dropdownRef}
          className={`${styles.dropdown} ${placement === 'top' ? styles.dropdownTop : ''}`}
          style={dropdownWidth ? { width: dropdownWidth } : undefined}
        >
          {searchable && options.length > 0 && (
            <div className={styles.searchBox}>
              <Icon name="search" size={13} />
              <input
                ref={searchRef}
                type="text"
                className={styles.searchInput}
                placeholder={searchPlaceholder}
                value={query}
                onChange={(e) => {
                  setQuery(e.target.value);
                  setActiveIndex(0);
                }}
                onKeyDown={handlePanelKeyDown}
              />
              {query && (
                <button
                  type="button"
                  className={styles.searchClear}
                  onClick={() => {
                    setQuery('');
                    searchRef.current?.focus();
                  }}
                  title="清除"
                >
                  <Icon name="close" size={12} />
                </button>
              )}
            </div>
          )}
          <div className={styles.listWrap}>
            {filtered.length === 0 ? (
              <div className={styles.empty}>无匹配项</div>
            ) : (
              <div className={styles.list} ref={listRef} role="listbox">
                {filtered.map((opt, idx) => {
                  const isSelected = String(opt.value) === String(value);
                  const isActive = idx === activeIndex;
                  return (
                    <button
                      key={opt.value}
                      type="button"
                      className={`${styles.option} ${isSelected ? styles.optionSelected : ''} ${isActive ? styles.optionActive : ''}`}
                      onClick={() => selectItem(opt)}
                      onMouseEnter={() => setActiveIndex(idx)}
                      role="option"
                      aria-selected={isSelected}
                    >
                      <span className={styles.optionLabel}>
                        {opt.label}
                        {opt.description && <span className={styles.optionDescription}>{opt.description}</span>}
                      </span>
                      {isSelected && (
                        <span className={styles.optionCheck}>
                          <Icon name="check" size={13} />
                        </span>
                      )}
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

/**
 * 从简单的 {value, label} 数组或字符串数组构建 options
 * 便捷工具函数
 * @param {Array} items
 * @returns {Array} options
 */
export function buildOptions(items) {
  return items.map((item) => {
    if (typeof item === 'string' || typeof item === 'number') {
      return { value: item, label: String(item) };
    }
    return item;
  });
}
