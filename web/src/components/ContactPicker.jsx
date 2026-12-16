/**
 * 通讯录选择器模态框
 *
 * 功能：
 * - 按分组浏览联系人
 * - 搜索联系人
 * - 多选联系人（已选高亮、右上角显示已选数量）
 * - 已选联系人可移除
 * - 确认后回调返回选中的联系人列表
 *
 * @param {Object} props
 * @param {boolean} props.open 是否打开
 * @param {Function} props.onClose 关闭回调
 * @param {Function} props.onConfirm 确认回调 (contacts) => void
 * @param {Array} [props.selected] 已选中的联系人 [{ email, name }]
 * @param {Array} [props.groups] 联系人分组
 * @param {Array} [props.contacts] 当前分组下的联系人列表
 * @param {number} [props.activeGroupId] 当前分组 ID
 * @param {Function} [props.onGroupChange] 切换分组回调 (groupId) => void
 * @param {string} [props.searchKeyword] 搜索关键词
 * @param {Function} [props.onSearchChange] 搜索回调 (keyword) => void
 * @param {boolean} [props.loading] 加载中
 */
import { useState, useEffect, useMemo, useCallback } from 'react';
import { Modal } from './Modal';
import { Icon } from './Icon';
import { Spinner } from './Spinner';
import styles from './ContactPicker.module.css';

export function ContactPicker({
  open,
  onClose,
  onConfirm,
  selected = [],
  groups = [],
  contacts = [],
  activeGroupId,
  onGroupChange,
  searchKeyword = '',
  onSearchChange,
  loading = false,
}) {
  const [internalSelected, setInternalSelected] = useState([]);

  // 同步外部已选到内部状态
  useEffect(() => {
    if (open) {
      setInternalSelected(selected);
    }
  }, [open, selected]);

  // 已选邮箱集合（用于快速判断）
  const selectedEmails = useMemo(
    () => new Set(internalSelected.map((c) => c.email.toLowerCase())),
    [internalSelected]
  );

  // 切换选择
  const toggleSelect = useCallback((contact) => {
    const email = contact.email.toLowerCase();
    setInternalSelected((prev) => {
      if (selectedEmails.has(email)) {
        return prev.filter((c) => c.email.toLowerCase() !== email);
      }
      return [...prev, { email: contact.email, name: contact.name || '' }];
    });
  }, [selectedEmails]);

  // 移除已选
  const removeSelected = useCallback((email) => {
    setInternalSelected((prev) => prev.filter((c) => c.email !== email));
  }, []);

  // 确认
  const handleConfirm = () => {
    onConfirm?.(internalSelected);
    onClose?.();
  };

  // 清空已选
  const clearSelected = () => setInternalSelected([]);

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="从通讯录选择"
      size="lg"
      footer={
        <div className={styles.footer}>
          <div className={styles.footerLeft}>
            {internalSelected.length > 0 && (
              <button type="button" className={styles.clearBtn} onClick={clearSelected}>
                清空已选
              </button>
            )}
          </div>
          <div className={styles.footerRight}>
            <span className={styles.selectedCount}>
              已选 {internalSelected.length} 人
            </span>
            <button type="button" className={styles.cancelBtn} onClick={onClose}>
              取消
            </button>
            <button
              type="button"
              className={styles.confirmBtn}
              onClick={handleConfirm}
              disabled={internalSelected.length === 0}
              data-disabled-reason="请先选择至少一位联系人"
            >
              <Icon name="check" size={14} />
              确定
            </button>
          </div>
        </div>
      }
    >
      <div className={styles.layout}>
        {/* 左侧分组 */}
        <aside className={styles.sidebar}>
          <button
            type="button"
            className={`${styles.groupItem} ${!activeGroupId && !searchKeyword ? styles.groupItemActive : ''}`}
            onClick={() => onGroupChange?.(null)}
          >
            <Icon name="contacts" size={14} />
            <span>全部联系人</span>
          </button>
          {groups.map((g) => (
            <button
              key={g.id}
              type="button"
              className={`${styles.groupItem} ${activeGroupId === g.id ? styles.groupItemActive : ''}`}
              onClick={() => onGroupChange?.(g.id)}
            >
              <Icon name="folder" size={14} />
              <span className={styles.groupName}>{g.name}</span>
              {g.contact_count != null && (
                <span className={styles.groupCount}>{g.contact_count}</span>
              )}
            </button>
          ))}
        </aside>

        {/* 右侧主区 */}
        <div className={styles.main}>
          {/* 搜索框 */}
          <div className={styles.searchWrap}>
            <span className={styles.searchIcon}>
              <Icon name="search" size={14} />
            </span>
            <input
              type="text"
              className={styles.searchInput}
              placeholder="搜索姓名、邮箱、公司..."
              value={searchKeyword}
              onChange={(e) => onSearchChange?.(e.target.value)}
            />
            {searchKeyword && (
              <button
                type="button"
                className={styles.searchClear}
                aria-label="清空搜索"
                onClick={() => onSearchChange?.('')}
              >
                <Icon name="close" size={12} />
              </button>
            )}
          </div>

          {/* 已选预览 */}
          {internalSelected.length > 0 && (
            <div className={styles.selectedBar}>
              <div className={styles.selectedChips}>
                {internalSelected.slice(0, 8).map((c) => (
                  <span key={c.email} className={styles.selectedChip}>
                    {c.name || c.email}
                    <button
                      type="button"
                      className={styles.chipRemove}
                      onClick={() => removeSelected(c.email)}
                      aria-label="移除"
                    >
                      <Icon name="close" size={10} />
                    </button>
                  </span>
                ))}
                {internalSelected.length > 8 && (
                  <span className={styles.moreChip}>+{internalSelected.length - 8}</span>
                )}
              </div>
            </div>
          )}

          {/* 联系人列表 */}
          <div className={styles.listArea}>
            {loading ? (
              <div className={styles.loadingState}>
                <Spinner size="md" />
                <span>加载联系人...</span>
              </div>
            ) : contacts.length === 0 ? (
              <div className={styles.emptyState}>
                <Icon name="contacts" size={36} />
                <p>暂无联系人</p>
              </div>
            ) : (
              <ul className={styles.contactList}>
                {contacts.map((c) => {
                  const isSelected = selectedEmails.has(c.email.toLowerCase());
                  return (
                    <li key={c.id}>
                      <button
                        type="button"
                        className={`${styles.contactItem} ${isSelected ? styles.contactItemSelected : ''}`}
                        onClick={() => toggleSelect(c)}
                      >
                        <span className={styles.contactAvatar}>
                          <Icon name="user" size={14} />
                        </span>
                        <div className={styles.contactInfo}>
                          <div className={styles.contactNameRow}>
                            <span className={styles.contactName}>{c.name || '(未命名)'}</span>
                            {c.company && (
                              <span className={styles.contactCompany}>{c.company}</span>
                            )}
                          </div>
                          <span className={styles.contactEmail}>{c.email}</span>
                        </div>
                        <span className={`${styles.checkbox} ${isSelected ? styles.checkboxChecked : ''}`}>
                          {isSelected && <Icon name="check" size={11} />}
                        </span>
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        </div>
      </div>
    </Modal>
  );
}
