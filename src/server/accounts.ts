import { constants as http } from 'node:http2'
import { argon2, createHash, randomBytes, randomInt, randomUUID, timingSafeEqual } from 'node:crypto'
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import { z } from 'zod'
import { t } from '../i18n.ts'
import { recoveryCode } from './codes.mjs'
import { check } from './check.ts'
import type { AccountStore, SecurityChange } from '../storage/accounts.ts'
import type { Session } from '../shared/api.ts'
import { msPerSecond, secondsPerDay } from '../shared/units.ts'
import {
  avatars,
  maxNameLength,
  maxPronounsLength,
  passwordLength,
  usernameLength,
  usernamePattern,
} from '../shared/account.ts'

const dayMs = secondsPerDay * msPerSecond
const sessionLifetimeDays = 14
const inviteLifetimeDays = 7
const sessionLifetimeMs = sessionLifetimeDays * dayMs
const inviteLifetimeMs = inviteLifetimeDays * dayMs

const maxInviteLength = 128
// Legacy recovery codes are 43 base64url characters.
const recoveryPattern = /^(?:[a-z0-9]{16}|[\w-]{43})$/
const passwordHashBytes = 32

const username = z
  .string()
  .trim()
  .min(usernameLength.min)
  .max(usernameLength.max)
  .regex(usernamePattern, t('server.accounts.usernameFormat'))
const password = z.string().min(passwordLength.min).max(passwordLength.max)
const label = z.string().trim().min(1).max(maxNameLength)
const credentials = z.object({ username, password })
const profile = z.object({
  name: label,
  pronouns: z.string().trim().max(maxPronounsLength),
  avatar: z.enum(avatars),
})

const secretBytes = 32
const secret = () => randomBytes(secretBytes).toString('base64url')
const digest = (s: string) => createHash('sha256').update(s).digest('hex')

function newSession() {
  const value = secret()
  return { value, session: { hash: digest(value), expires: Date.now() + sessionLifetimeMs } }
}

function derive(password: string, nonce: string) {
  return new Promise<Buffer>((resolve, reject) => {
    argon2(
      'argon2id',
      { message: password, nonce, parallelism: 1, passes: 3, memory: 32768, tagLength: passwordHashBytes },
      (err, bytes) => (err ? reject(err) : resolve(bytes)),
    )
  })
}

async function hash(password: string) {
  const salt = secret()
  return salt + '.' + (await derive(password, salt)).toString('hex')
}

async function verify(password: string, stored?: string) {
  const [salt, expected] = (stored ?? secret() + '.' + '0'.repeat(passwordHashBytes * 2)).split('.')
  return timingSafeEqual(await derive(password, salt), Buffer.from(expected, 'hex'))
}

export function sessionHash(req: FastifyRequest) {
  const cookie = req.headers.cookie?.match(/(?:^|;\s*)hw_session=([\w-]+)/)?.[1]
  return digest(cookie || '')
}

export function accounts(
  app: FastifyInstance,
  store: AccountStore,
  config: { origin: string; setup: string },
  disconnect: (id: string) => void,
) {
  async function member(req: FastifyRequest) {
    const account = await store.session(sessionHash(req))
    check(account, t('server.accounts.sessionRequired'), http.HTTP_STATUS_UNAUTHORIZED)
    return account
  }

  async function admin(req: FastifyRequest) {
    const account = await member(req)
    check(account.admin, t('server.accounts.adminOnly'), http.HTTP_STATUS_FORBIDDEN)
    return account
  }

  function setCookie(reply: FastifyReply, value = '') {
    const secure = config.origin.startsWith('https:') ? '; Secure' : ''
    const maxAgeSeconds = value ? sessionLifetimeMs / msPerSecond : 0
    reply.header('Set-Cookie', `hw_session=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAgeSeconds}${secure}`)
  }

  app.get('/api/me', async (req): Promise<Session> => ({
    account: (await store.session(sessionHash(req))) ?? null,
    setup: await store.needsSetup(),
  }))

  app.post('/api/register', async (req, reply) => {
    const data = credentials.extend({ invite: z.string().min(1).max(maxInviteLength), name: label }).parse(req.body)
    const bootstrap = await store.needsSetup()
    const invite = digest(data.invite)
    if (bootstrap) {
      check(config.setup && digest(config.setup) === invite, t('server.accounts.invalidSetup'))
    } else {
      check(await store.validInvite(invite), t('server.accounts.invalidInvite'))
    }

    const encoded = await hash(data.password)
    const recovery = recoveryCode()
    const { value, session } = newSession()
    const result = await store.register({
      id: randomUUID(),
      username: data.username,
      name: data.name,
      avatar: avatars[randomInt(avatars.length)],
      password: encoded,
      recovery: digest(recovery),
      invite: bootstrap ? null : invite,
      session,
    })
    if (typeof result === 'string') {
      check(false, t(`server.accounts.${result}`))
    }
    setCookie(reply, value)
    return { recovery, table: result.table }
  })

  app.post('/api/login', async (req, reply) => {
    const data = credentials.parse(req.body)
    const row = await store.credentials(data.username)
    const matches = await verify(data.password, row?.password)
    const { value, session } = newSession()
    check(
      matches && row && (await store.login(row, session)),
      t('server.accounts.invalidLogin'),
      http.HTTP_STATUS_UNAUTHORIZED,
    )
    setCookie(reply, value)
    return { ok: true }
  })

  app.post('/api/recover', async (req, reply) => {
    const data = credentials.extend({ recovery: z.string().regex(recoveryPattern) }).parse(req.body)
    const recovery = recoveryCode()
    const change = { password: await hash(data.password), recovery: digest(recovery) }
    const { value, session } = newSession()
    const id = await store.recover(data.username, digest(data.recovery), change, session)
    check(id, t('server.accounts.invalidRecovery'))
    disconnect(id)
    setCookie(reply, value)
    return { recovery }
  })

  app.post('/api/logout', async (req, reply) => {
    await store.logout(sessionHash(req))
    setCookie(reply)
    return { ok: true }
  })

  app.post('/api/profile', async (req) => {
    const me = await member(req)
    await store.updateProfile({ id: me.id, ...profile.parse(req.body) })
    return { ok: true }
  })

  app.post('/api/security', async (req, reply) => {
    const me = await member(req)
    const data = z
      .object({
        action: z.enum(['delete', 'password', 'revoke']),
        current: password,
        password: password.optional(),
      })
      .parse(req.body)

    const row = await store.credentials(me.username)
    check(row && row.id === me.id && (await verify(data.current, row.password)), t('server.accounts.invalidPassword'))
    let recovery: string | undefined
    let cookie = ''
    let change: SecurityChange
    if (data.action === 'delete') {
      change = { action: 'delete' }
    } else {
      const { value, session } = newSession()
      cookie = value
      if (data.action === 'password') {
        recovery = recoveryCode()
        const encoded = await hash(password.parse(data.password))
        change = { action: 'password', session, credentials: { password: encoded, recovery: digest(recovery) } }
      } else {
        change = { action: 'revoke', session }
      }
    }
    const result = await store.updateSecurity(row, sessionHash(req), change)
    if (typeof result === 'object') {
      check(false, t('server.accounts.closeRoom', { title: result.title }))
    }
    if (result !== 'ok') {
      check(false, t(`server.accounts.${result}`))
    }
    disconnect(me.id)
    setCookie(reply, cookie)
    return recovery ? { recovery } : { ok: true }
  })

  app.post('/api/invite', async (req) => {
    const me = await member(req)
    const data = z.object({ table: z.string().uuid().optional() }).parse(req.body)
    const invite = secret()
    const created = await store.invite(me.id, data.table ?? null, digest(invite), Date.now() + inviteLifetimeMs)
    check(created, t('server.accounts.keeperInvite'), http.HTTP_STATUS_FORBIDDEN)
    return { invite }
  })

  app.get('/api/history', async (req) => store.history((await member(req)).id))

  app.get('/api/admin', async (req) => {
    await admin(req)
    return store.members()
  })

  app.post('/api/admin', async (req) => {
    await admin(req)
    const { id, banned } = z.object({ id: z.string().uuid(), banned: z.boolean() }).parse(req.body)
    check(await store.setBanned(id, banned), t('server.accounts.cannotChangeMember'))
    if (banned) {
      disconnect(id)
    }
    return { ok: true }
  })

  return { member, admin }
}
