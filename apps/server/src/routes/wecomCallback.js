const express = require('express');
const crypto = require('crypto');
const { handleWecomMessage } = require('../services/wecomBot');
const { timingSafeEqualStr } = require('../utils/safeCompare');

const router = express.Router();

// 回调时间戳新鲜度窗口：签名本身不含时效性，若不校验 timestamp，被抓取的历史回调可被原样重放。
// 企业微信重试在数秒内完成，15 分钟窗口足以容忍两端时钟偏差。
const CALLBACK_MAX_SKEW_SECONDS = 15 * 60;
function isFreshTimestamp(timestamp) {
  const ts = parseInt(timestamp, 10);
  if (!ts || isNaN(ts)) return false;
  return Math.abs(Math.floor(Date.now() / 1000) - ts) <= CALLBACK_MAX_SKEW_SECONDS;
}

// XML body 解析中间件（仅用于POST请求的XML解析）
router.use(function (req, res, next) {
  if (req.method === 'POST' && (
    req.is('text/xml') || req.is('application/xml')
  )) {
    express.text({ type: 'text/xml' })(req, res, next);
  } else {
    next();
  }
});

/**
 * 企业微信接收消息回调 - URL验证（GET）
 * 企业微信配置接收消息服务器时，会发送验证请求
 * 验证逻辑：验证签名 → 解密echostr → 返回明文
 */
router.get('/callback', async (req, res) => {
  try {
    const { msg_signature, timestamp, nonce, echostr } = req.query;

    if (!msg_signature || !timestamp || !nonce || !echostr) {
      console.error('[WeCom回调] 缺少必要参数');
      return res.status(400).send('缺少必要参数');
    }
    if (!isFreshTimestamp(timestamp)) {
      console.error('[WeCom回调] URL验证请求时间戳过期');
      return res.status(403).send('签名验证失败');
    }

    const callbackToken = process.env.WECOM_CALLBACK_TOKEN || '';
    const callbackEncodingAESKey = process.env.WECOM_CALLBACK_AES_KEY || '';
    const callbackCorpId = process.env.WECOM_CALLBACK_CORP_ID || '';

    if (!callbackToken || !callbackEncodingAESKey || !callbackCorpId) {
      console.error('[WeCom回调] 环境变量配置缺失:', {
        hasToken: !!callbackToken,
        hasAESKey: !!callbackEncodingAESKey,
        hasCorpId: !!callbackCorpId
      });
      return res.status(500).send('回调配置缺失');
    }

    // 验证签名：SHA1(sort([token, timestamp, nonce, echostr]))
    const signature = genSignature(callbackToken, timestamp, nonce, echostr);
    if (!timingSafeEqualStr(signature, msg_signature)) {
      console.error('[WeCom回调] 签名不匹配');
      return res.status(403).send('签名验证失败');
    }

    // 解密 echostr
    const decrypted = decryptMsg(callbackEncodingAESKey, callbackCorpId, echostr);
    if (!decrypted) {
      console.error('[WeCom回调] echostr解密失败');
      return res.status(500).send('解密失败');
    }

    console.log('[WeCom回调] URL验证成功');

    // 返回明文（不能加引号、不能带bom头、不能带换行符）
    res.setHeader('Content-Type', 'text/plain');
    res.setHeader('Content-Length', Buffer.byteLength(decrypted.message, 'utf-8'));
    res.status(200).end(decrypted.message);
  } catch (err) {
    console.error('[WeCom回调] URL验证异常:', err.message, err.stack);
    res.status(500).send('验证失败');
  }
});

/**
 * 企业微信接收消息回调 - 接收消息（POST）
 * 用户在企业微信应用中发送消息时，企业微信会推送到此接口
 * 请求体为XML格式
 */
router.post('/callback', async (req, res) => {
  try {
    const { msg_signature, timestamp, nonce } = req.query;

    if (!msg_signature || !timestamp || !nonce) {
      return res.status(400).send('缺少必要参数');
    }
    // 防重放：拒绝过期时间戳的回调
    if (!isFreshTimestamp(timestamp)) {
      console.error('[WeCom回调] 消息时间戳过期，疑似重放');
      return res.status(403).send('签名验证失败');
    }

    const callbackToken = process.env.WECOM_CALLBACK_TOKEN || '';
    const callbackEncodingAESKey = process.env.WECOM_CALLBACK_AES_KEY || '';
    const callbackCorpId = process.env.WECOM_CALLBACK_CORP_ID || '';

    if (!callbackToken || !callbackEncodingAESKey || !callbackCorpId) {
      console.error('[WeCom回调] 环境变量配置缺失');
      return res.status(500).send('回调配置缺失');
    }

    // 从XML请求体中提取 Encrypt 字段
    const rawBody = typeof req.body === 'string' ? req.body : '';
    const encryptMatch = rawBody.match(/<Encrypt><!\[CDATA\[(.*?)\]\]><\/Encrypt>/) ||
                         rawBody.match(/<Encrypt>(.*?)<\/Encrypt>/);
    const Encrypt = encryptMatch ? encryptMatch[1] : '';

    if (!Encrypt) {
      console.error('[WeCom回调] 无法从请求体中提取Encrypt字段, body:', rawBody.substring(0, 200));
      return res.status(400).send('缺少加密消息');
    }

    // 验证签名
    const signature = genSignature(callbackToken, timestamp, nonce, Encrypt);
    if (!timingSafeEqualStr(signature, msg_signature)) {
      console.error('[WeCom回调] 消息签名不匹配');
      return res.status(403).send('签名验证失败');
    }

    // 解密消息
    const decrypted = decryptMsg(callbackEncodingAESKey, callbackCorpId, Encrypt);
    if (!decrypted) {
      console.error('[WeCom回调] 消息解密失败');
      return res.status(500).send('解密失败');
    }

    const xmlMsg = decrypted.message;

    // 解析XML消息（解密后的全文属于用户通信内容，不再整体输出到日志）
    const msgData = parseXmlMsg(xmlMsg);
    if (!msgData) {
      console.error('[WeCom回调] XML解析失败, 长度:', xmlMsg.length);
      return res.status(400).send('XML解析失败');
    }

    console.log('[WeCom回调] 收到用户消息:', {
      fromUser: msgData.FromUserName,
      msgType: msgData.MsgType,
      msgId: msgData.MsgId || msgData.CreateTime
    });

    // 必须返回 "success" 或空字符串，否则企业微信会重试
    res.send('success');

    // 异步处理消息
    setImmediate(function () {
      handleWecomMessage(msgData).catch(function (err) {
        console.error('[WeCom回调] 处理消息失败:', err.message);
      });
    });
  } catch (err) {
    console.error('[WeCom回调] POST处理异常:', err.message, err.stack);
    res.send('success');
  }
});

// ====== 加解密工具函数 ======

/**
 * 生成签名
 * 算法：将 token、timestamp、nonce、encrypt 按字典序排列，拼接后 SHA1
 */
function genSignature(token, timestamp, nonce, encrypt) {
  const parts = [token, timestamp, nonce, encrypt].sort();
  const str = parts.join('');
  return crypto.createHash('sha1').update(str).digest('hex');
}

/**
 * 解密企业微信消息
 * @param {string} encodingAESKey - Base64编码的AES密钥（43位）
 * @param {string} corpId - 企业ID
 * @param {string} encryptedMsg - 加密的消息内容
 * @returns {{ message: string, corpId: string } | null}
 */
function decryptMsg(encodingAESKey, corpId, encryptedMsg) {
  try {
    // 补全Base64填充
    let aesKey = Buffer.from(encodingAESKey + '=', 'base64');
    const iv = aesKey.slice(0, 16);

    // Base64解码加密消息
    const encrypted = Buffer.from(encryptedMsg, 'base64');

    // AES-CBC解密
    const decipher = crypto.createDecipheriv('aes-256-cbc', aesKey, iv);
    decipher.setAutoPadding(false);
    let decrypted = Buffer.concat([decipher.update(encrypted), decipher.final()]);

    // 去除PKCS#7填充
    const padLen = decrypted[decrypted.length - 1];
    decrypted = decrypted.slice(0, decrypted.length - padLen);

    // 解析内容：random(16) + msgLen(4) + msg + corpId
    // 跳过前16字节随机数
    const msgLen = decrypted.readUInt32BE(16);
    const msg = decrypted.slice(20, 20 + msgLen).toString('utf-8');
    const receivedCorpId = decrypted.slice(20 + msgLen).toString('utf-8');

    // 验证 corpId
    if (receivedCorpId !== corpId) {
      console.error('[WeCom回调] corpId不匹配:', receivedCorpId, '!==', corpId);
      return null;
    }

    return { message: msg, corpId: receivedCorpId };
  } catch (err) {
    console.error('[WeCom回调] 解密失败:', err.message);
    return null;
  }
}

/**
 * 简单XML解析（企业微信消息格式固定，不需要完整XML解析器）
 */
function parseXmlMsg(xml) {
  try {
    const result = {};
    // 先去掉外层 <xml>...</xml> 包装，只解析内部字段
    let inner = xml;
    const xmlWrapperMatch = xml.match(/<xml>([\s\S]*)<\/xml>/);
    if (xmlWrapperMatch) {
      inner = xmlWrapperMatch[1];
    }
    // 匹配 <Tag><![CDATA[value]]></Tag> 或 <Tag>value</Tag> 格式
    const regex = /<(\w+)><!\[CDATA\[(.*?)\]\]><\/\1>|<(\w+)>(.*?)<\/\3>/g;
    let match;
    while ((match = regex.exec(inner)) !== null) {
      const key = match[1] || match[3];
      const value = match[2] !== undefined ? match[2] : match[4];
      result[key] = value;
    }
    return result;
  } catch (err) {
    console.error('[WeCom回调] XML解析失败:', err.message);
    return null;
  }
}

module.exports = router;
