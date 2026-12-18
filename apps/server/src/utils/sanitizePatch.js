/**
 * 日志脱敏全局补丁
 *
 * 在应用启动时调用 applySanitizePatch()，
 * 自动覆盖 console.log/error/warn，
 * 对所有日志输出进行脱敏处理
 *
 * 使用方式：
 *   require('./utils/sanitizePatch').applySanitizePatch();
 *
 * 或在 app.js 启动时尽早调用
 */

const { sanitize } = require('./sanitize');

// 保存原始方法引用
const originalLog = console.log;
const originalError = console.error;
const originalWarn = console.warn;

// 标记是否已应用补丁
let patchApplied = false;

/**
 * 应用日志脱敏补丁
 * 覆盖 console.log/error/warn，自动对参数进行脱敏
 */
function applySanitizePatch() {
  if (patchApplied) return;
  patchApplied = true;

  console.log = function () {
    const args = Array.prototype.slice.call(arguments).map(function (arg) {
      return sanitize(arg);
    });
    originalLog.apply(console, args);
  };

  console.error = function () {
    const args = Array.prototype.slice.call(arguments).map(function (arg) {
      return sanitize(arg);
    });
    originalError.apply(console, args);
  };

  console.warn = function () {
    const args = Array.prototype.slice.call(arguments).map(function (arg) {
      return sanitize(arg);
    });
    originalWarn.apply(console, args);
  };
}

/**
 * 恢复原始 console 方法（主要用于测试）
 */
function restoreConsole() {
  if (!patchApplied) return;
  patchApplied = false;
  console.log = originalLog;
  console.error = originalError;
  console.warn = originalWarn;
}

module.exports = {
  applySanitizePatch,
  restoreConsole
};
