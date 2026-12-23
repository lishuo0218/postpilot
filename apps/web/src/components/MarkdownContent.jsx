import { memo, useState } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import remarkBreaks from 'remark-breaks';
import { Icon } from './Icon';
import styles from './MarkdownContent.module.css';

/**
 * 递归提取 React 节点中的纯文本（用于复制代码块内容）
 */
function extractText(node) {
  if (node == null) return '';
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(extractText).join('');
  if (node.props && node.props.children !== undefined) {
    return extractText(node.props.children);
  }
  return '';
}

/**
 * 复制文本到剪贴板（优先 Clipboard API，非安全上下文降级 execCommand）
 */
async function copyTextToClipboard(text) {
  if (navigator.clipboard && navigator.clipboard.writeText) {
    await navigator.clipboard.writeText(text);
    return;
  }
  const ta = document.createElement('textarea');
  ta.value = text;
  ta.style.position = 'fixed';
  ta.style.opacity = '0';
  document.body.appendChild(ta);
  ta.select();
  try {
    document.execCommand('copy');
  } finally {
    document.body.removeChild(ta);
  }
}

/**
 * 代码块（pre 覆盖渲染）：语言标签 + 一键复制
 */
function CodeBlock({ children }) {
  const [copied, setCopied] = useState(false);
  const codeEl = Array.isArray(children) ? children[0] : children;
  const langMatch = /language-([\w-]+)/.exec(
    (codeEl && codeEl.props && codeEl.props.className) || ''
  );
  const lang = langMatch ? langMatch[1] : '';
  const raw = extractText(codeEl && codeEl.props && codeEl.props.children).replace(/\n$/, '');

  const handleCopy = async () => {
    try {
      await copyTextToClipboard(raw);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      // 复制失败静默忽略
    }
  };

  return (
    <div className={styles.codeBlock}>
      <div className={styles.codeBlockBar}>
        <span className={styles.codeBlockLang}>{lang || 'code'}</span>
        <button
          type="button"
          className={styles.codeBlockCopy}
          onClick={handleCopy}
          aria-label="复制代码"
        >
          <Icon name={copied ? 'check' : 'copy'} size={12} />
          {copied ? '已复制' : '复制'}
        </button>
      </div>
      <pre className={styles.codeBlockPre} tabIndex={0} role="region" aria-label="代码内容">{children}</pre>
    </div>
  );
}

/**
 * Markdown 渲染器（AI 回复内容 / 思考过程共用）
 *
 * - remark-gfm：表格、删除线、任务列表等扩展语法
 * - remark-breaks：段内单个换行渲染为换行（聊天场景更符合直觉）
 * - pre 覆盖为带复制按钮的代码块；链接新窗口打开
 */
const markdownComponents = {
  pre: ({ node: _node, ...props }) => <CodeBlock {...props} />,
  table: ({ node: _node, ...props }) => (
    <div className={styles.tableViewport} tabIndex={0} role="region" aria-label="数据表格">
      <table {...props} />
    </div>
  ),
  a: ({ node: _node, href, ...props }) => (
    href?.startsWith('#') ? <a {...props} href={href} />
      : <a {...props} href={href} target="_blank" rel="noopener noreferrer" />
  ),
};

export default memo(function MarkdownContent({ content, className, allowImages = true, skipHtml = false }) {
  return (
    <div className={className ? styles.markdown + " " + className : styles.markdown}>
      <ReactMarkdown
        remarkPlugins={[remarkGfm, remarkBreaks]}
        components={markdownComponents}
        disallowedElements={allowImages ? undefined : ['img']}
        skipHtml={skipHtml}
      >
        {content}
      </ReactMarkdown>
    </div>
  );
});
