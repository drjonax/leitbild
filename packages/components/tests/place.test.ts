// Placement's arithmetic and the socket rule, beside the corpus cases 26 and 27.
import { expect, test } from 'bun:test'
import { compose, IDENTITY, relative, socket } from '../src/index.ts'

// Synergon's roomPoint before step 5 (shared/room.ts), the formula compose must give bit for bit.
const roomPoint = (yaw: number, at: [number, number], local: number[]) => {
  const angle = yaw * Math.PI / 180, c = Math.cos(angle), s = Math.sin(angle)
  return [at[0] + (c * local[0]! - s * local[1]!), at[1] + (s * local[0]! + c * local[1]!), local[2]!]
}
const turns = [0, -0, 1e-9, 7.5, 30, 45, 60, 75, 84, 90, 120, 135, 180, 210, 270, 359.99, 360, 450, 720.5, -15, -90, -180, -270.25, 1e6 + 0.1]
const points = [[0, 0, 0], [-0.10042, 0.00001, 0], [1.25, -3.5, 0.7], [0.3, 0.45, -0.2], [9.47, 2.95, 1e-12], [-0, -0, -0]]
const places: [number, number][] = [[0, 0], [9.47, 2.95], [2.58, 7.0], [-1e-7, 13.2]]

test('compose gives roomPoint bit for bit, over a grid of turns, points and places', () => {
  let n = 0
  for (const t of turns) for (const at of places) for (const p of points) {
    const want = roomPoint(t, at, p), got = compose({ pos: [at[0], at[1], 0], turn: t }, { pos: p })
    for (const i of [0, 1, 2]) if (!Object.is(got.pos[i], want[i])) throw new Error(`turn ${t}, place ${at}, point ${p}: ${got.pos[i]} is not ${want[i]}`)
    n++
  }
  expect(n).toBe(turns.length * places.length * points.length)
})
test('with the identity as parent, compose returns the child\'s own numbers', () => {
  for (const p of points.filter(p => !Object.is(p[0], -0))) for (const t of turns) {
    const got = compose(IDENTITY, { pos: p, turn: t })
    expect(got.pos).toEqual(p as never)
    expect(got.turn).toBe(t + 0)
  }
})
test('turns add up and are never wrapped; a parent\'s z adds to the child\'s, and a parent at z = 0 keeps the child\'s z', () => {
  expect(compose({ pos: [0, 0, 0], turn: 350 }, { pos: [0, 0, 0], turn: 20 }).turn).toBe(370)
  expect(compose({ pos: [0, 0, 0], turn: -170 }, { pos: [0, 0, 0], turn: -30 }).turn).toBe(-200)
  expect(Object.is(compose({ pos: [1, 2, 0], turn: 30 }, { pos: [0, 0, -0] }).pos[2], -0)).toBe(true)
  expect(compose({ pos: [1, 2, 0.5], turn: 30 }, { pos: [0, 0, 0.25] }).pos[2]).toBe(0.75)
})
test('relative is compose\'s inverse', () => {
  let worst = 0
  for (const t of turns) for (const at of places) for (const p of points) for (const z of [0, 0.4]) {
    const parent = { pos: [at[0], at[1], z] as [number, number, number], turn: t }, child = { pos: p as [number, number, number], turn: 12.5 }
    const back = relative(parent, compose(parent, child))
    for (const i of [0, 1, 2]) worst = Math.max(worst, Math.abs(back.pos[i]! - p[i]!))
    expect(back.turn).toBeCloseTo(12.5, 6)
  }
  expect(worst).toBeLessThan(1e-9)
})
test('a socket is "<port>" for one place and "<port>#<k>" exactly when there are more', () => {
  const ports = { D_in: { count: 1 }, D_net: { count: 4 } }
  expect(socket('D_in', ports)).toEqual({ port: 'D_in', k: 1 })
  for (const k of [1, 2, 3, 4]) expect(socket(`D_net#${k}`, ports)).toEqual({ port: 'D_net', k })
  for (const bad of ['D_in#1', 'D_net', 'D_net#0', 'D_net#5', 'D_net#01', 'D_net#1#2', 'D_net#', 'D_net#1.0', 'D_net# 1', 'D_net#-1'])
    expect(socket(bad, ports)).toEqual({ fault: 'bad-socket' })
  for (const none of ['D_out', 'D_out#1', '', '#1', 'constructor', 'toString#1']) expect(socket(none, ports)).toEqual({ fault: 'no-port' })
})
