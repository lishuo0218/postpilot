const path = require('path');

// 从 apps/server/src/config/ 向上 4 级定位仓库根目录
const ROOT_DIR = path.resolve(__dirname, '..', '..', '..', '..');

module.exports = {
  ROOT_DIR,
  ENV_FILE: path.join(ROOT_DIR, '.env'),
  CERTS_DIR: path.join(ROOT_DIR, 'certs'),
  UPLOADS_DIR: path.join(ROOT_DIR, 'uploads'),
  PUBLIC_DIR: path.join(ROOT_DIR, 'public'),
  HOLIDAY_TEMPLATES_DIR: path.join(ROOT_DIR, '祝福邮件模板')
};
