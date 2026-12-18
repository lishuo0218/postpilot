/**
 * 预览弹窗
 *
 * 支持三种预览模式：
 * - 'body'     正文 HTML 预览：渲染 HtmlEditor 中的 HTML（含变量替换后的最终内容）
 * - 'full'     整封邮件预览：模拟收件人视角，含发件人/收件人/主题/正文/附件
 * - 'template' 模板预览：预览模板本身的 HTML 结构（未替换变量时高亮 {{var}}）
 *
 * 工具栏功能：
 * - 渲染 / 源码 切换
 * - 缩放（50% / 75% / 100% / 125% / 150%）
 * - 复制 HTML
 * - 打印
 *
 * HTML 正文统一通过 HtmlPreview 组件（iframe srcDoc）隔离渲染，
 * 自动高度自适应 + 跟随应用暗色模式。
 *
 * @param {Object} props
 * @param {boolean} props.open
 * @param {Function} props.onClose
 * @param {'body'|'full'|'template'} [props.mode='body']
 * @param {string} [props.html] 正文 HTML（body 模式 / full 模式的正文）
 * @param {string} [props.subject] 主题（full 模式）
 * @param {Object} [props.sender] 发件人 { name, email }
 * @param {Array<{name:string,email:string}>} [props.to] 收件人
 * @param {Array<{name:string,email:string}>} [props.cc] 抄送
 * @param {Array<{name:string,email:string}>} [props.bcc] 密送
 * @param {Array<{name:string,size:number}>} [props.attachments] 附件
 * @param {Object} [props.template] 模板对象 { name, subject, html_content, variables }
 */
import { useState, useMemo, useCallback } from 'react';
import { Modal } from './Modal';
import { Icon } from './Icon';
import { HtmlPreview } from './HtmlPreview';
import { buildEmailDocument } from '../lib/emailDocument';
import { formatFileSize } from '../lib/utils';
import { useToast } from '../lib/useToast';
import styles from './PreviewModal.module.css';

const SCALE_STEPS = [0.5, 0.75, 1, 1.25, 1.5];

export function PreviewModal({
  open,
  onClose,
  mode = 'body',
  html = '',
  subject = '',
  sender,
  to = [],
  cc = [],
  bcc = [],
  attachments = [],
  template,
}) {
  const toast = useToast();
  const [view, setView] = useState('render'); // 'render' | 'source'
  const [scaleIdx, setScaleIdx] = useState(2); // 默认 100%

  const title = mode === 'full' ? '邮件预览' : mode === 'template' ? '模板预览' : '正文预览';
  const scale = SCALE_STEPS[scaleIdx];

  // 根据模式确定要渲染的 HTML
  const renderHtml = useMemo(() => {
    if (mode === 'template' && template) {
      return template.html_content || '';
    }
    return html || '';
  }, [mode, template, html]);

  // 源码视图文本
  const sourceText = useMemo(() => {
    if (mode === 'template' && template) {
      return template.html_content || '';
    }
    return html || '';
  }, [mode, template, html]);

  // 复制 HTML
  const handleCopy = useCallback(async () => {
    try {
      await navigator.clipboard.writeText(sourceText);
      toast.success('已复制 HTML');
    } catch {
      toast.error('复制失败');
    }
  }, [sourceText, toast]);

  // 打印：打开新窗口写入完整文档
  const handlePrint = useCallback(() => {
    const doc = buildEmailDocument(renderHtml, { highlightVars: mode === 'template' });
    const win = window.open('', '_blank', 'width=800,height=600');
    if (!win) {
      toast.error('请允许弹窗以打印');
      return;
    }
    win.document.open();
    win.document.write(doc);
    win.document.close();
    win.focus();
    setTimeout(() => win.print(), 300);
  }, [renderHtml, mode, toast]);

  // 缩放
  const zoomOut = () => setScaleIdx((i) => Math.max(0, i - 1));
  const zoomIn = () => setScaleIdx((i) => Math.min(SCALE_STEPS.length - 1, i + 1));

  return (
    <Modal open={open} onClose={onClose} title={title} size="xl" closeOnOverlay>
      <div className={styles.wrap}>
        {mode === 'full' && (
          <header className={styles.mailHeader}>
            {subject && <h2 className={styles.mailSubject}>{subject}</h2>}
            <div className={styles.metaList}>
              {sender && (
                <MetaRow label="发件人">
                  <span className={styles.personName}>{sender.name || sender.email}</span>
                  {sender.name && sender.email && (
                    <span className={styles.personEmail}>&lt;{sender.email}&gt;</span>
                  )}
                </MetaRow>
              )}
              {to.length > 0 && (
                <MetaRow label="收件人">
                  {to.map((p, i) => (
                    <RecipientTag key={i} person={p} />
                  ))}
                </MetaRow>
              )}
              {cc.length > 0 && (
                <MetaRow label="抄送">
                  {cc.map((p, i) => (
                    <RecipientTag key={i} person={p} />
                  ))}
                </MetaRow>
              )}
              {bcc.length > 0 && (
                <MetaRow label="密送">
                  {bcc.map((p, i) => (
                    <RecipientTag key={i} person={p} />
                  ))}
                </MetaRow>
              )}
            </div>
            {attachments.length > 0 && (
              <div className={styles.attachList}>
                {attachments.map((a, i) => (
                  <div key={i} className={styles.attachItem}>
                    <Icon name="attach" size={14} />
                    <span className={styles.attachName}>{a.name}</span>
                    {a.size != null && (
                      <span className={styles.attachSize}>{formatFileSize(a.size)}</span>
                    )}
                  </div>
                ))}
              </div>
            )}
          </header>
        )}

        {mode === 'template' && template && (
          <header className={styles.tplHeader}>
            <div className={styles.tplName}>
              <Icon name="templates" size={16} />
              <span>{template.name || '未命名模板'}</span>
            </div>
            {template.subject && (
              <div className={styles.tplSubject}>主题：{template.subject}</div>
            )}
            {Array.isArray(template.variables) && template.variables.length > 0 && (
              <div className={styles.tplVars}>
                <span className={styles.tplVarsLabel}>变量：</span>
                {template.variables.map((v) => (
                  <code key={v} className={styles.varChip}>{`{{${v}}}`}</code>
                ))}
              </div>
            )}
          </header>
        )}

        {/* 工具栏 */}
        <div className={styles.toolbar}>
          <div className={styles.tabGroup}>
            <button
              type="button"
              className={`${styles.tabBtn} ${view === 'render' ? styles.tabBtnActive : ''}`}
              onClick={() => setView('render')}
            >
              <Icon name="eye" size={14} />
              渲染
            </button>
            <button
              type="button"
              className={`${styles.tabBtn} ${view === 'source' ? styles.tabBtnActive : ''}`}
              onClick={() => setView('source')}
            >
              <Icon name="code" size={14} />
              源码
            </button>
          </div>

          <div className={styles.toolGroup}>
            {view === 'render' && (
              <div className={styles.zoomGroup}>
                <button
                  type="button"
                  className={styles.iconBtn}
                  onClick={zoomOut}
                  disabled={scaleIdx === 0}
                  data-disabled-reason="已缩至最小比例"
                  aria-label="缩小"
                >
                  <Icon name="minus" size={14} />
                </button>
                <span className={styles.zoomLabel}>{Math.round(scale * 100)}%</span>
                <button
                  type="button"
                  className={styles.iconBtn}
                  onClick={zoomIn}
                  disabled={scaleIdx === SCALE_STEPS.length - 1}
                  data-disabled-reason="已放至最大比例"
                  aria-label="放大"
                >
                  <Icon name="plus" size={14} />
                </button>
              </div>
            )}
            <button
              type="button"
              className={styles.toolBtn}
              onClick={handleCopy}
              data-tooltip="复制 HTML"
            >
              <Icon name="copy" size={14} />
              <span>复制</span>
            </button>
            <button
              type="button"
              className={styles.toolBtn}
              onClick={handlePrint}
              data-tooltip="打印"
            >
              <Icon name="print" size={14} />
              <span>打印</span>
            </button>
          </div>
        </div>

        {/* 内容区 */}
        <div className={styles.content}>
          {view === 'render' ? (
            <HtmlPreview
              html={renderHtml}
              scale={scale}
              highlightVars={mode === 'template'}
              minHeight={320}
              title={title}
            />
          ) : (
            <pre className={styles.source}>{sourceText}</pre>
          )}
        </div>
      </div>
    </Modal>
  );
}

/* ---------- 子组件 ---------- */

function MetaRow({ label, children }) {
  return (
    <div className={styles.metaRow}>
      <span className={styles.metaLabel}>{label}</span>
      <div className={styles.metaValue}>{children}</div>
    </div>
  );
}

function RecipientTag({ person }) {
  return (
    <span className={styles.recipientTag}>
      {person.name ? (
        <>
          <span className={styles.personName}>{person.name}</span>
          {person.email && (
            <span className={styles.personEmail}>&lt;{person.email}&gt;</span>
          )}
        </>
      ) : (
        <span className={styles.personName}>{person.email}</span>
      )}
    </span>
  );
}
