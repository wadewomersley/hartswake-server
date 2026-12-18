import type { DatabaseSync } from 'node:sqlite'
import type { RoomSummary } from '../../shared/api.ts'
import type { FinishedMatch, SavedTable, TableStore } from '../store.ts'
import { transaction } from './transaction.ts'

type TableRow = Omit<SavedTable, 'game'> & { state: string }

function record(db: DatabaseSync, match: string, result: FinishedMatch, ended: number) {
  const count = result.players.filter((player) => player.status !== 'keeper').length
  const saveResult = db.prepare(`
    INSERT INTO results (
      match,
      script,
      winner,
      players,
      ended,
      duration
    )
    VALUES (?, ?, ?, ?, ?, ?)
  `)
  saveResult.run(match, result.script, result.winner, count, ended, ended - result.started)

  const savePlayer = db.prepare(`
    INSERT INTO history (
      user,
      match,
      role,
      team,
      status
    )
    VALUES (?, ?, ?, ?, ?)
  `)
  for (const player of result.players) {
    savePlayer.run(player.id, match, player.role, player.team, player.status)
  }
}

export function sqliteTables(db: DatabaseSync): TableStore {
  return {
    async list(user) {
      const query = db.prepare(`
        SELECT
          tables.id,
          tables.title,
          tables.updated,
          EXISTS (
            SELECT 1
            FROM JSON_EACH(tables.state, '$.keepers') AS keeper
            WHERE keeper.value = member.key
          ) AS keeper,
          tables.state ->> '$.phase' AS phase,
          tables.state ->> '$.script.name' AS script
        FROM tables
        CROSS JOIN JSON_EACH(tables.state, '$.members') AS member
        WHERE member.key = ?
          AND NOT EXISTS (
            SELECT 1
            FROM JSON_EACH(tables.state, '$.kicked') AS kicked
            WHERE kicked.value = ?
          )
        ORDER BY tables.updated DESC
      `)
      return query.all(user, user) as unknown as RoomSummary[]
    },

    async create({ id, title, game, revision, match, started }) {
      const insert = db.prepare(`
        INSERT INTO tables (
          id,
          title,
          state,
          revision,
          match,
          started,
          updated
        )
        VALUES (?, ?, ?, ?, ?, ?, ?)
      `)
      insert.run(id, title, JSON.stringify(game), revision, match, started, Date.now())
    },

    async read(id) {
      const row = db.prepare('SELECT * FROM tables WHERE id = ?').get(id) as TableRow | undefined
      if (!row) {
        return
      }
      return {
        id,
        title: row.title,
        game: JSON.parse(row.state),
        revision: row.revision,
        match: row.match,
        started: row.started,
      }
    },

    async save({ id, game, revision, match, started }, result) {
      const state = JSON.stringify(game)
      const now = Date.now()
      return transaction(db, () => {
        const update = db.prepare(`
          UPDATE tables
          SET
            state = ?,
            revision = ?,
            match = ?,
            started = ?,
            updated = ?
          WHERE id = ?
            AND revision = ?
        `)
        const updated = update.run(state, revision, match, started, now, id, revision - 1)
        if (!updated.changes) {
          return false
        }
        if (result) {
          record(db, match, result, now)
        }
        return true
      })
    },

    async remove(id, revision) {
      const result = db.prepare('DELETE FROM tables WHERE id = ? AND revision = ?').run(id, revision)
      return result.changes === 1
    },
  }
}
