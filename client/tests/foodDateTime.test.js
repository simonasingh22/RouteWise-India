import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { formatFoodDateTimeLabel, formatFoodTripDeparture } from '../src/utils/foodDateTime.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const CLIENT_SRC_DIR = path.resolve(__dirname, '../src');

const OVERNIGHT_TIMESTAMP = '2027-01-15T22:30:00.000Z';
const EXPECTED_LABEL = '16 Jan 2027, 04:00 AM IST';
const TRIP_DATE_UTC_MIDNIGHT = '2027-01-15T00:00:00.000Z';
const EXPECTED_TRIP_DEPARTURE = '15 Jan 2027 · 21:30 IST';

describe('food timestamp formatting', () => {
  it('converts an overnight UTC timestamp to the correct IST calendar date and time', () => {
    assert.equal(formatFoodDateTimeLabel(OVERNIGHT_TIMESTAMP), EXPECTED_LABEL);
  });

  it('is independent of the host timezone', () => {
    const moduleUrl = new URL('../src/utils/foodDateTime.js', import.meta.url).href;
    const script = `import { formatFoodDateTimeLabel, formatFoodTripDeparture } from ${JSON.stringify(moduleUrl)}; process.stdout.write(JSON.stringify([formatFoodDateTimeLabel('${OVERNIGHT_TIMESTAMP}'), formatFoodTripDeparture('${TRIP_DATE_UTC_MIDNIGHT}', '21:30')]));`;

    for (const timezone of ['UTC', 'America/Los_Angeles']) {
      const result = spawnSync(process.execPath, ['--input-type=module', '--eval', script], {
        encoding: 'utf8',
        env: { ...process.env, TZ: timezone },
      });

      assert.equal(result.status, 0, result.stderr);
      assert.deepEqual(JSON.parse(result.stdout), [EXPECTED_LABEL, EXPECTED_TRIP_DEPARTURE]);
    }
  });

  it('uses the supplied fallback for missing or invalid timestamps', () => {
    assert.equal(formatFoodDateTimeLabel(null, 'Unavailable'), 'Unavailable');
    assert.equal(formatFoodDateTimeLabel('not-a-timestamp', 'Time unavailable'), 'Time unavailable');
  });

  it('formats date-only trip departure consistently without interpreting UTC midnight as departure time', () => {
    assert.equal(
      formatFoodTripDeparture(TRIP_DATE_UTC_MIDNIGHT, '21:30'),
      EXPECTED_TRIP_DEPARTURE
    );
    assert.equal(formatFoodTripDeparture('2027-01-15', '21:30'), EXPECTED_TRIP_DEPARTURE);
    assert.equal(formatFoodTripDeparture('2027-01-15', ''), '15 Jan 2027');
    assert.equal(formatFoodTripDeparture(null, '21:30', 'Date unavailable'), 'Date unavailable · 21:30 IST');
    assert.equal(formatFoodTripDeparture(null, '', 'Date unavailable'), 'Date unavailable');

    const listSrc = fs.readFileSync(
      path.join(CLIENT_SRC_DIR, 'components/admin/food/ManagedFoodOrdersList.jsx'),
      'utf8'
    );
    const detailsSrc = fs.readFileSync(
      path.join(CLIENT_SRC_DIR, 'components/admin/food/ManagedFoodOrderDetails.jsx'),
      'utf8'
    );
    assert.ok(listSrc.includes('formatFoodTripDeparture('));
    assert.ok(detailsSrc.includes('formatFoodTripDeparture('));
  });
});
