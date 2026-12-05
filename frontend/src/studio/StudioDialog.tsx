import { useEffect, useId, useRef, useState, type ReactNode } from 'react'

type DialogProps = {
  open: boolean
  onClose: () => void
  title: string
  description?: string
  children: ReactNode
  footer?: ReactNode
  variant?: 'dialog' | 'sheet' | 'context'
}

/** Native top-layer modality stays active until the visual exit completes. */
export function StudioDialog({ open, onClose, title, description, children, footer, variant = 'dialog' }: DialogProps) {
  const node = useRef<HTMLDialogElement>(null)
  const trigger = useRef<HTMLElement | null>(null)
  const callback = useRef(onClose)
  callback.current = onClose
  const [phase, setPhase] = useState<'closed' | 'open' | 'closing'>('closed')
  const titleId = useId(), descriptionId = useId()

  const restore = () => {
    const target = trigger.current
    trigger.current = null
    if (target?.isConnected) target.focus({ preventScroll: true })
  }
  useEffect(() => {
    const dialog = node.current
    if (!dialog) return
    if (open) {
      if (!dialog.open) {
        trigger.current = document.activeElement instanceof HTMLElement ? document.activeElement : null
        dialog.showModal()
      }
      setPhase('open')
      return
    }
    if (!dialog.open) return
    setPhase('closing')
    const finish = () => { dialog.close(); setPhase('closed'); restore() }
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) { finish(); return }
    const timer = window.setTimeout(finish, 180)
    return () => window.clearTimeout(timer)
  }, [open])
  useEffect(() => () => {
    if (node.current?.open) node.current.close()
    restore()
  }, [])

  return <dialog ref={node} className={`studio-dialog studio-dialog--${variant}`} data-phase={phase}
    aria-labelledby={titleId} aria-describedby={description ? descriptionId : undefined}
    onCancel={event => { event.preventDefault(); callback.current() }}
    onKeyDown={event => {
      if (phase === 'closing') { event.preventDefault(); return }
      if (event.key !== 'Tab' || !node.current) return
      const controls = Array.from(node.current.querySelectorAll<HTMLElement>('button:not(:disabled), a[href], input:not(:disabled), textarea:not(:disabled), select:not(:disabled), [tabindex]:not([tabindex="-1"])'))
        .filter(element => element.getClientRects().length > 0)
      const first = controls[0], last = controls[controls.length - 1]
      if (!first) { event.preventDefault(); return }
      if (event.shiftKey && (document.activeElement === first || !controls.includes(document.activeElement as HTMLElement))) { event.preventDefault(); last.focus() }
      else if (!event.shiftKey && (document.activeElement === last || !controls.includes(document.activeElement as HTMLElement))) { event.preventDefault(); first.focus() }
    }}
    onClose={() => { if (node.current?.open) return; callback.current() }}>
    <div className="studio-dialog-heading">
      <div><p className="ink-eyebrow">文言 · 推理</p><h2 id={titleId}>{title}</h2></div>
      <button type="button" className="studio-dialog-close" aria-label={`关闭${title}`} onClick={() => callback.current()} autoFocus>
        <svg width="20" height="20" viewBox="0 0 20 20" aria-hidden="true"><path d="m5 5 10 10M15 5 5 15" fill="none" stroke="currentColor" strokeWidth="1.5" /></svg>
      </button>
    </div>
    {description && <p className="studio-dialog-description" id={descriptionId}>{description}</p>}
    <div className="studio-dialog-body">{children}</div>
    {footer && <div className="studio-dialog-footer">{footer}</div>}
  </dialog>
}
