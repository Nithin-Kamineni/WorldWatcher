// node --test lib/packs.test.js - the shell's Wonderdraft pack listing (checklist ED1ba 6) against a
// fixture shaped like the importer's (Database/Maintainance/importer/wonderdraft/tests/community_fixture.py):
// a folder pack, a zip pack, a zip shadowed by a folder of the same name, and a missing root.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';
import { countZipImages, listWonderdraftPacks } from './packs.js';

/** A stored (uncompressed) zip; the listing only reads the central directory, so CRCs are 0. */
function zipBytes(/** @type {Record<string, string>} */ files) {
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const [name, body] of Object.entries(files)) {
    const n = Buffer.from(name, 'utf8');
    const data = Buffer.from(body, 'utf8');
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(n.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(n.length, 28);
    central.writeUInt32LE(offset, 42);
    locals.push(local, n, data);
    centrals.push(central, n);
    offset += 30 + n.length + data.length;
  }
  const cd = Buffer.concat(centrals);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(Object.keys(files).length, 8);
  eocd.writeUInt16LE(Object.keys(files).length, 10);
  eocd.writeUInt32LE(cd.length, 12);
  eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, cd, eocd]);
}

const root = mkdtempSync(path.join(os.tmpdir(), 'ww-wd-packs-'));
after(() => rmSync(root, { recursive: true, force: true }));

function put(rel, body = 'x') {
  const full = path.join(root, ...rel.split('/'));
  mkdirSync(path.dirname(full), { recursive: true });
  writeFileSync(full, body);
}

describe('Wonderdraft pack listing', () => {
  put('WW Fixture Folder Pack/sprites/symbols/Barrels/barrel_01.png');
  put('WW Fixture Folder Pack/sprites/symbols/Barrels/barrel_02.webp');
  put('WW Fixture Folder Pack/sprites/symbols/Barrels/.wonderdraft_symbols', '{}');
  put('WW Fixture Folder Pack/sprites/trees/Fixture Oaks/oak_01.png');
  put('WW Fixture Folder Pack/textures/trees/Fixture Oaks/oak_01.png');
  put('WW Fixture Folder Pack/themes/fixture.wonderdraft_theme', '{}');
  writeFileSync(
    path.join(root, 'WW Fixture Zip Pack.zip'),
    zipBytes({
      'WW Fixture Zip Pack/sprites/mountains/Fixture Peaks/peak_01.png': 'p',
      'WW Fixture Zip Pack/sprites/mountains/Fixture Peaks/peak_02.png': 'p',
      'WW Fixture Zip Pack/brushes/fixture_brush.png': 'b',
      'WW Fixture Zip Pack/readme.txt': 'r',
      '__MACOSX/WW Fixture Zip Pack/._peak_01.png': 'junk',
    }),
  );
  // Shadowed by the folder of the same name (Wonderdraft itself reads folders).
  writeFileSync(path.join(root, 'WW Fixture Folder Pack.zip'), zipBytes({ 'a.png': 'a' }));
  writeFileSync(path.join(root, 'broken.zip'), 'not a zip');
  writeFileSync(path.join(root, 'notes.txt'), 'ignored');

  it('lists folder and zip packs with their image counts', async () => {
    const r = await listWonderdraftPacks(root);
    assert.equal(r.root, root);
    assert.deepEqual(
      r.packs.map((p) => [p.name, p.kind, p.fileCount]),
      [
        ['broken', 'zip', -1],
        ['WW Fixture Folder Pack', 'folder', 4],
        ['WW Fixture Zip Pack', 'zip', 3],
      ],
    );
    assert.equal(r.packs[1].path, path.join(root, 'WW Fixture Folder Pack'));
  });

  it('reports a missing root as null', async () => {
    assert.deepEqual(await listWonderdraftPacks(path.join(root, 'nope')), { root: null, packs: [] });
  });

  it('counts zip images from the central directory, capped', async () => {
    assert.equal(await countZipImages(path.join(root, 'WW Fixture Zip Pack.zip'), 2), 2);
  });
});
