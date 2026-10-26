/**
 * 芯片式收件人输入
 *
 * 功能：
 * - 芯片展示已选收件人（可删除）
 * - 输入时实时搜索联系人（下拉建议）
 * - 回车/逗号/Tab 确认输入
 * - 粘贴多邮箱自动拆分
 * - 键盘导航（上下选择建议，Enter 确认）
 * - 通讯录选择器按钮
 *
 * @param {Object} props
 * @param {Array} props.chips 芯片数组 [{ email, name }]
 * @param {Function} props.onChange 芯片变化回调
 * @param {string} [props.label] 标签
 * @param {boolean} [props.showPicker] 是否显示通讯录选择器按钮
 * @param {Function} [props.onOpenPicker] 打开选择器回调
 */

import { useState, useRef, useEffect, useCallback } from 'react';
import { Icon } from './Icon';
import { isValidEmail, debounce } from '../lib/utils';
import { searchContacts } from '../lib/composeApi';
import styles from './RecipientChips.module.css';

export function RecipientChips({
  chips = [],
  onChange,
  label,
  showPicker = true,
  onOpenPicker,
  placeholder = '输入邮箱或搜索联系人',
  inline = false,
}) {
  const [input, setInput] = useState('');
  const [suggestions, setSuggestions] = useState([]);
  const [activeIndex, setActiveIndex] = useState(-1);
  const [showSuggestions, setShowSuggestions] = useState(false);
  const inputRef = useRef(null);
  const containerRef = useRef(null);

  // 防抖搜索联系人
  const debouncedSearch = useCallback(
    debounce(async (keyword) => {
      if (!keyword.trim() || keyword.trim().length < 1) {
        setSuggestions([]);
        return;
      }
      try {
        const contacts = await searchContacts(keyword.trim());
        // 过滤掉已添加的
        const existingEmails = new Set(chips.map((c) => c.email.toLowerCase()));
        setSuggestions(contacts.filter((c) => !existingEmails.has(c.email.toLowerCase())));
      } catch (err) {
        setSuggestions([]);
      }
    }, 250),
    [chips]
  );

  // 输入变化时搜索
  useEffect(() => {
    if (input.trim()) {
      debouncedSearch(input);
      setShowSuggestions(true);
    } else {
      setSuggestions([]);
      setShowSuggestions(false);
    }
    setActiveIndex(-1);
  }, [input, debouncedSearch]);

  // 添加芯片
  const addChip = useCallback((email, name) => {
    const trimmedEmail = email.trim();
    if (!trimmedEmail) return;
    if (!isValidEmail(trimmedEmail)) {
      return false;
    }
    // 去重
    if (chips.some((c) => c.email.toLowerCase() === trimmedEmail.toLowerCase())) {
      return false;
    }
    onChange([...chips, { email: trimmedEmail, name: name || '' }]);
    return true;
  }, [chips, onChange]);

  // 移除芯片
  const removeChip = useCallback((index) => {
    onChange(chips.filter((_, i) => i !== index));
  }, [chips, onChange]);

  // 解析粘贴内容（支持多个邮箱，逗号/分号/换行分隔）
  const parsePastedText = useCallback((text) => {
    const emails = text.split(/[,;\n\r]+/).map((s) => s.trim()).filter(Boolean);
    if (emails.length <= 1) return false;
    // 多个邮箱，批量添加
    const newChips = [...chips];
    const existingEmails = new Set(newChips.map((c) => c.email.toLowerCase()));
    emails.forEach((email) => {
      if (isValidEmail(email) && !existingEmails.has(email.toLowerCase())) {
        newChips.push({ email, name: '' });
        existingEmails.add(email.toLowerCase());
      }
    });
    if (newChips.length > chips.length) {
      onChange(newChips);
      return true;
    }
    return false;
  }, [chips, onChange]);

  // 确认当前输入
  const commitInput = useCallback(() => {
    const trimmed = input.trim();
    if (!trimmed) return;
    if (addChip(trimmed)) {
      setInput('');
      setSuggestions([]);
      setShowSuggestions(false);
    }
  }, [input, addChip]);

  // 键盘事件
  const handleKeyDown = (e) => {
    if (showSuggestions && suggestions.length > 0) {
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        setActiveIndex((prev) => (prev + 1) % suggestions.length);
        return;
      }
      if (e.key === 'ArrowUp') {
        e.preventDefault();
        setActiveIndex((prev) => (prev <= 0 ? suggestions.length - 1 : prev - 1));
        return;
      }
      if (e.key === 'Enter' && activeIndex >= 0) {
        e.preventDefault();
        const contact = suggestions[activeIndex];
        if (addChip(contact.email, contact.name)) {
          setInput('');
          setSuggestions([]);
          setShowSuggestions(false);
        }
        return;
      }
      if (e.key === 'Escape') {
        setShowSuggestions(false);
        setActiveIndex(-1);
        return;
      }
    }

    // 回车或逗号或 Tab 确认输入
    if (e.key === 'Enter' || e.key === ',' || e.key === 'Tab') {
      if (input.trim()) {
        e.preventDefault();
        commitInput();
      }
      return;
    }

    // Backspace 删除最后一个芯片
    if (e.key === 'Backspace' && !input && chips.length > 0) {
      e.preventDefault();
      removeChip(chips.length - 1);
    }
  };

  // 粘贴事件
  const handlePaste = (e) => {
    const text = e.clipboardData.getData('text');
    if (parsePastedText(text)) {
      e.preventDefault();
      setInput('');
    }
  };

  // 选择建议
  const selectSuggestion = (contact) => {
    if (addChip(contact.email, contact.name)) {
      setInput('');
      setSuggestions([]);
      setShowSuggestions(false);
      inputRef.current?.focus();
    }
  };

  // 点击容器聚焦输入框
  const handleContainerClick = () => {
    inputRef.current?.focus();
  };

  const chipsContent = (
    <div className={styles.chipsArea}>
      {chips.map((chip, index) => (
        <span key={index} className={styles.chip}>
          {chip.name ? (
            <span className={styles.chipName}>{chip.name}</span>
          ) : null}
          <span className={styles.chipEmail}>{chip.email}</span>
          <button
            type="button"
            className={styles.chipRemove}
            onClick={(e) => {
              e.stopPropagation();
              removeChip(index);
            }}
            aria-label="移除收件人"
          >
            <Icon name="close" size={12} />
          </button>
        </span>
      ))}
      <div className={styles.inputArea}>
        <input
          ref={inputRef}
          type="text"
          className={styles.input}
          value={input}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={handleKeyDown}
          onPaste={handlePaste}
          onBlur={() => {
            // 延迟关闭，避免点击建议时先失焦
            setTimeout(() => {
              if (!input.trim()) {
                setShowSuggestions(false);
              }
              // 失焦时如果有未确认的输入，尝试添加
              if (input.trim() && isValidEmail(input.trim())) {
                commitInput();
              }
            }, 150);
          }}
          placeholder={chips.length === 0 ? placeholder : ''}
        />
        {showSuggestions && suggestions.length > 0 && (
          <div className={styles.dropdown}>
            {suggestions.map((contact, index) => (
              <button
                key={contact.id || index}
                type="button"
                className={`${styles.suggestion} ${index === activeIndex ? styles.suggestionActive : ''}`}
                onMouseDown={(e) => {
                  e.preventDefault();
                  selectSuggestion(contact);
                }}
                onMouseEnter={() => setActiveIndex(index)}
              >
                <span className={styles.suggestionIcon}>
                  <Icon name="user" size={16} />
                </span>
                <span className={styles.suggestionInfo}>
                  <span className={styles.suggestionName}>{contact.name}</span>
                  <span className={styles.suggestionEmail}>{contact.email}</span>
                </span>
                {contact.company && (
                  <span className={styles.suggestionCompany}>{contact.company}</span>
                )}
              </button>
            ))}
          </div>
        )}
      </div>
    </div>
  );

  // inline 模式：仅渲染芯片+输入区，无边框无 label，供外层容器统一布局
  if (inline) {
    return (
      <div
        className={styles.inlineRoot}
        onClick={handleContainerClick}
        ref={containerRef}
      >
        {chipsContent}
      </div>
    );
  }

  return (
    <div className={styles.wrapper}>
      {label && <span className={styles.label}>{label}</span>}
      <div
        className={styles.container}
        onClick={handleContainerClick}
        ref={containerRef}
      >
        {chipsContent}
        {showPicker && onOpenPicker && (
          <button
            type="button"
            className={styles.pickerBtn}
            onClick={onOpenPicker}
            title="从通讯录选择"
            aria-label="从通讯录选择"
          >
            <Icon name="contacts" size={18} />
          </button>
        )}
      </div>
    </div>
  );
}
