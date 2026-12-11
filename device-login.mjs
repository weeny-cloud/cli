import { setTimeout as sleep } from 'node:timers/promises'
import { proxyFetch } from './proxy-network.mjs'

const CLIENT_ID = 'weeny-cli'
const DEVICE_GRANT = 'urn:ietf:params:oauth:grant-type:device_code'
const RETRYABLE_NETWORK_CODES = new Set([
  'EAI_AGAIN', 'ECONNREFUSED', 'ECONNRESET', 'EHOSTUNREACH', 'ENETDOWN', 'ENETUNREACH',
  'ETIMEDOUT', 'UND_ERR_CONNECT_TIMEOUT', 'UND_ERR_HEADERS_TIMEOUT', 'UND_ERR_BODY_TIMEOUT', 'UND_ERR_SOCKET',
])

async function postForm(api, path, fields, timeout = 15_000) {
  const signal = AbortSignal.timeout(timeout)
  try {
    const response = await proxyFetch(api + path, {
      method: 'POST', body: new URLSearchParams(fields), redirect: 'error', signal,
    })
    const data = await response.json().catch(error => {
      if (error instanceof SyntaxError) return {}
      throw error
    })
    return { response, data: data ?? {} }
  } catch (error) {
    throw signal.aborted ? signal.reason : error
  }
}

function isTransient(error) {
  const cause = error?.cause
  return error?.name === 'TimeoutError' || RETRYABLE_NETWORK_CODES.has(cause?.code) ||
    (cause instanceof AggregateError && cause.errors.length > 0 &&
      cause.errors.every(item => RETRYABLE_NETWORK_CODES.has(item.code)))
}

export async function browserLogin(api, label, showInstructions) {
  const { response, data: grant } = await postForm(api, '/oauth/device/code', { client_id: CLIENT_ID, label })
  if ([404, 405, 501].includes(response.status)) return null
  if (!response.ok) throw new Error(grant.error_description || grant.statusMessage || 'Could not start browser sign-in.')

  const verificationUrl = new URL(grant.verification_uri)
  if (verificationUrl.origin !== api || verificationUrl.pathname !== '/oauth/device' ||
      verificationUrl.username || verificationUrl.password || verificationUrl.search || verificationUrl.hash ||
      !/^[A-Z2-9]{4}-[A-Z2-9]{4}$/.test(grant.user_code) || !/^[A-Za-z0-9_-]{43}$/.test(grant.device_code) ||
      !Number.isSafeInteger(grant.expires_in) || grant.expires_in <= 0 ||
      !Number.isSafeInteger(grant.interval) || grant.interval <= 0)
    throw new Error('The server returned invalid browser sign-in details.')

  let interval = grant.interval * 1000
  const deadline = Date.now() + Math.min(grant.expires_in, 600) * 1000
  showInstructions(verificationUrl.href, grant.user_code)
  while (Date.now() + interval < deadline) {
    await sleep(interval)
    const remaining = deadline - Date.now()
    if (remaining <= 0) break
    let reply
    try {
      reply = await postForm(api, '/oauth/token', {
        grant_type: DEVICE_GRANT, client_id: CLIENT_ID, device_code: grant.device_code,
      }, Math.min(15_000, remaining))
    } catch (error) {
      if (!isTransient(error)) throw error
    }
    if (!reply || [502, 503, 504].includes(reply.response.status)) {
      interval *= 2
      continue
    }
    const { response, data } = reply
    if (response.ok) {
      if (data.token_type !== 'Bearer' || typeof data.email !== 'string' || !data.email ||
          !/^weeny_[A-Za-z0-9_-]{43}$/.test(data.access_token))
        throw new Error('The server returned invalid sign-in credentials.')
      return { token: data.access_token, email: data.email }
    }
    if (data.error === 'authorization_pending') continue
    if (data.error === 'slow_down') {
      interval += 5000
      continue
    }
    if (data.error === 'expired_token') break
    if (data.error === 'invalid_grant') throw new Error('This sign-in request was already used. Run login to start a new request.')
    throw new Error(data.error_description || data.statusMessage || 'Browser sign-in failed. Run login to try again.')
  }
  throw new Error('Browser sign-in expired. Run login to start a new request.')
}
