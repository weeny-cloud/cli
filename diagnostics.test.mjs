import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { test } from 'node:test'

const cli = fileURLToPath(new URL('./cli.mjs', import.meta.url))
const version = JSON.parse(readFileSync(new URL('./package.json', import.meta.url))).version
const machineId = '11111111-2222-4333-8444-555555555555'

test('records the push failure stage and client version without transmitting command output or arguments', t => {
  const dir = mkdtempSync(join(tmpdir(), 'weeny-diagnostic-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const profile = join(dir, 'profile')
  const output = join(dir, 'event.json')
  const source = join(dir, 'private-source-path')
  mkdirSync(source)
  mkdirSync(join(profile, 'ssh'), { recursive: true })
  writeFileSync(join(profile, 'ssh', 'weeny_ed25519'), 'key fixture')
  writeFileSync(join(profile, 'credentials.json'), JSON.stringify({ token: 'private-token', apiBase: 'http://127.0.0.1:3123' }))
  const preload = join(dir, 'fixture.mjs')
  writeFileSync(preload, `
    import childProcess from 'node:child_process'
    import { syncBuiltinESMExports } from 'node:module'
    import { writeFileSync } from 'node:fs'
    import assert from 'node:assert/strict'
    globalThis.fetch = async (url, options) => {
      assert.equal(options.headers.Authorization, 'Bearer private-token')
      if (url.endsWith('/api/cli-diagnostics')) {
        writeFileSync(process.env.DIAGNOSTIC_OUTPUT, options.body)
        return new Response(null, { status: Number(process.env.DIAGNOSTIC_STATUS) })
      }
      assert.ok(url.endsWith('/api/machines'))
      return Response.json({ machines: [{ id: '${machineId}', name: 'private-server', status: 'running', reachable: 'tunnel' }],
        cliDiagnostics: process.env.FIXTURE_MODE === 'old-control' ? undefined : 1 })
    }
    const runChild = childProcess.execFileSync
    childProcess.execFileSync = (cmd, args, options) => {
      assert.equal(cmd, 'ssh')
      assert.equal(args.at(-1), 'weeny _deploy-begin sample')
      if (process.env.FIXTURE_MODE === 'ssh-stderr')
        return runChild(process.execPath, ['-e', 'console.error("private SSH output"); process.exit(255)'], options)
      if (process.env.FIXTURE_MODE === 'bad-reply') return 'cropped .json containing private-internal-output'
      if (process.env.FIXTURE_MODE === 'old-server')
        throw Object.assign(Error('remote failure'), { status: 1, stderr: 'unknown command: _deploy-begin\\n' })
      throw Object.assign(Error('private exception'), { status: 255, stderr: 'private-internal-output: connection timed out\\n' })
    }
    syncBuiltinESMExports()
  `)
  const baseEnv = { ...process.env, CI: 'true', WEENY_ENV: 'staging', WEENY_API: 'http://127.0.0.1:3123',
    WEENY_CONFIG_DIR: profile, DIAGNOSTIC_OUTPUT: output }
  delete baseEnv.WEENY_TOKEN
  const run = (mode, status = 503, flags = []) => spawnSync(process.execPath,
    ['--import', pathToFileURL(preload).href, cli, 'push', source, 'sample', ...flags, '--', 'private-argument'],
    { env: { ...baseEnv, FIXTURE_MODE: mode, DIAGNOSTIC_STATUS: String(status) }, encoding: 'utf8', timeout: 5000 })

  for (const [mode, reason, message] of [
    ['timeout', 'ssh_timeout', /SSH failed before the upload/],
    ['bad-reply', 'invalid_reply', /server returned an invalid response/],
    ['old-server', 'protocol_unsupported', /server CLI does not support push/],
  ]) {
    const result = run(mode)
    assert.equal(result.status, 1, result.stderr)
    assert.match(result.stderr, message)
    const raw = readFileSync(output, 'utf8')
    const fields = JSON.parse(raw)
    assert.match(result.stderr, new RegExp(fields.attemptId))
    assert.match(result.stderr, /diagnostic not confirmed/)
    assert.equal(fields.clientVersion, version)
    assert.equal(fields.reason, reason)
    assert.equal(fields.phase, 'deploy_begin')
    assert.equal(fields.operation, 'push')
    assert.equal(fields.transport, 'relay')
    assert.equal(fields.machineId, machineId)
    assert.equal(fields.ci, true)
    if (mode === 'timeout') assert.equal(fields.sshExit, 255)
    assert.doesNotMatch(raw, /private-|sample|cropped/)
  }
  rmSync(output)
  const old = run('old-control')
  assert.equal(old.status, 1, old.stderr)
  assert.match(old.stderr, /diagnostic not confirmed/)
  assert.throws(() => readFileSync(output), { code: 'ENOENT' })

  const accepted = run('timeout', 204)
  assert.equal(accepted.status, 1, accepted.stderr)
  assert.match(accepted.stderr, new RegExp(JSON.parse(readFileSync(output, 'utf8')).attemptId))
  assert.doesNotMatch(accepted.stderr, /diagnostic not confirmed/)

  for (const status of [204, 429]) {
    const result = run('ssh-stderr', status, ['--json'])
    assert.equal(result.status, 1, result.stderr)
    const { error } = JSON.parse(result.stderr)
    assert.equal(error.attemptId, JSON.parse(readFileSync(output, 'utf8')).attemptId)
    assert.equal(error.diagnosticConfirmed, status === 204)
    assert.match(error.message, /SSH failed before the upload/)
    assert.doesNotMatch(result.stderr, /private SSH output/)
  }
})
