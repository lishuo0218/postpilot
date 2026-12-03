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

module.exports = {
  getTrackingBaseUrl,
  buildTrackingPixelHtml,
  stripTrackingPixels,
  embedTrackingPixel,
  isSelfPreviewRequest
};