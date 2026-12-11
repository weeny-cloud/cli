import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { browserLogin } from './device-login.mjs'

const cli = fileURLToPath(new URL('./cli.mjs', import.meta.url))
const deviceCode = 'a'.repeat(43)
const token = 'weeny_' + 'b'.repeat(43)
const email = 'browser@example.test'

async function fixture(t, answer) {
  const dir = await mkdtemp(join(tmpdir(), 'weeny-cli-device-test-'))
  const requests = []
  const server = createServer(async (request, response) => {
    const buffers = []
    for await (const chunk of request) buffers.push(chunk)
    const body = Buffer.concat(buffers).toString()
    const input = request.headers['content-type']?.startsWith('application/json')
      ? (body && JSON.parse(body)) : Object.fromEntries(new URLSearchParams(body))
    requests.push({ path: request.url, input, authorization: request.headers.authorization })
    const reply = answer(request.url, requests, origin)
    if (!reply) return // An unanswered poll represents a stalled connection.
    const [status, result] = reply
    response.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(result))
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const origin = `http://127.0.0.1:${server.address().port}`
  t.after(async () => {
    server.close()
    server.closeAllConnections()
    await rm(dir, { recursive: true, force: true })
  })
  return { dir, requests, origin, async run(...args) {
    const env = { ...process.env, CI: '1', WEENY_ENV: 'staging', WEENY_API: origin, WEENY_CONFIG_DIR: dir }
    delete env.WEENY_TOKEN
    delete env.WEENY_ACCOUNT
    const child = spawn(process.execPath, [cli, ...args], { env, timeout: 10_000 })
    let stdout = '', stderr = ''
    child.stdout.setEncoding('utf8').on('data', text => { stdout += text })
    child.stderr.setEncoding('utf8').on('data', text => { stderr += text })
    const [code] = await once(child, 'close')
    return { code, stdout, stderr }
  } }
}

function grant(origin) {
  return { device_code: deviceCode, user_code: 'ABCD-EFGH', verification_uri: origin + '/oauth/device', expires_in: 30, interval: 1 }
}

test('bare login works headlessly, waits for approval and stores credentials for another command', async t => {
  const f = await fixture(t, (path, requests, origin) => {
    if (path === '/oauth/device/code') return [200, grant(origin)]
    if (path === '/oauth/token' && requests.length === 2) return [400, { error: 'authorization_pending' }]
    if (path === '/oauth/token') return [200, { access_token: token, token_type: 'Bearer', email }]
    if (path === '/api/accounts') return [200, { accounts: [{ id: 'test', name: 'Test' }] }]
    return [404, {}]
  })
  const result = await f.run('login', '--label', 'agent-profile')
  assert.equal(result.code, 0, result.stderr)
  assert.match(result.stderr, /\/oauth\/device and enter ABCD-EFGH/)
  assert.ok(!result.stderr.includes(deviceCode))
  assert.ok(result.stdout.includes(`signed in as ${email}`))
  assert.equal(f.requests.length, 3) // Sign-in needs no post-approval account lookup.
  assert.deepEqual(f.requests[0].input, { client_id: 'weeny-cli', label: 'agent-profile' })
  assert.deepEqual(f.requests[2].input, {
    grant_type: 'urn:ietf:params:oauth:grant-type:device_code', client_id: 'weeny-cli', device_code: deviceCode,
  })
  assert.equal(f.requests[2].authorization, undefined)
  assert.deepEqual(JSON.parse(await readFile(join(f.dir, 'credentials.json'), 'utf8')), { token, email, apiBase: f.origin })
  const next = await f.run('accounts', '--json')
  assert.equal(next.code, 0, next.stderr)
  assert.equal(f.requests.at(-1).authorization, 'Bearer ' + token)
})

test('login rejects verification links outside the API and offers email sign-in on older servers', async t => {
  const unwanted = await fixture(t, () => [200, grant('https://untrusted.example.test')])
  const rejected = await unwanted.run('login')
  assert.equal(rejected.code, 1)
  assert.match(rejected.stderr, /invalid browser sign-in details/)
  assert.doesNotMatch(rejected.stderr, /untrusted\.example/)
  assert.equal(unwanted.requests.length, 1)
  await assert.rejects(readFile(join(unwanted.dir, 'credentials.json')), { code: 'ENOENT' })

  const older = await fixture(t, () => [404, {}])
  const fallback = await older.run('login')
  assert.equal(fallback.code, 1)
  assert.match(fallback.stderr, /login --email YOUR_EMAIL/)
  assert.equal(older.requests.length, 1)
})

test('polling retains an approval request across a timeout and a temporary upstream failure', async t => {
  const f = await fixture(t, (path, requests, origin) => {
    if (path === '/oauth/device/code') return [200, grant(origin)]
    if (requests.length === 2) return null
    if (requests.length === 3) return [503, { statusMessage: 'Temporarily unavailable' }]
    return [200, { access_token: token, token_type: 'Bearer', email }]
  })
  const timeout = AbortSignal.timeout.bind(AbortSignal)
  let requestsMade = 0
  t.mock.method(AbortSignal, 'timeout', duration => timeout(++requestsMade === 2 ? 100 : duration))
  let instructions = 0
  assert.deepEqual(await browserLogin(f.origin, 'fixture', () => { instructions++ }), { token, email })
  assert.equal(instructions, 1)
  assert.deepEqual(f.requests.slice(1).map(({ input }) => input.device_code), Array(3).fill(deviceCode))
})
