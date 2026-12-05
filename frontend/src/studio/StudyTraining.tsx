import { useEffect, useReducer, useRef } from 'react'
import type { FormEvent, KeyboardEvent } from 'react'
import { StudioDialog } from './StudioDialog'
import {
  createTrainingDemoState, TRAINING_CHOICES, TRAINING_EXCERPT, TRAINING_LAYERS, TRAINING_NOTES,
  TRAINING_PARAGRAPH, trainingDemoReducer, trainingDraftError, trainingDraftIsDirty, trainingSentenceAt,
  trainingReadingUnits,
} from './studyTrainingState'
import type { TrainingLayer, TrainingOverlay } from './studyTrainingState'
import './studyTraining.css'

export function StudyTraining({ onExit }: { onExit: () => void }) {
  const [state, dispatch] = useReducer(trainingDemoReducer, undefined, createTrainingDemoState)
  const busy = useRef(false)
  const heading = useRef<HTMLHeadingElement>(null)
  const reasonField = useRef<HTMLTextAreaElement>(null)
  const firstChoice = useRef<HTMLInputElement>(null)
  const feedbackHeading = useRef<HTMLHeadingElement>(null)
  const readerButtons = useRef<(HTMLButtonElement | null)[]>([])
  const lastOverlay = useRef<TrainingOverlay>(null)
  const previousPhase = useRef(state.phase)
  const characters = Array.from(TRAINING_EXCERPT)
  const selectedCharacter = characters[state.selection ?? 0]
  const note = TRAINING_NOTES[selectedCharacter]
  if (state.overlay) lastOverlay.current = state.overlay
  // Keep the closing dialog's content and variant stable during its exit motion.
  const presentedOverlay = state.overlay ?? lastOverlay.current
  const isContext = presentedOverlay?.kind === 'context'
  const isExit = presentedOverlay?.kind === 'exit'
  const isProcessing = state.phase === 'processing'
  const isEditing = state.phase === 'editing'

  useEffect(() => { heading.current?.focus({ preventScroll: true }) }, [])
  useEffect(() => {
    if (state.phase !== 'processing') { busy.current = false; return }
    const timer = window.setTimeout(() => dispatch({ type: 'COMPLETE' }), 500)
    return () => window.clearTimeout(timer)
  }, [state.phase])
  useEffect(() => {
    if (state.phase === 'feedback' && !state.overlay && !document.querySelector('dialog[open]')) {
      feedbackHeading.current?.focus({ preventScroll: true })
    }
    if (state.phase === 'editing' && previousPhase.current === 'feedback') reasonField.current?.focus({ preventScroll: true })
    previousPhase.current = state.phase
  }, [state.phase])

  function moveReaderFocus(event: KeyboardEvent<HTMLButtonElement>, position: number) {
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return
    event.preventDefault()
    const positions = characters.flatMap((character, index) => /[，；。！？、：\s]/u.test(character) ? [] : [index])
    const current = positions.indexOf(position)
    const next = event.key === 'Home' ? positions[0] : event.key === 'End' ? positions[positions.length - 1]
      : positions[Math.max(0, Math.min(positions.length - 1, current + (event.key === 'ArrowRight' ? 1 : -1)))]
    dispatch({ type: 'FOCUS', position: next })
    readerButtons.current[next]?.focus()
  }

  function submit(event: FormEvent) {
    event.preventDefault()
    if (busy.current || state.phase !== 'editing' || state.overlay) return
    const error = trainingDraftError(state.draft)
    if (!error) busy.current = true
    dispatch({ type: 'SUBMIT' })
    if (error) {
      if (!state.draft.answer) firstChoice.current?.focus()
      else reasonField.current?.focus()
    }
  }

  function requestExit() {
    if (busy.current || state.overlay) return
    if (trainingDraftIsDirty(state.draft)) dispatch({ type: 'EXIT' })
    else onExit()
  }

  function openLayer(layer: TrainingLayer) {
    dispatch({ type: 'CONTEXT', selection: state.selection ?? 0, layer })
  }

  function layerButtons(inDialog = false) {
    return <div className="ink-training__layers" role="group" aria-label={inDialog ? '切换语境层级' : '查看五层语境'}>
      {TRAINING_LAYERS.map(layer => <button key={layer.id} type="button"
        aria-pressed={state.layer === layer.id} className={state.layer === layer.id ? 'is-current' : ''}
        onClick={() => inDialog ? dispatch({ type: 'LAYER', layer: layer.id }) : openLayer(layer.id)}>
        {layer.label}
      </button>)}
    </div>
  }

  function contextContent() {
    switch (state.layer) {
      case 'WORD': return <>
        <span className="ink-eyebrow">词 · 本句阅读资料</span>
        <p className="ink-training__context-word ink-serif">{selectedCharacter}</p>
        {note ? <><p className="ink-training__definition">{note.meaning}</p><p>{note.clue}</p></>
          : <p>本原型未提供该字释义。你仍可以查看它所在的句、段和篇章信息。</p>}
        <p className="ink-training__context-note">仅“假、利、绝”登记了释义示例，来自现有待审核材料，不代表正式教研审定。</p>
      </>
      case 'SENTENCE': return <>
        <span className="ink-eyebrow">句 · 当前字所在句</span>
        <p className="ink-training__context-original ink-serif">{trainingSentenceAt(state.selection ?? 0)}</p>
        <p>先把这个字放回句子，再观察它前后连接的对象与动作。分号保留在同一句内。</p>
      </>
      case 'PARAGRAPH': return <>
        <span className="ink-eyebrow">段 · 原文所在完整段落</span>
        <p className="ink-training__context-original ink-serif">{TRAINING_PARAGRAPH}</p>
        <p>这里补充原文中的这一段，不是整篇《劝学》的全文。</p>
      </>
      case 'WORK': return <>
        <span className="ink-eyebrow">篇 · 篇章导读</span>
        <h3>《荀子·劝学篇》</h3>
        <p>这一段以登高、顺风、车马和舟楫等为例，谈借助外物与条件。本页展示其中一段的连续片段，不是整篇全文或完整翻译。</p>
        <p>你可以对照段落的前后例子，思考它们如何共同说明一个观点。</p>
      </>
      case 'ERA': return <>
        <span className="ink-eyebrow">时代 · 材料登记</span>
        <h3>荀子 · 战国</h3>
        <p>体裁：论说文。这里的作者与时代沿用现有材料登记，仅提供阅读背景，不补写未经核对的历史细节。</p>
      </>
    }
  }

  return <section className="ink-training" aria-label="专注训练原型">
    <header className="ink-training__topbar">
      <button type="button" className="ink-button ink-button--quiet" disabled={isProcessing} onClick={requestExit}>
        <span aria-hidden="true">←</span> 退出训练
      </button>
      <p>原文理解 <span aria-hidden="true">/</span> 交互演示</p>
      <span className="ink-training__demo-label">独立原型</span>
    </header>

    <div className="ink-training__introduction">
      <p className="ink-eyebrow">从原文里，找到判断的依据</p>
      <h1 ref={heading} tabIndex={-1}>借外物，看语境。</h1>
      <p>先读一段，再说清自己的理解。这里不会判题、评分或改变你的学习记录。</p>
    </div>

    <div className="ink-training__workbench">
      <article className="ink-training__reading" aria-labelledby="ink-training-work-title">
        <header className="ink-training__reading-header">
          <div><p className="ink-eyebrow">阅读材料 · 连续片段</p><h2 id="ink-training-work-title" className="ink-serif">劝学</h2></div>
          <span>荀子 · 战国</span>
        </header>
        <p className="ink-training__reading-instruction" id="ink-training-reading-help">点按字词，逐层展开语境。释义示例仅覆盖“假、利、绝”三字；键盘用左右键移动，回车展开。</p>
        <div className="ink-training__original ink-serif" aria-label="劝学原文连续片段" aria-describedby="ink-training-reading-help">
          {trainingReadingUnits().map(({ character, position, punctuation }) =>
            <span key={position} className="ink-training__reading-unit">
              <button type="button" ref={element => { readerButtons.current[position] = element }}
                className={['ink-training__word', TRAINING_NOTES[character] ? 'has-note' : '', state.selection === position ? 'is-selected' : ''].join(' ')}
                aria-label={`查看“${character}”的语境，第 ${position + 1} 字`}
                aria-pressed={state.selection === position}
                tabIndex={state.readerFocus === position ? 0 : -1}
                onFocus={() => dispatch({ type: 'FOCUS', position })}
                onKeyDown={event => moveReaderFocus(event, position)}
                onClick={() => dispatch({ type: 'CONTEXT', selection: position })}>{character}</button>
              {punctuation && <span className="ink-training__punctuation">{punctuation}</span>}
            </span>)}
        </div>
        <div className="ink-training__context-tools">
          <div><span className="ink-eyebrow">语境标尺</span><p>从一个字，读到它所在的时代。</p></div>
          {layerButtons()}
        </div>
        <p className="ink-training__reading-source">材料：现有《劝学》阅读资料 · 简体教学标点。此处为连续片段，不是全文；释义是原型示例。</p>
      </article>

      <form className="ink-training__task" onSubmit={submit} aria-labelledby="ink-training-task-title" aria-busy={isProcessing}>
        <p className="ink-eyebrow">你的判断</p>
        <h2 id="ink-training-task-title">“善假于物”的“假”，<br />你会怎样理解？</h2>
        <fieldset className="ink-training__choices" disabled={!isEditing}>
          <legend>选择一个解释</legend>
          {TRAINING_CHOICES.map((choice, index) => <label key={choice} className={state.draft.answer === choice ? 'is-selected' : ''}>
            <input ref={index === 0 ? firstChoice : undefined} type="radio" name="ink-training-answer" value={choice}
              checked={state.draft.answer === choice} onChange={() => dispatch({ type: 'ANSWER', answer: choice })}
              aria-invalid={Boolean(state.error && !state.draft.answer)} aria-describedby={state.error ? 'ink-training-error' : undefined} />
            <span aria-hidden="true" className="ink-training__choice-letter">{String.fromCharCode(65 + index)}</span>
            <span>{choice}</span>
          </label>)}
        </fieldset>
        <label htmlFor="ink-training-reason" className="ink-training__reason-label">你从哪里看出来？<span>用自己的话说一句</span></label>
        <textarea id="ink-training-reason" ref={reasonField} rows={4} value={state.draft.reason}
          disabled={!isEditing} maxLength={600} placeholder="可以从原文中找到一个词或一组例子，写下你的理由。"
          onChange={event => dispatch({ type: 'REASON', reason: event.target.value })}
          aria-invalid={Boolean(state.error && state.draft.answer && !state.draft.reason.trim())}
          aria-describedby={state.error ? 'ink-training-reason-help ink-training-error' : 'ink-training-reason-help'} />
        <p id="ink-training-reason-help" className="ink-training__reason-help">只保存在本页内存，不发送服务器。<span>{Array.from(state.draft.reason).length}/300 字</span></p>
        {state.error && <p className="ink-training__error" id="ink-training-error" role="alert">{state.error}</p>}
        <button className="ink-button ink-training__submit" type="submit" disabled={!isEditing}>
          {isProcessing ? '正在演示反馈…' : state.phase === 'feedback' ? '已展示交互反馈' : '提交演示'}
        </button>
        <p className="ink-training__submission-state" role="status" aria-live="polite">
          {isProcessing ? '仅模拟约半秒的处理状态，没有真实模型或判题请求。' : '本页为交互演示；提交不产生分数、积分或能力结论。'}
        </p>
        {state.phase === 'feedback' && state.submitted && <section className="ink-training__feedback" aria-labelledby="ink-training-feedback-title">
          <p className="ink-eyebrow">交互反馈演示</p>
          <h3 id="ink-training-feedback-title" tabIndex={-1} ref={feedbackHeading}>你的表达已在本页展开。</h3>
          <dl><div><dt>你选择的解释</dt><dd>{state.submitted.answer}</dd></div><div><dt>你写下的理由</dt><dd>{state.submitted.reason}</dd></div></dl>
          <p>这不代表判题结果。原型没有检查理由是否成立，也没有生成正式能力评价。</p>
          <button type="button" className="ink-button ink-button--secondary" onClick={() => dispatch({ type: 'EDIT' })}>返回修改，保留原稿</button>
        </section>}
      </form>
    </div>

    <footer className="ink-training__footer">这是独立交互原型。刷新或退出会清除本页草稿，不影响真实账号、课程或学习记录。</footer>

    <StudioDialog open={Boolean(state.overlay)} onClose={() => dispatch({ type: 'CLOSE' })}
      variant={isContext ? 'context' : 'dialog'}
      title={isContext ? `“${selectedCharacter}”的五层语境` : '退出并清除本页草稿？'}
      description={isContext ? '阅读资料示例，不是自动作答或完整翻译。' : '选项和理由只保存在这个原型页面。退出会清除，不能从真实学习记录恢复。'}
      footer={isExit ? <>
        <button type="button" className="ink-button" onClick={() => dispatch({ type: 'CLOSE' })}>留在训练，保留草稿</button>
        <button type="button" className="ink-button ink-button--secondary" onClick={() => {
          busy.current = false; dispatch({ type: 'DISCARD' }); onExit()
        }}>清除草稿并退出</button>
      </> : <button type="button" className="ink-button ink-button--secondary" onClick={() => dispatch({ type: 'CLOSE' })}>收起语境，继续阅读</button>}>
      {isContext ? <div className="ink-training__context">{layerButtons(true)}<div key={state.layer} className="ink-training__context-content">{contextContent()}</div></div>
        : <p className="ink-training__exit-note">想继续推敲？选择“留在训练”，选项与理由都会保留。</p>}
    </StudioDialog>
  </section>
}
