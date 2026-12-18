import type { DatabaseSync } from 'node:sqlite'
import type { Account, MemberSummary, PlayerHistory } from '../../shared/api.ts'
import type { AccountStore, NewSession } from '../accounts.ts'
import { transaction } from './transaction.ts'

export function sqliteAccounts(db: DatabaseSync): AccountStore {
  function needsSetup() {
    return !db.prepare('SELECT 1 FROM accounts LIMIT 1').get()
  }

  function invitation(hash: string) {
    const query = db.prepare(`
      SELECT target
      FROM invitations
      WHERE hash = ?
        AND expires > ?
    `)
    return query.get(hash, Date.now())
  }

  function addSession(id: string, session: NewSession) {
    db.prepare('INSERT INTO sessions (hash, user, expires) VALUES (?, ?, ?)').run(session.hash, id, session.expires)
  }

  function revoke(id: string) {
    db.prepare('DELETE FROM sessions WHERE user = ?').run(id)
  }

  return {
    async session(hash) {
      const query = db.prepare(`
        SELECT
          accounts.id,
          accounts.username,
          accounts.name,
          accounts.avatar,
          accounts.pronouns,
          accounts.admin,
          accounts.banned
        FROM accounts
        JOIN sessions ON sessions.user = accounts.id
        WHERE sessions.hash = ?
          AND sessions.expires > ?
          AND accounts.banned = 0
      `)
      return query.get(hash, Date.now()) as Account | undefined
    },

    async needsSetup() {
      return needsSetup()
    },

    async validInvite(hash) {
      return !!invitation(hash)
    },

    async register(account) {
      return transaction(db, () => {
        const { id, username, name, avatar, password, recovery, invite, session } = account
        let table = null
        if (invite === null) {
          if (!needsSetup()) {
            return 'alreadySetUp'
          }
        } else {
          const row = invitation(invite)
          if (!row) {
            return 'usedInvite'
          }
          table = row.target as string | null
        }

        const insert = db.prepare(`
          INSERT INTO accounts (
            id,
            username,
            name,
            avatar,
            password,
            recovery,
            admin
          )
          VALUES (?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT (username) DO NOTHING
        `)
        const result = insert.run(id, username, name, avatar, password, recovery, Number(invite === null))
        if (!result.changes) {
          return 'usernameTaken'
        }
        if (invite !== null) {
          db.prepare('DELETE FROM invitations WHERE hash = ?').run(invite)
        }
        addSession(id, session)
        return { table }
      })
    },

    async credentials(username) {
      const query = db.prepare(`
        SELECT
          id,
          password
        FROM accounts
        WHERE username = ?
          AND banned = 0
      `)
      return query.get(username) as { id: string; password: string } | undefined
    },

    async login({ id, password }, session) {
      const insert = db.prepare(`
        INSERT INTO sessions (
          hash,
          user,
          expires
        )
        SELECT
          ?,
          id,
          ?
        FROM accounts
        WHERE id = ?
          AND password = ?
          AND banned = 0
      `)
      const result = insert.run(session.hash, session.expires, id, password)
      return !!result.changes
    },

    async recover(username, recovery, change, session) {
      return transaction(db, () => {
        const update = db.prepare(`
          UPDATE accounts
          SET
            password = ?,
            recovery = ?
          WHERE username = ?
            AND recovery = ?
            AND banned = 0
          RETURNING id
        `)
        const user = update.get(change.password, change.recovery, username, recovery)
        if (!user) {
          return undefined
        }
        const id = String(user.id)
        revoke(id)
        addSession(id, session)
        return id
      })
    },

    async logout(hash) {
      db.prepare('DELETE FROM sessions WHERE hash = ?').run(hash)
    },

    async updateProfile({ name, avatar, pronouns, id }) {
      const update = db.prepare(`
        UPDATE accounts
        SET
          name = ?,
          avatar = ?,
          pronouns = ?
        WHERE id = ?
      `)
      update.run(name, avatar, pronouns, id)
    },

    async updateSecurity({ id, password }, hash, change) {
      return transaction(db, () => {
        const query = db.prepare(`
          SELECT accounts.admin
          FROM accounts
          JOIN sessions ON sessions.user = accounts.id
          WHERE accounts.id = ?
            AND accounts.password = ?
            AND accounts.banned = 0
            AND sessions.hash = ?
            AND sessions.expires > ?
        `)
        const user = query.get(id, password, hash, Date.now())
        if (!user) {
          return 'signInAgain'
        }
        if (change.action === 'delete') {
          if (user.admin) {
            return 'deleteOwner'
          }
          const membership = db.prepare(`
            SELECT tables.title
            FROM tables
            CROSS JOIN JSON_EACH(tables.state, '$.members') AS member
            WHERE member.key = ?
            LIMIT 1
          `)
          const table = membership.get(id)
          if (table) {
            return { title: String(table.title) }
          }
          db.prepare('DELETE FROM accounts WHERE id = ?').run(id)
          return 'ok'
        }

        if (change.action === 'password') {
          const update = db.prepare(`
            UPDATE accounts
            SET
              password = ?,
              recovery = ?
            WHERE id = ?
          `)
          update.run(change.credentials.password, change.credentials.recovery, id)
        }
        revoke(id)
        addSession(id, change.session)
        return 'ok'
      })
    },

    async invite(issuer, table, hash, expires) {
      return transaction(db, () => {
        if (table) {
          const query = db.prepare(`
            SELECT 1
            FROM tables
            CROSS JOIN JSON_EACH(tables.state, '$.keepers') AS keeper
            WHERE tables.id = ?
              AND keeper.value = ?
          `)
          const row = query.get(table, issuer)
          if (!row) {
            return false
          }
        }
        const insert = db.prepare(`
          INSERT INTO invitations (
            hash,
            issuer,
            target,
            expires
          )
          VALUES (?, ?, ?, ?)
        `)
        insert.run(hash, issuer, table, expires)
        return true
      })
    },

    async history(user) {
      const matches = db.prepare(`
        SELECT
          results.script,
          results.winner,
          results.players,
          results.ended,
          results.duration,
          history.role,
          history.team,
          history.status
        FROM history
        JOIN results ON results.match = history.match
        WHERE history.user = ?
        ORDER BY results.ended DESC
      `)
      const totals = db.prepare(`
        SELECT
          script,
          COUNT(*) AS played,
          SUM(winner = 'Town') AS town
        FROM results
        GROUP BY script
        ORDER BY played DESC
      `)
      return {
        matches: matches.all(user) as unknown as PlayerHistory['matches'],
        totals: totals.all() as PlayerHistory['totals'],
      }
    },

    async members() {
      const query = db.prepare(`
        SELECT
          id,
          username,
          name,
          admin,
          banned
        FROM accounts
        ORDER BY username
      `)
      return query.all() as MemberSummary[]
    },

    async setBanned(id, banned) {
      return transaction(db, () => {
        const update = db.prepare(`
          UPDATE accounts
          SET banned = ?
          WHERE id = ?
            AND admin = 0
        `)
        const result = update.run(Number(banned), id)
        if (!result.changes) {
          return false
        }
        if (banned) {
          revoke(id)
          db.prepare('DELETE FROM invitations WHERE issuer = ?').run(id)
        }
        return true
      })
    },
  }
}
