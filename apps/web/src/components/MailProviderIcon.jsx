/**
 * 常用邮箱服务商彩色品牌图标（纯离线 SVG，零外部依赖）
 *
 * 所有图标统一放在圆角白底容器内，保留各自品牌辨识度与真实配色。
 */

const BRAND_SVGS = {
  // Gmail 四色经典 M 信封
  gmail: (
    <svg viewBox="0 0 24 24" width="100%" height="100%" aria-hidden="true">
      <path fill="#4285F4" d="M2 18.2V7.9l4 3v8.8H3.5A1.5 1.5 0 0 1 2 18.2z" />
      <path fill="#34A853" d="M22 18.2V7.9l-4 3v8.8h2.5a1.5 1.5 0 0 0 1.5-1.5z" />
      <path fill="#FBBC05" d="M18 10.9V5.3l2.6-1.95C21.45 2.7 22 3.3 22 4.35v3.55l-4 3z" />
      <path fill="#EA4335" d="M6 10.9V5.3L12 9.8l6-4.5v5.6l-6 4.5-6-4.5z" />
      <path fill="#C5221F" d="M2 7.9V4.35c0-1.05.55-1.65 1.4-1L6 5.3v5.6l-4-3z" />
    </svg>
  ),

  // Microsoft Outlook 蓝信封 + O 标识块
  outlook: (
    <svg viewBox="0 0 24 24" width="100%" height="100%" aria-hidden="true">
      <rect x="8.5" y="4" width="13.5" height="16" rx="1.8" fill="#0364B8" />
      <path fill="#28A8EA" d="M8.5 7.5 15.25 12 22 7.5V5.8A1.8 1.8 0 0 0 20.2 4h-9.9a1.8 1.8 0 0 0-1.8 1.8v1.7z" />
      <path fill="#0078D4" d="M8.5 9.6 15.25 14 22 9.6v8.6a1.8 1.8 0 0 1-1.8 1.8h-9.9a1.8 1.8 0 0 1-1.8-1.8V9.6z" />
      <rect x="2" y="6" width="11.5" height="12" rx="1.8" fill="#0078D4" />
      <rect x="2.6" y="6.6" width="10.3" height="10.8" rx="1.3" fill="none" stroke="rgba(255,255,255,0.18)" strokeWidth="0.8" />
      <path
        fill="#FFFFFF"
        d="M7.75 8.5c-1.88 0-3.2 1.46-3.2 3.5s1.32 3.5 3.2 3.5 3.2-1.46 3.2-3.5-1.32-3.5-3.2-3.5zm0 5.45c-1 0-1.6-.82-1.6-1.95s.6-1.95 1.6-1.95 1.6.82 1.6 1.95-.6 1.95-1.6 1.95z"
      />
    </svg>
  ),

  // Apple iCloud 蓝渐变云
  icloud: (
    <svg viewBox="0 0 24 24" width="100%" height="100%" aria-hidden="true">
      <defs>
        <linearGradient id="pp-icloud-grad" x1="0%" y1="0%" x2="0%" y2="100%">
          <stop offset="0%" stopColor="#5EA7F5" />
          <stop offset="100%" stopColor="#2679E6" />
        </linearGradient>
      </defs>
      <path
        fill="url(#pp-icloud-grad)"
        d="M13.76 4.8a6.1 6.1 0 0 0-5.32 3.12 3.35 3.35 0 0 0-1.46-.33 3.35 3.35 0 0 0-3.29 2.81A4.61 4.61 0 0 0 .5 14.65a4.61 4.61 0 0 0 4.61 4.61h13.52c2.16-.25 3.79-2.12 3.79-4.3v-.01a4.3 4.3 0 0 0-3.5-4.22 6.1 6.1 0 0 0-5.16-5.93z"
      />
    </svg>
  ),

  // QQ 邮箱（经典蓝渐变信封 + 暖金封口点缀）
  qq: (
    <svg viewBox="0 0 24 24" width="100%" height="100%" aria-hidden="true">
      <defs>
        <linearGradient id="pp-qq-grad" x1="0%" y1="0%" x2="100%" y2="100%">
          <stop offset="0%" stopColor="#20C4FF" />
          <stop offset="100%" stopColor="#1282D8" />
        </linearGradient>
      </defs>
      <rect x="1.5" y="4" width="21" height="16" rx="3.2" fill="url(#pp-qq-grad)" />
      <path
        d="M3.2 6.2 11.1 12.2a1.5 1.5 0 0 0 1.8 0l7.9-6"
        fill="none"
        stroke="#FFFFFF"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <circle cx="12" cy="14.6" r="2.1" fill="#FEBF1B" />
      <path d="M12 13.7a.9.9 0 0 1 .9.9" fill="none" stroke="#FFFFFF" strokeWidth="0.7" strokeLinecap="round" />
    </svg>
  ),

  // 腾讯企业邮（深海蓝商务信封 + 双层折翼）
  'qq-exmail': (
    <svg viewBox="0 0 24 24" width="100%" height="100%" aria-hidden="true">
      <defs>
        <linearGradient id="pp-qqex-grad" x1="0%" y1="0%" x2="100%" y2="100%">
          <stop offset="0%" stopColor="#2B7DE9" />
          <stop offset="100%" stopColor="#154BA3" />
        </linearGradient>
      </defs>
      <rect x="1.5" y="4" width="21" height="16" rx="3.2" fill="url(#pp-qqex-grad)" />
      <path fill="rgba(255,255,255,0.22)" d="M2 5.8h20L12 13.2 2 5.8z" />
      <path
        d="M3.2 6.5 12 13.1l8.8-6.6"
        fill="none"
        stroke="#FFFFFF"
        strokeWidth="1.9"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <rect x="7.5" y="15.1" width="9" height="1.9" rx="0.95" fill="#7CC4FF" />
    </svg>
  ),

  // 网易 163 邮箱（经典网易红圆角底 + 白色信封与 163 标识）
  'netease-163': (
    <svg viewBox="0 0 24 24" width="100%" height="100%" aria-hidden="true">
      <rect x="1.5" y="2.5" width="21" height="19" rx="4.5" fill="#D43C33" />
      <path
        d="M4.5 7.2 12 12.6l7.5-5.4"
        fill="none"
        stroke="rgba(255,255,255,0.35)"
        strokeWidth="1.5"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <text
        x="12"
        y="15.6"
        textAnchor="middle"
        fill="#FFFFFF"
        fontSize="8.2"
        fontWeight="800"
        fontFamily="ui-sans-serif, -apple-system, BlinkMacSystemFont, sans-serif"
        letterSpacing="-0.4"
      >
        163
      </text>
    </svg>
  ),

  // 网易 126 邮箱（经典翠绿圆角底 + 白色信封与 126 标识）
  'netease-126': (
    <svg viewBox="0 0 24 24" width="100%" height="100%" aria-hidden="true">
      <rect x="1.5" y="2.5" width="21" height="19" rx="4.5" fill="#2AA156" />
      <path
        d="M4.5 7.2 12 12.6l7.5-5.4"
        fill="none"
        stroke="rgba(255,255,255,0.35)"
        strokeWidth="1.5"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <text
        x="12"
        y="15.6"
        textAnchor="middle"
        fill="#FFFFFF"
        fontSize="8.2"
        fontWeight="800"
        fontFamily="ui-sans-serif, -apple-system, BlinkMacSystemFont, sans-serif"
        letterSpacing="-0.4"
      >
        126
      </text>
    </svg>
  ),

  // 网易企业邮（深绯红 + 网易邮箱大师标志性斜向白条）
  'netease-exmail': (
    <svg viewBox="0 0 24 24" width="100%" height="100%" aria-hidden="true">
      <rect x="1.5" y="2.5" width="21" height="19" rx="4.5" fill="#C92A2A" />
      <g stroke="#FFFFFF" strokeWidth="1.9" strokeLinecap="round">
        <line x1="6.2" y1="8.4" x2="17.8" y2="8.4" />
        <line x1="6.2" y1="12" x2="14.6" y2="12" />
        <line x1="6.2" y1="15.6" x2="11.4" y2="15.6" />
      </g>
      <circle cx="17" cy="15.6" r="1.5" fill="#FFD43B" />
    </svg>
  ),

  // 阿里企业邮（阿里橙 + 居中折翼云信封）
  'aliyun-exmail': (
    <svg viewBox="0 0 24 24" width="100%" height="100%" aria-hidden="true">
      <defs>
        <linearGradient id="pp-ali-grad" x1="0%" y1="0%" x2="100%" y2="100%">
          <stop offset="0%" stopColor="#FF8A00" />
          <stop offset="100%" stopColor="#F25900" />
        </linearGradient>
      </defs>
      <rect x="1.5" y="2.5" width="21" height="19" rx="4.5" fill="url(#pp-ali-grad)" />
      <path
        fill="#FFFFFF"
        d="M5 8.8c0-1 .8-1.8 1.8-1.8h10.4c1 0 1.8.8 1.8 1.8v6.4c0 1-.8 1.8-1.8 1.8H6.8C5.8 17 5 16.2 5 15.2V8.8zm2.1.4 4.9 3.6 4.9-3.6H7.1z"
      />
      <path fill="#FF6A00" d="M6.8 8.9 12 12.7l5.2-3.8" />
    </svg>
  ),

  // 新浪邮箱（新浪红信封 + 经典金黄弧线）
  sina: (
    <svg viewBox="0 0 24 24" width="100%" height="100%" aria-hidden="true">
      <rect x="1.5" y="3.5" width="21" height="17" rx="4" fill="#E6162D" />
      <path
        fill="#FFFFFF"
        d="M5.5 13.7c0-2.5 2.9-4.5 6.5-4.5s6.5 2 6.5 4.5-2.9 4.2-6.5 4.2-6.5-1.7-6.5-4.2z"
      />
      <circle cx="11.2" cy="14" r="2.2" fill="#231815" />
      <circle cx="10.4" cy="13.3" r="0.7" fill="#FFFFFF" />
      <path
        d="M14.2 6.4a4.2 4.2 0 0 1 3.7 3.7"
        fill="none"
        stroke="#FFBA00"
        strokeWidth="1.6"
        strokeLinecap="round"
      />
      <path
        d="M14.2 8.7a2.1 2.1 0 0 1 1.6 1.6"
        fill="none"
        stroke="#FFBA00"
        strokeWidth="1.4"
        strokeLinecap="round"
      />
    </svg>
  ),

  // 搜狐邮箱（搜狐琥珀黄 + 蓝闪电信封）
  sohu: (
    <svg viewBox="0 0 24 24" width="100%" height="100%" aria-hidden="true">
      <defs>
        <linearGradient id="pp-sohu-grad" x1="0%" y1="0%" x2="100%" y2="100%">
          <stop offset="0%" stopColor="#FFD233" />
          <stop offset="100%" stopColor="#F59E0B" />
        </linearGradient>
      </defs>
      <rect x="1.5" y="3" width="21" height="18" rx="4.2" fill="url(#pp-sohu-grad)" />
      <path fill="#1E293B" d="M13.6 5.5 7.4 13h4.2l-1.2 5.5 6.2-7.5h-4.2l1.2-5.5z" />
    </svg>
  ),
};

export function MailProviderIcon({ providerId, size = 34, className = '' }) {
  const artwork = providerId && BRAND_SVGS[providerId];

  return (
    <span
      className={className}
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        justifyContent: 'center',
        width: size,
        height: size,
        padding: Math.max(4, Math.round(size * 0.14)),
        borderRadius: Math.max(8, Math.round(size * 0.28)),
        background: '#FFFFFF',
        border: '1px solid var(--line, rgba(0,0,0,0.08))',
        boxShadow: '0 1px 2px rgba(15, 23, 42, 0.05)',
        flexShrink: 0,
      }}
      aria-hidden="true"
    >
      {artwork || (
        <svg
          viewBox="0 0 24 24"
          width="100%"
          height="100%"
          fill="none"
          stroke="var(--primary, #2563eb)"
          strokeWidth="1.9"
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          <rect x="2.5" y="4.5" width="19" height="15" rx="2.5" />
          <path d="M3 6.5 12 13l9-6.5" />
        </svg>
      )}
    </span>
  );
}
