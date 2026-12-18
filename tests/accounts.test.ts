import { randomUUID } from 'node:crypto'
import { expect, it, onTestFinished } from 'vitest'
import { setupCode } from '../src/server/codes.mjs'
import { createServer } from '../src/server/routes.ts'
import { openSqlite } from '../src/storage/sqlite/index.ts'

async function setupServer() {
  const origin = 'https://game.example.com'
  const setup = setupCode()
  const app = await createServer({ origin, setup, store: openSqlite(':memory:') })
  onTestFinished(() => app.close())

  const get = (url: string, cookie: string) => app.inject({ url, headers: { cookie } })
  const post = (url: string, payload: object, cookie = '') =>
    app.inject({ method: 'POST', url, headers: { origin, cookie }, payload })
  const register = (username: string, invite: string) =>
    post('/api/register', { username, name: username, password: randomUUID(), invite })

  return { setup, get, post, register }
}

it('creates just one owner when two people register with the setup code at once', async () => {
  const { setup, get, register } = await setupServer()
  const attempts = await Promise.all([register('alice', setup), register('ben', setup)])
  expect(attempts.map((res) => res.statusCode).sort()).toEqual([200, 400])

  const owner = attempts.find((res) => res.statusCode === 200)!
  const members = await get('/api/admin', 'hw_session=' + owner.cookies[0].value)
  expect(members.statusCode).toBe(200)
  const username = owner === attempts[0] ? 'alice' : 'ben'
  expect(members.json()).toEqual([{ id: expect.any(String), username, name: username, admin: 1, banned: 0 }])
})

it('keeps an invite valid after a username clash but only accepts it once', async () => {
  const { setup, post, register } = await setupServer()
  const owner = await register('alice', setup)
  const invitation = await post('/api/invite', {}, 'hw_session=' + owner.cookies[0].value)
  const { invite } = invitation.json()

  expect((await register('Alice', invite)).statusCode).toBe(400)
  const attempts = await Promise.all([register('ben', invite), register('cara', invite)])
  expect(attempts.map((res) => res.statusCode).sort()).toEqual([200, 400])
})

it('restoring a banned account does not bring back its old sessions or invitations', async () => {
  const { setup, get, post, register } = await setupServer()
  const owner = await register('alice', setup)
  const admin = 'hw_session=' + owner.cookies[0].value
  const invitation = await post('/api/invite', {}, admin)
  const member = await register('ben', invitation.json().invite)
  const cookie = 'hw_session=' + member.cookies[0].value
  const { account } = (await get('/api/me', cookie)).json()
  const { invite } = (await post('/api/invite', {}, cookie)).json()
  expect(invite).toBeTruthy()

  const setBan = (banned: boolean) => post('/api/admin', { id: account.id, banned }, admin)
  expect((await setBan(true)).statusCode).toBe(200)
  expect((await setBan(false)).statusCode).toBe(200)
  expect((await get('/api/me', cookie)).json().account).toBeNull()
  expect((await register('cara', invite)).statusCode).toBe(400)
})
