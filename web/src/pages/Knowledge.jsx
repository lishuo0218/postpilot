import { Segments } from '../components/Segments'
import { useWorkspace } from '../lib/workspace'
import { escapeHtml } from '../lib/utils'
/**
 * 知识库页面
 *
 * 双栏布局：左栏个人档案卡片 + 分类侧边栏，右栏笔记列表
 * - 个人档案：Drawer 表单编辑（姓名、职位、公司、部门、语气、语言、敬语、签名、其他）
 * - 笔记 CRUD：Drawer 表单编辑（标题、分类、标签、内容）
 * - 分类筛选 + 关键词搜索
 */

import { useState, useEffect, useCallback } from 'react';
import { PageHeader } from '../components/PageHeader';
import { Button } from '../components/Button';
import { Icon } from '../components/Icon';
import { Spinner } from '../components/Spinner';
import { EmptyState } from '../components/EmptyState';
import { SearchInput } from '../components/SearchInput';
import { Badge } from '../components/Badge';
import { Drawer } from '../components/Drawer';
import { ConfirmDialog } from '../components/ConfirmDialog';
import { FormField, Input, Textarea, Select } from '../components/FormField';
import { useToast } from '../lib/useToast';
import {
  fetchProfile,
  saveProfile,
  fetchNotes,
  fetchNoteCounts,
  createNote,
  updateNote,
  deleteNote,
} from '../lib/knowledgeApi';
import styles from './Knowledge.module.css';

/* 分类常量 */
const CATEGORIES = ['全部', '个人身份', '收件人关系', '写作偏好', '常用语', '其他'];

export default function KnowledgePage() {
  const [source, setSource] = useState('all')
  const toast = useToast();

  /* ---------- 个人档案 ---------- */
  const [profile, setProfile] = useState(null);
  const [profileLoading, setProfileLoading] = useState(true);
  const [profileDrawerOpen, setProfileDrawerOpen] = useState(false);
  const [profileForm, setProfileForm] = useState(emptyProfileForm());
  const [profileSaving, setProfileSaving] = useState(false);

  /* ---------- 笔记 ---------- */
  const [notes, setNotes] = useState([]);
  const [loading, setLoading] = useState(true);
  const [categoryCounts, setCategoryCounts] = useState({});

  /* ---------- 筛选 ---------- */
  const [activeCategory, setActiveCategory] = useState('全部');
  const [searchKeyword, setSearchKeyword] = useState('');

  /* ---------- 笔记编辑 ---------- */
  const [noteDrawerOpen, setNoteDrawerOpen] = useState(false);
  const [editingNote, setEditingNote] = useState(null);
  const [noteForm, setNoteForm] = useState(emptyNoteForm());
  const [noteSaving, setNoteSaving] = useState(false);
  const [noteDeleteOpen, setNoteDeleteOpen] = useState(false);

  /* ---------- 加载个人档案 ---------- */
  const loadProfile = useCallback(async () => {
    setProfileLoading(true);
    try {
      const data = await fetchProfile();
      setProfile(data || null);
    } catch (err) {
      toast.error(err.message || '加载个人档案失败');
    } finally {
      setProfileLoading(false);
    }
  }, [toast]);

  /* ---------- 加载笔记列表 ---------- */
  const loadNotes = useCallback(async () => {
    setLoading(true);
    try {
      const data = await fetchNotes({
        category: activeCategory,
        keyword: searchKeyword,
      });
      setNotes(data);
    } catch (err) {
      toast.error(err.message || '加载笔记失败');
    } finally {
      setLoading(false);
    }
  }, [activeCategory, searchKeyword, toast]);

  /* ---------- 加载分类计数（轻量 SQL 聚合接口，避免拉全量笔记） ---------- */
  const loadCounts = useCallback(async () => {
    try {
      const c = await fetchNoteCounts();
      const counts = { 全部: c.total || 0 };
      for (const cat of CATEGORIES) {
        if (cat === '全部') continue;
        counts[cat] = (c.byCategory && c.byCategory[cat]) || 0;
      }
      setCategoryCounts(counts);
    } catch {
      // 计数失败静默处理，不影响主流程
    }
  }, []);

  useEffect(() => {
    loadProfile();
    loadCounts();
  }, [loadProfile, loadCounts]);

  useEffect(() => {
    loadNotes();
  }, [loadNotes]);

  /* ---------- 个人档案操作 ---------- */
  const openEditProfile = () => {
    setProfileForm({
      name: profile?.name || '',
      title: profile?.title || '',
      company: profile?.company || '',
      department: profile?.department || '',
      signature_html: profile?.signature_html || '',
      default_tone: profile?.default_tone || '',
      default_language: profile?.default_language || '',
      use_honorific: !!profile?.use_honorific,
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
      loadProfile();
    } catch (err) {
      toast.error(err.message || '保存档案失败');
    } finally {
      setProfileSaving(false);
    }
  };

  /* ---------- 笔记操作 ---------- */
  const openNewNote = () => {
    setEditingNote(null);
    setNoteForm({
      ...emptyNoteForm(),
      category: activeCategory !== '全部' ? activeCategory : '个人身份',
    });
    setNoteDrawerOpen(true);
  };

  const openEditNote = (note) => {
    setEditingNote(note);
    setNoteForm({
      title: note.title || '',
      content: note.content || '',
      category: note.category || '个人身份',
      tags: Array.isArray(note.tags) ? note.tags.join(', ') : '',
    });
    setNoteDrawerOpen(true);
  };

  const handleSaveNote = async () => {
    if (!noteForm.title.trim()) {
      toast.error('标题不能为空');
      return;
    }
    const payload = {
      title: noteForm.title.trim(),
      content: noteForm.content.trim(),
      category: noteForm.category,
      // 标签输入框按中英文逗号分隔，保存时转为数组
      tags: noteForm.tags
        .split(/[,，]/)
        .map((t) => t.trim())
        .filter(Boolean),
    };
    setNoteSaving(true);
    try {
      if (editingNote) {
        await updateNote(editingNote.id, payload);
        toast.success('笔记已更新');
      } else {
        await createNote(payload);
        toast.success('笔记已创建');
      }
      setNoteDrawerOpen(false);
      loadNotes();
      loadCounts();
    } catch (err) {
      toast.error(err.message || '保存笔记失败');
    } finally {
      setNoteSaving(false);
    }
  };

  const handleDeleteNote = async () => {
    if (!editingNote) return;
    try {
      await deleteNote(editingNote.id);
      toast.success('笔记已删除');
      setNoteDeleteOpen(false);
      setNoteDrawerOpen(false);
      loadNotes();
      loadCounts();
    } catch (err) {
      toast.error(err.message || '删除笔记失败');
    }
  };

  /* ---------- 渲染 ---------- */
  const visible = notes.filter(n => source === 'all' || (source === 'auto') === (n.source === 'auto'))
  const hasFilter = source !== 'all' || searchKeyword || activeCategory !== '全部';

  return (
    <div className={styles.page}>
      <PageHeader
        title="知识库"
        description="管理 AI 写信时参考的个人档案、偏好和笔记"
        actions={
          <Button variant="primary" size="sm" icon="plus" onClick={openNewNote}>
            新建笔记
          </Button>
        }
      />

      <div className={styles.grid}>
        {/* ============ 左栏：个人档案 + 分类 ============ */}
        <aside className={styles.sidebar}>
          {/* 个人档案卡片 */}
          <div className={styles.profileCard}>
            {profileLoading ? (
              <div className={styles.profileLoading}>
                <Spinner size="sm" />
              </div>
            ) : profile ? (
              <>
                <div className={styles.profileHeader}>
                  <div className={styles.avatar}>
                    {(profile.name || '?').charAt(0).toUpperCase()}
                  </div>
                  <div className={styles.profileInfo}>
                    <div className={styles.profileName}>
                      {profile.name || '未设置'}
                    </div>
                    <div className={styles.profileSub}>
                      {[profile.title, profile.company]
                        .filter(Boolean)
                        .join(' · ') || '点击编辑完善档案'}
                    </div>
                  </div>
                </div>
                <Button
                  variant="outline"
                  size="sm"
                  icon="edit"
                  onClick={openEditProfile}
                  block
                >
                  编辑档案
                </Button>
              </>
            ) : (
              <>
                <div className={styles.profileEmpty}>
                  <Icon name="user" size={20} />
                  <span>尚未设置个人档案</span>
                </div>
                <Button
                  variant="primary"
                  size="sm"
                  icon="plus"
                  onClick={openEditProfile}
                  block
                >
                  创建档案
                </Button>
              </>
            )}
          </div>

          {/* 分类侧边栏 */}
          <div className={styles.categoryList}>
            <div className={styles.sidebarHeader}>
              <span className={styles.sidebarTitle}>分类</span>
            </div>
            <div className={styles.groupList}>
              {CATEGORIES.map((cat) => (
                <button
                  key={cat}
                  type="button"
                  className={`${styles.groupItem} ${
                    activeCategory === cat ? styles.groupActive : ''
                  }`}
                  onClick={() => setActiveCategory(cat)}
                >
                  <Icon name={categoryIcon(cat)} size={15} />
                  <span className={styles.groupName}>{cat}</span>
                  <Badge variant="neutral" size="xs">
                    {categoryCounts[cat] || 0}
                  </Badge>
                </button>
              ))}
            </div>
          </div>
        </aside>

        {/* ============ 右栏：笔记列表 ============ */}
        <main className={styles.main}>
          <Segments label="笔记来源" value={source} onChange={setSource}
            options={[['all','全部笔记'],['manual','手动记录'],['auto','自动学习']]}/>
          <div className={styles.toolbar}>
            <SearchInput
              value={searchKeyword}
              onChange={setSearchKeyword}
              placeholder="搜索笔记标题、内容..."
            />
          </div>

          {loading ? (
            <div className={styles.loadingState}>
              <Spinner />
            </div>
          ) : visible.length === 0 ? (
            <EmptyState
              icon="knowledge"
              title={hasFilter ? '未找到匹配的笔记' : '暂无笔记'}
              description={
                hasFilter ? '尝试调整搜索条件或切换分类' : '点击右上角新建第一篇笔记'
              }
              action={
                !hasFilter && (
                  <Button variant="primary" size="sm" icon="plus" onClick={openNewNote}>
                    新建笔记
                  </Button>
                )
              }
            />
          ) : (
            <div className={styles.cardGrid}>
              {visible.map((note) => (
                <NoteCard
                  key={note.id}
                  note={note}
                  onEdit={() => openEditNote(note)}
                  onDelete={() => {
                    setEditingNote(note);
                    setNoteDeleteOpen(true);
                  }}
                />
              ))}
            </div>
          )}
        </main>
      </div>

      {/* ============ 个人档案编辑抽屉 ============ */}
      <Drawer
        open={profileDrawerOpen}
        onClose={() => setProfileDrawerOpen(false)}
        title="编辑个人档案"
        size="lg"
        footer={
          <>
            <Button variant="ghost" onClick={() => setProfileDrawerOpen(false)}>
              取消
            </Button>
            <Button
              variant="primary"
              onClick={handleSaveProfile}
              loading={profileSaving}
            >
              保存
            </Button>
          </>
        }
      >
        <div className={styles.formBody}>
          <FormField label="姓名">
            <Input
              value={profileForm.name}
              onChange={(e) => setProfileForm({ ...profileForm, name: e.target.value })}
              placeholder="您的姓名"
              maxLength={100}
            />
          </FormField>

          <FormField label="职位">
            <Input
              value={profileForm.title}
              onChange={(e) => setProfileForm({ ...profileForm, title: e.target.value })}
              placeholder="如：产品经理"
              maxLength={100}
            />
          </FormField>

          <FormField label="公司">
            <Input
              value={profileForm.company}
              onChange={(e) => setProfileForm({ ...profileForm, company: e.target.value })}
              placeholder="公司名称"
              maxLength={200}
            />
          </FormField>

          <FormField label="部门">
            <Input
              value={profileForm.department}
              onChange={(e) => setProfileForm({ ...profileForm, department: e.target.value })}
              placeholder="部门名称"
              maxLength={100}
            />
          </FormField>

          <FormField label="默认语气">
            <Select
              value={profileForm.default_tone}
              onChange={(e) =>
                setProfileForm({ ...profileForm, default_tone: e.target.value })
              }
            >
              <option value="">不指定</option>
              <option value="正式">正式</option>
              <option value="友好">友好</option>
              <option value="专业">专业</option>
              <option value="亲切">亲切</option>
              <option value="严谨">严谨</option>
            </Select>
          </FormField>

          <FormField label="默认语言">
            <Select
              value={profileForm.default_language}
              onChange={(e) =>
                setProfileForm({ ...profileForm, default_language: e.target.value })
              }
            >
              <option value="">不指定</option>
              <option value="中文">中文</option>
              <option value="英文">英文</option>
              <option value="日文">日文</option>
            </Select>
          </FormField>

          <FormField label="是否使用敬语">
            <label className={styles.switch}>
              <input
                type="checkbox"
                checked={profileForm.use_honorific}
                onChange={(e) =>
                  setProfileForm({ ...profileForm, use_honorific: e.target.checked })
                }
              />
              <span className={styles.slider} />
            </label>
          </FormField>

          <FormField label="签名" hint="支持 HTML 格式">
            <Textarea
              value={profileForm.signature_html}
              onChange={(e) =>
                setProfileForm({ ...profileForm, signature_html: e.target.value })
              }
              placeholder="邮件签名内容..."
              rows={4}
            />
          </FormField>

          <FormField label="其他信息" hint="其他希望 AI 了解的个人信息">
            <Textarea
              value={profileForm.other_info}
              onChange={(e) =>
                setProfileForm({ ...profileForm, other_info: e.target.value })
              }
              placeholder="补充说明..."
              rows={4}
            />
          </FormField>
        </div>
      </Drawer>

      {/* ============ 笔记编辑抽屉 ============ */}
      <Drawer
        open={noteDrawerOpen}
        onClose={() => setNoteDrawerOpen(false)}
        title={editingNote ? '编辑笔记' : '新建笔记'}
        size="md"
        footer={
          <>
            {editingNote && (
              <Button variant="danger" onClick={() => setNoteDeleteOpen(true)}>
                删除
              </Button>
            )}
            <Button variant="ghost" onClick={() => setNoteDrawerOpen(false)}>
              取消
            </Button>
            <Button variant="primary" onClick={handleSaveNote} loading={noteSaving}>
              保存
            </Button>
          </>
        }
      >
        <div className={styles.formBody}>
          <FormField label="标题" required>
            <Input
              value={noteForm.title}
              onChange={(e) => setNoteForm({ ...noteForm, title: e.target.value })}
              placeholder="笔记标题"
              maxLength={200}
              autoFocus
            />
          </FormField>

          <FormField label="分类">
            <Select
              value={noteForm.category}
              onChange={(e) => setNoteForm({ ...noteForm, category: e.target.value })}
            >
              {CATEGORIES.filter((c) => c !== '全部').map((cat) => (
                <option key={cat} value={cat}>
                  {cat}
                </option>
              ))}
            </Select>
          </FormField>

          <FormField label="标签" hint="多个标签用逗号分隔">
            <Input
              value={noteForm.tags}
              onChange={(e) => setNoteForm({ ...noteForm, tags: e.target.value })}
              placeholder="如：客户, 重要, 季度汇报"
              maxLength={200}
            />
          </FormField>

          <FormField label="内容">
            <Textarea
              value={noteForm.content}
              onChange={(e) => setNoteForm({ ...noteForm, content: e.target.value })}
              placeholder="笔记内容..."
              rows={10}
            />
          </FormField>
        </div>
      </Drawer>

      {/* ============ 删除确认 ============ */}
      <ConfirmDialog
        open={noteDeleteOpen}
        onClose={() => setNoteDeleteOpen(false)}
        onConfirm={handleDeleteNote}
        title="删除笔记"
        message={`确定要删除笔记「${editingNote?.title}」吗？此操作不可撤销。`}
        confirmText="删除"
        tone="danger"
      />
    </div>
  );
}

/* ---------- 笔记卡片 ---------- */

function NoteCard({ note, onEdit, onDelete }) {
  const { compose } = useWorkspace()
  // 内容预览截断：前 100 字
  const preview = (note.content || '').slice(0, 100);
  const isAuto = note.source === 'auto';

  return (
    <div className={styles.card}>
      <div className={styles.cardHeader}>
        <div className={styles.cardTitle}>{note.title}</div>
        <div className={styles.cardActions}>
          <button className={styles.cardActionBtn} aria-label="引用到新邮件" onClick={() => compose({
            subject: note.title, body: escapeHtml(note.content).replaceAll('\n','<br>'), plain: true, plainText: note.content
          })}><Icon name="compose" size={15}/></button>
          <button
            type="button"
            className={styles.cardActionBtn}
            onClick={onEdit}
            aria-label="编辑"
          >
            <Icon name="edit" size={14} />
          </button>
          <button
            type="button"
            className={styles.cardActionBtn}
            onClick={onDelete}
            aria-label="删除"
          >
            <Icon name="trash" size={14} />
          </button>
        </div>
      </div>

      {preview && <p className={styles.cardContent}>{preview}</p>}

      <div className={styles.cardMeta}>
        {note.category && (
          <Badge variant="info" size="xs">
            {note.category}
          </Badge>
        )}
        {isAuto ? (
          <Badge variant="neutral" size="xs" dot>
            自动学习
          </Badge>
        ) : (
          <Badge variant="success" size="xs" dot>
            手动
          </Badge>
        )}
      </div>

      {Array.isArray(note.tags) && note.tags.length > 0 && (
        <div className={styles.cardTags}>
          {note.tags.map((tag, i) => (
            <span key={i} className={styles.tag}>
              #{tag}
            </span>
          ))}
        </div>
      )}

      {note.updated_at && (
        <div className={styles.cardTime}>
          <Icon name="clock" size={12} />
          <span>{new Date(note.updated_at).toLocaleDateString('zh-CN')}</span>
        </div>
      )}
    </div>
  );
}

/* ---------- 工具函数 ---------- */

function emptyProfileForm() {
  return {
    name: '',
    title: '',
    company: '',
    department: '',
    signature_html: '',
    default_tone: '',
    default_language: '',
    use_honorific: false,
    other_info: '',
  };
}

function emptyNoteForm() {
  return { title: '', content: '', category: '个人身份', tags: '' };
}

/* 分类对应图标 */
function categoryIcon(cat) {
  const map = {
    全部: 'knowledge',
    个人身份: 'user',
    收件人关系: 'mail',
    写作偏好: 'edit',
    常用语: 'file',
    其他: 'bookmark',
  };
  return map[cat] || 'knowledge';
}
