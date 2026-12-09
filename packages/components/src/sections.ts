// Frames, ports, shape and what an owner app carries: the sections beside the properties. Pure, like the model: parsed
// tables in, answers out. A component states them on itself; a type based on another does not inherit them yet.
import { check as checkValues, component, declOf, find, isObj, NAME, num, str, type Comp, type Finding, type Library } from './model.ts'

export type Joint = { type: string; axis?: number[]; use?: string; locked?: boolean; position: string }
export type Frame = { parent: string; pos: number[]; rot: number[]; label?: string; joint?: Joint }
/** A port's own values are a small component: resolve(lib, port.props, name) answers them like any other. */
export type Port = { kind: string; dir: string; count?: number; frame?: string; props: Comp; carried: Carried }
export type Shape = Record<string, unknown>
/** Facts an owner app keeps on a component or a port, in file order. Hashed, never read here. */
export type Carried = { owner: string; data: Record<string, unknown> }[]
export type Body = { frames: Record<string, Frame>; ports: Record<string, Port>; shape: Record<string, Shape>; carried: Carried; findings: Finding[] }

const JOINTS = ['prismatic', 'revolute', 'ball'], PURPOSES = ['envelope', 'plan', 'display', 'collision', 'source', 'symbol']
const HOWS = ['stated', 'generated', 'derived', 'received'], SORT: Record<string, string> = { prismatic: 'length', revolute: 'angle', ball: 'angle' }
const nums = (n: number) => (x: unknown): x is number[] => Array.isArray(x) && x.length === n && x.every(num)

/** The sections of one component, every file merged, with the faults found in them. */
export function body(lib: Library, ref: string | Comp): Body {
  const c = str(ref) ? find(lib, ref) : ref, out: Body = { frames: {}, ports: {}, shape: {}, carried: [], findings: [] }
  if (!c) return out
  const seen: Record<string, string> = {}
  for (const m of c.more) {
    const fault = (code: string, text: string) => out.findings.push({ level: 'error', code, where: m.file, text })
    const keys = (t: Record<string, any>, list: string[], at: string) => {
      for (const k of Object.keys(t)) if (!list.includes(k)) fault('unknown-key', `${at}"${k}" is not a word here; the words are ${list.join(', ')}`)
    }
    const carried = (x: unknown, at: string): Carried => {
      if (!isObj(x)) { fault('bad-shape', `${at}[carried] holds one table per owner app: [${at}carried.<app>]`); return [] }
      return Object.entries(x).filter(([o, d]) => isObj(d) && NAME.test(o) || (fault('bad-shape', `${at}carried.${o} is a table named after its owner app`), false)).map(([owner, data]) => ({ owner, data }))
    }
    const named = (section: string, x: unknown, each: (name: string, t: Record<string, any>, at: string) => void) => {
      if (!isObj(x)) return fault('bad-shape', `[${section}] holds named tables`)
      for (const [n, t] of Object.entries(x)) {
        const at = `${section}.${n}: `
        if (!NAME.test(n) || n === 'origin') { fault('bad-name', `${at}name it with a letter or digit, then letters, digits, dots, hyphens or underscores; "origin" is every component's own frame`); continue }
        if (!isObj(t)) { fault('bad-shape', `${at}write it as a table [${section}.${n}]`); continue }
        if (seen[`${section}.${n}`] !== undefined && seen[`${section}.${n}`] !== JSON.stringify(t)) { fault('stated-twice', `${at}stated again, differently; state it in one file`); continue }
        seen[`${section}.${n}`] = JSON.stringify(t)
        each(n, t, at)
      }
    }
    if (m.frames !== undefined) named('frames', m.frames, (n, t, at) => {
      keys(t, ['parent', 'pos', 'rot', 'label', 'joint'], at)
      const f: Frame = { parent: 'origin', pos: [0, 0, 0], rot: [0, 0, 0, 1] }
      if (t.parent !== undefined) str(t.parent) ? f.parent = t.parent : fault('bad-shape', `${at}parent names a frame`)
      if (t.pos !== undefined) nums(3)(t.pos) ? f.pos = t.pos : fault('bad-shape', `${at}pos is [x, y, z] in metres`)
      if (t.rot !== undefined) nums(4)(t.rot) && Math.abs(Math.hypot(...t.rot) - 1) < 1e-6 ? f.rot = t.rot : fault('bad-shape', `${at}rot is a unit quaternion [x, y, z, w]`)
      if (t.label !== undefined) str(t.label) ? f.label = t.label : fault('bad-shape', `${at}label is a text`)
      const j = t.joint
      if (j !== undefined) {
        if (!isObj(j)) fault('bad-shape', `${at}joint is a table { type, axis, use, locked, position }`)
        else {
          keys(j, ['type', 'axis', 'use', 'locked', 'position'], `${at}joint `)
          if (!JOINTS.includes(j.type)) fault('bad-joint', `${at}joint type is one of ${JOINTS.join(', ')}`)
          else if (j.type !== 'ball' && !(nums(3)(j.axis) && Math.hypot(...j.axis) > 0)) fault('bad-joint', `${at}a ${j.type} joint needs axis = [x, y, z]`)
          if (j.use !== undefined && !['adjustment', 'control'].includes(j.use)) fault('bad-joint', `${at}joint use is adjustment or control`)
          if (j.locked !== undefined && typeof j.locked !== 'boolean') fault('bad-joint', `${at}joint locked is true or false`)
          if (!str(j.position)) fault('bad-joint', `${at}joint position names the property that holds its position: position = "<property>"`)
          else if (JOINTS.includes(j.type)) f.joint = j as Joint
        }
      }
      out.frames[n] = f
    })
    if (m.ports !== undefined) named('ports', m.ports, (n, t, at) => {
      keys(t, ['kind', 'dir', 'count', 'frame', 'properties', 'carried'], at)
      if (!str(t.kind) || !t.kind) fault('bad-port', `${at}kind is a word such as "power.c14"`)
      if (!['in', 'out', 'both'].includes(t.dir)) fault('bad-port', `${at}dir is in, out or both`)
      if (t.count !== undefined && !(Number.isInteger(t.count) && t.count > 0)) fault('bad-port', `${at}count is a whole number above 0`)
      if (t.frame !== undefined && !str(t.frame)) fault('bad-shape', `${at}frame names a frame`)
      const f: Finding[] = [], props = component(c.id, { properties: t.properties ?? {} }, m.file, f, m.origin)
      out.findings.push(...f.map(x => ({ ...x, text: at + x.text })))
      out.ports[n] = { kind: t.kind, dir: t.dir, props, carried: t.carried === undefined ? [] : carried(t.carried, `ports.${n}.`), ...(t.count !== undefined && { count: t.count }), ...(str(t.frame) && { frame: t.frame }) }
    })
    if (m.shape !== undefined) named('shape', m.shape, (n, t, at) => {
      keys(t, ['purpose', 'how', 'box', 'profile', 'file', 'checksum', 'source', 'tool', 'deviation', 'generator'], at)
      if (!PURPOSES.includes(t.purpose)) fault('bad-shape', `${at}purpose is one of ${PURPOSES.join(', ')}`)
      if (!HOWS.includes(t.how)) fault('bad-shape', `${at}how is one of ${HOWS.join(', ')}`)
      if (['box', 'profile', 'file'].filter(k => t[k] !== undefined).length !== 1) fault('bad-shape', `${at}give one of box, profile or file`)
      if (t.box !== undefined && !(Array.isArray(t.box) && t.box.length === 3 && t.box.every(x => num(x) || str(x)))) fault('bad-shape', `${at}box is [length, width, height]: numbers in metres or property names`)
      for (const x of Array.isArray(t.box) ? t.box : []) if (str(x) && !declOf(lib, c, x)) fault('undeclared', `${at}box names "${x}", which is not a property here; declare it under [properties]`)
      if (t.profile !== undefined && !(Array.isArray(t.profile) && t.profile.length > 2 && t.profile.every(nums(2)))) fault('bad-shape', `${at}profile is a list of at least three [x, y] points in metres`)
      if (t.file !== undefined && !(str(t.file) && /^sha256:[0-9a-f]{64}$/.test(String(t.checksum)))) fault('needs-checksum', `${at}a file needs its checksum: checksum = "sha256:<64 hex digits>"`)
      if (t.how === 'derived' && (t.tool === undefined || t.deviation === undefined)) fault('bad-shape', `${at}a derived shape says which tool made it and how far it may deviate: tool and deviation`)
      out.shape[n] = t
    })
    if (m.carried !== undefined) out.carried.push(...carried(m.carried, ''))
  }
  return out
}

/** The model's check, and the sections' faults: frames that hang on nothing or go round in a circle, a joint whose position
 *  is no property of the right sort, a port at a missing frame, sections on a type that has a base. */
export function check(lib: Library, ref: string, complete = false): Finding[] {
  const out = checkValues(lib, ref, complete), c = find(lib, ref)
  if (!c) return out
  for (const t of [c, ...Object.values(c.types)]) {
    if (!t.more.length) continue
    const b = body(lib, t), where = t.more[0]!.file, add = (code: string, text: string) => b.findings.push({ level: 'error', code, where, text })
    if (t.is) add('not-inherited', `frames, ports, shape and carried belong to a type with no base for now; ${t.id} is based on "${t.is}"`)
    for (const [n, f] of Object.entries(b.frames)) {
      const up = new Set([n])
      for (let p = f.parent; p !== 'origin'; p = b.frames[p]!.parent) {
        if (!b.frames[p]) { add('no-frame', `frames.${n}: its parent "${p}" is not a frame here; name another frame, or "origin"`); break }
        if (up.has(p)) { add('frame-cycle', `frames.${n}: its parents go round in a circle`); break }
        up.add(p)
      }
      if (!f.joint) continue
      const d = declOf(lib, t, f.joint.position), sort = d?.unit === undefined ? undefined : lib.words.units[d.unit]?.of
      if (!d) add('undeclared', `frames.${n}: its joint position "${f.joint.position}" is not a property; declare it under [properties], with its limits as allowed`)
      else if (sort !== SORT[f.joint.type]) add('wrong-unit', `frames.${n}: a ${f.joint.type} joint's position is a ${SORT[f.joint.type]}; "${f.joint.position}" is in "${d.unit ?? 'no unit'}"`)
    }
    for (const [n, p] of Object.entries(b.ports)) {
      if (p.frame !== undefined && !b.frames[p.frame]) add('no-frame', `ports.${n}: frame "${p.frame}" is not a frame here`)
      const scope = { ...lib, comps: new Map([['port', p.props]]), findings: [] }
      b.findings.push(...checkValues(scope, 'port').filter(x => x.code !== 'needs-label').map(x => ({ ...x, text: `ports.${n}: ${x.text}` })))
    }
    out.push(...b.findings)
  }
  return out
}

/** How many sections each owner app carries on a component and its ports: what check counts and nobody here reads. */
export function carried(lib: Library, ref: string): Record<string, number> {
  const b = body(lib, ref), n: Record<string, number> = {}
  for (const x of [...b.carried, ...Object.values(b.ports).flatMap(p => p.carried)]) n[x.owner] = (n[x.owner] ?? 0) + 1
  return n
}
