/**
 * 签名密钥（与 JWT 密钥分离）
 *
 * 用途：邮件查看链接签名、企微消息全文签名等「离线链接」场景。
 * 与 JWT_SECRET 分离后，任一场景的密钥泄露不再波及会话令牌体系。
 *
 * 兼容策略：未配置 SIGN_SECRET 时回退 JWT_SECRET（存量部署零中断），
 * 建议生产环境显式配置独立随机值。
 */

function getSignSecret() {
  const secret = process.env.SIGN_SECRET || process.env.JWT_SECRET;
  if (!secret) {
    throw new Error('签名密钥未配置（SIGN_SECRET / JWT_SECRET），拒绝启动');
  }
  return secret;
}

module.exports = { getSignSecret };
