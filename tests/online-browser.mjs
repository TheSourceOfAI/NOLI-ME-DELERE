// Public catalogues plus a disposable PostgreSQL exchange. No hosted database or user sessions.
import { PGlite } from '@electric-sql/pglite'
import { createServer } from 'node:http'
import { readdir, readFile } from 'node:fs/promises'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
const db = new PGlite()
await db.exec(`create role anon nologin;
create role authenticated nologin;
create role service_role nologin bypassrls;
create schema auth;
create table auth.users(id uuid primary key,raw_user_meta_data jsonb);
create function auth.uid() returns uuid stable language sql as
$$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;
grant usage on schema auth to anon, authenticated;`)
for (const f of (await readdir('supabase/migrations')).filter((f) => f.endsWith('.sql')).sort()) {
  await db.exec(await readFile('supabase/migrations/' + f, 'utf8'))
}
const server = createServer(async (req, res) => {
  try {
    const path = req.url.split('?')[0]
    const queries = {
      'GET /rest/v1/challenges': 'SELECT * FROM challenges',
      'POST /rest/v1/rpc/challenge_bid_counts': 'SELECT * FROM challenge_bid_counts()',
      'POST /rest/v1/rpc/observatory_stats': 'SELECT observatory_stats() AS stats',
    }
    const sql = queries[req.method + ' ' + path]
    if (!sql) return res.writeHead(404).end()
    const rows = await db.transaction(async (tx) => {
      await tx.exec('set local role anon')
      return (await tx.query(sql)).rows
    })
    res
      .writeHead(200, { 'content-type': 'application/json' })
      .end(JSON.stringify(path.endsWith('observatory_stats') ? rows[0].stats : rows))
  } catch {
    res.writeHead(500).end()
  }
})
server.listen(0, '127.0.0.1')
await once(server, 'listening')
try {
  const child = spawn(
    process.execPath,
    ['node_modules/@playwright/test/cli.js', 'test', ...process.argv.slice(2)],
    {
      stdio: 'inherit',
      env: {
        ...process.env,
        SUPABASE_URL: 'http://127.0.0.1:' + server.address().port,
        SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_disposable',
        SUPABASE_SERVICE_ROLE_KEY: '',
        SOURCE_ONLINE: '1',
      },
    }
  )
  const [code] = await once(child, 'exit')
  process.exitCode = code ?? 1
} finally {
  server.close()
  await db.close()
}
