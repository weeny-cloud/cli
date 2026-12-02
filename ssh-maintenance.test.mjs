import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { once } from 'node:events'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer as http } from 'node:http'
import { createServer as https } from 'node:https'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'

const exec = promisify(execFile)
const cli = fileURLToPath(new URL('./cli.mjs', import.meta.url))
const pem = fileURLToPath(new URL('./test-fixtures/local-proxy.pem', import.meta.url))

test('a move is explained before SSH setup and if it starts during the relay handshake', async t => {
  async function listen(server) {
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    t.after(() => server.close())
    return '127.0.0.1:' + server.address().port
  }
  let relayRequests = 0
  let marked = true
  const tls = readFileSync(pem)
  const relay = await listen(https({ key: tls, cert: tls }, (_req, res) => {
    relayRequests++
    res.writeHead(503, marked ? { 'x-weeny-maintenance-reason': 'host_transfer' } : {}).end()
  }))
  const machine = { id: 'fixture', name: 'fixture', status: 'resizing', maintenanceReason: 'host_transfer',
    reachable: 'tunnel', sshHostname: relay, tunnelSecret: 'fixture-secret' }
  const api = 'http://' + await listen(http((req, res) => {
    assert.equal(req.url, '/api/machines')
    res.setHeader('content-type', 'application/json')
    res.end(JSON.stringify({ machines: [machine] }))
  }))
  const profile = mkdtempSync(join(tmpdir(), 'weeny-move-message-'))
  t.after(() => rmSync(profile, { recursive: true, force: true }))
  writeFileSync(join(profile, 'credentials.json'), JSON.stringify({ token: 'fixture', apiBase: api }))
  const env = { PATH: process.env.PATH, WEENY_ENV: 'staging', WEENY_API: api, WEENY_CONFIG_DIR: profile, NODE_EXTRA_CA_CERTS: pem }
  async function failure(args) {
    const error = await exec(process.execPath, [cli, ...args], { env, timeout: 5000 }).then(() => assert.fail('expected failed SSH'), error => error)
    assert.equal(error.code, 1, error.stderr)
    return error.stderr
  }
  const notice = /moving to a new host\. Your command did not run\. Retry in about a minute/
  assert.match(await failure(['ssh', '--server', 'fixture', '--', 'true']), notice)
  assert.equal(relayRequests, 0)
  delete machine.maintenanceReason
  assert.match(await failure(['ssh', '--server', 'fixture']), /status: resizing/)
  machine.status = 'running'
  assert.match(await failure(['_relay', 'fixture']), notice)
  marked = false
  assert.match(await failure(['_relay', 'fixture']), /tunnel HTTP 503/)
  assert.equal(relayRequests, 2)
})
