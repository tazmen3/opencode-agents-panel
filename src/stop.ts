/**
 * Stops an agent and all those it called. OpenCode interrupts one session only: its helpers go on, and each one that
 * stops wakes its caller, which asks its model again. So the branch is stopped from the bottom up, and meanwhile none
 * of its agents may start another step.
 */
export interface Sessions {
  get(id: string): Promise<{ parentID?: string | null }>
  children(id: string): Promise<string[]>
  /** Whether there was something to interrupt. */
  interrupt(id: string): Promise<boolean>
}
/** One stop, shared by the sessions it covers: at work, then for a moment more, as the last notices still arrive. */
interface Halt { until: number }

const LIMIT = 10_000
const AFTER = 2_000
const QUIET = 150
const pause = (ms: number) => new Promise<void>((done) => setTimeout(done, ms))

export class Stopper {
  readonly #held = new Map<string, Halt>()
  readonly #running = new Map<string, Promise<number>>()
  readonly #sessions: Sessions
  constructor(sessions: Sessions) {
    this.#sessions = sessions
  }

  /** How many agents it stopped: none when they had just finished. */
  stop(id: string): Promise<number> {
    const now = this.#running.get(id)
    if (now) return now
    const work = this.#stop(id).finally(() => this.#running.delete(id))
    this.#running.set(id, work)
    return work
  }

  async #stop(top: string): Promise<number> {
    await this.#sessions.get(top)
    const halt: Halt = { until: Infinity }
    const end = Date.now() + LIMIT
    const stopped = new Set<string>()
    const mine = new Set<string>()
    let news = false
    const visit = async (id: string, above: ReadonlySet<string>): Promise<void> => {
      if (!mine.has(id)) news = true
      mine.add(id)
      this.#held.set(id, halt)
      const line = new Set([...above, id])
      const below = async () => {
        const all = (await this.#sessions.children(id)).filter((x) => !line.has(x))
        await Promise.all(all.map((x) => visit(x, line)))
      }
      await below()
      if (await this.#sessions.interrupt(id)) {
        news = true
        stopped.add(id)
      }
    }
    try {
      // Again until nothing moves: an agent may have called one more just before it stopped.
      do {
        if (Date.now() > end) throw new Error("still running")
        news = false
        await visit(top, new Set())
        await pause(QUIET)
      } while (news)
      return stopped.size
    } finally {
      halt.until = Date.now() + AFTER
      setTimeout(() => {
        for (const id of mine) if (this.#held.get(id) === halt) this.#held.delete(id)
      }, AFTER).unref?.()
    }
  }

  async #haltOf(id: string): Promise<Halt | undefined> {
    if (!this.#held.size) return undefined
    let halt = this.#held.get(id)
    if (!halt) {
      // Called by an agent that is being stopped.
      const parent = (await this.#sessions.get(id).catch(() => undefined))?.parentID
      halt = parent ? this.#held.get(parent) : undefined
      if (halt) this.#held.set(id, halt)
    }
    return halt && halt.until > Date.now() ? halt : undefined
  }

  /** Before an agent asks its model: one that is being stopped waits here to be interrupted. */
  async step(id: string): Promise<void> {
    for (;;) {
      const halt = await this.#haltOf(id)
      if (!halt) return
      if (halt.until !== Infinity) void this.#sessions.interrupt(id).catch(() => {})
      await pause(QUIET)
    }
  }

  /** The person writes to an agent just stopped: it works again. */
  prompted(id: string): void {
    const halt = this.#held.get(id)
    if (halt && halt.until !== Infinity) halt.until = 0
  }
}
