import { mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import { DatabaseSync } from 'node:sqlite'

export type Db = DatabaseSync

export function openDb(path: string): Db {
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true })
  const db = new DatabaseSync(path)
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA foreign_keys = ON;

    CREATE TABLE IF NOT EXISTS members (
      id INTEGER PRIMARY KEY,
      name TEXT NOT NULL,
      email TEXT NOT NULL UNIQUE COLLATE NOCASE,
      phone TEXT NOT NULL DEFAULT '',
      plan_name TEXT,
      -- ISO date the membership runs to. 'lifetime' never lapses. NULL means never paid.
      paid_until TEXT,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS plans (
      id INTEGER PRIMARY KEY,
      name TEXT NOT NULL,
      amount INTEGER NOT NULL,
      period TEXT NOT NULL CHECK (period IN ('month', 'year', 'lifetime')),
      archived INTEGER NOT NULL DEFAULT 0
    );

    -- Plan details are copied onto the link so later plan edits never change
    -- the price of a link that has already been sent.
    CREATE TABLE IF NOT EXISTS links (
      id INTEGER PRIMARY KEY,
      token TEXT NOT NULL UNIQUE,
      member_id INTEGER REFERENCES members(id) ON DELETE CASCADE,
      plan_name TEXT NOT NULL,
      amount INTEGER NOT NULL,
      period TEXT NOT NULL,
      note TEXT NOT NULL DEFAULT '',
      cancelled INTEGER NOT NULL DEFAULT 0,
      expires_at TEXT,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS payments (
      id INTEGER PRIMARY KEY,
      link_id INTEGER REFERENCES links(id) ON DELETE SET NULL,
      member_id INTEGER REFERENCES members(id) ON DELETE SET NULL,
      payer_name TEXT NOT NULL,
      payer_email TEXT NOT NULL,
      plan_name TEXT NOT NULL,
      period TEXT NOT NULL,
      amount INTEGER NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'paid')),
      is_test INTEGER NOT NULL DEFAULT 0,
      stripe_session_id TEXT UNIQUE,
      created_at TEXT NOT NULL,
      paid_at TEXT
    );
    CREATE INDEX IF NOT EXISTS payments_link ON payments(link_id);

    CREATE TABLE IF NOT EXISTS sessions (
      token_hash TEXT PRIMARY KEY,
      expires_at INTEGER NOT NULL
    );
  `)

  const { n } = db.prepare('SELECT COUNT(*) AS n FROM plans').get() as { n: number }
  if (n === 0) {
    const add = db.prepare('INSERT INTO plans (name, amount, period) VALUES (?, ?, ?)')
    add.run('Monthly', 2500, 'month')
    add.run('Annual', 25000, 'year')
  }
  return db
}

export function transaction<T>(db: Db, fn: () => T): T {
  db.exec('BEGIN IMMEDIATE')
  try {
    const result = fn()
    db.exec('COMMIT')
    return result
  } catch (error) {
    db.exec('ROLLBACK')
    throw error
  }
}
