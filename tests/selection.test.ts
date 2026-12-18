import { expect, it } from 'vitest'
import { apply, initialGame, join, loadScript } from '../src/game/index.ts'
import type { Category, Composition } from '../src/shared/protocol.ts'

function role(id: string, category: Category, name?: string) {
  return {
    id,
    name: id,
    category,
    ability: 'Test',
    special: name ? [{ type: 'selection', name }] : [],
  }
}

function lobby(characters: ReturnType<typeof role>[], mix?: Composition) {
  const script = loadScript({
    schemaVersion: 1,
    id: 'selection',
    name: 'Selection',
    author: 'Test',
    characters,
    firstNight: [],
    otherNights: [],
    compositions: mix ? { 5: mix } : {},
  })
  const person = (id: string) => ({ id, name: id, avatar: 'tree', pronouns: '' })
  const game = initialGame(person('keeper'), script)
  for (let i = 0; i < 5; i++) {
    const id = String(i)
    join(game, person(id))
    apply(game, id, { type: 'sit' })
  }
  return game
}

const town = role('town', 'Town')
const helper = role('helper', 'Hellspawn')
const leader = role('leader', 'Archfiend')
const hidden = role('hidden', 'Town', 'bag-disabled')

it('keeps disabled characters out of deals but allows later assignment and individual repeats', () => {
  const repeat = role('repeat', 'Town', 'bag-duplicate')
  const game = lobby([town, repeat, hidden, helper, leader])
  const deal = { type: 'deal', random: true, roles: ['town', 'repeat', 'hidden', 'helper', 'leader'] }
  expect(() => apply(game, 'keeper', deal)).toThrow(/after the deal/)
  expect(() => apply(game, 'keeper', { ...deal, roles: deal.roles.with(2, 'town') })).toThrow(/only once/)
  apply(game, 'keeper', { type: 'suggest' })
  expect(game.suggestion?.toSorted()).toEqual(['helper', 'leader', 'repeat', 'repeat', 'town'])
  apply(game, 'keeper', { ...deal, roles: game.suggestion })
  apply(game, 'keeper', { type: 'assign', id: '0', role: 'hidden', team: 'Town' })
  expect(game.assignments['0'].role).toBe('hidden')
})

it('requires the matching alignment grant in the actual lineup and reserves its seat when drawing', () => {
  const good = role('good', 'Hellspawn', 'good-duplicate')
  const evil = role('evil', 'Town', 'evil-duplicate')
  const game = lobby([town, helper, good, evil, leader], { Town: 3, Hellspawn: 1, Archfiend: 1 })
  const deal = { type: 'deal', random: false, roles: ['town', 'town', 'evil', 'good', 'leader'] }
  expect(() => apply(game, 'keeper', { ...deal, roles: deal.roles.with(3, 'helper') })).toThrow(/only once/)
  expect(() => apply(game, 'keeper', { ...deal, roles: ['town', 'town', 'good', 'leader', 'leader'] })).toThrow(
    /only once/,
  )
  apply(game, 'keeper', { type: 'suggest' })
  expect(game.suggestion).toContain('good')
  apply(game, 'keeper', { ...deal, roles: ['town', 'town', 'evil', 'good', 'good'] })
  expect(game.assignments['4'].role).toBe('good')
})
