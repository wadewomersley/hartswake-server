import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { expect, it, onTestFinished } from 'vitest'
import { builtin, initialGame } from '../src/game/index.ts'
import { openSqlite } from '../src/storage/sqlite/index.ts'
import type { SavedTable } from '../src/storage/store.ts'

function databasePath() {
  const dir = mkdtempSync(join(tmpdir(), 'hartswake-'))
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }))
  return join(dir, 'test.sqlite')
}

function room(): SavedTable {
  const keeper = { id: 'ash', name: 'Ash', avatar: 'leaf', pronouns: '' }
  return {
    id: 'room',
    title: 'Game',
    game: initialGame(keeper, builtin),
    revision: 0,
    match: 'first',
    started: null,
  }
}

it('reopens existing games and refuses stale updates and deletes', async () => {
  const path = databasePath()
  const first = openSqlite(path)
  await first.tables.create(room())
  await first.close()

  const store = openSqlite(path)
  onTestFinished(() => store.close())
  const saved = (await store.tables.read('room'))!
  expect(await store.tables.list('ash')).toMatchObject([
    { id: 'room', keeper: 1, phase: 'lobby', script: builtin.name },
  ])
  const next = { ...saved, revision: saved.revision + 1 }
  expect(await store.tables.save({ ...next, game: { ...next.game, locked: true } })).toBe(true)
  expect(await store.tables.save(next)).toBe(false)
  expect(await store.tables.remove(saved.id, saved.revision)).toBe(false)
  expect((await store.tables.read(saved.id))?.game.locked).toBe(true)
})

it('rolls back the whole turn if a result cannot be recorded', async () => {
  const store = openSqlite(':memory:')
  onTestFinished(() => store.close())
  const table = room()
  await store.tables.create(table)
  const finished: SavedTable = { ...table, game: { ...table.game, phase: 'finished', winner: 'Town' }, revision: 1 }
  await expect(
    store.tables.save(finished, {
      script: builtin.name,
      winner: 'Town',
      started: Date.now(),
      players: [{ id: 'missing-account', team: 'Town', role: 'Postie', status: 'active' }],
    }),
  ).rejects.toThrow(/foreign key/i)
  expect(await store.tables.read(table.id)).toMatchObject({ revision: 0, game: { phase: 'lobby' } })
  expect((await store.accounts.history('ash')).totals).toEqual([])
})

it('leaves a newer schema version alone', () => {
  const path = databasePath()
  const db = new DatabaseSync(path)
  db.exec('PRAGMA user_version = 999')
  db.close()
  expect(() => openSqlite(path)).toThrow(/newer version/)
  const reopened = new DatabaseSync(path)
  expect(reopened.prepare('PRAGMA user_version').get()?.user_version).toBe(999)
  reopened.close()
})
