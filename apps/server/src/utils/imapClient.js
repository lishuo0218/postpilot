const { ImapFlow } = require('imapflow');

/**
 * 创建带 error 监听的 ImapFlow 客户端。
 *
 * 背景：ImapFlow 官方要求必须监听 client 的 'error' 事件。连接建立（connect 成功）后
 * 若底层 socket 出错（典型场景：IDLE 长连接等待期间的 read ETIMEDOUT，即服务器/中间
 * 网络设备静默断开了空闲连接），imapflow 会销毁连接并 emit('error')。若无人监听，
 * EventEmitter 会将该错误作为未捕获异常抛出，直接打崩整个 Node 进程。
 *
 * 挂载监听后的行为：imapflow 内部在 emit('error') 前已调用 closeAfter()，
 * close() 会把所有挂起中的请求（包括 idle()）以 NoConnection 错误拒绝，
 * 因此调用方既有的 try/catch / 断线重连逻辑会自然接管，无需额外处理。
 *
 * @param {object} options - 透传给 ImapFlow 构造函数的选项
 * @param {string} [tag] - 日志前缀，如 '[IDLE user@host]'
 * @returns {ImapFlow}
 */
function createImapClient(options, tag) {
  const client = new ImapFlow(options);
  const prefix = tag ? tag + ' ' : '[IMAP] ';
  client.on('error', function (err) {
    console.error(prefix + 'IMAP 连接错误（连接已关闭，由调用方逻辑处理）:', err.message);
  });
  return client;
}

// logout 兕底超时：超时后强制关闭 socket，
// 防止死连接上的 logout 挂起导致请求/同步流程长时间卡住
const LOGOUT_TIMEOUT_MS = 3000;

/**
 * 优雅断开一个 ImapFlow 客户端：
 * logout 最多等待 LOGOUT_TIMEOUT_MS，超时或失败后强制 close() 销毁 socket。
 * 自带兜底，不会抛异常，可在 finally 中直接使用。
 * @param {ImapFlow} client
 * @returns {Promise<void>}
 */
function gracefulLogout(client) {
  return Promise.race([
    client.logout().catch(function () {}),
    new Promise(function (resolve) { setTimeout(resolve, LOGOUT_TIMEOUT_MS); })
  ]).then(function () {
    try { client.close(); } catch (e) {}
  }).catch(function () {});
}

module.exports = { createImapClient, gracefulLogout };
