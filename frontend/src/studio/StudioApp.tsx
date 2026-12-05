import { useEffect, useRef, useState } from 'react'
import { StudyHome } from './StudyHome'
import { StudyTraining } from './StudyTraining'
import { StudioDialog } from './StudioDialog'

export function StudioApp() {
  const [view, setView] = useState<'home' | 'training'>('home')
  const [guide, setGuide] = useState(false)
  const main = useRef<HTMLDivElement>(null)
  useEffect(() => {
    document.title = `${view === 'home' ? '阅读首页' : '专注训练'} · 墨白轻书房原型`
    main.current?.focus({ preventScroll: true })
    window.scrollTo({ top: 0, behavior: 'instant' })
  }, [view])
  return <div className="ink-studio">
    <a className="ink-skip" href="#studio-content">跳到内容</a>
    <header className="ink-header">
      <div className="ink-brand"><span className="ink-brand-mark" aria-hidden="true">文</span><span>文言<span className="ink-brand-dot">·</span>推理<small>墨白轻书房</small></span></div>
      {view === 'home' ? <nav aria-label="原型导航"><span aria-current="page">今日阅读</span><button type="button" onClick={() => setGuide(true)}>阅读指南<svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true"><path d="m5 3 5 5-5 5" fill="none" stroke="currentColor" strokeWidth="1.3" /></svg></button></nav>
        : <span className="ink-focus-label"><span aria-hidden="true">◦</span> 专注阅读</span>}
      <span className="ink-preview-badge">本地原型</span>
    </header>
    <div className="ink-route" ref={main} id="studio-content" tabIndex={-1} key={view}>
      {view === 'home' ? <StudyHome onStart={() => setView('training')} onGuide={() => setGuide(true)} /> : <StudyTraining onExit={() => setView('home')} />}
    </div>
    <footer className="ink-site-footer"><span>从原文出发，把依据说清楚。</span><small>交互演示 · 不登录、不保存、不计分</small></footer>
    <StudioDialog open={guide} onClose={() => setGuide(false)} title="先读一遍，再追问一句。" description="这是一份可操作的界面样板，不会产生真实学习记录。"
      footer={<button type="button" className="ink-button" onClick={() => setGuide(false)}>知道了，回到阅读</button>}>
      <ol className="ink-guide"><li><b>读原文</b><p>先看句子，点选字词，逐层展开词、句、段、篇、时代。</p></li><li><b>留依据</b><p>比较选项，写下自己的理由，再明确提交。</p></li><li><b>看反馈</b><p>体验处理中与结果状态。这里不做真实判题，也不代表能力评定。</p></li></ol>
      <p className="ink-guide-note">本轮预览首页、训练和弹窗；其他功能沿用正式平台，尚未套用这版设计。</p>
    </StudioDialog>
  </div>
}
