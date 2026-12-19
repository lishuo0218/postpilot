const { WebSocketServer } = require('ws');
const cookie = require('cookie');
const { verifyToken } = require('../utils/jwtUtils');
const { isUserAllowed } = require('./userAccess');
const { oidcSidRevoked } = require('../middleware/auth');

// 多用户模式（白名单审批制）：仅 allowed_users 中 status=approved 的用户可建立连接
// （与 Cookie/Bearer 认证语义一致，拉黑后 30s 内生效）

// userId -> Set<WebSocket>
const userSockets = new Map();

// 每个用户最大WebSocket连接数
const MAX_CONNECTIONS_PER_USER = 5;

// 消息最大大小（1MB）
const MAX_MESSAGE_SIZE = 1024 * 1024;

// 服务端心跳间隔：每轮对全部连接 ping，两轮未回 pong 判定死连接并销毁
const HEARTBEAT_INTERVAL = 30 * 1000;

let wss = null;
let heartbeatTimer = null;

/**
 * 初始化 WebSocket 服务，挂载到已有的 HTTP server
 * @param {http.Server} server - HTTP 服务器实例
 */
function initWebSocket(server) {
  wss = new WebSocketServer({
    server: server,
    path: '/ws',
    maxPayload: MAX_MESSAGE_SIZE
  });

  wss.on('connection', async function (ws, req) {
    // 从 cookie 中解析 JWT 进行鉴权
    var userId = null;
    try {
      var cookies = req.headers.cookie ? cookie.parse(req.headers.cookie) : {};
      var token = cookies.token;
      if (token) {
        // M-2：统一走 jwtUtils.verifyToken（issuer 白名单 + 跨系统断言），
        // 防止共享 JWT_SECRET 的其他系统签发的 token 直接通过 WS 握手
        var verifyResult = verifyToken(token);
        if (!verifyResult.valid) throw new Error(verifyResult.error || 'invalid token');
        var decoded = verifyResult.decoded;
        // 验证token类型必须是access
        if (decoded.type !== 'access') {
          ws.close(4003, '无效的令牌类型');
          return;
        }
        // 与 Cookie/Bearer 通道一致：Back-Channel Logout 已撤销的会话不得建立 WS
        if (decoded.sid && await oidcSidRevoked(decoded.sid)) {
          ws.close(4003, '登录会话已注销');
          return;
        }
        userId = decoded.id;
      }
    } catch (err) {
      // token 无效或过期
    }

    if (!userId) {
      ws.close(4001, '未授权');
      return;
    }

    // 多用户白名单：仅 approved 用户可建立连接（fail-closed，isUserAllowed 内部已捕获异常）
    var allowed = await isUserAllowed(userId);
    if (!allowed) {
      ws.close(4003, '无权访问');
      return;
    }

    // 检查用户连接数限制
    var existingSockets = userSockets.get(userId);
    if (existingSockets && existingSockets.size >= MAX_CONNECTIONS_PER_USER) {
      ws.close(4002, '连接数超过限制');
      return;
    }

    ws.userId = userId;
    ws.sid = decoded.sid;
    ws.expiresAt = decoded.exp * 1000;
    ws.isAlive = true;
    ws.on('pong', function () {
      ws.isAlive = true;
    });

    // 加入用户连接集合
    if (!userSockets.has(userId)) {
      userSockets.set(userId, new Set());
    }
    userSockets.get(userId).add(ws);

    ws.on('close', function () {
      var sockets = userSockets.get(userId);
      if (sockets) {
        sockets.delete(ws);
        if (sockets.size === 0) {
          userSockets.delete(userId);
        }
      }
    });

    ws.on('error', function () {
      // 静默处理，close 事件会做清理
    });

    // 限制消息大小
    ws.on('message', function (data, isBinary) {
      if (data.length > MAX_MESSAGE_SIZE) {
        ws.close(4004, '消息过大');
      }
    });
  });

  // 服务端心跳：定期 ping 主动探测死连接，
  // 避免半开连接长期占据 userSockets、新邮件通知发向失效 socket 被静默丢失
  heartbeatTimer = setInterval(function () {
    if (!wss) return;
    wss.clients.forEach(async function (ws) {
      if (ws.userId && !await canNotify(ws)) return;
      if (ws.isAlive === false) {
        ws.terminate();
        return;
      }
      ws.isAlive = false;
      try { ws.ping(); } catch (e) { /* 忽略，close 事件会清理 */ }
    });
  }, HEARTBEAT_INTERVAL);

  console.log('WebSocket 服务已启动，路径: /ws');
}

/**
 * 关闭 WebSocket 服务并停止心跳（优雅停机时调用）
 */
function closeWebSocket() {
  if (heartbeatTimer) {
    clearInterval(heartbeatTimer);
    heartbeatTimer = null;
  }
  if (wss) {
    try { wss.close(); } catch (e) {}
    wss = null;
  }
}

async function canNotify(ws) {
  if (ws.readyState !== ws.OPEN) return false;
  if (Date.now() >= ws.expiresAt || !await isUserAllowed(ws.userId) ||
      (ws.sid && await oidcSidRevoked(ws.sid))) {
    ws.close(4003, '会话已失效');
    return false;
  }
  return ws.readyState === ws.OPEN;
}

/**
 * 向指定用户的所有在线连接推送消息
 * @param {number} userId - 用户ID
 * @param {object} message - 消息对象（会被 JSON.stringify）
 */
function sendToUser(userId, message) {
  var sockets = userSockets.get(userId);
  if (!sockets || sockets.size === 0) return;

  var data = JSON.stringify(message);
  sockets.forEach(async function (ws) {
    if (await canNotify(ws)) {
      ws.send(data);
    }
  });
}

/**
 * 向用户推送新邮件通知
 * @param {number} userId - 用户ID
 * @param {object} info - { accountName, accountEmail, newCount }
 */
function notifyNewEmail(userId, info) {
  sendToUser(userId, {
    type: 'new_email',
    data: {
      accountName: info.accountName,
      accountEmail: info.accountEmail,
      newCount: info.newCount
    }
  });
}

module.exports = {
  initWebSocket,
  sendToUser,
  notifyNewEmail,
  closeWebSocket
};
