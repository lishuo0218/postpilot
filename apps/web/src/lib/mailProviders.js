/**
 * 常用邮箱服务商预设与授权码获取指引
 *
 * - 支持按域名自动识别（qq/foxmail/163/126/yeah/gmail/outlook/icloud/sina/sohu）
 * - 支持快捷卡片一键选择（含腾讯/阿里/网易企业邮等自定义域名邮箱）
 * - 为普通用户提供简明分步指引和官方直达链接
 */

const PRESET_LIST = [
  {
    id: 'qq',
    shortLabel: 'QQ 邮箱',
    label: 'QQ 邮箱',
    domains: ['qq.com', 'vip.qq.com', 'foxmail.com'],
    badgeText: 'QQ',
    badgeColor: '#12b7f5',
    placeholder: 'name@qq.com',
    credentialLabel: '授权码',
    credentialPlaceholder: '输入 16 位授权码（非 QQ 密码）',
    host: 'smtp.qq.com',
    port: 465,
    secure: true,
    imap_host: 'imap.qq.com',
    imap_port: 993,
    imap_secure: true,
    guideTitle: '如何获取 QQ 邮箱授权码',
    guideSteps: [
      '打开电脑网页版 QQ 邮箱，点击顶部「设置 → 账号与安全」。',
      '找到「POP3/IMAP/SMTP/Exchange/CardDAV 服务」，开启「IMAP/SMTP 服务」。',
      '按提示完成微信/短信验证，复制生成的 16 位授权码粘贴到下方。',
    ],
    helpUrl: 'https://mail.qq.com/',
    helpLabel: '前往 QQ 邮箱',
  },
  {
    id: 'netease-163',
    shortLabel: '网易 163',
    label: '网易 163 邮箱',
    domains: ['163.com'],
    badgeText: '163',
    badgeColor: '#d43c33',
    placeholder: 'name@163.com',
    credentialLabel: '授权码',
    credentialPlaceholder: '输入客户端授权密码（非登录密码）',
    host: 'smtp.163.com',
    port: 465,
    secure: true,
    imap_host: 'imap.163.com',
    imap_port: 993,
    imap_secure: true,
    guideTitle: '如何获取网易 163 授权码',
    guideSteps: [
      '登录 163 邮箱网页版，点击右上角「设置 → POP3/SMTP/IMAP」。',
      '开启「IMAP/SMTP 服务」（推荐同时开启 POP3/SMTP）。',
      '点击「新增授权密码」完成验证，复制生成的授权码粘贴到下方。',
    ],
    helpUrl: 'https://mail.163.com/',
    helpLabel: '前往 163 邮箱',
  },
  {
    id: 'netease-126',
    shortLabel: '网易 126',
    label: '网易 126 邮箱',
    domains: ['126.com', 'yeah.net'],
    badgeText: '126',
    badgeColor: '#2aa156',
    placeholder: 'name@126.com',
    credentialLabel: '授权码',
    credentialPlaceholder: '输入客户端授权密码（非登录密码）',
    host: 'smtp.126.com',
    port: 465,
    secure: true,
    imap_host: 'imap.126.com',
    imap_port: 993,
    imap_secure: true,
    guideTitle: '如何获取网易 126 / Yeah 授权码',
    guideSteps: [
      '登录 126 或 Yeah 邮箱网页版，点击顶部「设置 → POP3/SMTP/IMAP」。',
      '开启「IMAP/SMTP 服务」。',
      '点击「新增授权密码」完成短信验证，复制授权码粘贴到下方。',
    ],
    helpUrl: 'https://mail.126.com/',
    helpLabel: '前往 126 邮箱',
  },
  {
    id: 'gmail',
    shortLabel: 'Gmail',
    label: 'Gmail',
    domains: ['gmail.com', 'googlemail.com'],
    badgeText: 'G',
    badgeColor: '#ea4335',
    placeholder: 'name@gmail.com',
    credentialLabel: '应用专用密码',
    credentialPlaceholder: '输入 16 位应用专用密码',
    host: 'smtp.gmail.com',
    port: 465,
    secure: true,
    imap_host: 'imap.gmail.com',
    imap_port: 993,
    imap_secure: true,
    guideTitle: '如何获取 Gmail 应用专用密码',
    guideSteps: [
      '前往 Google 账号「安全性」页面，确认已开启「两步验证」。',
      '在顶部搜索「应用专用密码」，输入名称（如 PostPilot）并创建。',
      '复制生成的 16 位密码（可去掉空格）粘贴到下方。',
    ],
    helpUrl: 'https://myaccount.google.com/apppasswords',
    helpLabel: '获取应用专用密码',
  },
  {
    id: 'qq-exmail',
    shortLabel: '腾讯企业邮',
    label: '腾讯企业邮',
    domains: [],
    badgeText: '企',
    badgeColor: '#2b7de9',
    placeholder: 'name@company.com',
    credentialLabel: '客户端专用密码',
    credentialPlaceholder: '输入客户端专用密码（或邮箱密码）',
    host: 'smtp.exmail.qq.com',
    port: 465,
    secure: true,
    imap_host: 'imap.exmail.qq.com',
    imap_port: 993,
    imap_secure: true,
    guideTitle: '腾讯企业邮配置说明',
    guideSteps: [
      '登录企业微信/腾讯企业邮网页版，进入「设置 → 客户端设置」。',
      '开启「IMAP/SMTP 服务」；如开启了安全登录，请点击「生成新密码」。',
      '填写完整企业邮箱地址与客户端专用密码即可。',
    ],
    helpUrl: 'https://exmail.qq.com/',
    helpLabel: '前往腾讯企业邮',
  },
  {
    id: 'aliyun-exmail',
    shortLabel: '阿里企业邮',
    label: '阿里企业邮',
    domains: ['aliyun.com'],
    badgeText: '阿',
    badgeColor: '#ff6a00',
    placeholder: 'name@company.com',
    credentialLabel: '邮箱密码或授权密码',
    credentialPlaceholder: '输入客户端安全密码（或邮箱密码）',
    host: 'smtp.qiye.aliyun.com',
    port: 465,
    secure: true,
    imap_host: 'imap.qiye.aliyun.com',
    imap_port: 993,
    imap_secure: true,
    guideTitle: '阿里企业邮配置说明',
    guideSteps: [
      '登录阿里邮箱网页版，进入「设置 → 账户与安全 → 账户安全」。',
      '如果开启了「三方客户端安全密码」，请生成并使用专用密码。',
      '否则可直接输入企业邮箱的登录密码。',
    ],
    helpUrl: 'https://qiye.aliyun.com/',
    helpLabel: '前往阿里企业邮',
  },
  {
    id: 'netease-exmail',
    shortLabel: '网易企业邮',
    label: '网易企业邮',
    domains: [],
    badgeText: '网',
    badgeColor: '#c92a2a',
    placeholder: 'name@company.com',
    credentialLabel: '客户端授权密码',
    credentialPlaceholder: '输入客户端授权密码（或登录密码）',
    host: 'smtphz.qiye.163.com',
    port: 465,
    secure: true,
    imap_host: 'imaphz.qiye.163.com',
    imap_port: 993,
    imap_secure: true,
    guideTitle: '网易企业邮配置说明',
    guideSteps: [
      '登录网易企业邮网页版，进入「设置 → 邮箱密码管理 → 客户端授权密码」。',
      '开启并生成客户端授权密码（若企业未开启安全限制，也可使用登录密码）。',
      '如服务器在华东以外区域，可在高级设置中改为 smtp.qiye.163.com。',
    ],
    helpUrl: 'https://qiye.163.com/',
    helpLabel: '前往网易企业邮',
  },
  {
    id: 'icloud',
    shortLabel: 'iCloud',
    label: 'iCloud 邮箱',
    domains: ['icloud.com', 'me.com', 'mac.com'],
    badgeText: 'iC',
    badgeColor: '#3b82f6',
    placeholder: 'name@icloud.com',
    credentialLabel: 'App 专用密码',
    credentialPlaceholder: '输入 Apple 生成的专用密码',
    host: 'smtp.mail.me.com',
    port: 587,
    secure: false,
    imap_host: 'imap.mail.me.com',
    imap_port: 993,
    imap_secure: true,
    guideTitle: '如何获取 iCloud App 专用密码',
    guideSteps: [
      '登录 Apple 账户页面（account.apple.com）。',
      '进入「登录与安全性 → App 专用密码」，点击生成新密码。',
      '将生成的 16 位密码粘贴到下方（注意：这里使用 587 端口）。',
    ],
    helpUrl: 'https://account.apple.com/',
    helpLabel: '前往 Apple 账户',
  },
  {
    id: 'outlook',
    shortLabel: 'Outlook',
    label: 'Outlook / Hotmail',
    domains: ['outlook.com', 'hotmail.com', 'live.com', 'msn.com'],
    badgeText: 'O',
    badgeColor: '#0078d4',
    placeholder: 'name@outlook.com',
    credentialLabel: '应用密码 / 密码',
    credentialPlaceholder: '输入应用密码或邮箱密码',
    host: 'smtp-mail.outlook.com',
    port: 587,
    secure: false,
    imap_host: 'outlook.office365.com',
    imap_port: 993,
    imap_secure: true,
    guideTitle: 'Outlook / Hotmail 配置说明',
    guideSteps: [
      '登录 Outlook 网页版「设置 → 邮件 → 同步电子邮件」，确认开启 IMAP。',
      '如果账号开启了两步验证，请在 Microsoft 安全设置中创建「应用密码」。',
      '部分个人 Outlook 账号微软已逐步停用基础密码登录，如失败请确认账户策略。',
    ],
    helpUrl: 'https://account.microsoft.com/security',
    helpLabel: 'Microsoft 安全设置',
  },
  {
    id: 'sina',
    shortLabel: '新浪邮箱',
    label: '新浪邮箱',
    domains: ['sina.com', 'sina.cn'],
    badgeText: '浪',
    badgeColor: '#e6162d',
    placeholder: 'name@sina.com',
    credentialLabel: '授权码',
    credentialPlaceholder: '输入新浪邮箱客户端授权码',
    host: 'smtp.sina.com',
    port: 465,
    secure: true,
    imap_host: 'imap.sina.com',
    imap_port: 993,
    imap_secure: true,
    guideTitle: '如何获取新浪邮箱授权码',
    guideSteps: [
      '登录新浪邮箱网页版，进入「设置 → 客户端 POP/IMAP/SMTP」。',
      '开启「IMAP4/SMTP 服务」，按提示完成安全验证。',
      '复制生成的客户端授权码粘贴到下方。',
    ],
    helpUrl: 'https://mail.sina.com.cn/',
    helpLabel: '前往新浪邮箱',
  },
  {
    id: 'sohu',
    shortLabel: '搜狐邮箱',
    label: '搜狐邮箱',
    domains: ['sohu.com'],
    badgeText: '搜',
    badgeColor: '#f59e0b',
    placeholder: 'name@sohu.com',
    credentialLabel: '独立密码 / 授权码',
    credentialPlaceholder: '输入客户端独立密码',
    host: 'smtp.sohu.com',
    port: 465,
    secure: true,
    imap_host: 'imap.sohu.com',
    imap_port: 993,
    imap_secure: true,
    guideTitle: '如何获取搜狐邮箱独立密码',
    guideSteps: [
      '登录搜狐邮箱网页版，进入「设置 → POP3/SMTP/IMAP」。',
      '开启「IMAP/SMTP 服务」并生成客户端独立密码。',
      '复制该密码粘贴到下方。',
    ],
    helpUrl: 'https://mail.sohu.com/',
    helpLabel: '前往搜狐邮箱',
  },
];

// 特殊域名主机覆盖（如 yeah.net / foxmail.com）
const DOMAIN_HOST_OVERRIDES = {
  'yeah.net': {
    label: '网易 Yeah 邮箱',
    host: 'smtp.yeah.net',
    imap_host: 'imap.yeah.net',
  },
  'foxmail.com': {
    label: 'Foxmail',
    host: 'smtp.qq.com',
    imap_host: 'imap.qq.com',
  },
  'vip.qq.com': {
    label: 'QQ VIP 邮箱',
    host: 'smtp.qq.com',
    imap_host: 'imap.qq.com',
  },
  'hotmail.com': {
    label: 'Hotmail',
  },
  'live.com': {
    label: 'Live 邮箱',
  },
};

const domainMap = new Map();
for (const preset of PRESET_LIST) {
  for (const domain of preset.domains) {
    domainMap.set(domain, preset);
  }
}

export const PROVIDER_PRESETS = PRESET_LIST;

export function getProviderById(id) {
  return PRESET_LIST.find((p) => p.id === id) || null;
}

/**
 * 根据邮箱地址自动识别服务商配置
 */
export function mailProvider(address = '') {
  const match = /^[^@\s]+@([^@\s]+)$/.exec(String(address).trim().toLowerCase());
  if (!match) return null;
  const domain = match[1];
  const preset = domainMap.get(domain);
  if (!preset) return null;
  const override = DOMAIN_HOST_OVERRIDES[domain];
  return override ? { ...preset, ...override } : preset;
}

/**
 * 选择服务商预设时更新表单服务器字段
 */
export function applyProviderPreset(form, preset) {
  if (!preset) {
    return {
      ...form,
      host: form.host || '',
      port: form.port || 465,
      secure: form.secure ?? true,
      imap_host: form.imap_host || '',
      imap_port: form.imap_port || 993,
      imap_secure: form.imap_secure ?? true,
    };
  }
  return {
    ...form,
    host: preset.host,
    port: preset.port,
    secure: preset.secure,
    imap_host: preset.imap_host,
    imap_port: preset.imap_port,
    imap_secure: preset.imap_secure,
  };
}

/**
 * 修改邮箱地址时自动识别并填入服务器参数（保留用户手动改过的名称）
 */
export function changeAddress(form, username) {
  const previous = mailProvider(form.username);
  const next = mailProvider(username);
  const trimmed = username.trim();
  const updated = { ...form, username };
  if (!form.name || form.name === form.username.trim()) {
    updated.name = trimmed;
  }
  if (next?.host !== previous?.host) {
    Object.assign(updated, {
      host: next?.host || '',
      port: next ? next.port : '',
      secure: next ? next.secure : true,
      imap_host: next?.imap_host || '',
      imap_port: next ? next.imap_port : 993,
      imap_secure: next ? next.imap_secure : true,
      password: '',
    });
  }
  return updated;
}

/**
 * 从已有配置反推最匹配的服务商预设（用于卡片展示与编辑指引）
 */
export function detectProviderFromConfig(config) {
  if (!config) return null;
  const byEmail = mailProvider(config.username);
  if (byEmail) return byEmail;
  if (config.host) {
    const byHost = PRESET_LIST.find((p) => p.host.toLowerCase() === String(config.host).toLowerCase());
    if (byHost) return byHost;
  }
  return null;
}

/**
 * 将普通报错对象兜底格式化为友好的 { summary, hint, raw }
 */
export function formatMailError(err, fallbackLabel = '连接测试失败') {
  if (!err) {
    return { summary: fallbackLabel, hint: '请检查邮箱地址、授权码和网络状态后重试。', raw: '' };
  }
  if (typeof err === 'object' && err.summary) {
    return err;
  }
  return {
    summary: err.message || fallbackLabel,
    hint: err.hint || '请检查邮箱地址、授权码及服务器设置后重试。',
    raw: err.raw || '',
  };
}
