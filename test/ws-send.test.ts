// Requests and answers: what goes out, in which order, and who gets which reply.
import { describe, expect, it, vi } from 'vitest'
import { FakeWS, client, connected, reason, sleep, useFakeServer, within } from './fake-socket'

useFakeServer()

describe('requests and answers', () => {
  it('answers find their request, whatever order they arrive in', async () => {
    FakeWS.answer = { 'user.show': false }
    const ws = await connected()
    const first = ws.send('user.show', { id: 1 })
    const second = ws.send('user.show', { id: 2 })
    await sleep(1)
    const [a, b] = FakeWS.sockets[0].sent.filter((m) => m.event.startsWith('user.show'))
    expect([a.data, b.data]).toEqual([{ id: 1 }, { id: 2 }])
    FakeWS.sockets[0].push({ event: b.event + ':response', data: 'two', channel: 'websocket' })
    FakeWS.sockets[0].push({ event: a.event + ':response', data: 'one', channel: 'websocket' })
    expect(await within(Promise.all([first, second]))).toEqual(['one', 'two'])
  })

  it('sends an empty object on the default channel unless told otherwise', async () => {
    const ws = await connected({ defaultChannel: 'lobby' })
    await within(ws.send('dash.index'))
    await within(ws.send('dash.index', { a: 1 }, 'room.7'))
    const sent = FakeWS.sockets[0].sent.filter((m) => m.event.startsWith('dash.index'))
    expect(sent.map((m) => [m.data, m.channel])).toEqual([[{}, 'lobby'], [{ a: 1 }, 'room.7']])
    expect(FakeWS.sockets[0].subscribed).toEqual(['lobby', 'room.7'])
  })

  it('a stringified payload arrives parsed, plain text stays text', async () => {
    const ws = await connected()
    const got: any[] = []
    ws.listen('note', null, (d) => got.push(d))
    FakeWS.sockets[0].push({ event: 'note', data: '{"a":1}', channel: 'websocket' })
    FakeWS.sockets[0].push({ event: 'note', data: 'just text', channel: 'websocket' })
    FakeWS.sockets[0].push({ event: 'note', channel: 'websocket' })
    expect(got).toEqual([{ a: 1 }, 'just text', undefined])
  })

  it('a binary frame is dropped', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const ws = await connected()
    FakeWS.sockets[0].raw(new ArrayBuffer(4))
    expect(warn).toHaveBeenCalledOnce()
    expect(await within(ws.send('dash.index'))).toEqual({ ok: true, via: 0 })
  })

  it('an error from the server rejects with its data, not with an Error', async () => {
    FakeWS.errors = { 'user.save': [{ message: 'Name is required', errors: { name: ['required'] } }] }
    const ws = await connected()
    expect(await reason(ws.send('user.save'))).toEqual({ message: 'Name is required', errors: { name: ['required'] } })
    expect(await within(ws.send('user.save'))).toEqual({ ok: true, via: 0 })
  })

  it('a :timeout frame from the server rejects the request', async () => {
    FakeWS.answer = { 'slow.call': false }
    const ws = await connected()
    const answer = reason(ws.send('slow.call'))
    await sleep(0)
    const { event } = FakeWS.sockets[0].sent.at(-1)!
    FakeWS.sockets[0].push({ event: event + ':timeout', data: { message: 'Took too long' }, channel: 'websocket' })
    expect(await answer).toEqual({ message: 'Took too long' })
  })

  it('progress frames reach only their own request, in order, and stop with the answer', async () => {
    FakeWS.answer = { generate: false }
    const ws = await connected()
    const seen: any[] = []
    const a = ws.send('generate', {}, null, (p) => seen.push(['a', p]))
    const b = ws.send('generate', {}, null, { progress: (p) => seen.push(['b', p]) })
    const silent = ws.send('generate')
    await sleep(1)
    const socket = FakeWS.sockets[0]
    const [ea, eb, es] = socket.sent.filter((m) => m.event.startsWith('generate')).map((m) => m.event)
    socket.push({ event: ea + ':progress', data: 1 })
    socket.push({ event: eb + ':progress', data: 1 })
    socket.push({ event: es + ':progress', data: 1 })
    socket.push({ event: ea + ':progress', data: 2 })
    for (const e of [ea, eb, es]) socket.push({ event: e + ':response', data: 'done' })
    socket.push({ event: ea + ':progress', data: 3 })
    expect(await within(Promise.all([a, b, silent]))).toEqual(['done', 'done', 'done'])
    expect(seen).toEqual([['a', 1], ['b', 1], ['a', 2]])
  })

  it('works where performance.now does not exist', async () => {
    const ws = await connected()
    vi.stubGlobal('performance', undefined)
    expect(await within(ws.send('dash.index'))).toEqual({ ok: true, via: 0 })
  })
})

describe('app readiness', () => {
  it('holds app events until setAppReady(), lets protocol events through', async () => {
    const ws = client()
    const held = ws.send('dash.index')
    expect(await within(held, 100)).toBe('PENDING')
    expect(FakeWS.sockets).toHaveLength(0)

    ws.send('websocket.ping').catch(() => {})
    await sleep(20)
    expect(FakeWS.sockets[0].pings).toBeGreaterThan(1)
    expect(FakeWS.sockets[0].events).toEqual([])

    ws.setAppReady()
    expect(await within(held)).toEqual({ ok: true, via: 0 })
  })

  it('a send that times out behind the gate is not written once the app is ready', async () => {
    const ws = client({ sendTimeout: 30 })
    expect(await reason(ws.send('dash.index'))).toMatchObject({ code: 'timeout' })
    ws.setAppReady()
    await sleep(100)
    expect(FakeWS.sockets.flatMap((s) => s.events)).toEqual([])
  })
})

describe('while the socket is down', () => {
  it('waiting messages go out once and in order after the reconnect', async () => {
    const ws = await connected()
    FakeWS.sockets[0].drop()
    const all = Promise.all([ws.send('a'), ws.send('b'), ws.send('c')])
    expect(await within(all)).toEqual([{ ok: true, via: 1 }, { ok: true, via: 1 }, { ok: true, via: 1 }])
    expect(FakeWS.sockets.flatMap((s) => s.events)).toEqual(['a', 'b', 'c'])
  })

  it.each([['within', 0], ['after', 100]])('messages sent as the socket dies go out once, %s the reconnect throttle', async (_, age) => {
    const ws = await connected()
    await sleep(age)
    const all = Promise.all([ws.send('a'), ws.send('b')])
    FakeWS.sockets[0].drop()
    expect(await within(all)).toEqual([{ ok: true, via: 1 }, { ok: true, via: 1 }])
    expect(FakeWS.sockets.flatMap((s) => s.events)).toEqual(['a', 'b'])
  })

  it('a message sent as the socket dies survives a failed reconnect', async () => {
    FakeWS.plan = ['accept', 'fail', 'accept']
    const ws = await connected()
    await sleep(100)
    const answer = ws.send('a')
    FakeWS.sockets[0].drop()
    expect(await within(answer)).toEqual({ ok: true, via: 2 })
    expect(FakeWS.sockets.flatMap((s) => s.events)).toEqual(['a'])
  })

  it('messages sent before and after the close event keep their order', async () => {
    const ws = await connected()
    // The connection is closing: no longer writable, close event still to come.
    FakeWS.sockets[0].readyState = FakeWS.CLOSING
    const before = [ws.send('a'), ws.send('b')]
    await sleep(1)
    FakeWS.sockets[0].drop()
    await sleep(1)
    const after = [ws.send('c'), ws.send('d', {}, 'room')]
    await within(Promise.all([...before, ...after]))
    const written = FakeWS.sockets.flatMap((s) => s.events)
    expect(written.filter((e) => e !== 'd')).toEqual(['a', 'b', 'c'])
    expect(written.filter((e) => e === 'd')).toHaveLength(1)
  })

  it('messages that queue up over two outages are each written once, oldest first', async () => {
    const ws = await connected()
    FakeWS.sockets[0].readyState = FakeWS.CLOSING
    const a = ws.send('a')
    await sleep(1)
    FakeWS.answer = { 'websocket.subscribe': 2 } // socket 1 dies before it confirms the channel
    FakeWS.sockets[0].drop()
    await sleep(60)
    expect(FakeWS.sockets).toHaveLength(2)
    FakeWS.sockets[1].readyState = FakeWS.CLOSING
    ws.send('websocket.ping').catch(() => {}) // never answered, queued behind 'a'
    await sleep(1)
    FakeWS.sockets[1].drop()
    expect(await within(a)).toEqual({ ok: true, via: 2 })
    await sleep(5)
    const written = FakeWS.sockets[2].sent.map((m) => m.event.replace(/\[.*\]$/, ''))
    expect(written).toEqual(['websocket.ping', 'websocket.subscribe', 'a', 'websocket.ping'])
    expect(FakeWS.sockets.flatMap((s) => s.events)).toEqual(['a'])
  })

  it('a queued message that times out is never written', async () => {
    const ws = await connected({ sendTimeout: 10, rejectOnDisconnect: true })
    FakeWS.sockets[0].readyState = FakeWS.CLOSING
    const late = ws.send('late')
    const kept = ws.send('kept', {}, null, { timeout: 500 })
    await sleep(1)
    FakeWS.sockets[0].drop()
    expect(await reason(late)).toMatchObject({ code: 'timeout' })
    expect(await within(kept)).toEqual({ ok: true, via: 1 })
    expect(FakeWS.sockets.flatMap((s) => s.events)).toEqual(['kept'])
  })

  it('a queued message that times out while its channel is confirmed is never written', async () => {
    const ws = await connected()
    FakeWS.sockets[0].readyState = FakeWS.CLOSING
    const late = reason(ws.send('late', {}, null, { timeout: 48 })) // reconnected at 45 ms, confirmed at 49 ms
    await sleep(1)
    FakeWS.answer = { 'websocket.subscribe': false }
    FakeWS.sockets[0].drop()
    expect(await late).toMatchObject({ code: 'timeout' })
    expect(FakeWS.sockets[1].subscribed).toEqual(['websocket'])
    FakeWS.sockets[1].push({ event: 'websocket.subscribe:response', data: {}, channel: 'websocket' })
    await sleep(50)
    expect(FakeWS.sockets.flatMap((s) => s.events)).toEqual([])
  })

  it('a message that timed out before its queue entry existed leaves no listener behind', async () => {
    FakeWS.plan = ['accept', 'hang']
    const ws = await connected()
    await sleep(100)
    const late = reason(ws.send('late', {}, null, { timeout: 30 }))
    FakeWS.sockets[0].drop()
    expect(await late).toMatchObject({ code: 'timeout' })
    FakeWS.sockets[1].push({ event: 'websocket.connection_established', data: { socket_id: '1.1' } })
    await sleep(50)
    expect(FakeWS.sockets[1].events).toEqual([])
    expect(ws.is_setup.value).toBe(true)
  })

  it('a queued message is rejected when the server refuses its channel, the others still go out', async () => {
    const ws = await connected()
    await within(ws.channel('private'))
    FakeWS.sockets[0].readyState = FakeWS.CLOSING
    const refused = reason(ws.send('a', {}, 'private'))
    const fine = ws.send('b')
    await sleep(1)
    FakeWS.errors = { 'websocket.subscribe': [null, { message: 'Unauthorized' }] } // default channel fine, 'private' refused
    FakeWS.sockets[0].drop()
    expect(await refused).toEqual({ message: 'Unauthorized' })
    expect(await within(fine)).toEqual({ ok: true, via: 1 })
    expect(FakeWS.sockets[1].subscribed).toEqual(['websocket', 'private'])
    expect(FakeWS.sockets[1].events).toEqual(['b'])
  })

  it('destroy() while queued messages wait for their channel writes nothing', async () => {
    const ws = await connected()
    FakeWS.sockets[0].readyState = FakeWS.CLOSING
    ws.send('a').catch(() => {})
    await sleep(1)
    FakeWS.answer = { 'websocket.subscribe': false }
    FakeWS.sockets[0].drop()
    await sleep(60)
    // The confirmation and the teardown land in the same tick.
    FakeWS.sockets[1].push({ event: 'websocket.subscribe:response', data: {}, channel: 'websocket' })
    ws.destroy()
    await sleep(100)
    expect(FakeWS.sockets.flatMap((s) => s.events)).toEqual([])
    expect(ws.send_queue).toEqual([])
  })
})

describe('a request on a socket that goes away', () => {
  it.each([
    ['inside', (drop: () => void) => drop()],
    ['right after', (drop: () => void) => queueMicrotask(drop)],
  ])('rejectOnDisconnect: a socket that closes %s the write still rejects', async (_, when) => {
    const ws = await connected({ rejectOnDisconnect: true })
    await sleep(100)
    const socket = FakeWS.sockets[0]
    socket.send = () => when(() => socket.drop())
    expect(await reason(ws.send('a'))).toMatchObject({ code: 'connection_lost' })
  })

  it('rejectOnDisconnect: a request answered by the live socket is left alone when an old one closes', async () => {
    FakeWS.answer = { slow: false }
    const ws = await connected({ rejectOnDisconnect: true })
    await sleep(100)
    await within(ws.connect(true), 1)
    const slow = ws.send('slow')
    expect(await within(slow, 50)).toBe('PENDING')
    FakeWS.sockets[1].push({ event: FakeWS.sockets[1].sent.at(-1)!.event + ':response', data: 'late but fine' })
    expect(await within(slow)).toBe('late but fine')
  })

  it('by default, a message written to a dying socket rejects when the reconnect has to wait', async () => {
    const ws = await connected()
    const socket = FakeWS.sockets[0]
    socket.send = () => socket.drop()
    expect(await reason(ws.send('a'))).toEqual(new Error('Socket not connected'))
  })
})

describe('sendTimeout', () => {
  it('uses the shipped text, translated when the app can', async () => {
    FakeWS.answer = { slow: false }
    const ws = await connected({ sendTimeout: 10 })
    expect(await reason(ws.send('slow'))).toEqual({ message: 'The server did not answer in time.', code: 'timeout' })
    ws.configure({ translate: (key) => `T(${key})` })
    expect(await reason(ws.send('slow'))).toEqual({ message: 'T(websocket.requesttimeout)', code: 'timeout' })
  })

  it('stops listening: an answer after the deadline changes nothing', async () => {
    FakeWS.answer = { slow: false }
    const ws = await connected()
    const seen: any[] = []
    const slow = reason(ws.send('slow', {}, null, { timeout: 10, progress: (p) => seen.push(p) }))
    await sleep(0)
    const { event } = FakeWS.sockets[0].sent.at(-1)!
    expect(await slow).toMatchObject({ code: 'timeout' })
    FakeWS.sockets[0].push({ event: event + ':progress', data: 1 })
    expect(seen).toEqual([])
  })
})

describe('a subscription the server lost', () => {
  const lost = { message: 'Subscription not established' }

  it('is renewed and the request repeated once', async () => {
    FakeWS.errors = { 'dash.index': [lost] }
    const ws = await connected()
    expect(await within(ws.send('dash.index'))).toEqual({ ok: true, via: 0 })
    expect(FakeWS.sockets[0].subscribed).toEqual(['websocket', 'websocket'])
    expect(FakeWS.sockets[0].events).toEqual(['dash.index', 'dash.index'])
  })

  it('rejects when the second try fails the same way', async () => {
    FakeWS.errors = { 'dash.index': [lost, lost] }
    const ws = await connected()
    expect(await reason(ws.send('dash.index'))).toEqual(lost)
    expect(FakeWS.sockets[0].events).toHaveLength(2)
  })

  it('subscribes anew when the channel was left in the meantime', async () => {
    FakeWS.answer = { 'room.leave': false }
    const ws = await connected()
    const answer = ws.send('room.leave', {}, 'room')
    await sleep(5)
    const { event } = FakeWS.sockets[0].sent.at(-1)!
    await within(ws.unsubscribe('room'))
    FakeWS.answer = {}
    FakeWS.sockets[0].push({ event: event + ':error', data: lost, channel: 'room' })
    expect(await within(answer)).toEqual({ ok: true, via: 0 })
    expect(FakeWS.sockets[0].subscribed).toEqual(['websocket', 'room', 'room'])
  })
})
