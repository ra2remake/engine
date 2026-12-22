// Maintain the direction table's angular resolution. Snap all axes so a
// due north or west step has exactly zero perpendicular displacement.
const sines = Float64Array.from({ length: 10240 }, (_, i) =>
  i % 2048 === 0 ? [0, 1, 0, -1][(i >> 11) & 3]! : Math.sin((i * Math.PI) / 4096),
)
function phase(a: number) {
  return Math.round((a * 4096) / Math.PI) & 8191
}
export const cosine = (a: number) => sines[phase(a) + 2048]!
export const sine = (a: number) => sines[phase(a)]!

// The bearing lookup truncates the slope before the quadrant correction.
// A barrel or missile near an angular boundary can change direction by
// a whole step if the slope is rounded to the nearest index instead.
const slopeStep = 0.0244133547
const angles = Float64Array.from({ length: 4097 }, (_, i) => Math.atan(i * slopeStep))
export function angle(y: number, x: number) {
  if (!x) return (Math.sign(y) * Math.PI) / 2
  const index = Math.trunc(Math.abs(y / x) / slopeStep)
  const result = angles[index] ?? Math.PI / 2
  return (y < 0 ? -1 : 1) * (x < 0 ? Math.PI - result : result)
}

export interface Turn {
  bearing: number
  step: number
  remaining: number
}
// Signed radians conversion uses 0x7fff for pi and 0x3fff for east
// (0x4cda87, 0x4cda99, 0x4ce7e4). The storage still wraps at 65536.
export const turnScale = 32767 / Math.PI
export const direction = (c: Turn) => (c.bearing - c.step * c.remaining) & 65535

// FacingClass interpolates over floor(delta / ROT) whole frames, then
// discards the integer division remainder. Retarget from the interpolated
// angle each time the desired bearing changes (0x4c9220, 0x4ce7d6).
export function turn(c: Turn, dx: number, dy: number, rate: number) {
  turnTo(c, Math.trunc((Math.PI / 2 - angle(-dy, dx)) * turnScale) & 65535, rate)
}

export function turnTo(c: Turn, desired: number, rate: number) {
  if (desired === c.bearing) return
  const delta = ((desired - direction(c) + 98304) & 65535) - 32768
  c.remaining = Math.floor(Math.abs(delta) / (rate * 256))
  c.step = c.remaining ? Math.trunc(delta / c.remaining) : 0
  c.bearing = desired
}
