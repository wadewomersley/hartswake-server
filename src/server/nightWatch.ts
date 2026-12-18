import { randomInt } from 'node:crypto'
import { t } from '../i18n.ts'
import type { Game } from '../game/table.ts'
import { activeSpecials } from '../shared/special.ts'
import type { MediaState } from '../shared/media.ts'
import { check } from './check.ts'

const maxSignalsPerObserver = 25
const spottingChanceOneIn = 10

type Mode = NonNullable<MediaState['eyes']>['mode']
interface Observer {
  mode: Mode
  signals: { index: number; full: boolean }[]
  contacted: Set<string>
}

export class NightWatch {
  private observers = new Map<string, Observer>()
  private spotted = new Map<string, Set<string>>()
  private seats: string[] = []
  private cards: Game['cards'] = []

  sync(game: Game) {
    const seats = game.seats.map(({ id }) => id)
    if (game.phase !== 'night' || this.seats.some((id, i) => seats[i] !== id)) {
      this.observers.clear()
      this.spotted.clear()
    }

    this.seats = seats
    this.cards = game.cards

    if (game.phase !== 'night') {
      return
    }

    const eligible = new Set(activeSpecials(game, 'player').flatMap(({ ids }) => ids))
    for (const id of this.observers.keys()) {
      if (!eligible.has(id)) {
        this.observers.delete(id)
      }
    }

    for (const id of eligible) {
      if (!this.observers.has(id)) {
        this.observers.set(id, { mode: 'closed', signals: [], contacted: new Set() })
      }
    }
  }

  disconnect(id: string) {
    this.observers.delete(id)
    this.spotted.delete(id)
    for (const observer of this.observers.values()) {
      observer.contacted.delete(id)
    }
  }

  change(id: string, mode: Mode) {
    const observer = this.observers.get(id)
    check(observer, t('server.media.eyesClosed'))
    observer.mode = mode
    if (mode === 'closed') {
      observer.signals = []
      observer.contacted.clear()
    }
  }

  observe(start: number) {
    for (const [id, observer] of this.observers) {
      if (observer.mode === 'closed') {
        continue
      }

      // Opening your eyes later shouldn't reveal earlier cards.
      const full = observer.mode === 'open'
      for (let index = start; index < this.cards.length; index++) {
        const { to } = this.cards[index]
        if (to === id) {
          continue
        }

        observer.signals.push({ index, full })
        if (observer.signals.length > maxSignalsPerObserver) {
          observer.signals.shift()
        }

        if (full && randomInt(spottingChanceOneIn) === 0) {
          const seen = this.spotted.get(to) ?? new Set<string>()
          seen.add(id)
          this.spotted.set(to, seen)
        }
      }
    }
  }

  private mayStart(id: string, to: string) {
    const observer = this.observers.get(id)
    if (!observer || observer.mode === 'closed') {
      return false
    }

    const distance = Math.abs(this.seats.indexOf(id) - this.seats.indexOf(to))
    return distance > 1 && distance < this.seats.length - 1
  }

  private allowed(id: string, to: string) {
    return this.mayStart(id, to) || this.observers.get(to)?.contacted.has(id)
  }

  direct(id: string, to: string) {
    check(this.seats.includes(to) && this.allowed(id, to), t('server.media.noPrivateMessages'))
    if (this.mayStart(id, to)) {
      this.observers.get(id)!.contacted.add(to)
    }
  }

  view(id: string): Pick<MediaState, 'eyes' | 'nightContacts' | 'spotted'> {
    const observer = this.observers.get(id)
    const spotted = this.spotted.get(id)
    const contacts = this.seats.filter((to) => this.allowed(id, to))
    return {
      nightContacts: contacts.length ? contacts : undefined,
      spotted: spotted ? [...spotted] : undefined,
      eyes: observer && {
        mode: observer.mode,
        signals: observer.signals.map(({ index, full }) => {
          const { to, text, choices, codex } = this.cards[index]
          return full ? { to, content: { text, choices, codex } } : { to }
        }),
      },
    }
  }
}
