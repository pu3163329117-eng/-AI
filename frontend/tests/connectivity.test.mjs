import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { importSource } from './import-source.mjs'
const { connectionTransition, observeConnectivity } = await importSource('connectivity.ts')

test('a browser online hint only shows recovery after an observed disconnection', () => {
  assert.equal(connectionTransition('online', true), 'online')
  assert.equal(connectionTransition('online', false), 'offline')
  assert.equal(connectionTransition('offline', false), 'offline')
  assert.equal(connectionTransition('offline', true), 'reconnected')
  assert.equal(connectionTransition('reconnected', true), 'reconnected')
  assert.equal(connectionTransition('reconnected', false), 'offline')
})

test('subscription reconciles a network change between render and effect without any fetch', () => {
  const target = new EventTarget(), seen = []
  const stop = observeConnectivity(target, () => false, value => seen.push(value))
  assert.deepEqual(seen, [false])
  stop()
})

test('focus and pageshow refresh browser hints without replacing caller drafts or retrying writes', () => {
  const target = new EventTarget(), seen = []
  let online = true
  const stop = observeConnectivity(target, () => online, value => seen.push(value))
  online = false; target.dispatchEvent(new Event('offline'))
  online = true; target.dispatchEvent(new Event('pageshow'))
  online = false; target.dispatchEvent(new Event('focus'))
  assert.deepEqual(seen, [true, false, true, false])
  stop()
  target.dispatchEvent(new Event('online')); target.dispatchEvent(new Event('offline'))
  target.dispatchEvent(new Event('focus')); target.dispatchEvent(new Event('pageshow'))
  assert.equal(seen.length, 4)
})

test('each strict-mode subscription cleans up its listeners before remount', () => {
  const target = new EventTarget(), seen = []
  const first = observeConnectivity(target, () => true, value => seen.push(value))
  first()
  const second = observeConnectivity(target, () => false, value => seen.push(value))
  target.dispatchEvent(new Event('offline'))
  assert.deepEqual(seen, [true, false, false])
  second()
})

test('one global notice covers login, tour, loading and learning without duplicate mounts', async () => {
  const main = await readFile(new URL('../src/main.tsx', import.meta.url), 'utf8')
  const app = await readFile(new URL('../src/App.tsx', import.meta.url), 'utf8')
  const component = await readFile(new URL('../src/components/ConnectionStatus.tsx', import.meta.url), 'utf8')
  assert.match(main, /<ConnectionStatus\s*\/>\s*<App\s*\/>/)
  assert.doesNotMatch(app, /<ConnectionStatus/)
  assert.match(component, /不代表提交已经保存或学习服务已恢复/)
  assert.match(component, /没有自动重发任何操作/)
  assert.doesNotMatch(component, /fetch\(|localStorage|sessionStorage|setInterval/)
})
