import { mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { t } from '../../i18n.ts'
import type { Store } from '../store.ts'
import { sqliteAccounts } from './accounts.ts'
import { sqliteTables } from './tables.ts'
import { transaction } from './transaction.ts'

const migrations = [
  (db: DatabaseSync) => {
    db.exec(`
      CREATE TABLE IF NOT EXISTS accounts (
        id TEXT PRIMARY KEY,
        username TEXT UNIQUE NOT NULL COLLATE NOCASE,
        name TEXT NOT NULL,
        avatar TEXT NOT NULL DEFAULT 'leaf',
        pronouns TEXT NOT NULL DEFAULT '',
        password TEXT NOT NULL,
        recovery TEXT UNIQUE NOT NULL,
        admin INTEGER NOT NULL DEFAULT 0,
        banned INTEGER NOT NULL DEFAULT 0
      );

      CREATE TABLE IF NOT EXISTS sessions (
        hash TEXT PRIMARY KEY,
        user TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
        expires INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS tables (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        state TEXT NOT NULL,
        revision INTEGER NOT NULL DEFAULT 0,
        match TEXT NOT NULL,
        started INTEGER,
        updated INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS invitations (
        hash TEXT PRIMARY KEY,
        issuer TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
        target TEXT REFERENCES tables(id) ON DELETE CASCADE,
        expires INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS scripts (
        id TEXT PRIMARY KEY,
        script TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS results (
        match TEXT PRIMARY KEY,
        script TEXT NOT NULL,
        winner TEXT NOT NULL,
        players INTEGER NOT NULL,
        ended INTEGER NOT NULL,
        duration INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS history (
        user TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
        match TEXT NOT NULL REFERENCES results(match),
        role TEXT,
        team TEXT,
        status TEXT,
        PRIMARY KEY (user, match)
      );
    `)
  },
]

function migrate(db: DatabaseSync) {
  transaction(db, () => {
    const version = Number(db.prepare('PRAGMA user_version').get()!.user_version)
    if (version > migrations.length) {
      throw Error(t('server.startup.newerDatabase'))
    }
    for (let i = version; i < migrations.length; i++) {
      migrations[i](db)
      db.exec(`PRAGMA user_version = ${i + 1}`)
    }
  })
}

export function openSqlite(path: string): Store {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 })
  const db = new DatabaseSync(path)
  try {
    db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA foreign_keys = ON;
      PRAGMA busy_timeout = 5000;
    `)
    migrate(db)
    const now = Date.now()
    db.prepare('DELETE FROM sessions WHERE expires < ?').run(now)
    db.prepare('DELETE FROM invitations WHERE expires < ?').run(now)
  } catch (error) {
    db.close()
    throw error
  }

  return {
    accounts: sqliteAccounts(db),
    tables: sqliteTables(db),
    scripts: {
      async list() {
        const rows = db.prepare('SELECT script FROM scripts ORDER BY id').all()
        return rows.map((row) => JSON.parse(String(row.script)))
      },
      async save(script) {
        db.prepare('INSERT OR REPLACE INTO scripts (id, script) VALUES (?, ?)').run(script.id, JSON.stringify(script))
      },
      async remove(id) {
        db.prepare('DELETE FROM scripts WHERE id = ?').run(id)
      },
    },
    async close() {
      db.close()
    },
  }
}
