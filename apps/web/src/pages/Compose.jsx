import { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { useNavigate } from 'react-router-dom';
import { Maximize2, Minimize2, Minus, Paperclip, Trash2, X, Files, Clock, Eye, WandSparkles } from 'lucide-react'
import { useWorkspace } from '../lib/workspace'
import { ConfirmDialog } from '../components/ConfirmDialog'
import { escapeHtml } from '../lib/utils'
import { Button } from '../components/Button';
import { Icon } from '../components/Icon';

import { SmtpSelect } from '../components/SmtpSelect';
import { RecipientChips } from '../components/RecipientChips';
import { HtmlEditor } from '../components/LazyEditor';
import { TemplateSelect } from '../components/TemplateSelect';
import { AttachmentList } from '../components/AttachmentList';
import { ContactPicker } from '../components/ContactPicker';
import { AiAssistant } from '../components/AiAssistant';
import { PreviewModal } from '../components/PreviewModal';
import { useToast } from '../lib/useToast';
import {
  fetchSmtpConfigs,
  fetchTemplates,
  fetchContactGroups,
  fetchAllContacts,
  searchContacts,
  sendEmail,
  scheduleEmail,
} from '../lib/composeApi';
import { replaceTemplateVariables } from '../lib/utils';
import styles from './Compose.module.css';

/* ---------- AI 侧栏宽度配置 ---------- */
const AI_RAIL_DEFAULT = 400;
const AI_RAIL_MIN = 320;
const AI_RAIL_MAX = 560;
const AI_RAIL_WIDTH_KEY = 'compose_ai_rail_width';
// 文本类附件扩展名（内容可提取为纯文本，供 AI 上下文使用）
const ATTACHMENT_TEXT_EXT = /\.(txt|csv|md|log|json)$/i;

export default function ComposePage({ draft, full, onSave, onClose, onMinimize }) {
  const { removeDraft } = useWorkspace()
  const [expanded, expand] = useState(full)
  const [tool, setTool] = useState(draft.template ? 'template' : '')
  const [confirm, setConfirm] = useState('')
  const [missing, setMissing] = useState(draft.files?.length ? [] : draft.fileNames || [])
  const [plain, setPlain] = useState(draft.plain ?? !draft.body)
  const [plainText, setPlainText] = useState(draft.plainText || '')
  const navigate = useNavigate();

  const toast = useToast();

  /* ---------- 数据加载 ---------- */
  const [smtpConfigs, setSmtpConfigs] = useState([]);
  const [smtpLoading, setSmtpLoading] = useState(true);
  const [templates, setTemplates] = useState([]);
  const [templatesLoading, setTemplatesLoading] = useState(true);

  /* ---------- 表单状态 ---------- */
  const [smtpValue, setSmtpValue] = useState(draft.smtpConfigId || '');
  const [toChips, setToChips] = useState(draft.to || []);
  const [ccChips, setCcChips] = useState(draft.cc || []);
  const [bccChips, setBccChips] = useState(draft.bcc || []);
  const [showCc, setShowCc] = useState(!!draft.cc?.length);
  const [showBcc, setShowBcc] = useState(!!draft.bcc?.length);
  const [subject, setSubject] = useState(draft.subject || '');
  const [body, setBody] = useState(draft.body || '')
  const [quote, setQuote] = useState(draft.quote || '')
  const outgoing = body + (quote ? '<br><br>' + quote : '')

  /* ---------- 模板 ---------- */
  const [templateValue, setTemplateValue] = useState(draft.template?.id || '');
  const [selectedTemplate, setSelectedTemplate] = useState(draft.template || null);
  const [filledVariables, setFilledVariables] = useState(draft.variables || {});

  /* ---------- 附件 ---------- */
  const [attachments, setAttachments] = useState(draft.files || []);
  // 文本类附件的内容提取缓存（key: name:size:lastModified → 提取文本），供 AI 上下文使用
  const [attachmentTexts, setAttachmentTexts] = useState({});

  /* ---------- 发送 ---------- */
  const [sending, setSending] = useState(false);
  const [scheduleMode, setScheduleMode] = useState(!!draft.scheduleMode);
  const [scheduledAt, setScheduledAt] = useState(draft.scheduledAt || '');

  /* ---------- 弹窗 ---------- */
  const [aiOpen, setAiOpen] = useState(!!draft.ai);
  // AI 侧栏宽度：可拖拽调整（320~560px），记忆到 localStorage，双击拖拽条恢复默认
  const [aiRailWidth, setAiRailWidth] = useState(() => {
    const stored = Number(localStorage.getItem('compose_ai_rail_width'));
    return Number.isFinite(stored) && stored >= AI_RAIL_MIN && stored <= AI_RAIL_MAX
      ? stored
      : AI_RAIL_DEFAULT;
  });
  const aiDraggingRef = useRef(false);
  const [contactPickerOpen, setContactPickerOpen] = useState(false);
  const [contactPickerField, setContactPickerField] = useState('to'); // 'to' | 'cc' | 'bcc'
  const [previewOpen, setPreviewOpen] = useState(false);
  const [previewMode, setPreviewMode] = useState('body');

  /* ---------- 联系人选择器数据 ---------- */
  const [contactGroups, setContactGroups] = useState([]);
  const [pickerContacts, setPickerContacts] = useState([]);
  const [pickerGroupId, setPickerGroupId] = useState('');
  const [pickerKeyword, setPickerKeyword] = useState('');
  const [pickerLoading, setPickerLoading] = useState(false);

  /* ---------- 初始加载 ---------- */
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const [configs, tpls] = await Promise.all([
          fetchSmtpConfigs(),
          fetchTemplates(),
        ]);
        if (cancelled) return;
        setSmtpConfigs(configs);
        setTemplates(tpls);
      } catch (err) {
        if (!cancelled) toast.error(err.message || '加载数据失败');
      } finally {
        if (!cancelled) {
          setSmtpLoading(false);
          setTemplatesLoading(false);
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [toast]);

  const scrollRef = useRef(null)
  useEffect(() => {
    if (tool === 'template') scrollRef.current.scrollTop = 0
    else if (tool === 'files' || scheduleMode) scrollRef.current.scrollTop = scrollRef.current.scrollHeight
  }, [tool, scheduleMode])

  /* ---------- AI 侧栏宽度：持久化 ---------- */
  useEffect(() => {
    localStorage.setItem(AI_RAIL_WIDTH_KEY, String(aiRailWidth));
  }, [aiRailWidth]);

  /* ---------- AI 侧栏宽度：拖拽调整 ---------- */
  // 侧栏贴视口右边缘，宽度 = 视口宽度 - 鼠标 X 坐标
  const startAiRailDrag = useCallback((e) => {
    e.preventDefault();
    aiDraggingRef.current = true;
    document.body.style.cursor = 'col-resize';
    document.body.style.userSelect = 'none';

    const onMove = (ev) => {
      setAiRailWidth(
        Math.min(AI_RAIL_MAX, Math.max(AI_RAIL_MIN, window.innerWidth - ev.clientX))
      );
    };
    const onUp = () => {
      aiDraggingRef.current = false;
      document.body.style.cursor = '';
      document.body.style.userSelect = '';
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  }, []);

  // 双击拖拽条恢复默认宽度
  const resetAiRailWidth = useCallback(() => {
    setAiRailWidth(AI_RAIL_DEFAULT);
  }, []);

  function store(close) {
    if (sending) return
    if (toChips.length || ccChips.length || bccChips.length || body || subject || selectedTemplate || attachments.length || missing.length) {
      onSave({ id: draft.id, to: toChips, cc: ccChips, bcc: bccChips, body, quote, subject, plain, plainText,
        smtpConfigId: smtpValue, template: selectedTemplate, variables: filledVariables,
        files: attachments, fileNames: [...missing, ...attachments.map(f => f.name)], scheduledAt, scheduleMode })
      if (close) toast.info('草稿已保存在当前标签页')
    }
    else if (close) removeDraft(draft.id)
    if (close) onClose()
    else onMinimize()
  }
  function manage(path) {
    store(false)
    navigate(path)
  }

  /* ---------- 联系人选择器：分组加载 ---------- */
  useEffect(() => {
    if (!contactPickerOpen) return;
    if (contactGroups.length === 0) {
      fetchContactGroups()
        .then(setContactGroups)
        .catch(() => {});
    }
  }, [contactPickerOpen, contactGroups.length]);

  /* ---------- 联系人选择器：联系人加载 ---------- */
  useEffect(() => {
    if (!contactPickerOpen) return;
    let cancelled = false;
    setPickerLoading(true);
    (async () => {
      try {
        let contacts;
        if (pickerKeyword.trim()) {
          contacts = await searchContacts(
            pickerKeyword.trim(),
            pickerGroupId || undefined
          );
        } else {
          contacts = await fetchAllContacts(pickerGroupId || undefined);
        }
        if (!cancelled) setPickerContacts(contacts || []);
      } catch {
        if (!cancelled) setPickerContacts([]);
      } finally {
        if (!cancelled) setPickerLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [contactPickerOpen, pickerGroupId, pickerKeyword]);

  /* ---------- 联系人选择器：确认 ---------- */
  const handlePickerConfirm = useCallback(
    (contacts) => {
      const setField = (field) => {
        if (field === 'to') setToChips((prev) => mergeChips(prev, contacts));
        else if (field === 'cc') setCcChips((prev) => mergeChips(prev, contacts));
        else if (field === 'bcc') setBccChips((prev) => mergeChips(prev, contacts));
      };
      setField(contactPickerField);
      setContactPickerOpen(false);
    },
    [contactPickerField]
  );

  const openPicker = useCallback((field) => {
    setContactPickerField(field);
    setPickerKeyword('');
    setPickerGroupId('');
    setContactPickerOpen(true);
  }, []);

  /* ---------- 当前 picker 已选（用于回显） ---------- */
  const pickerSelected = useMemo(() => {
    if (contactPickerField === 'to') return toChips;
    if (contactPickerField === 'cc') return ccChips;
    return bccChips;
  }, [contactPickerField, toChips, ccChips, bccChips]);

  /* ---------- 模板变量相关 ---------- */
  // 当前模板的所有变量
  const templateVars = useMemo(
    () => (selectedTemplate ? extractTemplateVars(selectedTemplate.html_content) : []),
    [selectedTemplate]
  );

  // 当前模板是否包含 {{content}} 变量
  const hasContentVar = useMemo(
    () => templateVars.includes('content'),
    [templateVars]
  );

  // 选中模板时：正文区加载 {{content}} 当前值（filledVariables.content 有值则加载，否则保留现有正文）
  // 取消模板时：把当前正文嵌入模板后的最终 HTML 赋给 body（让用户能继续编辑完整 HTML）
  const handleTemplateChange = useCallback(
    (tpl) => {
      if (tpl) {
        // 选中模板：保留现有正文（切换模板时变量被清空，content 无值）
        // 若 filledVariables.content 有值（如从草稿恢复），则加载到正文区
        setSelectedTemplate(tpl);
        setTemplateValue(tpl.id);
        if (filledVariables.content !== undefined) {
          setBody(filledVariables.content);
        }
        if (tpl.subject && !subject.trim()) {
          setSubject(tpl.subject);
        }
      } else {
        // 取消模板：把当前正文嵌入模板生成最终 HTML，赋给 body
        if (selectedTemplate) {
          const finalHtml = replaceTemplateVariables(
            selectedTemplate.html_content,
            { ...filledVariables, content: body }
          );
          setPlain(false); setBody(finalHtml);
        }
        setSelectedTemplate(null);
        setTemplateValue('');
        setFilledVariables({});
      }
    },
    [selectedTemplate, filledVariables, body, subject]
  );

  /* ---------- AI 应用生成的邮件 ---------- */
  const handleApplyLetter = useCallback(
    (letter) => {
      if (letter.subject) setSubject(letter.subject);
      if (letter.body) { setPlain(false); setBody(letter.body) }
      if (letter.recipients && letter.recipients.length > 0) {
        const newChips = letter.recipients
          .map((email) => ({ email: String(email).trim(), name: '' }))
          .filter((c) => c.email);
        setToChips((prev) => mergeChips(prev, newChips));
      }
      if (letter.cc && letter.cc.length > 0) {
        const newChips = letter.cc
          .map((email) => ({ email: String(email).trim(), name: '' }))
          .filter((c) => c.email);
        setCcChips((prev) => mergeChips(prev, newChips));
        setShowCc(true);
      }
      setAiOpen(false);
      toast.success('已应用 AI 生成的邮件');
    },
    [toast]
  );

  /* ---------- AI 上下文 ---------- */
  // 文本类附件内容提取：mime 为 text/* 或扩展名为 txt/csv/md/log/json 的文件读取全文，供 AI 参考
  const attachmentFileKey = useCallback(
    (f) => `${f.name}:${f.size}:${f.lastModified}`,
    []
  );
  useEffect(() => {
    let cancelled = false;
    (async () => {
      const entries = await Promise.all(
        attachments.map(async (f) => {
          const isText = (f.type && f.type.startsWith('text/')) || ATTACHMENT_TEXT_EXT.test(f.name);
          if (!isText) return [attachmentFileKey(f), null];
          try {
            const text = await f.text();
            return [attachmentFileKey(f), text];
          } catch {
            return [attachmentFileKey(f), null];
          }
        })
      );
      if (!cancelled) setAttachmentTexts(Object.fromEntries(entries));
    })();
    return () => {
      cancelled = true;
    };
  }, [attachments, attachmentFileKey]);

  const aiContext = useMemo(
    () => ({
      sender: (() => {
        const c = smtpConfigs.find((c) => String(c.id) === String(smtpValue));
        if (!c) return null;
        return {
          name: c.sender_name || '',
          email: c.username || '',
        };
      })(),
      // 收件人/抄送/密送均携带姓名，供 AI 辨识称呼
      recipients: toChips.map((c) => ({ email: c.email, name: c.name || '' })),
      cc: ccChips.map((c) => ({ email: c.email, name: c.name || '' })),
      bcc: bccChips.map((c) => ({ email: c.email, name: c.name || '' })),
      subject,
      body,
      attachments: attachments.map((f) => {
        const text = attachmentTexts[attachmentFileKey(f)];
        return {
          name: f.name,
          size: f.size,
          type: f.type || '',
          // 文本类文件的内容全文（非文本文件为 null，仅元数据）
          content: text != null ? text : null,
        };
      }),
      schedule: {
        enabled: scheduleMode,
        scheduledAt: scheduledAt || null,
      },
      template: selectedTemplate
        ? {
            name: selectedTemplate.name,
            subject: selectedTemplate.subject,
            // 模板全文（完整 HTML），供 AI 了解模板结构与既有文案
            content: selectedTemplate.html_content,
            variables: extractTemplateVars(selectedTemplate.html_content),
            filledVariables,
          }
        : null,
    }),
    [
      smtpConfigs,
      smtpValue,
      toChips,
      ccChips,
      bccChips,
      subject,
      body,
      attachments,
      attachmentTexts,
      attachmentFileKey,
      scheduleMode,
      scheduledAt,
      selectedTemplate,
      filledVariables,
    ]
  );

  /* ---------- 预览数据 ---------- */
  const selectedSmtp = useMemo(
    () => smtpConfigs.find((c) => String(c.id) === String(smtpValue)),
    [smtpConfigs, smtpValue]
  );

  const previewProps = useMemo(() => {
    // 选中模板时，预览正文应显示嵌入模板后的最终 HTML
    const previewHtml = selectedTemplate
      ? replaceTemplateVariables(
          selectedTemplate.html_content,
          { ...filledVariables, content: outgoing }
        )
      : outgoing;

    if (previewMode === 'template') {
      return {
        mode: 'template',
        template: selectedTemplate
          ? {
              name: selectedTemplate.name,
              subject: selectedTemplate.subject,
              html_content: selectedTemplate.html_content,
              variables: extractTemplateVars(selectedTemplate.html_content),
            }
          : null,
      };
    }
    if (previewMode === 'full') {
      return {
        mode: 'full',
        subject,
        html: previewHtml,
        sender: selectedSmtp
          ? { name: selectedSmtp.sender_name || '', email: selectedSmtp.username || '' }
          : null,
        to: toChips,
        cc: ccChips,
        bcc: bccChips,
        attachments: attachments.map((f) => ({ name: f.name, size: f.size })),
      };
    }
    return { mode: 'body', html: previewHtml };
  }, [
    previewMode,
    selectedTemplate,
    filledVariables,
    subject,
    outgoing,
    selectedSmtp,
    toChips,
    ccChips,
    bccChips,
    attachments,
  ]);

  const openPreview = useCallback((mode) => {
    setPreviewMode(mode);
    setPreviewOpen(true);
  }, []);

  /* ---------- 发送 ---------- */
  function validate() {
    if (sending) return
    if (!selectedSmtp && smtpValue) { toast.warning('请重新选择有效的发件账号'); return }
    if (missing.length) { toast.warning('请处理草稿中需要重新添加的附件'); return }
    if (!smtpValue) {
      toast.error('请选择发件人账号');
      return;
    }
    if (toChips.length === 0) {
      toast.error('请填写收件人');
      return;
    }
    if (!subject.trim()) {
      toast.error('请填写邮件主题');
      return;
    }
    if (scheduleMode && !scheduledAt) {
      toast.error('请选择定时发送时间');
      return;
    }

    if (scheduleMode && !(new Date(scheduledAt) > new Date())) {
      toast.error('请选择将来的发送时间')
      return
    }
    return true
  }

  async function handleSend() {
    if (!validate()) return
    // 收件人姓名映射（供后端替换 {{recipient_name}}）
    const recipientNames = {};
    [...toChips, ...ccChips, ...bccChips].forEach((c) => {
      if (c.email && c.name) {
        recipientNames[c.email.toLowerCase()] = c.name;
      }
    });

    // 计算最终发送的正文 HTML：
    // - 选中模板时：把 body 嵌入模板的 {{content}} 位置（其他变量也替换）生成最终 HTML
    // - 未选模板时：直接发送 body
    let finalBody = outgoing;
    if (selectedTemplate) {
      finalBody = replaceTemplateVariables(
        selectedTemplate.html_content,
        { ...filledVariables, content: outgoing }
      );
    }

    const payload = {
      smtpConfigId: smtpValue,
      to: toChips.map((c) => c.email).join(','),
      cc: ccChips.length > 0 ? ccChips.map((c) => c.email).join(',') : undefined,
      bcc: bccChips.length > 0 ? bccChips.map((c) => c.email).join(',') : undefined,
      subject: subject.trim(),
      body: finalBody,
      isHtml: true,
      recipientNames,
    };

    setSending(true);
    try {
      if (scheduleMode) {
        await scheduleEmail(payload, scheduledAt, attachments);
        toast.success('邮件已加入定时发送队列');
      } else {
        await sendEmail(payload, attachments);
        toast.success('邮件发送成功');
      }
      removeDraft(draft.id);
      onClose();
    } catch (err) {
      toast.error(err.message || '发送失败');
    } finally {
      setSending(false);
    }
  }

  /* ---------- datetime-local 最小值（当前时间） ---------- */
  const minDatetime = useMemo(() => {
    const d = new Date();
    d.setMinutes(d.getMinutes() - d.getTimezoneOffset());
    return d.toISOString().slice(0, 16);
  }, []);

  return (
    <>
    <div className={styles.page + (expanded ? ' ' + styles.full : '')}>
      <header className={styles.titleBar}>
        <h2>新邮件</h2>
        <button className="icon push" aria-label="最小化" disabled={sending} data-disabled-reason="邮件正在发送，请稍候" onClick={() => store(false)}><Minus/></button>
        <button className="icon resize" aria-label={expanded ? '还原' : '全屏编辑'} onClick={() => expand(!expanded)}>{expanded ? <Minimize2/> : <Maximize2/>}</button>
        <button className="icon" aria-label="关闭并保存草稿" disabled={sending} data-disabled-reason="邮件正在发送，请稍候" onClick={() => store(true)}><X/></button>
      </header>
      <div className={styles.grid} inert={sending} ref={scrollRef}>
        <div className={styles.main}>
          {/* 发件人 */}
          <section className={styles.fieldBlock}>
            <div className={styles.fieldLabel}>
              <Icon name="send" size={14} />
              <span>发件人</span>
            </div>
            <SmtpSelect
              configs={smtpConfigs}
              value={smtpValue}
              onChange={setSmtpValue}
              loading={smtpLoading}
              onManage={() => manage('/settings')}
            />
          </section>

          {/* 收件人 / 抄送 / 密送：统一容器 */}
          <section className={styles.recipientBlock}>
            {/* 收件人行 */}
            <div className={styles.recipientRow}>
              <span className={styles.recipientLabel}>收件人</span>
              <RecipientChips
                inline
                chips={toChips}
                onChange={setToChips}
                onOpenPicker={() => openPicker('to')}
              />
              <button
                type="button"
                className={styles.recipientPickerBtn}
                onClick={() => openPicker('to')}
                aria-label="从通讯录选择收件人"
              >
                <Icon name="contacts" size={16} />
              </button>
            </div>

            {/* 抄送行 */}
            {showCc && (
              <div className={styles.recipientRow}>
                <span className={styles.recipientLabel}>抄送</span>
                <RecipientChips
                  inline
                  chips={ccChips}
                  onChange={setCcChips}
                  onOpenPicker={() => openPicker('cc')}
                />
                <button
                  type="button"
                  className={styles.recipientPickerBtn}
                  onClick={() => openPicker('cc')}
                  aria-label="从通讯录选择抄送"
                >
                  <Icon name="contacts" size={16} />
                </button>
              </div>
            )}

            {/* 密送行 */}
            {showBcc && (
              <div className={styles.recipientRow}>
                <span className={styles.recipientLabel}>密送</span>
                <RecipientChips
                  inline
                  chips={bccChips}
                  onChange={setBccChips}
                  onOpenPicker={() => openPicker('bcc')}
                />
                <button
                  type="button"
                  className={styles.recipientPickerBtn}
                  onClick={() => openPicker('bcc')}
                  aria-label="从通讯录选择密送"
                >
                  <Icon name="contacts" size={16} />
                </button>
              </div>
            )}

            {/* 未展开项切换链接 */}
            {(!showCc || !showBcc) && (
              <div className={styles.recipientToggleRow}>
                {!showCc && (
                  <button
                    type="button"
                    className={styles.recipientToggleBtn}
                    onClick={() => setShowCc(true)}
                  >
                    <Icon name="plus" size={12} />
                    抄送
                  </button>
                )}
                {!showBcc && (
                  <button
                    type="button"
                    className={styles.recipientToggleBtn}
                    onClick={() => setShowBcc(true)}
                  >
                    <Icon name="plus" size={12} />
                    密送
                  </button>
                )}
              </div>
            )}
          </section>

          {/* 主题 */}
          <section className={styles.fieldBlock}>
            <div className={styles.fieldLabel}>
              <Icon name="mail" size={14} />
              <span>主题</span>
            </div>
            <input
              type="text"
              className={styles.subjectInput}
              value={subject}
              onChange={(e) => setSubject(e.target.value)}
              placeholder="邮件主题"
              maxLength={200}
            />
          </section>

          {/* 正文 */}
          <section className={styles.fieldBlock}>
            <div className={styles.fieldLabel}>
              <Icon name="edit" size={14} />
              <span>正文</span>
              <button className="link push" onClick={() => openPreview('body')}>正文预览</button>
              {plain && <button className="link" onClick={() => setPlain(false)}>编辑 HTML</button>}
              {selectedTemplate && hasContentVar && (
                <span className={styles.bodyHint}>
                  <Icon name="info" size={12} />
                  编辑模板的 {'{{content}}'} 部分
                </span>
              )}
            </div>
            {selectedTemplate && !hasContentVar ? (
              <div className={styles.bodyDisabled}>
                <Icon name="alertTriangle" size={20} />
                <p>该模板没有 <code>{'{{content}}'}</code> 占位符，无法编辑正文</p>
                <p className={styles.bodyDisabledHint}>
                  请选择包含 <code>{'{{content}}'}</code> 的模板，或取消模板后直接编辑正文
                </p>
              </div>
            ) : plain ? (
              <textarea className={styles.plain} value={plainText} placeholder="写下邮件正文…" onChange={e => {
                setPlainText(e.target.value)
                setBody(escapeHtml(e.target.value).replaceAll('\n', '<br>'))
              }}/>
            ) : (
              <HtmlEditor
                value={body}
                onChange={setBody}
                placeholder={
                  selectedTemplate
                    ? '输入模板 {{content}} 部分的内容（HTML）...'
                    : '输入邮件正文（HTML）...'
                }
                minHeight={210}
              />
            )}
          </section>
        </div>
        {quote && <div className={styles.quote}>已附上原邮件 · 可在整封预览中查看
          <button className="link" onClick={() => setQuote('')}>移除引用</button></div>}
        {missing.length > 0 && <div className={styles.missing}>
          刷新后请重新添加附件：{missing.join('、')}
          <button className="link" onClick={() => { setTool('files'); setMissing([]) }}>我知道了，管理附件</button>
        </div>}
        <aside className={styles.side}>
          <section hidden={tool !== 'template'}>
            <div className={styles.line}>邮件模板<button className="link push" onClick={() => manage('/templates')}>管理模板</button></div>
            <TemplateSelect templates={templates} value={templateValue} onChange={handleTemplateChange}
              filledVariables={filledVariables} onVariablesChange={setFilledVariables} loading={templatesLoading}/>
            {selectedTemplate && <button className="link" onClick={() => openPreview('template')}>预览模板</button>}
          </section>
          {tool === 'files' && <AttachmentList files={attachments} onChange={setAttachments}/>}
          {scheduleMode && <div className={styles.line}>
            定时发送<input type="datetime-local" aria-label="定时发送时间" min={minDatetime} value={scheduledAt} onChange={e => setScheduledAt(e.target.value)}/>
            <button className="link" onClick={() => setScheduleMode(false)}>取消定时</button>
          </div>}
        </aside>
      </div>
      <footer className={styles.tools}>
        <Button variant="primary" icon={scheduleMode ? 'clock' : 'send'} loading={sending}
          onClick={() => { if (validate()) setConfirm('send') }}>{scheduleMode ? '定时发送' : '发送'}</Button>
        <button className="icon" aria-label="附件" aria-pressed={tool === 'files'} onClick={() => setTool(tool === 'files' ? '' : 'files')}><Paperclip/>{attachments.length || ''}</button>
        <button className="icon" aria-label="邮件模板" aria-pressed={tool === 'template' || !!selectedTemplate} onClick={() => setTool(tool === 'template' ? '' : 'template')}><Files/></button>
        <button className="icon" data-tip-detail="选择日期和时间，让邮件按计划发送。" aria-label="定时发送" aria-pressed={scheduleMode} onClick={() => setScheduleMode(!scheduleMode)}><Clock/></button>
        <button className="icon" data-tip-detail="检查收件人、主题和正文的最终效果。" aria-label="整封预览" onClick={() => openPreview('full')}><Eye/></button>
        <button className="action tinted" data-tip-detail="根据写作要求起草邮件或润色正文。" aria-label="AI 写作" onClick={() => setAiOpen(v => !v)}><WandSparkles/><span>AI 写作</span></button>
        <button className="icon push" aria-label="丢弃草稿" disabled={sending} data-disabled-reason="邮件正在发送，请稍候" onClick={() => setConfirm('discard')}><Trash2/></button>
      </footer>
      <ConfirmDialog open={!!confirm} onClose={() => setConfirm('')}
        title={confirm === 'discard' ? '丢弃这封邮件？' : scheduleMode ? '确认定时发送？' : '确认发送邮件？'}
        tone={confirm === 'discard' ? 'danger' : 'primary'}
        message={confirm === 'discard' ? '删除后无法恢复。' : [subject, [...toChips, ...ccChips, ...bccChips].map(c => c.email).join('，'), scheduleMode ? scheduledAt.replace('T', ' ') : '', attachments.length ? attachments.length + ' 个附件' : ''].filter(Boolean).join(' · ')}
        confirmText={confirm === 'discard' ? '丢弃' : '确认发送'}
        onConfirm={confirm === 'discard' ? () => { removeDraft(draft.id); onClose() } : handleSend}/>
    </div>
      {/* 保持写作助手挂载，收起后仍保留对话和流式进度。 */}
          <div
            id="compose-ai-panel"
            className={`${styles.aiRail} ${aiOpen ? '' : styles.aiRailHidden}`}
            style={{ '--ai-rail-width': `${aiRailWidth}px` }}
          >
            {/* 左边缘拖拽条：拖动调整宽度，双击恢复默认 */}
            <div
              className={styles.aiRailResizer}
              onPointerDown={startAiRailDrag}
              onDoubleClick={resetAiRailWidth}
              role="separator"
              aria-orientation="vertical"
              aria-label="拖动调整 AI 助手宽度，双击恢复默认"
            />
            <AiAssistant
              open={aiOpen}
              onClose={() => setAiOpen(false)}
              onApplyLetter={handleApplyLetter}
              context={aiContext}
            />
          </div>

      {/* ============ 联系人选择器 ============ */}
      <ContactPicker
        open={contactPickerOpen}
        onClose={() => setContactPickerOpen(false)}
        onConfirm={handlePickerConfirm}
        selected={pickerSelected}
        groups={contactGroups}
        contacts={pickerContacts}
        activeGroupId={pickerGroupId}
        onGroupChange={setPickerGroupId}
        searchKeyword={pickerKeyword}
        onSearchChange={setPickerKeyword}
        loading={pickerLoading}
      />

      {/* ============ 预览弹窗 ============ */}
      <PreviewModal
        open={previewOpen}
        onClose={() => setPreviewOpen(false)}
        {...previewProps}
      />
    </>
  );
}

/* ---------- 工具函数 ---------- */

/**
 * 合并芯片数组（按 email 去重）
 */
function mergeChips(prev, incoming) {
  const map = new Map();
  prev.forEach((c) => map.set(c.email.toLowerCase(), c));
  incoming.forEach((c) => {
    if (c.email && !map.has(c.email.toLowerCase())) {
      map.set(c.email.toLowerCase(), c);
    }
  });
  return Array.from(map.values());
}

/**
 * 提取模板中的变量名
 */
function extractTemplateVars(html) {
  if (!html) return [];
  const matches = html.match(/\{\{\s*([a-zA-Z_][\w-]*)\s*\}\}/g) || [];
  const names = new Set();
  matches.forEach((m) => {
    const name = m.replace(/^\{\{\s*/, '').replace(/\s*\}\}$/, '').trim();
    if (name) names.add(name);
  });
  return Array.from(names);
}
