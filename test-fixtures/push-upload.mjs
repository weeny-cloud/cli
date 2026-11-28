import assert from 'node:assert/strict'
import childProcess from 'node:child_process'
import { syncBuiltinESMExports } from 'node:module'
import { join } from 'node:path'

const { WEENY_API, WEENY_CONFIG_DIR, WEENY_TEST_DESTINATION, WEENY_TEST_UPLOAD_FAILURE } = process.env
const tar = process.platform === 'win32' ? join(process.env.SystemRoot, 'System32', 'tar.exe') : 'tar'
const { spawn } = childProcess

globalThis.fetch = async (url, opts) => {
  assert.equal(url, `${WEENY_API}/api/machines`)
  assert.equal(opts.method, 'GET')
  return Response.json({ machines: [{ id: 'fixture', name: 'web-a', status: 'running', ip: '192.0.2.1' }] })
}

childProcess.execFileSync = (program, args) => {
  if (['rsync', 'git'].includes(program)) throw Object.assign(new Error(`missing ${program}`), { code: 'ENOENT' })
  assert.equal(program, 'ssh')
  if (args.at(-1) === 'weeny _deploy-begin demo') {
    return JSON.stringify({ deploymentId: 'fixture', incomingDir: '/apps/demo/incoming/fixture' })
  }
  assert.equal(args.at(-1), "weeny _deploy-finalize demo --id fixture -- 'node' 'server.js'")
  console.log('deployment finalized')
}

childProcess.execSync = () => assert.fail('archive upload must not invoke a local shell')

childProcess.spawn = (program, args, options) => {
  assert.ok(!options.shell)
  if (program === 'tar') {
    if (WEENY_TEST_UPLOAD_FAILURE === 'tar') {
      // Emit a valid archive, then report a producer failure. Extraction alone can succeed.
      return spawn(process.execPath, ['-e', `
        const { execFileSync } = require('node:child_process')
        execFileSync(process.argv[1], process.argv.slice(2), { stdio: 'inherit' })
        process.exitCode = 2
      `, '--', tar, ...args], options)
    }
    return spawn(tar, args, options)
  }
  assert.equal(program, 'ssh')
  assert.deepEqual(args, [
    '-F', join(WEENY_CONFIG_DIR, 'ssh', 'config'), 'root@weeny-staging-fixture',
    "tar -xzf - -C '/apps/demo/incoming/fixture'",
  ])
  if (WEENY_TEST_UPLOAD_FAILURE === 'ssh') {
    return spawn(process.execPath, ['-e', "process.stdin.resume(); process.stdin.on('end', () => { process.exitCode = 255 })"], options)
  }
  if (WEENY_TEST_UPLOAD_FAILURE === 'ssh-early') {
    return spawn(process.execPath, ['-e', 'process.exitCode = 255'], options)
  }
  return spawn(tar, ['-xzf', '-', '-C', WEENY_TEST_DESTINATION], options)
}

syncBuiltinESMExports()
