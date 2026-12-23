import { api } from '../lib/api';
import { detectProviderFromConfig } from '../lib/mailProviders';
import { Segments } from '../components/Segments';
import { MailBindWizard } from '../components/MailBindWizard';
import { MailProviderIcon } from '../components/MailProviderIcon';
/**
 * 系统配置页面
 *
 * 邮箱账号、AI 模型和消息推送配置
 * - 邮箱账号卡片网格 + 分步绑定向导
 * - 一键收发连接测试与友好状态展示
 * - AI 模型配置（API Key / API 地址 / 模型名 + 预设服务商 + 测试连接）
 * - 企业微信和飞书推送配置
 */

import { useState, useEffect, useCallback } from 'react';
import { useSearchParams } from 'react-router-dom';
import { PageHeader } from '../components/PageHeader';
import { Button } from '../components/Button';
import { Icon } from '../components/Icon';
import { Spinner } from '../components/Spinner';
import { EmptyState } from '../components/EmptyState';
import { Badge } from '../components/Badge';
import { ConfirmDialog } from '../components/ConfirmDialog';
import { FormField, Input } from '../components/FormField';
import { Select } from '../components/Select';
import { useToast } from '../lib/useToast';
import {
  fetchSmtpConfigs,
  deleteSmtpConfig,
  setDefaultSmtp,
  testDraftConnection,
  fetchWecomPushSettings,
  saveWecomPushSettings,
  testWecomPush,
  fetchFeishuPushSettings,
  saveFeishuPushSettings,
  testFeishuPush,
  fetchFeishuSsoStatus,
  unbindFeishuAccount,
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
  const atLimit = quota?.mailboxes.limit != null && configs.length >= quota.mailboxes.limit;
  const [deleteOpen, setDeleteOpen] = useState(false);

  /* ---------- 测试中状态与结果 ---------- */
  const [testingId, setTestingId] = useState(null);
  const [testResults, setTestResults] = useState({});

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

  const [feishuSettings, setFeishuSettings] = useState(null);
  const [feishuForm, setFeishuForm] = useState({ enabled: false, summary_enabled: false, app_id: '', receive_id: '', app_secret: '' });
  const [feishuLoading, setFeishuLoading] = useState(true);
  const [feishuSaving, setFeishuSaving] = useState(false);
  const [feishuTesting, setFeishuTesting] = useState(false);
  const [feishuSso, setFeishuSso] = useState(null);
  const [feishuSsoLoading, setFeishuSsoLoading] = useState(true);
  const [feishuUnbinding, setFeishuUnbinding] = useState(false);
  const [searchParams, setSearchParams] = useSearchParams();
  const canTestFeishu = !!feishuSettings?.has_secret && !!feishuSettings.app_id && !!feishuSettings.receive_id &&
    !!feishuForm.summary_enabled === !!feishuSettings.summary_enabled &&
    feishuForm.app_id.trim() === feishuSettings.app_id &&
    feishuForm.receive_id.trim() === feishuSettings.receive_id && !feishuForm.app_secret.trim();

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

  const loadFeishuSettings = useCallback(async () => {
    setFeishuLoading(true);
    try {
      const settings = await fetchFeishuPushSettings();
      setFeishuSettings(settings);
      setFeishuForm({ ...settings, app_secret: '' });
    } catch (err) {
      toast.error(err.message || '加载飞书推送配置失败');
    } finally {
      setFeishuLoading(false);
    }
  }, [toast]);

  const loadFeishuSsoStatus = useCallback(async () => {
    setFeishuSsoLoading(true);
    try {
      const status = await fetchFeishuSsoStatus();
      setFeishuSso(status);
    } catch {
      setFeishuSso(null);
    } finally {
      setFeishuSsoLoading(false);
    }
  }, []);

  useEffect(() => {
    loadConfigs();
    loadAiConfig();
    loadWecomSettings();
    loadFeishuSettings();
    loadFeishuSsoStatus();
  }, [loadConfigs, loadAiConfig, loadWecomSettings, loadFeishuSettings, loadFeishuSsoStatus]);

  useEffect(() => {
    const requestedTab = searchParams.get('tab');
    if (requestedTab === 'feishu') setTab('feishu');
    const bindResult = searchParams.get('feishu_bind');
    if (!bindResult) return;
    if (bindResult === 'success') {
      toast.success('飞书账号绑定成功，现在可以从飞书工作台免登进入');
      loadFeishuSsoStatus();
    } else if (bindResult === 'conflict') {
      toast.error('该飞书账号已绑定其他邮局账号，请先解绑后再试');
    } else if (bindResult === 'disabled') {
      toast.error('管理员尚未启用飞书工作台免登（FEISHU_SSO_APP_ID / FEISHU_SSO_APP_SECRET）');
    } else {
      toast.error('飞书账号绑定失败，请重试');
    }
    const next = new URLSearchParams(searchParams);
    next.delete('feishu_bind');
    setSearchParams(next, { replace: true });
  }, [searchParams, setSearchParams, toast, loadFeishuSsoStatus]);

  /* ---------- 邮箱编辑 ---------- */
  const openNew = () => {
    setEditingConfig(null);
    setDrawerOpen(true);
  };

  const openEdit = (config) => {
    setEditingConfig(config);
    setDrawerOpen(true);
  };

  const handleDelete = async () => {
    if (!editingConfig) return;
    try {
      await deleteSmtpConfig(editingConfig.id);
      toast.success('邮箱已删除');
      setDeleteOpen(false);
      setDrawerOpen(false);
      loadConfigs();
    } catch (err) {
      toast.error(err.message || '删除邮箱失败');
    }
  };

  const handleSetDefault = async (id) => {
    try {
      await setDefaultSmtp(id);
      toast.success('已设为默认发件邮箱');
      loadConfigs();
    } catch (err) {
      toast.error(err.message || '设置默认失败');
    }
  };

  const handleTestAccount = async (config) => {
    setTestingId(config.id);
    try {
      const res = await testDraftConnection({
        config_id: config.id,
        host: config.host,
        port: config.port,
        secure: config.secure === 1,
        username: config.username,
        imap_host: config.imap_host || undefined,
        imap_port: config.imap_port || 993,
        imap_secure: config.imap_secure === undefined ? true : config.imap_secure === 1,
      });
      setTestResults((prev) => ({ ...prev, [config.id]: res }));
      if (res.ok) {
        toast.success(`「${config.name}」收发连接正常`);
      } else {
        const failedPart = !res.smtp?.ok ? res.smtp?.error : res.imap?.error;
        toast.error(failedPart?.summary || '连接检测失败，请查看卡片提示');
      }
    } catch (err) {
      toast.error(err.message || '连接检测失败');
    } finally {
      setTestingId(null);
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

  const handleSaveFeishu = async () => {
    setFeishuSaving(true);
    try {
      const { enabled, summary_enabled, app_id, app_secret, receive_id } = feishuForm;
      const settings = await saveFeishuPushSettings({ enabled, summary_enabled, app_id, app_secret, receive_id });
      setFeishuSettings(settings);
      setFeishuForm({ ...settings, app_secret: '' });
      toast.success('飞书推送配置已保存');
    } catch (err) {
      toast.error(err.message || '保存飞书推送配置失败');
    } finally {
      setFeishuSaving(false);
    }
  };

  const handleTestFeishu = async () => {
    setFeishuTesting(true);
    try {
      await testFeishuPush();
      toast.success('测试卡片已发送，请查看飞书会话');
    } catch (err) {
      toast.error(err.message || '飞书测试推送失败');
    } finally {
      setFeishuTesting(false);
    }
  };

  const handleBindFeishu = () => {
    window.location.href = '/api/auth/feishu/start?mode=bind&next=' + encodeURIComponent('/settings?tab=feishu');
  };

  const handleUnbindFeishu = async () => {
    setFeishuUnbinding(true);
    try {
      await unbindFeishuAccount();
      toast.success('已解除飞书账号绑定');
      await loadFeishuSsoStatus();
    } catch (err) {
      toast.error(err.message || '解除飞书绑定失败');
    } finally {
      setFeishuUnbinding(false);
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
        options={[['mail','邮箱账号'], ['ai','AI 模型'], ['wecom','企业微信'], ['feishu','飞书']]}/>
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
              title="绑定你的第一个邮箱"
              description="只需选择邮箱类型、填写授权码，系统会自动完成服务器配置和收发验证。"
              action={
                <Button variant="primary" size="sm" icon="plus" disabled={atLimit} onClick={openNew}>
                  绑定邮箱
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
                  onTest={() => handleTestAccount(c)}
                  testing={testingId === c.id}
                  testResult={testResults[c.id]}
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

            <div className={styles.pushActions}>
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

      <section hidden={tab !== 'feishu'} className={styles.section}>
        <div className={styles.sectionHeader}>
          <div className={styles.sectionTitle}>
            <Icon name="bell" size={18} />
            <span>飞书推送</span>
          </div>
        </div>

        {feishuLoading && <div className={styles.loadingState}><Spinner size="sm" /></div>}
        {!feishuLoading && !feishuSettings && (
          <div className={styles.sectionBody}>
            <Button variant="outline" size="sm" onClick={loadFeishuSettings}>重新加载</Button>
          </div>
        )}
        {!feishuLoading && feishuSettings && (
          <div className={styles.sectionBody}>
            <FormField label="启用推送" hint="新邮件卡片由企业自建应用发送到指定会话。">
              <label className={styles.switch}>
                <input
                  type="checkbox"
                  aria-label="启用飞书推送"
                  checked={feishuForm.enabled}
                  disabled={feishuSaving || feishuTesting}
                  onChange={(e) => setFeishuForm({ ...feishuForm, enabled: e.target.checked })}
                />
                <span className={styles.slider} />
              </label>
            </FormField>
            <FormField
              label="AI 邮件摘要"
              hint="邮件通知会先发送。你配置的 AI 模型会在后台根据主题和正文生成摘要，完成后更新同一张卡片。"
            >
              <label className={styles.switch}>
                <input
                  type="checkbox"
                  aria-label="在飞书推送中附带 AI 邮件摘要"
                  checked={!!feishuForm.summary_enabled}
                  disabled={feishuSaving || feishuTesting}
                  onChange={(e) => setFeishuForm({ ...feishuForm, summary_enabled: e.target.checked })}
                />
                <span className={styles.slider} />
              </label>
            </FormField>
            <div className={styles.wecomGrid}>
              <FormField label="App ID" hint="在飞书开放平台的「凭证与基础信息」中查看。">
                <Input
                  aria-label="飞书 App ID"
                  value={feishuForm.app_id}
                  disabled={feishuSaving || feishuTesting}
                  placeholder="cli_..."
                  onChange={(e) => setFeishuForm({ ...feishuForm, app_id: e.target.value })}
                />
              </FormField>
              <FormField
                label="App Secret"
                hint={feishuSettings.has_secret && feishuForm.app_id.trim() === feishuSettings.app_id
                  ? '密钥已保存，留空会保留当前应用的密钥。'
                  : '填写当前 App ID 对应的密钥。'}
              >
                <Input
                  type="password"
                  aria-label="飞书 App Secret"
                  autoComplete="new-password"
                  value={feishuForm.app_secret}
                  disabled={feishuSaving || feishuTesting}
                  onChange={(e) => setFeishuForm({ ...feishuForm, app_secret: e.target.value })}
                />
              </FormField>
              <FormField label="接收目标" hint="用户的 Open ID 以 ou_ 开头，群聊的 Chat ID 以 oc_ 开头。">
                <Input
                  aria-label="飞书接收目标"
                  value={feishuForm.receive_id}
                  disabled={feishuSaving || feishuTesting}
                  placeholder="ou_... 或 oc_..."
                  onChange={(e) => setFeishuForm({ ...feishuForm, receive_id: e.target.value })}
                />
              </FormField>
            </div>
            <div className={styles.pushActions}>
              <Button
                variant="outline"
                size="sm"
                icon="send"
                onClick={handleTestFeishu}
                loading={feishuTesting}
                disabled={!canTestFeishu || feishuSaving}
                data-disabled-reason={feishuTesting ? '正在发送测试消息' : '请先保存飞书推送配置'}
              >
                发送测试
              </Button>
              <Button
                variant="primary"
                size="sm"
                onClick={handleSaveFeishu}
                loading={feishuSaving}
                disabled={feishuTesting}
              >
                保存配置
              </Button>
            </div>
          </div>
        )}

        <div className={styles.sectionHeader} style={{ borderTop: '1px solid var(--border, #e5e7eb)', marginTop: 12 }}>
          <div className={styles.sectionTitle}>
            <Icon name="link" size={18} />
            <span>工作台免登绑定</span>
          </div>
        </div>
        {feishuSsoLoading && <div className={styles.loadingState}><Spinner size="sm" /></div>}
        {!feishuSsoLoading && feishuSso && (
          <div className={styles.sectionBody}>
            {!feishuSso.enabled ? (
              <FormField
                label="绑定状态"
                hint="需在服务端配置环境变量 FEISHU_SSO_APP_ID 和 FEISHU_SSO_APP_SECRET 后启用飞书工作台免登。"
              >
                <Badge variant="default">未启用</Badge>
              </FormField>
            ) : (
              <>
                <FormField
                  label="绑定状态"
                  hint={feishuSso.bound
                    ? `已绑定${feishuSso.binding?.feishu_name ? `：${feishuSso.binding.feishu_name}` : ''}${feishuSso.binding?.feishu_email ? `（${feishuSso.binding.feishu_email}）` : ''}，Open ID 尾号 ${feishuSso.binding?.open_id_tail || ''}`
                    : '绑定后可从飞书工作台直接免登进入收件箱。'}
                >
                  <Badge variant={feishuSso.bound ? 'success' : 'default'}>
                    {feishuSso.bound ? '已绑定' : '未绑定'}
                  </Badge>
                </FormField>
                <div className={styles.pushActions}>
                  {feishuSso.bound && (
                    <Button
                      variant="outline"
                      size="sm"
                      loading={feishuUnbinding}
                      onClick={handleUnbindFeishu}
                    >
                      解除绑定
                    </Button>
                  )}
                  <Button
                    variant="primary"
                    size="sm"
                    disabled={feishuUnbinding}
                    onClick={handleBindFeishu}
                  >
                    {feishuSso.bound ? '重新绑定飞书账号' : '绑定飞书账号'}
                  </Button>
                </div>
              </>
            )}
          </div>
        )}
      </section>

      {/* ============ 绑定 / 编辑邮箱向导 ============ */}
      <MailBindWizard
        open={drawerOpen}
        onClose={() => setDrawerOpen(false)}
        editingConfig={editingConfig}
        onSaved={loadConfigs}
        onRequestDelete={() => setDeleteOpen(true)}
        toast={toast}
      />

      {/* ============ 确认删除邮箱 ============ */}
      <ConfirmDialog
        open={deleteOpen}
        onClose={() => setDeleteOpen(false)}
        onConfirm={handleDelete}
        title="删除邮箱"
        message={`确定要删除邮箱「${editingConfig?.name}」吗？此操作不可撤销。`}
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

/* ---------- 邮箱卡片 ---------- */

function SmtpCard({
  config,
  onEdit,
  onSetDefault,
  onTest,
  testing,
  testResult,
}) {
  const provider = detectProviderFromConfig(config);
  const failedError = testResult && !testResult.ok
    ? (!testResult.smtp?.ok ? testResult.smtp?.error : testResult.imap?.error)
    : null;

  return (
    <div className={styles.card}>
      <div className={styles.cardHeader}>
        <MailProviderIcon providerId={provider?.id} size={36} />
        <div className={styles.cardInfo}>
          <div className={styles.cardName}>
            {config.name}
            {config.is_default === 1 && (
              <Badge variant="primary" size="xs">默认</Badge>
            )}
            {testResult?.ok && (
              <Badge variant="success" size="xs" dot>连接正常</Badge>
            )}
            {testResult && !testResult.ok && (
              <Badge variant="danger" size="xs" dot>连接异常</Badge>
            )}
          </div>
          <div className={styles.cardEmail}>{config.username}</div>
        </div>
        <button className={styles.cardActionBtn} onClick={onEdit} aria-label="编辑">
          <Icon name="edit" size={14} />
        </button>
      </div>

      <div className={styles.cardMeta}>
        <span className={styles.metaItem} title={`发信服务器：${config.host}:${config.port}`}>
          <Icon name="send" size={12} />
          支持发信
        </span>
        {config.imap_host ? (
          <span className={styles.metaItem} title={`收信服务器：${config.imap_host}:${config.imap_port}`}>
            <Icon name="inbox" size={12} />
            支持收信
          </span>
        ) : (
          <span className={styles.metaItem}>
            <Icon name="inbox" size={12} />
            仅发信
          </span>
        )}
        {config.secure === 1 && (
          <Badge variant="neutral" size="xs">加密</Badge>
        )}
        {config.sender_name && (
          <span className={styles.metaItem}>
            <Icon name="user" size={12} />
            {config.sender_name}
          </span>
        )}
      </div>

      {failedError && (
        <div className={styles.cardErrorHint}>
          <Icon name="alertTriangle" size={13} />
          <span>{failedError.summary}：{failedError.hint}</span>
        </div>
      )}

      <div className={styles.cardFooter}>
        {config.is_default !== 1 ? (
          <button className={styles.linkBtn} onClick={onSetDefault}>
            设为默认
          </button>
        ) : (
          <span />
        )}
        <div className={styles.cardActions}>
          <Button
            variant="outline"
            size="sm"
            icon="check"
            onClick={onTest}
            loading={testing}
          >
            测试收发
          </Button>
          <Button
            variant="ghost"
            size="sm"
            icon="settings"
            onClick={onEdit}
          >
            管理
          </Button>
        </div>
      </div>
    </div>
  );
}
