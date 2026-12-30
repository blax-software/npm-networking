// Connection-loss behaviour of the WS client, against a scripted fake socket.
import assert from 'node:assert/strict'
import { test } from 'vitest'
import { FakeWS, client, sleep, useFakeServer, within } from './fake-socket'

useFakeServer()

// ── Tests ───────────────────────────────────────────────────────────────────

test('baseline: a send resolves on a healthy connection', async () => {
  const ws = client()
  ws.setAppReady()
  const r = await within(ws.send('dash.index'))
  assert.deepEqual(r, { ok: true, via: 0 })
})

test('a send waiting on the app\'s first connect survives that attempt failing (setAppReady first)', async () => {
  // The app bootstraps the socket; pages send while it is still connecting.
  FakeWS.plan = ['fail', 'accept']
  const ws = client()
  ws.setAppReady()
  ws.connect().catch(() => {})
  const r = await within(ws.send('dash.index'))
  assert.deepEqual(r, { ok: true, via: 1 }, 'the send must not hang on the dropped connection promise')
  assert.equal(ws.is_setup.value, true)
})

test('a send after a failed connect that landed on the reconnect throttle still completes (connect before setAppReady)', async () => {
  FakeWS.plan = ['fail', 'accept']
  const ws = client()
  await within(ws.connect().catch(() => {})) // fails fast; no auto-reconnect yet (app not ready)
  ws.setAppReady()
  const r = await within(ws.send('dash.index'))
  assert.deepEqual(r, { ok: true, via: 1 }, 'a throttled connect must be retried, not dropped')
})

test('unchanged: a send that itself opens the connection rejects when that attempt fails', async () => {
  FakeWS.plan = ['fail', 'accept']
  const ws = client()
  ws.setAppReady()
  const r = await within(ws.send('dash.index').then(() => 'RESOLVED', (e: any) => e?.message))
  assert.equal(r, 'WebSocket error')
})

test('a forced reconnect is not undone by the old socket\'s late close event', async () => {
  const ws = client()
  ws.setAppReady()
  await within(ws.send('dash.index'))
  ws.last_reconnect_try = 0
  await within(ws.connect(true))
  await sleep(30) // the old socket's close event fires meanwhile
  assert.equal(ws.socket as any, FakeWS.sockets[1], 'the live socket must survive the stale close')
  const r = await within(ws.send('dash.index'))
  assert.deepEqual(r, { ok: true, via: 1 })
})

test('destroy() stays destroyed: the closing socket does not trigger an auto-reconnect', async () => {
  const ws = client()
  ws.setAppReady()
  await within(ws.send('dash.index'))
  ws.destroy()
  await sleep(80)
  assert.equal(FakeWS.sockets.length, 1, 'no new socket after destroy()')
})

test('a subscribe lost with its socket is retried on the next connection', async () => {
  FakeWS.plan = ['accept', 'accept']
  FakeWS.answer = { 'websocket.subscribe': 1 } // only socket #1 answers subscribes
  const ws = client()
  ws.setAppReady()
  const p = ws.send('dash.index')
  await sleep(30) // subscribe sent on socket #0, unanswered
  FakeWS.sockets[0].drop()
  const r = await within(p)
  assert.deepEqual(r, { ok: true, via: 1 })
})

test('rejectOnDisconnect: a send in flight on a dropped socket rejects with connection_lost', async () => {
  FakeWS.answer = { 'slow.call': false }
  const ws = client({ rejectOnDisconnect: true })
  ws.setAppReady()
  await within(ws.send('dash.index'))
  const p = ws.send('slow.call')
  await sleep(20)
  FakeWS.sockets[0].drop()
  const r = await within(p.then(() => 'RESOLVED', (e: any) => e))
  assert.equal(r?.code, 'connection_lost')
  assert.ok(typeof r?.message === 'string' && r.message.length > 0)
})

test('default (no rejectOnDisconnect): an in-flight send stays pending, behaviour unchanged', async () => {
  FakeWS.answer = { 'slow.call': false }
  const ws = client()
  ws.setAppReady()
  await within(ws.send('dash.index'))
  const p = ws.send('slow.call')
  await sleep(20)
  FakeWS.sockets[0].drop()
  assert.equal(await within(p, 150), 'PENDING')
})

test('sends queued while disconnected are delivered after the reconnect', async () => {
  const ws = client()
  ws.setAppReady()
  await within(ws.send('dash.index'))
  FakeWS.sockets[0].drop()
  const r = await within(ws.send('after.drop'))
  assert.deepEqual(r, { ok: true, via: 1 })
})

test('destroy() cancels an auto-reconnect that a drop had already scheduled', async () => {
  const ws = client()
  ws.setAppReady()
  await within(ws.send('dash.index'))
  FakeWS.sockets[0].drop() // schedules the auto-reconnect (reconnectDelay 20 ms)
  ws.destroy()
  await sleep(80)
  assert.equal(FakeWS.sockets.length, 1, 'no reconnect after destroy()')
})

test('sendTimeout: an unanswered send rejects with code timeout; answered sends are unaffected', async () => {
  FakeWS.answer = { 'slow.call': false }
  const ws = client({ sendTimeout: 50 })
  ws.setAppReady()
  assert.deepEqual(await within(ws.send('dash.index')), { ok: true, via: 0 })
  const r = await within(ws.send('slow.call').then(() => 'RESOLVED', (e: any) => e))
  assert.equal(r?.code, 'timeout')
  assert.ok(typeof r?.message === 'string' && r.message.length > 0)
  assert.deepEqual(await within(ws.send('dash.index')), { ok: true, via: 0 })
})

test('sendTimeout: a per-call timeout works without a client default, and timeout 0 opts out', async () => {
  FakeWS.answer = { 'slow.call': false }
  const plain = client()
  plain.setAppReady()
  const r = await within(plain.send('slow.call', {}, null, { timeout: 30 }).then(() => 'RESOLVED', (e: any) => e))
  assert.equal(r?.code, 'timeout')

  const bounded = client({ sendTimeout: 30 })
  bounded.setAppReady()
  assert.equal(await within(bounded.send('slow.call', {}, null, { timeout: 0 }), 150), 'PENDING')
})

test('sendTimeout: a send that timed out before it was written never goes out after the reconnect', async () => {
  const ws = client({ sendTimeout: 10 })
  ws.setAppReady()
  // The first connect alone can take over 10 ms on a busy machine.
  await within(ws.send('dash.index', {}, null, { timeout: 500 }))
  FakeWS.sockets[0].drop()
  const r = await within(ws.send('late.call').then(() => 'RESOLVED', (e: any) => e))
  assert.equal(r?.code, 'timeout')
  await sleep(150)
  assert.ok(FakeWS.sockets.length >= 2, 'the client reconnected')
  const written = FakeWS.sockets.flatMap((s) => s.sent).some((m) => String(m.event).startsWith('late.call'))
  assert.equal(written, false, 'the timed-out send was not written late')
})

test('progress: the 4th argument still takes a callback, or { progress }', async () => {
  FakeWS.progress = { 'stream.call': { step: 1 } }
  const ws = client()
  ws.setAppReady()
  const seen: any[] = []
  await within(ws.send('stream.call', {}, null, (d) => seen.push(['fn', d])))
  await within(ws.send('stream.call', {}, null, { progress: (d) => seen.push(['opt', d]), timeout: 500 }))
  assert.deepEqual(seen, [['fn', { step: 1 }], ['opt', { step: 1 }]])
})

test('a frame that is not JSON is dropped and the connection keeps working', async () => {
  const ws = client()
  ws.setAppReady()
  await within(ws.send('dash.index'))
  const warn = console.warn
  const warned: string[] = []
  console.warn = (...a) => warned.push(a.join(' '))
  try {
    // Thrown from the message listener, this used to surface as an uncaught error.
    ws.socket!.dispatchEvent(new MessageEvent('message', { data: '{"event" "cut off' }))
    ws.socket!.dispatchEvent(new MessageEvent('message', { data: 'null' }))
  } finally {
    console.warn = warn
  }
  assert.equal(warned.length, 2)
  assert.deepEqual(await within(ws.send('dash.index')), { ok: true, via: 0 })
})

// ── Translations ────────────────────────────────────────────────────────────

const toastsWith = async (translate: (key: string) => string | null) => {
  const texts: string[] = []
  const ws = client({ showConnectionNotifications: true, notify: (n: any) => texts.push(n.text), translate })
  ws.setAppReady()
  await within(ws.send('dash.index'))
  FakeWS.sockets.at(-1)!.drop()
  await sleep(120) // lost → reconnect after reconnectDelay → restored
  return texts
}

test('translate: a translator that echoes the key counts as missing, so the English fallback shows', async () => {
  assert.deepEqual(await toastsWith((key) => key), ['Connection lost. Reconnecting…', 'Connection restored'])
})

test('translate: a real translation is used; null falls back', async () => {
  assert.deepEqual(await toastsWith((key) => `T(${key})`), ['T(websocket.connectionlost)', 'T(websocket.connectionrestored)'])
  assert.deepEqual(await toastsWith(() => null), ['Connection lost. Reconnecting…', 'Connection restored'])
})

test('i18n: the registered module ships every key the client asks for, in every locale', async () => {
  const { readFileSync } = await import('node:fs')
  const manifest = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
  const { default: messages } = await import(new URL('../' + manifest['blax-i18n'], import.meta.url).href)
  const src = readFileSync(new URL('../src/ws.ts', import.meta.url), 'utf8')
  const asked = [...src.matchAll(/_t\('websocket\.(\w+)'/g)].map((m) => m[1]).sort()
  assert.ok(asked.length >= 4)
  for (const [locale, tree] of Object.entries<any>(messages)) {
    assert.deepEqual(Object.keys(tree.websocket).sort(), asked, `${locale} covers every key`)
  }
  assert.ok(Object.keys(messages).includes('en'))
})
