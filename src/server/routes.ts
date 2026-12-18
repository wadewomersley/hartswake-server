import { constants as http } from 'node:http2'
import { existsSync, createReadStream } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { fastify } from 'fastify'
import websocket from '@fastify/websocket'
import { z } from 'zod'
import { t } from '../i18n.ts'
import { openTables } from './tables.ts'
import { connections } from './connections.ts'
import { check } from './check.ts'
import { accounts } from './accounts.ts'
import { builtin, initialGame, loadStoredScript } from '../game/index.ts'
import { fetchScript, ScriptLinkError } from './fetchScript.ts'
import type { VoiceConfig } from './media.ts'
import { bytesPerKiB, msPerMinute } from '../shared/units.ts'
import { closeCode, maxRoomNameLength, protocolVersion, scriptLimit } from '../shared/protocol.ts'
import type { Store } from '../storage/store.ts'
import { parseScript } from './scripts.ts'

const envelopeAllowanceKiB = 8
const envelopeAllowanceBytes = envelopeAllowanceKiB * bytesPerKiB
const payloadLimitBytes = scriptLimit + envelopeAllowanceBytes
const maxScriptUrlLength = 2048
const requestsPerMinute = {
  auth: 60,
  api: 1200,
  tables: 20,
  fetch: 10,
}

interface Config {
  origin: string
  setup: string
  store: Store
  voice?: VoiceConfig
  proxy?: boolean
}

export async function createServer(config: Config) {
  const app = fastify({
    trustProxy: config.proxy ? (_ip: string, hop: number) => hop === 0 : false,
    bodyLimit: payloadLimitBytes,
    logger: false,
  })

  const { store } = config
  const tables = openTables(store.tables, config.voice)
  const attempts = new Map<string, { until: number; count: number }>()

  function rate(key: string, limit: number) {
    let bucket = attempts.get(key)
    if (!bucket || bucket.until < Date.now()) {
      bucket = { until: Date.now() + msPerMinute, count: 0 }
      attempts.set(key, bucket)
    }
    check(++bucket.count <= limit, t('server.request.rateLimit'), http.HTTP_STATUS_TOO_MANY_REQUESTS)
  }

  await app.register(websocket, { options: { maxPayload: payloadLimitBytes } })
  app.addHook('onRequest', async (req, reply) => {
    reply.header('Cache-Control', 'no-store')
    if (req.method !== 'GET' || req.headers.upgrade) {
      check(req.headers.origin === config.origin, t('server.request.untrustedOrigin'), http.HTTP_STATUS_FORBIDDEN)

      const address = req.ip
      if (/^\/api\/(login|recover|register|security)$/.test(req.url.split('?')[0])) {
        rate('auth:' + address, requestsPerMinute.auth)
      } else {
        rate('api:' + address, requestsPerMinute.api)
      }
    }
  })

  app.setErrorHandler((err, _req, reply) => {
    if (err instanceof z.ZodError) {
      const issue = err.issues[0]
      const fields: Record<string, string> = t('server.request.fields', { returnObjects: true })
      const field = fields[issue.path.join('.')]
      const error = field
        ? t('server.request.validation', { field, message: issue.message })
        : t('server.request.invalid')
      return reply.code(http.HTTP_STATUS_BAD_REQUEST).send({ error })
    }

    if (err instanceof Error && 'statusCode' in err) {
      const statusCode = Number(err.statusCode)
      if ('safe' in err) {
        return reply.code(statusCode).send({ error: err.message })
      }
      if (statusCode < http.HTTP_STATUS_INTERNAL_SERVER_ERROR) {
        return reply.code(statusCode).send({ error: t('server.request.invalid') })
      }
    }

    console.error(
      t('server.request.logError', {
        error: err instanceof Error ? err.name : t('server.request.unknownError'),
      }),
    )
    return reply.code(http.HTTP_STATUS_INTERNAL_SERVER_ERROR).send({ error: t('server.request.failed') })
  })

  const { member, admin } = accounts(app, store.accounts, config, (id) => {
    for (const table of tables.active.values()) {
      table.peers.get(id)?.socket.close(closeCode.sessionExpired, t('server.connection.revoked'))
    }
  })

  app.get('/api/tables', async (req) => store.tables.list((await member(req)).id))

  app.post('/api/tables', async (req) => {
    const me = await member(req)
    rate('tables:' + me.id, requestsPerMinute.tables)
    const { title } = z.object({ title: z.string().trim().min(1).max(maxRoomNameLength) }).parse(req.body)

    const id = randomUUID()
    const { name, avatar, pronouns } = me
    const game = initialGame({ id: me.id, name, avatar, pronouns }, builtin)
    await store.tables.create({ id, title, game, revision: 0, match: randomUUID(), started: null })
    return { id }
  })

  app.post('/api/close', async (req) => {
    const me = await member(req)
    const { id } = z.object({ id: z.string().uuid() }).parse(req.body)
    await tables.close(id, me.id)
    return { ok: true }
  })

  app.get('/api/scripts', async (req) => {
    await member(req)
    return [builtin, ...(await store.scripts.list()).map(loadStoredScript)]
  })

  app.post('/api/preview', async (req) => {
    const me = await member(req)
    const { url } = z.object({ url: z.string().max(maxScriptUrlLength) }).parse(req.body)
    rate('fetch:' + me.id, requestsPerMinute.fetch)

    let input: unknown

    try {
      input = await fetchScript(url)
    } catch (error) {
      check(false, error instanceof ScriptLinkError ? error.message : t('server.scripts.previewLink'))
    }
    return { input: parseScript(input) }
  })

  app.post('/api/scripts', async (req) => {
    await admin(req)
    const script = parseScript(req.body)
    check(script.id !== builtin.id, t('server.scripts.newId'))
    await store.scripts.save(script)
    return { ok: true }
  })

  app.delete('/api/scripts/:id', async (req) => {
    await admin(req)
    const { id } = z.object({ id: z.string() }).parse(req.params)
    await store.scripts.remove(id)
    return { ok: true }
  })

  app.get('/api/health', () => ({ version: protocolVersion }))

  app.get('/api/source', (_req, reply) => {
    const archive = new URL('../../source.tar.gz', import.meta.url)
    if (!existsSync(archive)) {
      return reply.code(http.HTTP_STATUS_NOT_FOUND).send({ error: t('server.request.sourceArchive') })
    }
    return reply
      .type('application/gzip')
      .header('Content-Disposition', 'attachment; filename="server.tar.gz"')
      .send(createReadStream(archive))
  })

  connections(app, tables, store.accounts, rate)

  const interval = setInterval(() => {
    for (const [key, value] of attempts) {
      if (value.until < Date.now()) {
        attempts.delete(key)
      }
    }
  }, msPerMinute)

  app.addHook('onClose', async () => {
    clearInterval(interval)
    await tables.drain()
    await store.close()
  })

  return app
}
