/** The map chat's sample conversation (Plan/11 §5.9, W17-W23): STATIC data that shows how the
 * chat will work - a request with a sketch, a reply, a plan card, then the applying, done and
 * error states - so the dock can be judged before it is connected.
 *
 * "Real, not faked" (CLAUDE.md): nothing here animates, ticks or pretends to think. Every bubble
 * and card is drawn as a still, tagged *Example*, and nothing in it touches the map. The command
 * names are real registry commands (§5.11), so the sample also teaches the vocabulary. */

export interface SamplePlanStep {
  label: string;
  /** Registry command names, shown in mono ("river.add ×3"). */
  commands: string;
  included: boolean;
  /** A small detail on the right ("seed 4417"). */
  detail?: string;
}

export interface SampleProgressStep {
  label: string;
  state: 'done' | 'running' | 'pending';
  /** Done: how long it took. */
  ms?: number;
  /** Running: what it is doing ("placing 412 / ~700"). */
  detail?: string;
}

export type SampleMessage =
  | { kind: 'user'; text: string; attachment?: { name: string; size: string; role: 'Sketch' | 'Reference' | 'Mood' } }
  | { kind: 'reply'; text: string }
  | { kind: 'plan'; title: string; estimate: string; steps: SamplePlanStep[] }
  | { kind: 'applying'; title: string; step: number; total: number; steps: SampleProgressStep[] }
  | { kind: 'done'; title: string; steps: number; seconds: number; refinements: string[] }
  | { kind: 'error'; step: number; label: string; message: string; hint: string; rolledBack: number };

const PLAN_TITLE = 'Volcanic archipelago';

export const SAMPLE_PLAN_STEPS: SamplePlanStep[] = [
  { label: 'Theme: Eastward, with darker water', commands: 'theme.set · look.set', included: true },
  { label: 'Raise an archipelago, rough coast', commands: 'landmass.generate', included: true, detail: 'seed 4417' },
  { label: 'Heighten the north into volcanoes', commands: 'elevation.generate', included: true },
  { label: 'Lava-dark ground on the north island', commands: 'colour.fill', included: true },
  { label: 'Three rivers from the peaks to the sea', commands: 'river.add ×3', included: true },
  { label: 'Volcano symbols on the highest ground', commands: 'asset.pick · scatter.fill', included: true },
  { label: 'Forests on the southern islands', commands: 'scatter.fill', included: true },
  { label: 'Roads between the ports', commands: 'path.add ×2', included: false },
  { label: 'Name the islands (Norse)', commands: 'name.generate · label.add', included: true },
  { label: 'Compass rose and scale bar', commands: 'compass.add · scaleBar.add', included: true },
  { label: 'Fit the view', commands: 'camera.fit', included: true },
];

export const SAMPLE_CONVERSATION: SampleMessage[] = [
  {
    kind: 'user',
    text: 'Use my sketch for the coast. Volcanic north, jungle south, and a pirate port on the west.',
    attachment: { name: 'sketch.png', size: '1.2 MB', role: 'Sketch' },
  },
  {
    kind: 'reply',
    text: "Here's the plan. I traced your sketch for the coast (step 2 uses the lasso, so the edge stays hand-drawn), and the port is a town stamp plus a pin you can link.",
  },
  { kind: 'plan', title: PLAN_TITLE, estimate: 'about 20 s', steps: SAMPLE_PLAN_STEPS },
  {
    kind: 'applying',
    title: PLAN_TITLE,
    step: 6,
    total: 11,
    steps: [
      { label: 'Theme: Eastward', state: 'done', ms: 12 },
      { label: 'Raise an archipelago', state: 'done', ms: 480 },
      { label: 'Heighten the north', state: 'done', ms: 910 },
      { label: 'Lava-dark ground', state: 'done', ms: 140 },
      { label: 'Three rivers', state: 'done', ms: 620 },
      { label: 'Volcano symbols', state: 'running', detail: 'placing 412 / ~700' },
      { label: 'Forests on the southern islands', state: 'pending' },
    ],
  },
  { kind: 'done', title: PLAN_TITLE, steps: 11, seconds: 3.4, refinements: ['More islands', 'Bigger volcanoes', 'Different names', 'Add roads'] },
  {
    kind: 'error',
    step: 5,
    label: 'Three rivers',
    message: 'river.add: the source point (6120, 880) is in the sea.',
    hint: 'Rivers start on land - move the source or re-roll the landmass.',
    rolledBack: 4,
  },
];

/** The empty state's starters (W17). In the preview they fill the composer - which is real. */
export const CHAT_SUGGESTIONS = ['Archipelago with a volcanic north', 'A continent with three kingdoms', 'Rivers from the mountains to the sea', 'Make it look like an old sea chart'];
