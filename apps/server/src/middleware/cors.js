/**
 * CORS 中间件（同源限制）
 *
 * 由于前后端同部署（同源），默认不设置 Access-Control-Allow-Origin
 * 仅对预检请求（OPTIONS）返回正常响应，不开放跨域
 *
 * 如未来需要支持特定域名跨域，可在 ALLOWED_ORIGINS 环境变量中配置
 */

// 允许的跨域来源（从环境变量读取，逗号分隔）
// 默认为空，表示不允许跨域
const allowedOrigins = process.env.ALLOWED_ORIGINS
  ? process.env.ALLOWED_ORIGINS.split(',').map(function (s) { return s.trim(); }).filter(Boolean)
  : [];

function corsMiddleware(req, res, next) {
  const origin = req.headers.origin;

  // 仅当请求来源在白名单中时，才设置CORS头
  if (origin && allowedOrigins.indexOf(origin) !== -1) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Access-Control-Allow-Credentials', 'true');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, PATCH, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-Requested-With, X-API-Token');
    res.setHeader('Access-Control-Max-Age', '86400'); // 预检缓存24小时
  }

  // 处理预检请求
  if (req.method === 'OPTIONS') {
    // 如果来源不在白名单，仍然返回204，但不设置CORS头，浏览器会阻止实际请求
    return res.status(204).end();
  }

  next();
}

module.exports = corsMiddleware;
