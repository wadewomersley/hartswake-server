import type { TFunction } from 'i18next'
import type { z } from 'zod'

export function validationMessage(issue: z.core.$ZodRawIssue, t: TFunction) {
  switch (issue.code) {
    case 'invalid_type':
      if (issue.input === undefined) {
        return t('common.validation.required')
      }
      switch (issue.expected) {
        case 'string':
          return t('common.validation.text')
        case 'number':
          return t('common.validation.number')
        case 'int':
          return t('common.validation.integer')
        case 'array':
          return t('common.validation.list')
        case 'object':
          return t('common.validation.object')
      }
      break
    case 'too_small':
    case 'too_big': {
      const minimum = issue.code === 'too_small'
      const count = Number(minimum ? issue.minimum : issue.maximum)
      if (issue.origin === 'string') {
        return t(minimum ? 'common.validation.minCharacters' : 'common.validation.maxCharacters', { count })
      }
      if (issue.origin === 'array') {
        return t(minimum ? 'common.validation.minItems' : 'common.validation.maxItems', { count })
      }
      return t(minimum ? 'common.validation.minimum' : 'common.validation.maximum', { count })
    }
    case 'invalid_format':
      return t('common.validation.format')
    case 'invalid_value':
      return t('common.validation.allowed', { values: issue.values.join(', ') })
    case 'unrecognized_keys':
      return t('common.validation.unknownFields', { fields: issue.keys.join(', ') })
  }

  return t('common.validation.invalid')
}
