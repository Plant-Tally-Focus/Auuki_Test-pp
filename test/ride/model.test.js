import { formatTime, deviation, nextInterval, profile, progress,
         series, zoneSeconds } from '../../src/ride/model.js';

const workout = {intervals: [
    {duration: 60, steps: [{duration: 60, power: 0.5}]},
    {duration: 120, steps: [{duration: 60, power: 0.5}, {duration: 60, power: 1}]},
]};
const toWatts = (power) => Math.round(power * 200);

test('formatTime', () => {
    expect([0, 65, 3725, -3, undefined].map(formatTime))
        .toEqual(['0:00', '1:05', '1:02:05', '0:00', '0:00']);
});

test('deviation from target', () => {
    expect(deviation(203, 200)).toEqual({position: 53.75, state: 'on', text: 'On target'});
    expect(deviation(180, 200)).toEqual({position: 25, state: 'low', text: '20 W low'});
    expect(deviation(400, 200)).toEqual({position: 100, state: 'high', text: '200 W high'});
    expect(deviation(0, 200).state).toBe('none');
    expect(deviation(150, 0).state).toBe('none');
});

test('next interval', () => {
    const at = (intervalIndex, workoutStatus) =>
          nextInterval({workout, intervalIndex, workoutStatus}, toWatts);
    expect(at(0, 'stopped')).toBe('First: 1:00 at 100 W');
    expect(at(0, 'started')).toBe('Next: 2:00 from 100 to 200 W');
    expect(at(1, 'started')).toBe('Last interval');
    expect(at(1, 'done')).toBe('Workout done');
    expect(nextInterval({}, toWatts)).toBe('');
});

test('profile and progress', () => {
    const bars = profile(workout, toWatts);
    expect(bars.map((b) => b.watts)).toEqual([100, 100, 200]);
    expect(bars[2].x + bars[2].width).toBeCloseTo(1);
    expect(progress({workout, intervalIndex: 1, lapTime: 90, workoutStatus: 'started'})).toBe(0.5);
    expect(progress({workout, intervalIndex: 0, lapTime: 0, workoutStatus: 'stopped'})).toBe(0);
});

test('series skips hrv entries, averages and limits points', () => {
    const records = [];
    for(let i = 0; i < 10; i++) {
        records.push({timestamp: i, power: i, heart_rate: i < 5 ? 0 : 100});
        records.push({time: [1, 2]});
    }
    expect(series(records, 'power', 4).values).toEqual([6, 7, 8, 9]);
    expect(series(records, 'power', 0, 5).values).toEqual([1, 3, 5, 7, 9]);
    expect(series(records, 'heart_rate', 6).values).toEqual([null, 100, 100, 100, 100, 100]);
    expect(series([], 'power').values).toEqual([]);
});

test('zone seconds ignore coasting', () => {
    const records = [{power: 0}, {power: 50}, {power: 150}, {power: 150}, {time: []}];
    expect(zoneSeconds(records, (w) => w > 100 ? 1 : 0).slice(0, 2)).toEqual([1, 2]);
});
