import './studyHome.css'

/** An isolated interaction sample, not a learner record or a live lesson queue. */
export function StudyHome({ onStart, onGuide }: { onStart: () => void; onGuide: () => void }) {
  return <main className="ink-home" aria-labelledby="ink-home-title">
    <header className="ink-home-welcome">
      <p className="ink-eyebrow">今日书房</p>
      <h1 id="ink-home-title">今天，从读懂一句开始。</h1>
      <p>不急着看答案，先让上下文说话。</p>
    </header>

    <article className="ink-home-reading" aria-labelledby="ink-home-reading-title">
      <div className="ink-home-current">
        <div className="ink-home-reading-label"><p className="ink-eyebrow">本次阅读</p><span>交互示例</span></div>
        <h2 id="ink-home-reading-title">假：从施受关系辨析借用</h2>
        <p className="ink-home-source">《劝学》 · 荀子 · 连续节选</p>
        <blockquote className="ink-home-passage ink-serif">君子生非异也，<br className="ink-home-quote-break" />善<mark>假</mark>于物也。</blockquote>
        <p className="ink-home-prompt">这里的“假”，为什么不是“假装”？<br />带着这个小问题，回到原文找线索。</p>
        <div className="ink-home-actions">
          <button type="button" className="ink-button" onClick={onStart}>开始阅读<svg width="20" height="20" viewBox="0 0 20 20" fill="none" aria-hidden="true"><path d="M4 10h12m-5-5 5 5-5 5" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" /></svg></button>
          <button type="button" className="ink-button ink-button--secondary" onClick={onGuide}>看看怎么读</button>
        </div>
        <p className="ink-home-demo-note">本页只演示《劝学》这一阅读样本，不连接账号、不保存学习记录。</p>
      </div>

      <section className="ink-home-context" aria-labelledby="ink-home-context-title">
        <div className="ink-home-context-heading"><p className="ink-eyebrow">线索不止在一个字里</p><h3 id="ink-home-context-title">由近及远，读出语境。</h3></div>
        <ol aria-label="词、句、段、篇、时代五层语境">
          <li><span className="ink-home-layer">词</span><div><strong>先看“假”</strong><span>带着疑问，不急着下结论。</span></div></li>
          <li><span className="ink-home-layer">句</span><div><strong>看它和谁在一起</strong><span>“善假于物也”，谁借助什么？</span></div></li>
          <li><span className="ink-home-layer">段</span><div><strong>回看前后的论证</strong><span>把分散的线索接起来。</span></div></li>
          <li><span className="ink-home-layer">篇</span><div><strong>读懂文章在谈什么</strong><span>这段话怎样谈学习？</span></div></li>
          <li><span className="ink-home-layer">时代</span><div><strong>再补一层背景</strong><span>荀子 · 战国；背景不是答案。</span></div></li>
        </ol>
      </section>
    </article>

    <section className="ink-home-method" aria-labelledby="ink-home-method-title">
      <header><p className="ink-eyebrow">一段阅读，三个小步</p><h2 id="ink-home-method-title">把“我觉得”，变成“我有依据”。</h2></header>
      <ol>
        <li><span className="ink-home-method-index" aria-hidden="true">01</span><div><h3>先读，再试着判断</h3><p>看见不确定的字，也可以先把问题留下来。</p></div></li>
        <li><span className="ink-home-method-index" aria-hidden="true">02</span><div><h3>在原文里找依据</h3><p>点看字句，把支持判断的线索说清楚。</p></div></li>
        <li><span className="ink-home-method-index" aria-hidden="true">03</span><div><h3>换个语境，再想一想</h3><p>看看刚才的理解，换一句话是否还成立。</p></div></li>
      </ol>
      <p className="ink-home-method-note">这是阅读方法与交互的样稿，不是能力测评，也不生成正式等级。</p>
    </section>
  </main>
}
