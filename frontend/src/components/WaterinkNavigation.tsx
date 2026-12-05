import type { MouseEvent } from 'react'
import { learnerTab, learnerTabs, type LearnerTab } from '../learnerNavigation'
import { pageLabels, routeHash, type Page } from '../navigation'

type GuardedNavigation = { onNavigate: (page: Page) => void }
const iconPaths: Record<LearnerTab, string> = {
  home: 'M3 10 12 3l9 7v11h-6v-7H9v7H3Z',
  practice: 'M12 5C8 2 4 3 2 4v15c4-2 7-1 10 1 3-2 6-3 10-1V4c-3-2-7-2-10 1Zm0 0v15',
  review: 'M6 3h12v18H6ZM9 8h6M9 12h6M9 16h4',
  profile: 'M16 7a4 4 0 1 1-8 0 4 4 0 0 1 8 0ZM4 21v-2a8 8 0 0 1 16 0v2',
}

function follow(event: MouseEvent<HTMLAnchorElement>, page: Page, navigate: GuardedNavigation['onNavigate'], disabled = false) {
  if (disabled) { event.preventDefault(); return }
  if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return
  event.preventDefault()
  navigate(page) // Always retain the existing dirty / uncertain-write route guard.
}

export function WaterinkMobileNavigation({ page, hasProfile, trainingFrom, onNavigate }: GuardedNavigation & { page: Page; hasProfile: boolean; trainingFrom?: LearnerTab }) {
  const group = learnerTab(page, trainingFrom)
  return <nav className="waterink-mobile-nav" aria-label="手机主导航" data-focused="false">
    {learnerTabs.map(entry => {
      const disabled = !hasProfile && entry.page !== 'home'
      return <a key={entry.page} href={routeHash({ page: entry.page })} aria-current={group === entry.page ? 'location' : undefined}
        aria-disabled={disabled || undefined} tabIndex={disabled ? -1 : undefined}
        onClick={event => follow(event, entry.page, onNavigate, disabled)}>
        <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d={iconPaths[entry.page]} /></svg><span>{entry.label}</span>
      </a>
    })}
  </nav>
}

export function WaterinkProfileLinks({ onNavigate, adminAllowed, adminLabel = '教研工作台' }: GuardedNavigation & { adminAllowed: boolean; adminLabel?: '教研工作台' | '用户反馈' }) {
  const pages: Page[] = ['skills', 'assessment', 'report', 'review', 'about', ...(adminAllowed ? ['admin' as Page] : [])]
  return <section className="waterink-profile-links" aria-label="我的学习与产品入口">
    <div><p className="eyebrow">我的书房</p><h2>学习记录与设置</h2></div>
    <nav aria-label="档案与更多功能">{pages.map(page => <a key={page} href={routeHash({ page })} onClick={event => follow(event, page, onNavigate)}>
      <span>{page === 'admin' ? adminLabel : page === 'review' ? '错题本' : page === 'report' ? '学习报告与成就' : pageLabels[page]}</span><span aria-hidden="true">↗</span>
    </a>)}</nav>
  </section>
}
