// `import.meta.server` reads globalThis.__SSR here, see vitest.config.ts.
import { isRef } from 'vue'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createFromNuxtConfig } from '../src/nuxt'
import { FakeWS, sleep, useFakeServer, within } from './fake-socket'
import type { HttpRequestConfig } from '../src'

useFakeServer()
afterEach(() => { Reflect.deleteProperty(globalThis, 'ws') })

const PUBLIC = {
  SERVER_URL: 'https://api.example.com', SERVER_URL_INTERNAL: 'http://internal.example.com',
  WEBS_URL: 'ws.example.com', WS_PROTOCOL: 'ws', PUSHER_APP_KEY: 'key',
}

function recorder() {
  const requests: HttpRequestConfig[] = []
  return { requests, http: { request: async (c: HttpRequestConfig) => { requests.push(c); return { data: null as any, status: 200, headers: {} } } } }
}

describe('createFromNuxtConfig in the browser', () => {
  it('wires both clients from the runtime config, ready to send', async () => {
    vi.stubGlobal('useRuntimeConfig', () => ({ public: PUBLIC }))
    const { requests, http } = recorder()
    const { api, ws } = createFromNuxtConfig({ apiConfig: { http } })
    expect(isRef(ws.is_setup)).toBe(true)
    expect(await within(ws.send('dash.index'))).toEqual({ ok: true, via: 0 })
    expect(FakeWS.sockets[0].url).toBe('ws://ws.example.com/app/key')
    await api.get('users')
    expect(requests[0].url).toBe('https://api.example.com/api/users')
    expect(requests[0].headers).toEqual({ 'Content-Type': 'application/json', 'Accept': 'application/json' })
    expect(globalThis.ws).toBe(ws)
    ws.destroy()
  })

  it('takes a config without `public`, other key names and overrides', async () => {
    const { api, ws } = createFromNuxtConfig({
      runtimeConfig: { api: 'https://a.example.com', apiInt: 'http://b.example.com', sock: 'c.example.com', proto: 'wss', key: 'k' },
      serverUrlKey: 'api', serverUrlInternalKey: 'apiInt', wsUrlKey: 'sock', wsProtocolKey: 'proto', appKeyConfigKey: 'key',
      apiConfig: { apiPrefix: 'v2/' }, wsConfig: { defaultChannel: 'lobby' },
    })
    expect(api.getBackendUrl() + api.cleanseUrl('users')).toBe('https://a.example.com/v2/users')
    await within(ws.connect())
    await sleep(5)
    expect(FakeWS.sockets[0].url).toBe('wss://c.example.com/app/k')
    expect(FakeWS.sockets[0].subscribed).toEqual(['lobby'])
    ws.destroy()
  })

  it('defaults to wss and the key "websocket"', async () => {
    const { ws } = createFromNuxtConfig({ runtimeConfig: { public: { WEBS_URL: 'ws.example.com' } } })
    ws.connect().catch(() => {})
    expect(FakeWS.sockets[0].url).toBe('wss://ws.example.com/app/websocket')
    ws.destroy()
  })

  it('names the setting that is missing', () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    const { api } = createFromNuxtConfig()
    expect(error).toHaveBeenCalledWith(expect.stringContaining('NUXT_PUBLIC_WEBS_URL'))
    expect(() => api.getBackendUrl()).toThrow('serverUrl is not configured')
    error.mockClear()
    createFromNuxtConfig({ runtimeConfig: { WEBS_URL: 'ws.example.com', PUSHER_APP_KEY: '' } })
    expect(error).toHaveBeenCalledWith(expect.stringContaining('NUXT_PUBLIC_PUSHER_APP_KEY'))
  })
})

describe('createFromNuxtConfig on the server', () => {
  it('opens no socket, sets no global, and asks the internal api with the headers of the visitor', async () => {
    vi.stubGlobal('__SSR', true)
    vi.stubGlobal('WebSocket', undefined)
    const useRequestHeaders = vi.fn((_: string[]): any => ({ cookie: 'session=1' }))
    vi.stubGlobal('useRequestHeaders', useRequestHeaders)
    const { requests, http } = recorder()
    const { api, ws } = createFromNuxtConfig({ runtimeConfig: { public: PUBLIC }, apiConfig: { http } })
    expect(await ws.send('dash.index')).toBeNull()
    expect('ws' in globalThis).toBe(false)

    await api.get('users')
    expect(useRequestHeaders).toHaveBeenCalledWith(['cookie', 'x-forwarded-for', 'x-real-ip'])
    useRequestHeaders.mockReturnValue(undefined)
    await api.get('users')
    // Outside a request Nuxt throws.
    useRequestHeaders.mockImplementation(() => { throw new Error('no Nuxt instance') })
    await api.get('users')
    expect(requests.map((r) => [r.url, r.headers?.cookie])).toEqual([
      ['http://internal.example.com/api/users', 'session=1'],
      ['http://internal.example.com/api/users', undefined],
      ['http://internal.example.com/api/users', undefined],
    ])
  })
})
