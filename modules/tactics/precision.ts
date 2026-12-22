// Ratios are parsed as integers at import. Apply a floor only at an
// actual game step. Dividing first can lose an entire HP or credit.
export function percentFloor(value: number, ratio: number) {
  return Math.floor((value * ratio) / 100)
}

export function powerOutput(rated: number, hp: number, maximum: number) {
  return Math.floor((rated * hp) / maximum)
}
