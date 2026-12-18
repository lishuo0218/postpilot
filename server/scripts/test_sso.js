/**
 * SSO 统一认证测试脚本
 * 
 * 测试场景：
 * 1. mTLS 认证访问服务 API
 * 2. JWT Token 签发和验证
 * 3. 跨系统 Token 认证
 */

const https = require('https');
const fs = require('fs');
const path = require('path');
const jwt = require('jsonwebtoken');

// 加载环境变量
require('dotenv').config({ path: path.join(__dirname, '..', '..', '.env') });

const HTTPS_PORT = process.env.HTTPS_PORT || 2270;
const BASE_URL = `https://127.0.0.1:${HTTPS_PORT}`;

// 证书路径
const certsDir = path.join(__dirname, '..', '..', 'certs');

/**
 * 发起 HTTPS 请求
 */
function makeRequest(options, data = null) {
  return new Promise((resolve, reject) => {
    const req = https.request(options, (res) => {
      let body = '';
      res.on('data', chunk => body += chunk);
      res.on('end', () => {
        try {
          resolve({
            status: res.statusCode,
            headers: res.headers,
            data: JSON.parse(body)
          });
        } catch {
          resolve({
            status: res.statusCode,
            headers: res.headers,
            data: body
          });
        }
      });
    });
    
    req.on('error', reject);
    
    if (data) {
      // 如果 data 是字符串，直接写入；如果是对象，JSON 序列化
      req.write(typeof data === 'string' ? data : JSON.stringify(data));
    }
    req.end();
  });
}

/**
 * 测试1: mTLS 认证
 */
async function testMtlsAuth() {
  console.log('\n===== 测试1: mTLS 认证 =====');
    
  const options = {
    hostname: '127.0.0.1',
    port: HTTPS_PORT,
    path: '/health',
    method: 'GET',
    cert: fs.readFileSync(path.join(certsDir, 'client-cert.pem')),
    key: fs.readFileSync(path.join(certsDir, 'client-key.pem')),
    ca: fs.readFileSync(path.join(certsDir, 'ca-cert.pem')),
    rejectUnauthorized: true
  };
  
  try {
    const result = await makeRequest(options);
    console.log(`健康检查: ${result.status} ${result.data.status || ''}`);
    
    // 测试服务 API
    options.path = '/api/service/smtp-configs';
    options.method = 'GET';
    
    const apiResult = await makeRequest(options);
    console.log(`SMTP配置 API: ${apiResult.status}`);
    console.log(`认证方式: mTLS`);
    
    return true;
  } catch (err) {
    console.error('mTLS 测试失败:', err.message);
    return false;
  }
}

/**
 * 测试2: JWT Token 签发和验证
 */
async function testJwtToken() {
  console.log('\n===== 测试2: JWT Token 签发和验证 =====');
  
  // 模拟受信任外部系统签发的 Token
  const peerSecret = process.env.PEER_JWT_SECRET;
  const peerIssuer = process.env.PEER_JWT_ISSUER || 'portal.example.com';
  const selfIssuer = process.env.JWT_ISSUER || 'mail.example.com';
  if (!peerSecret) {
    console.log('PEER_JWT_SECRET 未配置，跳过此测试');
    return false;
  }
  
  // 使用受信任系统的 Secret 签发 Token
  const testUser = {
    id: 1,
    username: 'admin',
    nickname: '管理员',
    email: 'admin@example.com',
    role: 'admin'
  };
  
  const token = jwt.sign(
    { ...testUser, type: 'access' },
    peerSecret,
    { expiresIn: '15m', issuer: peerIssuer }
  );
  
  console.log(`已签发测试 Token (issuer=${peerIssuer})`);
  
  // 使用 Token 访问 SSO 验证接口
  const postData = JSON.stringify({ token });
  const options = {
    hostname: '127.0.0.1',
    port: HTTPS_PORT,
    path: '/api/sso/validate',
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Content-Length': Buffer.byteLength(postData)
    },
    cert: fs.readFileSync(path.join(certsDir, 'client-cert.pem')),
    key: fs.readFileSync(path.join(certsDir, 'client-key.pem')),
    ca: fs.readFileSync(path.join(certsDir, 'ca-cert.pem')),
    rejectUnauthorized: true
  };
  
  try {
    const result = await makeRequest(options, postData);
    console.log(`Token 验证: ${result.status}`);
    console.log(`验证结果: ${result.data.valid ? '有效' : '无效'}`);
    if (result.data.user) {
      console.log(`用户: ${result.data.user.username} (${result.data.user.role})`);
      console.log(`签发系统: ${result.data.system}`);
    }
    return result.data.valid;
  } catch (err) {
    console.error('JWT 验证测试失败:', err.message);
    return false;
  }
}

/**
 * 测试3: 跨系统 Token 认证
 */
async function testCrossSystemToken() {
  console.log('\n===== 测试3: 跨系统 Token 认证 =====');
  
  const postofficeSecret = process.env.JWT_SECRET;
  if (!postofficeSecret) {
    console.log('JWT_SECRET 未配置，跳过此测试');
    return false;
  }
  
  // 模拟受信任外部系统使用本系统 JWT_SECRET 签发跨系统 Token
  const peerIssuer = process.env.PEER_JWT_ISSUER || 'portal.example.com';
  const selfIssuer = process.env.JWT_ISSUER || 'mail.example.com';
  const testUser = {
    id: 1,
    username: 'admin',
    nickname: '管理员',
    email: 'admin@example.com',
    role: 'admin'
  };
  
  const crossToken = jwt.sign(
    { ...testUser, type: 'access', crossSystem: true },
    postofficeSecret,
    { expiresIn: '15m', issuer: peerIssuer, audience: selfIssuer }
  );
  
  console.log('已签发跨系统 Token');
  
  // 使用跨系统 Token 访问服务 API
  const options = {
    hostname: '127.0.0.1',
    port: HTTPS_PORT,
    path: '/api/service/smtp-configs',
    method: 'GET',
    headers: {
      'Authorization': `Bearer ${crossToken}`
    },
    cert: fs.readFileSync(path.join(certsDir, 'client-cert.pem')),
    key: fs.readFileSync(path.join(certsDir, 'client-key.pem')),
    ca: fs.readFileSync(path.join(certsDir, 'ca-cert.pem')),
    rejectUnauthorized: true
  };
  
  try {
    const result = await makeRequest(options);
    console.log(`跨系统 Token 认证: ${result.status}`);
    if (result.status === 200) {
      console.log('认证成功！');
    } else {
      console.log('响应:', result.data);
    }
    return result.status === 200;
  } catch (err) {
    console.error('跨系统 Token 测试失败:', err.message);
    return false;
  }
}

/**
 * 测试4: SSO Token 签发接口
 */
async function testSsoTokenEndpoint() {
  console.log('\n===== 测试4: SSO Token 签发接口 =====');
  
  const options = {
    hostname: '127.0.0.1',
    port: HTTPS_PORT,
    path: '/api/sso/token',
    method: 'POST',
    headers: {
      'Content-Type': 'application/json'
    },
    cert: fs.readFileSync(path.join(certsDir, 'client-cert.pem')),
    key: fs.readFileSync(path.join(certsDir, 'client-key.pem')),
    ca: fs.readFileSync(path.join(certsDir, 'ca-cert.pem')),
    rejectUnauthorized: true
  };
  
  try {
    const result = await makeRequest(options, JSON.stringify({}));
    console.log(`SSO Token 签发: ${result.status}`);
    if (result.data.success) {
      console.log('Token 签发成功！');
      console.log(`Access Token: ${result.data.data.accessToken.substring(0, 50)}...`);
      console.log(`Expires In: ${result.data.data.expiresIn}`);
    } else {
      console.log('响应:', result.data);
    }
    return result.data.success;
  } catch (err) {
    console.error('SSO Token 签发测试失败:', err.message);
    return false;
  }
}

/**
 * 主测试函数
 */
async function runTests() {
  console.log('=================================');
  console.log('SSO 统一认证测试');
  console.log('=================================');
  console.log(`目标: ${BASE_URL}`);
  
  const results = [];
  
  results.push(['mTLS 认证', await testMtlsAuth()]);
  results.push(['JWT Token 验证', await testJwtToken()]);
  results.push(['跨系统 Token 认证', await testCrossSystemToken()]);
  results.push(['SSO Token 签发', await testSsoTokenEndpoint()]);
  
  console.log('\n=================================');
  console.log('测试结果汇总');
  console.log('=================================');
  
  let passed = 0;
  for (const [name, success] of results) {
    const status = success ? '✅ 通过' : '❌ 失败';
    console.log(`${name}: ${status}`);
    if (success) passed++;
  }
  
  console.log(`\n总计: ${passed}/${results.length} 通过`);
  
  process.exit(passed === results.length ? 0 : 1);
}

runTests().catch(err => {
  console.error('测试执行失败:', err);
  process.exit(1);
});
