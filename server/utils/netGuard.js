const net = require('net');
const dns = require('dns').promises;

/**
 * 出站 IMAP 连接的 SSRF 防护
 *
 * 背景：imap_host 由用户配置，服务端会对其发起持久连接。
 * 若允许内网/保留地址，登录用户可借此探测内网端口、访问内部服务。
 * 实现要点（与 Node net.connect 行为对齐）：
 * - IP 字面量会跳过 DNS 直接连接，必须在连接前显式拦截（IPv6 字面量需先去方括号再 isIP）
 * - 域名使用 dns.lookup（getaddrinfo，与 net.connect 同源，/etc/hosts 记录同样生效），逐一校验解析结果
 */

// 判断 IP 是否属于禁止连接的范围（私网/回环/链路本地/保留段）
function isForbiddenIp(ip) {
  if (net.isIPv4(ip)) {
    var p = ip.split('.').map(Number);
    if (p[0] === 0 || p[0] === 10 || p[0] === 127) return true;                // 本网络/私网/回环
    if (p[0] === 172 && p[1] >= 16 && p[1] <= 31) return true;                 // 私网
    if (p[0] === 192 && p[1] === 168) return true;                             // 私网
    if (p[0] === 169 && p[1] === 254) return true;                             // 链路本地
    if (p[0] === 100 && p[1] >= 64 && p[1] <= 127) return true;                // 运营商级 NAT
    if (p[0] >= 224) return true;                                              // 组播/保留
    return false;
  }
  if (net.isIPv6(ip)) {
    var s = ip.toLowerCase();
    if (s === '::' || s === '::1') return true;                                // 未指定/回环
    if (s.indexOf('::ffff:') === 0) {                                          // IPv4 映射地址
      var v4 = s.slice(7);
      if (net.isIPv4(v4)) return isForbiddenIp(v4);
    }
    // fe80::/10 链路本地 + fec0::/10 站点本地（已弃用但仍有服务端实现）
    if (s.indexOf('fe8') === 0 || s.indexOf('fe9') === 0 || s.indexOf('fea') === 0 || s.indexOf('feb') === 0) return true;
    if (s.indexOf('fec') === 0 || s.indexOf('fed') === 0 || s.indexOf('fee') === 0 || s.indexOf('fef') === 0) return true;
    if (s.indexOf('fc') === 0 || s.indexOf('fd') === 0) return true;           // fc00::/7 ULA
    if (s.indexOf('ff') === 0) return true;                                    // 组播
    return false;
  }
  return false;
}

/**
 * 校验主机是否允许作为出站 IMAP 目标
 * @param {string} host - 域名或 IP（兼容 IPv6 方括号写法）
 * @throws {Error} 目标为内网/保留地址时抛出
 */
async function assertPublicImapHost(host, label) {
  const name = label || 'IMAP';
  if (!host) return;

  // IPv6 字面量可能带方括号，先去掉再判断（isIP 对 '[::1]' 返回 0）
  var bare = String(host).trim();
  if (bare.charAt(0) === '[' && bare.charAt(bare.length - 1) === ']') {
    bare = bare.slice(1, -1);
  }

  if (net.isIP(bare)) {
    if (isForbiddenIp(bare)) {
      throw new Error(name + ' 服务器地址不允许指向内网或保留地址');
    }
    return;
  }

  // 域名：解析后逐一校验（解析失败默认拒绝：无法确认目标为公网地址时不应放行，
  // 且后续连接本也必然失败，此处提前拦截同时消除"解析失败被静默放行"的隐患）
  var addrs;
  try {
    addrs = await dns.lookup(bare, { all: true, verbatim: true });
  } catch (e) {
    throw new Error(name + ' 服务器域名解析失败，已拒绝连接');
  }
  for (var i = 0; i < addrs.length; i++) {
    if (isForbiddenIp(addrs[i].address)) {
      throw new Error(name + ' 服务器域名解析到了内网或保留地址，已拦截');
    }
  }
}

/**
 * 校验主机是否允许作为出站 SMTP 目标
 * 与 IMAP 同一套禁止范围（私网/回环/链路本地/保留段），
 * 别名导出仅为可读性，避免出现"用 IMAP 校验函数查 SMTP 地址"的困惑
 */
const assertPublicSmtpHost = (host) => assertPublicImapHost(host, 'SMTP');

/**
 * 校验出站 HTTP(S) API 地址（AI 接口等用户可配置的 baseUrl）
 * 仅放行 http/https 协议，且 hostname 必须为公网地址（复用 IMAP/SMTP 同一套禁止范围）
 * @param {string} urlStr - 完整 URL（如 https://api.deepseek.com）
 * @param {string} [label] - 错误信息中的名称标识
 * @throws {Error} 协议不支持或指向内网/保留地址时抛出
 */
async function assertPublicHttpUrl(urlStr, label) {
  const name = label || 'API';
  let parsed;
  try {
    parsed = new URL(String(urlStr).trim());
  } catch (e) {
    throw new Error(name + ' 地址格式不正确');
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new Error(name + ' 地址仅支持 http/https 协议');
  }
  await assertPublicImapHost(parsed.hostname, name);
}

module.exports = {
  assertPublicImapHost,
  assertPublicSmtpHost,
  assertPublicHttpUrl,
  isForbiddenIp
};
