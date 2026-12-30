// A stand-in WebSocket with a tiny scripted server behind it, on fake timers.
import { afterEach, beforeEach, vi } from 'vitest'
import { createWsClient, type WsClient } from '../src'
import type { WsClientConfig } from '../src'

type Frame = { event: string; data: any; channel?: string | null }

export class FakeWS extends EventTarget {
  static CONNECTING = 0
  static OPEN = 1
  static CLOSING = 2
  static CLOSED = 3
  /** Per connection attempt: 'accept' | 'fail' | 'hang' (opens, never established). */
  static plan: string[] = []
  static sockets: FakeWS[] = []
  /** event name → false to never answer it, a number to answer on that socket only. */
  static answer: Record<string, boolean | number> = {}
  /** event name → progress payload streamed before the response. */
  static progress: Record<string, any> = {}
  /** event name → one entry per request: an error payload to answer with, or null for the response. */
  static errors: Record<string, any[]> = {}

  static reset() {
    FakeWS.plan = []
    FakeWS.sockets = []
    FakeWS.answer = {}
    FakeWS.progress = {}
    FakeWS.errors = {}
  }

  readyState = FakeWS.CONNECTING
  sent: Frame[] = []
  index = FakeWS.sockets.length

  constructor(public url: string) {
    super()
    FakeWS.sockets.push(this)
    const mode = FakeWS.plan[this.index] ?? 'accept'
    setTimeout(() => {
      if (this.readyState === FakeWS.CLOSED) return
      if (mode === 'fail') return this.drop()
      this.readyState = FakeWS.OPEN
      this.dispatchEvent(new Event('open'))
      if (mode === 'accept') this.push({ event: 'websocket.connection_established', data: JSON.stringify({ socket_id: `${this.index}.1` }) })
    }, 5)
  }

  send(raw: string) {
    const msg = JSON.parse(raw)
    this.sent.push(msg)
    const base = String(msg.event).replace(/\[.*\]$/, '')
    const answer = FakeWS.answer[base]
    if (base === 'websocket.ping' || answer === false) return
    if (typeof answer === 'number' && answer !== this.index) return
    setTimeout(() => {
      if (this.readyState !== FakeWS.OPEN) return
      const error = FakeWS.errors[base]?.shift()
      if (error) {
        this.push({ event: msg.event + ':error', data: error, channel: msg.channel })
      } else if (msg.event === 'websocket.subscribe') {
        this.push({ event: 'websocket.subscribe:response', data: { channel: msg.data.channel }, channel: msg.data.channel })
      } else {
        if (FakeWS.progress[base]) this.push({ event: msg.event + ':progress', data: FakeWS.progress[base], channel: msg.channel })
        this.push({ event: msg.event + ':response', data: { ok: true, via: this.index }, channel: msg.channel })
      }
    }, 2)
  }

  close() {
    if (this.readyState === FakeWS.CLOSED) return
    this.readyState = FakeWS.CLOSED
    setTimeout(() => this.dispatchEvent(new Event('close')), 3)
  }

  /** Network failure: error + close. */
  drop() {
    this.readyState = FakeWS.CLOSED
    this.dispatchEvent(new Event('error'))
    this.dispatchEvent(new Event('close'))
  }

  push(obj: object) {
    this.raw(JSON.stringify(obj))
  }

  raw(data: any) {
    this.dispatchEvent(new MessageEvent('message', { data }))
  }

  /** Names of the app events written to this socket, without the request id. */
  get events(): string[] {
    return this.sent.map((m) => m.event.replace(/\[.*\]$/, '')).filter((e) => !/^websocket\.(ping|subscribe)$/.test(e))
  }

  get subscribed(): string[] {
    return this.sent.filter((m) => m.event === 'websocket.subscribe').map((m) => m.data.channel)
  }

  get pings(): number {
    return this.sent.filter((m) => m.event.startsWith('websocket.ping')).length
  }
}

const clients: WsClient[] = []

/** Fake timers and a fresh fake server for every test of the file. */
export function useFakeServer() {
  beforeEach(() => {
    vi.useFakeTimers()
    FakeWS.reset()
    vi.stubGlobal('WebSocket', FakeWS)
  })
  afterEach(() => {
    for (const c of clients.splice(0)) c.destroy()
    vi.useRealTimers()
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })
}

export const testConfig = (extra: Partial<WsClientConfig> = {}): WsClientConfig => ({
  url: 'ws://test/app/key',
  reconnectDelay: 20,
  reconnectThrottle: 40,
  heartbeatInterval: 60_000,
  showConnectionNotifications: false,
  ...extra,
})

export const client = (extra: Partial<WsClientConfig> = {}): WsClient => {
  const c = createWsClient(testConfig(extra))
  clients.push(c)
  return c
}

/** A client whose default channel is up, on socket 0. */
export const connected = async (extra: Partial<WsClientConfig> = {}): Promise<WsClient> => {
  const ws = client(extra)
  ws.setAppReady()
  await within(ws.connect())
  await sleep(5)
  return ws
}

export const sleep = (ms: number) => vi.advanceTimersByTimeAsync(ms)

/** The value (a rejection throws), or 'PENDING' if still unsettled after ms. */
export async function within<T>(p: Promise<T>, ms = 800): Promise<T | 'PENDING'> {
  let done = false
  const settled = p.finally(() => { done = true })
  settled.catch(() => {})
  await sleep(0)
  for (let i = 0; i < ms && !done; i++) await sleep(1)
  return done ? settled : 'PENDING'
}

/** The reason a promise rejects with, or 'RESOLVED' / 'PENDING'. */
export const reason = (p: Promise<any>, ms?: number): Promise<any> =>
  within(p.then(() => 'RESOLVED', (e) => e), ms)
