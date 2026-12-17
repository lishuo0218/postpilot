/**
 * 邮件详情查看页面
 *
 * 通过签名链接查看特定邮件（需登录 + id + sign 参数）
 * 用途：从企业微信推送、邮件通知等场景点击链接进入应用内查看完整邮件
 */

import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { PageHeader } from '../components/PageHeader';
import { Button } from '../components/Button';
import { Icon } from '../components/Icon';
import { Spinner } from '../components/Spinner';
import { Badge } from '../components/Badge';
import { HtmlPreview } from '../components/HtmlPreview';
import { fetchEmailBySign } from '../lib/emailViewApi';
import styles from './EmailView.module.css';
import { SenderAvatar } from '../components/SenderAvatar';

export default function EmailViewPage() {
  const navigate = useNavigate();
  const [state, setState] = useState({ status: 'loading', email: null, error: '' });

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const id = params.get('id');
    const sign = params.get('sign');

    if (!id || !sign) {
      setState({ status: 'error', email: null, error: '链接参数不完整' });
      return;
    }

    setState({ status: 'loading', email: null, error: '' });

    fetchEmailBySign(id, sign)
      .then((email) => {
        setState({ status: 'success', email, error: '' });
      })
      .catch((err) => {
        setState({ status: 'error', email: null, error: err.message || '加载失败' });
      });
  }, []);

  /* ---------- 加载中 ---------- */
  if (state.status === 'loading') {
    return (
      <div className={styles.page}>
        <div className={styles.loadingState}>
          <Spinner size="lg" />
          <span className={styles.loadingText}>正在加载邮件...</span>
        </div>
      </div>
    );
  }

  /* ---------- 错误 ---------- */
  if (state.status === 'error') {
    return (
      <div className={styles.page}>
        <PageHeader
          title="邮件详情"
          description="查看邮件完整内容"
          actions={
            <Button variant="ghost" size="sm" icon="arrowLeft" onClick={() => navigate('/inbox')}>
              返回收件箱
            </Button>
          }
        />
        <div className={styles.errorState}>
          <div className={styles.errorIcon}>
            <Icon name="alertTriangle" size={48} />
          </div>
          <h3 className={styles.errorTitle}>无法查看邮件</h3>
          <p className={styles.errorText}>{state.error}</p>
          <Button
            variant="primary"
            size="sm"
            icon="inbox"
            onClick={() => navigate('/inbox')}
          >
            返回收件箱
          </Button>
        </div>
      </div>
    );
  }

  /* ---------- 成功 ---------- */
  const email = state.email;

  return (
    <div className={styles.page}>
      <PageHeader
        title="邮件详情"
        description="来自邮件通知"
        actions={
          <Button variant="ghost" size="sm" icon="arrowLeft" onClick={() => navigate('/inbox')}>
            返回收件箱
          </Button>
        }
      />

      <div className="control-line">
        <Button variant="outline" size="sm" icon="inbox" onClick={() => navigate('/inbox?id=' + email.id)}>在收件箱中回复或转发</Button>
      </div>
      <article className={styles.detail}>
        {/* 主题 */}
        <h1 className={styles.subject}>{email.subject || '(无主题)'}</h1>

        {/* 发件人信息 */}
        <div className={styles.meta}>
          <div className={styles.sender}>
            <SenderAvatar className={styles.avatar} email={email.from_email} name={email.from_name}/>
            <div className={styles.senderInfo}>
              <div className={styles.senderName}>
                {email.from_name || email.from_email}
              </div>
              <div className={styles.senderEmail}>{email.from_email}</div>
            </div>
          </div>
          <div className={styles.metaRight}>
            {email.account_name && (
              <Badge variant="neutral" size="xs">{email.account_name}</Badge>
            )}
            <span className={styles.date}>
              {email.received_at
                ? new Date(email.received_at).toLocaleString('zh-CN')
                : ''}
            </span>
          </div>
        </div>

        {/* 收件人 */}
        {email.to_email && (
          <div className={styles.recipients}>
            <span className={styles.recipientLabel}>收件人：</span>
            <span className={styles.recipientText}>{email.to_email}</span>
            {email.cc_email && (
              <>
                <span className={styles.recipientLabel}>抄送：</span>
                <span className={styles.recipientText}>{email.cc_email}</span>
              </>
            )}
          </div>
        )}

        {/* 附件 */}
        {Array.isArray(email.attachments) && email.attachments.length > 0 && (
          <div className={styles.attachments}>
            <div className={styles.attachmentsTitle}>
              <Icon name="attach" size={14} />
              附件 ({email.attachments.length})
            </div>
            <div className={styles.attachmentList}>
              {email.attachments.map((att, i) => (
                <div key={i} className={styles.attachmentItem}>
                  <Icon name="file" size={16} />
                  <span className={styles.attachmentName}>
                    {att.filename || att.name}
                  </span>
                  {att.size != null && (
                    <span className={styles.attachmentSize}>
                      {formatFileSize(att.size)}
                    </span>
                  )}
                </div>
              ))}
            </div>
          </div>
        )}

        {/* 正文 */}
        <div className={styles.body}>
          {email.body_html ? (
            <HtmlPreview
              html={email.body_html}
              openWebLinks
              minHeight="60vh"
              fitToWidth
              className={styles.bodyFrame}
              title="邮件正文"
            />
          ) : (
            <pre className={styles.bodyText}>{email.body_text || '(无内容)'}</pre>
          )}
        </div>
      </article>
    </div>
  );
}

/* ---------- 工具函数 ---------- */

function formatFileSize(bytes) {
  if (bytes == null) return '';
  if (bytes < 1024) return bytes + ' B';
  if (bytes < 1048576) return (bytes / 1024).toFixed(1) + ' KB';
  return (bytes / 1048576).toFixed(1) + ' MB';
}
