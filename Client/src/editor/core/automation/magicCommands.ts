/** Plan 12 S8: the Magic stage as commands - `magic.generate` (ley lines on the faults, nexuses,
 * wild / dead / planar zones, floating islands; ONE undo step "Weave magic", never touching land,
 * heights or water), `magic.remove` and the read-only `magic.info`. In the map chat's vocabulary:
 * Claude picks the amounts and the seed; the rules place everything. Pure. */
import { magicRecordOf, removeMagic, weaveMagic } from '../worldgen/applyMagic';
import { magicRecordSummary, NEXUS_LABELS, PLANE_LABELS, ZONE_LABELS } from '../worldgen/magic/record';
import type { MagicSettings } from '../worldgen/magic/types';
import type { CommandRegistry } from './registry';
import { S } from './schema';

type GenArgs = Partial<Pick<MagicSettings, 'ley' | 'wild' | 'dead' | 'planar' | 'islands' | 'seed'>>;

export function registerMagicCommands(r: CommandRegistry): void {
  r.register<GenArgs>({
    name: 'magic.generate',
    title: 'Weave magic',
    writes: ['paths', 'pins', 'territories', 'labels', 'layers'],
    description:
      'Ley lines along faults and ridges, nexuses where they meet (towers, temples, mithril, stones, maelstroms), wild / dead / planar zones placed by rule, floating islands. Replaces the previous magic; never touches land. Omitted args keep the last run (else defaults).',
    args: S.obj({
      ley: S.num('0..1 how many ley lines (0 = none).', { minimum: 0, maximum: 1 }),
      wild: S.int('0..3 wild-magic zones (none / few / some / many).', { minimum: 0, maximum: 3 }),
      dead: S.int('0..3 dead-magic zones.', { minimum: 0, maximum: 3 }),
      planar: S.int('0..3 planar thin places.', { minimum: 0, maximum: 3 }),
      islands: S.int('0..8 floating islands.', { minimum: 0, maximum: 8 }),
      seed: S.int('0..2147483647. Default: the last run, else the world seed.', { minimum: 0, maximum: 2147483647 }),
    }),
    run: async (ctx, args) => {
      const out = await weaveMagic(ctx.editor(), { settings: args });
      return { applied: out.applied, message: out.message, ...out.counts };
    },
  });

  r.register<Record<string, never>>({
    name: 'magic.remove',
    title: 'Remove magic',
    writes: ['paths', 'pins', 'territories', 'labels'],
    description: 'Remove every generated ley line, nexus, zone and floating island and the magic record (one undo step). Hand-made items stay.',
    args: S.obj({}),
    run: async (ctx) => ({ removed: await removeMagic(ctx.editor()) }),
  });

  r.register<Record<string, never>>({
    name: 'magic.info',
    title: 'Magic: info',
    writes: [],
    description: 'What the Magic stage made (doc.magic): settings, nexuses with kind and why, ley lines, zones (kind, plane, why), floating islands. Read-only; {magic:false} when there is none.',
    args: S.obj({}),
    run: (ctx) => {
      const rec = magicRecordOf(ctx.editor());
      if (!rec) return { magic: false };
      return {
        magic: true,
        summary: magicRecordSummary(rec),
        settings: rec.settings,
        nexuses: rec.nexuses.map((n) => ({ pinId: n.pinId, name: n.name, kind: NEXUS_LABELS[n.kind], degree: n.degree, power: n.power, fault: n.fault, why: n.why })),
        leyLines: rec.leyLines.map((l) => ({ name: l.name, pathIds: l.pathIds, power: l.power, onFault: l.onFault })),
        zones: rec.zones.map((z) => ({ regionId: z.regionId, name: z.name, kind: ZONE_LABELS[z.kind], ...(z.plane ? { plane: PLANE_LABELS[z.plane] } : {}), why: z.why })),
        islands: rec.islands.map((i) => ({ shapeId: i.shapeId, name: i.name, altitudeM: i.altitudeM, motion: i.motion, over: i.over, why: i.why })),
      };
    },
  });
}
