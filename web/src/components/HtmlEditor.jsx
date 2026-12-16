/**
 * HTML 代码编辑器（基于 CodeMirror 6）
 *
 * 功能：
 * - HTML 语法高亮
 * - 行号
 * - 自动缩进
 * - 主题适配设计系统
 * - 工具栏：代码/预览切换、插入常用标签
 * - 受控模式：value + onChange
 *
 * @param {Object} props
 * @param {string} props.value HTML 内容
 * @param {Function} props.onChange 内容变更回调
 * @param {string} [props.placeholder] 占位文字
 * @param {number} [props.minHeight=240] 最小高度
 * @param {boolean} [props.readOnly=false] 只读模式（禁用编辑）
 */
import { useState, useCallback, useMemo } from 'react';
import CodeMirror from '@uiw/react-codemirror';
import { html } from '@codemirror/lang-html';
import { EditorView } from '@codemirror/view';
import { Icon } from './Icon';
import { HtmlPreview } from './HtmlPreview';
import styles from './HtmlEditor.module.css';

// 自定义主题：适配设计系统 tokens
const customTheme = EditorView.theme(
  {
    '&': {
      backgroundColor: 'transparent',
      color: 'var(--text)',
      fontSize: '13px',
      height: '100%',
    },
    '.cm-content': {
      fontFamily: 'var(--font-mono)',
      padding: '12px 0',
      caretColor: 'var(--primary)',
    },
    '.cm-gutters': {
      backgroundColor: 'transparent',
      color: 'var(--text-tertiary)',
      border: 'none',
      paddingRight: '6px',
    },
    '.cm-activeLineGutter': {
      backgroundColor: 'var(--bg-subtle)',
      color: 'var(--text-secondary)',
    },
    '.cm-activeLine': {
      backgroundColor: 'var(--primary-subtle)',
    },
    '.cm-selectionBackground, ::selection': {
      backgroundColor: 'oklch(0.58 0.15 38 / 0.15)',
    },
    '&.cm-focused .cm-selectionBackground, ::selection': {
      backgroundColor: 'oklch(0.58 0.15 38 / 0.2)',
    },
    '.cm-cursor, .cm-dropCursor': {
      borderLeftColor: 'var(--primary)',
      borderLeftWidth: '2px',
    },
    '.cm-matchingBracket': {
      backgroundColor: 'oklch(0.58 0.15 38 / 0.15)',
      color: 'inherit',
      outline: 'none',
    },
    '.cm-lineNumbers .cm-gutterElement': {
      fontSize: '11px',
      padding: '0 8px 0 12px',
    },
    '.cm-scroller': {
      fontFamily: 'var(--font-mono)',
      lineHeight: '1.6',
    },
    '.cm-foldPlaceholder': {
      backgroundColor: 'var(--bg-subtle)',
      border: '1px solid var(--border)',
      color: 'var(--text-tertiary)',
      borderRadius: '3px',
      padding: '0 6px',
      margin: '0 2px',
    },
    '&.cm-focused': {
      outline: 'none',
    },
  },
  { dark: false }
);

// HTML 语法高亮的颜色（通过 highlightTags 比较复杂，这里用简单装饰）
const highlightStyle = EditorView.baseTheme({
  '.tok-tag': { color: 'oklch(0.55 0.15 38)' },
  '.tok-attribute': { color: 'oklch(0.55 0.13 230)' },
  '.tok-string': { color: 'oklch(0.55 0.13 145)' },
  '.tok-comment': { color: 'var(--text-tertiary)', fontStyle: 'italic' },
  '.tok-doctype': { color: 'var(--text-tertiary)' },
});

export function HtmlEditor({ value, onChange, placeholder, minHeight = 240, readOnly = false }) {
  const [mode, setMode] = useState('code'); // 'code' | 'preview'

  // 插入常用 HTML 片段
  const insertSnippet = useCallback(
    (snippet) => {
      const newValue = value ? value + '\n' + snippet : snippet;
      onChange(newValue);
    },
    [value, onChange]
  );

  const snippets = useMemo(
    () => [
      { label: '段落', icon: 'edit', code: '<p>段落文本</p>' },
      { label: '标题', icon: 'edit', code: '<h2>标题</h2>' },
      { label: '链接', icon: 'link', code: '<a href="https://">链接文本</a>' },
      { label: '列表', icon: 'edit', code: '<ul>\n  <li>项 1</li>\n  <li>项 2</li>\n</ul>' },
      { label: '图片', icon: 'image', code: '<img src="" alt="描述" />' },
      { label: '表格', icon: 'edit', code: '<table>\n  <tr><th>表头</th></tr>\n  <tr><td>单元格</td></tr>\n</table>' },
    ],
    []
  );

  return (
    <div className={styles.wrapper}>
      <div className={styles.toolbar}>
        <div className={styles.toolbarLeft}>
          <button
            type="button"
            className={`${styles.tabBtn} ${mode === 'code' ? styles.tabBtnActive : ''}`}
            onClick={() => setMode('code')}
          >
            <Icon name="code" size={14} />
            代码
          </button>
          <button
            type="button"
            className={`${styles.tabBtn} ${mode === 'preview' ? styles.tabBtnActive : ''}`}
            onClick={() => setMode('preview')}
          >
            <Icon name="eye" size={14} />
            预览
          </button>
        </div>

        {mode === 'code' && !readOnly && (
          <div className={styles.toolbarRight}>
            {snippets.map((s) => (
              <button
                key={s.label}
                type="button"
                className={styles.snippetBtn}
                onClick={() => insertSnippet(s.code)}
                data-tooltip={`插入${s.label}`}
              >
                <Icon name={s.icon} size={13} />
                {s.label}
              </button>
            ))}
          </div>
        )}
      </div>

      <div className={styles.editorArea} style={{ minHeight }}>
        {mode === 'code' ? (
          <CodeMirror
            value={value || ''}
            onChange={onChange}
            theme={customTheme}
            extensions={[
              html(),
              highlightStyle,
              EditorView.lineWrapping,
              ...(readOnly ? [EditorView.editable.of(false)] : []),
            ]}
            placeholder={placeholder || '在此输入 HTML 正文...'}
            basicSetup={{
              lineNumbers: true,
              highlightActiveLine: !readOnly,
              highlightActiveLineGutter: !readOnly,
              foldGutter: false,
              autocompletion: !readOnly,
              bracketMatching: !readOnly,
              closeBrackets: !readOnly,
              indentOnInput: !readOnly,
              syntaxHighlighting: true,
            }}
            height="100%"
            style={{ height: '100%' }}
          />
        ) : (
          <div className={styles.preview}>
            {value ? (
              <HtmlPreview
                html={value}
                minHeight={minHeight}
                title="正文预览"
              />
            ) : (
              <div className={styles.previewEmpty}>
                <Icon name="eye" size={32} />
                <p>暂无内容可预览</p>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
