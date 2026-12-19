/**
 * 收件箱附件实时拉取工具（供附件下载接口与知识库一键解析复用）
 */

const { simpleParser } = require('mailparser');
const { pool } = require('../config/database');
const { decrypt } = require('../utils/encryption');
const { createImapClient, gracefulLogout } = require('../utils/imapClient');
const { assertPublicImapHost } = require('../utils/netGuard');

/**
 * 从 IMAP 服务器拉取指定收件箱邮件的单个附件 Buffer
 * @param {number} userId
 * @param {number} emailId
 * @param {number} attIndex
 * @returns {Promise<{buffer: Buffer, filename: string, contentType: string, size: number, emailSubject: string, fromEmail: string, fromName: string}>}
 */
async function fetchInboxAttachmentBuffer(userId, emailId, attIndex) {
  if (!Number.isInteger(emailId) || emailId <= 0 || !Number.isInteger(attIndex) || attIndex < 0) {
    const err = new Error('参数格式不正确');
    err.statusCode = 400;
    throw err;
  }

  const [emails] = await pool.query(
    'SELECT e.uid, e.message_id, e.subject, e.from_email, e.from_name, e.attachments, ' +
    's.imap_host, s.imap_port, s.imap_secure, s.username, s.password_encrypted, s.encryption_iv ' +
    'FROM inbox_emails e LEFT JOIN smtp_configs s ON e.smtp_config_id = s.id AND e.user_id = s.user_id WHERE e.id = ? AND e.user_id = ?',
    [emailId, userId]
  );

  if (emails.length === 0) {
    const err = new Error('邮件不存在');
    err.statusCode = 404;
    throw err;
  }

  const email = emails[0];

  let attachmentsMeta = email.attachments;
  if (typeof attachmentsMeta === 'string') {
    try {
      attachmentsMeta = JSON.parse(attachmentsMeta);
    } catch (e) {
      attachmentsMeta = null;
    }
  }
  if (!Array.isArray(attachmentsMeta) || attIndex >= attachmentsMeta.length) {
    const err = new Error('附件不存在');
    err.statusCode = 404;
    throw err;
  }
  const meta = attachmentsMeta[attIndex] || {};

  if (!email.uid || !email.imap_host) {
    const err = new Error('该邮件无法获取附件（缺少 IMAP 信息）');
    err.statusCode = 400;
    throw err;
  }

  await assertPublicImapHost(email.imap_host);

  const password = decrypt(email.password_encrypted, email.encryption_iv);
  const client = createImapClient({
    host: email.imap_host,
    port: email.imap_port || 993,
    secure: email.imap_secure === 1,
    auth: { user: email.username, pass: password },
    logger: false,
  }, '[附件 ' + email.username + ']');

  await client.connect();

  let attachment = null;
  try {
    const lock = await client.getMailboxLock('INBOX');
    try {
      const msg = await client.fetchOne(String(email.uid), { source: true }, { uid: true });
      if (!msg || !msg.source) {
        throw new Error('IMAP 服务器上未找到该邮件，可能已被删除');
      }
      const parsed = await simpleParser(msg.source);

      if (parsed.messageId && email.message_id && parsed.messageId !== email.message_id) {
        throw new Error('MSGID_MISMATCH');
      }

      const list = parsed.attachments || [];
      attachment = list[attIndex] || null;
      if (!attachment && meta.filename) {
        attachment = list.find((a) => a.filename === meta.filename) || null;
      }
    } finally {
      lock.release();
    }
  } finally {
    await gracefulLogout(client);
  }

  if (!attachment || !attachment.content) {
    const err = new Error('附件不存在或已被服务器删除');
    err.statusCode = 404;
    throw err;
  }

  const filename = attachment.filename || meta.filename || 'attachment';
  return {
    buffer: attachment.content,
    filename,
    contentType: attachment.contentType || 'application/octet-stream',
    size: attachment.content.length,
    emailSubject: email.subject || '',
    fromEmail: email.from_email || '',
    fromName: email.from_name || '',
  };
}

module.exports = {
  fetchInboxAttachmentBuffer,
};
