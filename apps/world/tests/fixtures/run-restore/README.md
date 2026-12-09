# Retained Run fixtures

The gzipped `run/` files are the original captured Run state. Do not replace them with a newly created Run to make a restoration test pass. Each manifest also depends on an immutable Scenario Definition Revision stored outside the Run directory.

`scenario-definition.json` supplies that exact historical dependency. For the pre-existing fixtures, it was recovered from the source commit named in `meta.json`:

| Fixture | Source commit and path | Required revision |
|---|---|---|
| `halden-loop` | `37e4431bb`, `apps/world/src/scenarios/halden-offsite-power-restoration.scenario.json` | `revision-9c61e1fb0b0e13f234951a5942ad4173` |
| `einsatz-supply-run` | `bacf7a115`, `apps/world/src/scenarios/supply-run.scenario.json` | `revision-d40cb8e16e9329e80a42cc541ed3cd8c` |
| `pwr-before-identity-plant` | `3d981291d`, `apps/world/src/scenarios/engineering-thermal.scenario.json` | captured with the Run (see `meta.json`) |

Parsing each historical document with the Scenario schema produces exactly the revision ID and full content digest pinned in its captured manifest. The unpacker verifies both through the real Scenario Library. Today's bundled seed may advance the current head; the historical revision file remains available to the saved Run. This is dependency completion, not a state recapture, migration or alias to the current Scenario.

The capture tool now retains the pinned Definition document along with new fixtures. It refuses capture when that dependency is missing or does not match the Run manifest.

## Einsatz dispatch rework boundary

The retained `einsatz-supply-run` checkpoint holds Einsatz state from before the dispatch rework (priorities, plans by `unit.order`, no `authority`, no pause). There is no migration: loading it must fail clearly with `einsatz_saved_state_invalid`, and the refusal test checks that its stored runtime file is not rewritten.

## Current PWR model boundary

The owner authorized fresh PWR Runs for the 29 October 2026 controller and resolved component-library identity change. The retained `halden-loop` checkpoint belongs to model `47b82339adddd913ef20d24294ae9c595b104d1c10148bcfb5943bc30aeaf3ea`; it is historical evidence and must now fail clearly when loaded against the changed model. The refusal test checks that its stored runtime file is not rewritten. Its original capture, Scenario dependency and provenance remain intact.

Current-model restoration is tested separately in `tests/run-restore.test.ts`. The test creates the actual bundled four-unit loss-of-offsite-power Scenario in a fresh local data directory, issues controller selections through normal operator Capabilities, advances the real coupled simulation through its scheduled grid fault, shuts down the registry to persist its actual state, then opens a new registry and reloads that exact Run. It checks the saved objects, clock, journal, unit-specific controller selections, offsite-loss feedback and continued simulation. It does not stamp an old digest, add saved variable slots, migrate a checkpoint, or replace this historical artifact. The fresh test data is removed afterwards.

## Plant identity boundary (component library step 8)

`pwr-before-identity-plant` is a reference-PWR Run (`engineering-thermal`, 60 s played) stored by a plain export of `3d981291d`, the code before step 8 sorted the model digest's keys and moved code defaults into the library. Its Plant checkpoint belongs to model `b7d6924f768f44bf2b7c965b85aae723386c7e47dff6908b95bb1ae581425cb5`. Loading it must be refused whole before any engine starts, with `simulation_run_failed` (409) and the message naming the Plant and both digests, and no file of the Run may change. There is no migration. A layout Run stored at the same commit (`halden-normal-operation`) is refused earlier, by its unavailable Physical Design; it is kept with the step 8 probe outside the repository, not here, because of its size.
