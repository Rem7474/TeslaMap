import test from 'node:test';
import assert from 'node:assert/strict';
import '../web/static/js/motion.js';

const { createTracker, routeAhead, shortestTurn, splitTrack, sunPosition } = globalThis.TMMotion;

test('shortestTurn takes the short way across north', () => {
  assert.equal(shortestTurn(350, 10), 20);
  assert.equal(shortestTurn(10, 350), -20);
});

test('updates arriving before the end of a move never rewind the heading', () => {
  const tracker = createTracker();
  tracker.setTarget(48, 2, 0, 0);
  let now = 0;
  let previous = 0;
  // The car keeps receiving new positions, faster than each animation completes
  for (let i = 1; i <= 8; i++) {
    now += 500;
    tracker.setTarget(48 + i * 1e-4, 2, 90, now);
    for (let t = now; t < now + 500; t += 100) {
      const { heading } = tracker.sample(t);
      assert.ok(heading >= previous - 1e-9, `heading went back from ${previous} to ${heading}`);
      previous = heading;
    }
  }
  assert.ok(previous > 80, `the car should be nearly facing east, got ${previous}`);
});

test('a repeated snapshot does not restart the move', () => {
  const tracker = createTracker();
  tracker.setTarget(48, 2, 0, 0);
  tracker.setTarget(48.001, 2, 30, 2000);
  const repeat = tracker.setTarget(48.001, 2, 30, 2500);
  assert.equal(repeat.changed, false);
  assert.equal(tracker.sample(4000).done, true);
});

test('a jump across the map is not animated', () => {
  const tracker = createTracker();
  tracker.setTarget(48, 2, 0, 0);
  assert.equal(tracker.setTarget(43, 5, 180, 1000).snapped, true);
  assert.deepEqual(tracker.sample(1000), { lat: 43, lon: 5, heading: 180, done: true });
});

test('routeAhead finds the next point in front of the car', () => {
  const route = [[48, 2], [48.01, 2], [48.02, 2], [48.03, 2]];
  assert.deepEqual(routeAhead({ lat: 48.015, lon: 2 }, route, -1), { index: 1, next: 2 });
  // after a reset of the trip, the start of the route is found again
  assert.deepEqual(routeAhead({ lat: 48.001, lon: 2 }, route, 2), { index: 0, next: 1 });
});

test('splitTrack breaks the path across large jumps without bridging them', () => {
  const track = [
    [45.9000, 6.1300],
    [45.9005, 6.1305],
    // ~1.5 km jump (e.g. safe zone crossing or separate trip)
    [45.9150, 6.1400],
    [45.9155, 6.1405]
  ];
  const segments = splitTrack(track, 500);
  assert.equal(segments.length, 2);
  assert.equal(segments[0].length, 2);
  assert.equal(segments[1].length, 2);
});

test('sunPosition gives a high southern sun at summer noon and a set sun at midnight', () => {
  const noon = sunPosition(Date.UTC(2026, 5, 21, 12), 48.85, 2.35);
  assert.ok(noon.elevation > 60 && noon.elevation < 66, `elevation ${noon.elevation}`);
  assert.ok(Math.abs(noon.azimuth - 180) < 10, `azimuth ${noon.azimuth}`);
  assert.ok(sunPosition(Date.UTC(2026, 5, 21, 0), 48.85, 2.35).elevation < 0);
});
