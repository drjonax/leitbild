# Writing components: the one-page guide

**Words used here.** A *root* is a folder of components. A *library type* is a component others build on; its *base* is
the more general type it says it `is`. A *document* (an exercise, a room) uses library types through *local types*: short
entries that say only what differs here.

A **component** is a folder of TOML files under a library root. The folder name is its name: small letters, digits and
hyphens. All the folder's `.toml` files are read as one. A root may hold a `library.toml` that lists its roles and any
extra units.

```toml
# library.toml
[roles.patient-carrier]          # every role a component uses is listed here
[units]
kW = { of = "power", factor = 1000 }   # optional; see Units below
```

## A library type

```toml
# ambulance/component.toml
label = "Ambulance"              # a plain name; without one, check warns
is = "dispatch-unit"             # optional: at most one base, and the base has no base of its own
roles = ["patient-carrier"]      # optional: what it serves as; each word listed in a library.toml

[origin]                         # how the values in this file are known
made = "agent"                   # who typed them in: "person", "agent" or "generated" (by a program)
class = "unsourced"              # see the classes below
evidence = "Carried over from the shipped exercise files; none names a source."
# checked = { by = "A. Person", on = 2026-12-09 }   # once a person has checked this file's values

[properties]
mobilize-time  = { unit = "s", required = true }   # a declaration: no value, a unit, perhaps limits
carry-capacity = "1 count"                         # a value: number, one space, unit
mobility-mode  = "road"                            # a word is a value as written
speed-factor   = 0.8                               # a ratio: a plain number, its unit is "1"
tilt-state     = { label = "Tilt state" }          # a declaration with no unit, for words or lists
seat-height    = { value = "0.47 m", range = 0.01, allowed = [0.42, 0.54] }
```

A property in table form may have `value`, `unit`, `class`, `evidence`, `made`, `range` (plus or minus, zero or more),
`allowed` ([low, high]), `required`, `replaces` and `label` (a plain name for people). Anything else is a fault. `class`,
`evidence` and `made` written on a property override `[origin]` for that property alone. A value is a word, a number,
`true` or `false`, or a list of those; nothing else (a date, for example) is accepted.

**Classes**, strongest first: `measured`, `document`, `photo`, `computed`, `assumed`, `invented`, `unsourced`. And
`decided`: a value someone chose, not a claim about the world. `class` and `evidence` say where a value comes from; `made`
says who typed it in (an agent copying a person's data sheet is "agent"). Use `unsourced` when nobody knows where a number
came from, never a stronger word.

**Units.** Write `"60 s"`: a number, one space, a unit. Not `60`, `"60s"` or `".5 m"`. The most general type that gives a
unit, with `unit = "..."` or with a value, sets it for every type below. You may write a value in another unit of the same
kind (`"1 min"` for a property in seconds), and it is converted. A plain number is a fault for a property that has a unit, unless that unit is
`"1"`, and a word is a fault for a property that holds numbers. `range` is in the value's unit (`"498 mm"` with `range = 2`). Write `allowed` in the unit given on the same line; if the line
gives none, in the property's unit. A unit nobody knows is `"?"`:
`{ value = 12, unit = "?" }`; such a value is counted, never converted, and limits are not applied to it. The units are
`1 % count s min h y m cm mm m3 mm3 kg kg/s Pa MPa Pa(g) K dK rpm 1/h kg.m2 W rad deg` (in `src/units.toml`). Each belongs to a sort (time, length, power and so on; `units.toml` names them). Prefer rewriting a value
in a unit of the table. To add a unit, write it in the root's `library.toml` under `[units]`: `of` is its sort, `factor`
converts it to the sort's first unit (`kW = { of = "power", factor = 1000 }`; a new sort's first unit has factor 1). A factor is above 0, and a unit with an
offset, such as degrees Celsius, cannot be added: write temperatures in K. A
root may add units and roles, never change one. Units and roles added in any root may be used in every root read with it.

## A use: local types

A document that uses library types says only what differs, under `[types.<name>]`:

```toml
# exercise-a/component.toml
label = "Exercise A"
[origin]
made = "person"
class = "decided"
evidence = "Set for this exercise."

[types.ambulance-here]
is = "ambulance"                 # required: which library type (which may have a base)
[types.ambulance-here.properties]
mobilize-time = "0.5 min"        # only names the library type declares
```

The document's `[origin]` covers its local types too; `class`, `evidence` or `made` written on one property overrides it
for that property. A local type needs no label; its page uses its library type's. Its page is `exercise-a/ambulance-here`, and the
document's own page lists its uses. A second file of a component holds only what it adds; it does not repeat `label`,
`is` or `roles`.

## Which value is in force

1. **The nearest scope wins**: the local type, then its library type, then that type's base.
2. **One scope, one statement.** If two files of one component give different values, the property has no value
   (*contested*) until the file that should win says which file it overrules: `replaces = "datasheet.toml"` (or
   `"<root>/datasheet.toml"` when that file lies in another root). Files agree only if they give the same value, unit,
   range and class.
   A `replaces` that names no such file, or files that replace each other in a circle, are faults.
3. **Nothing is filled in or dropped.** Nobody stating a value gives *unset*, never 0. A required value nobody knows stays
   a fault until someone states it: never write a placeholder such as `"?"` or 0 to quiet the check. A value outside
   `allowed` is reported. A type below may make limits tighter, never wider, and every value's unit must be of the
   property's sort.
4. **Every answer has a trail** (who said what, nearest first) and flags, for example when the value in force is less well
   known than one below it.

## Checking

Run these in a terminal; `--lib` names a library root, and may be given more than once.

```
bun cli.ts check ambulance --lib core                         # one sentence per fault, each says what to write
bun cli.ts check exercise-a --complete --lib core --lib exercises   # also: every required value, here and in each use, is stated
bun cli.ts show exercise-a/ambulance-here --lib core --lib exercises   # the plain page
bun cli.ts resolve exercise-a/ambulance-here mobilize-time --lib core --lib exercises   # the value in force and every statement behind it
```

`check` also reports a value a type inherits but cannot use: contested, outside limits, or in a wrong unit. A measured
value outside its own limits is a warning, since the measurement may be right and the limits wrong; everything else
that cannot be used is an error. `evidence`
is a text that says where values come from; it may not be empty. A property name begins with a letter or
digit, then letters, digits, hyphens or underscores.

The page lists each value, its unit, how it is known, who stated it and notes (values not in force, flags), then a line
counting the weak spots among the values in force and the values that cannot be used.
