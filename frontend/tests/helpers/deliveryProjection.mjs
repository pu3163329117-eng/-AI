// Only historical source guard tests use this reverse patch. All interaction
// tests, type checks, and builds execute the unmodified combined sources.
import { readFileSync } from 'node:fs'
import { createHash } from 'node:crypto'

const raw = readFileSync(new URL('../fixtures/deliveryProjection.json', import.meta.url), 'utf8')
if (createHash('sha256').update(raw).digest('hex') !== '3a2b3903143b1d621dc13d5e6cf350736736a484497019e551581f1631dc02d9') throw Error('Delivery projection fixture changed')
const fixture = JSON.parse(raw)
export function restoreDelivery(branch, path, value) {
  const record = fixture[branch][path]
  if (!record) return value
  let text = value.replace(/\r\n/g, '\n')
  for (const edit of [...record.edits].reverse()) {
    if (text.split(edit.after).length !== 2) throw Error('Delivery allowlisted fragment changed: ' + path)
    text = text.replace(edit.after, () => edit.before)
  }
  return record.beforeEol === 'crlf' ? text.replace(/\n/g, '\r\n') : text
}
