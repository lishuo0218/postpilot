/**
 * 将 SMTP / IMAP 底层错误转换为普通用户可理解的错误分类和排查建议
 *
 * @param {Error|string} err - 原始错误对象或消息
 * @param {'smtp'|'imap'} protocol - 协议类型
 * @returns {{ code: string, summary: string, hint: string, raw: string }}
 */
function classifyMailError(err, protocol = 'smtp') {
  const raw = String(err?.response || err?.message || err || '').trim();
  const text = `${err?.code || ''} ${err?.responseCode || ''} ${err?.message || ''} ${err?.response || ''}`.toLowerCase();
  const label = protocol === 'imap' ? '收信 (IMAP)' : '发信 (SMTP)';

  // 1. 常见服务商未开启 IMAP/SMTP 服务提示（优先于通用认证失败）
  if (
    text.includes('unsafe login') ||
    text.includes('not allowed') ||
    text.includes('imap/smtp') ||
    text.includes('pop3/smtp') ||
    text.includes('service is not open') ||
    text.includes('please open') ||
    text.includes('login is disallowed') ||
    text.includes('examine unsafe') ||
    text.includes('163.com') && text.includes('unsafe')
  ) {
    return {
      code: 'SERVICE_DISABLED',
      summary: `${label} 服务尚未在邮箱中开启`,
      hint: '请先登录邮箱网页版，在「设置 → 账户/客户端设置」中开启 IMAP/SMTP 服务，并重新生成授权码。',
      raw,
    };
  }

  // 2. Gmail 应用专用密码 / 两步验证提示
  if (
    text.includes('application-specific password') ||
    text.includes('web login required') ||
    text.includes('invalidsecondfactor') ||
    text.includes('username and password not accepted')
  ) {
    return {
      code: 'APP_PASSWORD_REQUIRED',
      summary: `${label} 需要使用应用专用密码`,
      hint: 'Google 账号不支持直接填写登录密码，请开启两步验证后生成 16 位「应用专用密码」再试。',
      raw,
    };
  }

  // 3. 账号或授权码错误
  if (
    text.includes('535') ||
    text.includes('auth') ||
    text.includes('authentication failed') ||
    text.includes('invalid login') ||
    text.includes('invalid credentials') ||
    text.includes('login failed') ||
    text.includes('wrong password') ||
    text.includes('password') ||
    text.includes('command failed') && protocol === 'imap' && text.includes('login')
  ) {
    return {
      code: 'AUTH_FAILED',
      summary: `${label} 登录验证失败`,
      hint: '请检查邮箱地址是否填写完整，以及密码框中填写的是「授权码/应用专用密码」（通常不是网页登录密码），注意不要多出空格。',
      raw,
    };
  }

  // 4. SSL / TLS 握手或端口不匹配
  if (
    text.includes('wrong version number') ||
    text.includes('ssl') ||
    text.includes('tls') ||
    text.includes('certificate') ||
    text.includes('handshake')
  ) {
    return {
      code: 'TLS_ERROR',
      summary: `${label} 加密连接失败`,
      hint: '通常是「SSL/TLS 加密」开关与端口不匹配：465/993 端口需开启 SSL，587/143 端口一般关闭 SSL。',
      raw,
    };
  }

  // 5. DNS 解析失败（主机名写错）
  if (text.includes('enotfound') || text.includes('eai_again') || text.includes('getaddrinfo')) {
    return {
      code: 'DNS_FAILED',
      summary: `找不到${label}服务器地址`,
      hint: '请检查高级设置中的服务器地址是否拼写正确，或确认当前网络可正常访问外网。',
      raw,
    };
  }

  // 6. 连接被拒绝或重置
  if (
    text.includes('econnrefused') ||
    text.includes('econnreset') ||
    text.includes('ehostunreach') ||
    text.includes('enetunreach')
  ) {
    return {
      code: 'CONNECTION_REFUSED',
      summary: `无法连接到${label}服务器`,
      hint: '请确认服务器地址与端口是否正确，以及服务器防火墙/网络环境是否允许访问该端口。',
      raw,
    };
  }

  // 7. 连接超时
  if (
    text.includes('etimedout') ||
    text.includes('esockettimedout') ||
    text.includes('timeout') ||
    text.includes('greeting never received')
  ) {
    return {
      code: 'TIMEOUT',
      summary: `连接${label}服务器超时`,
      hint: '服务器响应过慢或网络受限。请检查网络后重试，或在高级设置中核对端口（常用 SMTP 465 / IMAP 993）。',
      raw,
    };
  }

  // 8. 其他未知错误
  return {
    code: 'UNKNOWN',
    summary: `${label} 连接测试失败`,
    hint: '请核对邮箱地址、授权码及服务器设置后重试；如需帮助可展开技术详情查看原因。',
    raw,
  };
}

module.exports = { classifyMailError };
