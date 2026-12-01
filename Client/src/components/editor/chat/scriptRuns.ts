/** Plan/11 UI10 (Claude's own generators): the pure words of a script run's card - its status line,
 * its tone and the name a "Save as a generator" dialog suggests. Unit-tested in scriptRuns.test.ts. */
import type { ScriptRun } from './mapChatProtocol';

export type RunTone = 'info' | 'success' | 'error' | 'warning';

/** "120 ms", "1.4 s", "2 min 5 s". */
export function formatRunMs(ms: number): string {
  if (ms < 1000) return `${Math.round(ms)} ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)} s`;
  const s = Math.round(ms / 1000);
  return `${Math.floor(s / 60)} min ${s % 60} s`;
}

/** The card's short status (its title's tail) and its tone. */
export function runStatus(run: ScriptRun): { label: string; tone: RunTone } {
  switch (run.status) {
    case 'asking':
      return { label: 'Waiting for you', tone: 'warning' };
    case 'running':
      return { label: 'Running…', tone: 'info' };
    case 'ok':
      return { label: run.ms !== undefined ? `Done · ${formatRunMs(run.ms)}` : 'Done', tone: 'success' };
    case 'failed':
      return { label: run.exitCode !== undefined && run.exitCode !== null ? `Failed · exit ${run.exitCode}` : 'Failed', tone: 'error' };
    case 'timeout':
      return { label: 'Timed out', tone: 'error' };
    case 'blocked':
      return { label: 'Blocked', tone: 'error' };
    case 'denied':
      return { label: 'Denied', tone: 'warning' };
  }
  return { label: String(run.status), tone: 'info' };
}

/** The sentence under the command, when the status needs one. */
export function runExplanation(run: ScriptRun): string | null {
  switch (run.status) {
    case 'denied':
      return 'You denied this run - it never started.';
    case 'blocked':
      return `The sandbox stopped it${run.blocked ? `: ${run.blocked}` : ''}. Nothing outside the chat's scratch folder was touched.`;
    case 'timeout':
      return `It ran too long and was stopped${run.ms !== undefined ? ` after ${formatRunMs(run.ms)}` : ''}.`;
    case 'failed':
      return 'The script stopped with an error - see its output.';
    default:
      return null;
  }
}

/** Whether "Save as a generator" is offered: a finished run of a script Claude wrote. */
export function canSaveRun(run: ScriptRun): boolean {
  return run.status === 'ok' && !run.generator;
}

/** The name the save dialog suggests: `gen_river_flow.py` -> "River flow". */
export function suggestGeneratorName(script: string): string {
  const base = script.replace(/^.*[\\/]/, '').replace(/\.[a-z0-9]+$/i, '');
  const words = base
    .replace(/^(gen|generate|make)[_-]+/i, '')
    .replace(/[_-]+/g, ' ')
    .trim();
  if (!words) return 'My generator';
  return words.charAt(0).toUpperCase() + words.slice(1);
}
