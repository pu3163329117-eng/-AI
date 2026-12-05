import type { MouseEvent } from 'react'
import { learnerTab, learnerTabs, type LearnerTab } from '../learnerNavigation'
import { routeHash, type Page } from '../navigation'
import type { LearnerProfile } from '../types'
import './appHeader.css'

type Props = {
  page: Page; profile: LearnerProfile | null; trainingFrom?: LearnerTab
  onNavigate: (page: Page) => void; adminAllowed: boolean
}

export function AppHeader({ page, profile, trainingFrom, onNavigate, adminAllowed }: Props) {
  function follow(event: MouseEvent<HTMLAnchorElement>, target: Page, disabled: boolean) {
    if (disabled) { event.preventDefault(); return }
    if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return
    event.preventDefault()
    onNavigate(target)
  }
  return <header className="app-header compact-app-header">
    <button type="button" className="brand" onClick={() => onNavigate('home')} aria-label="返回首页">文言 <span>·</span> 推理</button>
    <nav className="compact-header-nav" aria-label="主导航">
      {learnerTabs.map(tab => {
        const active = learnerTab(page, trainingFrom) === tab.page
        const disabled = !profile && tab.page !== 'home'
        return <a key={tab.page} href={routeHash({ page: tab.page })} className={active ? 'is-active' : undefined}
          aria-current={active ? 'location' : undefined} aria-disabled={disabled || undefined} tabIndex={disabled ? -1 : undefined}
          onClick={event => follow(event, tab.page, disabled)}>{tab.label}</a>
      })}
    </nav>
    {profile ? <button type="button" className="account" aria-label="查看学习档案" onClick={() => onNavigate('profile')}>{profile.display_name.slice(0, 1)}</button>
      : <div className="header-guest-links"><a href="#/about" onClick={event => follow(event, 'about', false)}>关于</a>
          {adminAllowed && <a href="#/admin" onClick={event => follow(event, 'admin', false)}>管理</a>}</div>}
  </header>
}
