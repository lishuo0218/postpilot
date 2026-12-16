import { useSearchParams } from 'react-router-dom'
import { useWorkspace } from '../lib/workspace'
/**
 * 通讯录页面
 *
 * 双栏布局：左栏分组列表 + 右栏联系人卡片网格
 * - 分组管理：增删改
 * - 联系人 CRUD：Drawer 表单编辑
 * - 联系人画像：AI 分析（话题 + 总结 + 统计）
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
  fetchContactGroups,
  createContactGroup,
  updateContactGroup,
  deleteContactGroup,
  fetchContacts,
  createContact,
  updateContact,
  deleteContact,
  fetchContactProfile,
} from '../lib/contactsApi';
import { isValidEmail } from '../lib/utils';
import styles from './Contacts.module.css';

export default function ContactsPage() {
  const toast = useToast();

  /* ---------- 数据 ---------- */
  const [groups, setGroups] = useState([]);
  const [contacts, setContacts] = useState([]);
  const [loading, setLoading] = useState(true);
  const [groupsLoading, setGroupsLoading] = useState(true);

  /* ---------- 筛选 ---------- */
  const [activeGroupId, setActiveGroupId] = useState(''); // '' = 全部
  const [params] = useSearchParams()
  const [searchKeyword, setSearchKeyword] = useState(params.get('q') || '')
  useEffect(() => {
    setSearchKeyword(params.get('q') || '')
    setActiveGroupId('')
  }, [params])

  /* ---------- 分组编辑 ---------- */
  const [groupModalOpen, setGroupModalOpen] = useState(false);
  const [editingGroup, setEditingGroup] = useState(null); // null=新建
  const [groupName, setGroupName] = useState('');
  const [groupSaving, setGroupSaving] = useState(false);
  const [groupDeleteOpen, setGroupDeleteOpen] = useState(false);

  /* ---------- 联系人编辑 ---------- */
  const [contactDrawerOpen, setContactDrawerOpen] = useState(false);
  const [editingContact, setEditingContact] = useState(null);
  const [contactForm, setContactForm] = useState(emptyContactForm());
  const [contactSaving, setContactSaving] = useState(false);
  const [contactDeleteOpen, setContactDeleteOpen] = useState(false);

  /* ---------- 联系人画像 ---------- */
  const [profileDrawerOpen, setProfileDrawerOpen] = useState(false);
  const [profileData, setProfileData] = useState(null);
  const [profileLoading, setProfileLoading] = useState(false);

  /* ---------- 加载数据 ---------- */
  const loadGroups = useCallback(async () => {
    setGroupsLoading(true);
    try {
      const data = await fetchContactGroups();
      setGroups(data);
    } catch (err) {
      toast.error(err.message || '加载分组失败');
    } finally {
      setGroupsLoading(false);
    }
  }, [toast]);

  const loadContacts = useCallback(async () => {
    setLoading(true);
    try {
      const data = await fetchContacts({
        groupId: activeGroupId || undefined,
        search: searchKeyword || undefined,
      });
      setContacts(data);
    } catch (err) {
      toast.error(err.message || '加载联系人失败');
    } finally {
      setLoading(false);
    }
  }, [activeGroupId, searchKeyword, toast]);

  useEffect(() => {
    loadGroups();
  }, [loadGroups]);

  useEffect(() => {
    loadContacts();
  }, [loadContacts]);

  /* ---------- 分组操作 ---------- */
  const openNewGroup = () => {
    setEditingGroup(null);
    setGroupName('');
    setGroupModalOpen(true);
  };

  const openEditGroup = (group) => {
    setEditingGroup(group);
    setGroupName(group.name);
    setGroupModalOpen(true);
  };

  const handleSaveGroup = async () => {
    if (!groupName.trim()) {
      toast.error('分组名称不能为空');
      return;
    }
    setGroupSaving(true);
    try {
      if (editingGroup) {
        await updateContactGroup(editingGroup.id, groupName.trim());
        toast.success('分组已更新');
      } else {
        await createContactGroup(groupName.trim());
        toast.success('分组已创建');
      }
      setGroupModalOpen(false);
      loadGroups();
    } catch (err) {
      toast.error(err.message || '保存分组失败');
    } finally {
      setGroupSaving(false);
    }
  };

  const handleDeleteGroup = async () => {
    if (!editingGroup) return;
    try {
      await deleteContactGroup(editingGroup.id);
      toast.success('分组已删除');
      setGroupDeleteOpen(false);
      setGroupModalOpen(false);
      if (activeGroupId === editingGroup.id) setActiveGroupId('');
      loadGroups();
      loadContacts();
    } catch (err) {
      toast.error(err.message || '删除分组失败');
    }
  };

  /* ---------- 联系人操作 ---------- */
  const openNewContact = () => {
    setEditingContact(null);
    setContactForm({
      ...emptyContactForm(),
      groupId: activeGroupId || '',
    });
    setContactDrawerOpen(true);
  };

  const openEditContact = (contact) => {
    setEditingContact(contact);
    setContactForm({
      name: contact.name || '',
      email: contact.email || '',
      phone: contact.phone || '',
      company: contact.company || '',
      notes: contact.notes || '',
      groupId: contact.group_id || '',
    });
    setContactDrawerOpen(true);
  };

  const handleSaveContact = async () => {
    if (!contactForm.name.trim()) {
      toast.error('姓名不能为空');
      return;
    }
    if (!contactForm.email.trim()) {
      toast.error('邮箱不能为空');
      return;
    }
    if (!isValidEmail(contactForm.email)) {
      toast.error('邮箱格式不正确');
      return;
    }

    const payload = {
      name: contactForm.name.trim(),
      email: contactForm.email.trim(),
      phone: contactForm.phone.trim() || undefined,
      company: contactForm.company.trim() || undefined,
      notes: contactForm.notes.trim() || undefined,
      groupId: contactForm.groupId || undefined,
    };

    setContactSaving(true);
    try {
      if (editingContact) {
        await updateContact(editingContact.id, payload);
        toast.success('联系人已更新');
      } else {
        await createContact(payload);
        toast.success('联系人已创建');
      }
      setContactDrawerOpen(false);
      loadContacts();
      loadGroups(); // 刷新分组的 contact_count
    } catch (err) {
      toast.error(err.message || '保存联系人失败');
    } finally {
      setContactSaving(false);
    }
  };

  const handleDeleteContact = async () => {
    if (!editingContact) return;
    try {
      await deleteContact(editingContact.id);
      toast.success('联系人已删除');
      setContactDeleteOpen(false);
      setContactDrawerOpen(false);
      loadContacts();
      loadGroups();
    } catch (err) {
      toast.error(err.message || '删除联系人失败');
    }
  };

  /* ---------- 联系人画像 ---------- */
  const openProfile = async (contact) => {
    setProfileDrawerOpen(true);
    setProfileData(null);
    setProfileLoading(true);
    try {
      const profile = await fetchContactProfile(contact.id);
      setProfileData(profile);
    } catch (err) {
      setProfileData({ contact, aiError: err.message || '加载画像失败' });
    } finally {
      setProfileLoading(false);
    }
  };

  /* ---------- 渲染 ---------- */
  const totalCount = groups.reduce((sum, g) => sum + (g.contact_count || 0), 0);

  return (
    <div className={styles.page}>
      <PageHeader
        title="通讯录"
        description={groups.length + " 个分组 · 当前显示 " + contacts.length + " 位联系人"}
        actions={
          <Button variant="primary" size="sm" icon="plus" onClick={openNewContact}>
            添加联系人
          </Button>
        }
      />

      <div className={styles.grid}>
        {/* ============ 左栏：分组 ============ */}
        <aside className={styles.sidebar}>
          <div className={styles.sidebarHeader}>
            <span className={styles.sidebarTitle}>分组</span>
            <button
              type="button"
              className={styles.iconBtn}
              onClick={openNewGroup}
              aria-label="新建分组"
            >
              <Icon name="plus" size={15} />
            </button>
          </div>

          <div className={styles.groupList}>
            <button
              type="button"
              className={`${styles.groupItem} ${!activeGroupId ? styles.groupActive : ''}`}
              onClick={() => setActiveGroupId('')}
            >
              <Icon name="contacts" size={15} />
              <span className={styles.groupName}>全部联系人</span>
              <Badge variant="neutral" size="xs">{totalCount}</Badge>
            </button>

            {groupsLoading ? (
              <div className={styles.groupLoading}><Spinner size="sm" /></div>
            ) : (
              groups.map((g) => (
                <div
                  key={g.id}
                  className={`${styles.groupItem} ${activeGroupId === g.id ? styles.groupActive : ''}`}
                  onClick={() => setActiveGroupId(g.id)}
                  onKeyDown={e => { if (e.key === "Enter" && e.target === e.currentTarget) setActiveGroupId(g.id) }}
                  role="button"
                  tabIndex={0}
                >
                  <Icon name="folder" size={15} />
                  <span className={styles.groupName}>{g.name}</span>
                  <Badge variant="neutral" size="xs">{g.contact_count}</Badge>
                  <button
                    type="button"
                    className={styles.groupEditBtn}
                    onClick={(e) => {
                      e.stopPropagation();
                      openEditGroup(g);
                    }}
                    aria-label="编辑分组"
                  >
                    <Icon name="edit" size={12} />
                  </button>
                </div>
              ))
            )}
          </div>
        </aside>

        {/* ============ 右栏：联系人列表 ============ */}
        <main className={styles.main}>
          <div className={styles.toolbar}>
            <SearchInput
              value={searchKeyword}
              onChange={setSearchKeyword}
              placeholder="搜索姓名、邮箱、公司..."
            />
          </div>

          {loading ? (
            <div className={styles.loadingState}><Spinner /></div>
          ) : contacts.length === 0 ? (
            <EmptyState
              icon="contacts"
              title={searchKeyword ? '未找到匹配的联系人' : '暂无联系人'}
              description={searchKeyword ? '尝试调整搜索条件' : '点击右上角添加第一个联系人'}
              action={
                !searchKeyword && (
                  <Button variant="primary" size="sm" icon="plus" onClick={openNewContact}>
                    添加联系人
                  </Button>
                )
              }
            />
          ) : (
            <div className={styles.cardGrid}>
              {contacts.map((c) => (
                <ContactCard
                  key={c.id}
                  contact={c}
                  onEdit={() => openEditContact(c)}
                  onProfile={() => openProfile(c)}
                />
              ))}
            </div>
          )}
        </main>
      </div>

      {/* ============ 分组编辑弹窗 ============ */}
      <Drawer
        open={groupModalOpen}
        onClose={() => setGroupModalOpen(false)}
        title={editingGroup ? '编辑分组' : '新建分组'}
        size="md"
        footer={
          <>
            {editingGroup && (
              <Button
                variant="danger"
                onClick={() => setGroupDeleteOpen(true)}
              >
                删除分组
              </Button>
            )}
            <Button variant="ghost" onClick={() => setGroupModalOpen(false)}>取消</Button>
            <Button variant="primary" onClick={handleSaveGroup} loading={groupSaving}>
              保存
            </Button>
          </>
        }
      >
        <FormField label="分组名称" required>
          <Input
            value={groupName}
            onChange={(e) => setGroupName(e.target.value)}
            placeholder="输入分组名称"
            maxLength={50}
            autoFocus
          />
        </FormField>
        {editingGroup && (
          <p className={styles.deleteHint}>
            删除分组不会删除其中的联系人，但联系人将失去分组归属。
          </p>
        )}
      </Drawer>

      {/* ============ 联系人编辑抽屉 ============ */}
      <Drawer
        open={contactDrawerOpen}
        onClose={() => setContactDrawerOpen(false)}
        title={editingContact ? '编辑联系人' : '新建联系人'}
        size="md"
        footer={
          <>
            {editingContact && (
              <Button
                variant="danger"
                onClick={() => setContactDeleteOpen(true)}
              >
                删除
              </Button>
            )}
            <Button variant="ghost" onClick={() => setContactDrawerOpen(false)}>取消</Button>
            <Button variant="primary" onClick={handleSaveContact} loading={contactSaving}>
              保存
            </Button>
          </>
        }
      >
        <div className={styles.formBody}>
          <FormField label="姓名" required>
            <Input
              value={contactForm.name}
              onChange={(e) => setContactForm({ ...contactForm, name: e.target.value })}
              placeholder="联系人姓名"
              maxLength={100}
              autoFocus
            />
          </FormField>

          <FormField label="邮箱" required>
            <Input
              type="email"
              value={contactForm.email}
              onChange={(e) => setContactForm({ ...contactForm, email: e.target.value })}
              placeholder="example@domain.com"
              maxLength={255}
            />
          </FormField>

          <FormField label="电话">
            <Input
              value={contactForm.phone}
              onChange={(e) => setContactForm({ ...contactForm, phone: e.target.value })}
              placeholder="手机号码"
              maxLength={50}
            />
          </FormField>

          <FormField label="公司">
            <Input
              value={contactForm.company}
              onChange={(e) => setContactForm({ ...contactForm, company: e.target.value })}
              placeholder="公司名称"
              maxLength={200}
            />
          </FormField>

          <FormField label="分组">
            <Select
              value={contactForm.groupId}
              onChange={(e) => setContactForm({ ...contactForm, groupId: e.target.value })}
            >
              <option value="">未分组</option>
              {groups.map((g) => (
                <option key={g.id} value={g.id}>{g.name}</option>
              ))}
            </Select>
          </FormField>

          <FormField label="备注">
            <Textarea
              value={contactForm.notes}
              onChange={(e) => setContactForm({ ...contactForm, notes: e.target.value })}
              placeholder="补充信息..."
              rows={4}
              maxLength={2000}
            />
          </FormField>
        </div>
      </Drawer>

      {/* ============ 联系人画像抽屉 ============ */}
      <Drawer
        open={profileDrawerOpen}
        onClose={() => setProfileDrawerOpen(false)}
        title="联系人画像"
        size="lg"
      >
        {profileLoading ? (
          <div className={styles.profileLoading}>
            <Spinner />
            <p>正在分析联系数据...</p>
          </div>
        ) : profileData ? (
          <ContactProfile profile={profileData} />
        ) : null}
      </Drawer>

      {/* ============ 确认删除 ============ */}
      <ConfirmDialog
        open={groupDeleteOpen}
        onClose={() => setGroupDeleteOpen(false)}
        onConfirm={handleDeleteGroup}
        title="删除分组"
        message={`确定要删除分组「${editingGroup?.name}」吗？分组内的联系人不会被删除。`}
        confirmText="删除"
        tone="danger"
      />
      <ConfirmDialog
        open={contactDeleteOpen}
        onClose={() => setContactDeleteOpen(false)}
        onConfirm={handleDeleteContact}
        title="删除联系人"
        message={`确定要删除联系人「${editingContact?.name}」吗？此操作不可撤销。`}
        confirmText="删除"
        tone="danger"
      />
    </div>
  );
}

/* ---------- 联系人卡片 ---------- */

function ContactCard({ contact, onEdit, onProfile }) {
  const { compose } = useWorkspace()
  const initial = (contact.name || contact.email || '?').charAt(0).toUpperCase();

  return (
    <div className={styles.card}>
      <div className={styles.cardHeader}>
        <div className={styles.avatar}>{initial}</div>
        <div className={styles.cardInfo}>
          <div className={styles.cardName}>{contact.name}</div>
          <div className={styles.cardEmail}>{contact.email}</div>
        </div>
        <div className={styles.cardActions}>
          <button className={styles.cardActionBtn} aria-label="写邮件" onClick={() => compose({ to: [{ name: contact.name, email: contact.email }] })}>
            <Icon name="compose" size={16}/>
          </button>
          <button className={styles.cardActionBtn} onClick={onProfile} aria-label="查看画像">
            <Icon name="user" size={14} />
          </button>
          <button className={styles.cardActionBtn} onClick={onEdit} aria-label="编辑">
            <Icon name="edit" size={14} />
          </button>
        </div>
      </div>
      <div className={styles.cardMeta}>
        {contact.company && (
          <span className={styles.metaItem}>
            <Icon name="shield" size={12} />
            {contact.company}
          </span>
        )}
        {contact.phone && (
          <span className={styles.metaItem}>
            <Icon name="mail" size={12} />
            {contact.phone}
          </span>
        )}
        {contact.group_name && (
          <Badge variant="primary" size="xs">{contact.group_name}</Badge>
        )}
      </div>
      {contact.notes && (
        <p className={styles.cardNotes}>{contact.notes}</p>
      )}
    </div>
  );
}

/* ---------- 联系人画像 ---------- */

function ContactProfile({ profile }) {
  const { contact, stats, aiConfigured, topics, summary, aiError } = profile;

  return (
    <div className={styles.profile}>
      {/* 基本信息 */}
      <section className={styles.profileSection}>
        <div className={styles.profileHeader}>
          <div className={styles.avatarLg}>
            {(contact?.name || '?').charAt(0).toUpperCase()}
          </div>
          <div>
            <h3 className={styles.profileName}>{contact?.name}</h3>
            <p className={styles.profileEmail}>{contact?.email}</p>
          </div>
        </div>
        <div className={styles.profileMeta}>
          {contact?.phone && (
            <span className={styles.metaItem}>
              <Icon name="mail" size={12} /> {contact.phone}
            </span>
          )}
          {contact?.company && (
            <span className={styles.metaItem}>
              <Icon name="shield" size={12} /> {contact.company}
            </span>
          )}
          {contact?.notes && (
            <p className={styles.profileNotes}>{contact.notes}</p>
          )}
        </div>
      </section>

      {/* 统计数据 */}
      {stats && (
        <section className={styles.profileSection}>
          <h4 className={styles.sectionTitle}>联系统计</h4>
          <div className={styles.statsGrid}>
            <StatCard label="收到邮件" value={stats.receivedCount} icon="inbox" />
            <StatCard label="发出邮件" value={stats.sentCount} icon="send" />
            <StatCard label="总通讯" value={stats.totalCount} icon="mail" />
            <StatCard
              label="回复率"
              value={stats.replyRate != null ? stats.replyRate + '%' : '-'}
              icon="refresh"
            />
          </div>
          {stats.lastContactAt && (
            <p className={styles.statLine}>
              最近联系：{new Date(stats.lastContactAt).toLocaleString('zh-CN')}
            </p>
          )}
          {stats.avgReplyHours != null && (
            <p className={styles.statLine}>
              平均回复时长：{stats.avgReplyHours} 小时
            </p>
          )}
          {Array.isArray(stats.monthlyTrend) && stats.monthlyTrend.length > 0 && (
            <div className={styles.trendBars}>
              {stats.monthlyTrend.map((m) => (
                <div key={m.month} className={styles.trendBar} data-tooltip={`${m.month}: ${m.count}封`}>
                  <div
                    className={styles.trendFill}
                    style={{ height: `${Math.min(100, m.count * 10)}%` }}
                  />
                  <span className={styles.trendLabel}>{m.month.slice(5)}</span>
                </div>
              ))}
            </div>
          )}
        </section>
      )}

      {/* AI 分析 */}
      <section className={styles.profileSection}>
        <h4 className={styles.sectionTitle}>
          <Icon name="sparkles" size={15} />
          AI 画像分析
        </h4>
        {aiError ? (
          <div className={styles.aiError}>
            <Icon name="alertTriangle" size={16} />
            <span>{aiError}</span>
          </div>
        ) : !aiConfigured ? (
          <p className={styles.aiNotConfigured}>
            未配置 AI，无法生成画像分析。请先在 AI 设置中配置。
          </p>
        ) : (
          <>
            {topics && topics.length > 0 && (
              <div className={styles.topics}>
                {topics.map((t, i) => (
                  <Badge key={i} variant="info" size="sm">{t}</Badge>
                ))}
              </div>
            )}
            {summary && (
              <p className={styles.aiSummary}>{summary}</p>
            )}
          </>
        )}
      </section>
    </div>
  );
}

function StatCard({ label, value, icon }) {
  return (
    <div className={styles.statCard}>
      <Icon name={icon} size={16} />
      <div>
        <div className={styles.statValue}>{value}</div>
        <div className={styles.statLabel}>{label}</div>
      </div>
    </div>
  );
}

/* ---------- 工具 ---------- */

function emptyContactForm() {
  return { name: '', email: '', phone: '', company: '', notes: '', groupId: '' };
}
