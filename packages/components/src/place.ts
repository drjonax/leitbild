// Placement: a document's parts, each placed in its parent's frame, and the ends of its connections. A document is the
// app's (Synergon's scene); the package reads only is, kind, label, at and parts of each part, and a, b of a connection.
// Pure: no file, clock or runtime, and no library either. What a type offers comes from the app, through typesOf.
import { has, isObj, num, str, type Finding } from './model.ts'

/** Where a part sits: its frame `frame` (default "origin") put at `pos` in its parent's frame, turned `turn` degrees about
 *  +z, counter-clockwise seen from above. The frame a part is placed by is also the frame its own parts are placed in. */
export type At = { pos: [number, number, number]; turn?: number; frame?: string }
/** A place in the document's root frame. `turn` is the sum of the turns above it, never wrapped. */
export type Pose = { pos: [number, number, number]; turn: number }
/** What a type offers a document: its frames (and whether a joint moves each), its ports and how many places each has. */
export type Offer = { frames: Record<string, { jointAbove: boolean }>; ports: Record<string, { count: number }> }
/** The app's answer for a part's `is`, or undefined when it has none. */
export type TypesOf = (is: string) => Offer | undefined
export type Placed = {
  id: string; path: string[]; parent?: string; is?: string; kind?: string; label?: string; at?: At
  /** In the root frame; undefined when the part, or one above it, has no `at` (the app places it). */
  pose?: Pose
  part: Record<string, unknown>
}
export type Tree = { parts: Map<string, Placed>; findings: Finding[] }

export const IDENTITY: Pose = { pos: [0, 0, 0], turn: 0 }

/** The child's place in the parent's frame, in the root. With the identity as parent it is the child's own numbers. */
export function compose(parent: Pose, child: { pos: readonly number[]; turn?: number }): Pose {
  const a = parent.turn * Math.PI / 180, c = Math.cos(a), s = Math.sin(a), [px, py, pz] = parent.pos, [cx, cy, cz] = child.pos as number[]
  return { pos: [px + (c * cx! - s * cy!), py + (s * cx! + c * cy!), pz === 0 ? cz! : pz + cz!], turn: parent.turn + (child.turn ?? 0) }
}
/** compose's inverse: where `placed` (in the root) sits in the parent's frame. */
export function relative(parent: Pose, placed: Pose): Pose {
  const a = parent.turn * Math.PI / 180, c = Math.cos(a), s = Math.sin(a), [px, py, pz] = parent.pos, [qx, qy, qz] = placed.pos
  const dx = qx - px, dy = qy - py
  return { pos: [c * dx + s * dy, c * dy - s * dx, pz === 0 ? qz : qz - pz], turn: placed.turn - parent.turn }
}

/** A document's end names a socket: "<port>" when the port has one place, "<port>#<k>" (k from 1) exactly when it has more. */
export function socket(name: string, ports: Offer['ports']): { port: string; k: number } | { fault: 'no-port' | 'bad-socket' } {
  const i = name.indexOf('#'), port = i < 0 ? name : name.slice(0, i), p = has(ports, port) ? ports[port] : undefined
  if (!p) return { fault: 'no-port' }
  if (i < 0) return p.count > 1 ? { fault: 'bad-socket' } : { port, k: 1 }
  const k = /^[1-9][0-9]*$/.test(name.slice(i + 1)) ? Number(name.slice(i + 1)) : 0
  return p.count > 1 && k >= 1 && k <= p.count ? { port, k } : { fault: 'bad-socket' }
}

const AT = ['pos', 'turn', 'frame']
/** Every part of a document, depth-first in key order, with its path, parent and pose, and the document's faults. */
export function tree(parts: unknown, typesOf?: TypesOf): Tree {
  const out: Tree = { parts: new Map(), findings: [] }
  const walk = (table: unknown, above: string[], pose: Pose | undefined) => {
    if (table === undefined) return
    const where = above.join('/') || 'parts'
    if (!isObj(table)) return void out.findings.push({ level: 'error', code: 'bad-shape', where, text: `${where}: parts holds named tables` })
    for (const [id, x] of Object.entries(table)) {
      const path = [...above, id], at = path.join('/')
      const fault = (code: string, text: string) => out.findings.push({ level: 'error', code, where: at, text: `${at}: ${text}` })
      if (out.parts.has(id)) { fault('same-name', `"${id}" is a part already, at ${out.parts.get(id)!.path.join('/')}; every part has its own name, and this one and its parts are not read`); continue }
      if (!isObj(x)) { fault('bad-shape', 'write a part as a table'); continue }
      const p: Placed = { id, path, part: x, ...(above.length > 0 && { parent: above[above.length - 1] }) }
      for (const k of ['is', 'kind', 'label'] as const) if (x[k] !== undefined) str(x[k]) && x[k] ? p[k] = x[k] : fault('bad-shape', `${k} is a text`)
      if (p.is !== undefined && p.kind !== undefined) fault('is-and-kind', 'a part is a type (is) or an untyped part of the app (kind), never both')
      let mine: Pose | undefined
      if (x.at !== undefined) {
        const a = x.at, pos = isObj(a) && Array.isArray(a.pos) && a.pos.length === 3 && a.pos.every(num)
        if (!isObj(a) || !pos || (a.turn !== undefined && !num(a.turn)) || (a.frame !== undefined && !(str(a.frame) && a.frame)) || Object.keys(a).some(k => !AT.includes(k)))
          fault('bad-at', 'at is { pos = [x, y, z], turn = <degrees>, frame = "<frame>" }; turn and frame may be left out')
        else {
          p.at = { pos: [a.pos[0], a.pos[1], a.pos[2]], ...(a.turn !== undefined && { turn: a.turn }), ...(a.frame !== undefined && { frame: a.frame }) }
          mine = pose && compose(pose, p.at)
          const offer = p.is !== undefined ? typesOf?.(p.is) : undefined, f = p.at.frame
          if (f !== undefined && f !== 'origin') {
            if (p.is === undefined) fault('no-frame', `frame "${f}": an untyped part has only its origin`)
            else if (offer && !has(offer.frames, f)) fault('no-frame', `${p.is} has no frame "${f}"; its frames are ${Object.keys(offer.frames).join(', ') || 'none'}`)
            else if (offer?.frames[f]!.jointAbove) fault('moving-frame', `${p.is}'s frame "${f}" moves with a joint; place a part by a frame no joint moves`)
          }
        }
      }
      if (mine) p.pose = mine
      out.parts.set(id, p)
      walk(x.parts, path, mine)
    }
  }
  walk(parts, [], IDENTITY)
  return out
}

/** The faults of a document's connections, each { a: { part, port }, b: { part, port } } naming sockets; every other key
 *  of a connection is the app's. A part answers for its ports through typesOf; an untyped part has none. */
export function ends(t: Tree, connections: unknown, typesOf?: TypesOf): Finding[] {
  const out: Finding[] = []
  if (connections === undefined) return out
  if (!isObj(connections)) return [{ level: 'error', code: 'bad-shape', where: 'connections', text: 'connections holds named tables' }]
  const end = (e: unknown): e is { part: string; port: string } => isObj(e) && str(e.part) && str(e.port)
  for (const [n, k] of Object.entries(connections)) {
    const where = `connections.${n}`, fault = (code: string, text: string) => out.push({ level: 'error', code, where, text: `${where}: ${text}` })
    if (!isObj(k) || !end(k.a) || !end(k.b)) { fault('bad-connection', 'a and b are each { part = "<part>", port = "<port>" }'); continue }
    for (const [side, e] of [['a', k.a], ['b', k.b]] as const) {
      const p = t.parts.get(e.part)
      if (!p) { fault('no-part', `${side}: "${e.part}" is not a part of the document`); continue }
      if (p.is === undefined) { fault('no-port', `${side}: "${e.part}" is an untyped part and has no ports`); continue }
      const offer = typesOf?.(p.is)
      if (!offer) continue
      const s = socket(e.port, offer.ports)
      if ('fault' in s) {
        const name = e.port.split('#')[0]!, count = has(offer.ports, name) ? offer.ports[name]!.count : 0
        fault(s.fault, s.fault === 'no-port'
          ? `${side}: ${e.part} (${p.is}) has no port "${name}"; its ports are ${Object.keys(offer.ports).join(', ') || 'none'}`
          : `${side}: "${e.port}" names no socket of ${e.part}; write ${count > 1 ? `${name}#1 to ${name}#${count}` : name}`)
      }
    }
  }
  return out
}
