import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { test } from 'node:test'
import { post } from '../src/main/mcp/bridge.ts'
import { retried, within } from '../src/shared/within.ts'

const never = () => new Promise<string>(() => {})

test('what never answers ends in its time, with a clear error', async () => {
  const t0 = Date.now()
  await assert.rejects(within(never(), 50, 'too slow'), /too slow/)
  assert.ok(Date.now() - t0 < 1000)
  assert.equal(await within(Promise.resolve(1), 50, 'x'), 1)
})

test('a capture that hangs once is asked again', async () => {
  let n = 0
  assert.equal(await retried(() => (++n === 1 ? never() : Promise.resolve('png')), { times: 3, ms: 30, text: 'slow' }), 'png')
  assert.equal(n, 2)
  n = 0
  await assert.rejects(retried(() => (n++, never()), { times: 3, ms: 20, text: 'slow' }), /slow/)
  assert.equal(n, 3)
})

test('the bridge carries the token, the body and the answer; a broken answer is an error', async () => {
  const server = createServer((req, res) => {
    let b = ''
    req.on('data', (d) => (b += d))
    req.on('end', () => res.end(req.url === '/bad' ? 'no' : JSON.stringify({ token: req.headers['x-cm2-token'], got: JSON.parse(b) })))
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  assert.deepEqual(await post(url, 'tok', { a: 'perché ✓' }), { token: 'tok', got: { a: 'perché ✓' } })
  await assert.rejects(post(url + '/bad', 'tok', {}), /did not answer/)
  server.close()
  await assert.rejects(post(url, 'tok', {}))
})
