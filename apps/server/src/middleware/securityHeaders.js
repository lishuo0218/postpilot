const crypto = require('crypto');

/**
 * 安全HTTP头中间件配置（严格CSP + Nonce模式）
 *
 * 安全增强措施：
 * - CSP使用nonce机制，移除unsafe-inline/unsafe-eval，有效防御XSS
 * - 每个请求生成唯一nonce，注入到HTML的<script>和<style>标签
 * - 启用XSS过滤器
 * - 强制HSTS
 * - 严格的frame和资源策略
 */

// 允许的CDN脚本域名（用于script-src，不含nonce的部分）
const CDN_SCRIPT_DOMAINS = [
  'https://cdn.quilljs.com',
  'https://cdnjs.cloudflare.com',
  'https://cdn.jsdelivr.net'
];

// 允许的CDN样式域名
const CDN_STYLE_DOMAINS = [
  'https://cdn.quilljs.com',
  'https://cdnjs.cloudflare.com',
  'https://cdn.jsdelivr.net',
  'https://fonts.googleapis.com'
];

// 允许的字体来源
const FONT_SOURCES = [
  "'self'",
  'https://fonts.gstatic.com',
  'https://cdnjs.cloudflare.com',
  'data:'
];

// 允许的图片来源（邮件中可能包含任意外部图片）
const IMG_SOURCES = [
  "'self'",
  'data:',
  'https:'
];

// 允许的连接来源
const CONNECT_SOURCES = [
  "'self'",
  'ws:',
  'wss:'
];

/**
 * 生成随机nonce（Base64编码，16字节）
 */
function generateNonce() {
  return crypto.randomBytes(16).toString('base64');
}

/**
 * 安全HTTP头中间件
 * 为每个请求生成唯一CSP nonce，并设置严格的安全头
 */
function securityHeadersMiddleware(req, res, next) {
  var nonce = generateNonce();

  // 将nonce挂载到req上，供模板渲染时使用
  req.cspNonce = nonce;
  // 同时挂载到res.locals，方便在模板引擎中使用
  res.locals.cspNonce = nonce;

  // 构建CSP指令
  var cspDirectives = {
    'default-src': ["'self'"],
    // 脚本严格模式：仅允许带nonce的脚本和CDN域名，禁止unsafe-inline/unsafe-eval
    'script-src': ["'self'", "'nonce-" + nonce + "'"].concat(CDN_SCRIPT_DOMAINS),
    // 样式允许unsafe-inline：Quill/CodeMirror等第三方库会动态注入<style>标签，
    // 样式中的unsafe-inline安全风险远低于脚本，且CSS无法执行JS代码
    'style-src': ["'self'", "'unsafe-inline'"].concat(CDN_STYLE_DOMAINS),
    'font-src': FONT_SOURCES,
    'img-src': IMG_SOURCES,
    'connect-src': CONNECT_SOURCES,
    'frame-src': ["'self'"],
    'object-src': ["'none'"],
    'media-src': ["'self'"],
    'base-uri': ["'self'"],
    'form-action': ["'self'"],
    'frame-ancestors': ["'none'"],
    'upgrade-insecure-requests': []
  };

  // 构建CSP字符串
  var cspParts = [];
  for (var directive in cspDirectives) {
    if (cspDirectives.hasOwnProperty(directive)) {
      var values = cspDirectives[directive];
      if (values.length === 0) {
        cspParts.push(directive);
      } else {
        cspParts.push(directive + ' ' + values.join(' '));
      }
    }
  }
  var cspHeader = cspParts.join('; ');

  // fail-secure：默认强制 CSP，仅显式声明 NODE_ENV=development 时才降级为 Report-Only，
  // 避免环境变量缺失导致 XSS 防护静默失效
  if (process.env.NODE_ENV !== 'development') {
    res.setHeader('Content-Security-Policy', cspHeader);
  } else {
    res.setHeader('Content-Security-Policy-Report-Only', cspHeader);
  }

  // HSTS：强制HTTPS（1年，包含子域名，预加载列表）
  res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains; preload');

  // 防止点击劫持（DENY 不允许任何嵌入）
  res.setHeader('X-Frame-Options', 'DENY');

  // 防止MIME嗅探
  res.setHeader('X-Content-Type-Options', 'nosniff');

  // 启用XSS过滤器（现代浏览器中作为额外防护层）
  res.setHeader('X-XSS-Protection', '1; mode=block');

  // Referrer 策略：仅同源时发送完整Referrer，跨域只发送origin
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');

  // 权限策略：限制浏览器API访问（移除已被现代浏览器废弃/未识别的 ambient-light-sensor 与 interest-cohort，避免控制台警告）
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=(), usb=(), magnetometer=(), gyroscope=(), accelerometer=()');

  // 禁用 X-Powered-By 头
  res.removeHeader('X-Powered-By');

  // 禁用 DNS 预取
  res.setHeader('X-DNS-Prefetch-Control', 'off');

  // 交叉域资源策略
  res.setHeader('Cross-Origin-Resource-Policy', 'same-site');

  next();
}

module.exports = securityHeadersMiddleware;
