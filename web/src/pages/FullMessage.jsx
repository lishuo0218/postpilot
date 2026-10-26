/**
 * 完整消息页面
 *
 * 此页面通过签名链接访问（id + uid + sign 参数），不需要登录。
 * 后续阶段将从独立全页迁移为 SPA 风格。
 */

import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { Icon } from '../components/Icon';
import { Spinner } from '../components/Spinner';
import styles from './FullMessage.module.css';

export default function FullMessagePage() {
  const [state, setState] = useState({ status: 'loading', content: '', error: '' });

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const id = params.get('id');
    const uid = params.get('uid');
    const sign = params.get('sign');

    if (!id || !uid || !sign) {
      setState({ status: 'error', content: '', error: '链接参数不完整' });
      return;
    }

    const apiUrl = '/api/full-message?id=' + encodeURIComponent(id) +
      '&uid=' + encodeURIComponent(uid) +
      '&sign=' + encodeURIComponent(sign);

    fetch(apiUrl, { headers: { 'X-Requested-With': 'XMLHttpRequest' } })
      .then((res) => {
        if (!res.ok) {
          return res.json().then((data) => {
            throw new Error(data.error || '请求失败');
          });
        }
        return res.json();
      })
      .then((data) => {
        if (data.content) {
          setState({ status: 'success', content: data.content, error: '' });
        } else {
          setState({ status: 'error', content: '', error: '内容为空' });
        }
      })
      .catch((err) => {
        setState({ status: 'error', content: '', error: err.message || '加载失败' });
      });
  }, []);

  return (
    <div className={styles.page}>
      <header className={styles.header}>
        <div className={styles.brand}>
          <img src="/favicon.svg" alt="个人邮局" className={styles.logo} />
          <span className={styles.title}>完整消息内容</span>
        </div>
        <Link to="/" className={styles.backBtn}>
          <Icon name="home" size={14} />
          返回首页
        </Link>
      </header>

      <main className={styles.container}>
        <div className={styles.card}>
          <div className={styles.cardHeader}>
            <Icon name="mail" size={20} />
            <span className={styles.cardTitle}>消息详情</span>
          </div>
          <div className={styles.cardBody}>
            {state.status === 'loading' && (
              <div className={styles.loading}>
                <Spinner size="lg" />
                <span className={styles.loadingText}>正在加载...</span>
              </div>
            )}
            {state.status === 'error' && (
              <div className={styles.error}>
                <Icon name="alert" size={48} className={styles.errorIcon} />
                <span className={styles.errorText}>{state.error}</span>
              </div>
            )}
            {state.status === 'success' && (
              <div className={styles.content}>{state.content}</div>
            )}
          </div>
        </div>
        <div className={styles.footer}>个人邮局 - 消息内容链接有效期为 30 分钟</div>
      </main>
    </div>
  );
}
