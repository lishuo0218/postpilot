/**
 * 写邮件页面
 *
 * 双栏布局：左主（编辑区）+ 右辅（模板/附件/发送）
 * - 左栏：发件人、收件人(to/cc/bcc)、主题、HtmlEditor 正文
 * - 右栏：模板选择、附件管理、AI 助手入口、发送方式
 * - 预览：统一放在页头（整封预览 / 正文预览）；右栏仅在选中模板后提供「预览模板」
 * - AI 写作助手：视口右侧全高侧栏（与左侧导航对称，仅 /compose 提供）；通过 portal 渲染到 AppShell 插槽；
 *   收起时完全隐藏，通过右栏入口卡片/页头按钮重新打开；移动端降级为抽屉式浮层
 * - 发送方式：主按钮"发送邮件" + 可切换"定时发送"
 *
 * 移动端自动堆叠为单列。
 */

import { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { createPortal } from 'react-dom';
import { useNavigate, useLocation } from 'react-router-dom';
import { PageHeader } from '../components/PageHeader';
import { Button } from '../components/Button';
import { Icon } from '../components/Icon';
import { Spinner } from '../components/Spinner';
import { SmtpSelect } from '../components/SmtpSelect';
import { RecipientChips } from '../components/RecipientChips';
import { HtmlEditor } from '../components/HtmlEditor';
import { TemplateSelect } from '../components/TemplateSelect';
import { AttachmentList } from '../components/AttachmentList';
import { ContactPicker } from '../components/ContactPicker';
import { AiAssistant } from '../components/AiAssistant';
import { PreviewModal } from '../components/PreviewModal';
import { useToast } from '../components/Toast';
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

export default function ComposePage() {
  const navigate = useNavigate();
  const location = useLocation();
  const toast = useToast();

  /* ---------- 数据加载 ---------- */
  const [smtpConfigs, setSmtpConfigs] = useState([]);
  const [smtpLoading, setSmtpLoading] = useState(true);
  const [templates, setTemplates] = useState([]);
  const [templatesLoading, setTemplatesLoading] = useState(true);

  /* ---------- 表单状态 ---------- */
  const [smtpValue, setSmtpValue] = useState('');
  const [toChips, setToChips] = useState([]);
  const [ccChips, setCcChips] = useState([]);
  const [bccChips, setBccChips] = useState([]);
  const [showCc, setShowCc] = useState(false);
  const [showBcc, setShowBcc] = useState(false);
  const [subject, setSubject] = useState('');
  const [body, setBody] = useState('');

  /* ---------- 模板 ---------- */
  const [templateValue, setTemplateValue] = useState('');
  const [selectedTemplate, setSelectedTemplate] = useState(null);
  const [filledVariables, setFilledVariables] = useState({});

  /* ---------- 附件 ---------- */
  const [attachments, setAttachments] = useState([]);
  // 文本类附件的内容提取缓存（key: name:size:lastModified → 提取文本），供 AI 上下文使用
  const [attachmentTexts, setAttachmentTexts] = useState({});

  /* ---------- 发送 ---------- */
  const [sending, setSending] = useState(false);
  const [scheduleMode, setScheduleMode] = useState(false);
  const [scheduledAt, setScheduledAt] = useState('');

  /* ---------- 弹窗 ---------- */
  const [aiOpen, setAiOpen] = useState(false);
  // AppShell 的 #compose-ai-rail 插槽节点（compose 挂载后下一帧才会出现，需等待就绪再 portal）
  const [aiRailReady, setAiRailReady] = useState(false);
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

  /* ---------- AI 侧栏插槽就绪检测 ---------- */
  useEffect(() => {
    const rail = document.getElementById('compose-ai-rail');
    if (rail) {
      setAiRailReady(rail);
    } else {
      // 插槽尚未渲染（如首次进入 /compose），轮询等待
      let tries = 0;
      const timer = setInterval(() => {
        const el = document.getElementById('compose-ai-rail');
        if (el) {
          setAiRailReady(el);
          clearInterval(timer);
        } else if (++tries > 40) {
          clearInterval(timer);
        }
      }, 50);
      return () => clearInterval(timer);
    }
  }, []);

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

  /* ---------- 回复草稿预填（从收件箱跳转过来时） ---------- */
  useEffect(() => {
    try {
      const raw = sessionStorage.getItem('replyDraft');
      if (!raw) return;
      const draft = JSON.parse(raw);
      sessionStorage.removeItem('replyDraft');

      if (Array.isArray(draft.to)) setToChips(draft.to);
      if (Array.isArray(draft.cc) && draft.cc.length > 0) {
        setCcChips(draft.cc);
        setShowCc(true);
      }
      if (draft.subject) setSubject(draft.subject);
      if (draft.body) setBody(draft.body);
      if (draft.smtpConfigId) setSmtpValue(draft.smtpConfigId);
    } catch (e) {
      // 忽略解析失败
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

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
      } catch (err) {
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
          setBody(finalHtml);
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
      if (letter.body) setBody(letter.body);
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
          } catch (e) {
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
          { ...filledVariables, content: body }
        )
      : body;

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
    body,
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
  const handleSend = useCallback(async () => {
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
    let finalBody = body;
    if (selectedTemplate) {
      finalBody = replaceTemplateVariables(
        selectedTemplate.html_content,
        { ...filledVariables, content: body }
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
      handleReset();
    } catch (err) {
      toast.error(err.message || '发送失败');
    } finally {
      setSending(false);
    }
  }, [
    smtpValue,
    toChips,
    ccChips,
    bccChips,
    subject,
    body,
    selectedTemplate,
    filledVariables,
    scheduleMode,
    scheduledAt,
    attachments,
    toast,
  ]);

  /* ---------- 重置 ---------- */
  const handleReset = useCallback(() => {
    setToChips([]);
    setCcChips([]);
    setBccChips([]);
    setShowCc(false);
    setShowBcc(false);
    setSubject('');
    setBody('');
    setTemplateValue('');
    setSelectedTemplate(null);
    setFilledVariables({});
    setAttachments([]);
    setScheduleMode(false);
    setScheduledAt('');
  }, []);

  /* ---------- 收件人计数 ---------- */
  const recipientCount = toChips.length + ccChips.length + bccChips.length;

  /* ---------- datetime-local 最小值（当前时间） ---------- */
  const minDatetime = useMemo(() => {
    const d = new Date();
    d.setMinutes(d.getMinutes() - d.getTimezoneOffset());
    return d.toISOString().slice(0, 16);
  }, []);

  return (
    <div className={styles.page}>
      <PageHeader
        title="写邮件"
        description="撰写并发送邮件，支持模板、附件与 AI 助手"
        actions={
          <div className={styles.headerActions}>
            <Button
              variant="ghost"
              size="sm"
              icon="sparkles"
              onClick={() => setAiOpen(true)}
            >
              AI 助手
            </Button>
            <Button
              variant="ghost"
              size="sm"
              icon="eye"
              onClick={() => openPreview('full')}
            >
              整封预览
            </Button>
            <Button
              variant="ghost"
              size="sm"
              icon="code"
              onClick={() => openPreview('body')}
            >
              正文预览
            </Button>
          </div>
        }
      />

      <div className={styles.grid}>
        {/* ============ 左栏：编辑区 ============ */}
        <main className={styles.main}>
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
              onManage={() => navigate('/settings')}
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
                title="从通讯录选择收件人"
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
                  title="从通讯录选择抄送"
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
                  title="从通讯录选择密送"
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
            ) : (
              <HtmlEditor
                value={body}
                onChange={setBody}
                placeholder={
                  selectedTemplate
                    ? '输入模板 {{content}} 部分的内容（HTML）...'
                    : '输入邮件正文（HTML）...'
                }
                minHeight={320}
              />
            )}
          </section>
        </main>

        {/* ============ 右栏：辅助区 ============ */}
        <aside className={styles.side}>
          {/* AI 写作助手入口（开关：侧栏打开时高亮） */}
          <button
            type="button"
            className={`${styles.aiCard} ${aiOpen ? styles.aiCardActive : ''}`}
            onClick={() => setAiOpen((v) => !v)}
            aria-expanded={aiOpen}
            aria-controls="compose-ai-panel"
          >
            <div className={styles.aiCardIcon}>
              <Icon name="sparkles" size={20} />
            </div>
            <div className={styles.aiCardBody}>
              <div className={styles.aiCardTitle}>AI 写作助手</div>
              <div className={styles.aiCardDesc}>
                {aiOpen ? '侧栏已展开，点击收起' : '在右侧展开对话框，AI 帮你起草邮件'}
              </div>
            </div>
            <Icon name={aiOpen ? 'close' : 'chevronLeft'} size={16} />
          </button>

          {/* 模板 */}
          <section className={`${styles.sideBlock} ${styles.sideBlockFloating}`}>
            <div className={styles.sideBlockHeader}>
              <div className={styles.sideBlockTitle}>
                <Icon name="templates" size={15} />
                <span>邮件模板</span>
              </div>
              <button
                type="button"
                className={styles.sideLink}
                onClick={() => navigate('/templates')}
              >
                管理
              </button>
            </div>
            <TemplateSelect
              templates={templates}
              value={templateValue}
              onChange={handleTemplateChange}
              filledVariables={filledVariables}
              onVariablesChange={setFilledVariables}
              loading={templatesLoading}
            />
            {selectedTemplate && (
              <div className={styles.templateActions}>
                <Button
                  variant="outline"
                  size="sm"
                  icon="eye"
                  onClick={() => openPreview('template')}
                >
                  预览模板
                </Button>
              </div>
            )}
          </section>

          {/* 附件 */}
          <section className={styles.sideBlock}>
            <div className={styles.sideBlockHeader}>
              <div className={styles.sideBlockTitle}>
                <Icon name="attach" size={15} />
                <span>附件</span>
              </div>
            </div>
            <AttachmentList files={attachments} onChange={setAttachments} />
          </section>

          {/* 发送区 */}
          <section className={styles.sendBlock}>
            {scheduleMode ? (
              <div className={styles.scheduleRow}>
                <div className={styles.scheduleInputWrap}>
                  <Icon name="clock" size={14} />
                  <input
                    type="datetime-local"
                    className={styles.scheduleInput}
                    value={scheduledAt}
                    min={minDatetime}
                    onChange={(e) => setScheduledAt(e.target.value)}
                  />
                </div>
                <div className={styles.sendBtnRow}>
                  <Button
                    variant="ghost"
                    size="md"
                    onClick={() => setScheduleMode(false)}
                    disabled={sending}
                  >
                    取消
                  </Button>
                  <Button
                    variant="primary"
                    size="md"
                    icon="clock"
                    loading={sending}
                    block
                    onClick={handleSend}
                  >
                    定时发送
                  </Button>
                </div>
              </div>
            ) : (
              <div className={styles.sendBtnRow}>
                <Button
                  variant="outline"
                  size="md"
                  icon="clock"
                  onClick={() => setScheduleMode(true)}
                  disabled={sending}
                >
                  定时
                </Button>
                <Button
                  variant="primary"
                  size="md"
                  icon="send"
                  loading={sending}
                  block
                  onClick={handleSend}
                >
                  发送邮件
                </Button>
              </div>
            )}

            {/* 发送状态摘要 */}
            <div className={styles.sendSummary}>
              {smtpLoading ? (
                <span className={styles.summaryLoading}>
                  <Spinner size="sm" /> 加载发件人…
                </span>
              ) : selectedSmtp ? (
                <span className={styles.summaryItem}>
                  <Icon name="user" size={12} />
                  {selectedSmtp.sender_name || selectedSmtp.username}
                </span>
              ) : null}
              {recipientCount > 0 && (
                <span className={styles.summaryItem}>
                  <Icon name="mail" size={12} />
                  {recipientCount} 位收件人
                </span>
              )}
              {attachments.length > 0 && (
                <span className={styles.summaryItem}>
                  <Icon name="attach" size={12} />
                  {attachments.length} 个附件
                </span>
              )}
            </div>
          </section>
        </aside>
      </div>

      {/* ============ AI 写作助手：视口右侧全高侧栏 ============ */}
      {/* 桌面端：portal 渲染到 AppShell 的 #compose-ai-rail 插槽（与左侧导航对称）；
          宽度可拖拽调整并记忆；关闭时仅隐藏不卸载，对话记录与进行中的流式输出保留 */}
      {aiRailReady &&
        createPortal(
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
          </div>,
          aiRailReady
        )}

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
    </div>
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
