/** Phase 5 automation: the path styles (read-only). `path.add` / `path.update` etc. live with the
 * path tool's commands; this is the catalogue they take `style` from. Pure. */
import { PATH_STYLES, PATH_STYLE_INFO, defaultPathStyle } from '../document/vector';
import type { CommandRegistry } from './registry';
import { S } from './schema';

export function pathStyleList() {
  return PATH_STYLES.map((id) => {
    const info = PATH_STYLE_INFO[id];
    return { id, label: info.label, textured: info.textured, period: info.period, wdTexture: info.wdTexture ?? null };
  });
}

export function registerPathStyleCommands(r: CommandRegistry): void {
  r.register<Record<string, never>>({
    name: 'path.styles',
    writes: [],
    description:
      'The path styles: id, label, textured (generated road / cobble / stream / cliff / wall, offered on both map modes) or a Wonderdraft strip, and period (one repeat of the pattern along the path, in path widths). Also the new-path defaults per map mode.',
    args: S.obj({}),
    needsEditor: false,
    run: (ctx) => {
      const ed = ctx.host.editor();
      const grid = ed?.doc.canvas.grid.pxPerSquare;
      return {
        styles: pathStyleList(),
        defaults: { atlas: defaultPathStyle('atlas'), battlemap: defaultPathStyle('battlemap', grid) },
        mode: ed?.doc.mode ?? null,
      };
    },
  });
}
