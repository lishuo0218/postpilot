const { body, validationResult } = require('express-validator');

/**
 * 通用输入校验工具
 * 提供 express-validator 的校验规则和结果处理
 */

/**
 * 处理校验结果中间件
 * 如果校验失败，返回400错误和详细的错误信息
 */
function handleValidationErrors(req, res, next) {
  const errors = validationResult(req);
  if (!errors.isEmpty()) {
    const errorMessages = errors.array().map(function (e) {
      return e.msg;
    });
    return res.status(400).json({
      error: '输入参数校验失败',
      details: errorMessages
    });
  }
  next();
}

// ====== 通用校验规则 ======

/**
 * 用户名校验：3-50位字母数字下划线
 */
const usernameRule = body('username')
  .optional()
  .isLength({ min: 3, max: 50 }).withMessage('用户名长度需在3-50个字符之间')
  .matches(/^[a-zA-Z0-9_]+$/).withMessage('用户名只能包含字母、数字和下划线')
  .trim();

/**
 * 密码校验：至少8位，需含大小写字母和数字
 */
const passwordRule = body('password')
  .optional()
  .isLength({ min: 8 }).withMessage('密码长度不能少于8个字符')
  .matches(/[a-z]/).withMessage('密码需包含小写字母')
  .matches(/[A-Z]/).withMessage('密码需包含大写字母')
  .matches(/[0-9]/).withMessage('密码需包含数字');

/**
 * 邮箱地址校验
 */
const emailRule = function (field) {
  return body(field)
    .optional()
    .isEmail().withMessage('邮箱格式不正确')
    .isLength({ max: 255 }).withMessage('邮箱地址过长')
    .normalizeEmail()
    .trim();
};

/**
 * 邮件主题校验：长度限制
 */
const emailSubjectRule = body('subject')
  .optional()
  .isLength({ max: 500 }).withMessage('邮件主题过长（最多500字符）')
  .trim();

/**
 * 收件人校验：支持多个收件人
 */
const recipientsRule = body('to')
  .optional()
  .custom(function (value) {
    if (!value) return true;
    // 支持字符串（单个）或数组（多个）
    const emails = Array.isArray(value) ? value : String(value).split(',');
    const emailRegex = /^[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}$/;
    for (var i = 0; i < emails.length; i++) {
      const email = emails[i].trim();
      if (email && !emailRegex.test(email)) {
        throw new Error('收件人邮箱格式不正确: ' + email);
      }
    }
    return true;
  });

/**
 * SMTP主机校验
 */
const smtpHostRule = body('host')
  .optional()
  .isLength({ max: 255 }).withMessage('SMTP主机地址过长')
  .matches(/^[a-zA-Z0-9.\-]+$/).withMessage('SMTP主机地址只能包含字母、数字、点和连字符')
  .trim();

/**
 * 端口号校验
 */
const portRule = function (field) {
  return body(field)
    .optional()
    .isInt({ min: 1, max: 65535 }).withMessage('端口号必须在1-65535之间')
    .toInt();
};

/**
 * 通用字符串长度校验
 */
const lengthRule = function (field, max, label) {
  return body(field)
    .optional()
    .isLength({ max: max }).withMessage((label || field) + '过长（最多' + max + '字符）')
    .trim();
};

/**
 * 通用整数校验
 */
const intRule = function (field, min, max, label) {
  return body(field)
    .optional()
    .isInt({ min: min, max: max }).withMessage((label || field) + '必须在' + min + '-' + max + '之间')
    .toInt();
};

/**
 * 验证码校验：4-10位字母数字
 */
const codeRule = function (field) {
  return body(field)
    .optional()
    .isLength({ min: 4, max: 10 }).withMessage('验证码长度不正确')
    .matches(/^[a-zA-Z0-9]+$/).withMessage('验证码只能包含字母和数字')
    .trim();
};

/**
 * ID数组校验：验证数组中的每个元素都是正整数
 * @param {string} field - 请求体字段名
 * @param {number} maxLen - 数组最大长度
 */
const idArrayRule = function (field, maxLen) {
  maxLen = maxLen || 200;
  return body(field)
    .isArray({ min: 1, max: maxLen }).withMessage((field) + '必须是非空数组（最多' + maxLen + '项）')
    .custom(function (arr) {
      for (var i = 0; i < arr.length; i++) {
        if (!Number.isInteger(arr[i]) || arr[i] <= 0) {
          throw new Error('ID必须为正整数');
        }
      }
      return true;
    });
};

/**
 * 通用文本内容校验（防止超长输入）
 * @param {string} field - 请求体字段名
 * @param {number} maxLen - 最大长度
 * @param {string} label - 字段中文名
 */
const textContentRule = function (field, maxLen, label) {
  maxLen = maxLen || 50000;
  return body(field)
    .optional()
    .isLength({ max: maxLen }).withMessage((label || field) + '过长（最多' + maxLen + '字符）')
    .trim();
};

module.exports = {
  handleValidationErrors,
  usernameRule,
  passwordRule,
  emailRule,
  emailSubjectRule,
  recipientsRule,
  smtpHostRule,
  portRule,
  lengthRule,
  intRule,
  codeRule,
  idArrayRule,
  textContentRule
};
