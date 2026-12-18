require('dotenv').config();

// 尽早应用日志脱敏补丁，确保后续所有 console 输出都经过脱敏
require('./utils/sanitizePatch').applySanitizePatch();

const express = require('express');
const http = require('http');
const https = require('https');
const path = require('path');
const fs = require('fs');
const cookieParser = require('cookie-parser');

const { getAppConfig } = require('./config/appConfig');
const { initDatabase } = require('./config/database');
const authRoutes = require('./routes/auth');
const smtpRoutes = require('./routes/smtp');
const emailRoutes = require('./routes/email');
const templateRoutes = require('./routes/templates');
const scheduledRoutes = require('./routes/scheduled');
const contactsRoutes = require('./routes/contacts');
const holidaysModule = require('./routes/holidays');
const holidaysRoutes = holidaysModule.router;
const aiRoutes = require('./routes/ai');
const inboxRoutes = require('./routes/inbox');
const knowledgeRoutes = require('./routes/knowledge');
const sentSyncRoutes = require('./routes/sentSync');
const securityRoutes = require('./routes/security');
const wecomCallbackRoutes = require('./routes/wecomCallback');
const fullMessageRoutes = require('./routes/fullMessage');
const apiTokenRoutes = require('./routes/apiTokens');
const serviceRoutes = require('./routes/service');
const ssoTokenRoutes = require('./routes/ssoToken');
const { startScheduler } = require('./utils/scheduler');
const { startIdleScheduler, stopIdleScheduler, idleEmitter } = require('./utils/inboxIdle');
const { startSentScheduler } = require('./utils/sentSync');
const { startRetryScheduler } = require('./utils/autoForward');
const { startPushRetryScheduler } = require('./utils/wecomPush');
const { initReminderTable, startReminderChecker } = require('./utils/agentEngine');
const { replyToUser } = require('./utils/wecomBot');
const { initWebSocket, notifyNewEmail, closeWebSocket } = require('./utils/wsServer');
const securityHeaders = require('./middleware/securityHeaders');
const corsMiddleware = require('./middleware/cors');
const csrfMiddleware = require('./middleware/csrf');
const { globalLimiter, avatarLimiter, ipBlacklistMiddleware, startBlacklistRefresh } = require('./middleware/rateLimit');

const app = express();
const appConfig = getAppConfig();
const PORT = appConfig.port;

function loadMtlsTlsOptions(mtlsMode) {
  if (mtlsMode === 'false') return null;

  const certsDir = path.join(__dirname, '..', 'certs');
  const keyPath = path.join(certsDir, 'server-key.pem');
  const certPath = path.join(certsDir, 'server-fullchain.pem');
  const caPath = path.join(certsDir, 'ca-cert.pem');
  const allExist = fs.existsSync(keyPath) && fs.existsSync(certPath) && fs.existsSync(caPath);

  if (!allExist) {
    if (mtlsMode === 'true') {
      throw new Error('MTLS_ENABLED=true 但 certs/ 下缺少服务端证书文件（server-key.pem / server-fullchain.pem / ca-cert.pem）');
    }
    console.log('未检测到 mTLS 证书，跳过启动本地 mTLS HTTPS 服务（如需启用请运行 npm run gen:certs）');
    return null;
  }

  return {
    key: fs.readFileSync(keyPath),
    cert: fs.readFileSync(certPath),
    ca: fs.readFileSync(caPath),
    requestCert: true,       // 请求客户端证书
    rejectUnauthorized: false // 在中间件中自行校验，允许健康检查等端点无证书访问
  };
}

// 信任反向代理（Nginx），让 req.ip 能正确解析客户端真实IP
// 仅信任本地回环代理，避免客户端伪造 X-Forwarded-For
app.set('trust proxy', 'loopback');

// 确保 uploads 目录存在
const uploadsDir = path.join(__dirname, '..', 'uploads');
if (!fs.existsSync(uploadsDir)) {
  fs.mkdirSync(uploadsDir, { recursive: true });
}

// ====== 安全中间件（注册顺序很重要）======

// 1. 安全HTTP头（CSP nonce、HSTS、X-Frame-Options等）- 必须最早
app.use(securityHeaders);

// 2. IP黑名单检查（在CORS和限流之前，尽早拦截恶意IP）
app.use(ipBlacklistMiddleware);

// 3. CORS 同源限制
app.use(corsMiddleware);

// 4. 请求体解析
app.use(express.json({ limit: '30mb' }));
app.use(express.urlencoded({ extended: true, limit: '30mb' }));
app.use(cookieParser());

// 5. CSRF 防护（状态变更方法校验 X-Requested-With 头 + Origin/Referer 校验）
app.use(csrfMiddleware);

// 6. 限流：头像接口单独限流（globalLimiter 已 skip 该路径，避免大量头像请求挤占配额）
app.use('/api/inbox/avatar', avatarLimiter);
app.use(globalLimiter);

// 7. 静态资源（排除HTML文件，HTML由nonce注入中间件处理）
app.use(function (req, res, next) {
  // HTML文件请求交给下一个中间件处理（注入nonce）
  if (req.path.endsWith('.html') || req.path === '/' || req.path === '') {
    return next();
  }
  express.static(path.join(__dirname, '..', 'public'))(req, res, next);
});

// 8. HTML文件专用中间件：注入CSP nonce
app.use(function (req, res, next) {
  var htmlPath;
  if (req.path === '/' || req.path === '') {
    htmlPath = path.join(__dirname, '..', 'public', 'index.html');
  } else if (req.path.endsWith('.html')) {
    htmlPath = path.join(__dirname, '..', 'public', req.path);
  } else {
    return next();
  }

  // 安全检查：确保路径在public目录内，防止路径遍历
  var publicDir = path.resolve(path.join(__dirname, '..', 'public'));
  var resolvedPath = path.resolve(htmlPath);
  if (!resolvedPath.startsWith(publicDir)) {
    return res.status(403).send('Forbidden');
  }

  fs.readFile(resolvedPath, 'utf8', function (err, html) {
    if (err) {
      // 文件不存在，交给SPA通配符路由处理
      return next();
    }
    var nonce = res.locals.cspNonce || '';
    // 注入 nonce 到所有 <script> 标签（CSP script-src 严格模式要求）
    var injected = html.replace(/<script(?=\s|>)/g, '<script nonce="' + nonce + '"');
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.send(injected);
  });
});

// 祝福邮件模板静态文件服务（供前端预览；本地无自定义文件时回退内置通用模板）
app.use('/祝福邮件模板', express.static(path.join(__dirname, '..', '祝福邮件模板')));
app.get('/祝福邮件模板/:file', function (req, res, next) {
  const fileName = String(req.params.file || '');
  if (!fileName.endsWith('.html') || fileName.includes('..')) {
    return next();
  }
  const html = holidaysModule.getTemplateContent(fileName);
  if (!html) return next();
  res.type('html').send(html);
});

app.use('/api/auth', authRoutes);

// 登录页统一走服务端SSO发起入口（由后端生成state/nonce，回调强制校验）
app.get('/login.html', (req, res) => {
  const redirect = typeof req.query.redirect === 'string' && req.query.redirect ? req.query.redirect : '';
  res.redirect(redirect ? '/api/auth/sso/login?redirect=' + encodeURIComponent(redirect) : '/api/auth/sso/login');
});

app.use('/api/smtp', smtpRoutes);
app.use('/api/email', emailRoutes);
app.use('/api/email', scheduledRoutes);
app.use('/api/templates', templateRoutes);
app.use('/api/contacts', contactsRoutes);
app.use('/api/holidays', holidaysRoutes);
app.use('/api/ai', aiRoutes);
app.use('/api/inbox', inboxRoutes);
app.use('/api/knowledge', knowledgeRoutes.router);
app.use('/api/email/sync-sent', sentSyncRoutes);
app.use('/api/security', securityRoutes);
app.use('/api/wecom', wecomCallbackRoutes);
app.use('/api/full-message', fullMessageRoutes);
app.use('/api/api-tokens', apiTokenRoutes);
app.use('/api/service', serviceRoutes);
app.use('/api/sso', ssoTokenRoutes);

// 健康检查端点（用于网关和监控）
app.get('/health', (req, res) => {
  res.json({
    status: 'healthy',
    timestamp: new Date().toISOString(),
    uptime: process.uptime(),
    memory: process.memoryUsage()
  });
});

// SPA 通配符路由：所有未匹配的GET请求返回index.html（注入nonce）
app.get('*', function (req, res) {
  var indexPath = path.join(__dirname, '..', 'public', 'index.html');
  fs.readFile(indexPath, 'utf8', function (err, html) {
    if (err) {
      return res.status(500).send('Internal Server Error');
    }
    var nonce = res.locals.cspNonce || '';
    var injected = html.replace(/<script(?=\s|>)/g, '<script nonce="' + nonce + '"');
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.send(injected);
  });
});

async function start() {
  try {
    await initDatabase();
    startBlacklistRefresh();
    startScheduler();
    startSentScheduler();
    startRetryScheduler();
    startPushRetryScheduler();

    // 初始化 Agent 提醒表和检查器
    await initReminderTable();
    startReminderChecker(replyToUser);

    // 创建共享 HTTP server，供 Express 和 WebSocket 共用
    const server = http.createServer(app);
    initWebSocket(server);

    // IDLE 收到新邮件时，通过 WebSocket 推送给前端
    idleEmitter.on('newEmail', function (info) {
      notifyNewEmail(info.userId, {
        accountName: info.accountName,
        accountEmail: info.accountEmail,
        newCount: info.newCount
      });
    });

    // 启动 IDLE 实时推送（替代旧的定时轮询）
    startIdleScheduler();

    // HTTP 服务器（原有服务）
    server.listen(PORT, '127.0.0.1', () => {
      console.log(`邮局 HTTP 服务已启动，端口: ${PORT}（认证模式: ${appConfig.authMode}）`);
    });

    // ====== 可选创建 HTTPS 服务器 (mTLS，仅本地访问) ======
    let httpsServer = null;
    const tlsOptions = loadMtlsTlsOptions(appConfig.mtlsMode);
    if (tlsOptions) {
      const httpsApp = express();

      // 请求体解析（httpsApp 需要独立的 body parser）
      httpsApp.use(express.json({ limit: '10mb' }));
      httpsApp.use(express.urlencoded({ extended: true, limit: '10mb' }));

      // 客户端证书信息中间件
      httpsApp.use((req, res, next) => {
        const cert = req.socket.getPeerCertificate();
        if (cert && cert.subject) {
          req.clientCert = {
            cn: cert.subject.CN,
            o: cert.subject.O,
            ou: cert.subject.OU,
            fingerprint: cert.fingerprint
          };
        }
        next();
      });

      // 健康检查端点（不需要证书，用于本地检测）
      httpsApp.get('/health', (req, res) => {
        res.json({
          status: 'healthy',
          timestamp: new Date().toISOString(),
          uptime: process.uptime(),
          memory: process.memoryUsage()
        });
      });

      // 服务间调用 API（需要 mTLS）
      httpsApp.use('/api/service', serviceRoutes);
      httpsApp.use('/api/sso', ssoTokenRoutes);

      httpsServer = https.createServer(tlsOptions, httpsApp);
      const HTTPS_PORT = appConfig.httpsPort;
      httpsServer.listen(HTTPS_PORT, '127.0.0.1', () => {
        console.log(`邮局 HTTPS (mTLS) 服务已启动，端口: ${HTTPS_PORT} (仅本地访问)`);
      });
    }

    // ====== 优雅停机：PM2 stop/restart 会发送 SIGINT/SIGTERM ======
    let shuttingDown = false;
    const gracefulShutdown = function (signal) {
      if (shuttingDown) return;
      shuttingDown = true;
      console.log('收到 ' + signal + ' 信号，开始优雅停机');
      try { stopIdleScheduler(); } catch (e) {}
      try { closeWebSocket(); } catch (e) {}
      try { server.close(function () {}); } catch (e) {}
      if (httpsServer) {
        try { httpsServer.close(function () {}); } catch (e) {}
      }
      // 兜底强制退出，确保在 PM2 kill_timeout 内完成
      setTimeout(function () { process.exit(0); }, 1500).unref();
    };
    process.on('SIGTERM', function () { gracefulShutdown('SIGTERM'); });
    process.on('SIGINT', function () { gracefulShutdown('SIGINT'); });

    // ====== 启动前关键配置强校验：缺密钥时直接拒绝启动（fail-fast）======
    if (!process.env.JWT_SECRET) {
      throw new Error('环境变量 JWT_SECRET 未配置，拒绝启动');
    }

    // ====== 进程级异常告警（仅当显式配置 ALERT_CLIENT_PATH 时启用；进程由 PM2 自动拉起）======
    let alert = null;
    if (process.env.ALERT_CLIENT_PATH) {
      try {
        alert = require(process.env.ALERT_CLIENT_PATH).alert;
      } catch (e) {
        console.warn('告警客户端不可用（跳过进程级异常告警）:', e.message);
      }
    }
    process.on('unhandledRejection', function (reason) {
      console.error('未处理的 Promise 拒绝:', reason);
      if (alert) alert({
        key: 'unhandled-rejection:post-office',
        title: 'post-office 未处理的 Promise 拒绝',
        content: String(reason && reason.stack || reason).slice(0, 1200)
      });
    });
    process.on('uncaughtException', async function (err) {
      console.error('未捕获的异常:', err);
      if (alert) {
        try {
          await alert({
            key: 'uncaught-exception:post-office',
            title: 'post-office 未捕获异常，进程将重启',
            content: String(err && err.stack || err).slice(0, 1200)
          });
        } catch (e) { /* 告警失败不阻塞退出 */ }
      }
      process.exit(1);
    });

  } catch (err) {
    console.error('启动失败:', err);
    process.exit(1);
  }
}

start();
