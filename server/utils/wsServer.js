const { WebSocketServer } = require('ws');
const jwt = require('jsonwebtoken');
const cookie = require('cookie');
const { pool } = require('../config/database');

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

  wss.on('connection', function (ws, req) {
    // 从 cookie 中解析 JWT 进行鉴权
    var userId = null;
    try {
      var cookies = req.headers.cookie ? cookie.parse(req.headers.cookie) : {};
      var token = cookies.token;
      if (token) {
        var decoded = jwt.verify(token, process.env.JWT_SECRET);
        // 验证token类型必须是access
        if (decoded.type !== 'access') {
          ws.close(4003, '无效的令牌类型');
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

    // 检查用户连接数限制
    var existingSockets = userSockets.get(userId);
    if (existingSockets && existingSockets.size >= MAX_CONNECTIONS_PER_USER) {
      ws.close(4002, '连接数超过限制');
      return;
    }

    ws.userId = userId;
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
    wss.clients.forEach(function (ws) {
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

/**
 * 向指定用户的所有在线连接推送消息
 * @param {number} userId - 用户ID
 * @param {object} message - 消息对象（会被 JSON.stringify）
 */
function sendToUser(userId, message) {
  var sockets = userSockets.get(userId);
  if (!sockets || sockets.size === 0) return;

  var data = JSON.stringify(message);
  sockets.forEach(function (ws) {
    if (ws.readyState === ws.OPEN) {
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
