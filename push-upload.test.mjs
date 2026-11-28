import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

test('Windows cmd.exe treats the old single-quoted ssh executable name literally', {
  skip: process.platform !== 'win32' && 'requires native Windows cmd.exe',
}, () => {
  const run = command => spawnSync(command, {
    shell: process.env.ComSpec || 'cmd.exe', encoding: 'utf8', timeout: 10000, windowsHide: true,
  })

  const unquoted = run('echo archive | ssh -V')
  assert.ifError(unquoted.error)
  assert.equal(unquoted.status, 0, unquoted.stderr)
  assert.match(unquoted.stderr, /OpenSSH/i)

  const legacy = run("echo archive | 'ssh' -V")
  assert.ifError(legacy.error)
  assert.notEqual(legacy.status, 0)
  assert.match(legacy.stderr, /'ssh'/i)
})

test('push without rsync streams the archive from paths with spaces and checks both exit codes', t => {
  const temp = mkdtempSync(join(tmpdir(), 'weeny-push-'))
  t.after(() => rmSync(temp, { recursive: true, force: true }))
  const profile = join(temp, 'CLI profile')
  const source = join(temp, 'source files')
  const api = 'http://127.0.0.1:3123'
  mkdirSync(join(profile, 'ssh'), { recursive: true })
  writeFileSync(join(profile, 'ssh', 'weeny_ed25519'), 'fixture-private-key')
  writeFileSync(join(profile, 'credentials.json'), JSON.stringify({ token: 'test-token', apiBase: api }))
  mkdirSync(source)
  const files = { 'server.js': 'console.log("hello")\n', 'payload.bin': Buffer.from([0, 255, 128, 13, 10]), '.env': 'local only' }
  for (const [name, data] of Object.entries(files)) writeFileSync(join(source, name), data)
  writeFileSync(join(source, '.gitignore'), '.env\n')
  for (const directory of ['.git', 'node_modules']) {
    mkdirSync(join(source, directory))
    writeFileSync(join(source, directory, 'excluded.txt'), 'excluded')
  }

  const env = { ...process.env, CI: '1', WEENY_ENV: 'staging', WEENY_API: api, WEENY_CONFIG_DIR: profile }
  delete env.WEENY_TOKEN; delete env.WEENY_SSH_KEY_FILE; delete env.WEENY_KNOWN_HOSTS_FILE
  const run = (name, options = [], failure = '') => {
    const destination = join(temp, name)
    mkdirSync(destination)
    const result = spawnSync(process.execPath, [
      '--import', new URL('./test-fixtures/push-upload.mjs', import.meta.url).href,
      fileURLToPath(new URL('./cli.mjs', import.meta.url)), 'push', source, 'demo', ...options, '--', 'node', 'server.js',
    ], { env: { ...env, WEENY_TEST_DESTINATION: destination, WEENY_TEST_UPLOAD_FAILURE: failure }, encoding: 'utf8', timeout: 15000 })
    assert.ifError(result.error)
    return { ...result, destination }
  }

  for (const [name, options] of [['normal upload', []], ['upload all', ['--all']]]) {
    const result = run(name, options)
    assert.equal(result.status, 0, result.stderr)
    assert.match(result.stdout, /deployment finalized/)
    assert.equal(readFileSync(join(result.destination, 'server.js'), 'utf8'), files['server.js'])
    assert.deepEqual(readFileSync(join(result.destination, 'payload.bin')), files['payload.bin'])
    for (const name of ['.git', 'node_modules']) assert.ok(!existsSync(join(result.destination, name)))
    assert.equal(existsSync(join(result.destination, '.env')), options.includes('--all'))
    assert.equal(result.stderr.includes('tar reads .gitignore as tar patterns'), !options.includes('--all'))
  }

  for (const [program, status] of [['tar', 2], ['ssh', 255]]) {
    const result = run(`${program} failure`, [], program)
    assert.equal(result.status, 1, result.stderr)
    assert.match(result.stderr, new RegExp(`archive upload failed: ${program} exited with status ${status}`))
    assert.doesNotMatch(result.stdout, /uploaded|deployment finalized/)
  }

  writeFileSync(join(source, 'large.bin'), randomBytes(1024 * 1024))
  const earlyExit = run('ssh early exit', [], 'ssh-early')
  assert.equal(earlyExit.status, 1, earlyExit.stderr)
  assert.match(earlyExit.stderr, /archive upload failed/)
  assert.doesNotMatch(earlyExit.stdout, /uploaded|deployment finalized/)
})
