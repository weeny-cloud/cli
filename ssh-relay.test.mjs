import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

async function runRelay({ keepInputOpen, interrupted = false }) {
  const profile = mkdtempSync(join(tmpdir(), 'weeny-ssh-relay-'))
  try {
    const api = 'http://127.0.0.1:3123'
    const preload = join(profile, 'preload.mjs')
    const loader = join(profile, 'loader.mjs')
    const websocket = join(profile, 'websocket.mjs')
    const diagnostic = join(profile, 'diagnostic.json')
    const parentAttemptId = '11111111-2222-4333-8444-555555555555'
    writeFileSync(join(profile, 'credentials.json'), JSON.stringify({ token: 'fixture-token', apiBase: api }))
    writeFileSync(websocket, `
import { EventEmitter } from 'node:events'
export class WebSocket extends EventEmitter {
  constructor() {
    super()
    setImmediate(() => {
      this.emit('open')
      if (!${keepInputOpen}) this.finish()
    })
  }
  send() {
    this.bufferedAmount = 2 * 1024 * 1024
    setImmediate(() => this.finish())
  }
  finish() {
    this.emit('message', Buffer.from('ssh command output\\n'))
    this.emit('close', ${interrupted ? 1006 : 1000})
  }
  close() {}
}
`)
    writeFileSync(loader, `
export async function resolve(specifier, context, nextResolve) {
  if (specifier === 'ws') {
    return { url: new URL('./websocket.mjs', import.meta.url).href, shortCircuit: true }
  }
  return nextResolve(specifier, context)
}
`)
    writeFileSync(preload, `
import assert from 'node:assert/strict'
import { register } from 'node:module'
import { writeFileSync } from 'node:fs'
register('./loader.mjs', import.meta.url)
globalThis.fetch = async (url, options) => {
  if (url.endsWith('/api/cli-diagnostics')) {
    writeFileSync(${JSON.stringify(diagnostic)}, options.body)
    return new Response(null, { status: 204 })
  }
  assert.equal(url, ${JSON.stringify(api + '/api/machines')})
  return Response.json({ machines: [{ id: 'fixture', sshHostname: 'fixture.example', tunnelSecret: 'fixture' }], cliDiagnostics: 1 })
}
// Model an OS pipe that accepts a write asynchronously.
const write = process.stdout.write.bind(process.stdout)
process.stdout.write = chunk => {
  setImmediate(() => write(chunk))
  return false
}
`)
    const env = { ...process.env, WEENY_ENV: 'staging', WEENY_API: api, WEENY_CONFIG_DIR: profile, WEENY_PARENT_ATTEMPT_ID: parentAttemptId }
    delete env.WEENY_TOKEN
    delete env.WEENY_SSH_KEY_FILE
    delete env.WEENY_KNOWN_HOSTS_FILE
    const cli = fileURLToPath(new URL('./cli.mjs', import.meta.url))
    const child = spawn(process.execPath, ['--import', pathToFileURL(preload).href, cli, '_relay', 'fixture'], {
      env, stdio: ['pipe', 'pipe', 'pipe'], timeout: 5000,
    })
    let stdout = '', stderr = ''
    child.stdout.setEncoding('utf8').on('data', chunk => { stdout += chunk })
    child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk })
    child.stdin.on('error', error => { stderr += error.message })
    if (keepInputOpen) child.stdin.write('outbound SSH data')
    else child.stdin.end()
    const [status, signal] = await once(child, 'close')
    assert.equal(stdout, 'ssh command output\n')
    assert.equal(signal, null, `Relay terminated by ${signal}\n${stderr}`)
    assert.equal(status, 0, stderr)
    if (interrupted) {
      const raw = readFileSync(diagnostic, 'utf8')
      const fields = JSON.parse(raw)
      assert.equal(fields.parentAttemptId, parentAttemptId)
      assert.equal(fields.phase, 'relay_stream')
      assert.equal(fields.reason, 'relay_closed')
      assert.equal(fields.relayStatus, 1006)
      assert.equal(fields.sentBytes, Buffer.byteLength('outbound SSH data'))
      assert.equal(fields.receivedBytes, Buffer.byteLength('ssh command output\n'))
      assert.doesNotMatch(raw, /outbound SSH data|ssh command output/)
    } else {
      assert.throws(() => readFileSync(diagnostic), { code: 'ENOENT' })
    }
  } finally {
    rmSync(profile, { recursive: true, force: true })
  }
}

test('the SSH relay flushes queued output after the WebSocket closes', async () => {
  await runRelay({ keepInputOpen: false })
})

test('the SSH relay flushes output and exits with stdin still open under backpressure', async () => {
  await runRelay({ keepInputOpen: true })
})

test('an abnormal close records byte counts and correlates the relay with its parent invocation', async () => {
  await runRelay({ keepInputOpen: true, interrupted: true })
})
