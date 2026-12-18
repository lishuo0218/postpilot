/**
 * mTLS 连接测试脚本
 * 
 * 测试内容：
 * 1. 验证 HTTPS 服务是否启动
 * 2. 验证 mTLS 客户端证书认证
 * 3. 验证 API 调用是否正常
 */

const https = require('https');
const fs = require('fs');
const path = require('path');

const HTTPS_PORT = process.env.HTTPS_PORT || 2270;
const certsDir = path.join(__dirname, '..', '..', 'certs');

// 测试配置
const testConfig = {
  // 测试1: 使用客户端证书调用
  testWithCert: {
    hostname: '127.0.0.1',
    port: HTTPS_PORT,
    path: '/api/service/smtp-configs',
    method: 'GET',
    cert: fs.readFileSync(path.join(certsDir, 'client-cert.pem')),
    key: fs.readFileSync(path.join(certsDir, 'client-key.pem')),
    ca: fs.readFileSync(path.join(certsDir, 'ca-cert.pem')),
    rejectUnauthorized: true
  },
  // 测试2: 不使用证书调用（应该失败）
  testWithoutCert: {
    hostname: '127.0.0.1',
    port: HTTPS_PORT,
    path: '/api/service/smtp-configs',
    method: 'GET',
    rejectUnauthorized: false
  },
  // 测试3: 健康检查
  testHealth: {
    hostname: '127.0.0.1',
    port: HTTPS_PORT,
    path: '/health',
    method: 'GET',
    rejectUnauthorized: false
  }
};

function makeRequest(options, testName) {
  return new Promise((resolve) => {
    console.log(`\n--- 测试: ${testName} ---`);
    
    const req = https.request(options, (res) => {
      let data = '';
      res.on('data', (chunk) => data += chunk);
      res.on('end', () => {
        console.log(`状态码: ${res.statusCode}`);
        console.log(`响应: ${data.substring(0, 200)}${data.length > 200 ? '...' : ''}`);
        resolve({ success: res.statusCode === 200, status: res.statusCode, data });
      });
    });

    req.on('error', (err) => {
      console.log(`错误: ${err.message}`);
      resolve({ success: false, error: err.message });
    });

    req.setTimeout(5000, () => {
      console.log('请求超时');
      req.destroy();
      resolve({ success: false, error: 'timeout' });
    });

    req.end();
  });
}

async function runTests() {
  console.log('========================================');
  console.log('  mTLS 连接测试');
  console.log('========================================');
  console.log(`目标: https://127.0.0.1:${HTTPS_PORT}`);
  
  // 测试1: 使用客户端证书
  const result1 = await makeRequest(testConfig.testWithCert, '使用客户端证书调用 API');
  console.log(`结果: ${result1.success ? '✅ 通过' : '❌ 失败'}`);
  
  // 测试2: 不使用证书（应该失败或被拒绝）
  const result2 = await makeRequest(testConfig.testWithoutCert, '不使用证书调用 API');
  console.log(`结果: ${result2.success ? '⚠️ 应该失败但没有' : '✅ 正确拒绝'}`);
  
  // 测试3: 健康检查
  const result3 = await makeRequest(testConfig.testHealth, '健康检查');
  console.log(`结果: ${result3.success ? '✅ 通过' : '❌ 失败'}`);
  
  console.log('\n========================================');
  console.log('  测试完成');
  console.log('========================================');
  
  // 总结
  const allPassed = result1.success && !result2.success && result3.success;
  console.log(`\n总体结果: ${allPassed ? '✅ 全部通过' : '❌ 部分失败'}`);
  
  if (!allPassed) {
    console.log('\n故障排除:');
    if (!result1.success) {
      console.log('- 检查 PostPilot HTTPS (mTLS) 服务是否已启动');
      console.log('- 检查客户端证书是否正确配置');
    }
    if (result2.success) {
      console.log('- 警告: 无证书调用成功，mTLS 配置可能不正确');
    }
    if (!result3.success) {
      console.log('- 健康检查失败，服务可能未启动');
    }
  }
}

runTests().catch(console.error);
