import { useId } from 'react'
import './firstReadingGuide.css'

type FirstReadingGuideProps = {
  onStart: () => void
  onSkip: () => void
  busy?: boolean
  error?: string | null
  unavailable?: boolean
  onRecheck?: () => void
  lessonTitle?: string
}

const readingSteps = [
  ['读一句', '先读原句，留意要判断的那个词。'],
  ['选词义', '看它在这句话里是什么意思，点选后确认。'],
  ['选依据', '点一句能说明你判断的原文，然后保存。自己的理由可以留空。'],
]

export function FirstReadingGuide({
  onStart, onSkip, busy = false, error, unavailable = false, onRecheck, lessonTitle,
}: FirstReadingGuideProps) {
  const titleId = useId()
  const primaryAction = onRecheck ?? (unavailable ? onSkip : onStart)
  const primaryLabel = onRecheck ? '重新核对进度' : unavailable ? '跳过引导' : '开始第一题'

  return (
    <main className="first-reading-guide" aria-labelledby={titleId}>
      <header className="first-reading-guide__heading">
        <h1 id={titleId}>第一次怎么练？</h1>
        <p>
          {lessonTitle ? `跟着「${lessonTitle}」练习，从原句里找出判断词义的依据。` : '从原句里判断一个词的意思，再指出你从哪里看出来。'}
          {!unavailable && !onRecheck && !error && '第一题预计约 1 分钟，保存依据后可继续第二题。'}
        </p>
      </header>
      <ol className="first-reading-guide__steps">
        {readingSteps.map(([label, description]) => (
          <li key={label}><strong>{label}</strong><span>{description}</span></li>
        ))}
      </ol>
      {error && <p className="first-reading-guide__notice" role="alert">{error}</p>}
      {!error && unavailable && !onRecheck && <p className="first-reading-guide__notice">当前学段暂时没有可用的入门题。你可以先去看看其他练习。</p>}
      {onRecheck && !error && <p className="first-reading-guide__notice">上次操作的结果还未确认，请先核对进度。</p>}
      {!unavailable && !onRecheck && !error && <p className="first-reading-guide__route">如果还没有学习路线，开始时会按你的学段生成。</p>}
      <div className="first-reading-guide__actions">
        <button type="button" className="button button-primary" onClick={primaryAction} disabled={busy}>{primaryLabel}</button>
        {!unavailable && !onRecheck && <button type="button" className="first-reading-guide__skip" onClick={onSkip} disabled={busy}>跳过引导</button>}
        {busy && <span role="status">正在处理，请稍候…</span>}
      </div>
    </main>
  )
}
