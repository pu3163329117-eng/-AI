// Preserve the earlier source checksums while allowing only these exact display strings.
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'

const raw = readFileSync(new URL('../fixtures/studentCopy20261206.json', import.meta.url), 'utf8')
if (createHash('sha256').update(raw).digest('hex') !== '83561d6893b7c8636c9f368f703b3c942d8321fa3e6b27204f60ba737c24b798') throw Error('Student copy fixture changed')
const edits = JSON.parse(raw)

export function restoreStudentCopy(path, source) {
  for (const [before, after] of Object.entries(edits[path] ?? {})) {
    if (source.split(after).length !== 2) throw Error('Student copy differs from the reviewed wording: ' + path)
    source = source.replace(after, () => before)
  }
  return source
}
