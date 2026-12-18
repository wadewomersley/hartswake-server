import { t } from './i18n.ts'
import { createServer } from './server/routes.ts'
import { openSqlite } from './storage/sqlite/index.ts'
import type { VoiceConfig } from './server/media.ts'

const legacySetupMinLength = 16
const defaultPort = 3100
const env = process.env
const origin = new URL(env.PUBLIC_URL || 'http://localhost:5173')

if (origin.protocol !== 'https:' && !['localhost', '127.0.0.1'].includes(origin.hostname)) {
  throw Error(t('server.startup.https'))
}
if (!env.SETUP_CODE || (!/^[a-z0-9]{12}$/.test(env.SETUP_CODE) && env.SETUP_CODE.length < legacySetupMinLength)) {
  throw Error(t('server.startup.setup'))
}

let voice: VoiceConfig | undefined
if (env.LIVEKIT_URL) {
  const url = env.LIVEKIT_URL
  const key = env.LIVEKIT_API_KEY
  const secret = env.LIVEKIT_API_SECRET
  const insecureVoice = origin.protocol === 'https:' && !url.startsWith('wss://')

  if (!key || !secret || insecureVoice) {
    throw Error(t('server.startup.voice'))
  }

  voice = { url, key, secret }
}

const app = await createServer({
  origin: origin.origin,
  store: openSqlite(env.DB_PATH || 'data/hartswake.sqlite'),
  setup: env.SETUP_CODE,
  voice,
  proxy: env.TRUST_PROXY === '1',
})

await app.listen({ port: Number(env.PORT || defaultPort), host: env.HOST || '0.0.0.0' })
console.log(t('server.startup.listening', { origin: origin.origin }))

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.once(signal, () => app.close())
}
