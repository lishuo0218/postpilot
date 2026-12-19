import { api } from '../lib/api';
import { changeAddress, mailProvider } from '../lib/mailProviders';
import { Segments } from '../components/Segments'
/**
 * 系统配置页面
 *
 * 三部分：SMTP 配置管理 + AI 模型配置 + 企业微信推送配置
 * - SMTP 配置 CRUD（卡片网格 + Drawer 编辑）
 * - SMTP / IMAP 连接测试
 * - AI 模型配置（API Key / API 地址 / 模型名 + 预设服务商 + 测试连接）
 * - 企业微信推送配置
 */

import { useState, useEffect, useCallback } from 'react';
import { PageHeader } from '../components/PageHeader';
import { Button } from '../components/Button';
import { Icon } from '../components/Icon';
import { Spinner } from '../components/Spinner';
import { EmptyState } from '../components/EmptyState';
import { Badge } from '../components/Badge';
import { Drawer } from '../components/Drawer';
import { ConfirmDialog } from '../components/ConfirmDialog';
import { FormField, Input } from '../components/FormField';
import { Select } from '../components/Select';
import { useToast } from '../lib/useToast';
import {
  fetchSmtpConfigs,
  createSmtpConfig,
  updateSmtpConfig,
  deleteSmtpConfig,
  setDefaultSmtp,
  testSmtpConnection,
  testImapConnection,
  fetchWecomPushSettings,
  saveWecomPushSettings,
  testWecomPush,
} from '../lib/smtpApi';
import {
  fetchAiConfig,
  saveAiConfig,
  deleteAiConfig,
  testAiConnection,
  AI_PRESETS,
} from '../lib/aiApi';
import styles from './Settings.module.css';

const WECOM_MODE_OPTIONS = [
  { value: 'personal', label: '个人微信', description: '适合需要在个人微信中接收消息推送和使用 AI 助手的用户。' },
  { value: 'enterprise', label: '企业微信', description: '适合只在企业微信中接收消息推送和使用 AI 助手的用户。' },
];

export default function SettingsPage() {
  const [tab, setTab] = useState('mail')
  const toast = useToast();

  /* ---------- SMTP 数据 ---------- */
  const [quota, setQuota] = useState(null);
  const [configs, setConfigs] = useState([]);
  const [loading, setLoading] = useState(true);

  /* ---------- 编辑 ---------- */
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [editingConfig, setEditingConfig] = useState(null);
  const [form, setForm] = useState(emptyForm());
  const provider = !editingConfig && mailProvider(form.username);
  const atLimit = quota?.mailboxes.limit != null && configs.length >= quota.mailboxes.limit;
  const [saving, setSaving] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);

  /* ---------- 测试中状态 ---------- */
  const [testingSmtp, setTestingSmtp] = useState(null);
  const [testingImap, setTestingImap] = useState(null);

  /* ---------- AI 配置 ---------- */
  const [aiConfig, setAiConfig] = useState(null); // { configured, config? }
  const [aiLoading, setAiLoading] = useState(true);
  const [aiForm, setAiForm] = useState({ api_key: '', api_base_url: '', model: '' });
  const [aiSaving, setAiSaving] = useState(false);
  const [aiTesting, setAiTesting] = useState(false);
  const [aiDeleteOpen, setAiDeleteOpen] = useState(false);

  /* ---------- 企业微信推送 ---------- */
  const [wecomSettings, setWecomSettings] = useState(null);
  const [wecomLoading, setWecomLoading] = useState(true);
  const [wecomSaving, setWecomSaving] = useState(false);
  const [wecomTesting, setWecomTesting] = useState(false);

  /* ---------- 加载 SMTP 配置 ---------- */
  const loadConfigs = useCallback(async () => {
    setLoading(true);
    try {
      const data = await fetchSmtpConfigs();
      setConfigs(data);
      setQuota(await api('/api/smtp/quota').catch(() => null));
    } catch (err) {
      toast.error(err.message || '加载 SMTP 配置失败');
    } finally {
      setLoading(false);
    }
  }, [toast]);

  /* ---------- 加载 AI 配置 ---------- */
  const loadAiConfig = useCallback(async () => {
    setAiLoading(true);
    try {
      const data = await fetchAiConfig();
      setAiConfig(data);
      if (data.configured && data.config) {
        setAiForm({
          api_key: '', // 已保存的 key 不回显，留空表示不修改
          api_base_url: data.config.api_base_url || '',
          model: data.config.model || '',
        });
      }
    } catch {
      // 静默失败
    } finally {
      setAiLoading(false);
    }
  }, []);

  /* ---------- 加载企微推送配置 ---------- */
  const loadWecomSettings = useCallback(async () => {
    setWecomLoading(true);
    try {
      const data = await fetchWecomPushSettings();
      setWecomSettings({ ...data.settings, wecom_ai_model: data.wecom_ai_model ?? '' });
    } catch {
      // 静默失败
    } finally {
      setWecomLoading(false);
    }
  }, []);

  useEffect(() => {
    loadConfigs();
    loadAiConfig();
    loadWecomSettings();
  }, [loadConfigs, loadAiConfig, loadWecomSettings]);

  /* ---------- SMTP 编辑 ---------- */
  const openNew = () => {
    setEditingConfig(null);
    setForm(emptyForm());
    setDrawerOpen(true);
  };

  const openEdit = (config) => {
    setEditingConfig(config);
    setForm({
      name: config.name || '',
      host: config.host || '',
      port: config.port || '',
      username: config.username || '',
      password: '',
      secure: config.secure === 1,
      sender_name: config.sender_name || '',
      imap_host: config.imap_host || '',
      imap_port: config.imap_port || 993,
      imap_secure: config.imap_secure === undefined ? true : config.imap_secure === 1,
    });
    setDrawerOpen(true);
  };

  const handleSave = async () => {
    if (!form.name.trim()) { toast.error('配置名称不能为空'); return; }
    if (!form.host.trim()) { toast.error('SMTP 主机不能为空'); return; }
    if (!form.port) { toast.error('SMTP 端口不能为空'); return; }
    if (!form.username.trim()) { toast.error('用户名不能为空'); return; }
    if (!editingConfig && !form.password) { toast.error('密码不能为空'); return; }

    const payload = {
      name: form.name.trim(),
      host: form.host.trim(),
      port: Number(form.port),
      username: form.username.trim(),
      secure: form.secure,
      sender_name: form.sender_name.trim() || undefined,
      imap_host: form.imap_host.trim() || undefined,
      imap_port: form.imap_port ? Number(form.imap_port) : undefined,
      imap_secure: form.imap_secure,
    };
    if (form.password) payload.password = form.password;

    setSaving(true);
    try {
      if (editingConfig) {
        await updateSmtpConfig(editingConfig.id, payload);
        toast.success('配置已更新');
      } else {
        await createSmtpConfig(payload);
        toast.success('邮箱已保存，可在账号卡片测试收发连接');
      }
      setDrawerOpen(false);
      loadConfigs();
    } catch (err) {
      toast.error(err.message || '保存配置失败');
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async () => {
    if (!editingConfig) return;
    try {
      await deleteSmtpConfig(editingConfig.id);
      toast.success('配置已删除');
      setDeleteOpen(false);
      setDrawerOpen(false);
      loadConfigs();
    } catch (err) {
      toast.error(err.message || '删除配置失败');
    }
  };

  const handleSetDefault = async (id) => {
    try {
      await setDefaultSmtp(id);
      toast.success('已设为默认');
      loadConfigs();
    } catch (err) {
      toast.error(err.message || '设置默认失败');
    }
  };

  const handleTestSmtp = async (id) => {
    setTestingSmtp(id);
    try {
      await testSmtpConnection(id);
      toast.success('SMTP 连接测试成功');
    } catch (err) {
      toast.error(err.message || 'SMTP 连接测试失败');
    } finally {
      setTestingSmtp(null);
    }
  };

  const handleTestImap = async (id) => {
    setTestingImap(id);
    try {
      await testImapConnection(id);
      toast.success('IMAP 连接测试成功');
    } catch (err) {
      toast.error(err.message || 'IMAP 连接测试失败');
    } finally {
      setTestingImap(null);
    }
  };

  /* ---------- AI 配置：预设选择 ---------- */
  const applyPreset = (preset) => {
    setAiForm((prev) => ({
      ...prev,
      api_base_url: preset.api_base_url,
      model: preset.model,
    }));
  };

  /* ---------- AI 配置：保存 ---------- */
  const handleSaveAi = async () => {
    if (!aiForm.api_base_url.trim()) { toast.error('API 地址不能为空'); return; }
    if (!aiForm.model.trim()) { toast.error('模型名不能为空'); return; }
    if (!aiConfig?.configured && !aiForm.api_key.trim()) {
      toast.error('首次配置必须填写 API Key');
      return;
    }

    setAiSaving(true);
    try {
      await saveAiConfig({
        api_key: aiForm.api_key.trim() || undefined,
        api_base_url: aiForm.api_base_url.trim(),
        model: aiForm.model.trim(),
      });
      toast.success('AI 配置已保存');
      setAiForm((prev) => ({ ...prev, api_key: '' })); // 清空 key 输入
      loadAiConfig();
    } catch (err) {
      toast.error(err.message || '保存 AI 配置失败');
    } finally {
      setAiSaving(false);
    }
  };

  /* ---------- AI 配置：测试连接 ---------- */
  const handleTestAi = async () => {
    if (!aiForm.api_base_url.trim()) { toast.error('API 地址不能为空'); return; }
    if (!aiForm.model.trim()) { toast.error('模型名不能为空'); return; }
    if (!aiConfig?.configured && !aiForm.api_key.trim()) {
      toast.error('首次配置必须填写 API Key');
      return;
    }

    setAiTesting(true);
    try {
      const result = await testAiConnection({
        api_key: aiForm.api_key.trim() || undefined,
        api_base_url: aiForm.api_base_url.trim(),
        model: aiForm.model.trim(),
      });
      if (result.success) {
        toast.success(result.message || '连接成功');
      } else {
        toast.error(result.message || '连接失败');
      }
    } catch (err) {
      toast.error(err.message || '测试连接失败');
    } finally {
      setAiTesting(false);
    }
  };

  /* ---------- AI 配置：删除 ---------- */
  const handleDeleteAi = async () => {
    try {
      await deleteAiConfig();
      toast.success('AI 配置已删除');
      setAiDeleteOpen(false);
      setAiConfig({ configured: false });
      setAiForm({ api_key: '', api_base_url: '', model: '' });
    } catch (err) {
      toast.error(err.message || '删除 AI 配置失败');
    }
  };

  /* ---------- 企微推送保存 ---------- */
  const handleSaveWecom = async () => {
    setWecomSaving(true);
    try {
      await saveWecomPushSettings(wecomSettings);
      toast.success('企业微信推送配置已保存');
      loadWecomSettings();
    } catch (err) {
      toast.error(err.message || '保存企业微信推送配置失败');
    } finally {
      setWecomSaving(false);
    }
  };

  const handleTestWecom = async () => {
    setWecomTesting(true);
    try {
      await testWecomPush();
      toast.success('测试推送已发送');
    } catch (err) {
      toast.error(err.message || '测试推送失败');
    } finally {
      setWecomTesting(false);
    }
  };

  /* ---------- 渲染 ---------- */
  return (
    <div className={styles.page}>
      <PageHeader
        title="设置"
        description="配置邮箱连接、写作模型和消息通知"
        actions={
          tab === "mail" && <Button variant="primary" size="sm" icon="plus" disabled={atLimit} onClick={openNew}>
            添加邮箱
          </Button>
        }
      />

      <Segments label="设置分类" value={tab} onChange={setTab}
        options={[['mail','邮箱账号'], ['ai','AI 模型'], ['wecom','企业微信']]}/>
      {/* ============ SMTP 配置列表 ============ */}
      <section hidden={tab !== 'mail'} className={styles.section}>
        <div className={styles.sectionHeader}>
          <div className={styles.sectionTitle}>
            <Icon name="mail" size={18} />
            <span>收发账号</span>
          </div>
        </div>

        {quota && <div className={styles.usage} role="status" aria-label="资源用量">
          <div className={styles.usageGrid}>
            {Object.entries({ mailboxes: '邮箱', inbox: '收件箱邮件', sent: '已发送同步邮件', tokens: 'API 令牌' })
              .map(([key, label]) => {
                const { used, limit } = quota[key];
                const finite = limit != null && limit > 0;
                const full = limit != null && used >= limit;
                const ratio = finite ? Math.min(100, Math.round((used / limit) * 100)) : 0;
                const warn = !full && finite && ratio >= 80;
                return <div key={key} className={`${styles.metric} ${full ? styles.metricFull : ''}`}>
                  <div className={styles.metricHead}>
                    <span className={styles.metricLabel}>{label}</span>
                    {limit == null
                      ? <Badge variant="neutral" size="xs">不限</Badge>
                      : full && <Badge variant="warning" size="xs" dot>已达上限</Badge>}
                  </div>
                  <div className={styles.metricValue}>
                    <strong>{used.toLocaleString()}</strong>
                    {limit != null && <span>/ {limit.toLocaleString()}</span>}
                  </div>
                  {finite && <div className={styles.meter} aria-hidden="true">
                    <span
                      className={`${styles.meterFill} ${full || warn ? styles.meterWarn : ''}`}
                      style={{ width: `${ratio}%` }}
                    />
                  </div>}
                </div>;
              })}
          </div>
          {atLimit && <p className={styles.usageNotice}>
            <Icon name="alertTriangle" size={14} />
            <span>邮箱已达上限，如需绑定更多邮箱，请联系管理员。</span>
          </p>}
          {['inbox', 'sent'].map(key => quota[key].limit != null && quota[key].used >= quota[key].limit &&
            <p key={key} className={styles.usageNotice}>
              <Icon name="alertTriangle" size={14} />
              <span>{key === 'inbox' ? '收件箱' : '已发送邮件'}已达上限，暂停同步，请联系管理员。</span>
            </p>)}
        </div>}
        {loading ? (
          <div className={styles.loadingState}><Spinner /></div>
        ) : configs.length === 0 ? (
          <div className={styles.sectionBody}>
            <EmptyState
              icon="mail"
              title="绑定第一个邮箱"
              description="输入邮箱地址和授权码。QQ、网易和 Gmail 等常用邮箱可自动填写服务器设置。"
              action={
                <Button variant="primary" size="sm" icon="plus" disabled={atLimit} onClick={openNew}>
                  添加邮箱
                </Button>
              }
            />
          </div>
        ) : (
          <div className={styles.sectionBody}>
            <div className={styles.cardGrid}>
              {configs.map((c) => (
                <SmtpCard
                  key={c.id}
                  config={c}
                  onEdit={() => openEdit(c)}
                  onSetDefault={() => handleSetDefault(c.id)}
                  onTestSmtp={() => handleTestSmtp(c.id)}
                  onTestImap={() => handleTestImap(c.id)}
                  testingSmtp={testingSmtp === c.id}
                  testingImap={testingImap === c.id}
                />
              ))}
            </div>
          </div>
        )}
      </section>

      {/* ============ AI 模型配置 ============ */}
      <section hidden={tab !== 'ai'} className={styles.section}>
        <div className={styles.sectionHeader}>
          <div className={styles.sectionTitle}>
            <Icon name="sparkles" size={18} />
            <span>AI 模型配置</span>
          </div>
          {aiConfig?.configured && (
            <Badge variant="success" size="sm" dot>已配置</Badge>
          )}
        </div>

        {aiLoading ? (
          <div className={styles.loadingState}><Spinner /></div>
        ) : (
          <div className={styles.sectionBody}>
            {/* 预设服务商快捷选择 */}
            <div className={styles.presetRow}>
              <div className={styles.presetLabel}>快捷选择服务商：</div>
              <div className={styles.presetList}>
                {AI_PRESETS.map((p) => (
                  <button
                    key={p.id}
                    type="button"
                    className={styles.presetBtn}
                    onClick={() => applyPreset(p)}
                    data-tooltip={p.name} data-tip-detail={p.description}
                  >
                    {p.name}
                  </button>
                ))}
              </div>
            </div>

            <div className={styles.aiGrid}>
              <FormField
                label="API Key"
                required={!aiConfig?.configured}
                hint={aiConfig?.configured ? '已保存，留空表示不修改' : '首次配置必填'}
              >
                <Input
                  type="password"
                  value={aiForm.api_key}
                  onChange={(e) => setAiForm({ ...aiForm, api_key: e.target.value })}
                  placeholder="sk-..."
                  autoComplete="new-password"
                />
              </FormField>

              <FormField label="模型名" required hint="如 deepseek-chat、gpt-4o-mini">
                <Input
                  value={aiForm.model}
                  onChange={(e) => setAiForm({ ...aiForm, model: e.target.value })}
                  placeholder="deepseek-chat"
                />
              </FormField>

              <FormField label="API 地址" required hint="兼容 OpenAI 格式，无需加 /v1" className={styles.aiUrlField}>
                <Input
                  value={aiForm.api_base_url}
                  onChange={(e) => setAiForm({ ...aiForm, api_base_url: e.target.value })}
                  placeholder="https://api.deepseek.com"
                />
              </FormField>
            </div>

            <div className={styles.aiActions}>
              {aiConfig?.configured && (
                <Button
                  variant="danger"
                  size="sm"
                  onClick={() => setAiDeleteOpen(true)}
                >
                  删除配置
                </Button>
              )}
              <div className={styles.aiActionsRight}>
                <Button
                  variant="outline"
                  size="sm"
                  icon="check"
                  onClick={handleTestAi}
                  loading={aiTesting}
                >
                  测试连接
                </Button>
                <Button
                  variant="primary"
                  size="sm"
                  onClick={handleSaveAi}
                  loading={aiSaving}
                >
                  保存配置
                </Button>
              </div>
            </div>
          </div>
        )}
      </section>

      {/* ============ 企业微信推送配置 ============ */}
      <section hidden={tab !== 'wecom'} className={styles.section}>
        <div className={styles.sectionHeader}>
          <div className={styles.sectionTitle}>
            <Icon name="bell" size={18} />
            <span>企业微信推送</span>
          </div>
          {wecomSettings?.wecom_push_enabled && (
            <Badge variant="success" size="sm" dot>已启用</Badge>
          )}
        </div>

        {wecomLoading ? (
          <div className={styles.loadingState}><Spinner size="sm" /></div>
        ) : (
          <div className={styles.sectionBody}>
            <div className={styles.wecomRow}>
              <FormField label="启用推送">
                <label className={styles.switch}>
                  <input
                    type="checkbox"
                    checked={!!wecomSettings?.wecom_push_enabled}
                    onChange={(e) =>
                      setWecomSettings({ ...wecomSettings, wecom_push_enabled: e.target.checked })
                    }
                  />
                  <span className={styles.slider} />
                </label>
              </FormField>
            </div>

            <div className={styles.wecomGrid}>
              <FormField label="消息模式" hint="保存后生效。企业微信模式使用邮件卡片和 Markdown。">
                <Select
                  ariaLabel="消息模式"
                  options={WECOM_MODE_OPTIONS}
                  value={wecomSettings?.wecom_message_mode ?? 'personal'}
                  searchable={false}
                  onChange={(mode) =>
                    setWecomSettings({ ...wecomSettings, wecom_message_mode: mode })
                  }
                />
              </FormField>

              <FormField label="企业 ID">
                <Input
                  value={wecomSettings?.wecom_corp_id || ''}
                  onChange={(e) =>
                    setWecomSettings({ ...wecomSettings, wecom_corp_id: e.target.value })
                  }
                  placeholder="ww..."
                />
              </FormField>

              <FormField label="应用 Agent ID">
                <Input
                  value={wecomSettings?.wecom_agent_id || ''}
                  onChange={(e) =>
                    setWecomSettings({ ...wecomSettings, wecom_agent_id: e.target.value })
                  }
                  placeholder="1000002"
                />
              </FormField>

              <FormField label="企业密钥" hint="留空则不修改">
                <Input
                  type="password"
                  value={wecomSettings?.wecom_corp_secret || ''}
                  onChange={(e) =>
                    setWecomSettings({ ...wecomSettings, wecom_corp_secret: e.target.value })
                  }
                  placeholder="输入新的密钥..."
                />
              </FormField>

              <FormField label="推送目标用户" hint="@all 表示全员">
                <Input
                  value={wecomSettings?.wecom_to_user || ''}
                  onChange={(e) =>
                    setWecomSettings({ ...wecomSettings, wecom_to_user: e.target.value })
                  }
                  placeholder="@all 或用户ID"
                />
              </FormField>

              <FormField label="AI 模型" hint="用于企业微信回复的 AI 模型">
                <Input
                  value={wecomSettings?.wecom_ai_model || ''}
                  onChange={(e) =>
                    setWecomSettings({ ...wecomSettings, wecom_ai_model: e.target.value })
                  }
                  placeholder="deepseek-chat"
                />
              </FormField>
            </div>

            <div className={styles.wecomActions}>
              <Button
                variant="outline"
                size="sm"
                icon="send"
                onClick={handleTestWecom}
                loading={wecomTesting}
                disabled={!wecomSettings?.wecom_push_enabled}
                data-disabled-reason={wecomTesting ? '正在发送测试消息' : '请先开启企业微信推送'}
              >
                发送测试
              </Button>
              <Button
                variant="primary"
                size="sm"
                onClick={handleSaveWecom}
                loading={wecomSaving}
              >
                保存配置
              </Button>
            </div>
          </div>
        )}
      </section>

      {/* ============ 编辑抽屉 ============ */}
      <Drawer
        open={drawerOpen}
        onClose={() => setDrawerOpen(false)}
        title={editingConfig ? '编辑邮箱' : '绑定邮箱'}
        size="lg"
        footer={
          <>
            {editingConfig && (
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
        <div className={`${styles.formBody} ${styles.mailForm}`}>
          <FormField label="邮箱地址或登录名" required hint={provider ? <span className={styles.detected}><Icon name="check" size={14} />{provider.label} · 已自动填写收发服务器</span> : '自建邮箱可在下方填写服务器信息。'}>
            <Input autoFocus autoComplete="username" value={form.username} placeholder="name@qq.com"
              onChange={e => setForm(editingConfig ? { ...form, username: e.target.value } : changeAddress(form, e.target.value))} />
          </FormField>
          <FormField label="授权码或应用专用密码" required={!editingConfig}
            hint={editingConfig ? '留空表示不修改' : provider?.hint || '请使用邮箱服务商提供的客户端凭据。'}>
            <Input type="password" autoComplete="new-password" value={form.password} placeholder="输入授权码"
              onChange={e => setForm({ ...form, password: e.target.value })} />
          </FormField>
          <details className={styles.advanced} key={provider?.host || 'custom'} open={!provider}>
            <summary><Icon name="settings" size={16} />高级设置<span>账号名称与收发服务器</span><Icon name="chevronDown" size={16} /></summary>
          <div className={styles.formSection}>
            <h4 className={styles.formSectionTitle}>
              <Icon name="send" size={15} /> SMTP 发信设置
            </h4>
            <FormField label="配置名称" required>
              <Input
                value={form.name}
                onChange={(e) => setForm({ ...form, name: e.target.value })}
                placeholder="如：工作邮箱"
                maxLength={100}
              />
            </FormField>
            <div className={styles.formRow}>
              <FormField label="SMTP 主机" required>
                <Input
                  value={form.host}
                  onChange={(e) => setForm({ ...form, host: e.target.value })}
                  placeholder="smtp.example.com"
                />
              </FormField>
              <FormField label="端口" required>
                <Input
                  type="number"
                  value={form.port}
                  onChange={(e) => setForm({ ...form, port: e.target.value })}
                  placeholder="465"
                />
              </FormField>
            </div>
            <div className={styles.formRow}>
              <FormField label="发件人显示名">
                <Input
                  value={form.sender_name}
                  onChange={(e) => setForm({ ...form, sender_name: e.target.value })}
                  placeholder="张三"
                />
              </FormField>
              <FormField label="SSL/TLS 加密">
                <label className={styles.switch}>
                  <input
                    type="checkbox"
                    checked={form.secure}
                    onChange={(e) => setForm({ ...form, secure: e.target.checked })}
                  />
                  <span className={styles.slider} />
                </label>
              </FormField>
            </div>
          </div>

          <div className={styles.formSection}>
            <h4 className={styles.formSectionTitle}>
              <Icon name="inbox" size={15} /> IMAP 收信设置
            </h4>
            <p className={styles.formHint}>
              配置 IMAP 后可自动收取该账号的邮件
            </p>
            <div className={styles.formRow}>
              <FormField label="IMAP 主机">
                <Input
                  value={form.imap_host}
                  onChange={(e) => setForm({ ...form, imap_host: e.target.value })}
                  placeholder="imap.example.com"
                />
              </FormField>
              <FormField label="端口">
                <Input
                  type="number"
                  value={form.imap_port}
                  onChange={(e) => setForm({ ...form, imap_port: e.target.value })}
                  placeholder="993"
                />
              </FormField>
            </div>
            <FormField label="SSL/TLS 加密">
              <label className={styles.switch}>
                <input
                  type="checkbox"
                  checked={form.imap_secure}
                  onChange={(e) => setForm({ ...form, imap_secure: e.target.checked })}
                />
                <span className={styles.slider} />
              </label>
            </FormField>
          </div>
          </details>
        </div>
      </Drawer>

      {/* ============ 确认删除 SMTP ============ */}
      <ConfirmDialog
        open={deleteOpen}
        onClose={() => setDeleteOpen(false)}
        onConfirm={handleDelete}
        title="删除 SMTP 配置"
        message={`确定要删除配置「${editingConfig?.name}」吗？此操作不可撤销。`}
        confirmText="删除"
        tone="danger"
      />

      {/* ============ 确认删除 AI 配置 ============ */}
      <ConfirmDialog
        open={aiDeleteOpen}
        onClose={() => setAiDeleteOpen(false)}
        onConfirm={handleDeleteAi}
        title="删除 AI 配置"
        message="确定要删除 AI 模型配置吗？删除后 AI 助手将无法使用，需重新配置 API Key。"
        confirmText="删除"
        tone="danger"
      />
    </div>
  );
}

/* ---------- SMTP 卡片 ---------- */

function SmtpCard({
  config,
  onEdit,
  onSetDefault,
  onTestSmtp,
  onTestImap,
  testingSmtp,
  testingImap,
}) {
  return (
    <div className={styles.card}>
      <div className={styles.cardHeader}>
        <div className={styles.cardIcon}>
          <Icon name="mail" size={18} />
        </div>
        <div className={styles.cardInfo}>
          <div className={styles.cardName}>
            {config.name}
            {config.is_default === 1 && (
              <Badge variant="primary" size="xs">默认</Badge>
            )}
          </div>
          <div className={styles.cardEmail}>{config.username}</div>
        </div>
        <button className={styles.cardActionBtn} onClick={onEdit} aria-label="编辑">
          <Icon name="edit" size={14} />
        </button>
      </div>

      <div className={styles.cardMeta}>
        <span className={styles.metaItem}>
          <Icon name="send" size={12} />
          {config.host}:{config.port}
          {config.secure === 1 && <Badge variant="success" size="xs">SSL</Badge>}
        </span>
        {config.imap_host && (
          <span className={styles.metaItem}>
            <Icon name="inbox" size={12} />
            {config.imap_host}:{config.imap_port}
          </span>
        )}
        {config.sender_name && (
          <span className={styles.metaItem}>
            <Icon name="user" size={12} />
            {config.sender_name}
          </span>
        )}
      </div>

      <div className={styles.cardFooter}>
        {config.is_default !== 1 && (
          <button className={styles.linkBtn} onClick={onSetDefault}>
            设为默认
          </button>
        )}
        <div className={styles.cardActions}>
          <Button
            variant="outline"
            size="sm"
            icon="send"
            onClick={onTestSmtp}
            loading={testingSmtp}
          >
            测试 SMTP
          </Button>
          {config.imap_host && (
            <Button
              variant="outline"
              size="sm"
              icon="inbox"
              onClick={onTestImap}
              loading={testingImap}
            >
              测试 IMAP
            </Button>
          )}
        </div>
      </div>
    </div>
  );
}

/* ---------- 工具 ---------- */

function emptyForm() {
  return {
    name: '',
    host: '',
    port: '',
    username: '',
    password: '',
    secure: true,
    sender_name: '',
    imap_host: '',
    imap_port: 993,
    imap_secure: true,
  };
}
