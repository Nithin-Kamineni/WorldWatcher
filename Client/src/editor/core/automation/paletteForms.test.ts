import { describe, expect, it } from 'vitest';
import { S } from './schema';
import {
  ACTIVE_LAYER,
  GEOMETRY_ARGS,
  SELECTION,
  SHOWN_FLOOR,
  argsFromForm,
  classifyCommand,
  commandTitle,
  describeFrozenArgs,
  formFields,
  humanize,
  isNeverCommand,
  isQueryCommand,
  isSimpleSchema,
  orderEditorEntries,
  pickerFor,
  pushRecent,
  shortDescription,
  type PickerResolver,
} from './paletteForms';
import { createAutomationRegistry } from './index';

const cmd = (name: string, args = S.obj({})) => ({ name, description: 'd', args });

describe('classifyCommand', () => {
  it('runs zero-required commands directly', () => {
    expect(classifyCommand(cmd('grid.toggle'))).toBe('direct');
    expect(classifyCommand(cmd('snapshot.create', S.obj({ name: S.str(), auto: S.bool() })))).toBe('direct');
  });
  it('opens a form for simple required args', () => {
    expect(classifyCommand(cmd('project.rename', S.obj({ name: S.str() }, ['name'])))).toBe('form');
    expect(classifyCommand(cmd('theme.set', S.obj({ themeId: S.oneOf(['a', 'b']) }, ['themeId'])))).toBe('form'); // theme tiles (UI6)
    expect(classifyCommand(cmd('lights.preview', S.obj({ on: S.bool() }, ['on'])))).toBe('form');
    expect(classifyCommand(cmd('x.nullable', S.obj({ n: { type: ['number', 'null'] } }, ['n'])))).toBe('form');
  });
  it('hides geometry, unpickable ids and queries', () => {
    expect(classifyCommand(cmd('path.add', S.obj({ points: S.arr(S.num()) }, ['points'])))).toBe('hidden');
    expect(classifyCommand(cmd('detail.create', S.obj({ rect: S.obj({}) }, ['rect'])))).toBe('hidden');
    expect(classifyCommand(cmd('x.thing', S.obj({ projectId: S.str() }, ['projectId'])))).toBe('hidden'); // no picker for it
    expect(classifyCommand(cmd('layer.delete', S.obj({ layerId: S.str() }, ['layerId'])))).toBe('form'); // layer picker (UI6)
    expect(classifyCommand(cmd('wall.list'))).toBe('hidden');
    expect(classifyCommand(cmd('select.get'))).toBe('hidden');
    expect(classifyCommand(cmd('debug.loseContext'))).toBe('hidden');
    expect(classifyCommand(cmd('doc.patch', S.obj({ patch: S.any() })))).toBe('hidden');
  });
  it('isSimpleSchema', () => {
    expect(isSimpleSchema(S.str())).toBe(true);
    expect(isSimpleSchema(S.arr(S.str()))).toBe(false);
    expect(isSimpleSchema({ type: ['string', 'number'] })).toBe(false);
    expect(isSimpleSchema({ enum: ['a', 1, null] })).toBe(true);
  });
  it('the real registry: something in every class, every form renders', () => {
    const reg = createAutomationRegistry();
    const kinds = { direct: 0, form: 0, hidden: 0 };
    for (const c of reg.schema()) {
      const k = classifyCommand(c);
      kinds[k]++;
      if (k === 'form') for (const r of c.args.required ?? []) expect(formFields(c.args, c.name).some((f) => f.name === r), `${c.name}.${r}`).toBe(true);
    }
    expect(kinds.direct).toBeGreaterThan(10);
    expect(kinds.form).toBeGreaterThan(3);
    expect(kinds.hidden).toBeGreaterThan(10);
  });
});

describe('formFields / argsFromForm', () => {
  const args = S.obj(
    {
      name: S.str('The new name', { minLength: 1 }),
      width: S.int('px', { minimum: 64, maximum: 16384 }),
      opacity: S.num(),
      anchor: S.oneOf(['centre', 'nw']),
      scaleContent: S.bool(),
      layerId: S.str(),
      points: S.arr(S.num()),
    },
    ['width', 'anchor'],
  );
  const fields = formFields(args);
  it('required first, ids / complex optionals left out', () => {
    expect(fields.map((f) => f.name)).toEqual(['width', 'anchor', 'name', 'opacity', 'scaleContent']);
    expect(fields[0]).toMatchObject({ kind: 'integer', label: 'Width', required: true, min: 64, max: 16384 });
    expect(fields[1]).toMatchObject({ kind: 'enum', options: ['centre', 'nw'] });
    expect(fields.find((f) => f.name === 'scaleContent')).toMatchObject({ kind: 'boolean', label: 'Scale content' });
  });
  it('converts and validates', () => {
    expect(argsFromForm(args, fields, { width: '2048', anchor: 'nw', opacity: '', scaleContent: true })).toEqual({ args: { width: 2048, anchor: 'nw', scaleContent: true }, frozen: { width: 2048, anchor: 'nw', scaleContent: true }, errors: {} });
    expect(argsFromForm(args, fields, { width: '', anchor: 'nw' }).errors).toEqual({ width: 'Required' });
    expect(argsFromForm(args, fields, { width: '12.5', anchor: 'nw' }).errors.width).toBe('Enter a whole number');
    expect(argsFromForm(args, fields, { width: '10', anchor: 'nw' }).errors.width).toBe('At least 64');
    expect(argsFromForm(args, fields, { width: 'abc', anchor: 'nw' }).errors.width).toBe('Enter a number');
    expect(argsFromForm(args, fields, { width: 100, anchor: 'zz' }).errors.anchor).toBe('Pick one');
    // The schema validator still runs (minLength).
    expect(argsFromForm(args, fields, { width: 100, anchor: 'nw', name: '' }).errors).toEqual({});
  });
});

describe('titles and order', () => {
  it('humanises names', () => {
    expect(humanize('pxPerSquare')).toBe('Px per square');
    expect(commandTitle({ name: 'landmass.generate' })).toBe('Landmass: generate');
    expect(commandTitle({ name: 'project.sendToMap' })).toBe('Project: send to map');
    expect(commandTitle({ name: 'autoWalls.fromRender' })).toBe('Auto walls: from render');
    expect(commandTitle({ name: 'objects.layer.add' })).toBe('Objects layer: add');
    expect(commandTitle({ name: 'x.y', title: 'Custom' })).toBe('Custom');
    expect(shortDescription('One. Two.')).toBe('One.');
    expect(shortDescription('x'.repeat(200), 10)).toHaveLength(10);
  });
  it('recent first, then tiers', () => {
    const e = [
      { id: 'c1', tier: 2 },
      { id: 't1', tier: 0 },
      { id: 'a1', tier: 1 },
      { id: 't2', tier: 0 },
    ];
    expect(orderEditorEntries(e, []).map((x) => x.id)).toEqual(['t1', 't2', 'a1', 'c1']);
    expect(orderEditorEntries(e, ['c1', 't2']).map((x) => x.id)).toEqual(['c1', 't2', 't1', 'a1']);
    expect(pushRecent(['a', 'b', 'c'], 'c', 3)).toEqual(['c', 'a', 'b']);
    expect(pushRecent(['a', 'b', 'c'], 'd', 3)).toEqual(['d', 'a', 'b']);
  });
});

describe('pickers (Plan/11 UI6, ED9a 2)', () => {
  it('detects each picker kind by name + schema', () => {
    expect(pickerFor('layer.delete', 'layerId', S.str())).toEqual({ type: 'layer', kinds: null });
    expect(pickerFor('label.add', 'layer', S.str())).toEqual({ type: 'layer', kinds: ['labels'] });
    expect(pickerFor('pin.add', 'group', S.str())).toEqual({ type: 'layer', kinds: ['pins'] });
    expect(pickerFor('pinGroup.update', 'id', S.str())).toEqual({ type: 'layer', kinds: ['pins'] });
    expect(pickerFor('theme.set', 'themeId', S.oneOf(['a']))).toEqual({ type: 'theme' });
    expect(pickerFor('theme.apply', 'themeId', S.str())).toBeNull(); // a saved theme's id is not the built-in list
    expect(pickerFor('floor.remove', 'floorId', S.str())).toEqual({ type: 'floor' });
    expect(pickerFor('tool.set', 'toolId', S.str())).toEqual({ type: 'tool' });
    expect(pickerFor('label.delete', 'ids', S.arr(S.str()))).toEqual({ type: 'item', item: 'label', multiple: true });
    expect(pickerFor('label.update', 'id', S.str())).toEqual({ type: 'item', item: 'label', multiple: false });
    expect(pickerFor('box.update', 'id', S.str())).toEqual({ type: 'item', item: 'overlay', multiple: false });
    expect(pickerFor('wall.toDoor', 'id', S.str())).toEqual({ type: 'item', item: 'wall', multiple: false });
    expect(pickerFor('door.set', 'id', S.str())).toEqual({ type: 'item', item: 'door', multiple: false });
    expect(pickerFor('river.remove', 'id', S.str())).toEqual({ type: 'item', item: 'river', multiple: false });
    expect(pickerFor('label.fitToPath', 'target', S.str())).toEqual({ type: 'item', item: 'fitTarget', multiple: false });
    expect(pickerFor('wonderdraft.resolveSubstitute', 'objectId', S.str())).toEqual({ type: 'item', item: 'object', multiple: false });
    expect(pickerFor('snapshot.restore', 'id', S.str())).toEqual({ type: 'snapshot' });
    expect(pickerFor('brush.use', 'id', S.str())).toEqual({ type: 'brush' });
    expect(pickerFor('territory.linkFaction', 'factionId', { type: ['string', 'null'] })).toEqual({ type: 'entity', entity: 'faction' });
    expect(pickerFor('brush.add', 'assetId', S.str())).toEqual({ type: 'asset', multiple: false, custom: true });
    expect(pickerFor('asset.pick', 'ids', S.arr(S.str()))).toEqual({ type: 'asset', multiple: true, custom: false });
    expect(pickerFor('splat.setLayerMaterials', 'materials', S.arr(S.str()))).toEqual({ type: 'materials' });
    expect(pickerFor('project.setArtStyle', 'styles', S.arr(S.str()))).toEqual({ type: 'artStyles' });
    expect(pickerFor('theme.import', 'data', {})).toEqual({ type: 'file' });
    expect(pickerFor('project.rename', 'name', S.str())).toBeNull();
  });

  it('a picker form: required pickers first, optional layer / item pickers kept, the rest left out', () => {
    const fields = formFields(S.obj({ id: S.str(), with: S.str(), endA: S.oneOf(['start', 'end']), weld: S.num() }, ['id']), 'path.join');
    expect(fields.map((f) => [f.name, f.kind, f.label])).toEqual([
      ['id', 'picker', 'Path'],
      ['with', 'picker', 'Join with'],
      ['endA', 'enum', 'End a'],
      ['weld', 'number', 'Weld'],
    ]);
    // An optional compass-rose art id keeps the command's default.
    expect(formFields(S.obj({ x: S.num(), assetId: S.str() }, ['x']), 'compass.add').map((f) => f.name)).toEqual(['x']);
    expect(formFields(S.obj({ objectId: S.str(), assetId: S.str() }, ['objectId']), 'wonderdraft.resolveSubstitute').map((f) => f.name)).toEqual(['objectId', 'assetId']);
    // Geometry never renders, even optional.
    expect(formFields(S.obj({ id: S.str(), points: S.arr(S.num()) }, ['id']), 'river.update').map((f) => f.name)).toEqual(['id']);
    expect(formFields(S.obj({ factionId: { type: ['string', 'null'] } }, ['factionId']), 'territory.linkFaction')[0]).toMatchObject({ kind: 'picker', nullable: true, label: 'Faction' });
  });

  const resolver: PickerResolver = (f, sentinel) => {
    if (sentinel === SELECTION) return f.name === 'ids' ? { value: ['l1', 'l2'] } : { error: 'No label is selected' };
    if (sentinel === ACTIVE_LAYER) return { value: 'layer-7' };
    if (sentinel === SHOWN_FLOOR) return { value: 'f1' };
    return { error: 'nope' };
  };

  it('resolves sentinels for the run and keeps them for a key', () => {
    const del = S.obj({ ids: S.arr(S.str(), undefined, { minItems: 1 }) }, ['ids']);
    const f = formFields(del, 'label.delete');
    expect(argsFromForm(del, f, { ids: SELECTION }, resolver)).toEqual({ args: { ids: ['l1', 'l2'] }, frozen: { ids: SELECTION }, errors: {} });
    // A concrete pick (Pick on the map…) is frozen as the id itself, wrapped for an `ids` arg.
    expect(argsFromForm(del, f, { ids: 'l9' }, resolver)).toEqual({ args: { ids: ['l9'] }, frozen: { ids: ['l9'] }, errors: {} });
    expect(argsFromForm(del, f, { ids: '' }, resolver).errors).toEqual({ ids: 'Pick one' });

    const upd = S.obj({ id: S.str(), text: S.str() }, ['id']);
    const uf = formFields(upd, 'label.update');
    expect(argsFromForm(upd, uf, { id: SELECTION, text: 'x' }, resolver).errors).toEqual({ id: 'No label is selected' });
    // Without a resolver a sentinel cannot run.
    expect(argsFromForm(upd, uf, { id: SELECTION }).errors.id).toBe('Not available here');

    const layer = S.obj({ layerId: S.str(), toIndex: S.int() }, ['layerId', 'toIndex']);
    const lf = formFields(layer, 'layer.move');
    expect(argsFromForm(layer, lf, { layerId: ACTIVE_LAYER, toIndex: '2' }, resolver)).toEqual({ args: { layerId: 'layer-7', toIndex: 2 }, frozen: { layerId: ACTIVE_LAYER, toIndex: 2 }, errors: {} });
    // The frozen args run again through the same function (what a pressed key does).
    expect(argsFromForm(layer, lf, { layerId: ACTIVE_LAYER, toIndex: 2 }, resolver).args).toEqual({ layerId: 'layer-7', toIndex: 2 });

    const link = S.obj({ id: S.str(), factionId: { type: ['string', 'null'] } }, ['id', 'factionId']);
    const kf = formFields(link, 'territory.linkFaction');
    expect(argsFromForm(link, kf, { id: 't1', factionId: null }, resolver).args).toEqual({ id: 't1', factionId: null });

    const mats = S.obj({ materials: S.arr(S.str(), undefined, { minItems: 1 }) }, ['materials']);
    const mf = formFields(mats, 'splat.setLayerMaterials');
    expect(argsFromForm(mats, mf, { materials: ['grass', 'dirt'] }, resolver).args).toEqual({ materials: ['grass', 'dirt'] });
    expect(argsFromForm(mats, mf, { materials: [] }, resolver).errors).toEqual({ materials: 'Pick one' });
    // An empty art-style list is a real choice: the house style.
    const styles = S.obj({ styles: S.arr(S.str()) }, ['styles']);
    expect(argsFromForm(styles, formFields(styles, 'project.setArtStyle'), { styles: [] }, resolver)).toMatchObject({ args: { styles: [] }, errors: {} });
  });

  it('describes frozen args for the ? sheet', () => {
    const layer = S.obj({ layerId: S.str(), toIndex: S.int(), keep: S.bool() }, ['layerId', 'toIndex']);
    const lf = formFields(layer, 'layer.move');
    expect(describeFrozenArgs(lf, { layerId: ACTIVE_LAYER, toIndex: 2, keep: true })).toBe('Layer: the active layer · To index: 2 · Keep: on');
    expect(describeFrozenArgs(lf, { layerId: 'abc' }, (_f, v) => `"Trees ${String(v)}"`)).toBe('Layer: "Trees abc"');
  });

  /** T5 (Plan/11 §2.3): 100% of document-changing commands are reachable from Ctrl+K - every
   * command that is not a read-only query, not on the never-list and needs no geometry. */
  it('T5: every non-query, non-geometry registry command runs directly or through a form', () => {
    const reg = createAutomationRegistry();
    const unreachable: string[] = [];
    const geometry: string[] = [];
    let reachable = 0;
    for (const c of reg.schema()) {
      if (isQueryCommand(c.name) || isNeverCommand(c.name)) continue;
      if ((c.args.required ?? []).some((r) => GEOMETRY_ARGS.has(r))) {
        geometry.push(c.name);
        continue;
      }
      const k = classifyCommand(c);
      if (k === 'hidden') unreachable.push(c.name);
      else reachable++;
      // Every required argument has a control in the form.
      if (k === 'form') for (const r of c.args.required ?? []) expect(formFields(c.args, c.name).some((f) => f.name === r), `${c.name}.${r}`).toBe(true);
    }
    expect(unreachable).toEqual([]);
    expect(reachable).toBeGreaterThan(150);
    // The geometry list is drawing (strokes, polylines, polygons, the detail-map crop rect).
    expect(geometry).toEqual(expect.arrayContaining(['stroke', 'land.paint', 'path.add', 'territory.add', 'wall.add', 'river.add', 'detail.create']));
  });
});
