const http = require('http');
const https = require('https');

// IP 地理位置缓存：ip -> { info, expireAt }
const ipCache = new Map();
const CACHE_TTL_MS = 6 * 60 * 60 * 1000; // 6 小时缓存

// 本地/内网 IP 不查询
const LOCAL_IP_PATTERNS = [
  /^127\./,
  /^10\./,
  /^192\.168\./,
  /^172\.(1[6-9]|2\d|3[01])\./,
  /^::1$/,
  /^fc00:/i,
  /^fe80:/i,
  /^fd/i,
  /^localhost$/i
];

/**
 * 判断是否为本地/内网 IP
 */
function isLocalIp(ip) {
  if (!ip) return true;
  for (const pattern of LOCAL_IP_PATTERNS) {
    if (pattern.test(ip)) return true;
  }
  return false;
}

/**
 * 查询 IP 地理位置（使用 ip-api.com 免费 API）
 * @param {string} ip - IP 地址
 * @returns {Promise<{country: string, region: string, city: string, ip: string} | null>}
 */
function queryIpLocation(ip) {
  return new Promise(function (resolve) {
    if (!ip || isLocalIp(ip)) {
      resolve({ country: '本地', region: '', city: '', ip: ip || '' });
      return;
    }

    // 检查缓存
    const cached = ipCache.get(ip);
    if (cached && cached.expireAt > Date.now()) {
      resolve(cached.info);
      return;
    }

    // ip-api.com 免费 API（中文语言）
    // 免费 API 仅支持 HTTP，HTTPS 需付费。服务端调用 HTTP 可接受。
    const path = '/json/' + encodeURIComponent(ip) + '?fields=status,country,regionName,city,query&lang=zh-CN';
    const options = {
      hostname: 'ip-api.com',
      path: path,
      method: 'GET',
      timeout: 5000
    };

    const req = http.request(options, function (res) {
      let data = '';
      res.on('data', function (chunk) { data += chunk; });
      res.on('end', function () {
        try {
          const parsed = JSON.parse(data);
          if (parsed.status === 'success') {
            const info = {
              country: parsed.country || '未知',
              region: parsed.regionName || '',
              city: parsed.city || '',
              ip: parsed.query || ip
            };
            // 写入缓存
            ipCache.set(ip, { info: info, expireAt: Date.now() + CACHE_TTL_MS });
            resolve(info);
          } else {
            resolve({ country: '未知', region: '', city: '', ip: ip });
          }
        } catch (e) {
          resolve({ country: '未知', region: '', city: '', ip: ip });
        }
      });
    });

    req.on('error', function () {
      resolve({ country: '未知', region: '', city: '', ip: ip });
    });

    req.on('timeout', function () {
      req.destroy();
      resolve({ country: '未知', region: '', city: '', ip: ip });
    });

    req.end();
  });
}

/**
 * 格式化地理位置为简短字符串
 * @param {object} info - queryIpLocation 返回的对象
 * @returns {string} 如 "中国 广东 深圳"
 */
function formatLocation(info) {
  if (!info) return '未知';
  if (info.country === '本地') return '本地网络';
  const parts = [info.country, info.region, info.city].filter(function (p) { return p && p.length > 0; });
  return parts.length > 0 ? parts.join(' ') : '未知';
}

/**
 * 清理过期的缓存条目（可定期调用）
 */
function cleanCache() {
  const now = Date.now();
  for (const [ip, entry] of ipCache.entries()) {
    if (entry.expireAt <= now) {
      ipCache.delete(ip);
    }
  }
}

// 每小时清理一次过期缓存
setInterval(cleanCache, 60 * 60 * 1000).unref();

module.exports = {
  queryIpLocation,
  formatLocation,
  isLocalIp
};
