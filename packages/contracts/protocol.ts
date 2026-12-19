import type { Scalar } from './data.js'

export interface PlayerIntent {
  readonly type: string
  readonly payload: Readonly<Record<string, Scalar | readonly Scalar[]>>
}
export interface Command extends PlayerIntent {
  readonly tick: number
  readonly playerId: number
  readonly sequence: number
}
export interface CommittedBatch {
  readonly tick: number
  readonly commands: readonly Command[]
}
export type InputResult =
  | { kind: 'ready'; batch: CommittedBatch }
  | { kind: 'waiting' }
  | { kind: 'end'; endTickExclusive: number }

export interface BatchSource {
  read(tick: number): InputResult
}
export interface InputPort {
  submit(intent: PlayerIntent): number
}
export type EventFields = Record<string, Scalar>
export interface SimEvent {
  readonly id: number
  readonly tick: number
  readonly type: string
  readonly data: Readonly<EventFields>
  readonly witnesses?: readonly number[]
}
export interface Decision {
  readonly playerId: number
  readonly sequence: number
  readonly rejected: string | null
}
export interface FrameResult {
  readonly tick: number
  readonly nextTick: number
  readonly events: readonly SimEvent[]
  readonly decisions: readonly Decision[]
  readonly outcome: Outcome | null
}
export type Outcome = { winner: number | null; winners?: readonly number[]; reason: string }
