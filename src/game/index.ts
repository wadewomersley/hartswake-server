import { t } from '../i18n.ts'
import { msPerSecond } from '../shared/units.ts'
import { closePointing, point, useAbility } from './abilities.ts'
import { tally, type Assignment, type Ballot, type GameCommand, type Team } from '../shared/protocol.ts'
import { assignShownRoles, character, deal, shuffle, suggest } from './deal.ts'
import {
  type Game,
  check,
  inPlay,
  kick,
  member,
  moveSeat,
  rematch,
  removeSeat,
  replacePlayer,
  seat,
  setAccess,
  takeSeat,
} from './table.ts'
import { answerCard, closeCodices, sendCards } from './cards.ts'
import { revealToken } from '../shared/special.ts'
import { parseCommand } from './commands.ts'
import { archiveSecretVotes, castVote, executionResult, nomination, secretVoting, updateTimer } from './council.ts'

export { type Game, changeScript, initialGame, join, view } from './table.ts'
export { builtin, loadScript, loadStoredScript } from './scripts.ts'

function clearHands(game: Game) {
  for (const player of game.seats) {
    player.hand = false
  }
}

function advance(game: Game, execute?: string) {
  check(inPlay(game), t('server.play.noGame'))
  check(!game.ballot, t('server.play.finishNomination'))

  const candidate = game.phase === 'council' ? executionResult(game).proposed : null
  check((execute ?? null) === candidate, t('server.play.confirmExecution'))

  if (candidate) {
    correctSeat(game, { type: 'status', id: candidate, status: 'executed', finalVote: true })
  }

  game.undo = null
  game.timer = null
  clearHands(game)
  closeCodices(game)

  if (game.phase !== 'day') {
    delete game.firstActiveCard
  }

  if (game.phase === 'night') {
    game.phase = 'day'
    game.events.push(t('server.events.dayStarted', { round: game.round }))
  } else if (game.phase === 'day') {
    game.phase = 'council'
    game.events.push(t('server.events.openNominations', { round: game.round }))
  } else {
    archiveSecretVotes(game)
    game.phase = 'night'
    game.round++
    game.step = 0
    game.completed = []
    game.ballots = []
    game.events.push(t('server.events.closeNominations', { round: game.round }))
  }
}

function updateNightStep(game: Game, index: number, completed?: boolean) {
  check(game.phase === 'night', t('server.play.nightOnly'))
  const order = game.round === 1 ? game.script.firstNight : game.script.otherNights
  check(index < order.length, t('server.play.unknownStep'))
  saveForUndo(game)
  game.step = index

  if (completed === undefined) {
    return
  }

  game.completed = game.completed.filter((step) => step !== index)
  if (completed) {
    game.completed.push(index)
  }
}

function saveForUndo(game: Game, log?: 'events' | 'history') {
  const { seats, assignments, reminders, step, completed, ballot, ballots, privateFinalVotes = false } = game
  const before = structuredClone({ seats, assignments, reminders, step, completed, ballot, ballots, privateFinalVotes })
  game.undo = log ? { before, log, index: game[log].length } : { before }
}

function undo(game: Game) {
  check(game.undo, t('server.play.nothingToUndo'))
  const { before, log, index } = game.undo

  if (log && index !== undefined) {
    game[log].splice(index, 1)
  }

  // Hands may have changed since the action we're undoing.
  for (const player of before.seats) {
    player.hand = seat(game, player.id).hand
  }

  if (before.ballot?.stage === 'voting' && before.ballot.votes.length !== game.ballot?.votes.length) {
    resetTurnDeadline(before.ballot)
  }

  Object.assign(game, before)
  game.undo = null
}

function requireBallot(game: Game) {
  check(game.phase === 'council' && game.ballot, t('server.vote.noNomination'))
  return game.ballot
}

function nominate(game: Game, accuser: string, accused: string) {
  check(game.phase === 'council' && !game.ballot, t('server.vote.waitNominations'))
  check(seat(game, accuser).status === 'active', t('server.vote.activeOnly'))
  check(!game.ballots.some((ballot) => ballot.accused === accused), t('server.vote.alreadyNominated'))

  game.undo = null
  game.ballot = nomination(game.seats, accuser, accused)
  clearHands(game)

  if (secretVoting(game)) {
    game.ballot.hidden = true
  }
}

function setVotePrivacy(game: Game, hidden: boolean) {
  const ballot = requireBallot(game)
  check(ballot.stage !== 'voting' && (ballot.hidden || secretVoting(game)), t('server.vote.privacyLocked'))
  saveForUndo(game)

  if (hidden) {
    clearHands(game)
  }
  ballot.hidden = hidden
}

function startDefence(game: Game) {
  const ballot = requireBallot(game)
  check(ballot.stage === 'accusation', t('server.vote.defenceStarted'))
  saveForUndo(game)
  ballot.stage = 'defence'
}

function resetTurnDeadline(ballot: Ballot) {
  if (ballot.turnSeconds && ballot.votes.length < ballot.order.length) {
    ballot.deadline = Date.now() + ballot.turnSeconds * msPerSecond
  } else {
    delete ballot.deadline
  }
}

function startVote(game: Game, turnSeconds?: number) {
  const ballot = requireBallot(game)
  check(ballot.stage === 'defence', t('server.vote.hearDefence'))
  saveForUndo(game)
  ballot.stage = 'voting'

  if (turnSeconds) {
    ballot.turnSeconds = turnSeconds
  }

  resetTurnDeadline(ballot)
}

function recordVote(game: Game, actorId: string, isKeeper: boolean, command: Extract<GameCommand, { type: 'vote' }>) {
  const voter = command.id ?? actorId
  check(isKeeper || voter === actorId, t('server.vote.ownVote'))

  const ballot = requireBallot(game)
  saveForUndo(game)

  const mayCorrectVote = isKeeper && !command.currentOnly
  const player = seat(game, voter)
  const currentVoter = ballot.order[ballot.votes.length]

  castVote(game, ballot, player, command.yes, mayCorrectVote)

  if (currentVoter === voter) {
    resetTurnDeadline(ballot)
  }
  player.hand = false
}

function closeVote(game: Game, ballot: Ballot) {
  check(ballot.stage === 'voting', t('server.vote.startFirst'))

  for (const voter of ballot.order.slice(ballot.votes.length)) {
    ballot.votes.push({ voter, yes: false, finalVote: seat(game, voter).finalVote })
  }

  const yesVoters: string[] = []

  for (const vote of ballot.votes) {
    if (!vote.yes) {
      continue
    }

    if (vote.finalVote) {
      seat(game, vote.voter).finalVote = false
    }

    yesVoters.push(game.members[vote.voter].name)
  }

  ballot.stage = 'closed'
  delete ballot.deadline

  game.ballots.push(ballot)
  game.ballot = null

  clearHands(game)

  const accuser = game.members[ballot.accuser].name
  const accused = game.members[ballot.accused].name

  if (ballot.hidden) {
    game.privateFinalVotes = true
    game.events.push(t('server.events.secretVote', { accuser, accused }))
    return
  }

  game.events.push(
    t('server.events.vote', {
      accuser,
      accused,
      total: tally(ballot),
      threshold: ballot.threshold,
      voters: yesVoters.join(', '),
    }),
  )
}

function correctSeat(game: Game, command: Extract<GameCommand, { type: 'assign' | 'status' | 'reminders' }>) {
  const { id } = command
  const player = seat(game, id)
  check(inPlay(game), t('server.play.correctDuringPlay'))
  const name = game.members[id].name

  switch (command.type) {
    case 'assign': {
      const role = character(game.script, command.role)
      const previous = game.assignments[id]

      const assignment: Assignment = { role: role.id, team: command.team }
      const shownRole = command.shownRole ?? (previous.role === role.id ? previous.shownRole : undefined)
      if (shownRole) {
        assignment.shownRole = shownRole
      }

      const assignments = { ...game.assignments, [id]: assignment }
      assignShownRoles(game.script, assignments)
      saveForUndo(game, 'history')
      game.assignments = assignments
      game.history.push(
        t('server.history.roleChanged', { name, role: role.name, team: t(`common.team.${command.team}`) }),
      )
      return
    }
    case 'status': {
      if (game.ballot) {
        const votedYes = game.ballot.votes.some((vote) => vote.voter === id && vote.yes)
        check(votedYes && player.status === 'active' && command.status === 'executed', t('server.play.executeYesVoter'))
      }

      const statusChanged = player.status !== command.status
      saveForUndo(game, statusChanged ? 'events' : undefined)
      player.status = command.status
      player.finalVote = player.status !== 'active' && command.finalVote

      if (statusChanged) {
        game.events.push(t(`server.events.status.${player.status}`, { player: name }))
      }
      return
    }
    case 'reminders':
      check(revealChanges(game, command.reminders).length <= 1, t('server.play.removeRevealReminder'))
      saveForUndo(game)
      game.reminders[id] = command.reminders
      return
  }
}

function revealChanges(game: Game, tokens: string[]) {
  return game.script.characters.filter((role) => {
    const token = revealToken(role)
    return token && tokens.includes(token)
  })
}

function endPlay(game: Game) {
  check(inPlay(game), t('server.play.activeOnly'))

  for (const [id, reminders] of Object.entries(game.reminders)) {
    const [replacement] = revealChanges(game, reminders)
    if (!replacement) {
      continue
    }

    const previous = game.assignments[id]
    game.beforeReveal ??= {}
    game.beforeReveal[id] = previous
    game.assignments[id] = { role: replacement.id, team: previous.team }
    game.history.push(t('server.history.revealChanged', { player: game.members[id].name, role: replacement.name }))
  }

  closeCodices(game)
  delete game.firstActiveCard
  delete game.pointing
  archiveSecretVotes(game)

  game.phase = 'reveal'
  game.undo = null
  game.timer = null
  game.ballot = null
  clearHands(game)
  game.events.push(t('server.events.revealStarted'))
}

function revealCharacters(game: Game, ids: string[]) {
  check(game.phase === 'reveal', t('server.play.startReveal'))

  for (const id of new Set(ids)) {
    seat(game, id)
    const { role, team } = game.assignments[id]
    game.revealed[id] = { role, team }
  }
}

function finishGame(game: Game, winner: Team) {
  check(game.phase === 'reveal', t('server.play.chooseWinner'))
  clearHands(game)
  game.phase = 'finished'
  game.winner = winner
  game.events.push(t('server.events.winner', { winner: t(`common.team.${winner}`) }))
}

export function apply(game: Game, actorId: string, input: unknown): void {
  const actor = member(game, actorId)
  const command = parseCommand(input)
  const isKeeper = game.keepers.includes(actorId)

  if (game.pointing && ['advance', 'deal', 'nominate', 'shuffle'].includes(command.type)) {
    throw Error(t('server.play.closeGroupVote'))
  }

  switch (command.type) {
    case 'point':
      return point(game, actorId, command.id)
    case 'sit':
      return takeSeat(game, actorId)
    case 'stand':
      check(game.phase === 'lobby', t('server.play.leaveInLobby'))
      removeSeat(game, actorId)
      return
    case 'hand':
    case 'toggleHand': {
      check(game.phase !== 'lobby', t('server.play.handAfterDeal'))
      const player = seat(game, actorId)

      if (game.ballot) {
        check(!game.ballot.hidden && player.status === 'active', t('server.vote.handsUnavailable'))
        check(!game.ballot.votes.some((vote) => vote.voter === actorId), t('server.vote.alreadyCounted'))
      }

      player.hand = command.type === 'hand' ? command.value : !player.hand
      return
    }
    case 'nominate':
      check(isKeeper || command.nominator === undefined, t('server.vote.spokenNomination'))
      return nominate(game, command.nominator ?? actorId, command.id)
    case 'vote':
      return recordVote(game, actorId, isKeeper, command)
    case 'answer':
      return answerCard(game, actor, command)
  }

  check(isKeeper, t('server.play.keeperOnly'))

  switch (command.type) {
    case 'keeper':
    case 'inform':
      return setAccess(game, actorId, command)
    case 'kick':
      return kick(game, actorId, command.id)
    case 'replace':
      return replacePlayer(game, command.id, command.replacement)
    case 'assign':
    case 'reminders':
    case 'status':
      return correctSeat(game, command)

    case 'move':
      return moveSeat(game, command.id, command.index)
    case 'lock':
      game.locked = command.value
      return
    case 'shuffle':
      check(!game.ballot, t('server.play.finishNomination'))
      if (inPlay(game)) {
        saveForUndo(game)
      }
      return shuffle(game.seats)
    case 'suggest':
      return suggest(game)
    case 'deal':
      return deal(game, command.roles, command.random)
    case 'advance':
      return advance(game, command.execute)

    case 'note':
      if (command.personal) {
        game.privateNotes[actorId] = command.text
      } else {
        game.notes = command.text
      }
      return
    case 'nightStep':
      return updateNightStep(game, command.index, command.completed)
    case 'card':
      return sendCards(game, actorId, command)
    case 'announce':
      game.events.push(t('server.events.announcement', { player: actor.name, text: command.text }))
      return
    case 'timer':
      game.timer = updateTimer(game.timer, command)
      return

    case 'ability':
      return useAbility(game, actorId, command)
    case 'cancelPointing':
      delete game.pointing
      return
    case 'closePointing':
      return closePointing(game)
    case 'secretVote':
      return setVotePrivacy(game, command.value)
    case 'defence':
      return startDefence(game)
    case 'startVote':
      return startVote(game, command.turnSeconds)
    case 'countHand': {
      const ballot = requireBallot(game)
      const player = seat(game, command.id)
      const yes = !ballot.hidden && player.status === 'active' && player.hand
      return recordVote(game, actorId, isKeeper, { type: 'vote', id: player.id, yes, currentOnly: true })
    }
    case 'closeVote':
      saveForUndo(game, 'events')
      return closeVote(game, requireBallot(game))
    case 'cancelVote':
      requireBallot(game)
      saveForUndo(game)
      game.ballot = null
      clearHands(game)
      return

    case 'undo':
      return undo(game)
    case 'end':
      return endPlay(game)
    case 'reveal':
      return revealCharacters(game, command.ids)
    case 'finish':
      return finishGame(game, command.winner)
    case 'rematch':
      return rematch(game)
  }
}
