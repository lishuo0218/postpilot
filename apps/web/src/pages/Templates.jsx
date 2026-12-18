import { useWorkspace } from '../lib/workspace'
/**
 * 邮件模板页面
 *
 * 卡片网格展示所有模板，Drawer 抽屉编辑（含 HtmlEditor）
 * - 模板 CRUD
 * - 变量自动检测（显示 {{var}} 标签）
 * - 预览（复用 PreviewModal）
 */

import { useState, useEffect, useCallback, useMemo } from 'react';
import { PageHeader } from '../components/PageHeader';
import { Button } from '../components/Button';
import { Icon } from '../components/Icon';
import { Spinner } from '../components/Spinner';
import { EmptyState } from '../components/EmptyState';
import { SearchInput } from '../components/SearchInput';
import { Drawer } from '../components/Drawer';
import { ConfirmDialog } from '../components/ConfirmDialog';
import { FormField, Input } from '../components/FormField';
import { HtmlEditor } from '../components/LazyEditor';
import { PreviewModal } from '../components/PreviewModal';
import { useToast } from '../lib/useToast';
import {
  fetchTemplates,
  createTemplate,
  updateTemplate,
  deleteTemplate,
} from '../lib/templatesApi';
import styles from './Templates.module.css';

export default function TemplatesPage() {
  const { compose } = useWorkspace()
  const toast = useToast();

  /* ---------- 数据 ---------- */
  const [templates, setTemplates] = useState([]);
  const [loading, setLoading] = useState(true);
  const [searchKeyword, setSearchKeyword] = useState('');

  /* ---------- 编辑 ---------- */
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [editingTemplate, setEditingTemplate] = useState(null);
  const [form, setForm] = useState({ name: '', subject: '', htmlContent: '' });
  const [saving, setSaving] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);

  /* ---------- 预览 ---------- */
  const [previewOpen, setPreviewOpen] = useState(false);
  const [previewTemplate, setPreviewTemplate] = useState(null);

  /* ---------- 加载 ---------- */
  const loadTemplates = useCallback(async () => {
    setLoading(true);
    try {
      const data = await fetchTemplates();
      setTemplates(data);
    } catch (err) {
      toast.error(err.message || '加载模板失败');
    } finally {
      setLoading(false);
    }
  }, [toast]);

  useEffect(() => {
    loadTemplates();
  }, [loadTemplates]);

  /* ---------- 筛选 ---------- */
  const filteredTemplates = useMemo(() => {
    if (!searchKeyword.trim()) return templates;
    const kw = searchKeyword.toLowerCase();
    return templates.filter(
      (t) =>
        (t.name || '').toLowerCase().includes(kw) ||
        (t.subject || '').toLowerCase().includes(kw)
    );
  }, [templates, searchKeyword]);

  /* ---------- 编辑操作 ---------- */
  const openNew = () => {
    setEditingTemplate(null);
    setForm({ name: '', subject: '', htmlContent: '' });
    setDrawerOpen(true);
  };

  const openEdit = (template) => {
    setEditingTemplate(template);
    setForm({
      name: template.name || '',
      subject: template.subject || '',
      htmlContent: template.html_content || '',
    });
    setDrawerOpen(true);
  };

  const handleSave = async () => {
    if (!form.name.trim()) {
      toast.error('模板名称不能为空');
      return;
    }
    if (!form.htmlContent.trim()) {
      toast.error('模板内容不能为空');
      return;
    }

    const payload = {
      name: form.name.trim(),
      subject: form.subject.trim() || undefined,
      htmlContent: form.htmlContent,
    };

    setSaving(true);
    try {
      if (editingTemplate) {
        await updateTemplate(editingTemplate.id, payload);
        toast.success('模板已更新');
      } else {
        await createTemplate(payload);
        toast.success('模板已创建');
      }
      setDrawerOpen(false);
      loadTemplates();
    } catch (err) {
      toast.error(err.message || '保存模板失败');
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async () => {
    if (!editingTemplate) return;
    try {
      await deleteTemplate(editingTemplate.id);
      toast.success('模板已删除');
      setDeleteOpen(false);
      setDrawerOpen(false);
      loadTemplates();
    } catch (err) {
      toast.error(err.message || '删除模板失败');
    }
  };

  /* ---------- 预览 ---------- */
  const openPreview = (template) => {
    setPreviewTemplate(template);
    setPreviewOpen(true);
  };

  /* ---------- 渲染 ---------- */
  return (
    <div className={styles.page}>
      <PageHeader
        title="邮件模板"
        description={templates.length + " 个模板 · 选择模板直接写信，或编辑 HTML 和变量"}
        actions={
          <Button variant="primary" size="sm" icon="plus" onClick={openNew}>
            新建模板
          </Button>
        }
      />

      <div className={styles.toolbar}>
        <SearchInput
          value={searchKeyword}
          onChange={setSearchKeyword}
          placeholder="搜索模板名称或主题..."
        />
      </div>

      {loading ? (
        <div className={styles.loadingState}><Spinner /></div>
      ) : filteredTemplates.length === 0 ? (
        <EmptyState
          icon="templates"
          title={searchKeyword ? '未找到匹配的模板' : '暂无模板'}
          description={searchKeyword ? '尝试调整搜索条件' : '点击右上角创建第一个邮件模板'}
          action={
            !searchKeyword && (
              <Button variant="primary" size="sm" icon="plus" onClick={openNew}>
                新建模板
              </Button>
            )
          }
        />
      ) : (
        <div className={styles.cardGrid}>
          {filteredTemplates.map((t) => {
            const vars = extractTemplateVars(t.html_content);
            return (
              <div key={t.id} className={styles.card}>
                <div className={styles.cardHeader}>
                  <div className={styles.cardIcon}>
                    <Icon name="templates" size={18} />
                  </div>
                  <div className={styles.cardInfo}>
                    <div className={styles.cardName}>{t.name}</div>
                    {t.subject && (
                      <div className={styles.cardSubject}>{t.subject}</div>
                    )}
                  </div>
                </div>

                <div className={styles.cardPreview}>
                  {extractTextSummary(t.html_content, 200)}
                </div>

                {vars.length > 0 && (
                  <div className={styles.cardVars}>
                    {vars.map((v) => (
                      <code key={v} className={styles.varChip}>{`{{${v}}}`}</code>
                    ))}
                  </div>
                )}

                <div className={styles.cardFooter}>
                  <span className={styles.cardDate}>
                    {formatDate(t.updated_at)}
                  </span>
                  <div className={styles.cardActions}>
                    <button className="link" onClick={() => compose({ template: t, subject: t.subject || '' })}>用此模板</button>
                    <button
                      className={styles.cardActionBtn}
                      onClick={() => openPreview(t)}
                      aria-label="预览"
                    >
                      <Icon name="eye" size={14} />
                    </button>
                    <button
                      className={styles.cardActionBtn}
                      onClick={() => openEdit(t)}
                      aria-label="编辑"
                    >
                      <Icon name="edit" size={14} />
                    </button>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* ============ 编辑抽屉 ============ */}
      <Drawer
        open={drawerOpen}
        onClose={() => setDrawerOpen(false)}
        title={editingTemplate ? '编辑模板' : '新建模板'}
        size="lg"
        footer={
          <>
            {editingTemplate && (
              <Button variant="danger" onClick={() => setDeleteOpen(true)}>
                删除
              </Button>
            )}
            <Button variant="ghost" onClick={() => setDrawerOpen(false)}>取消</Button>
            <Button variant="primary" onClick={handleSave} loading={saving}>
              保存
            </Button>
          </>
        }
      >
        <div className={styles.formBody}>
          <FormField label="模板名称" required>
            <Input
              value={form.name}
              onChange={(e) => setForm({ ...form, name: e.target.value })}
              placeholder="如：商务合作邀请函"
              maxLength={100}
              autoFocus
            />
          </FormField>

          <FormField label="邮件主题" hint="可选，使用模板时自动填入主题">
            <Input
              value={form.subject}
              onChange={(e) => setForm({ ...form, subject: e.target.value })}
              placeholder="如：关于{{项目}}的合作邀请"
              maxLength={200}
            />
          </FormField>

          <FormField
            label="HTML 内容"
            required
            hint="使用 {{变量名}} 插入动态内容，发送时自动替换"
          >
            <HtmlEditor
              value={form.htmlContent}
              onChange={(html) => setForm({ ...form, htmlContent: html })}
              placeholder="<p>输入模板内容...</p>"
              minHeight={360}
            />
          </FormField>
        </div>
      </Drawer>

      {/* ============ 预览弹窗 ============ */}
      <PreviewModal
        open={previewOpen}
        onClose={() => setPreviewOpen(false)}
        mode="template"
        template={previewTemplate ? {
          name: previewTemplate.name,
          subject: previewTemplate.subject,
          html_content: previewTemplate.html_content,
          variables: extractTemplateVars(previewTemplate.html_content),
        } : null}
      />

      {/* ============ 确认删除 ============ */}
      <ConfirmDialog
        open={deleteOpen}
        onClose={() => setDeleteOpen(false)}
        onConfirm={handleDelete}
        title="删除模板"
        message={`确定要删除模板「${editingTemplate?.name}」吗？此操作不可撤销。`}
        confirmText="删除"
        tone="danger"
      />
    </div>
  );
}

/* ---------- 工具函数 ---------- */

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

// 从 HTML 中提取纯文本摘要
function extractTextSummary(html, maxLen) {
  if (!html) return '';
  const text = html.replace(/<[^>]*>/g, '').replace(/\s+/g, ' ').trim();
  if (text.length <= maxLen) return text;
  return text.substring(0, maxLen) + '...';
}

function formatDate(dateStr) {
  if (!dateStr) return '';
  const d = new Date(dateStr);
  const now = new Date();
  const diff = now - d;
  if (diff < 60000) return '刚刚';
  if (diff < 3600000) return Math.floor(diff / 60000) + ' 分钟前';
  if (diff < 86400000) return Math.floor(diff / 3600000) + ' 小时前';
  if (diff < 2592000000) return Math.floor(diff / 86400000) + ' 天前';
  return d.toLocaleDateString('zh-CN');
}
