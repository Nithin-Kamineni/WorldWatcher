import { describe, expect, it } from 'vitest';
import type { ScriptRun } from './mapChatProtocol';
import { canSaveRun, formatRunMs, runExplanation, runStatus, suggestGeneratorName } from './scriptRuns';

const run = (patch: Partial<ScriptRun>): ScriptRun => ({ runId: 'r', script: 'gen_rivers.py', command: 'python gen_rivers.py', status: 'ok', ...patch });

describe('script run cards (Plan/11 UI10)', () => {
  it('says each status plainly', () => {
    expect(runStatus(run({ status: 'ok', ms: 1430 }))).toEqual({ label: 'Done · 1.4 s', tone: 'success' });
    expect(runStatus(run({ status: 'running' })).tone).toBe('info');
    expect(runStatus(run({ status: 'failed', exitCode: 2 })).label).toBe('Failed · exit 2');
    expect(runStatus(run({ status: 'denied' })).label).toBe('Denied');
    expect(runExplanation(run({ status: 'denied' }))).toBe('You denied this run - it never started.');
    expect(runExplanation(run({ status: 'blocked', blocked: 'a write outside the folder' }))).toMatch(/stopped it: a write outside the folder/);
    expect(runExplanation(run({ status: 'ok' }))).toBeNull();
    expect(formatRunMs(87)).toBe('87 ms');
    expect(formatRunMs(125_000)).toBe('2 min 5 s');
  });

  it('offers Save only for a finished run of a script Claude wrote', () => {
    expect(canSaveRun(run({ status: 'ok' }))).toBe(true);
    expect(canSaveRun(run({ status: 'failed' }))).toBe(false);
    expect(canSaveRun(run({ status: 'ok', generator: 'rivers' }))).toBe(false);
  });

  it('suggests a readable name from the script file', () => {
    expect(suggestGeneratorName('gen_river_flow.py')).toBe('River flow');
    expect(suggestGeneratorName('tectonics.py')).toBe('Tectonics');
    expect(suggestGeneratorName('scripts/make-voronoi_kingdoms.py')).toBe('Voronoi kingdoms');
    expect(suggestGeneratorName('gen_.py')).toBe('My generator');
  });
});
