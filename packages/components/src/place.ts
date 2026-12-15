// Placement: a document's parts, each placed in its parent's frame, and the ends of its connections. A document is the
// app's (Synergon's scene); the package reads only is, kind, label, at and parts of each part, and a, b of a connection.
// Pure: no file, clock or runtime, and no library either. What a type offers comes from the app, through offerOf.
import { has, isObj, num, str, type Finding } from './model.ts'
import { PART, type End } from './parts.ts'

type Vec3 = readonly [number, number, number]
/** Where a part sits: its frame `frame` (default "origin") put at `pos` in its parent's frame, turned `turn` degrees about
 *  +z, counter-clockwise seen from above. The frame a part is placed by is also the frame its own parts are placed in. */
export type At = { pos: [number, number, number]; turn?: number; frame?: string }
/** A frame's place in the document's root frame. `turn` is the sum of the turns above it, never wrapped. */
export type Pose = { readonly pos: Vec3; readonly turn: number }
/** What a type offers a document: its frames (and whether a joint moves each, its own joint included), its ports and how
 *  many places each has. */
export type Offer = { frames: Record<string, { moves: boolean }>; ports: Record<string, { count: number }> }
/** The app's answer for a part's `is`, or undefined when it has none (the app reports an unknown type). */
export type OfferOf = (is: string) => Offer | undefined
export type Placed = {
  id: string; path: string[]; parent?: string; is?: string; kind?: string; label?: string; at?: At
  /** The pose, in the root, of the frame the part is placed by (`at.frame`, its origin when none): for an asset placed by
   *  D_floor, where its D_floor is, not where its origin is. Undefined when the part, or one above it, has no `at`. */
  pose?: Pose
  part: Record<string, unknown>
}
export type Tree = { parts: Map<string, Placed>; findings: Finding[] }

export const IDENTITY: Pose = Object.freeze({ pos: Object.freeze([0, 0, 0] as const), turn: 0 })

/** What a type offers, from its frames ({ parent, joint? }, "origin" the root) and ports ({ count? }, one place when
 *  absent): a library body (sections.ts) or a release's frozen sections. */
type Framed = { parent?: string; joint?: unknown }
export function offer(b: { frames: Record<string, Framed>; ports: Record<string, { count?: number }> }): Offer {
  const moves = (n: string): boolean => {
    for (let f: Framed | undefined = b.frames[n], i = 0; f && i <= Object.keys(b.frames).length; f = has(b.frames, f.parent ?? 'origin') ? b.frames[f.parent ?? 'origin'] : undefined, i++) if (f.joint) return true
    return false
  }
  return {
    frames: Object.fromEntries(Object.keys(b.frames).map(n => [n, { moves: moves(n) }])),
    ports: Object.fromEntries(Object.entries(b.ports).map(([n, p]) => [n, { count: p.count ?? 1 }])),
  }
}

/** The child's place in the parent's frame, in the root, in the grouping of Synergon's roomPoint (bit for bit). With the
 *  identity as parent it is the child's own numbers, up to the sign of a zero (0 + -0 is 0). */
export function compose(parent: Pose, child: { readonly pos: Vec3; readonly turn?: number }): Pose {
  const a = parent.turn * Math.PI / 180, c = Math.cos(a), s = Math.sin(a), [px, py, pz] = parent.pos, [cx, cy, cz] = child.pos
  return { pos: [px + (c * cx - s * cy), py + (s * cx + c * cy), pz === 0 ? cz : pz + cz], turn: parent.turn + (child.turn ?? 0) }
}
/** compose's inverse: where `placed` (in the root) sits in the parent's frame. */
export function relative(parent: Pose, placed: Pose): Pose {
  const a = parent.turn * Math.PI / 180, c = Math.cos(a), s = Math.sin(a), [px, py, pz] = parent.pos, [qx, qy, qz] = placed.pos
  const dx = qx - px, dy = qy - py
  return { pos: [c * dx + s * dy, c * dy - s * dx, pz === 0 ? qz : qz - pz], turn: placed.turn - parent.turn }
}

/** A document's end names a socket: "<port>" when the port has one place, "<port>#<k>" exactly when it has more, k from 1
 *  written without a sign or leading zero. A fault gives the port named and its count (0: no such port). */
export function socket(name: string, ports: Offer['ports']): { port: string; k: number } | { fault: 'no-port' | 'bad-socket'; port: string; count: number } {
  const i = name.indexOf('#'), port = i < 0 ? name : name.slice(0, i), count = has(ports, port) ? ports[port]!.count : 0
  if (!count) return { fault: 'no-port', port, count }
  const k = i < 0 ? (count > 1 ? 0 : 1) : count > 1 && /^[1-9][0-9]*$/.test(name.slice(i + 1)) ? Number(name.slice(i + 1)) : 0
  return k >= 1 && k <= count ? { port, k } : { fault: 'bad-socket', port, count }
}

const AT = ['pos', 'turn', 'frame']
/** Every part of a document, depth-first in key order (JavaScript's: integer-like keys first), with its path, parent and
 *  pose, and the document's faults. */
export function tree(parts: unknown, offerOf?: OfferOf): Tree {
  const out: Tree = { parts: new Map(), findings: [] }
  const walk = (table: unknown, above: string[], pose: Pose | undefined) => {
    if (table === undefined) return
    const where = above.join('/') || 'parts'
    if (!isObj(table)) return void out.findings.push({ level: 'error', code: 'bad-shape', where, text: `${where}: parts holds named tables` })
    for (const [id, x] of Object.entries(table)) {
      const path = [...above, id], at = path.join('/')
      const fault = (code: string, text: string) => out.findings.push({ level: 'error', code, where: at, text: `${at}: ${text}` })
      if (!PART.test(id)) { out.findings.push({ level: 'error', code: 'bad-name', where, text: `${where}: "${id}" is not a name; name a part with a letter or digit, then letters, digits, dots, colons, hyphens or underscores; it and its parts are not read` }); continue }
      if (out.parts.has(id)) { fault('same-name', `"${id}" is a part already, at ${out.parts.get(id)!.path.join('/')}; every part has its own name, and this one and its parts are not read`); continue }
      if (!isObj(x)) { fault('bad-shape', 'write a part as a table'); continue }
      const p: Placed = { id, path, part: x, ...(above.length > 0 && { parent: above[above.length - 1] }) }
      for (const k of ['is', 'kind', 'label'] as const) if (x[k] !== undefined) str(x[k]) && x[k] ? p[k] = x[k] : fault('bad-shape', `${k} is a text`)
      if (p.is !== undefined && p.kind !== undefined) fault('is-and-kind', 'a part is a type (is) or an untyped part of the app (kind), never both')
      else if (x.is === undefined && x.kind === undefined) fault('no-kind', 'a part is a type (is = "<type>") or an untyped part of the app (kind = "<word>")')
      let mine: Pose | undefined
      if (x.at !== undefined) {
        const a = x.at, pos = isObj(a) && Array.isArray(a.pos) && a.pos.length === 3 && a.pos.every(num)
        if (!isObj(a) || !pos || (a.turn !== undefined && !num(a.turn)) || (a.frame !== undefined && !(str(a.frame) && a.frame)) || Object.keys(a).some(k => !AT.includes(k)))
          fault('bad-at', 'at is { pos = [x, y, z], turn = <degrees>, frame = "<frame>" }; turn and frame may be left out')
        else {
          p.at = { pos: [a.pos[0], a.pos[1], a.pos[2]], ...(a.turn !== undefined && { turn: a.turn }), ...(a.frame !== undefined && { frame: a.frame }) }
          mine = pose && compose(pose, p.at)
          const o = p.is !== undefined ? offerOf?.(p.is) : undefined, f = p.at.frame
          if (f !== undefined && f !== 'origin') {
            if (p.is === undefined) fault('no-frame', `frame "${f}": an untyped part has only its origin`)
            else if (o && !has(o.frames, f)) fault('no-frame', `${p.is} has no frame "${f}"; its frames are ${Object.keys(o.frames).join(', ') || 'none'}`)
            else if (o?.frames[f]!.moves) fault('moving-frame', `${p.is}'s frame "${f}" moves with a joint; place a part by a frame no joint moves`)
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
 *  of a connection is the app's. A part answers for its ports through offerOf; an untyped part has none. */
export function ends(t: Tree, connections: unknown, offerOf?: OfferOf): Finding[] {
  const out: Finding[] = []
  if (connections === undefined) return out
  if (!isObj(connections)) return [{ level: 'error', code: 'bad-shape', where: 'connections', text: 'connections holds named tables' }]
  const end = (e: unknown): e is End => isObj(e) && str(e.part) && str(e.port)
  for (const [n, k] of Object.entries(connections)) {
    const where = `connections.${n}`, fault = (code: string, text: string) => out.push({ level: 'error', code, where, text: `${where}: ${text}` })
    if (!isObj(k) || !end(k.a) || !end(k.b)) { fault('bad-connection', 'a and b are each { part = "<part>", port = "<port>" }'); continue }
    for (const [side, e] of [['a', k.a], ['b', k.b]] as const) {
      const p = t.parts.get(e.part)
      if (!p) { fault('no-part', `${side}: "${e.part}" is not a part of the document`); continue }
      if (p.is === undefined) { fault('no-port', `${side}: "${e.part}" is an untyped part and has no ports`); continue }
      const o = offerOf?.(p.is)
      if (!o) continue
      const s = socket(e.port, o.ports)
      if ('fault' in s) fault(s.fault, s.fault === 'no-port'
        ? `${side}: ${e.part} (${p.is}) has no port "${s.port}"; its ports are ${Object.keys(o.ports).join(', ') || 'none'}`
        : `${side}: "${e.port}" names no socket of ${e.part}; write ${s.count > 1 ? `${s.port}#1 to ${s.port}#${s.count}` : s.port}`)
    }
  }
  return out
}
