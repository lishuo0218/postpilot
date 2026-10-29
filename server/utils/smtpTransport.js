const nodemailer = require('nodemailer');
const { assertPublicSmtpHost } = require('./netGuard');
const { decrypt } = require('./encryption');

/**
 * SMTP 传输统一工厂：所有出站发信都应经过这里，集中三件事：
 *
 * 1. SSRF 防护：host 由用户配置，若指向回环/私网/链路本地/保留地址则拒绝连接
 *    （防止内网端口探测，与 IMAP 侧 assertPublicImapHost 的防御深度保持一致）
 * 2. 发件人地址净化：sender_name 为用户可控字符串，剥离引号/尖括号/换行等
 *    可破坏 From 头结构的字符，防 header 注入
 * 3. 显式超时：不依赖 nodemailer 默认值（greeting 30s / socket 10min），
 *    收紧后避免慢服务器挂住用户请求或调度任务
 */

// 剥离可破坏邮件头结构的字符：引号、尖括号、反斜杠、换行、控制符
function sanitizeDisplayName(name) {
  return String(name || '')
    .replace(/["<>\r\n\\]/g, '')
    // eslint-disable-next-line no-control-regex
    .replace(/[\x00-\x1f\x7f]/g, '')
    .trim()
    .slice(0, 100);
}

/**
 * 构建发件人地址："显示名" <username> 或纯 username
 * @param {object} config - smtp_configs 行
 * @returns {string}
 */
function buildFromAddress(config) {
  const name = sanitizeDisplayName(config.sender_name);
  const addr = config.username;
  return name ? '"' + name + '" <' + addr + '>' : addr;
}

/**
 * 创建带 SSRF 校验与超时的 SMTP transporter
 * @param {object} config - smtp_configs 行（需含 host/port/secure/username/password_encrypted/encryption_iv）
 * @param {object} [overrides] - 额外的 nodemailer 选项（如 pool），覆盖默认超时
 * @throws {Error} host 指向内网/保留地址，或密码解密失败
 */
async function createSmtpTransport(config, overrides) {
  await assertPublicSmtpHost(config.host);

  const password = decrypt(config.password_encrypted, config.encryption_iv);

  return nodemailer.createTransport(Object.assign({
    host: config.host,
    port: config.port,
    secure: config.secure === 1,
    auth: {
      user: config.username,
      pass: password
    },
    connectionTimeout: 15000,   // TCP 连接建立超时
    greetingTimeout: 15000,     // SMTP 问候语超时
    socketTimeout: 60000,       // 空闲超时（活动传输会自动续期，不影响大附件）
    logger: false
  }, overrides || {}));
}

module.exports = {
  createSmtpTransport,
  buildFromAddress,
  sanitizeDisplayName
};
