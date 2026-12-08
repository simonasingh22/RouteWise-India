const { describe, it, before, after, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const Route = require('../modules/routes/Route.model');
const Bus = require('../modules/buses/Bus.model');
const Trip = require('../modules/trips/Trip.model');

const app = express();
app.use(express.json());
app.use('/api/trips', require('../modules/trips/trips.routes'));
app.use(require('../middleware/errorHandler'));

const makePopulateQuery = (result) => {
  const query = {
    populate() {
      return query;
    },
    sort() {
      return query;
    },
    skip() {
      return query;
    },
    limit() {
      return Promise.resolve(result);
    },
    then(resolve, reject) {
      return Promise.resolve(result).then(resolve, reject);
    },
  };
  return query;
};

describe('Phase 1B Trip Search & Filter API', () => {
  let server;
  let baseUrl;
  const activeMocks = [];

  before(async () => {
    await new Promise((resolve) => {
      server = app.listen(0, '127.0.0.1', () => {
        const address = server.address();
        baseUrl = `http://127.0.0.1:${address.port}`;
        resolve();
      });
    });
  });

  after(async () => {
    if (server) {
      await new Promise((resolve) => server.close(resolve));
    }
  });

  afterEach(() => {
    while (activeMocks.length > 0) {
      activeMocks.pop().mock.restore();
    }
  });

  it('builds query filters for route, multi-busType, operatorIds, minSeats, maxFare, and timeSlice', async (t) => {
    let capturedRouteQuery;
    let capturedBusQuery;
    let capturedTripQuery;

    activeMocks.push(
      t.mock.method(Route, 'find', (query) => {
        capturedRouteQuery = query;
        return {
          select: async () => [{ _id: '65f123456789abcdef123481' }],
        };
      }),
      t.mock.method(Bus, 'find', (query) => {
        capturedBusQuery = query;
        return {
          select: async () => [{ _id: '65f123456789abcdef123461' }],
        };
      }),
      t.mock.method(Trip, 'find', (query) => {
        capturedTripQuery = query;
        return makePopulateQuery([{ _id: '65f123456789abcdef123471', departureTime: '08:30' }]);
      }),
      t.mock.method(Trip, 'countDocuments', async () => 1)
    );

    const op1 = '65f123456789abcdef123451';
    const op2 = '65f123456789abcdef123452';
    const url = `${baseUrl}/api/trips?sourceCity=Bengaluru&destinationCity=Mysuru&departureDate=2026-12-20&busType=AC%20Sleeper,Volvo%20Multi-Axle&operatorIds=${op1},${op2}&minSeats=3&maxFare=1500&timeSlice=morning,night`;

    const res = await fetch(url);
    const body = await res.json();

    assert.equal(res.status, 200);
    assert.equal(body.data.trips.length, 1);
    assert.equal(body.data.pagination.total, 1);

    assert.equal(capturedRouteQuery.isActive, true);
    assert.ok(capturedRouteQuery.sourceCity instanceof RegExp);
    assert.ok(capturedRouteQuery.destinationCity instanceof RegExp);

    assert.deepEqual(capturedBusQuery.busType, {
      $in: ['AC Sleeper', 'Volvo Multi-Axle'],
    });
    assert.deepEqual(capturedTripQuery.operatorId, { $in: [op1, op2] });
    assert.deepEqual(capturedTripQuery.availableSeats, { $gte: 3 });
    assert.equal(capturedTripQuery.$and.length, 2);
    assert.deepEqual(capturedTripQuery.$and[0], {
      $or: [
        { 'fares.seater': { $gt: 0, $lte: 1500 } },
        { 'fares.seater': 0, 'fares.sleeper': { $lte: 1500 } },
      ],
    });
    assert.equal(capturedTripQuery.$and[1].$or.length, 2);
  });

  it('sorts populated trips by duration_asc and rating with pagination', async (t) => {
    const sampleTrips = [
      {
        _id: 't1',
        departureTime: '07:00',
        routeId: { estimatedDurationMinutes: 360 },
        operatorId: { rating: 4.1 },
      },
      {
        _id: 't2',
        departureTime: '09:00',
        routeId: { estimatedDurationMinutes: 210 },
        operatorId: { rating: 4.8 },
      },
      {
        _id: 't3',
        departureTime: '11:00',
        routeId: { estimatedDurationMinutes: 290 },
        operatorId: { rating: 4.5 },
      },
    ];

    activeMocks.push(
      t.mock.method(Trip, 'find', () => makePopulateQuery([...sampleTrips]))
    );

    const resDuration = await fetch(`${baseUrl}/api/trips?sortBy=duration_asc&page=1&limit=2`);
    const bodyDuration = await resDuration.json();

    assert.equal(resDuration.status, 200);
    assert.deepEqual(
      bodyDuration.data.trips.map((trip) => trip._id),
      ['t2', 't3']
    );
    assert.equal(bodyDuration.data.pagination.total, 3);
    assert.equal(bodyDuration.data.pagination.pages, 2);

    const resRating = await fetch(`${baseUrl}/api/trips?sortBy=rating`);
    const bodyRating = await resRating.json();
    assert.equal(resRating.status, 200);
    assert.deepEqual(
      bodyRating.data.trips.map((trip) => trip._id),
      ['t2', 't3', 't1']
    );
  });

  it('rejects invalid busType, timeSlice, minSeats, minFare > maxFare, and sortBy parameters with 400', async () => {
    const invalidUrls = [
      `${baseUrl}/api/trips?busType=Hovercraft`,
      `${baseUrl}/api/trips?timeSlice=midnight`,
      `${baseUrl}/api/trips?minSeats=0`,
      `${baseUrl}/api/trips?minFare=2000&maxFare=1000`,
      `${baseUrl}/api/trips?sortBy=fastest_ever`,
    ];

    for (const url of invalidUrls) {
      const res = await fetch(url);
      assert.equal(res.status, 400, `Expected 400 for ${url}`);
    }
  });
});
