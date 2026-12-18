import { globSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { expect, it } from 'vitest'

const server = resolve(import.meta.dirname, '..')
const client = process.env.CLIENT_CHECKOUT ?? ''

it.skipIf(!client)('keeps shared code and messages in sync with the client', () => {
  const files = (root: string) => globSync(['src/shared/**/*.ts', 'src/locales/*/common.json'], { cwd: root }).sort()
  const expected = files(server)
  expect(files(client)).toEqual(expected)
  for (const file of expected) {
    expect(readFileSync(join(client, file), 'utf8'), file).toBe(readFileSync(join(server, file), 'utf8'))
  }
})
