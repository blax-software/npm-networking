import { createRenderer, isRef, watch } from 'vue'
import { describe, expect, it, vi } from 'vitest'
import { createVueWsClient, useApiClient, useWsClient, useWsListener, useWsListenOnce } from '../src/vue'
import { FakeWS, sleep, testConfig, useFakeServer, within } from './fake-socket'

useFakeServer()

const { createApp } = createRenderer<any, any>({
  createElement: () => ({}), createText: () => ({}), createComment: () => ({}),
  insert() {}, remove() {}, patchProp() {}, setText() {}, setElementText() {},
  parentNode: () => null, nextSibling: () => null,
})

/** Run `setup` in a mounted component. Returns its result and the unmount. */
function mount<T>(setup: () => T): [T, () => void] {
  let result!: T
  const app = createApp({ setup() { result = setup(); return () => null } })
  app.mount({})
  return [result, () => app.unmount()]
}

const online = async () => {
  const ws = createVueWsClient(testConfig())
  ws.setAppReady()
  await within(ws.connect())
  await sleep(5)
  const push = (data: any, channel = 'websocket') => FakeWS.sockets[0].push({ event: 'news', data, channel })
  return { ws, push }
}

describe('Vue client', () => {
  it.each([['createVueWsClient', createVueWsClient], ['useWsClient', useWsClient]])('%s: the state is reactive', async (_, create) => {
    const ws = create(testConfig())
    const seen: boolean[] = []
    expect(isRef(ws.is_setup)).toBe(true)
    watch(ws.is_setup as any, (v: boolean) => seen.push(v), { flush: 'sync' })
    ws.setAppReady()
    await within(ws.connect())
    await sleep(5)
    FakeWS.sockets[0].drop()
    expect(seen).toEqual([true, false])
    ws.destroy()
  })

  it.each(['listenWhileMounted', 'useWsListener'])('%s listens on its channel until the component unmounts', async (name) => {
    const { ws, push } = await online()
    const heard = vi.fn()
    const [, unmount] = mount(() =>
      name === 'useWsListener' ? useWsListener(ws, 'news', 'room', heard) : ws.listenWhileMounted('news', 'room', heard))
    push(1, 'room')
    push(2)
    unmount()
    push(3, 'room')
    expect(heard.mock.calls).toEqual([[1]])
    ws.destroy()
  })

  it('both can be turned off before that', async () => {
    const { ws, push } = await online()
    const heard = vi.fn()
    const [offs, unmount] = mount(() => [ws.listenWhileMounted('news', null, heard), useWsListener(ws, 'news', null, heard)])
    offs.forEach((off) => off())
    push(1)
    expect(heard).not.toHaveBeenCalled()
    unmount()
    ws.destroy()
  })

  it.each(['listenOnceWhileMounted', 'useWsListenOnce'])('%s resolves once, and never after an unmount', async (name) => {
    const { ws, push } = await online()
    const once = () => (name === 'useWsListenOnce' ? { p: useWsListenOnce(ws, 'news') } : { p: ws.listenOnceWhileMounted('news') })
    const [first, unmountFirst] = mount(once)
    const [second, unmountSecond] = mount(once)
    unmountSecond()
    push(1)
    push(2)
    expect(await within(first.p)).toBe(1)
    expect(await within(second.p, 50)).toBe('PENDING')
    unmountFirst()
    ws.destroy()
  })

  it('useApiClient builds an api client', () => {
    expect(useApiClient({ serverUrl: 'https://api.example.com' }).getBackendUrl()).toBe('https://api.example.com/')
  })
})
