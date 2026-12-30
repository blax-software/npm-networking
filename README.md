# @blax-software/networking

Framework-agnostic API and WebSocket client library with optional Vue, Nuxt, and axios adapters.

## Features

- **Zero required dependencies** — core uses native `fetch` and `WebSocket`
- **Tree-shakeable** — import only what you need
- **SSR-safe** — server detection with automatic no-op stubs
- **Framework adapters** — Vue `ref()` reactivity, Nuxt auto-config, axios compatibility
- **TypeScript-first** — Full type coverage with `.d.ts` exports

## Install

```bash
npm install @blax-software/networking

# Optional peer dependencies:
npm install vue          # for /vue and /nuxt entry points
npm install axios        # for /axios adapter
```

## Quick Start

### Vanilla / React / Any framework

```typescript
import { createApiClient, createWsClient } from '@blax-software/networking'

const api = createApiClient({
  serverUrl: 'https://api.example.com',
})

const ws = createWsClient({
  url: 'wss://api.example.com/app/ws',
  getAuthToken: () => api.bearerToken,
})

// REST
const users = await api.get('users')

// WebSocket
await ws.connect()
ws.setAppReady()
const result = await ws.send('user.profile', { id: 123 })

// Listen for events — returns an unsubscribe function
const off = ws.listen('chat.message', null, (data) => {
  console.log('New message:', data)
})
// Call off() to stop listening (works with React useEffect cleanup, etc.)
```

### Vue 3

```typescript
import { useApiClient, useWsClient, useWsListener } from '@blax-software/networking/vue'

const api = useApiClient({
  serverUrl: 'https://api.example.com',
})

const ws = useWsClient({
  url: 'wss://api.example.com/app/ws',
  getAuthToken: () => api.bearerToken,
})

// ws.is_setup, ws.is_opened etc. are Vue refs
watch(ws.is_setup, (ready) => {
  if (ready) console.log('WebSocket ready')
})

// Auto-cleanup on component unmount
useWsListener(ws, 'notifications.new', null, (data) => {
  console.log('Notification:', data)
})
```

### Nuxt 3

```typescript
// plugins/networking.client.ts
import { createFromNuxtConfig } from '@blax-software/networking/nuxt'

export default defineNuxtPlugin(() => {
  const { api, ws } = createFromNuxtConfig()

  // Optional: store bearer, connect WS, etc.
  api.setBearer(localStorage.getItem('bearerToken') ?? '')
  ws.connect()
  ws.setAppReady()

  return { provide: { api, ws } }
})
```

Reads these keys from `useRuntimeConfig().public`:

| Key                   | Description                   |
|-----------------------|-------------------------------|
| `SERVER_URL`          | REST API base URL             |
| `SERVER_URL_INTERNAL` | Internal URL for SSR requests |
| `WEBS_URL`            | WebSocket hostname            |
| `WS_PROTOCOL`         | `'wss'` or `'ws'`             |

### With axios

```typescript
import { createApiClient } from '@blax-software/networking'
import { createAxiosAdapter } from '@blax-software/networking/axios'
import axios from 'axios'

const axiosInstance = axios.create({
  baseURL: 'https://api.example.com',
  withCredentials: true,
})

const api = createApiClient({
  serverUrl: 'https://api.example.com',
  http: createAxiosAdapter(axiosInstance),
})
```

## API Reference

### `createApiClient(config: ApiClientConfig): ApiClient`

| Config            | Type                       | Default          | Description                            |
|-------------------|----------------------------|------------------|----------------------------------------|
| `serverUrl`       | `string \| () => string`   | **required**     | Base URL for HTTP requests             |
| `ssrServerUrl`    | `string \| () => string`   | —                | Alternate URL for server-side requests |
| `http`            | `HttpAdapter`              | `fetchAdapter`   | HTTP adapter (fetch, axios, custom)    |
| `notify`          | `NotifyFn`                 | —                | Notification callback for errors       |
| `storage`         | `StorageAdapter`           | `browserStorage` | Token persistence adapter              |
| `storageKey`      | `string`                   | `'bearerToken'`  | Storage key for the bearer token       |
| `timeout`         | `number`                   | `10000`          | Request timeout in ms                  |
| `withCredentials` | `boolean`                  | `true`           | Include cookies in requests            |
| `retryOn503`      | `boolean`                  | `true`           | Auto-retry on HTTP 503                 |
| `apiPrefix`       | `string`                   | `'api/'`         | Prefix prepended to relative paths     |
| `isServer`        | `boolean \| () => boolean` | `false`          | Whether running on the server (SSR)    |

**ApiClient methods:**

| Method                          | Returns                 | Description                            |
|---------------------------------|-------------------------|----------------------------------------|
| `get(path, params?)`            | `Promise<HttpResponse>` | GET request                            |
| `post(path, data?, headers?)`   | `Promise<HttpResponse>` | POST request                           |
| `put(path, data?)`              | `Promise<HttpResponse>` | PUT request                            |
| `delete(path, headers?)`        | `Promise<HttpResponse>` | DELETE request                         |
| `patch(path, data?)`            | `Promise<HttpResponse>` | PATCH request                          |
| `csrf(path?)`                   | `Promise<HttpResponse>` | Fetch CSRF cookie                      |
| `setBearer(token \| null)`      | `void`                  | Set the auth token (pass `null` to clear) |
| `bearerToken`                   | `string` *(getter)*     | Current auth token                     |
| `loadBearerFromStorage()`       | `string \| null`        | Load the token from the storage adapter |
| `getBackendUrl()`               | `string`                | Resolve current server base URL        |
| `clientAsset(path)`             | `string`                | Build a backend asset URL              |
| `cleanseUrl(url)`               | `string`                | Normalize a URL/path                   |
| `parseError(error)`             | `never`                 | Extract error, notify, and re-throw    |
| `parseThen(response, msg?)`     | `void`                  | Show the response's message as a success notification |
| `configure(partial)`            | `void`                  | Update config at runtime               |

### `createWsClient(config: WsClientConfig, createRef?): WsClient`

| Config              | Type                       | Default       | Description                                |
|---------------------|----------------------------|---------------|--------------------------------------------|
| `url`               | `string \| () => string`   | **required**  | Full WebSocket URL                         |
| `getAuthToken`      | `() => string \| null`     | —             | Auth token getter for channel subscription |
| `notify`            | `NotifyFn`                 | —             | Connection state notifications             |
| `translate`         | `TranslateFn`              | —             | Translation function for notification text. A result equal to the key counts as missing, and the English fallback shows (≥ 0.4.0) |
| `defaultChannel`    | `string`                   | `'websocket'` | Default channel name                       |
| `heartbeatInterval` | `number`                   | `20000`       | Ping interval (ms)                         |
| `reconnectDelay`    | `number`                   | `3000`        | Delay before reconnect attempt (ms)        |
| `autoReconnect`     | `boolean`                  | `true`        | Auto-reconnect on disconnect               |
| `rejectOnDisconnect` | `boolean`                | `false`       | Reject in-flight sends with `{ code: 'connection_lost' }` when their socket closes (≥ 0.3.2) |
| `sendTimeout`        | `number` (ms)            | `0` (off)     | Reject sends the server has not answered in time with `{ code: 'timeout' }`; per call: `send(e, d, ch, { timeout })` (≥ 0.3.3) |
| `isServer`          | `boolean \| () => boolean` | `false`       | Returns safe no-op stub when true          |
| `isNativePlatform`  | `boolean \| () => boolean` | `false`       | Suppresses browser-only notifications      |

**WsClient methods:**

| Method                                    | Returns                      | Description                              |
|-------------------------------------------|------------------------------|------------------------------------------|
| `connect(force?)`                         | `Promise<WebSocket \| void>` | Open socket connection                   |
| `send(event, data?, channel?, progress?)` | `Promise<T>`                 | Send event, await response. `progress` is a callback or `{ progress, timeout }` |
| `listen(event, channel, callback)`        | `() => void`                 | Listen for event, returns unsubscribe fn |
| `listenOnce(event, channel?)`             | `Promise<any>`               | Resolve on next occurrence               |
| `setAppReady()`                           | `void`                       | Unblock gated `send()` calls             |
| `resetConnection()`                       | `void`                       | Force channels to re-subscribe           |
| `destroy()`                               | `void`                       | Close and clean up everything            |

**Reactive state (Vue refs when using vue/nuxt adapters, plain objects otherwise):**

| Property                   | Type                   | Description                 |
|----------------------------|------------------------|-----------------------------|
| `is_opened`                | `ReactiveRef<boolean>` | Socket is open              |
| `is_setup`                 | `ReactiveRef<boolean>` | Default channel established |
| `is_connecting_socket`     | `ReactiveRef<boolean>` | Connection in progress      |
| `is_after_lost_connection` | `ReactiveRef<boolean>` | Had a connection loss       |

## Translations

The client's own texts (connection lost/restored, request timeout/lost) use the keys
`websocket.connectionlost`, `websocket.connectionrestored`, `websocket.requesttimeout` and
`websocket.requestlost`, looked up through `translate`. The package ships them in en, de, es, fr,
it, ja, nl, pl, tr and uk as `@blax-software/networking/i18n`, and registers that module through
the `"blax-i18n"` field of its package.json, so an app built with
[`@blax-software/i18n`](https://www.npmjs.com/package/@blax-software/i18n) picks them up with
`blax-i18n build --packages auto`. Apps that merge messages at runtime pass it in themselves:

```ts
import networking from '@blax-software/networking/i18n'
mergeMessages(locales, pages, { packages: [networking] })
```

Then wire `translate` to your i18n instance, e.g. `translate: (key) => i18n.global.t(key)`.
An app string with the same key overrides the shipped one.

## Storage Adapters

```typescript
import { browserStorage, memoryStorage } from '@blax-software/networking'

// Default — uses localStorage (safe for SSR, returns null on errors)
const api1 = createApiClient({ serverUrl: '...', storage: browserStorage })

// In-memory — for SSR, tests, or environments without localStorage
const api2 = createApiClient({ serverUrl: '...', storage: memoryStorage() })
```

## Maintainer

Maintained by [Blax Software](https://www.blax.at/nuxt), a software practice in Austria. Bugs and pull requests go to this repository; for project work, write to office@blax.at.

## License

MIT

## Star History

<a href="https://www.star-history.com/?repos=blax-software%2Fnpm-networking&type=date&legend=top-left">
 <picture>
   <source media="(prefers-color-scheme: dark)" srcset="https://api.star-history.com/chart?repos=blax-software/npm-networking&type=date&theme=dark&legend=top-left" />
   <source media="(prefers-color-scheme: light)" srcset="https://api.star-history.com/chart?repos=blax-software/npm-networking&type=date&legend=top-left" />
   <img alt="Star History Chart" src="https://api.star-history.com/chart?repos=blax-software/npm-networking&type=date&legend=top-left" />
 </picture>
</a>
