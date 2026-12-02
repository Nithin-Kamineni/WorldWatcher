/** Plan 12 S7 (preview 6): "Make article" on the town card.
 *
 * Creates a world article (category `settlement`, GM-only) named after the town, whose body lists
 * what the generator knows - people, why here, export, imports, faith, trade, demographics and
 * what is nearby - then links the pin to it. The article is a server row (not an undo step, like
 * the generated factions); linking the pin is ONE undo step through the normal pin-edit path
 * (`setPinLink`, "Link pin"), so Ctrl+Z unlinks it and the article stays in the world. */
import { createArticle } from '../../../api/resources/articles';
import { setPinLink } from '../../../editor/core/atlas/pinActions';
import type { Editor } from '../../../editor/core/Editor';
import type { TownCardData } from '../../../editor/core/worldgen/townCardTypes';
import { useArticleStore } from '../../../store/useArticleStore';

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

const RARITY = { 1: 'common', 2: 'uncommon', 3: 'rare' } as const;

/** The article body (HTML, TipTap-compatible: headings, paragraphs, lists). Pure. */
export function townArticleHtml(data: TownCardData): string {
  const parts: string[] = [];
  const intro = [data.kindLabel, data.where ? `in ${data.where}` : ''].filter(Boolean).join(' ');
  parts.push(`<p><em>${esc(intro)}</em> · ${esc(data.tierLabel)}</p>`);
  const why = data.facts.find((f) => f.key === 'why');
  if (why?.value) parts.push(`<p>${esc(why.value.replace(/\.$/, ''))}.</p>`);
  parts.push('<h2>At a glance</h2>');
  const rows = data.facts
    .filter((f) => f.key !== 'why' && f.value)
    .map((f) => {
      const extra = [f.rarity ? RARITY[f.rarity] : '', f.note ?? ''].filter(Boolean).join(' · ');
      return `<li><p><strong>${esc(f.label)}:</strong> ${esc(f.value)}${extra ? ` <em>(${esc(extra)})</em>` : ''}</p></li>`;
    });
  if (rows.length) parts.push(`<ul>${rows.join('')}</ul>`);
  if (data.nearby.length) {
    parts.push('<h2>Nearby</h2>');
    parts.push(`<ul>${data.nearby.map((n) => `<li><p><strong>${esc(n.name)}</strong> - ${esc(n.detail)}</p></li>`).join('')}</ul>`);
  }
  parts.push('<p><em>Written from the map generator. Edit freely - the map keeps its own facts.</em></p>');
  return parts.join('');
}

/** Field values the Settlement article template understands (types/article.ts). */
function settlementFields(data: TownCardData): Record<string, unknown> {
  const fields: Record<string, unknown> = {};
  const size = ({ Village: 'Village', Town: 'Town', City: 'City', Capital: 'City' } as Record<string, string>)[data.kindLabel];
  if (size) fields.settlementType = size;
  const people = data.facts.find((f) => f.key === 'people')?.value ?? '';
  const pop = /^([\d,.\s]+)/.exec(people)?.[1]?.replace(/[,.\s]/g, '');
  if (pop && Number(pop) > 0) fields.population = Number(pop);
  if (data.where) fields.locationUnder = data.where;
  const exp = data.facts.find((f) => f.key === 'export')?.value;
  if (exp) fields.economicSources = exp;
  return fields;
}

/** Make the article and link the pin to it. Returns the article id, or null (after telling the
 * DM why) when there is no world or the request failed. */
export async function makeTownArticle(editor: Editor, worldId: string | null, data: TownCardData): Promise<string | null> {
  if (!worldId) {
    editor.notify('This map belongs to no world, so there is nowhere to put an article.', 'warning');
    return null;
  }
  let id: string;
  try {
    const api = await createArticle({
      world_id: worldId,
      category: 'settlement',
      name: data.name,
      visibility: 'gm',
      field_values: settlementFields(data),
      body: townArticleHtml(data),
    });
    id = api.id;
  } catch {
    editor.notify(`Couldn't make an article for ${data.name}.`, 'error');
    return null;
  }
  const linked = await setPinLink(editor, data.pinId, { type: 'article', id });
  if (!linked) {
    editor.notify(`Made the article "${data.name}", but couldn't link the pin to it.`, 'warning');
    return id;
  }
  // So the World manager (and articlePath's slug) know it without a refresh.
  void useArticleStore.getState().reloadWorld(worldId);
  editor.notify(`Made the article "${data.name}" and linked the pin.`, 'success');
  return id;
}
