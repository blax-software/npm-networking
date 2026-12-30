// The built package, loaded by plain Node the way an app loads it.
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const root = fileURLToPath(new URL('..', import.meta.url))
const manifest = JSON.parse(readFileSync(root + 'package.json', 'utf8'))

const sources: Record<string, () => Promise<object>> = {
  '.': () => import('../src/index'),
  './vue': () => import('../src/vue'),
  './nuxt': () => import('../src/nuxt'),
  './axios': () => import('../src/api-axios'),
  './i18n': () => import('../src/i18n'),
}

const node = (type: string, code: string): string[] =>
  JSON.parse(execFileSync(process.execPath, [`--input-type=${type}`, '-e', code], { cwd: root, encoding: 'utf8' }))

describe('built package', () => {
  it('has a source for every entry point', () => {
    expect(Object.keys(manifest.exports)).toEqual(Object.keys(sources))
  })

  it.each(Object.keys(sources))('%s loads in ESM and CommonJS with every export', async (entry) => {
    const name = JSON.stringify(manifest.name + entry.slice(1))
    const names = Object.keys(await sources[entry]()).sort()
    expect(node('module', `console.log(JSON.stringify(Object.keys(await import(${name})).sort()))`)).toEqual(names)
    // A module with nothing but a default export is that value in CommonJS.
    const required = names.join() === 'default' ? Object.keys((await sources[entry]() as any).default).sort() : names
    expect(node('commonjs', `console.log(JSON.stringify(Object.keys(require(${name})).sort()))`)).toEqual(required)
    expect(existsSync(root + manifest.exports[entry].types)).toBe(true)
  })
})
