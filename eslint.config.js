import babelParser from '@babel/eslint-parser'
import checkFile from 'eslint-plugin-check-file'
import i18next from 'eslint-plugin-i18next'

const labelFields = '/^(title|label|submit|description|message|error|text|placeholder)$/'
const messageCalls = '/^(Error|TypeError|notify|confirm|alert|setError|check)$/'
const singleWord = 'Literal[value=/^[A-Za-z]+$/]'

export default [
  { ignores: ['dist/**', 'coverage/**'] },
  {
    files: ['**/*.{js,mjs,ts,tsx}'],
    plugins: { 'check-file': checkFile },
    rules: {
      'check-file/filename-naming-convention': [
        'error',
        {
          '**/*.{js,mjs,ts}': 'CAMEL_CASE',
          '**/*.tsx': 'PASCAL_CASE',
        },
        { ignoreMiddleExtensions: true },
      ],
    },
  },
  {
    files: ['**/*.{ts,tsx}'],
    languageOptions: {
      parser: babelParser,
      parserOptions: {
        requireConfigFile: false,
        babelOptions: {
          parserOpts: { plugins: ['typescript', 'jsx'] },
        },
      },
    },
  },
  {
    rules: {
      curly: ['error', 'all'],
      'no-nested-ternary': 'error',
    },
  },
  {
    files: ['src/**/*.{js,jsx,ts,tsx,mjs}', 'scripts/**/*.{js,mjs,ts}'],
    plugins: { i18next },
    rules: {
      'no-magic-numbers': [
        'error',
        {
          ignore: [-1, 0, 1, 2],
          ignoreArrayIndexes: true,
          ignoreDefaultValues: true,
          ignoreNumericLiteralTypes: true,
          enforceConst: true,
        },
      ],
      'no-restricted-syntax': [
        'error',
        {
          selector: [
            `VariableDeclarator[id.name=${labelFields}] > ${singleWord}`,
            `Property[key.name=${labelFields}] > ${singleWord}`,
            `:matches(CallExpression, NewExpression)[callee.name=${messageCalls}] > ${singleWord}`,
          ].join(', '),
          message: 'Use a translation for this label or message.',
        },
      ],
      'i18next/no-literal-string': [
        'error',
        {
          mode: 'all',
          'should-validate-template': true,
          callees: { exclude: ['t', /\.(prepare|exec|header)$/, 'writeFileSync'] },
          words: {
            exclude: [
              /^[^a-zA-Z]+$/,
              /^[a-z0-9_.#/-][\w.:/#=-]*$/,
              /^[A-Z0-9_-]+$/,
              /^(Town|Cursed|Hellspawn|Archfiend|Good|Hunt|Rider|Crown)$/,
              /^(Pub|Village Hall|Orchard|Mill)$/,
              '; Secure',
            ],
          },
          message: 'Use a translation from src/locales instead of hardcoded text.',
        },
      ],
    },
  },
]
