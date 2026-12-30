const express = require('express');
const { pool } = require('../config/database');
const { authMiddleware } = require('../middleware/auth');
const { validateHtmlTags } = require('../utils/ds');

const router = express.Router();

router.use(authMiddleware);

// 获取模板列表
router.get('/', async (req, res) => {
  try {
    const [templates] = await pool.query(
      'SELECT id, name, subject, html_content, created_at, updated_at FROM email_templates WHERE user_id = ? ORDER BY updated_at DESC',
      [req.user.id]
    );
    res.json({ templates });
  } catch (err) {
    console.error('获取模板列表失败:', err);
    res.status(500).json({ error: '获取模板列表失败' });
  }
});

// 获取单个模板
router.get('/:id', async (req, res) => {
  try {
    const [templates] = await pool.query(
      'SELECT id, name, subject, html_content, created_at, updated_at FROM email_templates WHERE id = ? AND user_id = ?',
      [req.params.id, req.user.id]
    );
    if (templates.length === 0) {
      return res.status(404).json({ error: '模板不存在' });
    }
    res.json({ template: templates[0] });
  } catch (err) {
    console.error('获取模板失败:', err);
    res.status(500).json({ error: '获取模板失败' });
  }
});

// 创建模板
router.post('/', async (req, res) => {
  try {
    const { name, subject, htmlContent } = req.body;

    if (!name) {
      return res.status(400).json({ error: '模板名称不能为空' });
    }
    if (!htmlContent) {
      return res.status(400).json({ error: '模板内容不能为空' });
    }

    const [result] = await pool.query(
      'INSERT INTO email_templates (user_id, name, subject, html_content) VALUES (?, ?, ?, ?)',
      [req.user.id, name, subject || null, htmlContent]
    );

    // 基于显式栈的 HTML 标签配对提示校验（不阻塞保存）
    const tagCheck = validateHtmlTags(htmlContent);

    res.json({
      message: '模板创建成功',
      id: result.insertId,
      htmlValid: tagCheck.valid,
      warnings: tagCheck.warnings,
    });
  } catch (err) {
    console.error('创建模板失败:', err);
    res.status(500).json({ error: '创建模板失败' });
  }
});

// 更新模板
router.put('/:id', async (req, res) => {
  try {
    const { name, subject, htmlContent } = req.body;

    if (!name) {
      return res.status(400).json({ error: '模板名称不能为空' });
    }
    if (!htmlContent) {
      return res.status(400).json({ error: '模板内容不能为空' });
    }

    const [result] = await pool.query(
      'UPDATE email_templates SET name = ?, subject = ?, html_content = ? WHERE id = ? AND user_id = ?',
      [name, subject || null, htmlContent, req.params.id, req.user.id]
    );

    if (result.affectedRows === 0) {
      return res.status(404).json({ error: '模板不存在' });
    }

    const tagCheck = validateHtmlTags(htmlContent);

    res.json({
      message: '模板更新成功',
      htmlValid: tagCheck.valid,
      warnings: tagCheck.warnings,
    });
  } catch (err) {
    console.error('更新模板失败:', err);
    res.status(500).json({ error: '更新模板失败' });
  }
});

// 删除模板
router.delete('/:id', async (req, res) => {
  try {
    const [result] = await pool.query(
      'DELETE FROM email_templates WHERE id = ? AND user_id = ?',
      [req.params.id, req.user.id]
    );

    if (result.affectedRows === 0) {
      return res.status(404).json({ error: '模板不存在' });
    }

    res.json({ message: '模板删除成功' });
  } catch (err) {
    console.error('删除模板失败:', err);
    res.status(500).json({ error: '删除模板失败' });
  }
});

module.exports = router;
