import { createInstance } from 'i18next'
import { z } from 'zod'
import { validationMessage } from './shared/validation.ts'
import common from './locales/en/common.json' with { type: 'json' }
import server from './locales/en/server.json' with { type: 'json' }

const en = { translation: { common, server } }

declare module 'i18next' {
  interface CustomTypeOptions {
    resources: typeof en
    strictKeyChecks: true
  }
}

const i18n = createInstance()
void i18n.init({
  resources: { en },
  lng: 'en',
  fallbackLng: 'en',
  initAsync: false,
  interpolation: { escapeValue: false },
})

export const t = i18n.t
z.config({ customError: (issue) => validationMessage(issue, t) })
