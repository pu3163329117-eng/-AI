// Historical source checks must still see any change outside the reviewed UX edits.
import { createHash } from 'node:crypto'
import { restoreDelivery } from './deliveryProjection.mjs'
import { readFileSync } from 'node:fs'

const raw = readFileSync(new URL('../fixtures/uxLearning.edits.json', import.meta.url), 'utf8')
if (createHash('sha256').update(raw).digest('hex') !== 'aed811d23a62874e3040b554efef38a4bae9bc55a264fe6d6428a65e2a637cbe') {
  throw new Error('UX learning delta changed')
}
const edits = JSON.parse(raw)
const firstReadingRaw = readFileSync(new URL('../fixtures/firstReading.edits.json', import.meta.url), 'utf8')
if (createHash('sha256').update(firstReadingRaw).digest('hex') !== 'd2fcdc1de44c302602684213958879c1f4c0d73b9ff120674e8552a4906e0b3a') {
  throw new Error('First reading delta changed')
}
const firstReadingEdits = JSON.parse(firstReadingRaw)
const dashboardRaw = readFileSync(new URL('../fixtures/profileDashboard.edits.json', import.meta.url), 'utf8')
if (createHash('sha256').update(dashboardRaw).digest('hex') !== 'f2d35d95e3999e0f2c84b2061d9f150853d35a66300cef9ceca2e97cdfdfdcea') {
  throw new Error('Profile dashboard delta changed')
}
const dashboardEdits = JSON.parse(dashboardRaw)
const deliveryRaw = readFileSync(new URL('../fixtures/delivery20261205.edits.json', import.meta.url), 'utf8')
if (createHash('sha256').update(deliveryRaw).digest('hex') !== '09a1dc7043335ff49fd291bc333adf0170a9f82e7893d82a9e2ec7280b230fbd') {
  throw new Error('Reading library and report delta changed')
}
const deliveryEdits = JSON.parse(deliveryRaw)
import { restoreStudentCopy } from './studentCopyBaseline.mjs'

export function restoreBeforeFirstReading(path, source) {
  if (path === 'components/ReadingHomePage.tsx') source = restoreStudentCopy(path, source)
  source = restoreDelivery('local', path, source)
  for (const { after, before } of [...(firstReadingEdits[path] ?? []), ...(dashboardEdits[path] ?? []), ...(deliveryEdits[path] ?? [])].reverse()) {
    if (source.split(after).length !== 2) throw new Error('First reading allowlisted fragment changed: ' + path)
    source = source.replace(after, () => before)
  }
  return source
}
export function restoreBeforeUxLearning(path, source) {
  source = restoreBeforeFirstReading(path, source)
  for (const { after, before } of [...(edits[path] ?? [])].reverse()) {
    if (source.split(after).length !== 2) throw new Error('UX learning allowlisted fragment changed: ' + path)
    source = source.replace(after, () => before)
  }
  return source
}
