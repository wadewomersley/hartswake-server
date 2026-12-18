import { randomUUID } from 'node:crypto'
import { AccessToken, TrackSource } from 'livekit-server-sdk'
import { t } from '../i18n.ts'
import { check } from './check.ts'
import { mediaCommand, openRooms } from '../shared/commands.ts'
import type { Phase } from '../shared/protocol.ts'
import type { Game } from '../game/table.ts'
import { NightWatch } from './nightWatch.ts'
import type { Channel, MediaEvent, MediaState } from '../shared/media.ts'

export interface VoiceConfig {
  url: string
  key: string
  secret: string
}

type GroupRequest = { from: string; to: string; kind: 'invite' | 'knock' }

function channel(members: string[], openRoom?: Channel['openRoom']): Channel {
  return { id: randomUUID(), members, openRoom }
}

export class Media {
  readonly watch = new NightWatch()
  private keys: MediaState['keys'] = {}
  private lobby = channel([])
  private spectators = channel([])
  private unseated = new Set<string>()
  private groups: Channel[] = []
  private requests: GroupRequest[] = []
  private speakers = new Set<string>()
  private phase?: Phase
  private keepers: string[] = []
  private voice?: VoiceConfig

  constructor(voice?: VoiceConfig) {
    this.voice = voice
  }

  sync(game: Game) {
    this.watch.sync(game)

    const phaseChanged = this.phase !== game.phase
    const nightBoundary = this.phase === 'night' || game.phase === 'night'
    const endDiscussions = ['lobby', 'finished', 'reveal'].includes(game.phase)
    if (phaseChanged && (nightBoundary || endDiscussions)) {
      this.recall()
    }

    this.phase = game.phase
    this.keepers = game.keepers

    this.unseated = new Set(Object.keys(game.members))
    for (const seat of game.seats) {
      this.unseated.delete(seat.id)
    }
    this.syncSpectators()

    const spectatorsCanSpeak = game.phase === 'lobby' || game.phase === 'finished'
    const allowed = spectatorsCanSpeak
      ? Object.keys(game.members)
      : [...game.keepers, ...game.seats.map((seat) => seat.id)]
    const nextSpeakers = new Set(allowed)
    const changed = Object.keys(this.keys).filter((id) => this.speakers.has(id) !== nextSpeakers.has(id))
    this.speakers = nextSpeakers

    for (const id of changed) {
      this.leave(id)
    }
    if (changed.length) {
      this.rotateLobby()
    }
  }

  private syncSpectators() {
    const members = Object.keys(this.keys).filter((id) => this.unseated.has(id))
    const previous = this.spectators.members
    if (members.length !== previous.length || members.some((id, index) => previous[index] !== id)) {
      this.spectators = channel(members)
    }
  }

  private rotateLobby() {
    const members = Object.keys(this.keys)
    const rank = (id: string) => (this.speakers.has(id) ? 0 : 1)
    this.lobby = channel(members.sort((left, right) => rank(left) - rank(right)))
  }

  private recall() {
    this.groups = []
    this.requests = []
  }

  private leave(id: string) {
    this.requests = this.requests.filter((request) => request.from !== id && request.to !== id)

    const remaining: Channel[] = []
    for (const group of this.groups) {
      const members = group.members.filter((member) => member !== id)
      const minimumMembers = group.openRoom ? 1 : 2
      if (members.length < minimumMembers) {
        continue
      }
      if (this.phase === 'night' && !members.some((member) => this.keepers.includes(member))) {
        continue
      }

      const unchanged = members.length === group.members.length
      remaining.push(unchanged ? group : channel(members, group.openRoom))
    }
    this.groups = remaining
  }

  remove(id: string) {
    this.watch.disconnect(id)
    this.leave(id)
    delete this.keys[id]
    this.rotateLobby()
    this.syncSpectators()
  }

  view(id: string): MediaState {
    const incoming = this.requests.filter((request) => request.to === id)
    const visibleRooms = this.phase === 'night' ? [] : openRooms

    return {
      ...this.watch.view(id),
      keys: this.keys,
      public: this.lobby,
      spectators: this.spectators.members.includes(id) ? this.spectators : undefined,
      rooms: visibleRooms.map((name) => ({
        name,
        members: this.groups.find((group) => group.openRoom === name)?.members ?? [],
      })),
      group: this.groups.find((group) => group.members.includes(id)),
      groups: this.phase === 'night' ? [] : this.groups.map((group) => group.members),
      invitations: incoming.filter((request) => request.kind === 'invite').map((request) => request.from),
      knocks: incoming.filter((request) => request.kind === 'knock').map((request) => request.from),
      voice: !!this.voice,
    }
  }

  private async voiceGrant(id: string, room: string): Promise<MediaEvent> {
    const view = this.view(id)
    const belongsToRoom = view.public.id === room || view.group?.id === room
    check(this.voice && belongsToRoom, t('server.media.voiceUnavailable'))

    const token = new AccessToken(this.voice.key, this.voice.secret, { identity: id, ttl: 60 })
    const canPublish = this.speakers.has(id)
    token.addGrant({
      room,
      roomJoin: true,
      canSubscribe: true,
      canPublishData: false,
      canPublish,
      canPublishSources: canPublish ? [TrackSource.MICROPHONE] : [],
    })
    return { type: 'voice', room, token: await token.toJwt(), url: this.voice.url }
  }

  private requestGroup(from: string, to: string, kind: GroupRequest['kind']) {
    if (this.phase === 'night') {
      check(this.keepers.includes(from) && kind === 'invite', t('server.media.nightInvites'))
    }

    this.requests = this.requests.filter((request) => {
      if (request.from === from && request.to === to) {
        return false
      }
      const answersKnock = kind === 'invite' && request.kind === 'knock' && request.from === to && request.to === from
      return !answersKnock
    })
    this.requests.push({ from, to, kind })
  }

  private acceptInvitation(id: string, inviter: string) {
    const invited = this.requests.some(
      (request) => request.to === id && request.from === inviter && request.kind === 'invite',
    )
    check(invited, t('server.media.expired'))
    check(this.phase !== 'night' || this.keepers.includes(inviter), t('server.media.nightExpired'))

    this.leave(id)

    const existing = this.groups.find((group) => group.members.includes(inviter))
    if (existing) {
      this.groups.splice(this.groups.indexOf(existing), 1)
    }

    const members = existing?.members ?? [inviter]
    this.groups.push(channel([...members, id], existing?.openRoom))
  }

  async handle(id: string, raw: unknown, send: (id: string, event: MediaEvent) => void) {
    const command = mediaCommand.parse(raw)
    if (command.type === 'keys') {
      check(!this.keys[id], t('server.media.alreadyRegistered'))
      this.keys[id] = { box: command.box, signing: command.signing }
      this.rotateLobby()
      this.syncSpectators()
      return true
    }

    check(this.keys[id], t('server.media.connecting'))
    if (command.type === 'eyes') {
      this.watch.change(id, command.mode)
      return true
    }

    if (command.type === 'voice') {
      const grant = await this.voiceGrant(id, command.room)
      send(id, grant)
      return false
    }

    if (command.type === 'spectator') {
      const { room, to, data } = command
      const { members } = this.spectators
      const sameRoom = room === this.spectators.id && members.includes(id) && members.includes(to)
      check(id !== to && sameRoom, t('server.media.spectatorUnavailable'))
      send(to, { type: 'spectator', room, from: id, data })
      return false
    }

    check(this.speakers.has(id), t('server.media.useSpectator'))
    switch (command.type) {
      case 'joinRoom': {
        check(this.phase !== 'night', t('server.media.publicAtNight'))

        const existing = this.groups.find((group) => group.openRoom === command.name)
        if (existing?.members.includes(id)) {
          return false
        }

        this.leave(id)
        if (existing) {
          this.groups.splice(this.groups.indexOf(existing), 1)
        }
        this.groups.push(channel([...(existing?.members ?? []), id], command.name))
        return true
      }
      case 'depart':
        this.leave(id)
        return true
      case 'recall':
        check(this.keepers.includes(id), t('server.room.keeperOnly'))
        this.recall()
        return true
    }

    const recipient = command.to
    check(this.keys[recipient] && recipient !== id, t('server.media.offline'))

    if (command.type === 'direct') {
      check(this.speakers.has(recipient), t('server.media.noPrivateMessages'))
      const restricted = this.phase === 'night' && !this.keepers.includes(id) && !this.keepers.includes(recipient)
      if (restricted) {
        this.watch.direct(id, recipient)
      }

      send(recipient, { type: 'direct', from: id, data: command.data })
      return restricted
    }

    if (command.type === 'sealed') {
      send(recipient, { type: 'sealed', from: id, data: command.data })
      return false
    }

    check(this.speakers.has(recipient), t('server.media.noSpectatorCalls'))
    switch (command.type) {
      case 'knock':
      case 'invite':
        this.requestGroup(id, recipient, command.type)
        break
      case 'decline':
        this.requests = this.requests.filter((request) => request.from !== recipient || request.to !== id)
        break
      case 'accept':
        this.acceptInvitation(id, recipient)
        break
    }
    return true
  }
}
