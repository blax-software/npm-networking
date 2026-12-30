// The connection itself: reconnect, throttle, heartbeat, channels, state, SSR.
import { describe, expect, it, vi } from 'vitest'
import { createWsClient } from '../src'
import { FakeWS, client, connected, reason, sleep, testConfig, useFakeServer, within } from './fake-socket'

useFakeServer()

describe('connect', () => {
  it('several callers share one socket', async () => {
    const ws = client()
    const [a, b] = [ws.connect(), ws.connect()]
    await within(Promise.all([a, b]))
    await within(ws.ensureConnected())
    expect(FakeWS.sockets).toHaveLength(1)
    expect((await ws.connect()) as any).toBe(FakeWS.sockets[0])
  })

  it('asks a url function at connect time, not before', async () => {
    const url = vi.fn(() => 'wss://ws.example.com/app/key')
    const ws = client({ url })
    expect(url).not.toHaveBeenCalled()
    await within(ws.connect())
    expect(FakeWS.sockets[0].url).toBe('wss://ws.example.com/app/key')
  })

  it('reports every state change', async () => {
    const states: string[] = []
    const ws = await connected({ onConnectionStateChange: (s) => states.push(s) })
    expect(states).toEqual(['connecting', 'connected'])
    expect([ws.is_opened.value, ws.is_setup.value, ws.is_connecting_socket.value, ws.is_after_lost_connection.value]).toEqual([true, true, false, false])
    FakeWS.sockets[0].drop()
    expect(states.slice(2)).toEqual(['disconnected', 'reconnecting'])
    expect([ws.is_opened.value, ws.is_setup.value, ws.is_after_lost_connection.value]).toEqual([false, false, true])
    await sleep(100)
    expect(states.slice(4)).toEqual(['connecting', 'connected'])
    expect(ws.is_setup.value).toBe(true)
  })

  it('waits for a socket that is already dead but whose close event is still to come', async () => {
    const ws = await connected()
    ws.socket!.close()
    expect((await within(ws.connect(), 1)) as any).toBe(FakeWS.sockets[0])
    expect(FakeWS.sockets).toHaveLength(1)
  })

  it('a socket that throws on close is replaced and torn down all the same', async () => {
    const ws = await connected()
    FakeWS.sockets[0].close = () => { throw new Error('already gone') }
    ws.last_reconnect_try = 0
    await within(ws.connect(true))
    expect(ws.socket as any).toBe(FakeWS.sockets[1])
    FakeWS.sockets[1].close = () => { throw new Error('already gone') }
    ws.destroy()
    expect(ws.socket).toBeNull()
  })

  it('a replaced socket that fails late does not touch the new one', async () => {
    FakeWS.plan = ['hang']
    const ws = client()
    const first = reason(ws.connect())
    await sleep(6)
    ws.last_reconnect_try = 0
    const second = ws.connect(true)
    FakeWS.sockets[0].dispatchEvent(new Event('error'))
    FakeWS.sockets[0].push({ event: 'websocket.connection_established', data: { socket_id: 'old' } })
    expect(ws.is_connecting_socket.value).toBe(true)
    expect(await first).toEqual(new Error('WebSocket error'))
    await within(second)
    expect(ws.socket?.socket_id).toBe('1.1')
  })

  it('connect(true) as the first call just connects', async () => {
    const ws = client()
    await within(ws.connect(true))
    expect(FakeWS.sockets).toHaveLength(1)
  })

  it('connect(true) subscribes the channels again, also when the throttle delays it', async () => {
    const ws = await connected()
    ws.connect(true)
    await sleep(100)
    expect(FakeWS.sockets).toHaveLength(2)
    expect(FakeWS.sockets[1].subscribed).toEqual(['websocket'])
  })

  // Pins what happens today: after destroy() on a live connection the client is spent.
  it('connect() after destroy() opens no new socket', async () => {
    const ws = await connected()
    ws.destroy()
    await sleep(100)
    await within(ws.connect())
    expect(ws.socket).toBeNull()
    expect(FakeWS.sockets).toHaveLength(1)
  })
})

describe('reconnect', () => {
  it('waits reconnectDelay and keeps trying until the server is back', async () => {
    FakeWS.plan = ['accept', 'fail', 'fail', 'accept']
    const ws = await connected({ reconnectDelay: 1000, reconnectThrottle: 10 })
    FakeWS.sockets[0].drop()
    await sleep(999)
    expect(FakeWS.sockets).toHaveLength(1)
    await sleep(1)
    expect(FakeWS.sockets).toHaveLength(2)
    await sleep(3000)
    expect(FakeWS.sockets).toHaveLength(4)
    expect(ws.is_setup.value).toBe(true)
  })

  it('options given as undefined mean their defaults: 3 s delay, 3 s throttle, 20 s ping, channel "websocket"', async () => {
    const ws = await connected({
      reconnectDelay: undefined, reconnectThrottle: undefined, heartbeatInterval: undefined, defaultChannel: undefined,
    })
    expect(FakeWS.sockets[0].subscribed).toEqual(['websocket'])
    const got: any[] = []
    ws.listen('news', undefined, (d) => got.push(d))
    ws.listenOnce('news').then((d) => got.push(d))
    FakeWS.sockets[0].push({ event: 'news', data: 1, channel: 'websocket' })
    await sleep(0)
    expect(got).toEqual([1, 1])
    await within(ws.send('dash.index'))
    await within(ws.unsubscribe())
    expect(ws.channels).toEqual([])

    await sleep(20_000)
    expect(FakeWS.sockets[0].pings).toBe(2) // on open, and after 20 s
    FakeWS.sockets[0].drop()
    await sleep(2_999)
    expect(FakeWS.sockets).toHaveLength(1)
    await sleep(1)
    expect(FakeWS.sockets).toHaveLength(2)
    FakeWS.sockets[1].drop()
    ws.connect()
    await sleep(2_999)
    expect(FakeWS.sockets).toHaveLength(2)
    await sleep(10)
    expect(FakeWS.sockets).toHaveLength(3)
  })

  it('autoReconnect: false stays offline until the app connects again', async () => {
    const ws = await connected({ autoReconnect: false })
    FakeWS.sockets[0].drop()
    await sleep(10_000)
    expect(FakeWS.sockets).toHaveLength(1)
    await within(ws.connect())
    expect(ws.is_opened.value).toBe(true)
  })

  it('throttled calls end in one attempt, and in none when the connection is back before', async () => {
    const ws = await connected({ autoReconnect: false, reconnectThrottle: 1000 })
    FakeWS.sockets[0].drop()
    ws.connect()
    ws.connect()
    await sleep(900)
    expect(FakeWS.sockets).toHaveLength(1)
    ws.last_reconnect_try = 0
    await within(ws.connect())
    await sleep(2000)
    expect(FakeWS.sockets).toHaveLength(2)
  })

  it('a second drop before the first reconnect was due leads to one reconnect', async () => {
    const ws = await connected({ reconnectDelay: 500 })
    FakeWS.sockets[0].drop()
    await sleep(100)
    await within(ws.connect())
    FakeWS.sockets[1].drop()
    await sleep(499)
    expect(FakeWS.sockets).toHaveLength(2)
    await sleep(2000)
    expect(FakeWS.sockets).toHaveLength(3)
  })

  it('failed attempts triggered by a throttled call stay silent', async () => {
    FakeWS.plan = ['fail', 'fail']
    const ws = client()
    expect(await reason(ws.connect())).toEqual(new Error('WebSocket error'))
    await ws.connect() // deferred
    await sleep(100)
    expect(FakeWS.sockets).toHaveLength(2)
  })

  it('destroy() cancels a deferred connect', async () => {
    FakeWS.plan = ['fail']
    const ws = client()
    await reason(ws.connect())
    ws.connect()
    ws.destroy()
    await sleep(1000)
    expect(FakeWS.sockets).toHaveLength(1)
  })
})

describe('heartbeat', () => {
  it('pings while the socket is open, pauses while it is down, and stops with destroy()', async () => {
    const ws = await connected({ heartbeatInterval: 100, autoReconnect: false })
    expect(FakeWS.sockets[0].pings).toBe(1)
    await sleep(300)
    expect(FakeWS.sockets[0].pings).toBe(4)
    FakeWS.sockets[0].drop()
    await sleep(300)
    expect(FakeWS.sockets[0].pings).toBe(4)
    await within(ws.connect())
    await sleep(100)
    expect(FakeWS.sockets[1].pings).toBe(2)
    ws.destroy()
    await sleep(300)
    expect(FakeWS.sockets[1].pings).toBe(2)
    expect(ws.heartbeat).toBeNull()
  })

  it('a forced reconnect keeps a single heartbeat', async () => {
    const ws = await connected({ heartbeatInterval: 100 })
    ws.last_reconnect_try = 0
    await within(ws.connect(true))
    const before = FakeWS.sockets[1].pings
    await sleep(100)
    expect(FakeWS.sockets[1].pings).toBe(before + 1)
  })
})

describe('a server that opens but never confirms', () => {
  it('is reported after 5 s with a hint at the app key', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    FakeWS.plan = ['hang']
    const ws = client()
    ws.connect().catch(() => {})
    await sleep(20)
    FakeWS.sockets[0].push({ event: 'websocket.connection_established', data: '{}' })
    await sleep(4_970)
    expect(error).not.toHaveBeenCalled()
    await sleep(20)
    expect(error).toHaveBeenCalledWith(expect.stringMatching(/ws:\/\/test\/app\/key[^]*PUSHER_APP_KEY/))
  })

  it('is not reported when all is well', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    await connected()
    await sleep(10_000)
    expect(error).not.toHaveBeenCalled()
  })
})

describe('channels', () => {
  it('subscribes once with the current token, and again after resetConnection()', async () => {
    let token: string | null = null
    const ws = await connected({ getAuthToken: () => token })
    await within(ws.channel('room'))
    await within(ws.channel('room'))
    token = 'abc'
    ws.resetConnection()
    expect(ws.is_setup.value).toBe(false)
    await within(ws.send('dash.index', {}, 'room'))
    const subscribes = FakeWS.sockets[0].sent.filter((m) => m.event === 'websocket.subscribe').map((m) => m.data)
    expect(subscribes).toEqual([{ channel: 'websocket' }, { channel: 'room' }, { channel: 'room', authtoken: 'abc' }])
  })

  it('a channel sends on itself, and subscribes first when it has to', async () => {
    const ws = await connected()
    const room = (await within(ws.channel('room'))) as any
    await within(room.send('chat.write', { text: 'hi' }))
    ws.resetConnection()
    await within(room.send('chat.write'))
    room.send('websocket.ping').catch(() => {})
    await sleep(1)
    const sent = FakeWS.sockets[0].sent
    expect(sent.filter((m) => m.event.startsWith('chat.write')).map((m) => [m.channel, m.data])).toEqual([['room', { text: 'hi' }], ['room', {}]])
    expect(FakeWS.sockets[0].subscribed).toEqual(['websocket', 'room', 'room'])
    expect(sent.at(-1)!.channel).toBe('websocket')
  })

  it('unsubscribe tells the server, also when it answers with an error or nobody was subscribed', async () => {
    const ws = await connected()
    await within(ws.channel('a'))
    await within(ws.channel('b'))
    FakeWS.errors = { 'websocket.unsubscribe': [{ message: 'Channel not found' }] }
    expect(await within(ws.unsubscribe('a'))).toBe(true)
    expect(await within(ws.unsubscribe('b'))).toBe(true)
    expect(await within(ws.unsubscribe('never-joined'))).toBe(true)
    expect(ws.channels.map((c) => c.name)).toEqual(['websocket'])
    const left = FakeWS.sockets[0].sent.filter((m) => m.event.startsWith('websocket.unsubscribe')).map((m) => m.data)
    expect(left).toEqual([{ channel: 'a' }, { channel: 'b' }])
  })

  it('leaving a channel that is not confirmed yet needs no word to the server', async () => {
    const ws = await connected()
    FakeWS.answer = { 'websocket.subscribe': false }
    ws.channel('slow').catch(() => {})
    await sleep(5)
    expect(await within(ws.unsubscribe('slow'))).toBe(true)
    expect(FakeWS.sockets[0].events).toEqual([])
  })

  // An unhandled rejection of the background subscribe would fail this run.
  it('a refused subscribe rejects the send, and the next send asks again', async () => {
    FakeWS.errors = { 'websocket.subscribe': [{ message: 'Unauthorized' }, { message: 'Unauthorized' }] }
    const ws = client()
    ws.setAppReady()
    await within(ws.connect())
    await sleep(10)
    expect(ws.is_setup.value).toBe(false)
    expect(await reason(ws.send('dash.index'))).toEqual({ message: 'Unauthorized' })
    expect(await within(ws.send('dash.index'))).toEqual({ ok: true, via: 0 })
  })

  it('two subscribes in flight each get their own answer', async () => {
    const ws = await connected()
    FakeWS.answer = { 'websocket.subscribe': false }
    const open = ws.channel('open')
    const closed = reason(ws.channel('private'))
    await sleep(1)
    const socket = FakeWS.sockets[0]
    socket.push({ event: 'websocket.subscribe:response', data: { message: 'Success' }, channel: 'open' })
    expect(await within(open)).toMatchObject({ name: 'open', is_established: true })
    socket.push({ event: 'websocket.subscribe:error', data: { message: 'Unauthorized' }, channel: 'private' })
    expect(await closed).toEqual({ message: 'Unauthorized' })
  })

  it('a server that does not name the channel confirms the subscribe all the same', async () => {
    const ws = await connected()
    FakeWS.answer = { 'websocket.subscribe': false }
    const room = ws.channel('room')
    await sleep(1)
    FakeWS.sockets[0].push({ event: 'websocket.subscribe:response', data: { message: 'Success' } })
    expect(await within(room)).toMatchObject({ name: 'room', is_established: true })
  })

  it('a send whose channel subscribe was lost with the socket is delivered after the reconnect', async () => {
    const ws = await connected()
    FakeWS.answer = { 'websocket.subscribe': 1 }
    const answer = ws.send('chat.write', {}, 'room')
    await sleep(1)
    FakeWS.sockets[0].drop()
    expect(await within(answer)).toEqual({ ok: true, via: 1 })
  })
})

describe('listening', () => {
  it('hears its event on its channel only, until it is turned off', async () => {
    const ws = await connected()
    const got: any[] = []
    const off = ws.listen('chat.message', 'room', (d) => got.push(d))
    const push = (event: string, channel: string, data: any) => FakeWS.sockets[0].push({ event, channel, data })
    push('chat.message', 'room', 1)
    push('chat.message', 'websocket', 2)
    push('chat.other', 'room', 3)
    off()
    push('chat.message', 'room', 4)
    expect(got).toEqual([1])
  })

  it('listenOnce resolves with the first event on its channel', async () => {
    const ws = await connected()
    const once = ws.listenOnce('chat.message', 'room')
    FakeWS.sockets[0].push({ event: 'chat.message', channel: 'other', data: 1 })
    FakeWS.sockets[0].push({ event: 'chat.message', channel: 'room', data: 2 })
    FakeWS.sockets[0].push({ event: 'chat.message', channel: 'room', data: 3 })
    expect(await within(once)).toBe(2)
  })
})

describe('two clients in one page', () => {
  it('keep their sockets, answers and broadcasts apart', async () => {
    const a = await connected({ url: 'ws://one/app/key' })
    const b = await connected({ url: 'ws://two/app/key' })
    const heard: string[] = []
    a.listen('news', null, () => heard.push('a'))
    b.listen('news', null, () => heard.push('b'))
    expect(await within(Promise.all([a.send('x'), b.send('x')]))).toEqual([{ ok: true, via: 0 }, { ok: true, via: 1 }])
    FakeWS.sockets[1].push({ event: 'news', channel: 'websocket' })
    expect(heard).toEqual(['b'])
    a.destroy()
    expect(await within(b.send('x'))).toEqual({ ok: true, via: 1 })
    expect(FakeWS.sockets.map((s) => s.url)).toEqual(['ws://one/app/key', 'ws://two/app/key'])
  })
})

describe('connection toasts', () => {
  const run = async (extra: object) => {
    const notify = vi.fn()
    const ws = await connected({ showConnectionNotifications: undefined, ...extra })
    ws.configure({ notify })
    FakeWS.sockets[0].drop()
    await sleep(100)
    return notify.mock.calls.map(([n]) => [n.type, n.text])
  }

  it('say when the connection is lost and restored', async () => {
    expect(await run({})).toEqual([['info', 'Connection lost. Reconnecting…'], ['success', 'Connection restored']])
  })

  it.each([
    ['turned off', { showConnectionNotifications: false }],
    ['a native app', { isNativePlatform: true }],
    ['a native app, asked by function', { isNativePlatform: () => true }],
  ])('stay away: %s', async (_, extra) => {
    expect(await run(extra)).toEqual([])
  })
})

describe('on the server', () => {
  it.each([true, () => true])('needs neither window nor WebSocket and does nothing', async (isServer) => {
    vi.stubGlobal('WebSocket', undefined)
    const ws = createWsClient(testConfig({ isServer }))
    ws.setAppReady()
    ws.configure({ url: 'ws://other/app/key' })
    ws.resetConnection()
    expect(await ws.connect()).toBeUndefined()
    expect(await ws.ensureConnected()).toBeUndefined()
    expect(await ws.channel('room')).toBeUndefined()
    expect(await ws.send('dash.index')).toBeNull()
    expect(await ws.listenOnce('news')).toBeNull()
    expect(await ws.unsubscribe('room')).toBe(true)
    const heard = vi.fn()
    ws.listen('news', null, heard)()
    ws.destroy()
    expect(heard).not.toHaveBeenCalled()
    expect([ws.is_opened.value, ws.is_setup.value]).toEqual([false, false])
    expect(FakeWS.sockets).toEqual([])
  })
})

describe('a wrong url', () => {
  it.each([
    ['', /empty or malformed/],
    ['wss:///app/', /empty or malformed/],
    ['ws:///app/', /empty or malformed/],
    ['wss://ws.example.com/app/', /missing the app key/],
    ['wss://ws.example.com/app', /missing the app key/],
  ])('%j is reported when the client is created', (url, text) => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    createWsClient(testConfig({ url }))
    expect(error).toHaveBeenCalledWith(expect.stringMatching(text))
  })

  it('a complete url is not', () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    createWsClient(testConfig({ isServer: () => false }))
    expect(error).not.toHaveBeenCalled()
  })
})
