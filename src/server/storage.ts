import { DatabaseSync } from 'node:sqlite'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import type { Credential, CredentialStore } from '@earendil-works/pi-ai'

// One local app process. Serialize refreshes across concurrent browser tabs.
export function credentialStore(directory: string): CredentialStore {
  mkdirSync(directory, { recursive: true, mode: 0o700 })
  const db = new DatabaseSync(join(directory, 'auth.sqlite'))
  db.exec(
    `CREATE TABLE IF NOT EXISTS credentials (provider TEXT PRIMARY KEY, content TEXT NOT NULL)`,
  )
  const get = db.prepare('SELECT content FROM credentials WHERE provider=?')
  let lock = Promise.resolve()
  function serialize<T>(fn: () => Promise<T>) {
    const result = lock.then(fn)
    lock = result.then(
      () => {},
      () => {},
    )
    return result
  }
  async function read(provider: string): Promise<Credential | undefined> {
    const row = get.get(provider)
    return row ? JSON.parse(String(row.content)) : undefined
  }
  return {
    read,
    async list() {
      return db
        .prepare(
          `SELECT provider AS providerId, json_extract(content,'$.type') AS type FROM credentials`,
        )
        .all() as { providerId: string; type: Credential['type'] }[]
    },
    modify(provider, fn) {
      return serialize(async () => {
        const old = await read(provider)
        const next = await fn(old)
        if (next)
          db.prepare('INSERT OR REPLACE INTO credentials VALUES (?,?)').run(
            provider,
            JSON.stringify(next),
          )
        return next ?? old
      })
    },
    delete(provider) {
      return serialize(async () => {
        db.prepare('DELETE FROM credentials WHERE provider=?').run(provider)
      })
    },
  }
}
