import { useState, useEffect, useCallback, useRef } from 'react';
import { Drawer } from './Drawer';
import { Button } from './Button';
import { Icon } from './Icon';
import { Spinner } from './Spinner';
import { Badge } from './Badge';
import { FormField, Input } from './FormField';
import {
  PROVIDER_PRESETS,
  getProviderById,
  mailProvider,
  applyProviderPreset,
  changeAddress,
  detectProviderFromConfig,
  formatMailError,
} from '../lib/mailProviders';
import {
  createSmtpConfig,
  updateSmtpConfig,
  testDraftConnection,
} from '../lib/smtpApi';
import styles from './MailBindWizard.module.css';

function emptyForm() {
  return {
    name: '',
    host: '',
    port: 465,
    username: '',
    password: '',
    secure: true,
    sender_name: '',
    imap_host: '',
    imap_port: 993,
    imap_secure: true,
  };
}

function formFromConfig(config) {
  return {
    name: config.name || '',
    host: config.host || '',
    port: config.port || 465,
    username: config.username || '',
    password: '',
    secure: config.secure === 1,
    sender_name: config.sender_name || '',
    imap_host: config.imap_host || '',
    imap_port: config.imap_port || 993,
    imap_secure: config.imap_secure === undefined ? true : config.imap_secure === 1,
  };
}

const STEP_LABELS = ['选择邮箱', '填写授权码', '验证并完成'];

export function MailBindWizard({
  open,
  onClose,
  editingConfig,
  onSaved,
  onRequestDelete,
  toast,
}) {
  const isEdit = Boolean(editingConfig);
  const [step, setStep] = useState(1);
  const [selectedPresetId, setSelectedPresetId] = useState(null); // string | 'custom' | null
  const [form, setForm] = useState(emptyForm());
  const [showPassword, setShowPassword] = useState(false);
  const [saving, setSaving] = useState(false);

  // 验证状态：idle | testing | passed | failed
  const [verifyStatus, setVerifyStatus] = useState('idle');
  const [verifyResult, setVerifyResult] = useState(null);
  const [saveDone, setSaveDone] = useState(false);

  // 编辑模式下的快捷测试状态
  const [editTesting, setEditTesting] = useState(false);
  const [editTestResult, setEditTestResult] = useState(null);

  const runTokenRef = useRef(0);

  // 打开抽屉时重置状态
  useEffect(() => {
    if (!open) return;
    runTokenRef.current += 1;
    setShowPassword(false);
    setSaving(false);
    setVerifyStatus('idle');
    setVerifyResult(null);
    setSaveDone(false);
    setEditTesting(false);
    setEditTestResult(null);

    if (editingConfig) {
      setForm(formFromConfig(editingConfig));
      const matched = detectProviderFromConfig(editingConfig);
      setSelectedPresetId(matched ? matched.id : 'custom');
      setStep(2);
    } else {
      setForm(emptyForm());
      setSelectedPresetId(null);
      setStep(1);
    }
  }, [open, editingConfig]);

  // 当前生效的服务商信息（优先按邮箱域名自动识别，其次按用户所选预设）
  const detectedByAddress = mailProvider(form.username);
  const activePreset =
    selectedPresetId === 'custom'
      ? detectedByAddress
      : detectedByAddress || (selectedPresetId ? getProviderById(selectedPresetId) : null);

  const buildPayload = useCallback(() => {
    const trimmedUser = form.username.trim();
    const displayName = form.name.trim() || trimmedUser;
    const payload = {
      name: displayName,
      host: form.host.trim(),
      port: Number(form.port),
      username: trimmedUser,
      secure: form.secure,
      sender_name: form.sender_name.trim() || undefined,
      imap_host: form.imap_host.trim() || undefined,
      imap_port: form.imap_port ? Number(form.imap_port) : undefined,
      imap_secure: form.imap_secure,
    };
    if (form.password) payload.password = form.password;
    return payload;
  }, [form]);

  const validateBeforeVerify = useCallback(() => {
    if (!form.username.trim()) {
      toast.error('请填写邮箱地址');
      return false;
    }
    if (!isEdit && !form.password) {
      toast.error(`请填写${activePreset?.credentialLabel || '授权码或密码'}`);
      return false;
    }
    if (!form.host.trim()) {
      toast.error('请展开「高级设置」填写发信服务器地址');
      return false;
    }
    if (!form.port) {
      toast.error('请填写发信服务器端口');
      return false;
    }
    return true;
  }, [form, isEdit, activePreset, toast]);

  /* ---------- 保存逻辑 ---------- */
  const persistConfig = useCallback(async ({ silentSuccess = false } = {}) => {
    const payload = buildPayload();
    setSaving(true);
    try {
      if (isEdit) {
        await updateSmtpConfig(editingConfig.id, payload);
        if (!silentSuccess) toast.success('邮箱设置已更新');
        onSaved?.();
        onClose();
      } else {
        await createSmtpConfig(payload);
        setSaveDone(true);
        if (!silentSuccess) toast.success('邮箱绑定成功');
        onSaved?.();
      }
      return true;
    } catch (err) {
      toast.error(err.message || '保存邮箱失败');
      return false;
    } finally {
      setSaving(false);
    }
  }, [buildPayload, isEdit, editingConfig, toast, onSaved, onClose]);

  /* ---------- 第 3 步：自动检测并保存 ---------- */
  const runVerifyAndBind = useCallback(async () => {
    const token = ++runTokenRef.current;
    setVerifyStatus('testing');
    setVerifyResult(null);
    setSaveDone(false);

    try {
      const res = await testDraftConnection({
        host: form.host.trim(),
        port: Number(form.port),
        secure: form.secure,
        username: form.username.trim(),
        password: form.password,
        imap_host: form.imap_host.trim() || undefined,
        imap_port: form.imap_port ? Number(form.imap_port) : undefined,
        imap_secure: form.imap_secure,
      });
      if (token !== runTokenRef.current) return;
      setVerifyResult(res);

      if (res.ok) {
        setVerifyStatus('passed');
        await persistConfig({ silentSuccess: true });
      } else {
        setVerifyStatus('failed');
      }
    } catch (err) {
      if (token !== runTokenRef.current) return;
      const friendly = formatMailError(err, '连接检测失败');
      setVerifyResult({
        ok: false,
        smtp: { ok: false, error: friendly },
        imap: { ok: false, skipped: !form.imap_host.trim(), error: null },
      });
      setVerifyStatus('failed');
    }
  }, [form, persistConfig]);

  /* ---------- 步骤 1 选择预设 ---------- */
  const handlePickPreset = (preset) => {
    setSelectedPresetId(preset.id);
    setForm((prev) => applyProviderPreset(prev, preset));
    setStep(2);
  };

  const handlePickCustom = () => {
    setSelectedPresetId('custom');
    setStep(2);
  };

  const handleQuickNext = () => {
    const trimmed = form.username.trim();
    if (!trimmed) {
      toast.error('请先选择邮箱类型或输入邮箱地址');
      return;
    }
    const matched = mailProvider(trimmed);
    if (matched) {
      setSelectedPresetId(matched.id);
      setForm((prev) => applyProviderPreset(prev, matched));
    } else {
      setSelectedPresetId('custom');
    }
    setStep(2);
  };

  /* ---------- 步骤 2 点击“验证并绑定” ---------- */
  const handleStartVerify = () => {
    if (!validateBeforeVerify()) return;
    setStep(3);
    runVerifyAndBind();
  };

  /* ---------- 编辑模式：测试连接 ---------- */
  const handleEditTest = async () => {
    if (!validateBeforeVerify()) return;
    setEditTesting(true);
    setEditTestResult(null);
    try {
      const res = await testDraftConnection({
        config_id: editingConfig.id,
        host: form.host.trim(),
        port: Number(form.port),
        secure: form.secure,
        username: form.username.trim(),
        password: form.password || undefined,
        imap_host: form.imap_host.trim() || undefined,
        imap_port: form.imap_port ? Number(form.imap_port) : undefined,
        imap_secure: form.imap_secure,
      });
      setEditTestResult(res);
      if (res.ok) toast.success('收发连接测试通过');
    } catch (err) {
      toast.error(err.message || '连接测试失败');
    } finally {
      setEditTesting(false);
    }
  };

  /* ---------- 底部按钮 ---------- */
  const renderFooter = () => {
    if (isEdit) {
      return (
        <div className={styles.footerSplit}>
          <div className={styles.footerGroup}>
            <Button variant="danger" onClick={onRequestDelete}>
              删除
            </Button>
            <Button variant="outline" icon="check" loading={editTesting} onClick={handleEditTest}>
              测试收发
            </Button>
          </div>
          <div className={styles.footerGroup}>
            <Button variant="ghost" onClick={onClose}>取消</Button>
            <Button variant="primary" loading={saving} onClick={() => validateBeforeVerify() && persistConfig()}>
              保存
            </Button>
          </div>
        </div>
      );
    }

    if (step === 1) {
      return (
        <div className={styles.footerSplit}>
          <span />
          <div className={styles.footerGroup}>
            <Button variant="ghost" onClick={onClose}>取消</Button>
            <Button variant="primary" icon="arrowRight" onClick={handleQuickNext} disabled={!form.username.trim()}>
              下一步
            </Button>
          </div>
        </div>
      );
    }

    if (step === 2) {
      return (
        <div className={styles.footerSplit}>
          <Button variant="ghost" icon="arrowLeft" onClick={() => setStep(1)}>
            上一步
          </Button>
          <div className={styles.footerGroup}>
            <Button variant="ghost" onClick={onClose}>取消</Button>
            <Button variant="primary" icon="check" onClick={handleStartVerify}>
              验证并绑定
            </Button>
          </div>
        </div>
      );
    }

    // step === 3
    if (verifyStatus === 'testing' || (verifyStatus === 'passed' && saving)) {
      return (
        <div className={styles.footerSplit}>
          <Button variant="ghost" icon="arrowLeft" onClick={() => { runTokenRef.current += 1; setStep(2); }}>
            返回修改
          </Button>
          <Button variant="primary" loading disabled>
            正在验证...
          </Button>
        </div>
      );
    }

    if (verifyStatus === 'passed' && saveDone) {
      return (
        <div className={styles.footerSplit}>
          <span />
          <Button variant="primary" onClick={onClose}>
            完成
          </Button>
        </div>
      );
    }

    // failed
    return (
      <div className={styles.footerSplit}>
        <Button
          variant="ghost"
          size="sm"
          loading={saving}
          onClick={() => persistConfig()}
        >
          跳过验证，先保存
        </Button>
        <div className={styles.footerGroup}>
          <Button variant="outline" onClick={() => setStep(2)}>
            返回修改
          </Button>
          <Button variant="primary" icon="refresh" onClick={runVerifyAndBind}>
            重新检测
          </Button>
        </div>
      </div>
    );
  };

  const renderCheckCard = (title, iconName, result, isPending) => {
    if (result?.skipped) {
      return (
        <div className={styles.checkItem}>
          <div className={styles.checkHead}>
            <span className={styles.checkName}>
              <Icon name={iconName} size={15} />
              {title}
            </span>
            <Badge variant="neutral" size="xs">未配置（仅发信）</Badge>
          </div>
        </div>
      );
    }

    const ok = result?.ok;
    const itemClass = isPending
      ? styles.checkItem
      : ok
        ? `${styles.checkItem} ${styles.checkItemOk}`
        : `${styles.checkItem} ${styles.checkItemFail}`;

    return (
      <div className={itemClass}>
        <div className={styles.checkHead}>
          <span className={styles.checkName}>
            <Icon name={iconName} size={15} />
            {title}
          </span>
          {isPending ? (
            <Spinner size="sm" />
          ) : ok ? (
            <Badge variant="success" size="xs" dot>连接正常</Badge>
          ) : (
            <Badge variant="danger" size="xs" dot>连接失败</Badge>
          )}
        </div>
        {!isPending && !ok && result?.error && (
          <>
            <p className={styles.checkHint}>
              <strong>{result.error.summary}：</strong>
              {result.error.hint}
            </p>
            {result.error.raw && (
              <details className={styles.checkRaw}>
                <summary>查看技术详情</summary>
                <pre>{result.error.raw}</pre>
              </details>
            )}
          </>
        )}
      </div>
    );
  };

  const title = isEdit ? '编辑邮箱' : '绑定邮箱';

  return (
    <Drawer open={open} onClose={onClose} title={title} size="lg" footer={renderFooter()}>
      {/* 新建模式步骤条 */}
      {!isEdit && (
        <div className={styles.stepper} aria-label="绑定步骤">
          {STEP_LABELS.map((label, idx) => {
            const num = idx + 1;
            const active = step === num;
            const done = step > num || (num === 3 && verifyStatus === 'passed' && saveDone);
            return (
              <div key={label} style={{ display: 'contents' }}>
                <div
                  className={`${styles.stepItem} ${active ? styles.stepItemActive : ''} ${done ? styles.stepItemDone : ''}`}
                >
                  <span className={styles.stepDot}>
                    {done ? <Icon name="check" size={12} strokeWidth={2.5} /> : num}
                  </span>
                  <span>{label}</span>
                </div>
                {idx < STEP_LABELS.length - 1 && (
                  <span className={`${styles.stepLine} ${step > num ? styles.stepLineDone : ''}`} />
                )}
              </div>
            );
          })}
        </div>
      )}

      {/* ============ 步骤 1：选择邮箱服务商 ============ */}
      {!isEdit && step === 1 && (
        <div>
          <p className={styles.stepIntro}>
            选择你要绑定的邮箱，系统会自动填好收发服务器，无需手动记忆参数。
          </p>
          <div className={styles.providerGrid}>
            {PROVIDER_PRESETS.map((preset) => (
              <button
                key={preset.id}
                type="button"
                className={`${styles.providerCard} ${selectedPresetId === preset.id ? styles.providerCardSelected : ''}`}
                onClick={() => handlePickPreset(preset)}
              >
                <span
                  className={styles.providerBadge}
                  style={{ background: preset.badgeColor }}
                  aria-hidden="true"
                >
                  {preset.badgeText}
                </span>
                <span className={styles.providerCardText}>
                  <span className={styles.providerName}>{preset.shortLabel}</span>
                  <span className={styles.providerSub}>自动配置</span>
                </span>
              </button>
            ))}
            <button
              type="button"
              className={`${styles.providerCard} ${selectedPresetId === 'custom' ? styles.providerCardSelected : ''}`}
              onClick={handlePickCustom}
            >
              <span className={`${styles.providerBadge} ${styles.providerBadgeCustom}`} aria-hidden="true">
                <Icon name="settings" size={16} />
              </span>
              <span className={styles.providerCardText}>
                <span className={styles.providerName}>其他 / 自建邮箱</span>
                <span className={styles.providerSub}>手动填服务器</span>
              </span>
            </button>
          </div>

          <div className={styles.quickDivider}>或直接输入邮箱地址</div>
          <FormField
            label="邮箱地址"
            hint={
              detectedByAddress ? (
                <span className={styles.detected}>
                  <Icon name="check" size={14} />
                  已识别为 {detectedByAddress.label}，点击下一步自动配置
                </span>
              ) : (
                '输入完整地址（如 name@qq.com），系统将尝试自动识别'
              )
            }
          >
            <Input
              value={form.username}
              placeholder="name@example.com"
              autoComplete="username"
              onChange={(e) => setForm((prev) => changeAddress(prev, e.target.value))}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  handleQuickNext();
                }
              }}
            />
          </FormField>
        </div>
      )}

      {/* ============ 步骤 2：填写邮箱与授权码（同时用于编辑模式） ============ */}
      {(isEdit || step === 2) && (
        <div className={styles.formStack}>
          {!isEdit && (
            <div className={styles.selectedBanner}>
              <div className={styles.selectedInfo}>
                {activePreset ? (
                  <span
                    className={styles.providerBadge}
                    style={{ background: activePreset.badgeColor }}
                    aria-hidden="true"
                  >
                    {activePreset.badgeText}
                  </span>
                ) : (
                  <span className={`${styles.providerBadge} ${styles.providerBadgeCustom}`} aria-hidden="true">
                    <Icon name="settings" size={16} />
                  </span>
                )}
                <div>
                  <div className={styles.selectedTitle}>
                    {activePreset ? activePreset.label : '其他 / 自建邮箱'}
                  </div>
                  <div className={styles.selectedDesc}>
                    {activePreset ? '已自动填写收发服务器参数' : '请在下方「高级设置」中填写服务器地址'}
                  </div>
                </div>
              </div>
              <button type="button" className={styles.switchLink} onClick={() => setStep(1)}>
                更换邮箱
              </button>
            </div>
          )}

          <FormField
            label="邮箱地址"
            required
            hint={
              detectedByAddress && !isEdit ? (
                <span className={styles.detected}>
                  <Icon name="check" size={14} />
                  已匹配 {detectedByAddress.label}
                </span>
              ) : undefined
            }
          >
            <Input
              autoFocus={!isEdit}
              autoComplete="username"
              value={form.username}
              placeholder={activePreset?.placeholder || 'name@example.com'}
              onChange={(e) =>
                setForm((prev) =>
                  isEdit ? { ...prev, username: e.target.value } : changeAddress(prev, e.target.value)
                )
              }
            />
          </FormField>

          <FormField
            label={activePreset?.credentialLabel || '授权码或邮箱密码'}
            required={!isEdit}
            hint={
              isEdit
                ? '留空表示不修改现有授权码'
                : activePreset
                  ? '请注意：通常不是邮箱的网页登录密码，而是专门生成的授权码/应用专用密码'
                  : '请使用邮箱服务商提供的客户端授权码或密码'
            }
          >
            <div className={styles.passwordWrap}>
              <Input
                type={showPassword ? 'text' : 'password'}
                autoComplete="new-password"
                value={form.password}
                placeholder={isEdit ? '留空不修改' : activePreset?.credentialPlaceholder || '输入授权码或密码'}
                onChange={(e) => setForm((prev) => ({ ...prev, password: e.target.value }))}
              />
              <button
                type="button"
                className={styles.eyeBtn}
                onClick={() => setShowPassword((v) => !v)}
                aria-label={showPassword ? '隐藏授权码' : '显示授权码'}
              >
                <Icon name={showPassword ? 'eyeOff' : 'eye'} size={16} />
              </button>
            </div>
          </FormField>

          {/* 授权码获取指引 */}
          {activePreset && (
            <div className={styles.guideCard}>
              <div className={styles.guideHeader}>
                <span className={styles.guideTitle}>
                  <Icon name="info" size={14} />
                  {activePreset.guideTitle}
                </span>
                {activePreset.helpUrl && (
                  <a
                    href={activePreset.helpUrl}
                    target="_blank"
                    rel="noreferrer noopener"
                    className={styles.guideLink}
                  >
                    {activePreset.helpLabel}
                    <Icon name="external" size={12} />
                  </a>
                )}
              </div>
              <ol className={styles.guideList}>
                {activePreset.guideSteps.map((text, idx) => (
                  <li key={idx}>{text}</li>
                ))}
              </ol>
            </div>
          )}

          {/* 编辑模式下的测试结果展示 */}
          {isEdit && editTestResult && (
            <div className={styles.checkList}>
              {renderCheckCard('发信服务 (SMTP)', 'send', editTestResult.smtp, false)}
              {renderCheckCard('收信服务 (IMAP)', 'inbox', editTestResult.imap, false)}
            </div>
          )}

          {/* 高级设置（常用邮箱默认收起，自定义邮箱默认展开） */}
          <details
            className={styles.advanced}
            key={isEdit ? `edit-${editingConfig.id}` : activePreset ? activePreset.id : 'custom'}
            open={!isEdit && !activePreset}
          >
            <summary>
              <Icon name="settings" size={15} />
              高级设置
              <span>显示名、备注与收发服务器参数</span>
              <Icon name="chevronDown" size={15} />
            </summary>
            <div className={styles.advancedBody}>
              <div className={styles.row2}>
                <FormField label="账号备注名" hint="用于在列表中区分不同邮箱">
                  <Input
                    value={form.name}
                    onChange={(e) => setForm((prev) => ({ ...prev, name: e.target.value }))}
                    placeholder="如：工作邮箱"
                    maxLength={100}
                  />
                </FormField>
                <FormField label="发件人显示名" hint="对方收信时看到的发件人姓名">
                  <Input
                    value={form.sender_name}
                    onChange={(e) => setForm((prev) => ({ ...prev, sender_name: e.target.value }))}
                    placeholder="如：张三"
                  />
                </FormField>
              </div>

              <div className={styles.advancedSection}>
                <h4 className={styles.advancedSectionTitle}>
                  <Icon name="send" size={14} /> 发信服务器 (SMTP)
                </h4>
                <div className={styles.row2}>
                  <FormField label="SMTP 主机" required>
                    <Input
                      value={form.host}
                      onChange={(e) => setForm((prev) => ({ ...prev, host: e.target.value }))}
                      placeholder="smtp.example.com"
                    />
                  </FormField>
                  <FormField label="端口" required>
                    <Input
                      type="number"
                      value={form.port}
                      onChange={(e) => setForm((prev) => ({ ...prev, port: e.target.value }))}
                      placeholder="465"
                    />
                  </FormField>
                </div>
                <FormField label="SSL/TLS 加密" hint="465 端口通常开启，587 端口通常关闭">
                  <label className={styles.switch}>
                    <input
                      type="checkbox"
                      checked={form.secure}
                      onChange={(e) => setForm((prev) => ({ ...prev, secure: e.target.checked }))}
                    />
                    <span className={styles.slider} />
                  </label>
                </FormField>
              </div>

              <div className={styles.advancedSection}>
                <h4 className={styles.advancedSectionTitle}>
                  <Icon name="inbox" size={14} /> 收信服务器 (IMAP)
                </h4>
                <div className={styles.row2}>
                  <FormField label="IMAP 主机" hint="留空则仅用于发信">
                    <Input
                      value={form.imap_host}
                      onChange={(e) => setForm((prev) => ({ ...prev, imap_host: e.target.value }))}
                      placeholder="imap.example.com"
                    />
                  </FormField>
                  <FormField label="端口">
                    <Input
                      type="number"
                      value={form.imap_port}
                      onChange={(e) => setForm((prev) => ({ ...prev, imap_port: e.target.value }))}
                      placeholder="993"
                    />
                  </FormField>
                </div>
                <FormField label="SSL/TLS 加密" hint="993 端口通常开启">
                  <label className={styles.switch}>
                    <input
                      type="checkbox"
                      checked={form.imap_secure}
                      onChange={(e) => setForm((prev) => ({ ...prev, imap_secure: e.target.checked }))}
                    />
                    <span className={styles.slider} />
                  </label>
                </FormField>
              </div>
            </div>
          </details>
        </div>
      )}

      {/* ============ 步骤 3：自动验证并完成 ============ */}
      {!isEdit && step === 3 && (
        <div className={styles.verifyPanel}>
          <div className={styles.verifyHero}>
            {verifyStatus === 'testing' || (verifyStatus === 'passed' && !saveDone) ? (
              <>
                <Spinner />
                <h3 className={styles.verifyTitle}>
                  {verifyStatus === 'passed' ? '验证通过，正在保存...' : '正在验证收发连接...'}
                </h3>
                <p className={styles.verifySub}>
                  正在检查 <strong>{form.username}</strong> 是否可以正常发信和收信，通常只需几秒钟。
                </p>
              </>
            ) : verifyStatus === 'passed' && saveDone ? (
              <>
                <span className={styles.verifyIconOk}>
                  <Icon name="check" size={26} />
                </span>
                <h3 className={styles.verifyTitle}>邮箱绑定成功</h3>
                <p className={styles.verifySub}>
                  <strong>{form.username}</strong> 已通过收发验证并添加到你的账号中，现在可以直接开始收发邮件。
                </p>
              </>
            ) : (
              <>
                <span className={styles.verifyIconFail}>
                  <Icon name="alertTriangle" size={26} />
                </span>
                <h3 className={styles.verifyTitle}>暂时未能连接上邮箱</h3>
                <p className={styles.verifySub}>
                  请根据下方提示检查设置后重试；如果暂时无法排查，也可以先跳过验证保存。
                </p>
              </>
            )}
          </div>

          <div className={styles.checkList}>
            {renderCheckCard(
              '发信服务 (SMTP)',
              'send',
              verifyResult?.smtp,
              verifyStatus === 'testing'
            )}
            {renderCheckCard(
              '收信服务 (IMAP)',
              'inbox',
              verifyResult?.imap || (form.imap_host.trim() ? null : { skipped: true }),
              verifyStatus === 'testing' && Boolean(form.imap_host.trim())
            )}
          </div>
        </div>
      )}
    </Drawer>
  );
}
