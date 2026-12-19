const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');

test('mailbox setup fills common providers and clears stale credentials on provider change', async () => {
  const { changeAddress, mailProvider } = await import('../apps/web/src/lib/mailProviders.js');
  const qq = changeAddress({ name: '', username: '' }, 'a@QQ.com');
  assert.equal(qq.name, 'a@QQ.com');
  assert.equal(qq.host, 'smtp.qq.com');
  assert.equal(qq.imap_port, 993);
  assert.equal(mailProvider('a@qq.com.example'), null);
  const custom = changeAddress({ ...qq, password: 'sample' }, 'a@example.org');
  assert.equal(custom.host, '');
  assert.equal(custom.password, '');
  assert.equal(changeAddress(custom, 'a@163.com').imap_host, 'imap.163.com');
});

// Opt-in. Only the freshly created, randomly named schema is used and dropped.
test('OIDC admission, concurrent invitations and quotas, mailbox ownership', {
  skip: !process.env.POSTPILOT_TEST_MYSQL_SOCKET
}, async t => {
  const mysql = require('mysql2/promise');
  const socketPath = process.env.POSTPILOT_TEST_MYSQL_SOCKET;
  const database = 'pp_test_' + crypto.randomBytes(8).toString('hex');
  const admin = await mysql.createConnection({ socketPath, user: 'root' });
  await admin.query('CREATE DATABASE ' + database + ' CHARACTER SET utf8mb4');
  t.after(async () => {
    await admin.query('DROP DATABASE ' + database);
    await admin.end();
  });
  const createPool = mysql.createPool;
  t.mock.method(mysql, 'createPool', () => createPool({ socketPath, user: 'root', database }));
  Object.assign(process.env, {
    AUTH_MODE: 'oidc', JWT_SECRET: crypto.randomBytes(32).toString('hex'),
    OIDC_ISSUER: 'https://identity.example', OIDC_CLIENT_ID: 'beta',
    QUOTA_SENT: '1', QUOTA_MAILBOXES: '1', QUOTA_INBOX: '1', QUOTA_TOKENS: '1'
  });
  const { pool, initDatabase } = require('../apps/server/src/config/database');
  t.after(() => pool.end());
  await initDatabase();
  await initDatabase();
  const beta = require('../apps/server/src/services/beta');
  const { storeEmail } = require('../apps/server/src/services/inboxSync');
  const express = require('express');
  const jwt = require('jsonwebtoken');
  const axios = require('axios');
  const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  const jwk = { ...publicKey.export({ format: 'jwk' }), kid: 'test' };
  t.mock.method(axios, 'get', async () => ({ data: { keys: [jwk] } }));
  t.mock.method(axios, 'post', async (_, params) => ({
    status: 200, data: { id_token: jwt.sign({
      sub: new URLSearchParams(params).get('code'), nonce: 'test', roles: ['admin']
    }, privateKey, { algorithm: 'RS256', keyid: 'test', issuer: process.env.OIDC_ISSUER, audience: 'beta', expiresIn: 60 }) }
  }));
  const app = express();
  app.use(require('cookie-parser')(), express.json());
  app.use(require('../apps/server/src/middleware/csrf'));
  app.use('/api/api-tokens', require('../apps/server/src/routes/apiTokens'));
  app.use('/api/auth', require('../apps/server/src/routes/auth'));
  app.use('/api/smtp', require('../apps/server/src/routes/smtp'));
  app.use('/api/holidays', require('../apps/server/src/routes/holidays').router);
  app.use('/api/inbox', require('../apps/server/src/routes/inbox'));
  const server = app.listen(0, '127.0.0.1');
  await require('node:events').once(server, 'listening');
  t.after(() => server.close());
  const request = (path, cookie = '', body, method = body ? 'POST' : 'GET') =>
    fetch('http://127.0.0.1:' + server.address().port + '/api/' + path, {
      method, redirect: 'manual', headers: { cookie, 'X-Requested-With': 'XMLHttpRequest', 'Content-Type': 'application/json' },
      body: JSON.stringify(body)
    });
  const login = id => request('auth/oidc/callback?state=test&code=' + id, 'oidc_state=test; oidc_nonce=test');
  const session = async id => {
    const response = await login(id);
    assert.equal(response.status, 302);
    return response.headers.getSetCookie().find(c => c.startsWith('token=')).split(';')[0];
  };
  const external = await login('External-Subject');
  assert.equal(external.status, 403);
  assert.equal((await login('external-subject')).status, 502);
  const owner = await session(1);
  const pending = await login(2);
  assert.equal(pending.status, 403);
  const ticket = (await pending.text()).match(/ticket:'([^']+)'/)[1];
  const { code } = await (await request('auth/invites', owner, {})).json();
  const redeem = ticket => request('auth/invites/redeem', '', { ticket, code });
  assert.equal((await redeem('invalid')).status, 403);
  assert.equal((await redeem(ticket)).status, 200);
  assert.equal((await redeem(ticket)).status, 409);
  const user = await session(2);
  assert.equal(jwt.decode(user.slice(6)).role, 'user');
  assert.equal((await request('auth/invites', user)).status, 403);
  await pool.query("INSERT INTO allowed_users (user_id,status) VALUES (3,'pending'),(4,'pending'),(5,'blocked')");
  const shared = await beta.createInvite(1);
  assert.equal(await beta.redeemInvite(5, shared), false);
  const results = await Promise.all([3,4].map(id => beta.redeemInvite(id, shared)));
  assert.equal(results.filter(Boolean).length, 1);
  const loser = results[0] ? 4 : 3;
  const expired = await beta.createInvite(1);
  await pool.query('UPDATE beta_invites SET expires_at = NOW() WHERE used_by IS NULL');
  assert.equal(await beta.redeemInvite(loser, expired), false);
  const revoked = await beta.createInvite(1);
  const { items } = await (await request('auth/invites', owner)).json();
  assert.equal((await request('auth/invites/' + items[0].id, owner, undefined, 'DELETE')).status, 200);
  assert.equal(await beta.redeemInvite(loser, revoked), false);
  const add = id => beta.insertResource(id, 'mailboxes',
    "INSERT INTO smtp_configs (user_id,name,host,username,password_encrypted,encryption_iv) VALUES (?,'Demo','example.org','demo','x','y')", [id]);
  assert.equal((await request('api-tokens', user, { name: 'first' })).status, 200);
  assert.equal((await request('api-tokens', user, { name: 'second' })).status, 409);
  assert.equal((await (await request('api-tokens', owner)).json()).tokens.length, 0);
  const attempts = await Promise.allSettled([add(2), add(2)]);
  assert.equal(attempts.find(r => r.status === 'rejected').reason.code, 'QUOTA_FULL');
  const box = attempts.find(r => r.status === 'fulfilled').value[0].insertId;
  await add(1);
  assert.equal((await (await request('smtp', user)).json()).configs.length, 1);
  await assert.rejects(storeEmail(1, box, { uid: 8 }, {}), /解绑/);
  assert.deepEqual(await beta.fitSyncBatch(2, 'inbox', [1,2,3]), [3]);
  const sent = () => beta.insertResource(2, 'sent',
    "INSERT INTO email_logs (user_id,smtp_config_id,from_email,to_email,subject,status,source) VALUES (?,?,'a','b','demo','success','server')", [2, box]);
  await sent();
  await assert.rejects(sent(), { code: 'QUOTA_FULL' });
  const mail = await storeEmail(2, box, { uid: 1 }, { subject: 'private' });
  await assert.rejects(storeEmail(2, box, { uid: 2 }, {}), { code: 'QUOTA_FULL' });
  assert.equal((await request('inbox/emails/' + mail.id, owner)).status, 404);
  assert.equal((await request('inbox/emails/' + mail.id, user)).status, 200);
  assert.equal((await request('smtp/' + box, owner, undefined, 'DELETE')).status, 404);
  assert.deepEqual((await (await request('smtp/quota', user)).json()).inbox, { used: 1, limit: 1 });

  const [group] = await pool.query("INSERT INTO contact_groups (user_id, name) VALUES (1, 'private')");
  const exclude = id => request('holidays/exclusions/new_year', user, { groupIds: [id] }, 'PUT');
  assert.equal((await exclude(group.insertId)).status, 400);
  const [ownGroup] = await pool.query("INSERT INTO contact_groups (user_id, name) VALUES (2, 'own')");
  assert.equal((await exclude(ownGroup.insertId)).status, 200);
  const wsServer = require('../apps/server/src/services/wsServer');
  const WebSocket = require('ws');
  const { once } = require('node:events');
  wsServer.initWebSocket(server);
  const socket = new WebSocket('ws://127.0.0.1:' + server.address().port + '/ws', { headers: { Cookie: user } });
  t.after(() => { socket.terminate(); wsServer.closeWebSocket(); });
  const receive = event => once(socket, event, { signal: AbortSignal.timeout(2000) });
  await receive('open');
  const message = receive('message');
  wsServer.sendToUser(1, { subject: 'private' });
  wsServer.sendToUser(2, { subject: 'mine' });
  assert.equal(JSON.parse((await message)[0]).subject, 'mine');
  assert.equal((await request('auth/allowed-users/2/block', owner, {})).status, 200);
  const closed = receive('close');
  wsServer.sendToUser(2, { subject: 'blocked' });
  assert.equal((await closed)[0], 4003);
  assert.equal((await request('smtp', user)).status, 401);
  assert.equal((await request('auth/allowed-users/2/approve', owner, {})).status, 200);
  assert.equal((await request('smtp', user)).status, 200);
});
