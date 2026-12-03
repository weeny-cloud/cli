import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { fileURLToPath, pathToFileURL } from 'node:url'

test('lists the signed-in user’s accounts and pins server requests to the chosen account', () => {
  const dir = mkdtempSync(join(tmpdir(), 'weeny-account-cli-'))
  const api = 'http://127.0.0.1:3123'
  try {
    writeFileSync(join(dir,'credentials.json'), JSON.stringify({token:'test-token',apiBase:api}))
    const preload = join(dir,'api.mjs')
    writeFileSync(preload,`import assert from 'node:assert/strict'
      globalThis.fetch = async (url,opts) => {
        assert.equal(opts.headers.Authorization, 'Bearer test-token')
        if (url === '${api}/api/accounts') return Response.json({accounts:[{id:'w',name:'Team',role:'member'}]})
        assert.equal(url, '${api}/api/machines')
        assert.equal(opts.headers['X-Weeny-Account'], 'w')
        return Response.json({machines:[]})
      }`)
    const env = {...process.env,CI:'1',WEENY_ENV:'staging',WEENY_API:api,WEENY_CONFIG_DIR:dir}
    delete env.WEENY_TOKEN
    delete env.WEENY_ACCOUNT
    const run = (...args) => spawnSync(process.execPath,['--import',pathToFileURL(preload).href,
      fileURLToPath(new URL('cli.mjs',import.meta.url)),...args],{env,encoding:'utf8'})
    const list = run('accounts','--json')
    assert.equal(list.status,0,list.stderr)
    assert.equal(JSON.parse(list.stdout)[0].role,'member')
    const selected = run('--account','w','server','status','--json')
    assert.equal(selected.status,0,selected.stderr)
  } finally { rmSync(dir,{recursive:true,force:true}) }
})
