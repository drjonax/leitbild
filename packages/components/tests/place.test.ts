// Placement's arithmetic and the socket rule, beside the corpus cases 26 and 27.
import { expect, test } from 'bun:test'
import { compose, IDENTITY, offer, relative, socket, tree } from '../src/index.ts'

// Synergon's roomPoint before step 5 (shared/room.ts), the formula compose must give bit for bit.
const roomPoint = (yaw: number, at: [number, number], local: number[]) => {
  const angle = yaw * Math.PI / 180, c = Math.cos(angle), s = Math.sin(angle)
  return [at[0] + (c * local[0]! - s * local[1]!), at[1] + (s * local[0]! + c * local[1]!), local[2]!]
}
const turns = [0, -0, 1e-9, 7.5, 30, 45, 60, 75, 84, 90, 120, 135, 180, 210, 270, 359.99, 360, 450, 720.5, -15, -90, -180, -270.25, 1e6 + 0.1]
const points: [number, number, number][] = [[0, 0, 0], [-0.10042, 0.00001, 0], [1.25, -3.5, 0.7], [0.3, 0.45, -0.2], [9.47, 2.95, 1e-12], [-0, -0, -0]]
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
test('with the identity as parent, compose returns the child\'s own numbers, up to the sign of a zero', () => {
  // 0 + -0 is 0: a -0 coordinate comes back as 0 (stored JSON never holds -0)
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
  expect(socket('D_net', ports)).toEqual({ fault: 'bad-socket', port: 'D_net', count: 4 })
  expect(socket('D_out#2', ports)).toEqual({ fault: 'no-port', port: 'D_out', count: 0 })
  for (const k of [1, 2, 3, 4]) expect(socket(`D_net#${k}`, ports)).toEqual({ port: 'D_net', k })
  for (const bad of ['D_in#1', 'D_net', 'D_net#0', 'D_net#5', 'D_net#01', 'D_net#1#2', 'D_net#', 'D_net#1.0', 'D_net# 1', 'D_net#-1'])
    expect(socket(bad, ports)).toMatchObject({ fault: 'bad-socket' })
  for (const none of ['D_out', 'D_out#1', '', '#1', 'constructor', 'toString#1']) expect(socket(none, ports)).toMatchObject({ fault: 'no-port', count: 0 })
})
test('the identity is frozen, so no caller can move every document', () => {
  expect(Object.isFrozen(IDENTITY) && Object.isFrozen(IDENTITY.pos)).toBe(true)
  expect(() => { (IDENTITY.pos as unknown as number[])[0] = 1 }).toThrow()
})
test('offer: a frame moves when a joint is on it or above it; a port without a count has one place', () => {
  const o = offer({ frames: { D_floor: { parent: 'origin' }, J_lift: { joint: {} }, D_top: { parent: 'J_lift' }, loop: { parent: 'loop' } }, ports: { D_in: {}, D_net: { count: 4 } } })
  expect(o).toEqual({ frames: { D_floor: { moves: false }, J_lift: { moves: true }, D_top: { moves: true }, loop: { moves: false } }, ports: { D_in: { count: 1 }, D_net: { count: 4 } } })
})
test('a part id is a name, and a part has is or kind', () => {
  const x = tree({ '': { kind: 'room' }, 'a/b': { kind: 'room' }, 'p#1': { kind: 'room' }, ok: { label: 'nothing' } })
  expect(x.findings.map(f => f.code)).toEqual(['bad-name', 'bad-name', 'bad-name', 'no-kind'])
  expect([...x.parts.keys()]).toEqual(['ok'])
  // A bad name is quoted, and its place is the parent's path: the bad id is no path.
  expect(x.findings.slice(0, 2).map(f => [f.where, f.text.slice(0, f.text.indexOf(';'))])).toEqual([['parts', 'parts: "" is not a name'], ['parts', 'parts: "a/b" is not a name']])
  const nested = tree({ room: { kind: 'room', parts: { 'a/b': { kind: 'desk' } } } })
  expect(nested.findings.map(f => [f.code, f.where])).toEqual([['bad-name', 'room']])
  expect(nested.findings[0]!.text).toStartWith('room: "a/b" is not a name;')
})
