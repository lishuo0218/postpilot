const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const paths = require('../apps/server/src/config/paths');

function walkJsFiles(dir) {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walkJsFiles(full));
    else if (entry.isFile() && entry.name.endsWith('.js')) out.push(full);
  }
  return out;
}

function stripComments(code) {
  return code
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^\s*\/\/.*$/gm, '');
}

test('paths.js 正确定位仓库根目录与核心路径', () => {
  const expectedRoot = path.resolve(__dirname, '..');
  assert.equal(paths.ROOT_DIR, expectedRoot);
  assert.equal(paths.ENV_FILE, path.join(expectedRoot, '.env'));
  assert.equal(paths.CERTS_DIR, path.join(expectedRoot, 'certs'));
  assert.equal(paths.UPLOADS_DIR, path.join(expectedRoot, 'uploads'));
  assert.equal(paths.PUBLIC_DIR, path.join(expectedRoot, 'public'));
  assert.equal(paths.HOLIDAY_TEMPLATES_DIR, path.join(expectedRoot, '祝福邮件模板'));
});

test('apps/server/src、scripts 与 tests 下所有相对 require 均可正确解析', () => {
  const dirs = [
    path.join(paths.ROOT_DIR, 'apps', 'server', 'src'),
    path.join(paths.ROOT_DIR, 'scripts'),
    path.join(paths.ROOT_DIR, 'tests')
  ];

  for (const dir of dirs) {
    for (const file of walkJsFiles(dir)) {
      const code = stripComments(fs.readFileSync(file, 'utf8'));
      for (const m of code.matchAll(/require\((['"])(\.[^'"]+)\1\)/g)) {
        const target = m[2];
        const resolved = path.resolve(path.dirname(file), target);
        const exists =
          fs.existsSync(resolved) ||
          fs.existsSync(resolved + '.js') ||
          fs.existsSync(path.join(resolved, 'index.js'));
        assert.ok(exists, `无法解析模块引用: ${path.relative(paths.ROOT_DIR, file)} -> ${target}`);
      }
    }
  }
});
