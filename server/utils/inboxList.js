// 收件箱与星标列表只读邮件头。按发件人分页时，先选本页的邮箱，再读取每组最近的邮件。
const senderKey = "LOWER(TRIM(COALESCE(e.from_email, '')))";
const fields = 'e.id, e.from_name, e.from_email, e.subject, e.received_at, e.is_read';

async function listInbox(db, userId, options) {
  const { ids, filter, sender, accountId, keyword, groupBy } = options;
  const page = Math.max(1, parseInt(options.page, 10) || 1);
  const size = 20;
  const offset = (page - 1) * size;
  const conditions = ['e.user_id = ?'];
  const values = [userId];
  if (ids !== undefined) {
    if (!Array.isArray(ids) || ids.length > 50000 || ids.some(id => !Number.isSafeInteger(id) || id <= 0)) {
      throw new RangeError('无效的星标邮件编号');
    }
    if (!ids.length) return { emails: [], total: 0, hasMore: false };
    conditions.push('e.id IN (?)');
    values.push(ids);
  }
  if (filter === 'unread') conditions.push('e.is_read = 0');
  if (accountId) {
    conditions.push('e.smtp_config_id = ?');
    values.push(Number(accountId) || 0);
  }
  if (typeof sender === 'string') {
    conditions.push(senderKey + ' = ?');
    values.push(sender.trim().toLowerCase());
  }
  if (keyword) {
    const pattern = '%' + String(keyword).slice(0, 100) + '%';
    conditions.push('(e.subject LIKE ? OR e.from_email LIKE ? OR e.from_name LIKE ?)');
    values.push(pattern, pattern, pattern);
  }
  const source = 'FROM inbox_emails e WHERE ' + conditions.join(' AND ');
  const grouped = groupBy === 'sender' && sender === undefined;
  const countGroups = grouped ? ', COUNT(DISTINCT ' + senderKey + ') AS groupsCount' : '';
  const [[counts]] = await db.query('SELECT COUNT(*) AS total' + countGroups + ' ' + source, values);
  const total = Number(counts.total);
  if (!grouped) {
    const [emails] = await db.query(
      'SELECT ' + fields + ' ' + source + ' ORDER BY e.received_at DESC, e.id DESC LIMIT ? OFFSET ?',
      values.concat(size, offset)
    );
    return { emails, total, hasMore: offset + emails.length < total };
  }

  const [emails] = await db.query(`
    WITH matches AS (
      SELECT ${fields}, ${senderKey} AS senderKey ${source}
    ), senders AS (
      SELECT senderKey, MAX(received_at) AS latest, COUNT(*) AS senderTotal,
             SUM(CASE WHEN is_read = 0 THEN 1 ELSE 0 END) AS senderUnread
      FROM matches GROUP BY senderKey
      ORDER BY latest DESC, senderKey LIMIT ? OFFSET ?
    ), ranked AS (
      SELECT m.*, s.latest, s.senderTotal, s.senderUnread,
             ROW_NUMBER() OVER (PARTITION BY s.senderKey ORDER BY m.received_at DESC, m.id DESC) AS positionInGroup
      FROM senders s JOIN matches m ON s.senderKey = m.senderKey
    )
    SELECT * FROM ranked WHERE positionInGroup <= 5
    ORDER BY latest DESC, senderKey, positionInGroup`, values.concat(size, offset));
  return { emails, total, hasMore: offset + size < Number(counts.groupsCount) };
}

module.exports = { listInbox };
