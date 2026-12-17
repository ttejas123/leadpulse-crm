/** Unit tests for pure domain rules shared by the API and the web app. Run: npm test -w apps/api */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { can, createDealSchema, LEAD_TRANSITIONS, parseCsv, totalsByCurrency } from '@leadpulse/contracts';
import { hashPassword, verifyPassword } from '../src/access/passwords';

test('totals are grouped by currency, never summed across currencies', () => {
  const totals = totalsByCurrency([
    { amountMinor: 1000, currency: 'GBP' },
    { amountMinor: 250, currency: 'EUR' },
    { amountMinor: 500, currency: 'GBP' },
  ]);
  assert.deepEqual(totals, { GBP: 1500, EUR: 250 });
});

test('lead transitions follow new → contacted → qualified; converted is terminal', () => {
  assert.ok(LEAD_TRANSITIONS.new.includes('contacted'));
  assert.ok(LEAD_TRANSITIONS.contacted.includes('qualified'));
  assert.ok(!LEAD_TRANSITIONS.new.includes('qualified'));
  assert.deepEqual(LEAD_TRANSITIONS.converted, []);
  assert.ok(!Object.values(LEAD_TRANSITIONS).some((next) => next.includes('converted')), 'converted only via the convert endpoint');
});

test('role capabilities', () => {
  assert.equal(can('rep', 'deals.write'), true);
  assert.equal(can('rep', 'deals.viewAll'), false);
  assert.equal(can('rep', 'leads.bulkAssign'), false);
  assert.equal(can('manager', 'leads.bulkAssign'), true);
  assert.equal(can('viewer', 'leads.write'), false);
  assert.equal(can('viewer', 'reports.view'), true);
  assert.equal(can('manager', 'members.manage'), false);
  assert.equal(can('owner', 'members.manage'), true);
});

test('deal amounts must be non-negative integer minor units with ISO currency', () => {
  const base = { title: 'X', contactId: 'c', pipelineId: 'p', stageId: 's', ownerId: 'o', currency: 'GBP' };
  assert.equal(createDealSchema.safeParse({ ...base, amountMinor: 1850000 }).success, true);
  assert.equal(createDealSchema.safeParse({ ...base, amountMinor: -1 }).success, false);
  assert.equal(createDealSchema.safeParse({ ...base, amountMinor: 10.5 }).success, false);
  assert.equal(createDealSchema.safeParse({ ...base, amountMinor: 1, currency: 'gbp' }).success, false);
});

test('CSV parser handles quotes, escaped quotes, commas and CRLF', () => {
  const rows = parseCsv('\uFEFFName,Company\r\n"Marsh, Elena","Aurelia ""Interiors"""\r\nTobias,Meridian\n');
  assert.deepEqual(rows, [
    ['Name', 'Company'],
    ['Marsh, Elena', 'Aurelia "Interiors"'],
    ['Tobias', 'Meridian'],
  ]);
});

test('password hashing verifies the right password only', async () => {
  const h = await hashPassword('correct horse 42 battery');
  assert.equal(await verifyPassword('correct horse 42 battery', h), true);
  assert.equal(await verifyPassword('wrong password 42', h), false);
  assert.equal(await verifyPassword('anything', null), false);
});
