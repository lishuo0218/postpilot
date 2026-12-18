/**
 * 一键生成本地/自签 mTLS 证书（供服务间调用 HTTPS 端口使用）
 *
 * 默认保护：若 certs/server-key.pem 已存在则拒绝覆盖，需传入 --force 才重新生成。
 */

const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const force = process.argv.includes('--force');
const certsDir = path.join(__dirname, '..', '..', 'certs');
const serverKeyPath = path.join(certsDir, 'server-key.pem');

if (!fs.existsSync(certsDir)) {
  fs.mkdirSync(certsDir, { recursive: true });
}

if (fs.existsSync(serverKeyPath) && !force) {
  console.error('检测到 certs/server-key.pem 已存在，为防止误覆盖已中止。如需覆盖请加参数 --force');
  process.exit(1);
}

function runOpenSsl(args) {
  execFileSync('openssl', args, { stdio: 'inherit' });
}

const caKey = path.join(certsDir, 'ca-key.pem');
const caCert = path.join(certsDir, 'ca-cert.pem');
const serverCsr = path.join(certsDir, 'server.csr');
const serverCert = path.join(certsDir, 'server-cert.pem');
const serverFullchain = path.join(certsDir, 'server-fullchain.pem');
const clientKey = path.join(certsDir, 'client-key.pem');
const clientCsr = path.join(certsDir, 'client.csr');
const clientCert = path.join(certsDir, 'client-cert.pem');
const extFile = path.join(certsDir, 'server-ext.cnf');

try {
  // 1. 生成自签 CA
  runOpenSsl([
    'req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '3650',
    '-keyout', caKey, '-out', caCert,
    '-subj', '/CN=postpilot.internal/O=PostPilot/C=CN'
  ]);

  // 2. 生成服务端私钥、CSR 与证书（含 localhost / 127.0.0.1 SAN）
  fs.writeFileSync(extFile, 'subjectAltName=DNS:localhost,IP:127.0.0.1\n');
  runOpenSsl([
    'req', '-newkey', 'rsa:2048', '-nodes',
    '-keyout', serverKeyPath, '-out', serverCsr,
    '-subj', '/CN=localhost/O=PostPilot/C=CN'
  ]);
  runOpenSsl([
    'x509', '-req', '-in', serverCsr, '-CA', caCert, '-CAkey', caKey,
    '-CAcreateserial', '-out', serverCert, '-days', '365', '-extfile', extFile
  ]);

  // 拼接 server-fullchain.pem（服务端证书 + CA 证书）
  const fullchain = fs.readFileSync(serverCert, 'utf8') + fs.readFileSync(caCert, 'utf8');
  fs.writeFileSync(serverFullchain, fullchain, { mode: 0o644 });

  // 3. 生成客户端证书（CN=localhost）
  runOpenSsl([
    'req', '-newkey', 'rsa:2048', '-nodes',
    '-keyout', clientKey, '-out', clientCsr,
    '-subj', '/CN=localhost/O=PostPilot/C=CN'
  ]);
  runOpenSsl([
    'x509', '-req', '-in', clientCsr, '-CA', caCert, '-CAkey', caKey,
    '-CAcreateserial', '-out', clientCert, '-days', '365'
  ]);

  fs.chmodSync(caKey, 0o600);
  fs.chmodSync(serverKeyPath, 0o600);
  fs.chmodSync(clientKey, 0o600);

  console.log('\nmTLS 证书已生成至 certs/ 目录：');
  console.log('  - certs/ca-cert.pem');
  console.log('  - certs/server-key.pem');
  console.log('  - certs/server-fullchain.pem');
  console.log('  - certs/client-key.pem');
  console.log('  - certs/client-cert.pem');
  console.log('注意：生产环境建议将 ca-key.pem 移至离线或仅 root 可读目录保存。');
} finally {
  [serverCsr, clientCsr, extFile].forEach(function (f) {
    if (fs.existsSync(f)) {
      try { fs.unlinkSync(f); } catch (e) {}
    }
  });
}
