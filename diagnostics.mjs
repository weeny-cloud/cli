import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'

const clientVersion = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8')).version

export function newAttempt(operation) {
  const started = performance.now()
  let phaseStarted = started
  const timings = {}
  const attempt = {
    id: randomUUID(),
    operation,
    phase: 'target',
    advance(phase) {
      const now = performance.now()
      timings[attempt.phase] = Math.round(now - phaseStarted)
      attempt.phase = phase
      phaseStarted = now
    },
    event(exitCode) {
      const now = performance.now()
      return {
        attemptId: attempt.id, operation, phase: attempt.phase, exitCode,
        reason: attempt.reason ?? (exitCode ? 'command_failed' : 'ok'),
        durationMs: Math.round(now - started), phaseMs: Math.round(now - phaseStarted),
        readinessMs: timings.readiness, deployBeginMs: timings.deploy_begin, uploadMs: timings.upload,
        clientVersion, nodeVersion: process.versions.node, platform: process.platform,
        ci: Boolean(process.env.CI || process.env.WEENY_TOKEN), tty: Boolean(process.stdin.isTTY),
        machineId: attempt.machineId, transport: attempt.transport, deploymentId: attempt.deploymentId,
        upload: attempt.upload, httpStatus: attempt.httpStatus, sshExit: attempt.sshExit, rsyncExit: attempt.rsyncExit, parentAttemptId: attempt.parentAttemptId,
        serverRevision: attempt.serverRevision, relayStatus: attempt.relayStatus,
        sentBytes: attempt.sentBytes, receivedBytes: attempt.receivedBytes,
      }
    },
  }
  return attempt
}

export function sshFailure(error) {
  if (error.code === 'ENOENT') return 'ssh_missing'
  if (error.status === 255) {
    const stderr = String(error.stderr ?? '')
    if (/connection timed out|operation timed out/i.test(stderr)) return 'ssh_timeout'
    if (/could not resolve hostname/i.test(stderr)) return 'ssh_dns'
    if (/host key verification failed/i.test(stderr)) return 'ssh_host_key'
    if (/permission denied \(/i.test(stderr)) return 'ssh_auth'
    return 'ssh_connection'
  }
  if (error.signal) return 'interrupted'
  return 'remote_exit'
}
