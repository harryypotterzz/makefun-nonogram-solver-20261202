// Nonogram solver: exact line propagation (forward/backward DP over a
// block state machine) + cell probing + depth-first search on single cells.
//
// One run answers 10 instances (i001..i010) in /input/<id>/puzzle.txt,
// writing /output/<id>/solution.txt ('#' filled, '.' empty, one line per
// row). Local run: MAKEFUN_INPUT_DIR=... MAKEFUN_OUTPUT_DIR=... node main.ts
//
// Deterministic by construction: no clock, no randomness. The search is
// budgeted by a work count (propagations + trial propagations), never by
// wall time, so two executions write byte-identical output.
//
// Algorithm:
//  * Line solver: for one line (clue + known cells) a DP over states
//    (completed blocks, run length in the current block) computes, for
//    every cell, whether it is filled in all consistent placements, empty
//    in all of them, or undecided. Cells forced either way are fixed.
//  * Propagation: a worklist re-solves only lines touched by a change,
//    until no line changes (fixpoint) or a line has no placement. A
//    propagation can be seeded with just the lines a change touched, so
//    trial propagations during probing and search are cheap.
//  * Probing: for each unknown cell, try both values with a trial
//    propagation; a value that contradicts forces the other value. A
//    trial that completes the grid solves the puzzle outright. Probing
//    repeats in passes until a pass forces nothing.
//  * Search: when propagation + probing stall, branch on a single cell
//    of the most constrained unknown line (smallest slack), filled first.
//  * Instances are solved smallest-first and share one work budget.
//  * If the budget runs out on an instance, the partial grid is still
//    written (unknown cells as '.'), so the instance stays answered in
//    format (0 points) instead of missing.
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// ---------------------------------------------------------------------------
// Line tables (depend only on the clue; cached across the whole run).
// State = (j, r): j blocks completed, r cells of block j already filled
// (r = 0 means "in a gap"). State id = off[j] + r, plus one final state
// (k, 0) meaning "all blocks done, in a gap".
// ---------------------------------------------------------------------------
const lineCache = new Map();

function lineInfo(clue) {
  const key = clue.join(',');
  let info = lineCache.get(key);
  if (info) return info;
  const k = clue.length;
  const off = new Int32Array(k + 1);
  for (let j = 0; j < k; j++) off[j + 1] = off[j] + clue[j] + 1;
  const S = off[k] + 1;
  const transE = new Int16Array(S).fill(-1); // state after an empty cell
  const transF = new Int16Array(S).fill(-1); // state after a filled cell
  for (let j = 0; j < k; j++) {
    for (let r = 0; r <= clue[j]; r++) {
      const s = off[j] + r;
      if (r === 0) transE[s] = off[j]; // stay in the gap
      else if (r === clue[j]) transE[s] = off[j + 1]; // block ends
      if (r === 0) transF[s] = off[j] + 1; // start block j
      else if (r < clue[j]) transF[s] = off[j] + r + 1; // extend block j
    }
  }
  transE[off[k]] = off[k]; // final state stays on empty
  const accept = [off[k]];
  if (k > 0) accept.push(off[k - 1] + clue[k - 1]); // last block ends at the edge
  info = { k, off, S, transE, transF, accept };
  lineCache.set(key, info);
  return info;
}

// ---------------------------------------------------------------------------
// Scratch buffers, reused (solveLine is never re-entered).
// ---------------------------------------------------------------------------
let scratchF = new Uint8Array(0);
let scratchB = new Uint8Array(0);
const OUT = { changes: new Int32Array(4096), values: new Int8Array(4096), n: 0 };

function ensureScratch(needStates, needCells) {
  const need = needCells * needStates;
  if (scratchF.length < need) {
    scratchF = new Uint8Array(need);
    scratchB = new Uint8Array(need);
  }
}

// Solve one line. known[i]: 1 filled, -1 empty, 0 unknown.
// Returns false on contradiction, else true with forced cells in OUT.
function solveLine(info, known, n) {
  const S = info.S;
  const { transE, transF, accept } = info;
  ensureScratch(S, n + 1);
  const F = scratchF;
  const B = scratchB;
  const size = (n + 1) * S;
  F.fill(0, 0, size);
  B.fill(0, 0, size);
  F[0] = 1; // state (0,0) before cell 0
  for (let i = 0; i < n; i++) {
    const base = i * S;
    const nbase = base + S;
    const kv = known[i];
    let any = false;
    for (let s = 0; s < S; s++) {
      if (!F[base + s]) continue;
      if (kv !== 1) {
        const t = transE[s];
        if (t >= 0) { F[nbase + t] = 1; any = true; }
      }
      if (kv !== -1) {
        const t = transF[s];
        if (t >= 0) { F[nbase + t] = 1; any = true; }
      }
    }
    if (!any) return false;
  }
  for (const a of accept) B[n * S + a] = 1;
  for (let i = n - 1; i >= 0; i--) {
    const base = i * S;
    const nbase = base + S;
    const kv = known[i];
    for (let s = 0; s < S; s++) {
      let ok = false;
      if (kv !== 1) {
        const t = transE[s];
        if (t >= 0 && B[nbase + t]) ok = true;
      }
      if (!ok && kv !== -1) {
        const t = transF[s];
        if (t >= 0 && B[nbase + t]) ok = true;
      }
      B[base + s] = ok ? 1 : 0;
    }
  }
  let acc = false;
  for (const a of accept) if (F[n * S + a]) { acc = true; break; }
  if (!acc) return false;
  let nch = 0;
  for (let i = 0; i < n; i++) {
    if (known[i] !== 0) continue;
    const base = i * S;
    const nbase = base + S;
    let pe = false;
    let pf = false;
    for (let s = 0; s < S; s++) {
      if (!F[base + s]) continue;
      if (!pe) {
        const t = transE[s];
        if (t >= 0 && B[nbase + t]) pe = true;
      }
      if (!pf) {
        const t = transF[s];
        if (t >= 0 && B[nbase + t]) pf = true;
      }
      if (pe && pf) break;
    }
    if (!pe && !pf) return false;
    if (pe !== pf) {
      OUT.changes[nch] = i;
      OUT.values[nch] = pe ? -1 : 1;
      nch++;
    }
  }
  OUT.n = nch;
  return true;
}

// ---------------------------------------------------------------------------
// Row-by-row DFS: commit whole rows top to bottom. For each column we keep
// the set of DP states reachable after the fixed rows, plus precomputed
// suffix feasibility (canComplete) and completion counts (backCount), so
// each row's cells get exact allowed values and filled-marginals, and row
// placements are enumerated in most-likely-first order. Any placement
// consistent with the allowed mask keeps every column completable, so the
// search is complete (modulo the work budget) and finds a solution even
// when single lines are wildly ambiguous.
// ---------------------------------------------------------------------------

function precomputeColumns(P) {
  const { W, H, colInfos } = P;
  const off = new Int32Array(W + 1);
  for (let x = 0; x < W; x++) off[x + 1] = off[x] + colInfos[x].S;
  const can = [];
  const back = [];
  for (let x = 0; x < W; x++) {
    const info = colInfos[x];
    const S = info.S;
    const { transE, transF, accept } = info;
    const cc = new Uint8Array((H + 1) * S);
    // Log of the number of completions of rows r..H-1 from each state.
    // (Plain counts overflow: they grow exponentially in the rows left,
    // so a fixed cap would destroy the marginal ratios.)
    const bc = new Float64Array((H + 1) * S).fill(-Infinity);
    for (const a of accept) {
      cc[H * S + a] = 1;
      bc[H * S + a] = 0;
    }
    for (let r = H - 1; r >= 0; r--) {
      const base = r * S;
      const nbase = base + S;
      for (let s = 0; s < S; s++) {
        let ok = 0;
        let m = -Infinity;
        let sum = 0;
        const te = transE[s];
        if (te >= 0) {
          if (cc[nbase + te]) ok = 1;
          const v = bc[nbase + te];
          if (v > -Infinity) {
            if (v > m) { sum = sum * Math.exp(m - v) + 1; m = v; }
            else sum += Math.exp(v - m);
          }
        }
        const tf = transF[s];
        if (tf >= 0) {
          if (cc[nbase + tf]) ok = 1;
          const v = bc[nbase + tf];
          if (v > -Infinity) {
            if (v > m) { sum = sum * Math.exp(m - v) + 1; m = v; }
            else sum += Math.exp(v - m);
          }
        }
        cc[base + s] = ok;
        bc[base + s] = m === -Infinity ? -Infinity : m + Math.log(sum);
      }
    }
    can.push(cc);
    back.push(bc);
  }
  P.colOff = off;
  P.colTotalS = off[W];
  P.colCan = can;
  P.colBack = back;
}

// Does a placement of this line exist consistent with the per-cell allowed
// mask (bit 1 = filled allowed, bit 2 = empty allowed)? Forward DP only:
// reaching an accepting state means a valid placement exists.
function rowHasPlacement(info, allowed, n) {
  const S = info.S;
  const { transE, transF, accept } = info;
  let cur = new Uint8Array(S);
  let nxt = new Uint8Array(S);
  cur[0] = 1;
  for (let i = 0; i < n; i++) {
    nxt.fill(0);
    const a = allowed[i];
    let any = false;
    for (let s = 0; s < S; s++) {
      if (!cur[s]) continue;
      if (a & 2) {
        const t = transE[s];
        if (t >= 0) { nxt[t] = 1; any = true; }
      }
      if (a & 1) {
        const t = transF[s];
        if (t >= 0) { nxt[t] = 1; any = true; }
      }
    }
    if (!any) return false;
    const tmp = cur;
    cur = nxt;
    nxt = tmp;
  }
  for (const a of accept) if (cur[a]) return true;
  return false;
}

// Allowed values for row y given the column state sets (fills `allowed`).
// Returns false if some column cannot be completed at all.
function computeAllowedMask(y, colStates, P, allowed) {
  const { W, colInfos, colOff, colCan } = P;
  for (let x = 0; x < W; x++) {
    const info = colInfos[x];
    const S = info.S;
    const { transE, transF } = info;
    const base = colOff[x];
    const canY = colCan[x].subarray(y * S, (y + 1) * S);
    const canY1 = colCan[x].subarray((y + 1) * S, (y + 2) * S);
    let a = 0;
    for (let s = 0; s < S; s++) {
      if (!colStates[base + s] || !canY[s]) continue;
      const tf = transF[s];
      if (tf >= 0 && canY1[tf]) a |= 1;
      const te = transE[s];
      if (te >= 0 && canY1[te]) a |= 2;
      if (a === 3) break;
    }
    if (a === 0) return false;
    allowed[x] = a;
  }
  return true;
}

// Enumerate a row's placements consistent with the per-cell allowed mask
// (bit 1 = filled allowed, bit 2 = empty allowed), most-likely first by the
// per-cell filled marginal. Yields Int8Array placements (1 filled, -1 empty).
function* enumerateRowPlacements(info, allowed, marginal, n) {
  const S = info.S;
  const { transE, transF, accept } = info;
  const F = new Uint8Array((n + 1) * S);
  const B = new Uint8Array((n + 1) * S);
  F[0] = 1;
  for (let i = 0; i < n; i++) {
    const base = i * S;
    const nbase = base + S;
    const a = allowed[i];
    let any = false;
    for (let s = 0; s < S; s++) {
      if (!F[base + s]) continue;
      if (a & 2) {
        const t = transE[s];
        if (t >= 0) { F[nbase + t] = 1; any = true; }
      }
      if (a & 1) {
        const t = transF[s];
        if (t >= 0) { F[nbase + t] = 1; any = true; }
      }
    }
    if (!any) return;
  }
  for (const a of accept) B[n * S + a] = 1;
  for (let i = n - 1; i >= 0; i--) {
    const base = i * S;
    const nbase = base + S;
    const a = allowed[i];
    for (let s = 0; s < S; s++) {
      let ok = false;
      if (a & 2) {
        const t = transE[s];
        if (t >= 0 && B[nbase + t]) ok = true;
      }
      if (!ok && (a & 1)) {
        const t = transF[s];
        if (t >= 0 && B[nbase + t]) ok = true;
      }
      B[base + s] = ok ? 1 : 0;
    }
  }
  let acc = false;
  for (const a of accept) if (F[n * S + a]) { acc = true; break; }
  if (!acc) return;
  const line = new Int8Array(n);
  function* walk(i, s) {
    if (i === n) {
      yield line.slice();
      return;
    }
    const a = allowed[i];
    const order = marginal[i] >= 0.5 ? [1, 2] : [2, 1];
    for (const v of order) {
      if (!(a & v)) continue;
      const t = v === 1 ? transF[s] : transE[s];
      if (t >= 0 && B[(i + 1) * S + t]) {
        line[i] = v === 1 ? 1 : -1;
        yield* walk(i + 1, t);
      }
    }
  }
  yield* walk(0, 0);
}

function rowByRow(P) {
  const { W, H, rowInfos, colInfos, colOff, colTotalS, colCan, colBack } = P;
  const grid = new Int8Array(W * H);
  const triedLimit = Number(process.env.NONO_TRIED_LIMIT ?? 2000);
  // Initial column state sets: only the start state (0,0) is reachable.
  const init = new Uint8Array(colTotalS);
  for (let x = 0; x < W; x++) init[colOff[x]] = 1;

  // All per-row-step working arrays are allocated fresh inside rr() so a
  // deeper recursion level can never overwrite the frame that is still
  // enumerating placements (the generator reads them lazily).
  const rr = (y, colStates) => {
    if (++budget.work > budget.effLimit) throw new BudgetOut();
    if (y === H) return grid;
    const allowed = new Uint8Array(W);
    const marginal = new Float64Array(W);
    const viable = new Uint8Array(colTotalS);
    const allowedNext = new Uint8Array(W); // scratch for forward checking
    for (let x = 0; x < W; x++) {
      const info = colInfos[x];
      const S = info.S;
      const { transE, transF } = info;
      const base = colOff[x];
      const canY = colCan[x].subarray(y * S, (y + 1) * S);
      const canY1 = colCan[x].subarray((y + 1) * S, (y + 2) * S);
      const backY = colBack[x].subarray(y * S, (y + 1) * S);
      const backY1 = colBack[x].subarray((y + 1) * S, (y + 2) * S);
      let maxT = -Infinity;
      let sumT = 0;
      let maxF = -Infinity;
      let sumF = 0;
      let a = 0;
      for (let s = 0; s < S; s++) {
        if (!colStates[base + s] || !canY[s]) continue;
        viable[base + s] = 1;
        const lt = backY[s];
        if (lt > -Infinity) {
          if (lt > maxT) { sumT = sumT * Math.exp(maxT - lt) + 1; maxT = lt; }
          else sumT += Math.exp(lt - maxT);
        }
        const tf = transF[s];
        if (tf >= 0 && canY1[tf]) {
          a |= 1;
          const lf = backY1[tf];
          if (lf > -Infinity) {
            if (lf > maxF) { sumF = sumF * Math.exp(maxF - lf) + 1; maxF = lf; }
            else sumF += Math.exp(lf - maxF);
          }
        }
        const te = transE[s];
        if (te >= 0 && canY1[te]) a |= 2;
      }
      if (a === 0) return null; // this column cannot be completed
      const totalLog = maxT === -Infinity ? -Infinity : maxT + Math.log(sumT);
      const filledLog = maxF === -Infinity ? -Infinity : maxF + Math.log(sumF);
      allowed[x] = a;
      marginal[x] = totalLog === -Infinity ? 0.5 : Math.exp(filledLog - totalLog);
    }
    // Enumerate this row's placements in marginal order.
    let tried = 0;
    let anyPlacement = false;
    for (const pl of enumerateRowPlacements(rowInfos[y], allowed, marginal, W)) {
      anyPlacement = true;
      if (++budget.work > budget.effLimit) throw new BudgetOut();
      if (++tried > triedLimit) break; // give up on this row, backtrack
      const next = new Uint8Array(colTotalS);
      for (let x = 0; x < W; x++) {
        const info = colInfos[x];
        const S = info.S;
        const base = colOff[x];
        const canY1 = colCan[x].subarray((y + 1) * S, (y + 2) * S);
        const v = pl[x];
        const trans = v === 1 ? info.transF : info.transE;
        for (let s = 0; s < S; s++) {
          if (!viable[base + s]) continue;
          const t = trans[s];
          if (t >= 0 && canY1[t]) next[base + t] = 1;
        }
      }
      const base = y * W;
      for (let x = 0; x < W; x++) grid[base + x] = pl[x];
      // Forward check: the next row must still have a valid placement
      // given the columns this placement leaves behind. Skip placements
      // that already make the next row impossible.
      if (y + 1 < H) {
        if (!computeAllowedMask(y + 1, next, P, allowedNext)) continue;
        if (!rowHasPlacement(rowInfos[y + 1], allowedNext, W)) continue;
      }
      const res = rr(y + 1, next);
      if (res) return res;
    }
    return null;
  };

  return rr(0, init);
}

// ---------------------------------------------------------------------------
// Puzzle + propagation + probing + search
// ---------------------------------------------------------------------------
function parsePuzzle(text) {
  const lines = text.trim().split('\n');
  const [W, H] = lines[0].trim().split(/\s+/).map(Number);
  const clue = (l) => {
    const t = (l ?? '').trim();
    return t === '' || t === '0' ? [] : t.split(/\s+/).map(Number);
  };
  const rows = [];
  const cols = [];
  for (let y = 0; y < H; y++) rows.push(clue(lines[1 + y]));
  for (let x = 0; x < W; x++) cols.push(clue(lines[1 + H + x]));
  const slack = (c, n) => {
    let s = n - (c.length - 1);
    for (const b of c) s -= b;
    return s;
  };
  return {
    W, H,
    rowInfos: rows.map(lineInfo),
    colInfos: cols.map(lineInfo),
    rowSlack: rows.map((c) => slack(c, W)),
    colSlack: cols.map((c) => slack(c, H)),
    colBuf: new Int8Array(H),
    queue: new Int32Array(W * H + W + H + 16),
    inQ: new Uint8Array(W + H),
  };
}

// Propagate to a fixpoint. seeds: null = all lines, else an array of line
// codes (row y -> y, column x -> H + x). Callers must only seed lines that
// can carry new information: every other line must already be at fixpoint
// for the grid as it stands apart from the seeded lines' cells.
// Returns 0 = contradiction, 1 = stalled with unknowns left, 2 = solved.
function propagate(g, P, seeds) {
  const { W, H, rowInfos, colInfos, colBuf, queue, inQ } = P;
  inQ.fill(0);
  let head = 0;
  let tail = 0;
  const enqueue = (code) => {
    if (!inQ[code]) { queue[tail++] = code; inQ[code] = 1; }
  };
  if (seeds === null) {
    for (let y = 0; y < H; y++) enqueue(y);
    for (let x = 0; x < W; x++) enqueue(H + x);
  } else {
    for (let i = 0; i < seeds.length; i++) enqueue(seeds[i]);
  }
  while (head < tail) {
    const code = queue[head++];
    inQ[code] = 0;
    if (code < H) {
      const y = code;
      const row = g.subarray(y * W, y * W + W);
      if (!solveLine(rowInfos[y], row, W)) return 0;
      for (let c = 0; c < OUT.n; c++) {
        const x = OUT.changes[c];
        row[x] = OUT.values[c];
        enqueue(H + x);
      }
    } else {
      const x = code - H;
      for (let y = 0; y < H; y++) colBuf[y] = g[y * W + x];
      if (!solveLine(colInfos[x], colBuf, H)) return 0;
      for (let c = 0; c < OUT.n; c++) {
        const y = OUT.changes[c];
        g[y * W + x] = OUT.values[c];
        enqueue(y);
      }
    }
  }
  for (let i = 0; i < W * H; i++) if (g[i] === 0) return 1;
  return 2;
}

const budget = { work: 0, workLimit: 0, effLimit: 0, out: false };

class BudgetOut extends Error {}

function countUnknown(g) {
  let n = 0;
  for (let i = 0; i < g.length; i++) if (g[i] === 0) n++;
  return n;
}

// Cell probing: for each unknown cell, try both values with a trial
// propagation; a value that contradicts forces the other value; a trial
// that completes the grid solves the puzzle. Repeats passes until a pass
// forces nothing. Mutates g. Returns 0 = contradiction, 1 = stalled,
// 2 = solved (g holds the solution).
function probe(g, P) {
  const { W, H } = P;
  for (;;) {
    let forcedAny = false;
    for (let idx = 0; idx < g.length; idx++) {
      if (g[idx] !== 0) continue;
      if (++budget.work > budget.effLimit) throw new BudgetOut();
      const y = (idx / W) | 0;
      const x = idx - y * W;
      let badFilled = false;
      let badEmpty = false;
      let solved = null;
      for (let v = 1; v >= -1; v -= 2) {
        const g2 = g.slice();
        g2[idx] = v;
        if (++budget.work > budget.effLimit) throw new BudgetOut();
        const r = propagate(g2, P, [y, H + x]);
        if (r === 0) {
          if (v === 1) badFilled = true; else badEmpty = true;
        } else if (r === 2) {
          solved = g2;
          break;
        }
      }
      if (solved) {
        g.set(solved);
        return 2;
      }
      if (badFilled && badEmpty) return 0;
      if (badFilled || badEmpty) {
        g[idx] = badFilled ? -1 : 1;
        forcedAny = true;
        if (++budget.work > budget.effLimit) throw new BudgetOut();
        const r = propagate(g, P, [y, H + x]);
        if (r === 0) return 0;
        if (r === 2) return 2;
      }
    }
    if (!forcedAny) return 1;
    if (++budget.work > budget.effLimit) throw new BudgetOut();
    const r = propagate(g, P, null);
    if (r === 0) return 0;
    if (r === 2) return 2;
  }
}

// Pick the unknown cell to branch on: first unknown cell of the unknown
// line (row or column) with the smallest slack. Returns the cell index.
function pickBranchCell(g, P) {
  const { W, H, rowSlack, colSlack } = P;
  let bestSlack = Infinity;
  let bestIsRow = true;
  let bestIdx = -1;
  for (let y = 0; y < H; y++) {
    if (rowSlack[y] >= bestSlack) continue;
    const base = y * W;
    for (let x = 0; x < W; x++) {
      if (g[base + x] === 0) {
        bestSlack = rowSlack[y];
        bestIsRow = true;
        bestIdx = y;
        break;
      }
    }
  }
  for (let x = 0; x < W; x++) {
    if (colSlack[x] >= bestSlack) continue;
    for (let y = 0; y < H; y++) {
      if (g[y * W + x] === 0) {
        bestSlack = colSlack[x];
        bestIsRow = false;
        bestIdx = x;
        break;
      }
    }
  }
  if (bestIdx < 0) return -1;
  if (bestIsRow) {
    const base = bestIdx * W;
    for (let x = 0; x < W; x++) if (g[base + x] === 0) return base + x;
  } else {
    for (let y = 0; y < H; y++) if (g[y * W + bestIdx] === 0) return y * W + bestIdx;
  }
  return -1;
}

function dfs(g, P, seeds, depth) {
  if (++budget.work > budget.effLimit) throw new BudgetOut();
  const r = propagate(g, P, seeds);
  if (r === 0) return null;
  if (r === 2) return g;
  // Probe while it keeps forcing cells (bounded by the work budget).
  const pr = probe(g, P);
  if (pr === 0) return null;
  if (pr === 2) return g;
  const cell = pickBranchCell(g, P);
  if (cell < 0) return null;
  const y = (cell / P.W) | 0;
  const x = cell - y * P.W;
  for (const v of [1, -1]) {
    const g2 = g.slice();
    g2[cell] = v;
    const res = dfs(g2, P, [y, P.H + x], depth + 1);
    if (res) return res;
  }
  return null;
}

function solveInstance(puzzle) {
  const P = parsePuzzle(puzzle);
  const g = new Int8Array(P.W * P.H); // 0 = unknown
  // Phase 1: line propagation (cheap). If it solves the puzzle, done.
  let r = propagate(g, P, null);
  if (r === 2) return g;
  if (r === 0) return g; // cannot happen for a solvable puzzle
  const area = P.W * P.H;
  const mode = process.env.NONO_MODE; // 'rbr' forces row-by-row (testing)
  // Phase 2 (small/medium puzzles): probing + single-cell DFS, capped so
  // the row-by-row fallback still has budget when probing is ineffective.
  if (mode !== 'rbr' && area <= 2500) {
    budget.effLimit = Math.min(budget.workLimit, budget.work + 150000);
    try {
      const solved = dfs(g, P, null, 0);
      if (solved) return solved;
    } catch (e) {
      if (!(e instanceof BudgetOut)) throw e;
      if (budget.work >= budget.workLimit) {
        budget.out = true;
        return g;
      }
      // Phase cap hit: fall through to row-by-row.
    }
    budget.effLimit = budget.workLimit;
  }
  // Phase 3: row-by-row DFS.
  if (budget.work >= budget.workLimit) return g;
  budget.effLimit = budget.workLimit;
  precomputeColumns(P);
  try {
    const rbr = rowByRow(P);
    if (rbr) return rbr;
  } catch (e) {
    if (!(e instanceof BudgetOut)) throw e;
    budget.out = true;
  }
  return g;
}

function gridText(g, W, H) {
  const out = [];
  for (let y = 0; y < H; y++) {
    let row = '';
    const base = y * W;
    for (let x = 0; x < W; x++) row += g[base + x] === 1 ? '#' : '.';
    out.push(row);
  }
  return out.join('\n') + '\n';
}

// ---------------------------------------------------------------------------
// Main: read all instances, solve smallest-first, write every answer.
// ---------------------------------------------------------------------------
const I = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const O = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

const ids = readdirSync(I).sort();
const jobs = ids.map((id) => {
  const text = readFileSync(join(I, id, 'puzzle.txt'), 'utf8');
  const [W, H] = text.trim().split('\n')[0].trim().split(/\s+/).map(Number);
  return { id, text, area: W * H };
});
jobs.sort((a, b) => a.area - b.area || (a.id < b.id ? -1 : 1));

// One shared work budget across the set (work units, never wall time).
budget.workLimit = 3000000;
budget.effLimit = budget.workLimit;

for (const job of jobs) {
  const solved = solveInstance(job.text);
  const [W, H] = job.text.trim().split('\n')[0].trim().split(/\s+/).map(Number);
  mkdirSync(join(O, job.id), { recursive: true });
  writeFileSync(join(O, job.id, 'solution.txt'), gridText(solved, W, H));
}
