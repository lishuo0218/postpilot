import { useState } from 'react'

// 发件人头像：优先显示服务端代理的站点图标/QQ 头像，加载失败时回退为首字母色块
export function SenderAvatar({ email, name, className }) {
  const sender = (name || email || '?').trim() || '?'
  const tone = ['blue', 'mint', 'orange', 'purple'][sender.charCodeAt(0) % 4]
  const src = email && email.indexOf('@') > 0
    ? '/api/inbox/avatar?email=' + encodeURIComponent(email)
    : ''
  const [loadedSrc, setLoadedSrc] = useState('')
  const [failedSrc, setFailedSrc] = useState('')
  const loaded = !!src && loadedSrc === src
  const showImg = !!src && failedSrc !== src
  const cls = className || ('avatar ' + tone)
  return (
    <span className={cls} aria-hidden="true" style={loaded ? { background: 'transparent' } : undefined}>
      {!loaded && <span>{sender.charAt(0).toUpperCase()}</span>}
      {showImg && (
        <img
          src={src}
          alt=""
          referrerPolicy="no-referrer"
          style={{ opacity: loaded ? 1 : 0 }}
          onLoad={() => setLoadedSrc(src)}
          onError={() => setFailedSrc(src)}
        />
      )}
    </span>
  )
}
