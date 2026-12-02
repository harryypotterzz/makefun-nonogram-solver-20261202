[![Make.fun](https://make.fun/badge/nonogram-solver-01-run-20261202.svg)](https://make.fun/competitions/nonogram-solver-01-run-20261202)
[![Rank](https://make.fun/badge/nonogram-solver-01-run-20261202/harryypotterzz/makefun-nonogram-solver-20261202/rank.svg)](https://make.fun/competitions/nonogram-solver-01-run-20261202)
[![Reward](https://make.fun/badge/nonogram-solver-01-run-20261202/harryypotterzz/makefun-nonogram-solver-20261202/reward.svg)](https://make.fun/competitions/nonogram-solver-01-run-20261202)

# Nonogram Solver

An exact nonogram (paint-by-numbers) solver in a single file, `main.ts`
(Node 22, no dependencies). One run answers all 10 instances of a set
(`i001`–`i010` in `/input/<id>/puzzle.txt`), writing
`/output/<id>/solution.txt` (`#` filled, `.` empty, one line per row).

## How it works

- **Line solver.** For one line (clue + known cells) a forward/backward DP
  over a block state machine — (completed blocks, run length in the
  current block) — computes, for every cell, whether it is filled in all
  consistent placements, empty in all of them, or undecided. Cells forced
  either way are fixed.
- **Propagation.** A worklist re-solves only the lines a change touches,
  until no line changes (fixpoint) or a line has no placement. A
  propagation can be seeded with just the lines a change touched, so
  trial propagations are cheap.
- **Probing.** For each unknown cell, both values are tried with a trial
  propagation; a value that contradicts forces the other value. A trial
  that completes the grid solves the puzzle outright. Passes repeat until
  a pass forces nothing.
- **Search.** When propagation and probing stall, the solver branches on a
  single cell of the most constrained unknown line (smallest slack),
  filled first.
- **Row-by-row fallback.** For large puzzles where probing is ineffective,
  a second search commits whole rows top to bottom, keeping per-column
  DP state sets plus precomputed suffix feasibility and completion counts
  (log-space marginals). Placements are enumerated most-likely-first, and
  a forward check skips any placement that would leave the next row
  without a valid placement.
- **Deterministic.** No clock, no randomness. The search is budgeted by a
  work count (propagations + trial propagations), never by wall time, so
  two executions write byte-identical output. Instances are solved
  smallest-first and share one work budget. If the budget runs out on an
  instance, the partial grid is still written (unknown cells as `.`), so
  the instance stays answered in format instead of missing.

## Run locally

```sh
mkdir -p out
MAKEFUN_INPUT_DIR=path/to/practice/input MAKEFUN_OUTPUT_DIR=out node main.ts
```

`MAKEFUN_INPUT_DIR` defaults to `/input` and `MAKEFUN_OUTPUT_DIR` to
`/output`, as the grader runs it (`node /bot/main.ts`).

## Practice score

600,000 / 1,000,000 on the kit's practice set (official scorer):
i001–i006 solved (100,000 each); i007–i010 unsolved (0 each) — the 60–70
tier is nearly unconstrained per line (~10^6 placements per line) and
needs deeper search than fits the shared budget. The house baseline
(line-guess 1.0.0) scores 200,000 on the same set, so this entry beats it
by 400,000. See `REPORT.md` for the full verification numbers.

## Licence

MIT — see `LICENSE`.
