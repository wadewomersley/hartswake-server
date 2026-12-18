import { t } from '../i18n.ts'
import { msPerSecond } from '../shared/units.ts'
import { activeSpecials, voteWeight } from '../shared/special.ts'
import { tally } from '../shared/protocol.ts'
import type { Game } from './table.ts'
import type { Ballot, GameCommand, Seat, Timer } from '../shared/protocol.ts'

export function updateTimer(timer: Timer | null, command: Extract<GameCommand, { type: 'timer' }>): Timer | null {
  const now = Date.now()
  const deltaMs = (command.seconds ?? 0) * msPerSecond

  if (command.action === 'cancel') {
    return null
  }

  if (command.action === 'start') {
    if (deltaMs <= 0) {
      throw new Error(t('server.timer.positiveDuration'))
    }
    return { duration: deltaMs, remaining: deltaMs, deadline: now + deltaMs }
  }

  if (!timer) {
    throw new Error(t('server.timer.startFirst'))
  }

  const remaining = timer.deadline === null ? timer.remaining : Math.max(0, timer.deadline - now)

  switch (command.action) {
    case 'adjust': {
      const adjusted = Math.max(0, remaining + deltaMs)
      return { ...timer, remaining: adjusted, deadline: timer.deadline === null ? null : now + adjusted }
    }
    case 'pause':
      return { ...timer, remaining, deadline: null }
    case 'resume':
      if (remaining <= 0) {
        throw new Error(t('server.timer.expired'))
      }
      return { ...timer, remaining, deadline: now + remaining }
    case 'reset':
      return { ...timer, remaining: timer.duration, deadline: null }
  }
}

export function nomination(seats: Seat[], accuser: string, accused: string): Ballot {
  const active = seats.filter((seat) => seat.status === 'active')
  if (accuser === accused || !active.some((seat) => seat.id === accused)) {
    throw new Error(t('server.vote.chooseOther'))
  }

  const afterNominee = seats.findIndex((seat) => seat.id === accused) + 1
  const order = [...seats.slice(afterNominee), ...seats.slice(0, afterNominee)]
    .filter((seat) => seat.status === 'active' || seat.finalVote)
    .map((seat) => seat.id)

  return {
    accuser,
    accused,
    order,
    votes: [],
    stage: 'accusation',
    threshold: Math.ceil(active.length / 2),
  }
}

export function secretVoting(game: Game) {
  return activeSpecials(game, 'vote').some(({ effect }) => effect.name === 'hidden')
}

export function castVote(game: Game, ballot: Ballot, player: Seat, yes: boolean, mayCorrectVote: boolean) {
  if (ballot.stage !== 'voting') {
    throw new Error(t('server.vote.notOpen'))
  }

  const voter = player.id
  const prior = ballot.votes.find((vote) => vote.voter === voter)
  const allowed = prior ? mayCorrectVote : ballot.order[ballot.votes.length] === voter

  if (!allowed) {
    throw new Error(t('server.vote.waitTurn'))
  }
  if (prior?.yes === yes) {
    return
  }

  const weight = yes ? voteWeight(game.script, game.reminders[voter]) : 1
  if (weight === null) {
    throw Error(t('server.vote.weightLimit'))
  }

  const choice = { yes, weight: weight === 1 ? undefined : weight }
  if (prior) {
    Object.assign(prior, choice)
  } else {
    ballot.votes.push({ voter, finalVote: player.finalVote, ...choice })
  }
}

export function publicBallot(ballot: Ballot, viewer: string, privateFinalVotes = false): Ballot {
  if (!ballot.hidden && !privateFinalVotes) {
    return ballot
  }

  const yourTurn = ballot.stage === 'voting' && ballot.order[ballot.votes.length] === viewer
  const votes = ballot.hidden ? [] : ballot.votes.filter((vote) => !vote.finalVote || vote.yes || vote.voter === viewer)
  // The full queue would give away who still has a final vote.
  const order = votes.map((vote) => vote.voter)
  if (yourTurn) {
    order.push(viewer)
  }

  const visible = { ...ballot, votes, order }
  if (!yourTurn) {
    delete visible.deadline
  }
  return visible
}

export function executionResult(game: Game) {
  let highest = 0
  let candidate: string | null = null

  for (const ballot of game.ballots) {
    const votes = tally(ballot)
    if (votes < ballot.threshold || votes < highest) {
      continue
    }

    // A tie clears the candidate but leaves the score to beat.
    candidate = votes === highest ? null : ballot.accused
    highest = votes
  }

  if (candidate && !game.seats.some((seat) => seat.id === candidate && seat.status === 'active')) {
    return { proposed: null }
  }
  return { proposed: candidate, executionVotes: highest }
}

export function archiveSecretVotes(game: Game) {
  for (const [index, ballot] of game.ballots.entries()) {
    if (!ballot.hidden) {
      continue
    }

    const results = ballot.votes.map(({ voter, yes, weight }) => {
      const player = game.members[voter].name
      if (!yes) {
        return t('server.history.voteNo', { player })
      }
      if (weight === undefined) {
        return t('server.history.voteYes', { player })
      }
      return t('server.history.voteWeighted', { player, weight })
    })

    game.history.push(
      t('server.history.secretVote', {
        round: game.round,
        number: index + 1,
        accuser: game.members[ballot.accuser].name,
        accused: game.members[ballot.accused].name,
        total: tally(ballot),
        results: results.join(', '),
      }),
    )
  }
}
