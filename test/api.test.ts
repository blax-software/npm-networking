import { createServer, type Server } from 'node:http'
import axios from 'axios'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { browserStorage, createApiClient, fetchAdapter, memoryStorage, type HttpRequestConfig } from '../src'
import { createAxiosAdapter } from '../src/api-axios'
import type { ApiClientConfig } from '../src'

const BASE = 'https://api.example.com'

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

/** An API client whose requests are recorded instead of sent. */
function recorded(extra: Partial<ApiClientConfig> = {}, respond: (n: number) => any = () => ({ data: 'ok', status: 200, headers: {} })) {
  const requests: HttpRequestConfig[] = []
  const http = { request: async (config: HttpRequestConfig) => respond(requests.push(config)) }
  return { requests, api: createApiClient({ serverUrl: BASE, http, storage: memoryStorage(), ...extra }) }
}

/** Replace fetch and return what it was called with. */
function stubFetch(respond: () => Response = () => Response.json({ ok: true })) {
  const calls: { url: string; init: any }[] = []
  vi.stubGlobal('fetch', async (url: string, init: any) => {
    calls.push({ url, init })
    return respond()
  })
  return calls
}

describe('urls', () => {
  it('prepends the api prefix unless it is there or the path starts with a slash', async () => {
    const { api, requests } = recorded()
    await api.get('users')
    await api.get('api/users')
    await api.get('/health')
    await api.csrf()
    expect(requests.map((r) => r.url)).toEqual([`${BASE}/api/users`, `${BASE}/api/users`, `${BASE}/health`, `${BASE}/sanctum/csrf-cookie`])
    expect(api.clientAsset('logo.svg')).toBe(`${BASE}/warehouse/logo.svg?clientasset=true`)
  })

  it('uses the internal url on the server only, and takes functions', () => {
    let server = true
    const { api } = recorded({ serverUrl: () => 'https://public.example.com/', ssrServerUrl: () => 'http://internal.example.com', isServer: () => server })
    expect(api.getBackendUrl()).toBe('http://internal.example.com/')
    server = false
    expect(api.getBackendUrl()).toBe('https://public.example.com/')
  })

  it('falls back to the public url on the server, and complains when there is none', () => {
    expect(recorded({ isServer: true }).api.getBackendUrl()).toBe(`${BASE}/`)
    expect(() => recorded({ serverUrl: '' }).api.getBackendUrl()).toThrow('serverUrl is not configured')
  })
})

describe('requests', () => {
  it('every verb passes its data, headers, timeout and credentials on', async () => {
    const { api, requests } = recorded()
    await api.get('a', { page: 2 })
    await api.post('a', { x: 1 }, { 'X-Test': '1' })
    await api.put('a', { x: 2 })
    await api.patch('a', { x: 3 })
    await api.delete('a', { 'X-Test': '2' })
    expect(requests.map((r) => [r.method, r.params ?? r.data, r.headers?.['X-Test']])).toEqual([
      ['GET', { page: 2 }, undefined],
      ['POST', { x: 1 }, '1'],
      ['PUT', { x: 2 }, undefined],
      ['PATCH', { x: 3 }, undefined],
      ['DELETE', undefined, '2'],
    ])
    for (const r of requests) expect(r).toMatchObject({ timeout: 10000, withCredentials: true, headers: { Accept: 'application/json' } })
  })

  it('default headers come from an object or a function, a call can override them', async () => {
    const { api, requests } = recorded({ defaultHeaders: { 'X-Lang': 'en' } })
    await api.get('a')
    api.configure({ defaultHeaders: () => ({ 'X-Lang': 'de' }) })
    await api.get('a')
    await api.post('a', {}, { 'X-Lang': 'pl' })
    expect(requests.map((r) => r.headers?.['X-Lang'])).toEqual(['en', 'de', 'pl'])
  })

  it('configure() swaps transport, storage and notifications', async () => {
    const { api } = recorded()
    const storage = memoryStorage()
    const notify = vi.fn()
    api.configure({ http: { request: async () => ({ data: 'new' as any, status: 200, headers: {} }) }, storage, notify })
    api.setBearer('t1')
    expect(storage.get('bearerToken')).toBe('t1')
    const res = await api.get('a')
    expect(res.data).toBe('new')
    api.parseThen(res)
    expect(notify).toHaveBeenCalledWith('Success')
  })
})

describe('bearer token', () => {
  it('is sent, stored and cleared', async () => {
    const storage = memoryStorage()
    const { api, requests } = recorded({ storage, storageKey: 'tok' })
    api.setBearer('abc')
    await api.get('a')
    expect([api.bearerToken, storage.get('tok')]).toEqual(['abc', 'abc'])
    api.setBearer(null)
    await api.get('a')
    expect([api.bearerToken, storage.get('tok')]).toEqual(['', null])
    expect(requests.map((r) => r.headers?.Authorization)).toEqual(['Bearer abc', undefined])
  })

  it('comes back from storage after a reload', () => {
    const storage = memoryStorage()
    const { api } = recorded({ storage })
    expect(api.loadBearerFromStorage()).toBeNull()
    expect(api.bearerToken).toBe('')
    storage.set('bearerToken', 'kept')
    expect(api.loadBearerFromStorage()).toBe('kept')
    expect(api.bearerToken).toBe('kept')
  })

  it('on the server it never touches the storage, which all visitors would share', () => {
    const storage = memoryStorage()
    storage.set('bearerToken', 'of somebody else')
    const { api } = recorded({ storage, isServer: true })
    expect(api.loadBearerFromStorage()).toBeNull()
    api.setBearer('mine')
    expect(api.bearerToken).toBe('mine')
    api.setBearer(null)
    expect(storage.get('bearerToken')).toBe('of somebody else')
  })

  it('needs no storage setting: localStorage in the browser, none on the server', () => {
    const local = memoryStorage()
    vi.stubGlobal('localStorage', { getItem: local.get, setItem: local.set, removeItem: local.remove })
    createApiClient({ serverUrl: BASE }).setBearer('abc')
    expect(local.get('bearerToken')).toBe('abc')
    expect(browserStorage.get('bearerToken')).toBe('abc')
    createApiClient({ serverUrl: BASE }).setBearer(null)
    expect(local.get('bearerToken')).toBeNull()
    createApiClient({ serverUrl: BASE, isServer: true }).setBearer('server')
    expect(local.get('bearerToken')).toBeNull()
  })

  it('works on where localStorage is blocked', () => {
    vi.stubGlobal('localStorage', undefined)
    const api = createApiClient({ serverUrl: BASE })
    api.setBearer('abc')
    expect(api.bearerToken).toBe('abc')
    expect(api.loadBearerFromStorage()).toBeNull()
    api.setBearer(null)
    expect(api.bearerToken).toBe('')
  })
})

describe('503 retry', () => {
  const busy = Object.assign(new Error('busy'), { status: 503 })

  it('tries again after 1 s and after 2 s', async () => {
    vi.useFakeTimers()
    const { api, requests } = recorded({}, (n) => { if (n < 3) throw busy; return { data: 'up', status: 200, headers: {} } })
    const answer = api.get('a')
    await vi.advanceTimersByTimeAsync(999)
    expect(requests).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(1)
    expect(requests).toHaveLength(2)
    await vi.advanceTimersByTimeAsync(1999)
    expect(requests).toHaveLength(2)
    await vi.advanceTimersByTimeAsync(1)
    expect((await answer).data).toBe('up')
  })

  it('gives up after maxRetries', async () => {
    vi.useFakeTimers()
    const { api, requests } = recorded({ maxRetries: 1 }, () => { throw busy })
    const answer = expect(api.get('a')).rejects.toBe(busy)
    await vi.advanceTimersByTimeAsync(5000)
    await answer
    expect(requests).toHaveLength(2)
  })

  it('does not repeat other errors, nor anything when turned off', async () => {
    const other = recorded({}, () => { throw Object.assign(new Error('no'), { status: 500 }) })
    await expect(other.api.post('a')).rejects.toThrow('no')
    expect(other.requests).toHaveLength(1)
    const off = recorded({ retryOn503: false }, () => { throw busy })
    await expect(off.api.get('a')).rejects.toBe(busy)
    expect(off.requests).toHaveLength(1)
  })
})

describe('fetch adapter', () => {
  it('writes params as a query string: nested as brackets, lists comma-joined, empty values left out', async () => {
    const calls = stubFetch()
    const params = Object.assign(Object.create({ inherited: 1 }), { q: 'a&b', page: 2, tags: ['x', 'y'], f: { min: 1, deep: { on: true }, no: {} }, gone: null, un: undefined })
    await fetchAdapter.request({ method: 'GET', url: `${BASE}/a`, params })
    await fetchAdapter.request({ method: 'GET', url: `${BASE}/a?x=1`, params: { y: 2 } })
    await fetchAdapter.request({ method: 'GET', url: `${BASE}/a`, params: {} })
    expect(calls.map((c) => c.url)).toEqual([
      `${BASE}/a?q=a%26b&page=2&tags=x%2Cy&f[min]=1&f[deep][on]=true`,
      `${BASE}/a?x=1&y=2`,
      `${BASE}/a`,
    ])
  })

  it('sends JSON, leaves the content type of a form to the browser, and never gives a GET a body', async () => {
    const calls = stubFetch()
    const form = new FormData()
    await fetchAdapter.request({ method: 'POST', url: BASE, data: { a: 1 }, withCredentials: true })
    await fetchAdapter.request({ method: 'POST', url: BASE, data: form, headers: { 'X-Test': '1' } })
    await fetchAdapter.request({ method: 'GET', url: BASE, data: { a: 1 } })
    expect(calls.map((c) => [c.init.body, c.init.headers['Content-Type'], c.init.credentials])).toEqual([
      ['{"a":1}', 'application/json', 'include'],
      [form, undefined, 'same-origin'],
      [undefined, 'application/json', 'same-origin'],
    ])
    expect(calls[1].init.headers['X-Test']).toBe('1')
  })

  it('returns JSON parsed, anything else as text, with status and headers', async () => {
    stubFetch(() => Response.json({ id: 7 }, { status: 201, headers: { 'X-Total': '3' } }))
    expect(await fetchAdapter.request({ method: 'GET', url: BASE })).toEqual({
      data: { id: 7 }, status: 201, headers: { 'content-type': 'application/json', 'x-total': '3' },
    })
    stubFetch(() => new Response('plain'))
    expect((await fetchAdapter.request({ method: 'GET', url: BASE })).data).toBe('plain')
    stubFetch(() => new Response(null, { status: 204 }))
    expect(await fetchAdapter.request({ method: 'GET', url: BASE })).toEqual({ data: '', status: 204, headers: {} })
  })

  it('throws on an error status, with the message of the server when there is one', async () => {
    const data = { message: 'Name is required', errors: { name: ['required'] } }
    stubFetch(() => Response.json(data, { status: 422 }))
    await expect(fetchAdapter.request({ method: 'POST', url: BASE })).rejects.toMatchObject({
      message: 'Name is required', status: 422, response: { data, status: 422 },
    })
    stubFetch(() => new Response('<h1>Bad gateway</h1>', { status: 502 }))
    await expect(fetchAdapter.request({ method: 'GET', url: BASE })).rejects.toMatchObject({ message: 'HTTP 502', status: 502 })
  })

  it('gives up after the timeout, and sets none where the platform cannot', async () => {
    const signals: (AbortSignal | undefined)[] = []
    vi.stubGlobal('fetch', (_: string, { signal }: RequestInit) => {
      signals.push(signal ?? undefined)
      if (!signal) return Promise.resolve(Response.json({}))
      return new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason)))
    })
    await expect(createApiClient({ serverUrl: BASE, timeout: 10 }).get('slow')).rejects.toMatchObject({ name: 'TimeoutError' })
    vi.stubGlobal('AbortSignal', undefined)
    await createApiClient({ serverUrl: BASE, timeout: 10 }).get('fine')
    expect(signals[1]).toBeUndefined()
  })
})

describe('axios adapter', () => {
  let server: Server
  let base: string
  let hits: { method?: string; url?: string; auth?: string; body: string }[]
  let status = 200

  beforeEach(async () => {
    hits = []
    status = 200
    server = createServer((req, res) => {
      let body = ''
      req.on('data', (c) => { body += c })
      req.on('end', () => {
        hits.push({ method: req.method, url: req.url, auth: req.headers.authorization, body })
        res.writeHead(status, { 'content-type': 'application/json', 'x-total': '3' })
        res.end('{"message":"from server"}')
      })
    })
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
    base = `http://127.0.0.1:${(server.address() as any).port}`
    return () => new Promise<void>((r) => { server.close(() => r()) })
  })

  const client = () => createApiClient({ serverUrl: base, http: createAxiosAdapter(axios.create({ proxy: false })), storage: memoryStorage(), maxRetries: 0 })

  it('sends the request through axios and returns data, status and headers', async () => {
    const api = client()
    api.setBearer('abc')
    const res = await api.post('users', { name: 'Ada' })
    expect(res).toMatchObject({ data: { message: 'from server' }, status: 200 })
    expect(res.headers['x-total']).toBe('3')
    await api.get('users', { page: 2 })
    expect(hits).toEqual([
      { method: 'POST', url: '/api/users', auth: 'Bearer abc', body: '{"name":"Ada"}' },
      { method: 'GET', url: '/api/users?page=2', auth: 'Bearer abc', body: '' },
    ])
  })

  it('an error status rejects with what parseError reads', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    status = 422
    const notify = vi.fn()
    const api = client()
    api.configure({ notify })
    await expect(api.get('users').catch(api.parseError)).rejects.toMatchObject({ response: { status: 422 } })
    expect(notify).toHaveBeenCalledWith(expect.objectContaining({ text: 'from server', type: 'error' }))
  })

  it('a response without headers has none', async () => {
    const adapter = createAxiosAdapter({ request: async () => ({ data: 1, status: 200 }) })
    expect(await adapter.request({ method: 'GET', url: base })).toEqual({ data: 1, status: 200, headers: {} })
  })
})

describe('parseError', () => {
  beforeEach(() => { vi.spyOn(console, 'error').mockImplementation(() => {}) })
  const errors = { name: ['required'] }

  it.each([
    ['the message of the server', { message: 'Request failed', response: { data: { message: 'Name is required', errors } } }, 'Name is required'],
    ['the message of the response', { response: { message: 'Gone' } }, 'Gone'],
    ['the message of the error, as a WebSocket send rejects with', { message: 'Too slow', code: 'timeout' }, 'Too slow'],
    ['the validation errors', { response: { data: { errors } } }, '{"name":["required"]}'],
    ['a fallback', undefined, 'An unknown error occurred'],
  ])('shows %s and throws the error on', (_, error, text) => {
    const notify = vi.fn()
    const { api } = recorded({ notify })
    let thrown: any = 'nothing'
    try { api.parseError(error) } catch (e) { thrown = e }
    expect(thrown).toBe(error)
    expect(notify).toHaveBeenCalledWith({ text, type: 'error', errors: (error as any)?.response?.data?.errors, timeout: 3000 })
  })

  it('throws without a toast while silenced, or without anybody to notify', () => {
    const notify = vi.fn()
    const { api } = recorded({ notify })
    api.silentErrors = true
    expect(() => api.parseError(new Error('x'))).toThrow('x')
    expect(notify).not.toHaveBeenCalled()
    expect(() => recorded().api.parseError(new Error('y'))).toThrow('y')
  })
})

describe('parseThen', () => {
  it.each([
    [{ data: { message: 'Saved' } }, undefined, 'Saved'],
    [{ message: 'Done' }, undefined, 'Done'],
    [{ data: {} }, 'Fallback', 'Fallback'],
    [{ data: { message: { a: 1 } } }, undefined, '{"a":1}'],
  ])('%j with fallback %j shows %j', (res, fallback, text) => {
    const notify = vi.fn()
    recorded({ notify }).api.parseThen(res, fallback)
    expect(notify).toHaveBeenCalledWith(text)
  })

  it('does nothing without anybody to notify', () => {
    expect(() => recorded().api.parseThen({ data: {} })).not.toThrow()
  })
})
