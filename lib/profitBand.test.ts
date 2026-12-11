import test from 'node:test';
import assert from 'node:assert/strict';
import { PGlite } from '@electric-sql/pglite';
import type { Db } from '../sync/lib.ts';
import { schemaSql } from '../sync/env.ts';
import { DEFAULT_BANDS, readBands, saveBands, vaBand } from './profitBand.ts';

test('VA bands: 6% and up OK, 3% up to 6% Puja review, below 3% MD; limits editable, bad values refused', async () => {
  assert.deepEqual([0.06, 0.0599, 0.03, 0.0299, -0.01].map(v => vaBand(v)), ['GREEN', 'AMBER', 'AMBER', 'RED', 'RED']);
  const pg = new PGlite();
  await pg.exec(schemaSql());
  const db = pg as unknown as Db;
  assert.deepEqual(await readBands(db), DEFAULT_BANDS);
  await saveBands(db, 8, 4);
  assert.deepEqual(await readBands(db), { green: 0.08, amber: 0.04 });
  assert.equal(vaBand(0.07, await readBands(db)), 'AMBER');
  await assert.rejects(saveBands(db, 3, 5), /amber limit cannot be above/);
  await assert.rejects(saveBands(db, 120, 5), /between 0 and 100/);
});
