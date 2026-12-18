/**
 * CSRF 防护中间件（增强版）
 *
 * 采用三重防护方案：
 * 1. SameSite Cookie：认证Cookie已设置 sameSite='strict'，浏览器不会在跨站请求中携带
 * 2. 自定义请求头校验：所有状态变更请求（POST/PUT/DELETE/PATCH）必须携带
 *    X-Requested-With: XMLHttpRequest 头，浏览器同源策略阻止跨站请求设置自定义头
 * 3. Origin/Referer 校验：验证请求来源是否为合法域名，防止跨站请求伪造
 *
 * 此方案对API友好，无需维护token，且与现有fetch调用兼容
 */

// 需要CSRF校验的HTTP方法
var PROTECTED_METHODS = ['POST', 'PUT', 'DELETE', 'PATCH'];

// 不需要校验的路径前缀（如静态资源、健康检查等）
var EXEMPT_PATHS = [
  '/css/',
  '/js/',
  '/images/',
  '/祝福邮件模板/',
  '/api/wecom/',
  '/api/service/',
  '/api/auth/oidc/backchannel-logout' // Back-Channel Logout：认证中心服务器间调用（自身以 logout_token RS256 验签保护）
];

// 允许的请求来源域名（从环境变量读取或使用默认值）
var ALLOWED_ORIGINS = null;

/**
 * 获取允许的来源域名列表
 */
function getAllowedOrigins() {
  if (ALLOWED_ORIGINS) return ALLOWED_ORIGINS;

  // 从环境变量读取允许的来源
  var envOrigins = process.env.CSRF_ALLOWED_ORIGINS;
  if (envOrigins) {
    ALLOWED_ORIGINS = envOrigins.split(',').map(function (o) { return o.trim(); });
  } else {
    // 默认只允许同源请求
    ALLOWED_ORIGINS = [];
  }
  return ALLOWED_ORIGINS;
}

/**
 * 校验 Origin 或 Referer 是否合法
 * @param {object} req Express请求对象
 * @returns {boolean} 是否合法
 */
function validateOrigin(req) {
  var origin = req.headers['origin'];
  var referer = req.headers['referer'];

  // 如果既没有 Origin 也没有 Referer，可能是旧浏览器或非浏览器客户端
  // 依赖 X-Requested-With 头作为后备防护
  if (!origin && !referer) {
    return true;
  }

  var allowedOrigins = getAllowedOrigins();

  // 检查 Origin 头
  if (origin) {
    // 同源请求（Origin 为空或与请求主机相同）
    var reqHost = req.headers['host'];
    if (reqHost) {
      try {
        var originUrl = new URL(origin);
        if (originUrl.host === reqHost) {
          return true;
        }
      } catch (e) {
        // URL解析失败，继续检查白名单
      }
    }

    // 检查白名单
    for (var i = 0; i < allowedOrigins.length; i++) {
      if (origin === allowedOrigins[i]) {
        return true;
      }
    }

    return false;
  }

  // 检查 Referer 头
  if (referer) {
    var reqHost2 = req.headers['host'];
    if (reqHost2) {
      try {
        var refererUrl = new URL(referer);
        if (refererUrl.host === reqHost2) {
          return true;
        }
      } catch (e) {
        // URL解析失败
      }
    }

    // 检查白名单
    for (var j = 0; j < allowedOrigins.length; j++) {
      if (referer.indexOf(allowedOrigins[j]) === 0) {
        return true;
      }
    }

    return false;
  }

  return true;
}

/**
 * CSRF 校验中间件
 */
function csrfMiddleware(req, res, next) {
  // 仅对状态变更方法进行校验
  if (PROTECTED_METHODS.indexOf(req.method) === -1) {
    return next();
  }

  // 豁免路径
  for (var i = 0; i < EXEMPT_PATHS.length; i++) {
    if (req.path.indexOf(EXEMPT_PATHS[i]) === 0) {
      return next();
    }
  }

  // 第一层：校验自定义请求头
  // 浏览器同源策略会阻止跨站请求设置自定义头，因此这是一个有效的CSRF防护
  var requestedWith = req.headers['x-requested-with'];
  if (requestedWith !== 'XMLHttpRequest') {
    return res.status(403).json({
      error: 'CSRF校验失败：缺少必要的请求头',
      code: 'CSRF_TOKEN_MISSING'
    });
  }

  // 第二层：校验 Origin/Referer
  if (!validateOrigin(req)) {
    return res.status(403).json({
      error: 'CSRF校验失败：请求来源不合法',
      code: 'CSRF_ORIGIN_MISMATCH'
    });
  }

  next();
}

module.exports = csrfMiddleware;
