import assert from 'node:assert/strict'
import test from 'node:test'
import config from '../vite.config.ts'

test('dev server binds to loopback instead of every network interface', () => {
  const server = typeof config === 'function' ? undefined : config.server
  assert.equal(server?.host, '127.0.0.1')
})

test('dev server keeps port 5173 so the origin allowlist stays valid', () => {
  const server = typeof config === 'function' ? undefined : config.server
  assert.equal(server?.strictPort, true)
})
