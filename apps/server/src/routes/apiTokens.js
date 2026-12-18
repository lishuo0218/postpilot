const express = require('express');
const { pool } = require('../config/database');
const { authMiddleware } = require('../middleware/auth');
const { generateToken, hashToken } = require('../middleware/apiToken');

const router = express.Router();

router.use(authMiddleware);

// 获取当前用户的所有 API Token（不返回明文）
router.get('/', async (req, res) => {
  try {
    const [tokens] = await pool.query(
      'SELECT id, name, app_id, is_active, expires_at, last_used_at, created_at FROM api_tokens WHERE user_id = ? ORDER BY created_at DESC',
      [req.user.id]
    );
    res.json({ tokens });
  } catch (err) {
    console.error('获取API Token列表失败:', err);
    res.status(500).json({ error: '获取API Token列表失败' });
  }
});

// 创建新的 API Token
router.post('/', async (req, res) => {
  try {
    const { name, appId, expiresAt } = req.body;

    if (!name) {
      return res.status(400).json({ error: 'Token名称不能为空' });
    }

    // 有效期策略（M-5）：未指定默认90天，最长365天，不再允许创建永久 Token
    // （存量无过期时间的 Token 继续有效，可手动删除或禁用）
    const MAX_TTL_DAYS = 365;
    const DEFAULT_TTL_DAYS = 90;
    let expiresAtValue;

    if (expiresAt) {
      const requested = new Date(expiresAt);
      if (isNaN(requested.getTime())) {
        return res.status(400).json({ error: '过期时间格式无效' });
      }
      const maxDate = new Date(Date.now() + MAX_TTL_DAYS * 24 * 60 * 60 * 1000);
      if (requested > maxDate) {
        return res.status(400).json({ error: `有效期最长${MAX_TTL_DAYS}天` });
      }
      if (requested <= new Date()) {
        return res.status(400).json({ error: '过期时间必须晚于当前时间' });
      }
      expiresAtValue = requested;
    } else {
      expiresAtValue = new Date(Date.now() + DEFAULT_TTL_DAYS * 24 * 60 * 60 * 1000);
    }

    // 限制每个用户最多创建 10 个 Token
    const [countResult] = await pool.query(
      'SELECT COUNT(*) as count FROM api_tokens WHERE user_id = ?',
      [req.user.id]
    );
    if (countResult[0].count >= 10) {
      return res.status(400).json({ error: '每个用户最多创建10个API Token' });
    }

    const token = generateToken();
    const tokenHash = hashToken(token);

    const [result] = await pool.query(
      'INSERT INTO api_tokens (user_id, name, app_id, token_hash, expires_at) VALUES (?, ?, ?, ?, ?)',
      [req.user.id, name, appId || null, tokenHash, expiresAtValue]
    );

    // 只在创建时返回明文 Token，之后无法再获取
    res.json({
      message: 'API Token 创建成功',
      id: result.insertId,
      token: token,
      name: name,
      appId: appId || null,
      expiresAt: expiresAtValue
    });
  } catch (err) {
    console.error('创建API Token失败:', err);
    res.status(500).json({ error: '创建API Token失败' });
  }
});

// 禁用/启用 API Token
router.put('/:id/toggle', async (req, res) => {
  try {
    const { id } = req.params;

    const [tokens] = await pool.query(
      'SELECT * FROM api_tokens WHERE id = ? AND user_id = ?',
      [id, req.user.id]
    );

    if (tokens.length === 0) {
      return res.status(404).json({ error: 'Token不存在' });
    }

    const newActive = tokens[0].is_active ? 0 : 1;

    await pool.query(
      'UPDATE api_tokens SET is_active = ? WHERE id = ? AND user_id = ?',
      [newActive, id, req.user.id]
    );

    res.json({
      message: newActive ? 'Token已启用' : 'Token已禁用',
      isActive: !!newActive
    });
  } catch (err) {
    console.error('切换Token状态失败:', err);
    res.status(500).json({ error: '操作失败' });
  }
});

// 删除 API Token
router.delete('/:id', async (req, res) => {
  try {
    const [result] = await pool.query(
      'DELETE FROM api_tokens WHERE id = ? AND user_id = ?',
      [req.params.id, req.user.id]
    );

    if (result.affectedRows === 0) {
      return res.status(404).json({ error: 'Token不存在' });
    }

    res.json({ message: 'Token已删除' });
  } catch (err) {
    console.error('删除API Token失败:', err);
    res.status(500).json({ error: '删除API Token失败' });
  }
});

module.exports = router;
