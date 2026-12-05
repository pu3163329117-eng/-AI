import type { Page } from './navigation'

export const learnerTabs = [
  { page: 'home', label: '今日' }, { page: 'practice', label: '选文' },
  { page: 'review', label: '复习' }, { page: 'profile', label: '我的' },
] as const
export type LearnerTab = typeof learnerTabs[number]['page']
export function learnerTab(page: Page, trainingFrom: LearnerTab = 'home'): LearnerTab {
  if (page === 'training') return trainingFrom
  if (page === 'practice' || page === 'review') return page
  return ['home', 'assessment', 'onboarding'].includes(page) ? 'home' : 'profile'
}
