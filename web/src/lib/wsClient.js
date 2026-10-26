/**
 * WebSocket 客户端
 *
 * 连接后端 /ws 端点（同源自动携带 cookie，服务端用 JWT 鉴权）。
 * 后端 IDLE 监听到新邮件后会推送 { type: 'new_email', data: {...} }。
 *
 * - 断线自动重连（指数退避，上限 60s）
 * - 按消息类型分发订阅（subscribe(type, handler)）
 * - 页面卸载无需手动清理，连接随页面关闭
 */

let ws = null;
let reconnectTimer = null;
let reconnectAttempts = 0;
let manuallyClosed = false;

const RECONNECT_BASE_MS = 1000;
const RECONNECT_MAX_MS = 60 * 1000;

// type -> Set<handler>
const listeners = new Map();

function wsUrl() {
  const proto = window.location.protocol === 'https:' ? 'wss://' : 'ws://';
  return proto + window.location.host + '/ws';
}

function scheduleReconnect() {
  if (reconnectTimer) return;
  const delay = Math.min(RECONNECT_BASE_MS * Math.pow(2, reconnectAttempts), RECONNECT_MAX_MS);
  reconnectAttempts++;
  reconnectTimer = setTimeout(() => {
    reconnectTimer = null;
    connect();
  }, delay);
}

function connect() {
  if (ws && (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING)) return;

  manuallyClosed = false;
  try {
    ws = new WebSocket(wsUrl());
  } catch (err) {
    scheduleReconnect();
    return;
  }

  ws.onopen = () => {
    reconnectAttempts = 0;
  };

  ws.onmessage = (event) => {
    let msg;
    try {
      msg = JSON.parse(event.data);
    } catch (e) {
      return;
    }
    if (!msg || !msg.type) return;
    const set = listeners.get(msg.type);
    if (set) {
      set.forEach((fn) => {
        try {
          fn(msg.data);
        } catch (e) {
          // 单个订阅者异常不影响其他订阅者
        }
      });
    }
  };

  ws.onclose = () => {
    ws = null;
    if (!manuallyClosed) scheduleReconnect();
  };

  ws.onerror = () => {
    // onclose 会随后触发，由 onclose 统一处理重连
  };
}

/**
 * 订阅指定类型的推送消息
 * @param {string} type 消息类型，如 'new_email'
 * @param {(data: Object) => void} handler 回调函数
 * @returns {() => void} 取消订阅函数（供 useEffect cleanup 使用）
 */
export function subscribe(type, handler) {
  if (!listeners.has(type)) listeners.set(type, new Set());
  listeners.get(type).add(handler);
  connect();
  return function unsubscribe() {
    const set = listeners.get(type);
    if (set) {
      set.delete(handler);
      if (set.size === 0) listeners.delete(type);
    }
  };
}
