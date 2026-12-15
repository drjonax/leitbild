// Codegen (xbuild 2026-12-12-s2, unit `codegen`, LB; D2-04): shapes calc/phase-properties-table-s2/table.json and its
// receipt's cell lists into the payload blocks/phase-properties-table-s2.ts carries. Lossless where it carries a value
// (Float64 little-endian, base64); a value the table does not carry has no row (never a fill). Refuses a node record or
// cell it cannot place, and a null or non-finite number where a row is written (none at 52253d0a).
import { createHash } from 'node:crypto'

const phases = ['gas', 'oil', 'aqueous'] as const
type Phase = typeof phases[number]
type Vector = ReadonlyArray<number | null>
interface NodeRecord {
  readonly P: number; readonly T: number; readonly failedNode?: string; readonly flag: ReadonlyArray<Phase>
  readonly present: Partial<Record<Phase, number | null>>; readonly x: Partial<Record<Phase, Vector>>
  readonly incipient: Partial<Record<Phase, Vector>>; readonly lnK: Partial<Record<Phase, Vector>>
  readonly props: Partial<Record<Phase, Record<string, number | string | null>>>
  readonly repaired?: { readonly pressure_Pa: number; readonly temperature_K: number; readonly enhancedMultiPhaseCheck: boolean }
}
export interface TableS2 {
  readonly coordinates: ReadonlyArray<string>; readonly components: ReadonlyArray<string>; readonly nonFiniteRule: string
  readonly grid: { readonly pressure_Pa: ReadonlyArray<number>; readonly temperature_K: ReadonlyArray<number>; readonly aqueousNaClMolality_mol_per_kg: ReadonlyArray<number> }
  readonly families: Readonly<Record<string, { readonly base: string; readonly z: ReadonlyArray<number>; readonly nodes: ReadonlyArray<NodeRecord> }>>
}
type Cell = readonly [number, number, number, string]
export interface ReceiptCellsS2 {
  readonly heldCells: ReadonlyArray<{ readonly cell: Cell; readonly phase: Phase; readonly reFlashPoints: number; readonly phasePresent: number }>
  readonly extrapolatedCorners: ReadonlyArray<{ readonly cell: Cell; readonly corner: Cell; readonly phase: Phase; readonly fromNodes: ReadonlyArray<Cell> }>
  readonly validityEventCells: ReadonlyArray<{ readonly cell: Cell; readonly phase: Phase | 'all'; readonly reason: string }>
  readonly stableAbsentFlags: ReadonlyArray<{ readonly compositionNode: { readonly familyId: string }; readonly pressure_Pa: number; readonly temperature_K: number; readonly phase: Phase }>
}

const fail = (what: string): never => { throw new Error(`table-s2: ${what}`) }
const finite = (value: unknown, where: string): number => typeof value === 'number' && Number.isFinite(value) ? value : fail(`${where} is ${String(value)}; a written row takes a finite number only`)
const base64 = (array: Float64Array | Int32Array | Int8Array): string => Buffer.from(array.buffer, array.byteOffset, array.byteLength).toString('base64')

/** Rows of `width` values at the nodes where `pick` returns a vector; -1 elsewhere. */
const pack = (nodes: ReadonlyArray<NodeRecord>, width: number, pick: (node: NodeRecord) => Vector | undefined, where: string) => {
  const rowOf = new Int32Array(nodes.length).fill(-1)
  const values: number[] = []
  nodes.forEach((node, n) => {
    const vector = pick(node)
    if (vector === undefined) return
    if (vector.length !== width) fail(`${where} node ${n}: ${vector.length} values, not ${width}`)
    rowOf[n] = values.length / width
    vector.forEach((value, c) => values.push(finite(value, `${where} node ${n}[${c}]`)))
  })
  return { width, rows: base64(rowOf), values: base64(Float64Array.from(values)) }
}

/** The payload text (families in table order) and the property field order; checks the receipt lists against the nodes. */
export const shapeTableS2 = (table: TableS2, cells: ReceiptCellsS2) => {
  const nT = table.grid.temperature_K.length
  const nodeCount = table.grid.pressure_Pa.length * nT
  if (table.grid.aqueousNaClMolality_mol_per_kg.length !== 1) fail('the salt axis has more than one node; the shaped form holds one')
  const propFields = Object.keys(Object.values(table.families)[0]?.nodes.find(node => node.props.gas)?.props.gas ?? fail('no gas props'))
  const ij = (cell: Cell, familyId: string, where: string): [number, number] =>
    cell[2] === 0 && cell[3] === familyId ? [cell[0], cell[1]] : fail(`${where} ${JSON.stringify(cell)} is not on salt node 0 of ${familyId}`) // xbuild:literal cell [i, j, k, familyId]: index 3 is the family
  const families = Object.entries(table.families).map(([familyId, { base, z, nodes }]) => {
    if (nodes.length !== nodeCount) fail(`${familyId}: ${nodes.length} nodes, not ${nodeCount}`)
    const presence = Object.fromEntries(phases.map(phase => [phase, new Int8Array(nodes.length)])) as Record<Phase, Int8Array>
    const caloricNotes: Array<Record<string, unknown>> = []
    nodes.forEach((node, n) => {
      if (node.P !== table.grid.pressure_Pa[Math.floor(n / nT)] || node.T !== table.grid.temperature_K[n % nT]) fail(`${familyId} node ${n} is not at grid [${Math.floor(n / nT)}, ${n % nT}]`)
      for (const phase of phases) {
        const code = node.failedNode !== undefined ? -2 : phase in node.present ? 1 : phase in node.incipient ? 0 : node.flag.includes(phase) ? -1 : fail(`${familyId} node ${n}: ${phase} neither present, incipient, flagged nor failed`)
        if ([phase in node.present, phase in node.incipient, node.flag.includes(phase)].filter(Boolean).length > (code === -2 ? 0 : 1)) fail(`${familyId} node ${n}: ${phase} in more than one of present, incipient, flag`)
        presence[phase][n] = code
        for (const [key, value] of Object.entries(node.props[phase] ?? {})) {
          const note = /^(.*)(Source|NullReason)$/.exec(key)
          if (note) caloricNotes.push({ node: n, phase, field: note[1], [note[2] === 'Source' ? 'source' : 'nullReason']: value })
          else if (!propFields.includes(key)) fail(`${familyId} node ${n}: ${phase} prop ${key} is not in ${propFields.join(', ')}`)
        }
      }
    })
    const gasAbsent = (node: NodeRecord) => node.failedNode === undefined && node.flag.includes('gas')
    const at = (phase: Phase, what: string, f: (node: NodeRecord) => Vector | undefined, width: number) => pack(nodes, width, f, `${familyId} ${phase} ${what}`)
    const cellsOf = <T extends { cell: Cell }>(list: ReadonlyArray<T>) => list.filter(entry => entry.cell[3] === familyId) // xbuild:literal cell index 3 is the family
    return {
      familyId, base, z: z.map((value, c) => finite(value, `${familyId} z[${c}]`)),
      presence: Object.fromEntries(phases.map(phase => [phase, base64(presence[phase])])),
      beta: Object.fromEntries(phases.map(phase => [phase, at(phase, 'present', node => phase in node.present ? [node.present[phase] ?? null] : undefined, 1)])),
      props: Object.fromEntries(phases.map(phase => [phase, at(phase, 'props', node => node.props[phase] && propFields.map(field => node.props[phase]![field] as number | null), propFields.length)])),
      lnK: Object.fromEntries((['oil', 'aqueous'] as const).map(phase => [phase, at(phase, 'lnK', node => node.lnK[phase], table.components.length)])),
      composition: Object.fromEntries(phases.map(phase => [phase, at(phase, 'composition', node => gasAbsent(node) ? node.x[phase] ?? node.incipient[phase] : undefined, table.components.length)])),
      failedNode: Object.fromEntries(nodes.flatMap((node, n) => node.failedNode === undefined ? [] : [[String(n), node.failedNode]])),
      repaired: nodes.flatMap((node, n) => node.repaired === undefined ? [] : [{ node: n, ...node.repaired }]),
      caloricNotes,
      cells: {
        held: cellsOf(cells.heldCells).map(({ cell, phase, reFlashPoints, phasePresent }) => {
          const [i, j] = ij(cell, familyId, 'heldCells')
          return { i, j, phase, reFlashPoints, phasePresent }
        }),
        extrapolatedCorners: cellsOf(cells.extrapolatedCorners).map(({ cell, corner, phase, fromNodes }) =>
          ({ cell: ij(cell, familyId, 'cell'), corner: ij(corner, familyId, 'corner'), phase, fromNodes: fromNodes.map(node => ij(node, familyId, 'fromNodes')) })),
        validityEvent: cellsOf(cells.validityEventCells).map(({ cell, phase, reason }) => {
          const [i, j] = ij(cell, familyId, 'validityEventCells')
          return { i, j, phase, reason }
        }),
      },
    }
  })
  const flags = new Set(cells.stableAbsentFlags.map(f => `${f.compositionNode.familyId}|${f.pressure_Pa}|${f.temperature_K}|${f.phase}`))
  const nodeFlags = Object.entries(table.families).flatMap(([familyId, family]) => family.nodes.flatMap(node => node.flag.map(phase => `${familyId}|${node.P}|${node.T}|${phase}`)))
  if (nodeFlags.length !== flags.size || nodeFlags.some(flag => !flags.has(flag))) fail('the nodes\' stable-absent flags differ from the receipt\'s stableAbsentFlags')
  const payload = JSON.stringify(families)
  return { payload, payloadSha256: createHash('sha256').update(payload).digest('hex'), propFields, stableAbsentFlags_count: flags.size }
}
