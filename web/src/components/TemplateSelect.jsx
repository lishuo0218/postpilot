/**
 * 模板选择 + 变量字段
 *
 * 功能：
 * - 下拉选择已保存的邮件模板
 * - 选中后自动扫描模板中的 {{varName}} 占位符
 * - 动态生成变量输入表单
 * - 用户填完后将变量值替换到正文
 * - 显示模板主题预览
 * - 支持清空模板选择
 *
 * @param {Object} props
 * @param {Array} props.templates 模板列表
 * @param {number|string} [props.value] 当前选中的模板 ID
 * @param {Function} props.onChange 选择回调 (template) => void
 *   - template: { id, name, subject, html_content, variables, filledVariables }
 * @param {Object} [props.filledVariables] 已填写的变量值
 * @param {Function} [props.onVariablesChange] 变量值变化回调 (vars) => void
 * @param {boolean} [props.loading] 加载中
 */
import { useState, useEffect, useMemo, useCallback } from 'react';
import { Icon } from './Icon';
import { Spinner } from './Spinner';
import { HtmlPreview } from './HtmlPreview';
import { Select } from './Select';
import { replaceTemplateVariables } from '../lib/utils';
import styles from './TemplateSelect.module.css';

/**
 * 扫描 HTML 模板中的 {{varName}} 占位符
 * @param {string} html
 * @returns {Array<string>} 变量名数组（去重）
 */
function extractVariables(html) {
  if (!html) return [];
  const matches = html.match(/\{\{\s*([a-zA-Z_][\w-]*)\s*\}\}/g) || [];
  const names = new Set();
  matches.forEach((m) => {
    const name = m.replace(/^\{\{\s*/, '').replace(/\s*\}\}$/, '').trim();
    if (name) names.add(name);
  });
  return Array.from(names);
}

export function TemplateSelect({
  templates = [],
  value,
  onChange,
  filledVariables = {},
  onVariablesChange,
  loading = false,
}) {
  const [previewOpen, setPreviewOpen] = useState(false);

  // 当前选中的模板
  const selectedTemplate = useMemo(
    () => templates.find((t) => String(t.id) === String(value)),
    [templates, value]
  );

  // 当前模板包含的变量（排除 content，因为 content 由正文编辑区独立处理）
  const variables = useMemo(
    () =>
      selectedTemplate
        ? extractVariables(selectedTemplate.html_content).filter((v) => v !== 'content')
        : [],
    [selectedTemplate]
  );

  // 模板选择（新 Select 组件回调，直接传 value）
  const handleSelect = (id) => {
    if (!id) {
      onChange(null);
      onVariablesChange?.({});
      return;
    }
    const tpl = templates.find((t) => String(t.id) === String(id));
    if (tpl) {
      onChange(tpl);
      // 切换模板时清空变量值
      onVariablesChange?.({});
    }
  };

  // 构建 options（含"不使用模板"选项）
  const options = useMemo(
    () => [
      { value: '', label: '不使用模板' },
      ...templates.map((t) => ({
        value: t.id,
        label: (
          <span className={styles.tplOption}>
            <span className={styles.tplOptionName}>{t.name}</span>
            {t.subject && <span className={styles.tplOptionSubject}>{t.subject}</span>}
          </span>
        ),
        searchableText: `${t.name} ${t.subject || ''}`,
      })),
    ],
    [templates]
  );

  // 变量值变更
  const handleVarChange = useCallback(
    (name, val) => {
      const next = { ...filledVariables, [name]: val };
      onVariablesChange?.(next);
    },
    [filledVariables, onVariablesChange]
  );

  // 应用模板：将变量替换到模板 HTML
  const appliedHtml = useMemo(() => {
    if (!selectedTemplate) return '';
    return replaceTemplateVariables(selectedTemplate.html_content, filledVariables);
  }, [selectedTemplate, filledVariables]);

  if (loading) {
    return (
      <div className={styles.wrapper}>
        <div className={styles.loading}>
          <Spinner size="sm" />
          <span>加载模板...</span>
        </div>
      </div>
    );
  }

  return (
    <div className={styles.wrapper}>
      <div className={styles.selectRow}>
        <div className={styles.selectWrap}>
          <Select
            options={options}
            value={value || ''}
            onChange={handleSelect}
            searchable={true}
            searchPlaceholder="搜索模板..."
            ariaLabel="选择邮件模板"
          />
        </div>

        {selectedTemplate && (
          <button
            type="button"
            className={styles.previewBtn}
            onClick={() => setPreviewOpen((v) => !v)}
            title={previewOpen ? '收起预览' : '展开预览'}
          >
            <Icon name={previewOpen ? 'eyeOff' : 'eye'} size={14} />
            {previewOpen ? '收起' : '预览'}
          </button>
        )}
      </div>

      {selectedTemplate && (
        <>
          {selectedTemplate.subject && (
            <div className={styles.subjectPreview}>
              <Icon name="mail" size={13} />
              <span className={styles.subjectLabel}>主题：</span>
              <span className={styles.subjectText}>{selectedTemplate.subject}</span>
            </div>
          )}

          {variables.length > 0 && (
            <div className={styles.variablesSection}>
              <div className={styles.variablesHeader}>
                <Icon name="variables" size={14} />
                <span>模板变量（{variables.length}）</span>
              </div>
              <div className={styles.variablesGrid}>
                {variables.map((name) => (
                  <div key={name} className={styles.variableField}>
                    <label className={styles.varLabel}>{'{{' + name + '}}'}</label>
                    <input
                      type="text"
                      className={styles.varInput}
                      value={filledVariables[name] || ''}
                      onChange={(e) => handleVarChange(name, e.target.value)}
                      placeholder={'输入 ' + name + ' 的值'}
                    />
                  </div>
                ))}
              </div>
              <p className={styles.variablesHint}>
                填写变量后将自动替换到正文对应位置
              </p>
            </div>
          )}

          {previewOpen && (
            <div className={styles.previewBox}>
              <div className={styles.previewHeader}>
                <span>模板预览（已应用变量）</span>
                <button
                  type="button"
                  className={styles.copyBtn}
                  onClick={() => {
                    navigator.clipboard?.writeText(appliedHtml);
                  }}
                  title="复制 HTML"
                >
                  <Icon name="copy" size={13} />
                </button>
              </div>
              <HtmlPreview
                html={appliedHtml}
                minHeight={120}
                title="模板预览"
              />
            </div>
          )}
        </>
      )}
    </div>
  );
}

// 暴露工具函数供外部使用（如应用模板到正文）
export { extractVariables, replaceTemplateVariables };
