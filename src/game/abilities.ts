import { t } from '../i18n.ts'
import { activeSpecials } from '../shared/special.ts'
import type { GameCommand } from '../shared/protocol.ts'
import { deliverCard } from './cards.ts'
import { check, inPlay, seat, type Game } from './table.ts'

export function useAbility(game: Game, from: string, command: Extract<GameCommand, { type: 'ability' }>) {
  check(inPlay(game) || game.phase === 'lobby', t('server.abilities.ended'))

  const ability = activeSpecials(game, 'ability').find(
    ({ role, effect }) => role.id === command.role && role.special?.[command.index] === effect,
  )
  check(ability, t('server.abilities.unavailable'))

  const { effect, ids, role } = ability
  const targets = effect.global ? ids : game.seats.map((player) => player.id)

  switch (effect.name) {
    case 'pointing': {
      check(!game.ballot && !game.pointing, t('server.abilities.voteInProgress'))
      const voters = [...new Set(command.voters ?? targets)]
      check(voters.length && voters.every((id) => targets.includes(id)), t('server.abilities.eligibleVoters'))
      game.pointing = { voters, choices: {} }
      break
    }
    case 'ghost-votes':
      check(inPlay(game) && !game.ballot, t('server.abilities.restoreBetweenVotes'))
      for (const player of game.seats) {
        if (player.status !== 'active' && targets.includes(player.id)) {
          player.finalVote = true
        }
      }
      break
    case 'distribute-roles':
      check(inPlay(game), t('server.abilities.dealFirst'))
      for (const to of targets) {
        const assignment = game.assignments[to]
        const shown = assignment.shownRole ?? assignment.role
        const name = game.script.characters.find((character) => character.id === shown)!.name
        deliverCard(game, {
          from,
          to,
          text: t('server.cards.character', { role: name }),
          choices: [],
        })
      }
      break
    default:
      throw Error(t('server.abilities.unknown'))
  }

  game.undo = null
  game.history.push(t(`server.history.ability.${effect.name}`, { role: role.name }))
}

export function point(game: Game, voter: string, target: string) {
  check(game.pointing && game.pointing.voters.includes(voter), t('server.abilities.cannotPoint'))
  check(!game.pointing.choices[voter], t('server.abilities.alreadyPointed'))
  seat(game, target)
  game.pointing.choices[voter] = target
}

export function closePointing(game: Game) {
  check(game.pointing, t('server.abilities.noGroupVote'))

  const choices = Object.values(game.pointing.choices)
  const results = game.seats
    .map(({ id }) => ({
      name: game.members[id].name,
      votes: choices.filter((choice) => choice === id).length,
    }))
    .filter((row) => row.votes)
    .sort((a, b) => b.votes - a.votes)
    .map(({ name, votes }) => t('server.events.groupVoteResult', { player: name, votes }))

  game.events.push(
    results.length ? t('server.events.groupVote', { results: results.join(', ') }) : t('server.events.noVotes'),
  )
  delete game.pointing
}
