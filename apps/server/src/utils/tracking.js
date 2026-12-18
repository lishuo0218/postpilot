/**
 * 邮件阅读追踪工具
 *
 * 核心约定：
 * - 追踪像素只允许出现在「真正发出去」的邮件正文里；
 * - 后台预览（发送详情抽屉等）必须先把像素剥离再渲染，
 *   否则预览请求会命中 /api/email/track，把「自己看一眼」误记成「收件人已读」；
 * - 服务端再加一层同源预览识别，作为旧前端缓存 / 其他客户端的兜底。
 */

var TRACKING_PATH = '/api/email/track/';

/**
 * 获取追踪基础URL（与邮件正文中嵌入的像素地址保持一致）
 * @param {import('express').Request} [req]
 * @returns {string}
 */
function getTrackingBaseUrl(req) {
  if (process.env.TRACKING_BASE_URL) {
    return process.env.TRACKING_BASE_URL.replace(/\/+$/, '');
  }
  if (req) {
    return req.protocol + '://' + req.get('host');
  }
  return 'http://localhost:' + (process.env.PORT || 2269);
}

/**
 * 生成追踪像素 HTML
 * @param {string} trackingId
 * @param {import('express').Request} [req]
 * @returns {string}
 */
function buildTrackingPixelHtml(trackingId, req) {
  var trackingUrl = getTrackingBaseUrl(req) + TRACKING_PATH + trackingId;
  return '<img src="' + trackingUrl + '" width="1" height="1" alt="" style="display:none;border:0;outline:none;text-decoration:none;opacity:0;">';
}

/**
 * 从邮件 HTML 中剥离追踪像素（用于后台预览，避免误触发阅读统计）
 * @param {string} html
 * @returns {string}
 */
function stripTrackingPixels(html) {
  if (!html || typeof html !== 'string') return html;

  // <img src=".../api/email/track/xxx">
  var cleaned = html.replace(/<img\b[^>]*>/gi, function (tag) {
    return tag.indexOf(TRACKING_PATH) === -1 ? tag : '';
  });

  // CSS 背景图形式：url(".../api/email/track/xxx")
  cleaned = cleaned.replace(/url\(\s*(['"]?)[^)]*\/api\/email\/track\/[^)]*\)/gi, 'none');

  return cleaned;
}

/**
 * 在邮件 HTML 中嵌入追踪像素（幂等：先清掉正文里已有的追踪像素）
 * @param {string} html
 * @param {string} trackingId
 * @param {import('express').Request} [req]
 * @returns {string}
 */
function embedTrackingPixel(html, trackingId, req) {
  var source = typeof html === 'string' ? html : '';
  // 转发/二次发送的正文里可能已经带有旧像素，先剥离，避免叠加多个像素重复计数
  var cleaned = stripTrackingPixels(source);
  var pixelHtml = buildTrackingPixelHtml(trackingId, req);

  if (/<\/body>/i.test(cleaned)) {
    return cleaned.replace(/<\/body>/i, pixelHtml + '</body>');
  }
  return cleaned + pixelHtml;
}

/**
 * 判断是否为「本站后台预览」发起的像素请求
 *
 * 预览页面（如 /logs 详情抽屉）以 iframe 渲染已发送正文，
 * 浏览器会带上同源 Referer 与 Sec-Fetch-Site: same-origin。
 * 收件人邮件客户端/网页邮箱不会带本站 Referer。
 *
 * @param {import('express').Request} req
 * @returns {boolean}
 */
function isSelfPreviewRequest(req) {
  if (req.get('sec-fetch-site') === 'same-origin') {
    return true;
  }

  var referer = req.get('referer');
  if (!referer) return false;

  var refHost;
  try {
    refHost = new URL(referer).host.toLowerCase();
  } catch (e) {
    return false;
  }
  if (!refHost) return false;

  var selfHosts = [];
  var host = req.get('host');
  if (host) selfHosts.push(host.toLowerCase());

  if (process.env.TRACKING_BASE_URL) {
    try {
      selfHosts.push(new URL(process.env.TRACKING_BASE_URL).host.toLowerCase());
    } catch (e) {
      // 忽略非法的 TRACKING_BASE_URL
    }
  }

  return selfHosts.indexOf(refHost) !== -1;
}

/**
 * 提取请求中的真实客户端 IP（去除 ::ffff: 前缀）
 * @param {import('express').Request} req
 * @returns {string|null}
 */
function getClientIp(req) {
  if (!req) return null;
  var ip = req.ip || (req.socket && req.socket.remoteAddress) || '';
  if (!ip) return null;
  if (ip.indexOf('::ffff:') === 0) {
    ip = ip.slice(7);
  }
  return ip || null;
}

/**
 * 解析 User-Agent 识别操作系统与设备类型
 * @param {string} rawUa
 * @returns {{ osName: string|null, deviceType: string }}
 */
function detectOsAndDevice(rawUa) {
  if (/iPad/i.test(rawUa)) {
    return { osName: 'iPadOS', deviceType: 'tablet' };
  }
  if (/iPhone|iPod/i.test(rawUa)) {
    return { osName: 'iOS', deviceType: 'mobile' };
  }
  if (/HarmonyOS/i.test(rawUa)) {
    return { osName: 'HarmonyOS', deviceType: /Tablet|Pad/i.test(rawUa) ? 'tablet' : 'mobile' };
  }
  if (/Android/i.test(rawUa)) {
    var isTablet = !/Mobile/i.test(rawUa) || /Tablet|Pad/i.test(rawUa);
    return { osName: 'Android', deviceType: isTablet ? 'tablet' : 'mobile' };
  }
  if (/Windows/i.test(rawUa)) {
    return { osName: 'Windows', deviceType: 'desktop' };
  }
  if (/Macintosh|Mac OS X/i.test(rawUa)) {
    return { osName: 'macOS', deviceType: 'desktop' };
  }
  if (/Linux|X11/i.test(rawUa)) {
    return { osName: 'Linux', deviceType: 'desktop' };
  }
  return { osName: null, deviceType: 'unknown' };
}

/**
 * 解析追踪请求中的 User-Agent，识别邮件客户端、设备类型、系统及代理保护
 * @param {string} [ua]
 * @returns {{ clientName: string, deviceType: string, osName: string|null, isProxy: boolean, proxyName: string|null }}
 */
function parseTrackingUserAgent(ua) {
  var rawUa = typeof ua === 'string' ? ua.trim() : '';
  if (!rawUa) {
    return {
      clientName: '未知客户端',
      deviceType: 'unknown',
      osName: null,
      isProxy: false,
      proxyName: null
    };
  }

  // 1. 优先识别常见邮件隐私代理 / 图片代理 / 预览爬虫
  if (rawUa === 'Mozilla/5.0') {
    return {
      clientName: 'Apple Mail (隐私代理)',
      deviceType: 'proxy',
      osName: null,
      isProxy: true,
      proxyName: 'Apple Mail 隐私保护'
    };
  }
  if (/GoogleImageProxy/i.test(rawUa)) {
    return {
      clientName: 'Gmail',
      deviceType: 'proxy',
      osName: null,
      isProxy: true,
      proxyName: 'Gmail 图片代理'
    };
  }
  if (/YahooMailProxy/i.test(rawUa)) {
    return {
      clientName: 'Yahoo Mail',
      deviceType: 'proxy',
      osName: null,
      isProxy: true,
      proxyName: 'Yahoo Mail 代理'
    };
  }
  if (/MicrosoftPreview|SafeLinks|Outlook.*Proxy/i.test(rawUa)) {
    return {
      clientName: 'Outlook',
      deviceType: 'proxy',
      osName: null,
      isProxy: true,
      proxyName: 'Outlook 代理'
    };
  }
  if (/Slackbot|Discordbot|TelegramBot|facebookexternalhit|WhatsApp/i.test(rawUa)) {
    return {
      clientName: '预览爬虫',
      deviceType: 'proxy',
      osName: null,
      isProxy: true,
      proxyName: '消息预览代理'
    };
  }

  var osAndDevice = detectOsAndDevice(rawUa);
  var osName = osAndDevice.osName;
  var deviceType = osAndDevice.deviceType;

  // 2. 常见桌面/移动邮件客户端与国内 App WebView
  var clientName = null;
  var appRules = [
    { pattern: /Thunderbird/i, name: 'Thunderbird', device: 'desktop' },
    { pattern: /Foxmail/i, name: 'Foxmail', device: 'desktop' },
    { pattern: /Outlook-iOS/i, name: 'Outlook', os: 'iOS', device: 'mobile' },
    { pattern: /Outlook-Android/i, name: 'Outlook', os: 'Android', device: 'mobile' },
    { pattern: /Microsoft Outlook|MSOffice/i, name: 'Outlook', device: 'desktop' },
    { pattern: /Airmail/i, name: 'Airmail' },
    { pattern: /Spark/i, name: 'Spark' },
    { pattern: /MailMaster/i, name: '网易邮箱大师' },
    { pattern: /QQMail/i, name: 'QQ 邮箱' },
    { pattern: /wxwork/i, name: '企业微信' },
    { pattern: /MicroMessenger/i, name: '微信' },
    { pattern: /DingTalk/i, name: '钉钉' },
    { pattern: /Lark|Feishu/i, name: '飞书' }
  ];

  for (var i = 0; i < appRules.length; i++) {
    var rule = appRules[i];
    if (rule.pattern.test(rawUa)) {
      clientName = rule.name;
      if (rule.os && !osName) osName = rule.os;
      if (rule.device && deviceType === 'unknown') deviceType = rule.device;
      break;
    }
  }

  // Apple Mail 原生 WebView（含 AppleWebKit 与苹果设备标识，但不带常见浏览器标识）
  if (
    !clientName &&
    /AppleWebKit/i.test(rawUa) &&
    /Macintosh|iPhone|iPad|iPod/i.test(rawUa) &&
    !/Chrome|Safari|Firefox|Edg/i.test(rawUa)
  ) {
    clientName = 'Apple Mail';
  }

  // 3. 网页邮箱浏览器兜底识别
  if (!clientName) {
    if (/Edg\/|EdgA\/|EdgiOS\//i.test(rawUa)) {
      clientName = 'Edge';
    } else if (/OPR\/|Opera/i.test(rawUa)) {
      clientName = 'Opera';
    } else if (/Firefox\/|FxiOS\//i.test(rawUa)) {
      clientName = 'Firefox';
    } else if (/Chrome\/|CriOS\//i.test(rawUa)) {
      clientName = 'Chrome';
    } else if (/Safari\//i.test(rawUa)) {
      clientName = 'Safari';
    } else {
      clientName = '邮件客户端';
    }
  }

  return {
    clientName: clientName,
    deviceType: deviceType,
    osName: osName,
    isProxy: false,
    proxyName: null
  };
}

/**
 * 统一判断一条 email_logs 记录是否可追踪
 * @param {object} row
 * @returns {boolean}
 */
function isTrackableLogRow(row) {
  return Boolean(
    row &&
      row.trackable === 1 &&
      row.tracking_id &&
      row.status !== 'failed' &&
      row.status !== 'cancelled' &&
      row.status !== 'pending'
  );
}

module.exports = {
  getTrackingBaseUrl,
  buildTrackingPixelHtml,
  stripTrackingPixels,
  embedTrackingPixel,
  isSelfPreviewRequest,
  getClientIp,
  parseTrackingUserAgent,
  isTrackableLogRow
};