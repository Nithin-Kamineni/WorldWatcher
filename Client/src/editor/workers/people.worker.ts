/** Plan 12 S6: the people stage's worker - settlements, roads, kingdoms, cultures, landmarks and
 * labels from a `PeopleInput` grid (worldgen/people/build.ts). One run per worker; the runner
 * (peopleRunner.ts) terminates it on Stop. */
import { expose } from 'comlink';
import { buildPeople } from '../core/worldgen/people/build';
import type { PeopleInput, PeopleResult, PeopleSettings } from '../core/worldgen/people/types';

type StageListener = NonNullable<Parameters<typeof buildPeople>[2]>;

const api = {
  build(input: PeopleInput, settings: Partial<PeopleSettings>, onStage?: StageListener): PeopleResult {
    // the listener is a comlink proxy: fire and forget (each call is a message)
    const relay = onStage ? (((...args: unknown[]) => void (onStage as (...a: unknown[]) => unknown)(...args)) as StageListener) : undefined;
    return buildPeople(input, settings, relay);
  },
};

export type PeopleWorkerApi = typeof api;

expose(api);
