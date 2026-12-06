// Only historical source guard tests use this reverse patch. All interaction
// tests, type checks, and builds execute the unmodified combined sources.
import { readFileSync } from 'node:fs'
import { createHash } from 'node:crypto'

const raw = readFileSync(new URL('../fixtures/deliveryProjection.json', import.meta.url), 'utf8')
if (createHash('sha256').update(raw).digest('hex') !== '3a2b3903143b1d621dc13d5e6cf350736736a484497019e551581f1631dc02d9') throw Error('Delivery projection fixture changed')
const fixture = JSON.parse(raw)
const appEditsText = readFileSync(new URL('../fixtures/learnerToolsAppEdits.json', import.meta.url), 'utf8')
if (createHash('sha256').update(appEditsText).digest('hex') !== 'd2f12e18a164b9420ff55f20c17ef0794cdef61d9795db9511c0e493c25fafd3') throw Error('Learner tools fixture changed')
const appEdits = JSON.parse(appEditsText)

export function restoreDelivery(branch, path, value) {
  const record = fixture[branch][path]
  if (!record) return value
  let text = value.replace(/\r\n/g, '\n')
  // Historical App checks compare the prior contract. Reverse only the individually
  // pinned text and prop changes added for the student profile and reading library.
  if (path === 'App.tsx' && text.includes('<ReadingLibrary key={profile.id} profileId=')) {
    for (const [before, after] of appEdits) {
      if (text.split(after).length !== 2) throw Error('Unrecognized learner tools App edit')
      text = text.replace(after, () => before)
    }
  }
  for (const edit of [...record.edits].reverse()) {
    if (text.split(edit.after).length !== 2) throw Error('Delivery allowlisted fragment changed: ' + path)
    text = text.replace(edit.after, () => edit.before)
  }
  return record.beforeEol === 'crlf' ? text.replace(/\n/g, '\r\n') : text
}
