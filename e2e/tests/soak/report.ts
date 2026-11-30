/** The soak's HTML report - PURE (string in, string out; type-only imports), so the node test
 * renders it too. One self-contained file: inline CSS, inline SVG charts, a few lines of inline
 * script for the hover read-out; no fonts, scripts or styles from anywhere else, so it opens from
 * disk years later. Light and dark (prefers-color-scheme). */
import type { Check, SoakRow, SoakRun, Verdict } from './evaluate.ts';

const esc = (s: unknown) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
const fmt = (v: number | null | undefined, d = 1) => (v === null || v === undefined || !Number.isFinite(v) ? '–' : (Math.round(v * 10 ** d) / 10 ** d).toLocaleString('en-GB'));

const STATUS_LABEL: Record<Check['status'], string> = { pass: 'Pass', fail: 'Fail', warn: 'Warning', skip: 'Not judged' };
const STATUS_ICON: Record<Check['status'], string> = { pass: '✓', fail: '✕', warn: '!', skip: '–' };

interface ChartSpec {
  id: string;
  title: string;
  unit: string;
  pick: (r: SoakRow) => number | null;
  /** A horizontal budget / limit line. */
  limit?: number | null;
  limitLabel?: string;
  /** Second, fainter series (e.g. the whole-window p95 under the probe p95). */
  pick2?: (r: SoakRow) => number | null;
  label2?: string;
  label1?: string;
  integer?: boolean;
}

function niceMax(v: number): number {
  if (v <= 0) return 1;
  const p = 10 ** Math.floor(Math.log10(v));
  for (const m of [1, 1.2, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10]) if (m * p >= v) return m * p;
  return 10 * p;
}

function chart(run: SoakRun, spec: ChartSpec): string {
  const W = 560;
  const H = 200;
  const L = 48;
  const R = 12;
  const T = 14;
  const B = 28;
  const rows = run.rows;
  const pts = rows.map((r) => [r.tMin, spec.pick(r)] as const).filter((p): p is readonly [number, number] => p[1] !== null && Number.isFinite(p[1]));
  const pts2 = spec.pick2 ? rows.map((r) => [r.tMin, spec.pick2!(r)] as const).filter((p): p is readonly [number, number] => p[1] !== null && Number.isFinite(p[1])) : [];
  const head = `<figure class="chart" data-chart="${esc(spec.id)}"><figcaption><span class="ct">${esc(spec.title)}</span><span class="cu">${esc(spec.unit)}</span></figcaption>`;
  if (!pts.length) return `${head}<div class="empty">Not reported on this surface</div></figure>`;
  const tMax = Math.max(run.minutes, rows[rows.length - 1]?.tMin ?? 1, 0.5);
  // Four equal steps of a "nice" size, so every tick label is a round number.
  const step = niceMax((Math.max(...pts.map((p) => p[1]), ...pts2.map((p) => p[1]), spec.limit && spec.limit < Math.max(...pts.map((p) => p[1])) * 3 ? spec.limit : 0) * 1.05) / 4);
  const yMax = step * 4;
  const x = (t: number) => L + (t / tMax) * (W - L - R);
  const y = (v: number) => T + (1 - v / yMax) * (H - T - B);
  const line = (p: ReadonlyArray<readonly [number, number]>) => p.map(([t, v], i) => `${i ? 'L' : 'M'}${x(t).toFixed(1)} ${y(v).toFixed(1)}`).join('');
  const ticksY = [0, 0.25, 0.5, 0.75, 1].map((f) => f * yMax);
  const stepX = tMax <= 3 ? 0.5 : tMax <= 15 ? 2 : tMax <= 30 ? 5 : 10;
  const ticksX: number[] = [];
  for (let t = 0; t <= tMax + 1e-9; t += stepX) ticksX.push(Math.round(t * 10) / 10);
  const warm = run.warmupMinutes > 0 ? `<rect class="warm" x="${x(0)}" y="${T}" width="${(x(Math.min(run.warmupMinutes, tMax)) - x(0)).toFixed(1)}" height="${H - T - B}"><title>Warm-up (not judged)</title></rect><text class="warmt" x="${x(0) + 4}" y="${H - B - 5}">warm-up</text>` : '';
  const losses = run.contextChecks.map((c) => `<line class="evt${c.recovered && c.pixelOk ? '' : ' bad'}" x1="${x(c.tMin)}" x2="${x(c.tMin)}" y1="${T}" y2="${H - B}"><title>Context loss at ${fmt(c.tMin)} min - ${esc(c.detail)}</title></line>`).join('');
  const limit =
    spec.limit !== null && spec.limit !== undefined && spec.limit <= yMax
      ? `<line class="limit" x1="${L}" x2="${W - R}" y1="${y(spec.limit)}" y2="${y(spec.limit)}"/><text class="limitt" x="${W - R - 4}" y="${y(spec.limit) - 4}" text-anchor="end">${esc(spec.limitLabel ?? 'budget')} ${fmt(spec.limit)}</text>`
      : spec.limit
        ? `<text class="limitt" x="${W - R - 4}" y="${H - B - 5}" text-anchor="end">${esc(spec.limitLabel ?? 'budget')} ${fmt(spec.limit)} (off scale)</text>`
        : '';
  const data = JSON.stringify(rows.map((r) => [r.tMin, spec.pick(r), spec.pick2 ? spec.pick2(r) : null]));
  const legend = spec.pick2 ? `<div class="legend"><span><i class="sw s1"></i>${esc(spec.label1 ?? spec.title)}</span><span><i class="sw s2"></i>${esc(spec.label2 ?? '')}</span></div>` : '';
  return `${head}${legend}<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(spec.title)} over time" data-l="${L}" data-r="${R}" data-tmax="${tMax}" data-unit="${esc(spec.unit)}" data-int="${spec.integer ? 1 : 0}" data-series='${esc(data)}'>
${warm}
${ticksY.map((v) => `<line class="grid" x1="${L}" x2="${W - R}" y1="${y(v)}" y2="${y(v)}"/><text class="ax" x="${L - 6}" y="${y(v) + 3.5}" text-anchor="end">${fmt(v, v < 10 ? 1 : 0)}</text>`).join('')}
${ticksX.map((t) => `<text class="ax" x="${x(t)}" y="${H - B + 16}" text-anchor="middle">${fmt(t, t % 1 ? 1 : 0)}</text>`).join('')}
<text class="ax" x="${W - R}" y="${H - 2}" text-anchor="end">minutes</text>
${losses}${limit}
${pts2.length ? `<path class="s2" d="${line(pts2)}"/>` : ''}
<path class="s1" d="${line(pts)}"/>
${pts.length <= 40 ? pts.map(([t, v]) => `<circle class="dot" cx="${x(t).toFixed(1)}" cy="${y(v).toFixed(1)}" r="2.5"/>`).join('') : ''}
<line class="cross" x1="0" x2="0" y1="${T}" y2="${H - B}" visibility="hidden"/>
<rect class="hit" x="${L}" y="${T}" width="${W - L - R}" height="${H - T - B}"/>
</svg><div class="tip" hidden></div></figure>`;
}

const mb = (v: number | null) => v;

export function renderReport(run: SoakRun, verdict: Verdict): string {
  const last = run.rows[run.rows.length - 1];
  const charts: ChartSpec[] = [
    { id: 'heap', title: 'JS heap', unit: 'MB', pick: (r) => r.heapMb, limit: verdict.stats.heapBaselineMb !== null ? verdict.stats.heapBaselineMb + Math.max(verdict.stats.heapBaselineMb * 0.1, 50) : null, limitLabel: 'end limit' },
    { id: 'gpu', title: 'GPU cache', unit: 'MB', pick: (r) => mb(r.gpuMb), limit: last?.gpuBudgetMb ?? null, limitLabel: 'budget' },
    { id: 'tiles', title: 'CPU tile cache', unit: 'MB', pick: (r) => r.tileCacheMb },
    { id: 'undo', title: 'Undo in RAM', unit: 'MB', pick: (r) => r.undoRamMb, limit: last?.undoRamCapMb ?? null, limitLabel: 'cap' },
    { id: 'frames', title: 'Frame interval p95', unit: 'ms', pick: (r) => r.probeP95, label1: 'probe pan', pick2: (r) => r.frameP95, label2: 'whole 30 s window' },
    { id: 'work', title: 'Scene CPU work per frame, p95', unit: 'ms', pick: (r) => r.workP95 },
    { id: 'dom', title: 'DOM nodes', unit: 'nodes', pick: (r) => r.domNodes, integer: true },
    { id: 'governor', title: 'Memory Governor step', unit: '0-4', pick: (r) => r.governorStep, integer: true },
  ];
  const ok = verdict.verdict === 'PASS';
  const renderer = String(run.env.renderer ?? '');
  const statusCell = (s: Check['status']) => `<span class="st st-${s}"><b aria-hidden="true">${STATUS_ICON[s]}</b>${STATUS_LABEL[s]}</span>`;
  const cols: Array<[string, (r: SoakRow) => string]> = [
    ['#', (r) => String(r.i)],
    ['min', (r) => fmt(r.tMin, 1)],
    ['phase', (r) => r.phase],
    ['block', (r) => `${r.block} ${r.blockRun}`],
    ['heap MB', (r) => fmt(r.heapMb)],
    ['GPU MB', (r) => fmt(r.gpuMb)],
    ['tiles', (r) => fmt(r.tiles, 0)],
    ['tile MB', (r) => fmt(r.tileCacheMb)],
    ['undo RAM MB', (r) => fmt(r.undoRamMb)],
    ['undo disk MB', (r) => fmt(r.undoDiskMb)],
    ['gov', (r) => (r.governorStep === null ? '–' : `${r.governorStep} (max ${r.governorMaxStep})`)],
    ['lost / rebuilt', (r) => (r.contextLosses === null ? '–' : `${r.contextLosses} / ${r.rebuilds}`)],
    ['probe p95', (r) => fmt(r.probeP95, 2)],
    ['p50', (r) => fmt(r.frameP50, 2)],
    ['p95', (r) => fmt(r.frameP95, 2)],
    ['fps', (r) => fmt(r.fps, 0)],
    ['work p95', (r) => fmt(r.workP95, 2)],
    ['DOM', (r) => fmt(r.domNodes, 0)],
    ['console', (r) => String(r.consoleErrors)],
    ['actions', (r) => String(r.actions)],
  ];

  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Soak ${esc(run.kind)} ${esc(verdict.verdict)}</title>
<style>
:root{color-scheme:light;--bg:#f6f5f2;--card:#ffffff;--ink:#191919;--ink2:#5f5f5f;--line:#e4e2dc;--grid:#ecebe6;--s1:#257de0;--s2:#a9a9a9;--warm:#f1efe9;--limit:#b4572e;--evt:#6a4ce2;
--good:#1a7f37;--goodbg:#e6f4ea;--bad:#c62828;--badbg:#fdecea;--warn:#8a5a00;--warnbg:#fff4d6;--skip:#5f5f5f;--skipbg:#efefef}
@media (prefers-color-scheme:dark){:root{color-scheme:dark;--bg:#121314;--card:#1b1c1e;--ink:#efefef;--ink2:#a3a3a3;--line:#2e3033;--grid:#26282b;--s1:#338ced;--s2:#6b6b6b;--warm:#202124;--limit:#e0875c;--evt:#9887ef;
--good:#4cc46a;--goodbg:#15301c;--bad:#ff6b6b;--badbg:#3a1717;--warn:#f0b43c;--warnbg:#33290f;--skip:#a3a3a3;--skipbg:#26282b}}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--ink);font:14px/1.45 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif}
main{max-width:1240px;margin:0 auto;padding:24px 16px 48px}
header{display:flex;flex-wrap:wrap;gap:16px;align-items:center;justify-content:space-between;margin-bottom:20px}
h1{font-size:22px;margin:0 0 4px;font-weight:650}h2{font-size:16px;margin:28px 0 10px;font-weight:650}
.sub{color:var(--ink2);font-size:13px}.badge{display:inline-flex;align-items:center;gap:10px;font-weight:700;font-size:20px;padding:10px 18px;border-radius:10px}
.badge.ok{color:var(--good);background:var(--goodbg)}.badge.no{color:var(--bad);background:var(--badbg)}
.facts{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:10px;margin:0 0 8px}
.fact{background:var(--card);border:1px solid var(--line);border-radius:10px;padding:10px 12px}.fact .k{color:var(--ink2);font-size:12px}.fact .v{font-size:18px;font-weight:600;font-variant-numeric:tabular-nums}
.card{background:var(--card);border:1px solid var(--line);border-radius:12px;overflow:hidden}
table{border-collapse:collapse;width:100%;font-variant-numeric:tabular-nums}th,td{text-align:left;padding:7px 10px;border-bottom:1px solid var(--line);vertical-align:top}
th{font-weight:600;color:var(--ink2);font-size:12px;background:var(--card);position:sticky;top:0}tr:last-child td{border-bottom:0}
td.d{color:var(--ink2);font-size:12px;max-width:520px}
.st{display:inline-flex;gap:6px;align-items:center;font-weight:600;font-size:12px;padding:2px 8px;border-radius:999px;white-space:nowrap}
.st-pass{color:var(--good);background:var(--goodbg)}.st-fail{color:var(--bad);background:var(--badbg)}.st-warn{color:var(--warn);background:var(--warnbg)}.st-skip{color:var(--skip);background:var(--skipbg)}
.charts{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,520px),1fr));gap:14px}
.chart{margin:0;background:var(--card);border:1px solid var(--line);border-radius:12px;padding:12px 12px 6px;position:relative}
figcaption{display:flex;gap:8px;align-items:baseline;margin-bottom:4px}.ct{font-weight:600}.cu{color:var(--ink2);font-size:12px}
.legend{display:flex;gap:14px;font-size:12px;color:var(--ink2);margin-bottom:2px}.sw{display:inline-block;width:14px;height:2px;vertical-align:middle;margin-right:5px}.sw.s1{background:var(--s1)}.sw.s2{background:var(--s2)}
svg{width:100%;height:auto;display:block;overflow:visible}
.grid{stroke:var(--grid);stroke-width:1}.ax{fill:var(--ink2);font-size:10.5px}.warm{fill:var(--warm)}.warmt{fill:var(--ink2);font-size:10px}
.s1{fill:none;stroke:var(--s1);stroke-width:2;stroke-linejoin:round;stroke-linecap:round}.s2{fill:none;stroke:var(--s2);stroke-width:1.5;stroke-dasharray:3 3}
.dot{fill:var(--s1);stroke:var(--card);stroke-width:2}.limit{stroke:var(--limit);stroke-width:1.5;stroke-dasharray:6 4}.limitt{fill:var(--limit);font-size:10.5px}
.evt{stroke:var(--evt);stroke-width:1;stroke-dasharray:2 3;opacity:.8}.evt.bad{stroke:var(--bad);stroke-dasharray:none;stroke-width:2}
.cross{stroke:var(--ink2);stroke-width:1}.hit{fill:transparent;cursor:crosshair}.empty{color:var(--ink2);padding:40px 0;text-align:center}
.tip{position:absolute;pointer-events:none;background:var(--ink);color:var(--bg);font-size:12px;padding:5px 8px;border-radius:6px;white-space:nowrap;font-variant-numeric:tabular-nums;transform:translate(-50%,-100%)}
.scroll{overflow:auto;max-height:560px}.scroll td,.scroll th{white-space:nowrap;padding:5px 9px;font-size:12px}
tr.warmup td{color:var(--ink2)}details summary{cursor:pointer;color:var(--ink2);margin:8px 0}
.note{color:var(--ink2);font-size:12px;margin-top:6px}code{font-size:12px}
</style></head><body><main>
<header><div><h1>Soak: ${esc(run.kind === 'editor' ? 'editor (atlas / battlemap)' : 'play map')}</h1>
<div class="sub">${esc(run.name)} · ${esc(run.project)} · started ${esc(run.startedAt.replace('T', ' ').slice(0, 19))} · ${fmt(run.minutes, 1)} min, warm-up ${fmt(run.warmupMinutes, 1)} min, a sample every ${run.sampleSeconds} s${renderer ? ` · ${esc(renderer)}` : ''}</div></div>
<div class="badge ${ok ? 'ok' : 'no'}" role="status"><span aria-hidden="true">${ok ? '✓' : '✕'}</span>${ok ? 'PASS' : 'FAIL'}</div></header>
<section class="facts">
<div class="fact"><div class="k">Heap baseline → end</div><div class="v">${fmt(verdict.stats.heapBaselineMb)} → ${fmt(verdict.stats.heapEndMb)} MB</div></div>
<div class="fact"><div class="k">Heap slope</div><div class="v">${fmt(verdict.stats.heapSlopeMbPerMin, 2)} MB/min</div></div>
<div class="fact"><div class="k">Frame p95 first → last ${fmt(verdict.stats.windowMinutes)} min</div><div class="v">${fmt(verdict.stats.frameFirstP95, 2)} → ${fmt(verdict.stats.frameLastP95, 2)} ms</div></div>
<div class="fact"><div class="k">Context losses recovered</div><div class="v">${run.contextChecks.filter((c) => c.recovered && c.pixelOk).length} / ${run.contextChecks.length}</div></div>
<div class="fact"><div class="k">Samples</div><div class="v">${run.rows.length}</div></div>
</section>
<h2>Checks</h2>
<div class="card"><table><thead><tr><th>Result</th><th>Check</th><th>Value</th><th>Limit</th><th>Detail</th></tr></thead><tbody>
${verdict.checks.map((c) => `<tr><td>${statusCell(c.status)}</td><td>${esc(c.label)}</td><td>${esc(c.value)}</td><td>${esc(c.limit)}</td><td class="d">${esc(c.detail ?? '')}</td></tr>`).join('\n')}
</tbody></table></div>
<h2>Over time</h2>
<div class="charts">${charts.map((c) => chart(run, c)).join('\n')}</div>
<p class="note">Shaded: warm-up (not judged). Dotted violet lines: forced context losses (solid red = not recovered). Dashed line: the budget or limit. The probe is the same pan gesture in every sample, so its p95 compares like with like over the hour.</p>
<h2>Context losses</h2>
<div class="card"><table><thead><tr><th>min</th><th>Surface</th><th>Result</th><th>Rebuild</th><th>Pixels changed</th><th>Detail</th></tr></thead><tbody>
${run.contextChecks.map((c) => `<tr><td>${fmt(c.tMin)}</td><td>${esc(c.surface)}</td><td>${statusCell(c.recovered && c.pixelOk ? 'pass' : 'fail')}</td><td>${c.rebuildMs === null ? '–' : `${fmt(c.rebuildMs, 0)} ms`}</td><td>${c.diffFraction === null ? '–' : `${fmt(c.diffFraction * 100, 2)} %`}</td><td class="d">${esc(c.detail)}</td></tr>`).join('\n') || '<tr><td colspan="6" class="d">None forced in this run.</td></tr>'}
</tbody></table></div>
<h2>Events</h2>
<details ${run.events.length <= 40 ? 'open' : ''}><summary>${run.events.length} events (blocks, saves, exports, floor switches, undo bursts)</summary>
<div class="card scroll"><table><thead><tr><th>min</th><th>Event</th><th>Result</th><th>Time</th><th>Detail</th></tr></thead><tbody>
${run.events.map((e) => `<tr><td>${fmt(e.tMin)}</td><td>${esc(e.kind)}</td><td>${statusCell(e.ok ? 'pass' : 'fail')}</td><td>${e.ms === undefined ? '' : `${fmt(e.ms, 0)} ms`}</td><td class="d">${esc(e.detail)}</td></tr>`).join('\n')}
</tbody></table></div></details>
<h2>Every sample</h2>
<div class="card scroll"><table><thead><tr>${cols.map(([h]) => `<th>${esc(h)}</th>`).join('')}</tr></thead><tbody>
${run.rows.map((r) => `<tr class="${r.phase}">${cols.map(([, f]) => `<td>${esc(f(r))}</td>`).join('')}</tr>`).join('\n')}
</tbody></table></div>
${run.consoleErrors.length || run.pageErrors.length ? `<h2>Errors</h2><div class="card"><table><tbody>${[...run.pageErrors.map((e) => `<tr><td>${statusCell('fail')}</td><td class="d">${esc(e)}</td></tr>`), ...run.consoleErrors.slice(0, 200).map((e) => `<tr><td>${statusCell('warn')}</td><td class="d">${esc(e)}</td></tr>`)].join('')}</tbody></table></div>` : ''}
<h2>Environment</h2>
<div class="card"><table><tbody>${Object.entries(run.env).map(([k, v]) => `<tr><td>${esc(k)}</td><td class="d">${esc(typeof v === 'string' ? v : JSON.stringify(v))}</td></tr>`).join('')}</tbody></table></div>
</main>
<script>
for (const svg of document.querySelectorAll('svg[data-series]')) {
  const fig = svg.closest('figure'), tip = fig.querySelector('.tip'), cross = svg.querySelector('.cross'), hit = svg.querySelector('.hit');
  const data = JSON.parse(svg.dataset.series), L = +svg.dataset.l, R = +svg.dataset.r, tmax = +svg.dataset.tmax, W = svg.viewBox.baseVal.width;
  const fmt = (v) => v == null ? '–' : (svg.dataset.int === '1' ? Math.round(v) : Math.round(v * 100) / 100).toLocaleString('en-GB');
  hit.addEventListener('pointermove', (e) => {
    const box = svg.getBoundingClientRect(), vx = (e.clientX - box.left) * W / box.width, t = (vx - L) / (W - L - R) * tmax;
    let best = null; for (const d of data) if (d[1] != null && (!best || Math.abs(d[0] - t) < Math.abs(best[0] - t))) best = d;
    if (!best) return;
    const px = L + best[0] / tmax * (W - L - R);
    cross.setAttribute('x1', px); cross.setAttribute('x2', px); cross.setAttribute('visibility', 'visible');
    tip.hidden = false; tip.textContent = best[0].toFixed(1) + ' min · ' + fmt(best[1]) + ' ' + svg.dataset.unit + (best[2] != null ? ' (window ' + fmt(best[2]) + ')' : '');
    const fb = fig.getBoundingClientRect(); tip.style.left = (box.left - fb.left + px * box.width / W) + 'px'; tip.style.top = (box.top - fb.top + 8) + 'px';
  });
  hit.addEventListener('pointerleave', () => { tip.hidden = true; cross.setAttribute('visibility', 'hidden'); });
}
</script>
</body></html>
`;
}
