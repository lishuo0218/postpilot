/**
 * SMTP 发件人选择
 *
 * 下拉式选择已配置的 SMTP 账号，展示发件人名称、邮箱、是否默认。
 * 支持加载中、空配置提示（跳转 SMTP 设置页）。
 *
 * @param {Object} props
 * @param {Array} props.configs SMTP 配置数组
 * @param {number|string} props.value 选中的 SMTP 配置 ID
 * @param {Function} props.onChange 选择回调 (id) => void
 * @param {boolean} [props.loading] 是否加载中
 * @param {Function} [props.onManage] 管理按钮回调（跳转 SMTP 设置页）
 */

import { useEffect, useMemo } from 'react';
import { Icon } from './Icon';
import { Spinner } from './Spinner';
import { Select } from './Select';
import styles from './SmtpSelect.module.css';

export function SmtpSelect({ configs = [], value, onChange, loading = false, onManage }) {
  // 默认选中第一个或 is_default 的配置
  useEffect(() => {
    if (!value && configs.length > 0) {
      const defaultConfig = configs.find((c) => c.is_default === 1);
      onChange(defaultConfig ? defaultConfig.id : configs[0].id);
    }
  }, [configs, value, onChange]);

  const selected = useMemo(
    () => configs.find((c) => String(c.id) === String(value)),
    [configs, value]
  );

  // 构建富内容选项：发件人名 + 邮箱 + 默认标记 + SSL 标记
  // 注意：此 useMemo 必须在所有条件 return 之前调用，否则会触发 React #310
  // （Rendered more hooks than during the previous render）
  const options = useMemo(
    () =>
      configs.map((c) => ({
        value: c.id,
        label: (
          <span className={styles.optionContent}>
            <span className={styles.optionMain}>
              <span className={styles.optionName}>
                {c.sender_name || c.username}
              </span>
              {c.is_default === 1 && (
                <span className={styles.optionBadge}>默认</span>
              )}
            </span>
            <span className={styles.optionEmail}>{c.username}</span>
            {c.secure === 1 && (
              <span className={styles.optionSsl}>
                <Icon name="shield" size={10} />
                SSL
              </span>
            )}
          </span>
        ),
        searchableText: `${c.sender_name || ''} ${c.username} ${c.host || ''}`,
      })),
    [configs]
  );

  if (loading) {
    return (
      <div className={styles.wrapper}>
        <div className={styles.loading}>
          <Spinner size="sm" />
          <span>加载发件人配置...</span>
        </div>
      </div>
    );
  }

  if (configs.length === 0) {
    return (
      <div className={styles.wrapper}>
        <div className={styles.empty}>
          <Icon name="alertTriangle" size={16} />
          <span>尚未配置发件人账号</span>
          {onManage && (
            <button type="button" className={styles.manageBtn} onClick={onManage}>
              前往配置
            </button>
          )}
        </div>
      </div>
    );
  }

  return (
    <div className={styles.wrapper}>
      <Select
        options={options}
        value={value}
        onChange={onChange}
        placeholder="选择发件账号"
        searchable={true}
        searchPlaceholder="搜索发件人、邮箱..."
        ariaLabel="选择发件账号"
      />

      {selected && (
        <div className={styles.meta}>
          <span className={styles.metaName}>{selected.name || selected.host}</span>
          <span className={styles.metaDivider}>·</span>
          <span className={styles.metaHost}>{selected.host}:{selected.port}</span>
          {selected.secure === 1 && (
            <>
              <span className={styles.metaDivider}>·</span>
              <span className={styles.metaSecure}>
                <Icon name="shield" size={11} />
                SSL
              </span>
            </>
          )}
        </div>
      )}

      {onManage && (
        <button
          type="button"
          className={styles.manageLink}
          onClick={onManage}
          title="管理发件人配置"
        >
          <Icon name="settings" size={13} />
          管理
        </button>
      )}
    </div>
  );
}
