/**
 * SSO Token 路由
 * 
 * 跨系统 Token 签发接口，允许其他受信任系统（如 lishuo.top）
 * 使用其用户的 JWT Token 换取可在 post.lishuo.top 使用的 Token。
 * 
 * 认证方式：
 * 1. mTLS 客户端证书（服务间调用）
 * 2. 受信任系统的 JWT Bearer Token
 */

const express = require('express');
const { verifyToken } = require('../utils/jwtUtils');
const { signAccessToken, signRefreshToken } = require('../utils/jwtUtils');
const { unifiedAuth } = require('../middleware/unifiedAuth');

const router = express.Router();

/**
 * POST /api/sso/token
 * 
 * 跨系统 Token 签发
 * 
 * 请求头：
 * - Authorization: Bearer <来自其他系统的 JWT Token>
 * 或 mTLS 客户端证书
 * 
 * 请求体（可选）：
 * - target: string 目标系统标识（默认 post.lishuo.top）
 * 
 * 响应：
 * - success: boolean
 * - data: { accessToken, refreshToken, expiresIn }
 */
router.post('/token', unifiedAuth({ requireAuth: true, allowService: true }), async (req, res) => {
  try {
    const user = req.user;
    
    // 构建 Token 载荷
    const tokenPayload = {
      id: user.id,
      username: user.username,
      nickname: user.nickname,
      email: user.email,
      role: user.role,
      type: 'access',
      // 透传 OP 会话 sid（JWT 通道携带，mTLS 通道无）：保证 Back-Channel Logout 撤销链路覆盖外部签发的 token
      sid: user.sid,
      // 标记来源系统
      sourceSystem: user.authMethod === 'mtls' ? user.certCn : user.tokenSystem || 'unknown'
    };
    
    // 签发 Token（refresh 需携带同样的 role/sid，否则经 /api/auth/refresh 刷新时会丢失权限与会话撤销链路）
    const accessToken = signAccessToken(tokenPayload);
    const refreshToken = signRefreshToken(tokenPayload);
    
    res.json({
      success: true,
      data: {
        accessToken,
        refreshToken,
        expiresIn: process.env.JWT_ACCESS_EXPIRES_IN || '15m',
        tokenType: 'Bearer'
      }
    });
  } catch (err) {
    console.error('[SSO Token] 签发失败:', err);
    res.status(500).json({
      success: false,
      error: 'Token 签发失败',
      message: err.message
    });
  }
});

/**
 * POST /api/sso/validate
 *
 * 验证 Token 有效性（供其他受信任系统调用）
 * M-6：必须经过统一认证（mTLS 或已认证的 Bearer）——原实现完全无鉴权，
 * 构成 token 校验预言机：任何人可离线确认任意 token 的有效性与载荷内容。
 *
 * 请求体：
 * - token: string JWT Token
 *
 * 响应：
 * - valid: boolean
 * - user?: Object 用户信息（验证成功时，仅对已认证调用方返回）
 * - error?: string 错误信息
 */
router.post('/validate', unifiedAuth({ requireAuth: true, allowService: true }), (req, res) => {
  try {
    const { token } = req.body;
    
    if (!token) {
      return res.status(400).json({
        valid: false,
        error: 'Token 不能为空'
      });
    }
    
    const result = verifyToken(token);
    
    if (result.valid) {
      return res.json({
        valid: true,
        user: {
          id: result.decoded.id,
          username: result.decoded.username,
          nickname: result.decoded.nickname,
          email: result.decoded.email,
          role: result.decoded.role
        },
        system: result.system
      });
    }
    
    res.json({
      valid: false,
      error: result.error
    });
  } catch (err) {
    console.error('[SSO Validate] 验证失败:', err);
    res.status(500).json({
      valid: false,
      error: '验证失败'
    });
  }
});

/**
 * GET /api/sso/user
 * 
 * 获取当前 Token 对应的用户信息
 * 
 * 请求头：
 * - Authorization: Bearer <JWT Token>
 * 
 * 响应：
 * - success: boolean
 * - data: { id, username, nickname, email, role }
 */
router.get('/user', unifiedAuth({ requireAuth: true, allowService: false }), (req, res) => {
  res.json({
    success: true,
    data: {
      id: req.user.id,
      username: req.user.username,
      nickname: req.user.nickname,
      email: req.user.email,
      role: req.user.role
    }
  });
});

module.exports = router;
