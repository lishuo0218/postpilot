/**
 * 知识库页面（全能个人邮件大脑）
 *
 * 五大模块结构化分区：
 * 1. 我的档案与风格（结构化身份 + AI 从已发邮件提炼的风格画像 + 常用语话术库）
 * 2. 联系人画像（按邮箱/姓名聚合，支持锁定防覆盖、一键写信、学习历史查看）
 * 3. 事项与主题脉络（状态筛选、待办承诺、关联人、演进时间线、锁定保护）
 * 4. 参考资料与文档（本地文件上传解析、收件箱历史附件导入、手动资料与片段预览）
 * 5. AI 学习动态（全渠道溯源、变更前后快照对比、一键撤销回滚）
 */

import { useState, useEffect, useCallback, useRef } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  User, Users, Layers, FileText, History, Settings2, Lock, Unlock,
  Upload, Paperclip, Sparkles, RotateCcw, Mail, ExternalLink, Edit3, Trash2,
} from 'lucide-react';
import { PageHeader } from '../components/PageHeader';
import { Button } from '../components/Button';
import { Badge } from '../components/Badge';
import { Spinner } from '../components/Spinner';
import { EmptyState } from '../components/EmptyState';
import { SearchInput } from '../components/SearchInput';
import { Segments } from '../components/Segments';
import { Drawer } from '../components/Drawer';
import { Modal } from '../components/Modal';
import { ConfirmDialog } from '../components/ConfirmDialog';
import { SenderAvatar } from '../components/SenderAvatar';
import { FormField, Input, Textarea, Select } from '../components/FormField';
import { useToast } from '../lib/useToast';
import { useWorkspace } from '../lib/workspace';
import { escapeHtml, formatFileSize } from '../lib/utils';
import { subscribe } from '../lib/wsClient';
import {
  fetchKnowledgeOverview,
  saveKnowledgeSettings,
  fetchProfile,
  saveProfile,
  addCommonPhrase,
  updateCommonPhrase,
  deleteCommonPhrase,
  resetLearnedStyle,
  fetchKbContacts,
  createKbContact,
  updateKbContact,
  toggleKbContactLock,
  deleteKbContact,
  fetchKbTopics,
  createKbTopic,
  updateKbTopic,
  toggleKbTopicLock,
  deleteKbTopic,
  fetchKbDocuments,
  fetchKbDocument,
  createKbDocument,
  uploadKbDocument,
  fetchParseableEmailAttachments,
  ingestEmailAttachment,
  updateKbDocument,
  deleteKbDocument,
  fetchKbActivity,
  revertKbActivity,
} from '../lib/knowledgeApi';
import styles from './Knowledge.module.css';

const TABS = [
  { id: 'profile', label: '我的档案与风格', icon: User },
  { id: 'contacts', label: '联系人画像', icon: Users },
  { id: 'topics', label: '事项与主题脉络', icon: Layers },
  { id: 'documents', label: '参考资料与文档', icon: FileText },
  { id: 'activity', label: 'AI 学习动态', icon: History },
];

const TOPIC_STATUS_MAP = {
  active: { label: '进行中', variant: 'primary' },
  pending: { label: '待跟进', variant: 'warning' },
  archived: { label: '已完结', variant: 'neutral' },
};

const DOC_TYPE_MAP = {
  note: { label: '手动笔记', variant: 'info' },
  upload: { label: '上传文档', variant: 'primary' },
  attachment: { label: '邮件附件', variant: 'success' },
  faq: { label: 'FAQ / 规范', variant: 'warning' },
};

const SOURCE_TYPE_LABELS = {
  sent_email: '已发送邮件',
  inbox_email: '收件箱来信',
  compose_chat: '写信助手对话',
  agent_chat: 'AI 助手对话',
  wecom_chat: '企业微信助理',
  attachment: '邮件附件解析',
  upload: '文档上传',
  legacy_migration: '旧版平滑迁移',
};

const TARGET_TYPE_LABELS = {
  profile: '档案与风格',
  contact: '联系人画像',
  topic: '事项脉络',
  document: '参考资料',
};

export default function KnowledgePage() {
  const toast = useToast();
  const navigate = useNavigate();
  const { compose } = useWorkspace();

  const [activeTab, setActiveTab] = useState('profile');
  const [overview, setOverview] = useState(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsForm, setSettingsForm] = useState({
    auto_learn_enabled: true,
    learn_from_sent: true,
    learn_from_inbox: true,
    learn_from_chat: true,
  });
  const [settingsSaving, setSettingsSaving] = useState(false);

  /* ---------- 模块 1：个人档案与常用语 ---------- */
  const [profile, setProfile] = useState(null);
  const [profileLoading, setProfileLoading] = useState(true);
  const [profileDrawerOpen, setProfileDrawerOpen] = useState(false);
  const [profileForm, setProfileForm] = useState(emptyProfileForm());
  const [profileSaving, setProfileSaving] = useState(false);

  const [phraseDrawerOpen, setPhraseDrawerOpen] = useState(false);
  const [editingPhrase, setEditingPhrase] = useState(null);
  const [phraseForm, setPhraseForm] = useState({ title: '', scene: '通用', content: '' });
  const [phraseSaving, setPhraseSaving] = useState(false);

  /* ---------- 模块 2：联系人画像 ---------- */
  const [contacts, setContacts] = useState([]);
  const [contactsLoading, setContactsLoading] = useState(false);
  const [contactSourceFilter, setContactSourceFilter] = useState('all');
  const [contactKeyword, setContactKeyword] = useState('');
  const [contactDrawerOpen, setContactDrawerOpen] = useState(false);
  const [editingContact, setEditingContact] = useState(null);
  const [contactForm, setContactForm] = useState(emptyContactForm());
  const [contactSaving, setContactSaving] = useState(false);

  /* ---------- 模块 3：事项与主题脉络 ---------- */
  const [topics, setTopics] = useState([]);
  const [topicsLoading, setTopicsLoading] = useState(false);
  const [topicStatusFilter, setTopicStatusFilter] = useState('all');
  const [topicKeyword, setTopicKeyword] = useState('');
  const [topicDrawerOpen, setTopicDrawerOpen] = useState(false);
  const [editingTopic, setEditingTopic] = useState(null);
  const [topicForm, setTopicForm] = useState(emptyTopicForm());
  const [topicSaving, setTopicSaving] = useState(false);

  /* ---------- 模块 4：参考资料与文档 ---------- */
  const [documents, setDocuments] = useState([]);
  const [docsLoading, setDocsLoading] = useState(false);
  const [docTypeFilter, setDocTypeFilter] = useState('all');
  const [docKeyword, setDocKeyword] = useState('');
  const [docDrawerOpen, setDocDrawerOpen] = useState(false);
  const [editingDoc, setEditingDoc] = useState(null);
  const [docForm, setDocForm] = useState(emptyDocForm());
  const [docSaving, setDocSaving] = useState(false);
  const [docDetailModalOpen, setDocDetailModalOpen] = useState(false);
  const [viewingDoc, setViewingDoc] = useState(null);
  const [uploadingDoc, setUploadingDoc] = useState(false);
  const uploadInputRef = useRef(null);

  const [attModalOpen, setAttModalOpen] = useState(false);
  const [emailAttachments, setEmailAttachments] = useState([]);
  const [attLoading, setAttLoading] = useState(false);
  const [attKeyword, setAttKeyword] = useState('');
  const [ingestingKey, setIngestingKey] = useState('');

  /* ---------- 模块 5：AI 学习动态 ---------- */
  const [activityLogs, setActivityLogs] = useState([]);
  const [activityTotal, setActivityTotal] = useState(0);
  const [activityPage, setActivityPage] = useState(1);
  const [activityLoading, setActivityLoading] = useState(false);
  const [activitySourceFilter, setActivitySourceFilter] = useState('all');
  const [activityTargetFilter, setActivityTargetFilter] = useState('all');
  const [activityTargetId, setActivityTargetId] = useState(null);
  const [revertingId, setRevertingId] = useState(null);

  /* ---------- 通用删除确认 ---------- */
  const [deleteTarget, setDeleteTarget] = useState(null); // { type, id, title }

  const loadOverview = useCallback(async () => {
    try {
      const data = await fetchKnowledgeOverview();
      setOverview(data);
      if (data.settings) {
        setSettingsForm(data.settings);
      }
    } catch {
      // 总览加载失败静默兜底
    }
  }, []);

  const loadProfileData = useCallback(async () => {
    setProfileLoading(true);
    try {
      const p = await fetchProfile();
      setProfile(p || null);
    } catch (err) {
      toast.error(err.message || '加载个人档案失败');
    } finally {
      setProfileLoading(false);
    }
  }, [toast]);

  const loadContactsData = useCallback(async () => {
    setContactsLoading(true);
    try {
      const list = await fetchKbContacts({
        source: contactSourceFilter,
        keyword: contactKeyword,
      });
      setContacts(list);
    } catch (err) {
      toast.error(err.message || '加载联系人画像失败');
    } finally {
      setContactsLoading(false);
    }
  }, [contactSourceFilter, contactKeyword, toast]);

  const loadTopicsData = useCallback(async () => {
    setTopicsLoading(true);
    try {
      const list = await fetchKbTopics({
        status: topicStatusFilter,
        keyword: topicKeyword,
      });
      setTopics(list);
    } catch (err) {
      toast.error(err.message || '加载事项脉络失败');
    } finally {
      setTopicsLoading(false);
    }
  }, [topicStatusFilter, topicKeyword, toast]);

  const loadDocumentsData = useCallback(async () => {
    setDocsLoading(true);
    try {
      const list = await fetchKbDocuments({
        docType: docTypeFilter,
        keyword: docKeyword,
      });
      setDocuments(list);
    } catch (err) {
      toast.error(err.message || '加载参考资料失败');
    } finally {
      setDocsLoading(false);
    }
  }, [docTypeFilter, docKeyword, toast]);

  const loadActivityData = useCallback(async () => {
    setActivityLoading(true);
    try {
      const data = await fetchKbActivity({
        page: activityPage,
        pageSize: 20,
        sourceType: activitySourceFilter,
        targetType: activityTargetFilter,
        targetId: activityTargetId,
      });
      setActivityLogs(data.logs || []);
      setActivityTotal(data.pagination?.total || 0);
    } catch (err) {
      toast.error(err.message || '加载 AI 学习动态失败');
    } finally {
      setActivityLoading(false);
    }
  }, [activityPage, activitySourceFilter, activityTargetFilter, activityTargetId, toast]);

  useEffect(() => {
    loadOverview();
    loadProfileData();
  }, [loadOverview, loadProfileData]);

  useEffect(() => {
    if (activeTab === 'contacts') loadContactsData();
    else if (activeTab === 'topics') loadTopicsData();
    else if (activeTab === 'documents') loadDocumentsData();
    else if (activeTab === 'activity') loadActivityData();
  }, [activeTab, loadContactsData, loadTopicsData, loadDocumentsData, loadActivityData]);

  // 订阅 WebSocket 实时知识更新通知
  useEffect(() => {
    return subscribe('knowledge_updated', () => {
      loadOverview();
      if (activeTab === 'profile') loadProfileData();
      else if (activeTab === 'contacts') loadContactsData();
      else if (activeTab === 'topics') loadTopicsData();
      else if (activeTab === 'documents') loadDocumentsData();
      else if (activeTab === 'activity') loadActivityData();
    });
  }, [activeTab, loadOverview, loadProfileData, loadContactsData, loadTopicsData, loadDocumentsData, loadActivityData]);

  /* ---------- 设置操作 ---------- */
  const handleSaveSettings = async () => {
    setSettingsSaving(true);
    try {
      const res = await saveKnowledgeSettings(settingsForm);
      toast.success('自动学习设置已保存');
      setSettingsOpen(false);
      setOverview((prev) => prev ? { ...prev, settings: res.settings } : prev);
    } catch (err) {
      toast.error(err.message || '保存设置失败');
    } finally {
      setSettingsSaving(false);
    }
  };

  /* ---------- 档案与常用语操作 ---------- */
  const openEditProfile = () => {
    setProfileForm({
      name: profile?.name || '',
      title: profile?.title || '',
      company: profile?.company || '',
      department: profile?.department || '',
      contact_info: profile?.contact_info || '',
      signature_html: profile?.signature_html || '',
      default_tone: profile?.default_tone || '',
      default_language: profile?.default_language || '中文',
      use_honorific: profile?.use_honorific !== false,
      other_info: profile?.other_info || '',
    });
    setProfileDrawerOpen(true);
  };

  const handleSaveProfile = async () => {
    setProfileSaving(true);
    try {
      await saveProfile(profileForm);
      toast.success('个人档案已保存');
      setProfileDrawerOpen(false);
      loadProfileData();
      loadOverview();
    } catch (err) {
      toast.error(err.message || '保存失败');
    } finally {
      setProfileSaving(false);
    }
  };

  const handleResetStyle = async () => {
    try {
      await resetLearnedStyle();
      toast.success('已重置 AI 风格画像');
      loadProfileData();
    } catch (err) {
      toast.error(err.message || '重置失败');
    }
  };

  const openNewPhrase = () => {
    setEditingPhrase(null);
    setPhraseForm({ title: '', scene: '通用', content: '' });
    setPhraseDrawerOpen(true);
  };

  const openEditPhrase = (ph) => {
    setEditingPhrase(ph);
    setPhraseForm({
      title: ph.title || '',
      scene: ph.scene || '通用',
      content: ph.content || '',
    });
    setPhraseDrawerOpen(true);
  };

  const handleSavePhrase = async () => {
    if (!phraseForm.content.trim()) {
      toast.error('话术内容不能为空');
      return;
    }
    setPhraseSaving(true);
    try {
      if (editingPhrase) {
        await updateCommonPhrase(editingPhrase.id, phraseForm);
        toast.success('常用语已更新');
      } else {
        await addCommonPhrase(phraseForm);
        toast.success('常用语已添加');
      }
      setPhraseDrawerOpen(false);
      loadProfileData();
      loadOverview();
    } catch (err) {
      toast.error(err.message || '保存常用语失败');
    } finally {
      setPhraseSaving(false);
    }
  };

  /* ---------- 联系人操作 ---------- */
  const openNewContact = () => {
    setEditingContact(null);
    setContactForm(emptyContactForm());
    setContactDrawerOpen(true);
  };

  const openEditContact = (c) => {
    setEditingContact(c);
    setContactForm({
      name: c.name || '',
      email: c.email || '',
      company: c.company || '',
      title: c.title || '',
      relationship: c.relationship || '',
      preferred_address: c.preferred_address || '',
      communication_pref: c.communication_pref || '',
      manual_notes: c.manual_notes || '',
      ai_summary: c.ai_summary || '',
      tags: Array.isArray(c.tags) ? c.tags.join(', ') : '',
      manual_locked: c.manual_locked !== false,
    });
    setContactDrawerOpen(true);
  };

  const handleSaveContact = async () => {
    if (!contactForm.name.trim() && !contactForm.email.trim()) {
      toast.error('姓名或邮箱至少填写一项');
      return;
    }
    setContactSaving(true);
    try {
      const payload = {
        ...contactForm,
        tags: contactForm.tags.split(/[,，]/).map((s) => s.trim()).filter(Boolean),
      };
      if (editingContact) {
        await updateKbContact(editingContact.id, payload);
        toast.success('联系人画像已更新');
      } else {
        await createKbContact(payload);
        toast.success('联系人画像已创建');
      }
      setContactDrawerOpen(false);
      loadContactsData();
      loadOverview();
    } catch (err) {
      toast.error(err.message || '保存联系人画像失败');
    } finally {
      setContactSaving(false);
    }
  };

  const handleToggleContactLock = async (c) => {
    try {
      const res = await toggleKbContactLock(c.id, !c.manual_locked);
      toast.success(res.message);
      loadContactsData();
    } catch (err) {
      toast.error(err.message || '操作失败');
    }
  };

  /* ---------- 事项操作 ---------- */
  const openNewTopic = () => {
    setEditingTopic(null);
    setTopicForm(emptyTopicForm());
    setTopicDrawerOpen(true);
  };

  const openEditTopic = (t) => {
    setEditingTopic(t);
    setTopicForm({
      title: t.title || '',
      status: t.status || 'active',
      summary: t.summary || '',
      commitmentsText: Array.isArray(t.commitments) ? t.commitments.join('\n') : '',
      relatedEmailsText: Array.isArray(t.related_emails) ? t.related_emails.join(', ') : '',
      tags: Array.isArray(t.tags) ? t.tags.join(', ') : '',
      manual_locked: t.manual_locked !== false,
    });
    setTopicDrawerOpen(true);
  };

  const handleSaveTopic = async () => {
    if (!topicForm.title.trim() || !topicForm.summary.trim()) {
      toast.error('事项标题和摘要不能为空');
      return;
    }
    setTopicSaving(true);
    try {
      const payload = {
        title: topicForm.title.trim(),
        status: topicForm.status,
        summary: topicForm.summary.trim(),
        commitments: topicForm.commitmentsText.split(/\n/).map((s) => s.trim()).filter(Boolean),
        related_emails: topicForm.relatedEmailsText.split(/[,，\s]+/).map((s) => s.trim()).filter(Boolean),
        tags: topicForm.tags.split(/[,，]/).map((s) => s.trim()).filter(Boolean),
        manual_locked: topicForm.manual_locked,
      };
      if (editingTopic) {
        await updateKbTopic(editingTopic.id, payload);
        toast.success('事项脉络已更新');
      } else {
        await createKbTopic(payload);
        toast.success('事项脉络已创建');
      }
      setTopicDrawerOpen(false);
      loadTopicsData();
      loadOverview();
    } catch (err) {
      toast.error(err.message || '保存事项脉络失败');
    } finally {
      setTopicSaving(false);
    }
  };

  const handleToggleTopicLock = async (t) => {
    try {
      const res = await toggleKbTopicLock(t.id, !t.manual_locked);
      toast.success(res.message);
      loadTopicsData();
    } catch (err) {
      toast.error(err.message || '操作失败');
    }
  };

  /* ---------- 参考资料与文档操作 ---------- */
  const openNewDoc = () => {
    setEditingDoc(null);
    setDocForm(emptyDocForm());
    setDocDrawerOpen(true);
  };

  const openEditDoc = async (doc) => {
    try {
      const full = await fetchKbDocument(doc.id);
      setEditingDoc(full);
      setDocForm({
        title: full.title || '',
        doc_type: full.doc_type || 'note',
        summary: full.summary || '',
        keyPointsText: Array.isArray(full.key_points) ? full.key_points.join('\n') : '',
        content: full.content || '',
        tags: Array.isArray(full.tags) ? full.tags.join(', ') : '',
      });
      setDocDrawerOpen(true);
    } catch (err) {
      toast.error(err.message || '读取文档详情失败');
    }
  };

  const openViewDoc = async (doc) => {
    try {
      const full = await fetchKbDocument(doc.id);
      setViewingDoc(full);
      setDocDetailModalOpen(true);
    } catch (err) {
      toast.error(err.message || '读取文档详情失败');
    }
  };

  const handleSaveDoc = async () => {
    if (!docForm.title.trim() || !docForm.content.trim()) {
      toast.error('标题和内容不能为空');
      return;
    }
    setDocSaving(true);
    try {
      const payload = {
        title: docForm.title.trim(),
        doc_type: docForm.doc_type,
        summary: docForm.summary.trim(),
        key_points: docForm.keyPointsText.split(/\n/).map((s) => s.trim()).filter(Boolean),
        content: docForm.content.trim(),
        tags: docForm.tags.split(/[,，]/).map((s) => s.trim()).filter(Boolean),
      };
      if (editingDoc) {
        await updateKbDocument(editingDoc.id, payload);
        toast.success('资料已更新');
      } else {
        await createKbDocument(payload);
        toast.success('资料已创建');
      }
      setDocDrawerOpen(false);
      loadDocumentsData();
      loadOverview();
    } catch (err) {
      toast.error(err.message || '保存资料失败');
    } finally {
      setDocSaving(false);
    }
  };

  const handleUploadFile = async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    e.target.value = '';
    if (file.size > 10 * 1024 * 1024) {
      toast.error('文件大小不能超过 10MB');
      return;
    }
    setUploadingDoc(true);
    try {
      const res = await uploadKbDocument(file);
      toast.success(res.message || '文档已解析存入知识库');
      loadDocumentsData();
      loadOverview();
    } catch (err) {
      toast.error(err.message || '上传解析失败');
    } finally {
      setUploadingDoc(false);
    }
  };

  const loadEmailAttachmentsList = useCallback(async (kw) => {
    setAttLoading(true);
    try {
      const list = await fetchParseableEmailAttachments(kw);
      setEmailAttachments(list);
    } catch (err) {
      toast.error(err.message || '加载邮件附件失败');
    } finally {
      setAttLoading(false);
    }
  }, [toast]);

  const openEmailAttachmentModal = () => {
    setAttModalOpen(true);
    loadEmailAttachmentsList(attKeyword);
  };

  const handleIngestEmailAttachment = async (item) => {
    const key = `${item.emailId}:${item.attIndex}`;
    setIngestingKey(key);
    try {
      const res = await ingestEmailAttachment(item.emailId, item.attIndex);
      toast.success(res.message || '附件已解析入库');
      loadDocumentsData();
      loadOverview();
    } catch (err) {
      toast.error(err.message || '解析附件失败');
    } finally {
      setIngestingKey('');
    }
  };

  /* ---------- 学习动态与回滚 ---------- */
  const handleRevertLog = async (log) => {
    setRevertingId(log.id);
    try {
      await revertKbActivity(log.id);
      toast.success('已撤销该次 AI 学习变更');
      loadActivityData();
      loadOverview();
    } catch (err) {
      toast.error(err.message || '撤销失败');
    } finally {
      setRevertingId(null);
    }
  };

  const openTargetActivity = (targetType, targetId) => {
    setActivityTargetFilter(targetType);
    setActivityTargetId(targetId);
    setActivityPage(1);
    setActiveTab('activity');
  };

  /* ---------- 删除统一处理 ---------- */
  const handleConfirmDelete = async () => {
    if (!deleteTarget) return;
    try {
      if (deleteTarget.type === 'phrase') {
        await deleteCommonPhrase(deleteTarget.id);
        loadProfileData();
      } else if (deleteTarget.type === 'contact') {
        await deleteKbContact(deleteTarget.id);
        loadContactsData();
      } else if (deleteTarget.type === 'topic') {
        await deleteKbTopic(deleteTarget.id);
        loadTopicsData();
      } else if (deleteTarget.type === 'document') {
        await deleteKbDocument(deleteTarget.id);
        loadDocumentsData();
      }
      toast.success('已删除');
      setDeleteTarget(null);
      loadOverview();
    } catch (err) {
      toast.error(err.message || '删除失败');
    }
  };

  const counts = overview?.counts || {};
  const autoEnabled = overview?.settings?.auto_learn_enabled !== false;
  const queueRunning = !!(overview?.queue?.running || (overview?.queue?.pendingCount || 0) > 0);

  return (
    <div className={styles.page}>
      <PageHeader
        title="知识库"
        description="全能个人邮件大脑：沉淀档案风格、联系人画像、事项脉络与参考资料，全渠道自动学习并可溯源回滚"
        actions={
          <div className={styles.headerActions}>
            <button
              type="button"
              className={`${styles.learnPill} ${autoEnabled ? styles.learnPillOn : ''}`}
              onClick={() => setSettingsOpen(true)}
            >
              <Sparkles size={14} />
              <span>
                {queueRunning
                  ? 'AI 后台学习中…'
                  : autoEnabled
                    ? '自动学习已开启'
                    : '自动学习已暂停'}
              </span>
              <Settings2 size={14} />
            </button>
            {activeTab === 'contacts' && (
              <Button variant="primary" size="sm" icon="plus" onClick={openNewContact}>
                新建联系人
              </Button>
            )}
            {activeTab === 'topics' && (
              <Button variant="primary" size="sm" icon="plus" onClick={openNewTopic}>
                新建事项
              </Button>
            )}
            {activeTab === 'documents' && (
              <>
                <Button variant="outline" size="sm" onClick={openEmailAttachmentModal}>
                  <Paperclip size={14} /> 从邮件附件导入
                </Button>
                <Button
                  variant="outline"
                  size="sm"
                  loading={uploadingDoc}
                  onClick={() => uploadInputRef.current?.click()}
                >
                  <Upload size={14} /> 上传文档
                </Button>
                <Button variant="primary" size="sm" icon="plus" onClick={openNewDoc}>
                  新建资料
                </Button>
                <input
                  ref={uploadInputRef}
                  type="file"
                  className={styles.hiddenInput}
                  accept=".pdf,.docx,.xlsx,.md,.txt,.csv,.json"
                  onChange={handleUploadFile}
                />
              </>
            )}
            {activeTab === 'profile' && (
              <Button variant="primary" size="sm" icon="plus" onClick={openNewPhrase}>
                添加常用语
              </Button>
            )}
          </div>
        }
      />

      {/* 五大模块切换栏 */}
      <nav className={styles.tabBar} aria-label="知识库模块">
        {TABS.map((tab) => {
          const TabIcon = tab.icon;
          let countNum = null;
          if (tab.id === 'contacts') countNum = counts.contacts ?? 0;
          else if (tab.id === 'topics') countNum = counts.topics ?? 0;
          else if (tab.id === 'documents') countNum = counts.documents ?? 0;
          else if (tab.id === 'activity') countNum = counts.activity ?? 0;
          else if (tab.id === 'profile') countNum = counts.phrases ?? 0;

          return (
            <button
              key={tab.id}
              type="button"
              className={`${styles.tabBtn} ${activeTab === tab.id ? styles.tabBtnActive : ''}`}
              onClick={() => {
                if (tab.id !== 'activity') setActivityTargetId(null);
                setActiveTab(tab.id);
              }}
            >
              <TabIcon size={15} />
              <span>{tab.label}</span>
              {countNum !== null && (
                <Badge variant={activeTab === tab.id ? 'primary' : 'neutral'} size="xs">
                  {countNum}
                </Badge>
              )}
            </button>
          );
        })}
      </nav>

      {/* ============ 模块 1：我的档案与风格 ============ */}
      {activeTab === 'profile' && (
        <div className={styles.profileSection}>
          {profileLoading ? (
            <div className={styles.loadingState}><Spinner /></div>
          ) : (
            <>
              <div className={styles.twoCol}>
                {/* 左侧：结构化个人档案 */}
                <section className={styles.panelCard}>
                  <div className={styles.panelHeader}>
                    <div className={styles.panelTitleGroup}>
                      <div className={styles.avatarCircle}>
                        {(profile?.name || '?').charAt(0).toUpperCase()}
                      </div>
                      <div>
                        <h3 className={styles.panelTitle}>{profile?.name || '尚未设置姓名'}</h3>
                        <p className={styles.panelSub}>
                          {[profile?.title, profile?.company, profile?.department].filter(Boolean).join(' · ') || '完善你的身份与默认写信偏好'}
                        </p>
                      </div>
                    </div>
                    <Button variant="outline" size="sm" icon="edit" onClick={openEditProfile}>
                      编辑档案
                    </Button>
                  </div>

                  <div className={styles.kvGrid}>
                    <div className={styles.kvItem}>
                      <span className={styles.kvLabel}>联系方式</span>
                      <span className={styles.kvVal}>{profile?.contact_info || '未设置'}</span>
                    </div>
                    <div className={styles.kvItem}>
                      <span className={styles.kvLabel}>默认语气</span>
                      <span className={styles.kvVal}>{profile?.default_tone || '不指定'}</span>
                    </div>
                    <div className={styles.kvItem}>
                      <span className={styles.kvLabel}>默认语言</span>
                      <span className={styles.kvVal}>{profile?.default_language || '中文'}</span>
                    </div>
                    <div className={styles.kvItem}>
                      <span className={styles.kvLabel}>使用尊称（您）</span>
                      <span className={styles.kvVal}>{profile?.use_honorific !== false ? '是' : '否'}</span>
                    </div>
                  </div>

                  {profile?.other_info && (
                    <div className={styles.noteBox}>
                      <span className={styles.kvLabel}>补充背景</span>
                      <p>{profile.other_info}</p>
                    </div>
                  )}
                  {profile?.signature_html && (
                    <div className={styles.noteBox}>
                      <span className={styles.kvLabel}>邮件签名预览</span>
                      <div
                        className={styles.sigPreview}
                        dangerouslySetInnerHTML={{ __html: profile.signature_html }}
                      />
                    </div>
                  )}
                </section>

                {/* 右侧：AI 自动洞察的写作风格画像 */}
                <section className={styles.panelCard}>
                  <div className={styles.panelHeader}>
                    <div>
                      <h3 className={styles.panelTitle}>
                        <Sparkles size={15} className={styles.inlineIcon} /> AI 洞察的写作风格画像
                      </h3>
                      <p className={styles.panelSub}>从你亲手发出的邮件中自动总结，与上方手动档案隔离</p>
                    </div>
                    {profile?.learned_style && (
                      <Button variant="ghost" size="sm" onClick={handleResetStyle}>
                        重置画像
                      </Button>
                    )}
                  </div>

                  {profile?.learned_style ? (
                    <div className={styles.styleBox}>
                      <div className={styles.kvGrid}>
                        <div className={styles.kvItem}>
                          <span className={styles.kvLabel}>惯用语气</span>
                          <span className={styles.kvVal}>{profile.learned_style.tone || '待观察'}</span>
                        </div>
                        <div className={styles.kvItem}>
                          <span className={styles.kvLabel}>常见开头</span>
                          <span className={styles.kvVal}>{profile.learned_style.greeting || '待观察'}</span>
                        </div>
                        <div className={styles.kvItem}>
                          <span className={styles.kvLabel}>常见落款</span>
                          <span className={styles.kvVal}>{profile.learned_style.closing || '待观察'}</span>
                        </div>
                      </div>
                      {Array.isArray(profile.learned_style.habits) && profile.learned_style.habits.length > 0 && (
                        <div className={styles.habitsWrap}>
                          <span className={styles.kvLabel}>行文特点</span>
                          <ul className={styles.habitsList}>
                            {profile.learned_style.habits.map((h, i) => (
                              <li key={i}>{h}</li>
                            ))}
                          </ul>
                        </div>
                      )}
                      {profile.learned_style.summary && (
                        <p className={styles.styleSummary}>{profile.learned_style.summary}</p>
                      )}
                    </div>
                  ) : (
                    <EmptyState
                      icon="sparkles"
                      title="暂无自动风格画像"
                      description="当你发送邮件或同步历史已发邮件后，AI 会自动总结你的用词风格与行文习惯"
                    />
                  )}
                </section>
              </div>

              {/* 常用语与话术库 */}
              <section className={styles.panelCard}>
                <div className={styles.panelHeader}>
                  <div>
                    <h3 className={styles.panelTitle}>常用语与话术片段</h3>
                    <p className={styles.panelSub}>AI 写信和回信时会自动参考这些表达，也可一键放入新邮件</p>
                  </div>
                  <Button variant="outline" size="sm" icon="plus" onClick={openNewPhrase}>
                    添加常用语
                  </Button>
                </div>

                {!profile?.common_phrases?.length ? (
                  <EmptyState
                    icon="file"
                    title="暂无常用语"
                    description="记录你的习惯用语，或让 AI 从你的已发邮件中自动沉淀"
                  />
                ) : (
                  <div className={styles.cardGrid}>
                    {profile.common_phrases.map((ph) => (
                      <div key={ph.id} className={styles.itemCard}>
                        <div className={styles.cardTop}>
                          <div className={styles.cardTitle}>{ph.title}</div>
                          <div className={styles.cardActions}>
                            <button
                              type="button"
                              className={styles.iconBtn}
                              aria-label="引用到写信"
                              onClick={() => compose({
                                subject: ph.title,
                                body: escapeHtml(ph.content).replaceAll('\n', '<br>'),
                                plain: true,
                                plainText: ph.content,
                              })}
                            >
                              <Mail size={14} />
                            </button>
                            <button
                              type="button"
                              className={styles.iconBtn}
                              aria-label="编辑"
                              onClick={() => openEditPhrase(ph)}
                            >
                              <Edit3 size={14} />
                            </button>
                            <button
                              type="button"
                              className={styles.iconBtn}
                              aria-label="删除"
                              onClick={() => setDeleteTarget({ type: 'phrase', id: ph.id, title: ph.title })}
                            >
                              <Trash2 size={14} />
                            </button>
                          </div>
                        </div>
                        <p className={styles.cardBody}>{ph.content}</p>
                        <div className={styles.cardMeta}>
                          <Badge variant="info" size="xs">{ph.scene || '通用'}</Badge>
                          <Badge variant={ph.source === 'auto' ? 'neutral' : 'success'} size="xs" dot>
                            {ph.source === 'auto' ? '自动学习' : '手动'}
                          </Badge>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </section>
            </>
          )}
        </div>
      )}

      {/* ============ 模块 2：联系人画像 ============ */}
      {activeTab === 'contacts' && (
        <div className={styles.tabContent}>
          <div className={styles.toolbarRow}>
            <Segments
              label="来源筛选"
              value={contactSourceFilter}
              onChange={setContactSourceFilter}
              options={[
                ['all', '全部联系人'],
                ['manual', '手动维护'],
                ['auto', 'AI 总结'],
                ['hybrid', '人机协同'],
              ]}
            />
            <div className={styles.searchWrap}>
              <SearchInput
                value={contactKeyword}
                onChange={setContactKeyword}
                placeholder="搜索姓名、邮箱、公司、关系..."
              />
            </div>
          </div>

          {contactsLoading ? (
            <div className={styles.loadingState}><Spinner /></div>
          ) : contacts.length === 0 ? (
            <EmptyState
              icon="contacts"
              title="暂无联系人画像"
              description="收发邮件或对话提及人物后会自动沉淀画像，也可手动创建"
              action={<Button variant="primary" size="sm" icon="plus" onClick={openNewContact}>新建联系人</Button>}
            />
          ) : (
            <div className={styles.cardGrid}>
              {contacts.map((c) => (
                <div key={c.id} className={styles.itemCard}>
                  <div className={styles.cardTop}>
                    <div className={styles.contactHead}>
                      <SenderAvatar email={c.email} name={c.name} />
                      <div className={styles.contactHeadInfo}>
                        <div className={styles.cardTitle}>{c.name || c.email}</div>
                        <div className={styles.contactEmail}>{c.email || '未记录邮箱'}</div>
                      </div>
                    </div>
                    <div className={styles.cardActions}>
                      <button
                        type="button"
                        className={`${styles.iconBtn} ${c.manual_locked ? styles.iconBtnActive : ''}`}
                        aria-label={c.manual_locked ? '已锁定手动字段' : '未锁定'}
                        data-tooltip={c.manual_locked ? '已锁定（AI 不会覆盖手动字段）' : '点击锁定手动字段'}
                        onClick={() => handleToggleContactLock(c)}
                      >
                        {c.manual_locked ? <Lock size={14} /> : <Unlock size={14} />}
                      </button>
                      {c.email && (
                        <button
                          type="button"
                          className={styles.iconBtn}
                          aria-label="给 TA 写信"
                          data-tooltip="给 TA 写信"
                          onClick={() => compose({ to: [{ email: c.email, name: c.name || '' }] })}
                        >
                          <Mail size={14} />
                        </button>
                      )}
                      <button
                        type="button"
                        className={styles.iconBtn}
                        aria-label="查看学习历史"
                        data-tooltip="查看学习历史"
                        onClick={() => openTargetActivity('contact', c.id)}
                      >
                        <History size={14} />
                      </button>
                      <button type="button" className={styles.iconBtn} aria-label="编辑" onClick={() => openEditContact(c)}>
                        <Edit3 size={14} />
                      </button>
                      <button
                        type="button"
                        className={styles.iconBtn}
                        aria-label="删除"
                        onClick={() => setDeleteTarget({ type: 'contact', id: c.id, title: c.name || c.email })}
                      >
                        <Trash2 size={14} />
                      </button>
                    </div>
                  </div>

                  {(c.company || c.title || c.relationship) && (
                    <div className={styles.subLine}>
                      {[c.company, c.title, c.relationship].filter(Boolean).join(' · ')}
                    </div>
                  )}

                  {c.preferred_address && (
                    <div className={styles.detailRow}>
                      <strong>惯用称呼：</strong>{c.preferred_address}
                    </div>
                  )}
                  {c.communication_pref && (
                    <div className={styles.detailRow}>
                      <strong>沟通偏好：</strong>{c.communication_pref}
                    </div>
                  )}
                  {c.manual_notes && (
                    <div className={styles.detailRow}>
                      <strong>我的备注：</strong>{c.manual_notes}
                    </div>
                  )}
                  {c.ai_summary && (
                    <div className={styles.aiSummaryBox}>
                      <span>AI 往来总结：</span>{c.ai_summary}
                    </div>
                  )}

                  <div className={styles.cardMeta}>
                    <Badge variant={c.source === 'auto' ? 'neutral' : c.source === 'hybrid' ? 'info' : 'success'} size="xs" dot>
                      {c.source === 'auto' ? 'AI 总结' : c.source === 'hybrid' ? '人机协同' : '手动'}
                    </Badge>
                    {c.interaction_count > 0 && (
                      <Badge variant="neutral" size="xs">往来 {c.interaction_count} 次</Badge>
                    )}
                    {c.addressbook_id && (
                      <Badge variant="primary" size="xs">已在通讯录</Badge>
                    )}
                    {Array.isArray(c.tags) && c.tags.map((t, i) => (
                      <span key={i} className={styles.tag}>#{t}</span>
                    ))}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* ============ 模块 3：事项与主题脉络 ============ */}
      {activeTab === 'topics' && (
        <div className={styles.tabContent}>
          <div className={styles.toolbarRow}>
            <Segments
              label="事项状态"
              value={topicStatusFilter}
              onChange={setTopicStatusFilter}
              options={[
                ['all', '全部事项'],
                ['active', '进行中'],
                ['pending', '待跟进'],
                ['archived', '已完结'],
              ]}
            />
            <div className={styles.searchWrap}>
              <SearchInput
                value={topicKeyword}
                onChange={setTopicKeyword}
                placeholder="搜索项目名称、事项内容..."
              />
            </div>
          </div>

          {topicsLoading ? (
            <div className={styles.loadingState}><Spinner /></div>
          ) : topics.length === 0 ? (
            <EmptyState
              icon="knowledge"
              title="暂无事项与主题脉络"
              description="收发项目邮件或对话讨论事项时会自动归档脉络并追踪承诺待办"
              action={<Button variant="primary" size="sm" icon="plus" onClick={openNewTopic}>新建事项</Button>}
            />
          ) : (
            <div className={styles.topicList}>
              {topics.map((t) => {
                const st = TOPIC_STATUS_MAP[t.status] || TOPIC_STATUS_MAP.active;
                return (
                  <div key={t.id} className={styles.topicCard}>
                    <div className={styles.cardTop}>
                      <div className={styles.topicTitleRow}>
                        <Badge variant={st.variant} size="xs" dot>{st.label}</Badge>
                        <h3 className={styles.topicTitle}>{t.title}</h3>
                      </div>
                      <div className={styles.cardActions}>
                        <button
                          type="button"
                          className={`${styles.iconBtn} ${t.manual_locked ? styles.iconBtnActive : ''}`}
                          aria-label={t.manual_locked ? '已锁定' : '未锁定'}
                          data-tooltip={t.manual_locked ? '已锁定（不覆盖手动摘要）' : '点击锁定手动摘要'}
                          onClick={() => handleToggleTopicLock(t)}
                        >
                          {t.manual_locked ? <Lock size={14} /> : <Unlock size={14} />}
                        </button>
                        <button
                          type="button"
                          className={styles.iconBtn}
                          aria-label="查看演进历史"
                          data-tooltip="查看学习历史"
                          onClick={() => openTargetActivity('topic', t.id)}
                        >
                          <History size={14} />
                        </button>
                        <button type="button" className={styles.iconBtn} aria-label="编辑" onClick={() => openEditTopic(t)}>
                          <Edit3 size={14} />
                        </button>
                        <button
                          type="button"
                          className={styles.iconBtn}
                          aria-label="删除"
                          onClick={() => setDeleteTarget({ type: 'topic', id: t.id, title: t.title })}
                        >
                          <Trash2 size={14} />
                        </button>
                      </div>
                    </div>

                    <p className={styles.topicSummary}>{t.summary}</p>

                    {Array.isArray(t.commitments) && t.commitments.length > 0 && (
                      <div className={styles.subBlock}>
                        <strong>待办与约定：</strong>
                        <ul>
                          {t.commitments.map((cm, idx) => <li key={idx}>{cm}</li>)}
                        </ul>
                      </div>
                    )}

                    {Array.isArray(t.related_emails) && t.related_emails.length > 0 && (
                      <div className={styles.cardMeta}>
                        <span className={styles.metaLabel}>关联人：</span>
                        {t.related_emails.map((em, idx) => (
                          <Badge key={idx} variant="neutral" size="xs">{em}</Badge>
                        ))}
                      </div>
                    )}

                    {Array.isArray(t.timeline) && t.timeline.length > 0 && (
                      <details className={styles.timelineBox}>
                        <summary>演进时间线（{t.timeline.length} 条进展）</summary>
                        <ul className={styles.timelineList}>
                          {t.timeline.slice().reverse().map((ev, idx) => (
                            <li key={idx}>
                              <span className={styles.timelineDate}>{ev.date || ''}</span>
                              <span>{ev.event}</span>
                            </li>
                          ))}
                        </ul>
                      </details>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* ============ 模块 4：参考资料与文档 ============ */}
      {activeTab === 'documents' && (
        <div className={styles.tabContent}>
          <div className={styles.toolbarRow}>
            <Segments
              label="文档类型"
              value={docTypeFilter}
              onChange={setDocTypeFilter}
              options={[
                ['all', '全部资料'],
                ['note', '手动笔记'],
                ['upload', '上传文档'],
                ['attachment', '邮件附件'],
                ['faq', 'FAQ / 规范'],
              ]}
            />
            <div className={styles.searchWrap}>
              <SearchInput
                value={docKeyword}
                onChange={setDocKeyword}
                placeholder="搜索文档标题、摘要、正文..."
              />
            </div>
          </div>

          {docsLoading ? (
            <div className={styles.loadingState}><Spinner /></div>
          ) : documents.length === 0 ? (
            <EmptyState
              icon="file"
              title="暂无参考资料与文档"
              description="支持上传 PDF/Word/Excel/Markdown/TXT、导入邮件附件，或手动录入业务资料"
              action={
                <div className={styles.emptyActions}>
                  <Button variant="outline" size="sm" onClick={() => uploadInputRef.current?.click()}>
                    上传文档
                  </Button>
                  <Button variant="primary" size="sm" icon="plus" onClick={openNewDoc}>
                    新建资料
                  </Button>
                </div>
              }
            />
          ) : (
            <div className={styles.cardGrid}>
              {documents.map((d) => {
                const dt = DOC_TYPE_MAP[d.doc_type] || DOC_TYPE_MAP.note;
                return (
                  <div key={d.id} className={styles.itemCard}>
                    <div className={styles.cardTop}>
                      <button
                        type="button"
                        className={styles.cardTitleBtn}
                        onClick={() => openViewDoc(d)}
                      >
                        {d.title}
                      </button>
                      <div className={styles.cardActions}>
                        {d.source_email_id && (
                          <button
                            type="button"
                            className={styles.iconBtn}
                            aria-label="查看来源邮件"
                            data-tooltip="在收件箱查看来源邮件"
                            onClick={() => navigate(`/inbox?id=${d.source_email_id}`)}
                          >
                            <ExternalLink size={14} />
                          </button>
                        )}
                        <button type="button" className={styles.iconBtn} aria-label="编辑" onClick={() => openEditDoc(d)}>
                          <Edit3 size={14} />
                        </button>
                        <button
                          type="button"
                          className={styles.iconBtn}
                          aria-label="删除"
                          onClick={() => setDeleteTarget({ type: 'document', id: d.id, title: d.title })}
                        >
                          <Trash2 size={14} />
                        </button>
                      </div>
                    </div>

                    {d.summary && <p className={styles.cardBody}>{d.summary}</p>}

                    {Array.isArray(d.key_points) && d.key_points.length > 0 && (
                      <ul className={styles.keyPointsMini}>
                        {d.key_points.slice(0, 3).map((kp, idx) => (
                          <li key={idx}>{kp}</li>
                        ))}
                      </ul>
                    )}

                    <div className={styles.cardMeta}>
                      <Badge variant={dt.variant} size="xs">{dt.label}</Badge>
                      {d.chunk_count > 0 && (
                        <Badge variant="neutral" size="xs">{d.chunk_count} 切片</Badge>
                      )}
                      {d.file_name && (
                        <span className={styles.metaFile}>{d.file_name}</span>
                      )}
                      {Array.isArray(d.tags) && d.tags.map((t, idx) => (
                        <span key={idx} className={styles.tag}>#{t}</span>
                      ))}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* ============ 模块 5：AI 学习动态（溯源与回滚） ============ */}
      {activeTab === 'activity' && (
        <div className={styles.tabContent}>
          <div className={styles.toolbarRow}>
            <Segments
              label="目标模块"
              value={activityTargetFilter}
              onChange={(v) => {
                setActivityTargetFilter(v);
                setActivityTargetId(null);
                setActivityPage(1);
              }}
              options={[
                ['all', '全部模块'],
                ['profile', '档案风格'],
                ['contact', '联系人'],
                ['topic', '事项脉络'],
                ['document', '参考资料'],
              ]}
            />
            <div className={styles.filterSelectWrap}>
              <Select
                value={activitySourceFilter}
                onChange={(e) => {
                  setActivitySourceFilter(e.target.value);
                  setActivityPage(1);
                }}
              >
                <option value="all">全部来源渠道</option>
                <option value="sent_email">已发送邮件</option>
                <option value="inbox_email">收件箱来信</option>
                <option value="compose_chat">写信助手对话</option>
                <option value="agent_chat">AI 助手对话</option>
                <option value="wecom_chat">企业微信助理</option>
                <option value="attachment">邮件附件</option>
                <option value="upload">文档上传</option>
                <option value="legacy_migration">旧版平滑迁移</option>
              </Select>
              {activityTargetId && (
                <Button variant="ghost" size="sm" onClick={() => setActivityTargetId(null)}>
                  清除对象筛选
                </Button>
              )}
            </div>
          </div>

          {activityLoading ? (
            <div className={styles.loadingState}><Spinner /></div>
          ) : activityLogs.length === 0 ? (
            <EmptyState
              icon="clock"
              title="暂无 AI 学习记录"
              description="当 AI 从你的收发邮件、对话或附件中总结出知识时，每条变更都会在此完整留痕并支持撤销"
            />
          ) : (
            <div className={styles.activityList}>
              {activityLogs.map((log) => (
                <div key={log.id} className={`${styles.activityCard} ${log.reverted ? styles.activityReverted : ''}`}>
                  <div className={styles.activityHead}>
                    <div className={styles.activityBadges}>
                      <Badge variant={log.action === 'create' ? 'success' : 'primary'} size="xs">
                        {log.action === 'create' ? '新增' : '更新'}
                      </Badge>
                      <Badge variant="info" size="xs">
                        {TARGET_TYPE_LABELS[log.target_type] || log.target_type}
                      </Badge>
                      <Badge variant="neutral" size="xs">
                        {SOURCE_TYPE_LABELS[log.source_type] || log.source_type}
                      </Badge>
                      {log.reverted && <Badge variant="warning" size="xs">已撤销</Badge>}
                    </div>
                    <span className={styles.activityTime}>
                      {new Date(log.created_at).toLocaleString('zh-CN', { hour12: false })}
                    </span>
                  </div>

                  <div className={styles.activityTitle}>{log.target_title || '知识条目'}</div>
                  <p className={styles.activitySummary}>{log.summary}</p>

                  <div className={styles.activityFooter}>
                    <div className={styles.activitySource}>
                      <span>来源：{log.source_title || SOURCE_TYPE_LABELS[log.source_type]}</span>
                      {(log.source_type === 'inbox_email' || log.source_type === 'attachment') && log.source_id && /^\d+$/.test(String(log.source_id)) && (
                        <button
                          type="button"
                          className={styles.sourceLink}
                          onClick={() => navigate(`/inbox?id=${log.source_id}`)}
                        >
                          查看原邮件 <ExternalLink size={12} />
                        </button>
                      )}
                    </div>

                    {!log.reverted && log.source_type !== 'legacy_migration' && (
                      <Button
                        variant="outline"
                        size="sm"
                        loading={revertingId === log.id}
                        onClick={() => handleRevertLog(log)}
                      >
                        <RotateCcw size={13} /> 撤销此次变更
                      </Button>
                    )}
                  </div>

                  {(log.before_snapshot || log.after_snapshot) && (
                    <details className={styles.snapshotBox}>
                      <summary>查看变更快照对比</summary>
                      <div className={styles.snapshotGrid}>
                        {log.before_snapshot && (
                          <div>
                            <strong>变更前</strong>
                            <pre>{JSON.stringify(log.before_snapshot, null, 2)}</pre>
                          </div>
                        )}
                        {log.after_snapshot && (
                          <div>
                            <strong>变更后</strong>
                            <pre>{JSON.stringify(log.after_snapshot, null, 2)}</pre>
                          </div>
                        )}
                      </div>
                    </details>
                  )}
                </div>
              ))}

              {activityTotal > 20 && (
                <div className={styles.pager}>
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={activityPage <= 1}
                    onClick={() => setActivityPage((p) => Math.max(1, p - 1))}
                  >
                    上一页
                  </Button>
                  <span>第 {activityPage} 页 / 共 {Math.ceil(activityTotal / 20)} 页</span>
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={activityPage * 20 >= activityTotal}
                    onClick={() => setActivityPage((p) => p + 1)}
                  >
                    下一页
                  </Button>
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {/* ============ 抽屉：自动学习渠道设置 ============ */}
      <Drawer
        open={settingsOpen}
        onClose={() => setSettingsOpen(false)}
        title="AI 自动总结与学习设置"
        size="md"
        footer={
          <>
            <Button variant="ghost" onClick={() => setSettingsOpen(false)}>取消</Button>
            <Button variant="primary" onClick={handleSaveSettings} loading={settingsSaving}>保存设置</Button>
          </>
        }
      >
        <div className={styles.formBody}>
          <FormField label="AI 自动学习总开关" hint="开启后，系统将在后台异步总结知识，并保留完整溯源记录供随时撤销">
            <label className={styles.switch}>
              <input
                type="checkbox"
                checked={!!settingsForm.auto_learn_enabled}
                onChange={(e) => setSettingsForm({ ...settingsForm, auto_learn_enabled: e.target.checked })}
              />
              <span className={styles.slider} />
            </label>
          </FormField>

          <FormField label="已发送邮件总结" hint="发信后及同步历史已发邮件后，自动提炼写作风格、身份、联系人与事项">
            <label className={styles.switch}>
              <input
                type="checkbox"
                checked={!!settingsForm.learn_from_sent}
                disabled={!settingsForm.auto_learn_enabled}
                onChange={(e) => setSettingsForm({ ...settingsForm, learn_from_sent: e.target.checked })}
              />
              <span className={styles.slider} />
            </label>
          </FormField>

          <FormField label="收件箱新来信总结" hint="同步到新来信时自动过滤验证码和营销邮件，提炼发件人画像与事项进展">
            <label className={styles.switch}>
              <input
                type="checkbox"
                checked={!!settingsForm.learn_from_inbox}
                disabled={!settingsForm.auto_learn_enabled}
                onChange={(e) => setSettingsForm({ ...settingsForm, learn_from_inbox: e.target.checked })}
              />
              <span className={styles.slider} />
            </label>
          </FormField>

          <FormField label="AI 助手全场景对话总结" hint="写信助手、全局 AI 助手及企业微信助理对话结束后自动提炼长期记忆">
            <label className={styles.switch}>
              <input
                type="checkbox"
                checked={!!settingsForm.learn_from_chat}
                disabled={!settingsForm.auto_learn_enabled}
                onChange={(e) => setSettingsForm({ ...settingsForm, learn_from_chat: e.target.checked })}
              />
              <span className={styles.slider} />
            </label>
          </FormField>
        </div>
      </Drawer>

      {/* ============ 抽屉：编辑个人档案 ============ */}
      <Drawer
        open={profileDrawerOpen}
        onClose={() => setProfileDrawerOpen(false)}
        title="编辑个人档案"
        size="lg"
        footer={
          <>
            <Button variant="ghost" onClick={() => setProfileDrawerOpen(false)}>取消</Button>
            <Button variant="primary" onClick={handleSaveProfile} loading={profileSaving}>保存</Button>
          </>
        }
      >
        <div className={styles.formBody}>
          <FormField label="姓名"><Input value={profileForm.name} onChange={(e) => setProfileForm({ ...profileForm, name: e.target.value })} placeholder="您的姓名" maxLength={100} /></FormField>
          <FormField label="职位"><Input value={profileForm.title} onChange={(e) => setProfileForm({ ...profileForm, title: e.target.value })} placeholder="如：产品总监" maxLength={100} /></FormField>
          <FormField label="公司"><Input value={profileForm.company} onChange={(e) => setProfileForm({ ...profileForm, company: e.target.value })} placeholder="公司或机构名称" maxLength={200} /></FormField>
          <FormField label="部门"><Input value={profileForm.department} onChange={(e) => setProfileForm({ ...profileForm, department: e.target.value })} placeholder="部门名称" maxLength={200} /></FormField>
          <FormField label="联系方式"><Input value={profileForm.contact_info} onChange={(e) => setProfileForm({ ...profileForm, contact_info: e.target.value })} placeholder="手机/微信号/办公地址等" maxLength={300} /></FormField>
          <FormField label="默认语气">
            <Select value={profileForm.default_tone} onChange={(e) => setProfileForm({ ...profileForm, default_tone: e.target.value })}>
              <option value="">不指定</option>
              <option value="正式">正式</option>
              <option value="友好">友好</option>
              <option value="专业">专业</option>
              <option value="亲切">亲切</option>
              <option value="严谨">严谨</option>
            </Select>
          </FormField>
          <FormField label="默认语言">
            <Select value={profileForm.default_language} onChange={(e) => setProfileForm({ ...profileForm, default_language: e.target.value })}>
              <option value="中文">中文</option>
              <option value="英文">英文</option>
              <option value="日文">日文</option>
            </Select>
          </FormField>
          <FormField label="是否使用敬语（您）">
            <label className={styles.switch}>
              <input type="checkbox" checked={profileForm.use_honorific} onChange={(e) => setProfileForm({ ...profileForm, use_honorific: e.target.checked })} />
              <span className={styles.slider} />
            </label>
          </FormField>
          <FormField label="邮件签名" hint="支持 HTML 格式">
            <Textarea value={profileForm.signature_html} onChange={(e) => setProfileForm({ ...profileForm, signature_html: e.target.value })} rows={4} placeholder="邮件签名..." />
          </FormField>
          <FormField label="补充背景信息">
            <Textarea value={profileForm.other_info} onChange={(e) => setProfileForm({ ...profileForm, other_info: e.target.value })} rows={4} placeholder="其他希望 AI 了解的长期信息..." />
          </FormField>
        </div>
      </Drawer>

      {/* ============ 抽屉：常用语编辑 ============ */}
      <Drawer
        open={phraseDrawerOpen}
        onClose={() => setPhraseDrawerOpen(false)}
        title={editingPhrase ? '编辑常用语' : '添加常用语'}
        size="md"
        footer={
          <>
            <Button variant="ghost" onClick={() => setPhraseDrawerOpen(false)}>取消</Button>
            <Button variant="primary" onClick={handleSavePhrase} loading={phraseSaving}>保存</Button>
          </>
        }
      >
        <div className={styles.formBody}>
          <FormField label="短标题"><Input value={phraseForm.title} onChange={(e) => setPhraseForm({ ...phraseForm, title: e.target.value })} placeholder="如：汇报结尾致谢" maxLength={80} /></FormField>
          <FormField label="适用场景">
            <Select value={phraseForm.scene} onChange={(e) => setPhraseForm({ ...phraseForm, scene: e.target.value })}>
              <option value="通用">通用</option>
              <option value="汇报">汇报</option>
              <option value="感谢">感谢</option>
              <option value="邀请">邀请</option>
              <option value="催办">催办</option>
              <option value="致歉">致歉</option>
            </Select>
          </FormField>
          <FormField label="话术内容" required>
            <Textarea value={phraseForm.content} onChange={(e) => setPhraseForm({ ...phraseForm, content: e.target.value })} rows={6} placeholder="输入常用语或固定段落..." />
          </FormField>
        </div>
      </Drawer>

      {/* ============ 抽屉：联系人画像编辑 ============ */}
      <Drawer
        open={contactDrawerOpen}
        onClose={() => setContactDrawerOpen(false)}
        title={editingContact ? '编辑联系人画像' : '新建联系人画像'}
        size="md"
        footer={
          <>
            <Button variant="ghost" onClick={() => setContactDrawerOpen(false)}>取消</Button>
            <Button variant="primary" onClick={handleSaveContact} loading={contactSaving}>保存</Button>
          </>
        }
      >
        <div className={styles.formBody}>
          <FormField label="姓名"><Input value={contactForm.name} onChange={(e) => setContactForm({ ...contactForm, name: e.target.value })} placeholder="联系人姓名" /></FormField>
          <FormField label="邮箱"><Input value={contactForm.email} onChange={(e) => setContactForm({ ...contactForm, email: e.target.value })} placeholder="contact@example.com" /></FormField>
          <FormField label="公司"><Input value={contactForm.company} onChange={(e) => setContactForm({ ...contactForm, company: e.target.value })} placeholder="所属公司" /></FormField>
          <FormField label="职位"><Input value={contactForm.title} onChange={(e) => setContactForm({ ...contactForm, title: e.target.value })} placeholder="职位头衔" /></FormField>
          <FormField label="与我的关系"><Input value={contactForm.relationship} onChange={(e) => setContactForm({ ...contactForm, relationship: e.target.value })} placeholder="如：直属领导 / 重要客户 / 合作伙伴" /></FormField>
          <FormField label="惯用称呼"><Input value={contactForm.preferred_address} onChange={(e) => setContactForm({ ...contactForm, preferred_address: e.target.value })} placeholder="如：李总 / 张老师 / Alex" /></FormField>
          <FormField label="沟通偏好"><Textarea value={contactForm.communication_pref} onChange={(e) => setContactForm({ ...contactForm, communication_pref: e.target.value })} rows={3} placeholder="如：喜欢结论先行、英文邮件、抄送助手..." /></FormField>
          <FormField label="我的备注（AI 永不覆盖）"><Textarea value={contactForm.manual_notes} onChange={(e) => setContactForm({ ...contactForm, manual_notes: e.target.value })} rows={3} placeholder="手动备注信息..." /></FormField>
          {editingContact && (
            <FormField label="AI 往来总结"><Textarea value={contactForm.ai_summary} onChange={(e) => setContactForm({ ...contactForm, ai_summary: e.target.value })} rows={3} /></FormField>
          )}
          <FormField label="标签" hint="逗号分隔"><Input value={contactForm.tags} onChange={(e) => setContactForm({ ...contactForm, tags: e.target.value })} placeholder="如：VIP, 商务" /></FormField>
          <FormField label="锁定手动字段" hint="锁定后 AI 只追加往来总结，不修改上方手动字段">
            <label className={styles.switch}>
              <input type="checkbox" checked={contactForm.manual_locked} onChange={(e) => setContactForm({ ...contactForm, manual_locked: e.target.checked })} />
              <span className={styles.slider} />
            </label>
          </FormField>
        </div>
      </Drawer>

      {/* ============ 抽屉：事项与主题脉络编辑 ============ */}
      <Drawer
        open={topicDrawerOpen}
        onClose={() => setTopicDrawerOpen(false)}
        title={editingTopic ? '编辑事项脉络' : '新建事项脉络'}
        size="md"
        footer={
          <>
            <Button variant="ghost" onClick={() => setTopicDrawerOpen(false)}>取消</Button>
            <Button variant="primary" onClick={handleSaveTopic} loading={topicSaving}>保存</Button>
          </>
        }
      >
        <div className={styles.formBody}>
          <FormField label="事项标题" required><Input value={topicForm.title} onChange={(e) => setTopicForm({ ...topicForm, title: e.target.value })} placeholder="如：Q4 华东区合作项目" /></FormField>
          <FormField label="状态">
            <Select value={topicForm.status} onChange={(e) => setTopicForm({ ...topicForm, status: e.target.value })}>
              <option value="active">进行中</option>
              <option value="pending">待跟进</option>
              <option value="archived">已完结</option>
            </Select>
          </FormField>
          <FormField label="脉络摘要" required><Textarea value={topicForm.summary} onChange={(e) => setTopicForm({ ...topicForm, summary: e.target.value })} rows={4} placeholder="当前背景与核心进展..." /></FormField>
          <FormField label="待办与约定" hint="每行一条"><Textarea value={topicForm.commitmentsText} onChange={(e) => setTopicForm({ ...topicForm, commitmentsText: e.target.value })} rows={3} placeholder="周五前提交报价单&#10;下周二安排线上评审" /></FormField>
          <FormField label="关联参与人邮箱" hint="逗号或空格分隔"><Input value={topicForm.relatedEmailsText} onChange={(e) => setTopicForm({ ...topicForm, relatedEmailsText: e.target.value })} placeholder="a@example.com, b@example.com" /></FormField>
          <FormField label="标签" hint="逗号分隔"><Input value={topicForm.tags} onChange={(e) => setTopicForm({ ...topicForm, tags: e.target.value })} placeholder="项目, 合同" /></FormField>
          <FormField label="锁定摘要与状态" hint="锁定后 AI 仅追加时间线和待办，不覆盖手写摘要">
            <label className={styles.switch}>
              <input type="checkbox" checked={topicForm.manual_locked} onChange={(e) => setTopicForm({ ...topicForm, manual_locked: e.target.checked })} />
              <span className={styles.slider} />
            </label>
          </FormField>
        </div>
      </Drawer>

      {/* ============ 抽屉：参考资料编辑 ============ */}
      <Drawer
        open={docDrawerOpen}
        onClose={() => setDocDrawerOpen(false)}
        title={editingDoc ? '编辑参考资料' : '新建参考资料'}
        size="lg"
        footer={
          <>
            <Button variant="ghost" onClick={() => setDocDrawerOpen(false)}>取消</Button>
            <Button variant="primary" onClick={handleSaveDoc} loading={docSaving}>保存</Button>
          </>
        }
      >
        <div className={styles.formBody}>
          <FormField label="资料标题" required><Input value={docForm.title} onChange={(e) => setDocForm({ ...docForm, title: e.target.value })} placeholder="如：公司产品介绍与报价标准" /></FormField>
          <FormField label="类型">
            <Select value={docForm.doc_type} onChange={(e) => setDocForm({ ...docForm, doc_type: e.target.value })}>
              <option value="note">手动笔记</option>
              <option value="faq">FAQ / 规范</option>
              <option value="upload">上传文档</option>
              <option value="attachment">邮件附件</option>
            </Select>
          </FormField>
          <FormField label="核心摘要" hint="留空时自动取正文前 200 字"><Textarea value={docForm.summary} onChange={(e) => setDocForm({ ...docForm, summary: e.target.value })} rows={2} /></FormField>
          <FormField label="关键要点" hint="每行一条"><Textarea value={docForm.keyPointsText} onChange={(e) => setDocForm({ ...docForm, keyPointsText: e.target.value })} rows={3} /></FormField>
          <FormField label="标签" hint="逗号分隔"><Input value={docForm.tags} onChange={(e) => setDocForm({ ...docForm, tags: e.target.value })} placeholder="产品, FAQ, 报价" /></FormField>
          <FormField label="正文内容" required hint="保存时会自动智能分段用于精准检索">
            <Textarea value={docForm.content} onChange={(e) => setDocForm({ ...docForm, content: e.target.value })} rows={10} placeholder="支持 Markdown 或纯文本..." />
          </FormField>
        </div>
      </Drawer>

      {/* ============ 弹窗：查看文档详情与切片 ============ */}
      <Modal
        open={docDetailModalOpen}
        onClose={() => setDocDetailModalOpen(false)}
        title={viewingDoc?.title || '资料详情'}
        size="lg"
        footer={
          <>
            {viewingDoc && (
              <Button variant="outline" onClick={() => {
                setDocDetailModalOpen(false);
                openEditDoc(viewingDoc);
              }}>
                编辑
              </Button>
            )}
            <Button variant="primary" onClick={() => setDocDetailModalOpen(false)}>关闭</Button>
          </>
        }
      >
        {viewingDoc && (
          <div className={styles.docModalBody}>
            {viewingDoc.summary && (
              <div className={styles.docModalBlock}>
                <strong>核心摘要</strong>
                <p>{viewingDoc.summary}</p>
              </div>
            )}
            {Array.isArray(viewingDoc.key_points) && viewingDoc.key_points.length > 0 && (
              <div className={styles.docModalBlock}>
                <strong>关键要点</strong>
                <ul>
                  {viewingDoc.key_points.map((kp, i) => <li key={i}>{kp}</li>)}
                </ul>
              </div>
            )}
            <div className={styles.docModalBlock}>
              <strong>完整正文（已切分为 {Array.isArray(viewingDoc.chunks) ? viewingDoc.chunks.length : 0} 个检索片段）</strong>
              <pre className={styles.docContentPre}>{viewingDoc.content}</pre>
            </div>
          </div>
        )}
      </Modal>

      {/* ============ 弹窗：从收件箱历史附件导入 ============ */}
      <Modal
        open={attModalOpen}
        onClose={() => setAttModalOpen(false)}
        title="从收件箱邮件附件导入知识库"
        size="lg"
      >
        <div className={styles.attModalBody}>
          <SearchInput
            value={attKeyword}
            onChange={(val) => {
              setAttKeyword(val);
              loadEmailAttachmentsList(val);
            }}
            placeholder="搜索发件人或邮件主题..."
          />
          {attLoading ? (
            <div className={styles.loadingState}><Spinner /></div>
          ) : emailAttachments.length === 0 ? (
            <EmptyState icon="attach" title="未找到可解析的邮件附件" description="支持 PDF、Word (.docx)、Excel (.xlsx)、Markdown、TXT、CSV、JSON 格式" />
          ) : (
            <div className={styles.attList}>
              {emailAttachments.map((item) => {
                const key = `${item.emailId}:${item.attIndex}`;
                const busy = ingestingKey === key;
                return (
                  <div key={key} className={styles.attRow}>
                    <div className={styles.attInfo}>
                      <div className={styles.attFilename}>
                        <Paperclip size={14} /> {item.filename}
                        {item.size > 0 && <small>{formatFileSize(item.size)}</small>}
                      </div>
                      <div className={styles.attMeta}>
                        来自邮件「{item.subject}」 · {item.fromName || item.fromEmail}
                      </div>
                    </div>
                    <Button
                      variant="outline"
                      size="sm"
                      loading={busy}
                      disabled={!!ingestingKey && !busy}
                      onClick={() => handleIngestEmailAttachment(item)}
                    >
                      AI 解析入库
                    </Button>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </Modal>

      {/* ============ 删除确认 ============ */}
      <ConfirmDialog
        open={!!deleteTarget}
        onClose={() => setDeleteTarget(null)}
        onConfirm={handleConfirmDelete}
        title="删除确认"
        message={`确定要删除「${deleteTarget?.title || ''}」吗？此操作不可撤销。`}
        confirmText="删除"
        tone="danger"
      />
    </div>
  );
}

function emptyProfileForm() {
  return {
    name: '',
    title: '',
    company: '',
    department: '',
    contact_info: '',
    signature_html: '',
    default_tone: '',
    default_language: '中文',
    use_honorific: true,
    other_info: '',
  };
}

function emptyContactForm() {
  return {
    name: '',
    email: '',
    company: '',
    title: '',
    relationship: '',
    preferred_address: '',
    communication_pref: '',
    manual_notes: '',
    ai_summary: '',
    tags: '',
    manual_locked: true,
  };
}

function emptyTopicForm() {
  return {
    title: '',
    status: 'active',
    summary: '',
    commitmentsText: '',
    relatedEmailsText: '',
    tags: '',
    manual_locked: true,
  };
}

function emptyDocForm() {
  return {
    title: '',
    doc_type: 'note',
    summary: '',
    keyPointsText: '',
    content: '',
    tags: '',
  };
}
