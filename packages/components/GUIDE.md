# Writing components: the one-page guide

**Words used here.** A *root* is a folder of components. A *library type* is a component others build on; its *base* is
the more general type it says it `is`. A *document* (an exercise, a room) uses library types through *local types*: short
entries that say only what differs here.

A **component** is a folder of TOML files under a library root. The folder name is its name: small letters, digits and
hyphens. All the folder's `.toml` files are read as one. A root may hold a `library.toml` that lists its roles, any retired names and any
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
`allowed` ([low, high]), `required`, `replaces`, `label` (a plain name for people) and `was` (its earlier names, see Renames). Anything else is a fault. `class`,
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
4. **Every answer has a trail** (who said what, nearest first) and flags, for example "less well known than a value it
   overrides" when the value in force has a weaker class than one it replaces or inherits over.

## Frames, ports, shape and carried

A component may also say where things are on it, where it connects, what its outline is, and keep facts for an app:

```toml
[properties]
seat-height = { value = "0 m", allowed = [-0.04, 0.04] }   # a joint's position is a property; allowed are its limits
power-load = { value = "350 W", class = "assumed", evidence = "The devices behind it." }
[frames.seat-joint]                # a named position: parent (another frame, or "origin"), pos [x, y, z] in metres,
parent = "origin"                  # rot a unit quaternion [x, y, z, w], label; Z up
pos = [-0.35, 0, 0.30]
joint = { type = "prismatic", axis = [0, 0, 1], use = "adjustment", locked = true, position = "seat-height" }
[ports.power-in]                   # kind is a word such as "power.c14"; dir is in, out or both;
                                   # count places (default 1)
kind = "power.c14"
dir = "in"
frame = "seat-joint"               # optional: the frame it sits at
values = { load = "power-load" }   # optional: the property that holds each of its values
[shape.model]                      # purpose: envelope, plan, display, collision, source, symbol
purpose = "display"                # how: stated, generated or received
how = "generated"                  # the file and its checksum; generator optional
file = "model.glb"
checksum = "sha256:<64 hex digits>"
[carried.my-app]                   # an app's own facts, here or on a port: kept in order and counted, never read
tier = { seat-height = "layout" }
```

A joint's position is a length for `prismatic` and an angle for `revolute` and `ball`. A ball joint names three
properties, three different ones, roll, pitch and yaw, each with its own limits:
`position = ["arm.roll", "arm.pitch", "arm.yaw"]`.

Frames are stored with every joint at its neutral, the value its position property states. A joint moved to a value v
sets its frame to stored · motion(neutral)⁻¹ · motion(v). For `prismatic` motion(v) slides along `axis` by v, for
`revolute` it turns about `axis` by v (right hand); for these two that is the same as motion(v − neutral). For `ball`,
v = [roll, pitch, yaw] in radians and motion(v) is the turn Rz(yaw) · Ry(pitch) · Rx(roll): roll about x first, then
pitch about y, then yaw about z, all three the fixed axes of the frame the joint is mounted in (stored ·
motion(neutral)⁻¹). That is not the turn by v − neutral unless the neutral is zero.

Each named frame, port and shape is stated once, in one file of the component; a second statement is an error, even an
identical one. A type with a base may not state them yet: they are not inherited.

## Parts and connections

A composite names the components it is made of and how they join (src/parts.ts):

```toml
[parts]                            # a part name: letters, digits, dots, colons, hyphens, underscores
"P.1" = { is = "pump", label = "Feed pump A" }       # is: a library type, or "./x" for a local type here
"tank:A" = { label = "Tank", ports = { out = { kind = "water", dir = "out" } } }   # no is: a named part only
[connections.feed]                 # a = from, b = to; each a part and one of its ports
a = { part = "tank:A", port = "out" }
b = { part = "P.1", port = "inlet" }
```

A part has the ports its type has, those of the type's bases, and those it states itself. `check` reports a part
whose type is not found, a connection to a part or a port that is not there, and a component that is a part of
itself, directly or through other parts, local types or bases (`part-cycle`); for this check a type holds its
bases' parts. A part is stated once, like a frame.
A second root may add parts to a component of the first, in a file of its own: inner parts a person names (a pump's
motor, flywheel and seals) beside a generated kind. A type with a base may not state parts yet, and the digest locks
each part's type.

## Placement: a document's parts

An app's document (Synergon's scene) is a tree of parts placed in one another, and joined by connections. The package
reads only a part's `is`, `kind`, `label`, `at` and `parts`, and a connection's `a` and `b`; every other key is the
app's (src/place.ts). Nothing here enters a release or a digest.

```json
"workstation-a": {"kind": "workstation", "at": {"pos": [2.58, 7.0, 0], "turn": 75}, "parts": {
  "desk-a": {"is": "operator-desk@1", "at": {"pos": [0, 0, 0], "frame": "D_floor"}}}}
```

- `at = { pos = [x, y, z], turn, frame }` puts the part's frame `frame` (default `origin`) at `pos` in its parent's
  frame, turned `turn` degrees about +z, counter-clockwise seen from above. The frame a part is placed by is also the
  frame its own parts are placed in. A tilt lives inside a type, never in `at`.
- A part is a type (`is`, the app's name for a release) or an untyped part of the app (`kind`, a word the app defines,
  such as `room` or `person`): one of the two, never both. This `kind` is not a port's `kind`, its connector class.
  A part's id is a name, as a library part's is (`PART`).
- `tree(parts, offerOf)` gives each part's path, parent and **pose**, depth-first in key order (JavaScript's order:
  integer-like ids come first). The pose is that of the frame the part is placed by (`at.frame`, its origin when none),
  in the root: an asset placed by `D_floor` has its `D_floor` there, which is not its origin when `D_floor` is offset in
  the type. A part without `at` is placed by the app, and so are its parts; they are still checked. Its faults:
  `bad-name`, `same-name`, `bad-shape`, `no-kind` (neither `is` nor `kind`), `is-and-kind`, `bad-at`,
  `no-frame` (a frame its type lacks, or any frame but `origin` on an untyped part) and `moving-frame` (a frame a
  joint moves, its own joint included).
- `offerOf(is)` is the app's answer for a type, `{ frames: { <name>: { moves } }, ports: { <name>: { count } } }`, made
  by `offer()` from the type's frames and ports (a library body, or a release's frozen sections). Without it frames and
  ports are not checked. For a type it cannot answer for, the app reports the unknown type: the package checks no frame
  or port of it.
- `compose(parent, child)` and its inverse `relative` do the arithmetic. Turns add up and are never wrapped; a parent at
  z = 0 keeps the child's z as it is.
- A document's connection end names a **socket**: `<port>` when the port has one place, `<port>#<k>` exactly when it has
  more, k from 1 written plainly (no sign, no leading zero, no decimals): one spelling per socket (`socket`). A
  composite's connection above names a bare port. `ends(tree, connections, offerOf)` reports `bad-shape` (connections
  not a table), `bad-connection`, `no-part`, `no-port` (an untyped part has none) and `bad-socket`.

Leitbild's documents do not use it yet; adopting it converts Leitbild's yaw from radians and nests its hosts, a store
conversion of its own.

## Renames and retired names

A name is an id: rename only with `was`, which lists the earlier names.

```toml
# road-unit/component.toml
label = "Road unit"
was = ["car"]                                   # this type was called "car"
[properties]
mobilisation-time = { value = "60 s", was = ["mobilize-time"] }
[frames.worktop]
pos = [0, 0, 0.72]
was = ["top"]                                   # frames and ports may say it too
```

When roots are read, a use of an old name is read as the new one, once, with a warning that says what to write: an
`is = "car"`, a part's `is = "car"`, and a local type's statement of `mobilize-time`. A name that is no longer used at all
is listed in the root's `library.toml`, `retired = ["old-name"]`. `check` reports an earlier name that is still in use, one
that two types or members both claim (it then has no successor, whatever the order of the files), and a retired name used
again.

## Releases

A release freezes a compiled component: everything its type digest covers (the type, every type it reaches through a base,
a local type or a part, and the word lists), a lock with each of those types' own digest, the checksum of every file a
section names, each property's limits and its unit, the release format, and the one further key its app may give it
(`build`). The formats are one list (`FORMATS` in `src/release.ts`, the one place that says what a release holds); a release
is written in the last, and `open` verifies one of any format on the list, so that a new format leaves every pinned document
readable and `follow` takes it on. Its digest covers all of that, and nothing else: an edit of this
package that changes neither what a release holds nor the format changes no release. A component with an error is not
released. A document that uses a release holds a pin, `{ id, digest }`; `open` verifies a pin against the stored record
(the id, the digest, the record and the lock) and never trusts it. Where releases are kept is the app's affair.

`follow` is the one way from a release to a newer one, and it is explicit: given what a document holds (names of
properties, frames and ports, and values of properties) it returns the new pin, each name through the new release's
earlier names, each value set within the new limits, and counts both. It refuses when a held name is gone, or
when a held value's property is in another unit in the new release (limits or none); then nothing may be applied. Nothing follows by itself, and nothing changes when a release is opened.

```
bun cli.ts release desk-station --lib core     # its digest, its lock and its files; refused on an error
```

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
digit, then letters, digits, dots, hyphens or underscores; a name with a dot is quoted in TOML
(`"desk.height" = "0.77 m"`). Names of components, types, frames, ports and shapes take no dots.

The page lists each value, its unit, how it is known and the file that states it, with its limits (an angle also in
degrees) and notes (values not in force, flags) on the lines below; then a line counting the weak spots among the values
in force, one counting the values that cannot be used, a line for the frames, each port, each shape and what is
carried, and a line each for the parts and the connections. `check` also counts what is carried.
