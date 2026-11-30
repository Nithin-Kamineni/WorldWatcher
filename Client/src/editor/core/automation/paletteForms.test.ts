import { describe, expect, it } from 'vitest';
import { S } from './schema';
import { argsFromForm, classifyCommand, commandTitle, formFields, humanize, isSimpleSchema, orderEditorEntries, pushRecent, shortDescription } from './paletteForms';
import { createAutomationRegistry } from './index';

const cmd = (name: string, args = S.obj({})) => ({ name, description: 'd', args });

describe('classifyCommand', () => {
  it('runs zero-required commands directly', () => {
    expect(classifyCommand(cmd('grid.toggle'))).toBe('direct');
    expect(classifyCommand(cmd('snapshot.create', S.obj({ name: S.str(), auto: S.bool() })))).toBe('direct');
  });
  it('opens a form for simple required args', () => {
    expect(classifyCommand(cmd('project.rename', S.obj({ name: S.str() }, ['name'])))).toBe('form');
    expect(classifyCommand(cmd('theme.set', S.obj({ themeId: S.oneOf(['a', 'b']) }, ['themeId'])))).toBe('hidden'); // an id
    expect(classifyCommand(cmd('lights.preview', S.obj({ on: S.bool() }, ['on'])))).toBe('form');
    expect(classifyCommand(cmd('x.nullable', S.obj({ n: { type: ['number', 'null'] } }, ['n'])))).toBe('form');
  });
  it('hides complex args, ids and queries', () => {
    expect(classifyCommand(cmd('path.add', S.obj({ points: S.arr(S.num()) }, ['points'])))).toBe('hidden');
    expect(classifyCommand(cmd('layer.delete', S.obj({ layerId: S.str() }, ['layerId'])))).toBe('hidden');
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
      if (k === 'form') for (const r of c.args.required ?? []) expect(formFields(c.args).some((f) => f.name === r), `${c.name}.${r}`).toBe(true);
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
    expect(argsFromForm(args, fields, { width: '2048', anchor: 'nw', opacity: '', scaleContent: true })).toEqual({ args: { width: 2048, anchor: 'nw', scaleContent: true }, errors: {} });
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
