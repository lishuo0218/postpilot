const express = require('express');
const { getFullMessage } = require('../services/wecomBot');

const router = express.Router();

/**
 * 获取完整消息内容（通过签名验证，无需登录）
 * GET /api/full-message?id=xxx&uid=xxx&sign=xxx
 */
router.get('/', (req, res) => {
  const { id, uid, sign } = req.query;
  if (!id || !uid || !sign) {
    return res.status(400).json({ error: '缺少必要参数' });
  }

  const result = getFullMessage(id, uid, sign);
  if (!result.valid) {
    return res.status(403).json({ error: result.error });
  }

  res.json({ content: result.content });
});

module.exports = router;
