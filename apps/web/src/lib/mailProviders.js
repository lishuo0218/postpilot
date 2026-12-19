const providers = new Map([
  ['qq.com', ['QQ 邮箱', 'qq.com']],
  ['foxmail.com', ['Foxmail', 'qq.com']],
  ['163.com', ['网易 163 邮箱', '163.com']],
  ['126.com', ['网易 126 邮箱', '126.com']],
  ['yeah.net', ['网易 Yeah 邮箱', 'yeah.net']],
  ['gmail.com', ['Gmail', 'gmail.com']],
]);

export function mailProvider(address) {
  const match = /^[^@\s]+@([^@\s]+)$/.exec(address.trim().toLowerCase());
  const provider = match && providers.get(match[1]);
  if (!provider) return null;
  const [label, domain] = provider;
  const hint = domain === 'gmail.com'
    ? '在 Google 账号中开启两步验证并生成应用专用密码。仅支持允许应用专用密码的账号。'
    : '登录邮箱网页版，在设置中开启 IMAP/SMTP 服务，完成验证并生成客户端授权码。';
  return { label, hint, host: 'smtp.' + domain, imap_host: 'imap.' + domain };
}

export function changeAddress(form, username) {
  const previous = mailProvider(form.username);
  const next = mailProvider(username);
  const updated = { ...form, username };
  if (!form.name || form.name === form.username.trim()) updated.name = username.trim();
  if (next?.host !== previous?.host) {
    Object.assign(updated, {
      host: next?.host || '', port: next ? 465 : '', secure: true,
      imap_host: next?.imap_host || '', imap_port: 993, imap_secure: true,
      password: '',
    });
  }
  return updated;
}
