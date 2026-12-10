import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import ts from 'typescript'
import { processPlantComponentDefinitions } from './graph/component-registry.ts'

/**
 * What the read record (read-record.ts) learns from this Pack's own source, parsed with the TypeScript compiler, not
 * run: where each code default of the parameter helpers is and which kind it serves, where each schema default is,
 * which file defines each kind, and which file defines each I&C entry. It finds a default in a branch no run takes.
 * Sites are file and line under the Pack; the committed record keeps only the file.
 */

export type Site = { readonly file: string; readonly line: number }

/** A call of optionalParameterNumber, -Boolean or -String: its key, its default as written, and the default's value
 *  where it is a literal; or of libraryParameterNumber or kindDefault, whose default its kind's library states (library:
 *  true, written "library", no value here). kinds are the kinds the call serves where the scan can tell (by): by a kind
 *  test or a definition's own handler; by registration, the function around it taking the component from callers whose
 *  kinds are known; by name, kindDefault's kind written out; or as the only kind with the key. Else kinds is empty and
 *  candidates lists every kind whose parameters have the key and every kind its file names. */
export interface HelperSite extends Site {
  readonly key: string
  readonly written: string
  readonly value?: number | boolean | string
  /** The default is the kind's library default (library/<kind>/defaults.toml), not written in code. */
  readonly library?: true
  readonly kinds: ReadonlyArray<string>
  readonly by?: 'test' | 'registration' | 'name' | 'sole key'
  readonly candidates: ReadonlyArray<string>
  /** A default chosen by the component's kind (kindChosen): its literal value for each kind the call serves. It is one
   *  number per kind, as a literal default is, not a computed one. */
  readonly byKind?: Readonly<Record<string, number | boolean | string>>
}

/** Where an I&C entry is defined: an object with this id, plain or a template whose parts in ${} vary, in one of the
 *  reference I&C files; keys are the object's own property names. */
export interface IdSite extends Site {
  readonly pattern: RegExp
  /** The template with each ${…} written *, or the plain id. */
  readonly family: string
  readonly template: boolean
  readonly keys: ReadonlySet<string>
}

export interface PackSourceScan {
  readonly helpers: ReadonlyArray<HelperSite>
  readonly schemaDefaults: ReadonlyMap<string, ReadonlyArray<Site>>
  readonly kindFiles: ReadonlyMap<string, string>
  readonly ids: ReadonlyArray<IdSite>
}

const packDir = import.meta.dir
const helperFile = 'runtime/component-helpers.ts'
const icFile = /^specs\/reference-ic-[^/]+\.ts$/u
const libraryHelper = 'libraryParameterNumber', kindDefaultHelper = 'kindDefault', kindDefaultsSource = 'runtime/kind-defaults.ts'
const helperNames = new Set(['optionalParameterNumber', 'optionalParameterBoolean', 'optionalParameterString', libraryHelper, kindDefaultHelper])

const parse = (text: string): ts.SourceFile => ts.createSourceFile('source.ts', text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS)
const lineOf = (node: ts.Node): number => node.getSourceFile().getLineAndCharacterOfPosition(node.getStart()).line + 1
const each = (node: ts.Node, visit: (node: ts.Node) => void): void => { visit(node); ts.forEachChild(node, child => each(child, visit)) }
const nameOf = (node: ts.PropertyName | undefined): string | undefined => node !== undefined && ts.isIdentifier(node) ? node.text : undefined
type Fn = ts.FunctionLikeDeclarationBase
const isFn = (node: ts.Node): node is Fn => ts.isArrowFunction(node) || ts.isFunctionExpression(node) || ts.isFunctionDeclaration(node) || ts.isMethodDeclaration(node)
  || ts.isConstructorDeclaration(node) || ts.isGetAccessorDeclaration(node) || ts.isSetAccessorDeclaration(node)
const enclosingFn = (node: ts.Node): Fn | undefined => { for (let at = node.parent; at !== undefined; at = at.parent) if (isFn(at)) return at; return undefined }
const unwrap = (node: ts.Expression): ts.Expression => ts.isParenthesizedExpression(node) || ts.isAsExpression(node) || ts.isNonNullExpression(node) || ts.isSatisfiesExpression(node) ? unwrap(node.expression) : node
const mentions = (node: ts.Node, name: string): boolean => { let found = false; each(node, at => { found ||= ts.isIdentifier(at) && at.text === name }); return found }

/** A default's value where it is written as a literal: a number (with a minus), a word, true or false, Infinity. */
const literal = (node: ts.Expression): number | boolean | string | undefined => {
  const at = unwrap(node), number = (literal: ts.NumericLiteral): number => Number(literal.getText().replace(/_/gu, ''))
  if (ts.isNumericLiteral(at)) return number(at)
  if (ts.isPrefixUnaryExpression(at) && at.operator === ts.SyntaxKind.MinusToken && ts.isNumericLiteral(at.operand)) return -number(at.operand)
  if (ts.isStringLiteral(at)) return at.text
  if (at.kind === ts.SyntaxKind.TrueKeyword || at.kind === ts.SyntaxKind.FalseKeyword) return at.kind === ts.SyntaxKind.TrueKeyword
  return ['Infinity', 'Number.POSITIVE_INFINITY'].includes(at.getText()) ? Infinity : undefined
}

/** The names a binding binds: an identifier, or every name in a destructuring (not the properties it reads). */
const bound = (name: ts.BindingName): ReadonlyArray<string> => ts.isIdentifier(name) ? [name.text]
  : name.elements.flatMap(element => ts.isOmittedExpression(element) ? [] : bound(element.name))

/** The kinds a parameter of a function can only be: its type written as known kinds ('a' or 'a' | 'b'), or, as the
 *  first parameter of a callback of .map on a list of known kinds written out, those kinds; none otherwise, and none
 *  where the function assigns it. */
const parameterKinds = (fn: Fn, name: string, kinds: ReadonlySet<string>): ReadonlyArray<string> => {
  const index = fn.parameters.findIndex(parameter => ts.isIdentifier(parameter.name) && parameter.name.text === name)
  if (index < 0 || assignsAnywhere(fn, name)) return []
  const written = (list: ReadonlyArray<string | undefined>): ReadonlyArray<string> => list.length > 0 && list.every(kind => kind !== undefined && kinds.has(kind)) ? list as ReadonlyArray<string> : []
  const type = fn.parameters[index]!.type
  if (type !== undefined) {
    const members = ts.isUnionTypeNode(type) ? type.types : [type]
    return written(members.map(member => ts.isLiteralTypeNode(member) && ts.isStringLiteral(member.literal) ? member.literal.text : undefined))
  }
  const call = fn.parent
  if (index !== 0 || !ts.isCallExpression(call) || call.arguments[0] !== (fn as ts.Node) || !ts.isPropertyAccessExpression(call.expression) || call.expression.name.text !== 'map') return []
  const list = unwrap(call.expression.expression)
  return ts.isArrayLiteralExpression(list) ? written(list.elements.map(element => ts.isStringLiteral(element) ? element.text : undefined)) : []
}

/** The kind of a definition object: its componentKind property, written as a known kind in an object made outside any
 *  function; or, in an object a function makes and returns (a factory), its componentKind that function's own parameter,
 *  whose kinds parameterKinds reads. None for an object with a spread or a computed key, whose properties cannot all be
 *  read, nor for a kind written out in a factory. A factory's product spread into another kind's definition would carry
 *  its handlers there; packSourceScan refuses a definition with a spread. */
const objectKinds = (object: ts.ObjectLiteralExpression, kinds: ReadonlySet<string>): ReadonlyArray<string> => {
  if (object.properties.some(property => ts.isSpreadAssignment(property) || (property.name !== undefined && ts.isComputedPropertyName(property.name)))) return []
  const fn = enclosingFn(object)
  type Named = { readonly literal: string } | { readonly parameter: string }
  const named = object.properties.flatMap((property): ReadonlyArray<Named> => nameOf(property.name) !== 'componentKind' ? []
    : ts.isPropertyAssignment(property) && ts.isStringLiteral(property.initializer) ? [{ literal: property.initializer.text }]
      : ts.isShorthandPropertyAssignment(property) ? [{ parameter: 'componentKind' }]
        : ts.isPropertyAssignment(property) && ts.isIdentifier(property.initializer) ? [{ parameter: property.initializer.text }] : [])
  const [kind] = named
  if (kind === undefined || named.length !== 1) return []
  if ('literal' in kind) return fn === undefined && kinds.has(kind.literal) ? [kind.literal] : []
  // Made and returned by the factory itself: its body, or a return statement directly in it.
  const made = fn !== undefined && ((fn.body !== undefined && !ts.isBlock(fn.body) && unwrap(fn.body as ts.Expression) === object)
    || (ts.isReturnStatement(object.parent) && object.parent.parent === fn.body))
  return made ? parameterKinds(fn!, kind.parameter, kinds) : []
}
/** Whether a node assigns a name: an assignment of any operator, or a for-of or for-in head, whose target mentions it. */
const assigns = (node: ts.Node, name: string): boolean => (ts.isBinaryExpression(node) && node.operatorToken.kind >= ts.SyntaxKind.FirstAssignment && node.operatorToken.kind <= ts.SyntaxKind.LastAssignment && mentions(node.left, name))
  || ((ts.isForOfStatement(node) || ts.isForInStatement(node)) && !ts.isVariableDeclarationList(node.initializer) && mentions(node.initializer, name))
const assignsAnywhere = (root: ts.Node, name: string): boolean => { let found = false; each(root, node => { found ||= assigns(node, name) }); return found }

/**
 * Whether a handler binds component once and only by itself: as its own parameter (`component`, or `{ component }`
 * from its parameter), or by one `const { component } = <its single parameter>` as its first statement, that parameter
 * never assigned in it. Any other declaration,
 * binding or assignment of component anywhere in it, or none at all (component closed over), and it does not.
 */
const bindsComponent = (fn: Fn, call: ts.Node): boolean => {
  const sites: ts.Node[] = []
  each(fn, node => {
    if ((ts.isVariableDeclaration(node) || ts.isParameter(node) || ts.isBindingElement(node)) && ts.isIdentifier(node.name) && node.name.text === 'component') sites.push(node)
    else if (assigns(node, 'component')) sites.push(node)
  })
  const [site] = sites
  if (sites.length !== 1) return false
  if (ts.isParameter(site!)) return site.parent === fn
  if (!ts.isBindingElement(site!) || site.dotDotDotToken !== undefined || (site.propertyName !== undefined && nameOf(site.propertyName) !== 'component') || !ts.isObjectBindingPattern(site.parent)) return false
  const holder = site.parent.parent, single = fn.parameters.length === 1 && ts.isIdentifier(fn.parameters[0]!.name) ? fn.parameters[0]!.name.text : undefined
  // The destructuring of the single parameter: the handler's first statement, the parameter never assigned in it.
  const first = fn.body !== undefined && ts.isBlock(fn.body) ? fn.body.statements[0] : undefined
  return (ts.isParameter(holder) && holder.parent === fn) || (ts.isVariableDeclaration(holder) && (holder.parent.flags & ts.NodeFlags.Const) !== 0 && holder.parent.parent === first
    && holder.initializer !== undefined && ts.isIdentifier(holder.initializer) && holder.initializer.text === single && !assignsAnywhere(fn.body!, single))
}

/**
 * The kind the nearest kind test around a call on `subject` names; none where no test does, and none when in doubt.
 * Only the call's nearest enclosing function (or the file, outside any) is looked at, walking out from the call:
 * - a ternary in it whose whole condition is subject.kind === 'k', with the call in its first branch, gives k, where the
 *   subject is an identifier, this or a chain of property reads on one, and that branch does not assign its root name;
 * - else, a guard that refuses any other kind, `if (subject.kind !== 'k') throw …`, as a statement of that function's
 *   own body before the one that holds the call, gives k, where the subject is a name the function declares once, as a
 *   const or its parameter, and never assigns;
 * - else, where that function is a definition object's own handler (a property's value, or a method, directly in an
 *   object with componentKind:, and no spread or computed key), a call on `component` gets the object's kinds if the
 *   handler binds component itself (bindsComponent); objectKinds says which objects give kinds.
 * Nothing else counts: no other if or guard, no || or &&, nothing outside the call's nearest function, no class between
 * the ternary and the call, no class member as a handler. A
 * handler shared by reference with another definition (reconcile: behavior.update) is not followed here; the library
 * test pins that every handler shared across kinds is not written inline in a definition.
 */
/** The kind a guard at the top of a function's body leaves a name: see testedKinds. */
const guardKind = (fn: Fn, call: ts.Node, subject: string, kinds: ReadonlySet<string>): string | undefined => {
  const body = fn.body
  if (body === undefined || !ts.isBlock(body) || !/^[A-Za-z_$][\w$]*$/u.test(subject)) return undefined
  let declared = 0, constant = false
  each(fn, node => {
    if ((ts.isVariableDeclaration(node) || ts.isParameter(node) || ts.isBindingElement(node)) && ts.isIdentifier(node.name) && node.name.text === subject) {
      declared += 1
      constant = ts.isParameter(node) ? node.parent === fn : ts.isVariableDeclaration(node) && (node.parent.flags & ts.NodeFlags.Const) !== 0 && node.parent.parent.parent === body
    }
  })
  if (declared !== 1 || !constant || assignsAnywhere(fn, subject)) return undefined
  const holder = body.statements.findIndex(statement => statement.pos <= call.pos && call.end <= statement.end)
  for (const statement of body.statements.slice(0, Math.max(0, holder))) {
    if (!ts.isIfStatement(statement) || statement.elseStatement !== undefined) continue
    const test = unwrap(statement.expression)
    const then = ts.isBlock(statement.thenStatement) && statement.thenStatement.statements.length === 1 ? statement.thenStatement.statements[0]! : statement.thenStatement
    if (ts.isBinaryExpression(test) && test.operatorToken.kind === ts.SyntaxKind.ExclamationEqualsEqualsToken && ts.isStringLiteral(test.right) && kinds.has(test.right.text)
      && ts.isPropertyAccessExpression(test.left) && test.left.name.text === 'kind' && ts.isIdentifier(test.left.expression) && test.left.expression.text === subject && ts.isThrowStatement(then)) return test.right.text
  }
  return undefined
}

const testedKinds = (call: ts.CallExpression, subject: string, kinds: ReadonlySet<string>): ReadonlyArray<string> => {
  const fn = enclosingFn(call)
  // A stable subject: an identifier or this, or a chain of property reads on one; its root name.
  const root = (node: ts.Expression): string | undefined => ts.isIdentifier(node) ? node.text : node.kind === ts.SyntaxKind.ThisKeyword ? 'this' : ts.isPropertyAccessExpression(node) ? root(node.expression) : undefined
  for (let child: ts.Node = call, at = call.parent; at !== undefined && at !== fn; child = at, at = at.parent) {
    // A class field, a static block or any class between the call and its function: not looked into.
    if (ts.isClassLike(at)) return []
    if (!ts.isConditionalExpression(at) || at.whenTrue !== child) continue
    const test = unwrap(at.condition)
    if (ts.isBinaryExpression(test) && test.operatorToken.kind === ts.SyntaxKind.EqualsEqualsEqualsToken && ts.isStringLiteral(test.right) && kinds.has(test.right.text)
      && ts.isPropertyAccessExpression(test.left) && test.left.name.text === 'kind' && test.left.expression.getText().replace(/\?/gu, '') === subject) {
      const name = root(test.left.expression)
      return name !== undefined && !assignsAnywhere(at.whenTrue, name) ? [test.right.text] : []
    }
  }
  const guarded = fn === undefined ? undefined : guardKind(fn, call, subject, kinds)
  if (guarded !== undefined) return [guarded]
  const object = fn === undefined ? undefined : ts.isMethodDeclaration(fn) ? fn.parent : ts.isPropertyAssignment(fn.parent) && fn.parent.initializer === (fn as ts.Node) ? fn.parent.parent : undefined
  return object !== undefined && ts.isObjectLiteralExpression(object) && subject === 'component' && bindsComponent(fn!, call) ? objectKinds(object, kinds) : []
}

const exported = (node: ts.Node): boolean => ts.canHaveModifiers(node) && (ts.getModifiers(node) ?? []).some(modifier => modifier.kind === ts.SyntaxKind.ExportKeyword)
/** A function's name where it is declared at the top of its file (const name = a function, or function name) and not
 *  exported, so every use of it is in this file. */
const localName = (fn: Fn): string | undefined => {
  const file = fn.getSourceFile()
  const name = ts.isFunctionDeclaration(fn) ? (fn.parent === file && !exported(fn) ? fn.name?.text : undefined)
    : ts.isVariableDeclaration(fn.parent) && fn.parent.initializer === (fn as ts.Node) && ts.isIdentifier(fn.parent.name) && (fn.parent.parent.flags & ts.NodeFlags.Const) !== 0
      && ts.isVariableStatement(fn.parent.parent.parent) && fn.parent.parent.parent.parent === file && !exported(fn.parent.parent.parent) ? fn.parent.name.text : undefined
  let reexported = false
  if (name !== undefined) each(file, node => { reexported ||= ts.isExportSpecifier(node) && (node.propertyName ?? node.name).getText() === name })
  return reexported ? undefined : name
}

/**
 * The kinds of the components a function's callers give it, where a call in it reads `subject`: the subject is its own
 * parameter (declared once in it, never assigned) or the component it binds as a handler would (bindsComponent); the
 * function is declared at the top of its file and not exported (localName); and every use of its name in that file is
 * either a call passing, in that place, a name whose kinds are known there (a kind test, a definition's own handler, or
 * this rule again, four calls deep at most), or, for a handler-shaped function, the handler of a definition with kinds.
 * Any other use, or none, and it gives none: the component may come from anywhere.
 */
const registeredKinds = (fn: Fn | undefined, subject: string, kinds: ReadonlySet<string>, depth = 0): ReadonlyArray<string> => {
  const name = fn === undefined || depth > 4 ? undefined : localName(fn)
  if (name === undefined) return []
  let declared = 0
  each(fn!, node => { if ((ts.isVariableDeclaration(node) || ts.isParameter(node) || ts.isBindingElement(node)) && ts.isIdentifier(node.name) && node.name.text === subject) declared += 1 })
  const index = fn!.parameters.findIndex(parameter => ts.isIdentifier(parameter.name) && parameter.name.text === subject)
  const atIndex = index >= 0 && declared === 1 && !assignsAnywhere(fn!, subject) ? index : undefined
  const handler = subject === 'component' && bindsComponent(fn!, fn!)
  if (atIndex === undefined && !handler) return []
  const found = new Set<string>()
  let uses = 0, unknown = false
  each(fn!.getSourceFile(), node => {
    if (unknown || !ts.isIdentifier(node) || node.text !== name) return
    const parent = node.parent
    if ((ts.isVariableDeclaration(parent) || ts.isFunctionDeclaration(parent)) && parent.name === node) return
    uses += 1
    let got: ReadonlyArray<string> = []
    if (atIndex !== undefined && ts.isCallExpression(parent) && parent.expression === node) {
      const given = parent.arguments[atIndex] === undefined ? undefined : unwrap(parent.arguments[atIndex]!)
      if (given !== undefined && ts.isIdentifier(given)) {
        const tested = testedKinds(parent, given.text, kinds)
        got = tested.length > 0 ? tested : registeredKinds(enclosingFn(parent), given.text, kinds, depth + 1)
      }
    } else if (handler && ts.isPropertyAssignment(parent) && parent.initializer === node && ts.isObjectLiteralExpression(parent.parent)) got = objectKinds(parent.parent, kinds)
    if (got.length === 0) unknown = true
    else for (const kind of got) found.add(kind)
  })
  return unknown || uses === 0 ? [] : [...found].sort()
}

/** The kinds kindDefault's first argument can be: a known kind written out, or a parameter whose kinds parameterKinds
 *  reads, of the nearest function that has it. */
const writtenKinds = (argument: ts.Expression | undefined, kinds: ReadonlySet<string>): ReadonlyArray<string> => {
  const at = argument === undefined ? undefined : unwrap(argument)
  if (at === undefined) return []
  if (ts.isStringLiteral(at)) return kinds.has(at.text) ? [at.text] : []
  if (!ts.isIdentifier(at)) return []
  for (let fn = enclosingFn(at); fn !== undefined; fn = enclosingFn(fn)) {
    if (fn.parameters.some(parameter => bound(parameter.name).includes(at.text))) return parameterKinds(fn, at.text, kinds)
  }
  return []
}

/**
 * A default chosen by the component's kind: a ternary whose two branches are literals and whose condition is either
 * - a kind test on the call's subject (subject.kind === 'k'): the first branch for k, the second for every other kind
 *   the call serves; or
 * - a parameter of the call's own function that every use of the function sets with true or false written out, each
 *   use giving, as the call's subject, a component whose kinds are known there (a kind test, a definition's handler, or
 *   registration); the first branch for the kinds given true, the second for those given false.
 * Anything else, or any doubt (a kind given both, a use that is not such a call), and it is not one: it stays computed.
 */
type KindChoice = { readonly whenTrue: number | boolean | string; readonly whenFalse: number | boolean | string } & ({ readonly tested: string } | { readonly flagged: ReadonlyMap<string, boolean> })
const kindChosen = (call: ts.CallExpression, subject: string, kinds: ReadonlySet<string>): KindChoice | undefined => {
  const written = call.arguments[2] === undefined ? undefined : unwrap(call.arguments[2])
  if (written === undefined || !ts.isConditionalExpression(written)) return undefined
  const whenTrue = literal(written.whenTrue), whenFalse = literal(written.whenFalse)
  if (whenTrue === undefined || whenFalse === undefined) return undefined
  const test = unwrap(written.condition)
  if (ts.isBinaryExpression(test) && test.operatorToken.kind === ts.SyntaxKind.EqualsEqualsEqualsToken && ts.isStringLiteral(test.right) && kinds.has(test.right.text)
    && ts.isPropertyAccessExpression(test.left) && test.left.name.text === 'kind' && test.left.expression.getText().replace(/\?/gu, '') === subject) return { whenTrue, whenFalse, tested: test.right.text }
  const fn = enclosingFn(call), name = fn === undefined ? undefined : localName(fn)
  if (!ts.isIdentifier(test) || fn === undefined || name === undefined) return undefined
  const indexOf = (parameter: string): number | undefined => {
    let declared = 0
    each(fn, node => { if ((ts.isVariableDeclaration(node) || ts.isParameter(node) || ts.isBindingElement(node)) && ts.isIdentifier(node.name) && node.name.text === parameter) declared += 1 })
    const index = fn.parameters.findIndex(at => ts.isIdentifier(at.name) && at.name.text === parameter)
    return index >= 0 && declared === 1 && !assignsAnywhere(fn, parameter) ? index : undefined
  }
  const flag = indexOf(test.text), component = indexOf(subject)
  if (flag === undefined || component === undefined) return undefined
  const flagged = new Map<string, boolean>()
  let doubt = false, uses = 0
  each(fn.getSourceFile(), node => {
    if (doubt || !ts.isIdentifier(node) || node.text !== name) return
    const parent = node.parent
    if ((ts.isVariableDeclaration(parent) || ts.isFunctionDeclaration(parent)) && parent.name === node) return
    uses += 1
    const given = ts.isCallExpression(parent) && parent.expression === node ? parent.arguments[component] : undefined
    const set = ts.isCallExpression(parent) && parent.arguments[flag] !== undefined ? unwrap(parent.arguments[flag]!) : undefined
    const value = set?.kind === ts.SyntaxKind.TrueKeyword ? true : set?.kind === ts.SyntaxKind.FalseKeyword ? false : undefined
    const at = given === undefined ? undefined : unwrap(given)
    if (value === undefined || at === undefined || !ts.isIdentifier(at)) { doubt = true; return }
    const tested = testedKinds(parent as ts.CallExpression, at.text, kinds)
    const found = tested.length > 0 ? tested : registeredKinds(enclosingFn(parent), at.text, kinds, 1)
    if (found.length === 0) doubt = true
    for (const kind of found) { if (flagged.has(kind) && flagged.get(kind) !== value) doubt = true; flagged.set(kind, value) }
  })
  return doubt || uses === 0 ? undefined : { whenTrue, whenFalse, flagged }
}

/** A tripwire, not a proof: whether a default is a name that resolves to a parameter of an enclosing function, so the
 *  call is a wrapper that passes its caller's default on, which the scan cannot see. A local binding, an import,
 *  undefined and NaN do not trip it. */
const passesOn = (written: ts.Expression): boolean => {
  const node = unwrap(written)
  if (!ts.isIdentifier(node) || ['undefined', 'NaN', 'Infinity'].includes(node.text)) return false
  const declared = (list: ts.VariableDeclarationList): ReadonlyArray<string> => list.declarations.flatMap(declaration => bound(declaration.name))
  for (let at: ts.Node | undefined = node.parent; at !== undefined; at = at.parent) {
    const locals = ts.isBlock(at) || ts.isSourceFile(at) ? at.statements.flatMap(statement => ts.isVariableStatement(statement) ? declared(statement.declarationList)
      : (ts.isFunctionDeclaration(statement) || ts.isClassDeclaration(statement)) && statement.name !== undefined ? [statement.name.text] : [])
      : (ts.isForOfStatement(at) || ts.isForInStatement(at) || ts.isForStatement(at)) && at.initializer !== undefined && ts.isVariableDeclarationList(at.initializer) ? declared(at.initializer)
        : ts.isCatchClause(at) && at.variableDeclaration !== undefined ? bound(at.variableDeclaration.name) : []
    if (locals.includes(node.text)) return false
    if (isFn(at) && at.parameters.some(parameter => bound(parameter.name).includes(node.text))) return true
  }
  return false
}

/** Each helper call of a source text, with its line, its arguments, the kinds its nearest kind test names, and whether
 *  its default is passed on; and the lines where a helper is used any other way, which packSourceScan refuses: imported
 *  under another name, a namespace import, dynamic import or require of the helpers' file, an import() of anything not
 *  written as a string, a re-export, a look-up by a string, or a use not as a call (typeof in a type is no use). */
export const helperCalls = (text: string, kinds: ReadonlySet<string>) => {
  const refused: number[] = [], helpersFile = /component-helpers(?:\.[cm]?[jt]s)?$/u
  const calls: Array<{ readonly line: number; readonly name: string; readonly args: ReadonlyArray<ts.Expression>; readonly nearest: ReadonlyArray<string>; readonly registered: ReadonlyArray<string>; readonly passesOn: boolean; readonly chosen?: KindChoice }> = []
  each(parse(text), node => {
    if ((ts.isImportSpecifier(node) && node.propertyName !== undefined && helperNames.has(node.propertyName.getText()))
      || (ts.isNamespaceImport(node) && helpersFile.test((node.parent.parent.moduleSpecifier as ts.StringLiteral).text))
      || (ts.isExportDeclaration(node) && (node.exportClause === undefined || ts.isNamespaceExport(node.exportClause)) && node.moduleSpecifier !== undefined && helpersFile.test((node.moduleSpecifier as ts.StringLiteral).text))
      || (ts.isExportSpecifier(node) && helperNames.has((node.propertyName ?? node.name).getText()))
      || (ts.isCallExpression(node) && (node.expression.kind === ts.SyntaxKind.ImportKeyword || (ts.isIdentifier(node.expression) && node.expression.text === 'require'))
        && (node.arguments[0] === undefined || !ts.isStringLiteralLike(node.arguments[0]) ? node.expression.kind === ts.SyntaxKind.ImportKeyword : helpersFile.test(node.arguments[0].text)))
      || (ts.isElementAccessExpression(node) && ts.isStringLiteralLike(node.argumentExpression) && helperNames.has(node.argumentExpression.text))) refused.push(lineOf(node))
    else if (ts.isIdentifier(node) && helperNames.has(node.text) && !ts.isImportSpecifier(node.parent) && !ts.isExportSpecifier(node.parent) && !ts.isTypeQueryNode(node.parent)) {
      const call = node.parent
      if (!ts.isCallExpression(call) || call.expression !== node) { refused.push(lineOf(node)); return }
      const subject = call.arguments[0]?.getText().replace(/\?/gu, '') ?? ''
      if (node.text === kindDefaultHelper) {
        calls.push({ line: lineOf(node), name: node.text, args: call.arguments, nearest: writtenKinds(call.arguments[0], kinds), registered: [], passesOn: false })
        return
      }
      const nearest = testedKinds(call, subject, kinds)
      const given = call.arguments[0] === undefined ? undefined : unwrap(call.arguments[0])
      const registered = nearest.length === 0 && given !== undefined && ts.isIdentifier(given) ? registeredKinds(enclosingFn(call), given.text, kinds) : []
      const chosen = kindChosen(call, subject, kinds)
      calls.push({ line: lineOf(node), name: node.text, args: call.arguments, nearest, registered, passesOn: call.arguments[2] !== undefined && passesOn(call.arguments[2]), ...(chosen === undefined ? {} : { chosen }) })
    }
  })
  return { calls, refused }
}

/**
 * What would hide a default from this scan, by line: a parameter (a key some kind's parameters have) read with ?? or ||
 * and a literal beside it, which only a helper call shows; and a definition (an object with componentKind) that spreads
 * another object, which may carry another kind's handlers under its own kind.
 */
export const unseenDefaults = (text: string, keys: ReadonlySet<string>): ReadonlyArray<{ readonly line: number; readonly why: string }> => {
  const found: Array<{ readonly line: number; readonly why: string }> = []
  each(parse(text), node => {
    if (ts.isObjectLiteralExpression(node) && node.properties.some(ts.isSpreadAssignment) && node.properties.some(property => nameOf(property.name) === 'componentKind')) {
      found.push({ line: lineOf(node), why: 'a definition spreads another object; write its properties out, so the read record\'s scan can tell which kind each handler serves' })
    }
    if (ts.isBinaryExpression(node) && [ts.SyntaxKind.QuestionQuestionToken, ts.SyntaxKind.BarBarToken].includes(node.operatorToken.kind) && literal(node.right) !== undefined) {
      const left = unwrap(node.left)
      const key = ts.isPropertyAccessExpression(left) ? left.name.text : ts.isElementAccessExpression(left) && ts.isStringLiteralLike(left.argumentExpression) ? left.argumentExpression.text : undefined
      if (key !== undefined && keys.has(key)) found.push({ line: lineOf(node), why: `the parameter ${key} is read with ${node.operatorToken.getText()} and a default written beside it; call a parameter helper, so the read record finds the default` })
    }
  })
  return found
}

/** The lines where a source text uses a parameter helper other than by calling it by its own name. */
export const renamedHelperUses = (text: string): ReadonlyArray<number> => helperCalls(text, new Set()).refused

let scanned: PackSourceScan | undefined
export const packSourceScan = (): PackSourceScan => {
  if (scanned !== undefined) return scanned
  const kinds = processPlantComponentDefinitions.map(definition => String(definition.kind)), known = new Set(kinds)
  const parameterKeys = new Map(processPlantComponentDefinitions.map(definition =>
    [String(definition.kind), new Set(Object.keys((definition.parametersSchema as { readonly shape?: object }).shape ?? {}))]))
  const allKeys = new Set([...parameterKeys.values()].flatMap(keys => [...keys]))
  const helpers: HelperSite[] = [], ids: IdSite[] = []
  const schemaDefaults = new Map<string, Site[]>(), kindFiles = new Map<string, string[]>()
  for (const file of [...new Bun.Glob('**/*.ts').scanSync({ cwd: packDir })].filter(path => !path.endsWith('.test.ts')).sort()) {
    const text = readFileSync(join(packDir, file), 'utf8')
    if (file === helperFile || file === kindDefaultsSource) continue
    const [unseen] = unseenDefaults(text, allKeys)
    if (unseen !== undefined) throw new Error(`${file}:${unseen.line}: ${unseen.why}`)
    const { calls, refused } = helperCalls(text, known)
    if (refused.length > 0) throw new Error(`${file}:${refused[0]}: a parameter helper is used under another name, passed on or looked up rather than called by its own name; the read record's scan finds a default only where a helper is called by its name`)
    const named = new Set([...text.matchAll(/'([A-Za-z][A-Za-z0-9]*)'/gu)].map(match => match[1]!).filter(name => known.has(name)))
    for (const { line, name, args, nearest, registered, passesOn, chosen } of calls) {
      const key = args[1] !== undefined && ts.isStringLiteral(args[1]) ? args[1].text : undefined
      const library = name === libraryHelper || name === kindDefaultHelper
      if (name === kindDefaultHelper && (key === undefined || args.length !== 2 || nearest.length === 0)) throw new Error(`${file}:${line}: ${kindDefaultHelper} takes a kind and a key written out (the kind may be a parameter typed as kinds written out)`)
      if (library && (key === undefined || args.length !== 2)) throw new Error(`${file}:${line}: ${libraryHelper} takes a component and a key written out, and no default: its kind's library states it`)
      if (key === undefined || (!library && args[2] === undefined)) throw new Error(`${file}:${line}: a parameter helper is called with a key that is not written out; the read record cannot name it`)
      if (!library && passesOn) throw new Error(`${file}:${line}: a parameter helper's default is ${args[2]!.getText()}, a parameter of the function around it: a wrapper that passes a default on hides it from the read record's scan, so call the helper with the default itself`)
      const withKey = kinds.filter(kind => parameterKeys.get(kind)!.has(key))
      const by = nearest.length > 0 ? (name === kindDefaultHelper ? 'name' : 'test') : registered.length > 0 ? 'registration' : withKey.length === 1 ? 'sole key' : undefined
      const served = by === 'test' || by === 'name' ? nearest : by === 'registration' ? registered : by === 'sole key' ? withKey : []
      const candidates = served.length > 0 ? served : kinds.filter(kind => withKey.includes(kind) || named.has(kind) || nearest.includes(kind))
      const value = library ? undefined : literal(args[2]!)
      // A default chosen by kind: its value for each kind the call is known to serve, where every one of them has one. A
      // call whose kinds are not known gets no per-kind values: its candidates are a guess, and a guess gets no value per kind.
      const serves = served
      const byKind = chosen === undefined || serves.length === 0 ? undefined : 'tested' in chosen
        ? Object.fromEntries(serves.map(kind => [kind, kind === chosen.tested ? chosen.whenTrue : chosen.whenFalse]))
        : serves.every(kind => chosen.flagged.has(kind)) ? Object.fromEntries(serves.map(kind => [kind, chosen.flagged.get(kind) ? chosen.whenTrue : chosen.whenFalse])) : undefined
      helpers.push({ file, line, key, written: library ? 'library' : args[2]!.getText().replace(/\s+/gu, ' ').trim(), ...(value === undefined ? {} : { value }), ...(byKind === undefined ? {} : { byKind }), ...(library ? { library: true as const } : {}), kinds: served, ...(by === undefined ? {} : { by }), candidates })
    }
    for (const match of text.matchAll(/\b([A-Za-z0-9_]+): z\.[^\n]*?\.default\(/gu)) {
      schemaDefaults.set(match[1]!, [...(schemaDefaults.get(match[1]!) ?? []), { file, line: text.slice(0, match.index).split('\n').length }])
    }
    if (/^graph\/[^/]+-component-definitions\.ts$/u.test(file)) for (const kind of kinds) {
      if (text.includes(`kind: '${kind}'`)) kindFiles.set(kind, [...(kindFiles.get(kind) ?? []), file])
    }
    if (icFile.test(file)) each(parse(text), node => {
      if (!ts.isPropertyAssignment(node) || nameOf(node.name) !== 'id' || !ts.isObjectLiteralExpression(node.parent)) return
      const keys = new Set(node.parent.properties.flatMap(property => ts.isPropertyAssignment(property) ? [nameOf(property.name)].filter(name => name !== undefined) : []))
      const value = node.initializer, line = lineOf(node)
      if (ts.isStringLiteral(value) && /^[A-Za-z0-9][A-Za-z0-9-]*$/u.test(value.text)) ids.push({ file, line, pattern: new RegExp(`^${value.text}$`, 'u'), family: value.text, template: false, keys })
      else if (ts.isTemplateExpression(value)) {
        const parts = [value.head.text, ...value.templateSpans.map(span => span.literal.text)]
        ids.push({ file, line, pattern: new RegExp(`^${parts.map(part => part.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')).join('(.+)')}$`, 'u'), family: parts.join('*'), template: true, keys })
      }
    })
  }
  const files = new Map<string, string>()
  for (const kind of kinds) {
    const found = kindFiles.get(kind) ?? []
    if (found.length !== 1) throw new Error(`kind ${kind}: the read record finds it defined in ${found.length === 0 ? 'no' : found.length} file(s) under graph/*-component-definitions.ts, not one`)
    files.set(kind, found[0]!)
  }
  return scanned = { helpers, schemaDefaults, kindFiles: files, ids }
}

/**
 * Where an I&C entry is defined: a plain id where one is written, else every template it fits. A template's caller
 * counts for it where the caller gives the template its id: where a part the template fills in (${…}) is itself a plain
 * id in another file, that site is named instead (deadbandController({ id: 'pzr-pressure', … }) for
 * pzr-pressure-low-demand). Of several sites, those whose property names differ least from the entry's keys, counted
 * both ways, are named.
 */
export const idSites = (id: string, entryKeys: ReadonlyArray<string>): ReadonlyArray<IdSite> => {
  const all = packSourceScan().ids, fits = all.filter(site => site.pattern.test(id))
  const plain = fits.filter(site => !site.template)
  const chosen = plain.length > 0 ? plain : fits.flatMap(site => {
    const filled = (site.pattern.exec(id) ?? []).slice(1)
    const callers = all.filter(other => !other.template && other.file !== site.file && filled.some(part => other.pattern.test(part)))
    return callers.length > 0 ? callers : [site]
  })
  const unique = [...new Set(chosen)], keys = new Set(entryKeys)
  const apart = (site: IdSite): number => [...keys].filter(key => !site.keys.has(key)).length + [...site.keys].filter(key => !keys.has(key)).length
  const least = Math.min(...unique.map(apart))
  return unique.filter(site => apart(site) === least)
}
