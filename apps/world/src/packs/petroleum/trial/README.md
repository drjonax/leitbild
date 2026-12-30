# Case results of the trial on baseline/S7a

Receipts as `tools/run-case.ts` writes them, 26 Dec 2026. Each names the commit it was run from (`leitbild.commit`) and the pin of the pages. They replace no receipt in the wiki.

RC-14 stopped at both points before the trip, so its keys are absent: `split-not-converged` in the line at 44.9 s (RC-50), `integrator-not-converged` at 81.9 s (rf1). Nothing was repaired.

## Night of 28 Dec 2026: rows 1 and 11

`row11-*.json`, all run from commit e95fc68. The last part of a name is the trace limit; 1e-14 is the one in force.

- **RC-03** passes: level 0.00015 m (0.0304 allowed), settling 0.1 s (19.1), 0 alarms.
- **RC-47** passes at rf1, RC-48 and RC-50, at all three limits: at most 9e-11 of the mass (1e-7 allowed) and 5e-9 K (1e-6). RC-49 does not start, with or without row 11: its MP separator lacks an interface level at the pin. `rc47PhaseDroppedFromBalance_count` is not computed by the runner, so it isn't shown.
- **RC-14 at rf1 does not reach the trip.** It stops at 36.05 s (36.10 at 1e-15, 36.00 at 1e-13), before the 81.9 s of the first trial. All five keys are absent. 2.5 computing seconds per simulated second.

**The third stop.** The last cell of the line dries out: at 36.0 s its water is 2.9e-4 of the moles and the split has just made the water phase absent. The cell still holds Na+ and Cl- of about 1e-25 of the moles, rounding noise around zero. When the noise is positive, the split finds an ion with no water phase to carry it and refuses (`split.ts`, `without`). The trace limit does not reach it, since the ions are kept out of that rule. The two earlier stops did not come back. Nothing is done about the third: which phase takes a trace of salt where there is no water is not in the approved words.

**Not in the order, but needed:** the split's line search stalled at a converged point when a trace had a K-value of 1e13. Its bound on rounding error left out the error of t_i itself. The bound now covers it (`split.ts`); no stopping tolerance is changed.

## 28 Dec 2026: salt where there is no water phase

The owner's answer: salt below 1e-14 of a volume's moles, Na+ and Cl- together, is counted with the largest phase when the volume has no water phase, sign included, and logged (`traces.ts`, `node-split.ts`). Above the limit it still stops the run. The state saved at 36.0 s (`traces.saved.json`, `dryCell`) splits now, with the salt positive as well.

**Why the last cell loses its water (read in the logged states of run e95fc68): it flows out.** The cell is the topsides spool above Silvia's riser, and the valve behind it has shut. Gas keeps rising into it and liquid runs back down the riser. Oil and water leave together: oil from 8.6e-2 of the moles to 1.6e-6, water in all phases from 9.7e-3 to 2.9e-4. The riser cells below fill up meanwhile. What stays is the water vapour that the gas holds. Evaporation takes only the last trace, about 1e-6 of the moles. The numerical method doesn't remove the water; it only makes the salt noise of about 1e-25.

**Results at e6b6eab, limit 1e-14** (`salt-*.json`). RC-03: level error 1.5e-4 m, settling 0.1 s, no alarm; inside. RC-47 at rf1, RC-48 and RC-50: mass 3.4e-11, energy 1.8e-9 K; inside. RC-49 still can't start. All pack tests: 1 068 pass, none fail.

**RC-14 at rf1 does not reach the trip: a fourth stop, at 286.75 s.** `integrator-not-converged`; all five keys are absent. The three earlier stops didn't come back. 2.2 computing seconds per simulated second. The runs at 1e-15 and 1e-13 were not made, because this one didn't get through.

**The cause of the fourth stop: how the phase split decides that it is finished.** Not repaired (the owner's order).
- The last cell but one is drying out: 3.3e-8 mol of oil is left in 2 933 mol, 1.1e-11 of the content.
- The split's Newton ends when the promised decrease of its function is below rounding for the whole content (`split.ts`, the decrement test). For a phase that small, that is met while its amount is still 1.2 % wrong.
- Two states that differ by 4e-12 in the cell's content end after 27 and 26 rounds. The oil is 3.337e-8 and 3.296e-8 mol, and a bisection gives 3.337e-8 for both. The cell's pressure jumps 2.3e-6 Pa with it.
- The momentum rows of the two faces beside the cell see that jump. The step's Newton goes back and forth between the two states: the residual is 2.1e-9 with alternating sign, against 1.6e-10. A new Jacobian doesn't help, because the function itself jumps.
- Read in two repeats of the run with a print added, and by calculating the cell alone between the last two iterates. The print is not in the branch.

## 28 Dec 2026: the phase split by the page's own rules

Two repairs, both by the owner's order and both what the page says (*Online phase split*):
- The split ends when the Newton decrement is below 1e-16 **and** every phase-fraction residual is below 1e-8 (`67fcd81`). The code lacked the second test. It replaces the test of `d034097` on each phase's own size.
- Of several phases with a negative amount, the most negative leaves; at equal amounts gas, oil, aqueous (`449acac`). The code dropped the first in order. In 132 197 made-up splits the old order kept the wrong phases 1 073 times, the new one 88 times. What is left is a check the page has and the code lacks; it is on the list and not changed.

**Results at 449acac, limit 1e-14** (`page-split-*.json`). All pack tests: 1 071 pass, none fail.
- RC-03: moves only in the last digits. Level error 1.5e-4 m, settling 0.1 s, no alarm; inside.
- RC-47 at rf1, RC-48 and RC-50: mass 1.05e-10 (3.4e-11 before; 1e-7 allowed), energy 6.1e-9 K (1.8e-9 before; 1e-6). Presence mismatches logged 11 (9 before), runtime states logged 412 (599). No pressure, temperature, flow or amount in the start states moves beyond the last digits.
- **RC-14 at rf1 passes 288.45 s and stops at 478.2 s, before the trip.** `integrator-not-converged`; all five keys are absent. 2.4 computing seconds per simulated second.

`comparison-d034097-*.json` are the runs with the replaced test. **For comparison only**: the code they ran on is no longer there. RC-14 stopped at 288.45 s in it.

**The cause of the stop at 478.2 s: the flow law of one wide open valve is less exact than the time step demands.** Not repaired (the owner's order).
- The step's Newton stops at a residual of 2.0e-10 to 2.1e-10, against 1.64e-10. It goes back and forth between two states, with eight new Jacobians. The phase split takes no part: the phases and their amounts are the same in both, to the last digits.
- Only two rows are over: the energy of Carl-Gustaf's production manifold and of the line's first cell, equal and opposite. So it is the flow between them, through `13XV0010`.
- The pressure drop there is 113.5 Pa at 52 bar. The law takes the flow from a difference in enthalpy (`hemFlux`), and over so small a drop that difference is lost in rounding: the flow (264 mol/s) scatters by up to 5e-8 mol/s, while the pressures move by a few of their last digits.
- Shown by a sweep of 81 points across the two states: beside a smooth trend the residual scatters by up to 2.3e-10, and only 41 of the 81 points are inside 1.64e-10.
- The drop has been 113 to 125 Pa since the start. *(Judged:)* the scatter has therefore been as large all the time, and each step so far got through because one of its iterates happened to land inside.
- Read in two repeats of the run with prints added. The prints are not in the branch.

## 28 Dec 2026, evening: the flow at a small pressure drop

By the owner's order, and the last repair ordered here. HY-4's enthalpy difference is subtracted term by term, so that it keeps its digits at a small drop (`a13792d`; a type in a test, `f995baf`). The formula and its value stand. At 100 Pa, 1 kPa and 100 kPa the mean flow moves by 7e-12, 2e-12 and 3e-15 of itself; the old scatter was 1.1e-10, 1.1e-11 and 1.2e-13. The new scatter is about a fifth of it.

**Results at f995baf, limit 1e-14** (`small-drop-*.json`). All pack tests: 1 076 pass, none fail, 120 skipped.
- RC-03: identical. RC-47: mass 8.9e-11 (1e-7 allowed), energy 5.1e-9 K (1e-6); the largest physical change is 8.2e-10 of the value.
- **RC-14 at rf1 passes 478.2 s, trips and shuts the wells, and stops at 2 373.45 s, 0.05 s after the last valve has closed.** The case is not passed: the peak pressure is absent.

| Key at rf1 | Result | Allowed |
| --- | --- | --- |
| Time from trip to wells shut | 30.1 s, no error | 0.1 s |
| Valves, shutdown levels, limits (three counts) | 0, 0, 0 | 0 |
| Peak pressure in the line | **absent, maximum not confirmed** | 2 200 Pa on the item |

- The last reading at `13PT0011`, at 2 373.4 s, is 6 612 803 Pa. The page's peak is 6 613 200. **For comparison only**: the case asks for ten scans after the last closure, and there is one.
- The trip comes at 2 343.3 s, 2 338 s after `20XV5003` has closed. The page says about 2 157 s. Logged, not gated; the difference (8 %) is not explained.
- 2 373 simulated seconds took 9 374 computing seconds (3.9 per second; 9 046 s by the clock), with other calculations running beside it. The time step's Newton rebuilt its Jacobian in 18 768 of 23 400 steps because it hadn't converged on the old one.

**The cause of the stop: the page's flow law at zero pressure drop isn't built.** Not repaired (the owner's order: write down the cause and stop).
- When the wells are shut, nothing flows into Carl-Gustaf's manifold any more. The pressures on each side of `13XV0010` become equal, and the solver asks for the flow at a drop of -5.0e-9 of the pressure, about -0.03 Pa.
- The code's law takes only a positive drop. It says so and stops: `unsupported`, `plan-RC-13 (link reverse flow)`. It is a stop on purpose, planned for RC-13, not a failed iteration.
- The page has the rule (*Low pressure drop and reverse flow*, CR-50): below 5 Pa an odd cubic takes over, and with the flow the other way the two states swap. It wasn't needed before, since no run had come this far.

## 29 Dec 2026: RC-14 at rf1 runs to its end

Three repairs at `13XV0010`, all to follow the pages (`1185d99`); no formula or limit is changed: the page's flow law at zero and reverse flow (CR-50), the solver taking the slope on the side it has come to, and one flow law at every gas mass fraction for a link without x_T.

**Results at 1185d99, limit 1e-14** (`zero-flow-*.json`). All pack tests: 1 101 pass, none fail, 120 skipped. RC-03 and RC-47 give the same results as before.

**RC-14 at rf1, one full run from the start, reaches its end rule at 2 374.4 s.**

| Key at rf1 | Result | Allowed |
| --- | --- | --- |
| Peak pressure in the line | 397 Pa from the reference | 2 200 Pa on the item (7 000 at the gate) |
| Time from trip to wells shut | 30.1 s, no error | 0.1 s |
| Valves, shutdown levels, limits (three counts) | 0, 0, 0 | 0 |

- **The solver stopped 1.15 s after the end**, at 2 375.55 s (`integrator-not-converged`). The run goes on past the end rule because it steps to the end of its window. By the case's rule a stop after the peak is confirmed changes nothing, but a longer run would not have got further with this code. *(Judged, not traced:)* it is the same fault as in two small tests, the slope at `13XV0010` when the flow turns inside the 5 Pa range.
- **The gate (`gates.ts`) shows three keys green and two absent.** The peak and the closing time are inside at rf1, but the gate still asks for RC-50 too. The owner has since limited RC-14 to rf1; the gate's reference list isn't changed yet.
- 2 375.5 simulated seconds took 9 056 s by the clock, 0.26 times real time, with other calculations beside it. The Jacobian was rebuilt in 18 768 of 23 400 steps.

**After this run** the valve, choke and well rules came in (`407b16e`): 1 125 tests pass, none fail, 120 skipped. RC-03 is identical. RC-47 stays inside, with the manifold pressure up by at most 85 Pa. RC-14 has only been run from a state saved at 2 360 s with them, so the full run above does not cover that code.

## 29 Dec 2026, morning: valves, small tests and the operator's side together

`bff30bc` joins three lines of work: the valve, choke and well rules; the small tests with their repairs by the pages; and the operator's side (alarms, commands, shutdown buttons and resets, faults on demand, save and restore). All pack tests: 1 187 pass, none fail, 120 skipped. RC-03 is identical; RC-47 at rf1 is inside: mass 7.3e-12 (1e-7 allowed), energy 5.8e-10 K (1e-6).

- **RC-14 has no full run on this code.** Before the operator's side came in (`a57b002`), it ran from a state saved at 2 360 s to its end rule, with the same peak.
- **No small test runs to its end yet** (`tools/small-tests.ts`, limits in force): valve-shuts stops at 111 of 300 s, flow-reverses at 110 of 300, line-restarts at 16 of 900, pipe-dries-out at 59 of 1 200, vessel-blows-down at 402 of 900. Causes: the flow turning at `13XV0010`, a limit below the rounding there, the gas form at `20HV5001` that isn't built, and the page's freezing rule.
- **A set point on `20LIC5001` stopped the field and no longer does** (`82e4575`): the phase split goes over to two doubles when one can't settle it, as the receipt's solver on the page does.
- The runner's `--newton`, `--low-drop` and `--refresh-link` are trials, off by default.
- New rows in `tools/budgets.json` are proposed, not confirmed.

## 29 Dec 2026: the simplifying trials

`a60b34e`, all options off by default. All pack tests: 1 196 pass, none fail. With the options off, RC-03 and RC-47 are unchanged. The gas form at `20HV5001` is built (`6f7a4d3`).

**All five small tests run to their end** with `--blend-donor 1000 --newton 100 --flash 10 --step 1` (vessel-blows-down also with `--warn-freezing`, and without the blend). Open: in valve-shuts the pressure's third crossing of the trip limit is missing with these settings.

**RC-14 at rf1, whole run** with `newton=100,flash=10,blend=1000,step=5,halfLine=1` (`trial-settings-RC-14-rf1.json`). **A trial: the settings aren't approved, and the receipt is never pin-valid.** All five keys are inside: peak 691 Pa from the reference, wells shut 30.1 s after the trip, three counts 0. Trip at 2 427.5 s (2 343.3 with the whole line). 2 460 s in 318 s by the clock.

**The same with a faster flash** (`6ead52d`: flash and split on flat arrays, identical to the last bit). RC-14 on the candidate settings with a 500 Pa blend: all five keys inside, peak 605 Pa from the reference, trip at 2 427.6 s, 87 s by the clock (298 s with the old code in the same half hour). A trial in the same sense as above.

**Long steps repaired** (`735ebd2`). They had lost alarms: the third crossing in valve-shuts, and in RC-14 two repeats of the high-high alarms after the wells had shut. There is now no long step where a value would reach an alarm or trip limit within 10 s at its present rate. RC-14 with its alarm list gives the same 69 entries in the same order with steps up to 5 s and with 0.1 s. A crossing as thin as 0.11 kPa can't be guaranteed at every setting.

`trial-settings-RC-14-rf1.json` is now the whole run on `735ebd2` with `newton=100,flash=10,blend=500,step=5,halfLine=1`: all five keys inside, peak 605 Pa from the reference, trip at 2 427.6 s, 65 s by the clock. It replaces the first run with a 1 000 Pa blend. Still a trial.

## 29 Dec 2026: the simple Silvia and the interface of its parts

Each part of the simple Silvia can be changed for a more detailed one later without a change around it. The interface is `kernel/network/silvia/part.ts`; nothing else is shared, and no part reads another's inner state.

- **Connections.** A stream has a name, a giving and a receiving part, and one part that `sets` its flow. Flows are in kg/s of gas, oil and water, positive from the giver to the receiver. At each connection a part says what it holds there: pressure (Pa), temperature (K), what a draw takes and its density. A valve, pump or pipe lies inside the part that sets the flow.
- **Tags.** What a part reads (valve travels, running pumps) and what it gives, by the names and units of `kernel/network/variables.ts`, with the pages' volume and valve tags.
- **Saved values.** Mass of each phase, pressure, temperature, level, speed and valve position, each with its tag and unit. On loading, the masses decide, so that no mass is made or lost; pressure and level follow from them.
- **Jumps on loading.** A part of another version can find another pressure or level from the same mass. Each such jump is written to the log given to `load`, with the part, the tag, the saved and the new value. Nothing is refused for its size. The same version gives no line.
- **Not calculated.** A value only a more detailed part has (composition, wall temperature) stands as `not calculated`. Reading it as a number is refused.
- **The swap test** (`part.test.ts`) changes a part for a second version that keeps its state in another way: same tags, same values, same mass, and a state saved with the one is read by the other.

## 29 Dec 2026: the simplified settings are the default

The owner chose them in SL-226. `simplified` and `fine` are named in `kernel/case/rc47.ts`; `fine` is the plan's settings, unchanged.

- **Which run takes which.** A Run in World, `run-case`, `field-run` and any new field take `simplified`. The stored references above from before SL-226 were made with `fine`, so a comparison with one asks for it: `run-case --settings fine`. `restore-check` runs both.
- **RC-48's point runs on the whole line at either setting.** On the half line the start's solver finds no state there. The receipt's row for the point holds its settings.
- **Warnings in place of stops** (`kernel/properties/validity.ts`, `warnedReasons`): water below the freezing rule, a line cell full of liquid, a layer or a gas space lost, and the two weir limits. The run goes on, and World gets the signal `petroleum.validity.warning`. The values at such an edge are only roughly right, and the warning says what isn't shown. A case with a warning counts none of its keys as measured.
- **What still stops the run at either setting:** a state outside the property table (E-8), a solver that doesn't converge, a negative amount, a value that isn't a number, and everything not built.
- **One warning per edge and stretch.** An edge is the reason, the volume, the valve if it is in a throat, and the phase or compartment. The same edge again within 60 s is the same entry; another edge is its own entry at once.
- **Gas blow-by is missing** where Silvia runs without the parts of part C: a level valve on an empty layer passes nothing.

## 29 Dec 2026: valves, blowdown, votes and delays (part B)

Every valve of Silvia that the pages give a stroke now travels: position, two limit switches, and one fault (`stuck`, `no-signal`, `stops-short` of a travel). Blowdown valves stand shut and open on their area's LB. Of `op01-ce-s5` these causes act: confirmed gas in the separation area, a blowdown valve that opens by itself, loss of shore power (PSD, ESD after the delays), and Carl-Gustaf's cable. Signals the model doesn't calculate (gas detectors, undervoltage, a drive's fault contact, the emergency generator) are given by a case or the instructor as the fault `given`.

**The chain of RC-07 on the whole field** (`part-b-chain.test.ts`): ESD and blowdown in one scan, 3.5 s after the second detector's gas (8.3 s allowed); Carl-Gustaf's PSD 0.1 s later; the 26 valves shut within their limits, the last (`20XV5004`) after 45.1 s; the four blowdown valves open after 18.1 s.

**What part B leaves out, and what the operator therefore can't see:**
- *Flow.* None through a blowdown or drain valve, and no gas blow-by. An open blowdown valve shows `flow: not-calculated` in the platform state, so that a pressure that stays up isn't read as a failed blowdown. (30 Dec: calculated where the simple blowdown is on, see the last part.)
- *Second trips.* `20VA001`, `20VA002` and `20VA003` have trips in `ESD-1` on readings of their own (`cause-and-effect.md`, "Trips in ESD-1"), with their alarms. None is built. Nor are the other rows of `op01-ce-s5` and `-s6b`: fire, gas in other areas, cooling, instrument air and drains trip nothing.
- *Elements that cases score.* `41HA001` and `41EK0001` (RC-07); `20EK4001`, `57PA001A` and `57PA001B` (RC-05): their orders are logged, nothing moves.
- *Alarms.* No beam detectors, inhibits, blind groups or stopped nodes. What the pages show as grouped or expected after a trip stands as ordinary alarms, so the list is fuller than the plant's. A valve's external fault and a bad limit switch aren't built.
- *Readings.* One of the HIPPS's three can't be lost. Of a trip's pair, the 72 h limit, the override and the rules for both levels beyond their range are missing. `20XV5005` and `20XV5006` don't take a closed order when their open end is lost [OA-313].

**Choices where the pages lack a rule:**
- A vote's confirmation and every other delay start anew when the cause goes, if only for one scan.
- A valve that stops short does so from the side it is on, and follows its orders on that side.
- A failed input makes its term of a derived cause true: with shore power lost, a dead signal from the generator counts as no generator.
- The vent request before a compressor start isn't built and counts as never given, so a blowdown valve opened by hand gives the PSD.

The fire and gas node, the ESD node and their outputs act in one scan. That is the page's own rule (`computational-design-review.md`), not a choice.

## 29 Dec 2026: live simple separation (part C)

`20VA001`, `20VA002`, `20VA003` and `20VA004` are joined parts with live gas pressures and levels, their level and pressure loops, valves to flare, relief valves and booster pumps. The one place where a version is chosen is `SeparationChoice` in `kernel/network/silvia/separation.ts` (`20VA002`: `simple` or `detailed`). In World: `shutdownLogic: true` with `separation: 'simple'`; `field-run --separation simple`; Silvia alone: `tools/separation-run.ts`. Without the choice Silvia runs as before. The parts step 0.1 s within each scan, also inside a long step.

**Trials, never "passed"** (rf1 on the whole field, plateau for Silvia alone):

| Trial | Result | Page |
|---|---|---|
| 10 min at the hot reference, rf1 | largest drift 0.6 % (`20PV2001`'s demand); pressures and levels under 0.03 %; no alarm | 1 % |
| RC-03's surge, plateau | oil bay 1.685 m, interface 1.061 m, no alarm; back within 1 cm 191 s after the start | 1.684 ± 0.030; 1.061 ± 0.010; 201 ± 19 s |
| RC-05's event, plateau, faults at 10 s | `20XV1004`'s feedback conflict 12.7 s, PAH 21.4 s, PAHH and PSD 24.1 s, `20XV1003` shut 26.6 s, `20PA001-FAL` 39.3 s; highest 4.51 MPa; relief valve stays shut | PAH to PAHH about 2.1 s (here 2.7); 4.64 MPa |
| The same on the whole field, rf1, faults at 60 s | `20XV1004`'s feedback conflict 62.7 s, PAH 88.7 s, PAHH and PSD 108.8 s, Carl-Gustaf's PSD 108.9 s, `20XV1003` shut 111.3 s, `20PA001-FAL` 124.0 s; highest 4.40 MPa | no figures |
| RC-12's frozen reading | no alarm; `20PIC1001` controls on its own transmitter; in RC-05's event the second reading trips at the limit | no alarm |
| Machine stops, plateau | to flare; peaks 4.186, 1.520 and 0.2335 MPa | 4.217, 1.521, 0.232 MPa |

Gas through an empty oil bay of `20VA001` is 20.1 kg/s at the accumulated pressure of `20VA002` (page: 20.3). It is a check of the model on a small plant: the pages forbid it as a case.

**What the simple separation leaves out, and what the operator therefore can't see:**
- *Separators.* Temperature is held (its alarms never come; a reading is "not calculated") and the split of each stream is the steady state's: no flashing when pressure falls, no foam, emulsion or carry-over. After ESD and blowdown (RC-07) their pressures stay up. (Not where the simple blowdown is on.) Heat isn't conserved: "not measured".
- *Coalescer and pumps.* The coalescer stays liquid-full, without a pressure of its own; the pumps have no curve and no suction pressure, so `20PT4002`'s trip and cavitation can't be shown, nor gas in a pump.
- *Compressors (until part D).* Flow is the reference's × demand × pressure ratio, nothing when stopped. No speed, surge, recycle or restart; a stopped machine refuses the start as not built.
- *Flare, water and neighbours.* The flare is a flow figure without drum level; the back pressure at the three flare valves is the page's largest, held at every flow. `43XV0001` shows its position and can't be opened, since the drum's level isn't calculated. `27VG001`'s pressure is held.
- *Others.* A trip of `20HA5001` isn't felt in `20VA002`, whose temperature is held. `20EK4001` and `20LIC4004` aren't built, but RC-68 scores both.

**Choices where the pages lack a rule:**
- Constant compressibility and densities from the steady state. The gas volume is the whole free shell, the room over the oil bay included; RC-05's pressure therefore rises slower than the page's (70 against 89 kPa/s).
- Each outlet valve has one fixed factor, so that it passes the reference flow at the reference opening.
- The relief valves use the page's own discharge coefficients, 0.975 for gas and 0.65 for liquid. `20VA002` and `20VA003` have two valves each, and the large one opens at the higher setting. The coefficients, and each valve's area and setting in a pair, stand only in the text (`source`) of the rows in `op01-s-relief-blowdown`; `silvia/flow-laws.ts` reads them there. The large valve reseats by the same share of its setting as the small one.
- A layer thins out over its last 1 % of volume: there the valve passes liquid and gas by share. Under 1 % gas space the vessel gives `gas-space-lost` and liquid leaves by its gas outlets.
- Produced water leaves to atmospheric pressure.
- A shutdown valve with no flow coefficient on its page counts, in line with a control valve, only as open or shut. Where a machine, a pump or the wells set the flow, its travel scales that flow.
- Returned liquids count as oil, and follow the gas flow of the machine they come from. The gas of `20VA003` needs both `23KA001` and `23KA002`.
- Pumps give at most their rated flow, one or two running.
- `20XV1006` and `20XV2006` stand in line with `20XV1001` and `20XV2001`: the flow follows the less open of the two. Both readings of their opening condition are the calculated oil bay. `20XV1007` and `20XV5012` are "decided and not built" on the plant, so they aren't here either.

**Changing `20VA002`:** from the detailed to the simple at rf1 the pressure jumps 0.4 kPa and the level 0.5 mm. At late life, Silvia alone, 8 kPa and 6 cm, since the detailed one's oil has another density there. A restored World Run journals each jump as `petroleum.restore.jump`.

**Speed on this machine, whole field:** 130 to 210 times real time in calm stretches; through the trip 8 times over the whole event and 2.5 in the slowest 10 s.

**After TS's reading of parts B and C** (code `11e70e4`): all pack tests 1 323 pass, none fail, 120 skipped. RC-03, RC-47 at rf1 and RC-14 at rf1 on the simplified settings have the same keys as on `6942962`, and RC-14's list to 2 460 s has the same entries at the same times.

**Open, not from part C:** after a PSD at rf1 the field's solver stopped, and a restored field wasn't bit for bit the unbroken one in a calm stretch. Both are repaired, see below; at the `fine` settings the stop is left.

## 29 Dec 2026: three repairs

**The stop after a PSD.** The page rule behind it is D-8 (*Bookkeeping and presence*): a vessel gives no phase whose share is at or below 1e-6. After the PSD the oil share in Carl-Gustaf's shut-in manifold falls through it. Just there the flow through `13XV0010` jumped by 0.11 % (3.6989 to 3.6946 kg/s at a drop of 125 Pa, which the blend always has in both directions). When a step's end lay on the jump, Newton went to and fro between oil share 1.0006e-6 and 0.9934e-6, with the manifold's and the first cell's energy rows left at 3.4e-4 against the limit 3.1e-8. A new Jacobian couldn't help.
- **The rule stands, but which phases are given is chosen at each step's start and held through it,** as the split's trace substances are. The choice is saved with the state.
- **After it, one hour or more, simplified settings, no stop:** the PSD button to 3 700 s, in 113 s with the simple separation and 149 s without; RC-05's event to 3 750 s in 117 s; RC-14 to 3 000 s on the half line. Largest mass error 2.4e-10 of the field's mass. The whole line passes 2 483.65 s in the code that stopped there (`14f5812`), to 2 700 s. In the trial code with a 5 s step the whole line still stops earlier, at 421.3 s with `negative-amount`: a trace of `PC8_PC`, -3e-11 mol of 2 994, against a limit of 1e-14 by share. It did so before, and isn't repaired.
- **At `fine` the stop is another one and isn't repaired.** The manifold is wet (25 % liquid by mass) and the first cell dry, so the slope of the flow changes where it turns; Newton goes to and fro over zero (drops from -0.2 to +0.005 Pa). The blend of the simplified settings removes that.

**Restore in a calm stretch.** The count of calm scans, the next step's length, the last long step's rate, what the logic stood at and the last distances to the limits are saved. `restore-check` also saves at 30 s in a run where nothing happens: bit for bit the same at 90 s, 12 long steps in each (without the repair 12 against 16). Saved in RC-05's event while an alarm's delay or a valve conflict's delay runs, and with a conflict raised, it is the same too.

**Relief valves:** two each on `20VA002` and `20VA003`, see the choices of part C above.

## 30 Dec 2026: simple blowdown

An open blowdown valve empties its section to the flare. In World: `blowdown: 'simple'` beside `separation: 'simple'`; `field-run --separation simple --blowdown simple`. The one place of choice is `SeparationChoice`; without it every result is as before. The part is `kernel/network/silvia/blowdown.ts`: `20VA001`, `20VA002` and `20VA003` empty their own gas, and ten sections of trapped gas are parts of their own (nine in the compression area, and the inlet gas line). The valve shows `flow_kg_per_s` and the volume it `empties`; that volume's pressure falls, and gas and wall temperature are shown.

**What it leaves out, and what the operator therefore can't see:**
- *Boil-off.* No gas comes out of the liquid when the pressure falls, so `20VA001` and `20VA002` empty much faster than on the page. Don't judge the 900 s limit by this part.
- *The start and the walls.* A machine counts as stopped at the trip, and its loop starts at the page's settle-out pressure. No pressure is shown for a trapped section before its valve opens. One temperature for a whole shell, so no cold spots; pipes have no temperature (`not calculated`), since no block has their steel.
- *The rest.* `20XV5008` (slug catcher) still shows `flow: not-calculated`: it stands in the field's solver, which has no wall heat. `27XV2005` and `27XV3005` aren't in the simulator. No cause that opens the whole compression area is built, so its valves open only by hand.
- *Alarms.* The pages have no low-pressure alarm on `20VA001`, `20VA002` or `20VA003`, so nothing sounds as they empty.
- *The flare* has no drum level, noise or heat. Its back pressure is the page's largest, held at every flow, so a section ends at 137 kPa (115 in the compression area), not at the atmosphere.

**Each section alone, shut in at t = 0 with its hole fully open** (`tools/blowdown-run.ts`, a trial, never "passed"). Time to 690 kPa gauge and peak flow, here against the page:

| Section | Time, s | Peak, kg/s |
|---|---|---|
| `20VA001` | 390 / 792 (-51 %) | 2.55 / 2.62 |
| `20VA002` | 293 / 448 (-34 %) | 1.01 / 1.02 |
| `20VA003` | under it from the start | 0.052 / 0.056 |
| stage 3 loop | 342 / 417 (-18 %) | 0.169 / 0.169 |
| export loop | 531 / 606 (-12 %) | 1.070 / 1.070 |
| stage 2 to 3; stage 3 to export; export discharge | 249 / 255; 504 / 516; 465 / 481 | 0.019 / 0.020; 0.129 / 0.129; 0.111 / 0.112 |
| inlet gas line | 428 / 444 | 0.228 / 0.235 |
| the other four in the compression area | under it from the start | 2 to 5 % low |
| separation area (three vessels); compression area, sum of peaks | | 3.61 / 3.70; 1.58 / 1.58 |

The gap is the boil-off: in the page's run `20VA001` gives 1 045 kg to the flare in 900 s, but holds 674 kg of gas at the start. From the relief settings, as the holes are chosen, `20VA001` takes 444 s (page 846) and `20VA002` 525 s (page 678).

**RC-07 on the whole field, rf1, one hour:** second detector at 90.0 s; ESD, PSD and the area's blowdown in one scan at 93.5 s; Carl-Gustaf's PSD 93.6 s; `20XV1005`, `20XV2005`, `20XV3005` and `20XV5010` fully open at 111.6 s; last shutdown valve (`20XV5004`) shut at 138.6 s. At 120 s the four pass 3.6 kg/s together. `20VA002` is under 690 kPa gauge by 410 s, `20VA001` by 520 s, the inlet gas line by 540 s. The alarms are the same, at the same times, as with the blowdown off. Mass error 3.6e-16 in the parts, 4.8e-13 in the field. 3 600 s take 111 s (33 times real time), 2.3 times in the slowest 10 s, just as with it off.

**Choices where the pages lack a rule:**
- The flow follows the valve's travel in a straight line, as in the receipts. A half-open valve gives half the flow; in the plant it gives more.
- The gas keeps the compressibility, heat capacity and viscosity it starts with. Its heat conductivity is in no table, so it comes from Eucken's formula. The steel's 450 J/(kg K) stands only in the text of `model/thermal.md`.
- The gas temperature of a separator is held until its blowdown valve first lets gas out, so that part C's behaviour is unchanged before that.
- A state saved without the blowdown isn't read by a Run that has it: it says which part is missing.

**Values.** The blocks this part reads are the same at the code's pin and on today's pages. Six others differ and were left: `op01-alarms-s6b`, `op01-ce-s6b`, `op01-icss-s6b`, `op01-rc-reference-outputs`, `op01-rc-reference-outputs-s2` and `op01-s-esd-segments-s6b`. RC-06's curves in `op01-rc-reference-outputs` rest on older holes, so they aren't used as a yardstick.
