import { NavLink, Link } from 'react-router-dom'
import { SquarePen, Settings2 } from 'lucide-react'
import { groups } from '../lib/navigation'
import { useAuth } from '../lib/useAuth'
import { displayName, useWorkspace } from '../lib/workspace'

export function Sidebar({ profile, close, inert }) {
  const { user } = useAuth()
  const { unread, drafts, compose } = useWorkspace()
  const name = displayName(user)
  const counts = { '/inbox': unread, '/drafts': drafts.length }
  return <aside className="sidebar" inert={inert}>
    <Link className="brand" to="/" onClick={close}><img src="/favicon.svg" alt=""/>PostPilot</Link>
    <button className="action primary new" onClick={() => compose()}><SquarePen/>写邮件</button>
    <nav>{groups.map(([title, links]) => <section key={title}>
      {title && <h3>{title}</h3>}
      {links.map(([url, label, Symbol]) => url === '/users' && Number(user?.id) !== 1 ? null :
        <NavLink key={url} to={url} end onClick={close}><Symbol/>{label}
          {counts[url] > 0 && <span className="count push">{counts[url]}</span>}
        </NavLink>)}
    </section>)}</nav>
    <button className="profile" onClick={profile} data-tooltip="账号与外观">
      <span className="avatar blue">{name[0].toUpperCase()}</span>
      <span>{name}<small>{user?.email || '账号与外观'}</small></span><Settings2 className="push"/>
    </button>
  </aside>
}
