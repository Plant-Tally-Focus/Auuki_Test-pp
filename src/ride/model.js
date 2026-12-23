// Pure helpers behind the ride screen. No DOM and no events here.

const ZONES = ['Z1', 'Z2', 'Z3', 'Z4', 'Z5', 'Z6', 'Z7'];

function formatTime(seconds) {
    const s = Math.max(0, Math.round(Number(seconds) || 0));
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    const ss = String(s % 60).padStart(2, '0');
    return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${ss}` : `${m}:${ss}`;
}

// A sensor that is silent or not connected reads 0, show it as missing.
function formatNumber(value) {
    return value > 0 ? String(Math.round(value)) : '–';
}

// Where the rider is relative to the target.
// position: 0 (20% or more below) .. 50 (spot on) .. 100 (20% or more above)
function deviation(power, target) {
    if(!(target > 0) || !(power > 0)) {
        return {position: 50, state: 'none', text: ''};
    }
    const diff = Math.round(power - target);
    const ratio = (power - target) / target;
    const position = 50 + Math.max(-1, Math.min(1, ratio / 0.2)) * 50;
    // 5%, but never tighter than 5 W
    if(Math.abs(diff) <= Math.max(5, target * 0.05)) {
        return {position, state: 'on', text: 'On target'};
    }
    return diff < 0 ?
        {position, state: 'low', text: `${-diff} W low`} :
        {position, state: 'high', text: `${diff} W high`};
}

function describeInterval(interval, toWatts) {
    const steps = interval?.steps ?? [];
    if(steps.length === 0) return '';
    const time = formatTime(interval.duration);
    const first = steps[0];
    const last = steps[steps.length - 1];
    if(first.power === undefined || first.power === null) return time;
    const from = toWatts(first.power);
    const to = toWatts(last.power ?? first.power);
    return from === to ? `${time} at ${from} W` : `${time} from ${from} to ${to} W`;
}

function nextInterval({workout, intervalIndex, workoutStatus}, toWatts) {
    const intervals = workout?.intervals ?? [];
    if(intervals.length === 0) return '';
    if(workoutStatus === 'done') return 'Workout done';
    if(workoutStatus !== 'started') {
        return `First: ${describeInterval(intervals[0], toWatts)}`;
    }
    const next = intervals[intervalIndex + 1];
    return next ? `Next: ${describeInterval(next, toWatts)}` : 'Last interval';
}

// -> [{x, width, watts}] with x and width as a share of the whole workout
function profile(workout, toWatts) {
    const steps = (workout?.intervals ?? []).flatMap((i) => i.steps ?? [])
          .filter((s) => s.duration > 0);
    const total = steps.reduce((sum, s) => sum + s.duration, 0);
    let x = 0;
    return steps.map((s) => {
        const width = s.duration / total;
        const bar = {x, width, watts: toWatts(s.power ?? 0) || 0};
        x += width;
        return bar;
    });
}

// Share of the workout that is behind the rider, 0..1
function progress({workout, intervalIndex, lapTime, workoutStatus}) {
    if(workoutStatus === 'done') return 1;
    if(workoutStatus !== 'started') return 0;
    const intervals = workout?.intervals ?? [];
    const total = intervals.reduce((sum, i) => sum + (i.duration ?? 0), 0);
    if(total === 0) return 0;
    const before = intervals.slice(0, intervalIndex)
          .reduce((sum, i) => sum + (i.duration ?? 0), 0);
    const inside = (intervals[intervalIndex]?.duration ?? 0) - lapTime;
    return Math.max(0, Math.min(1, (before + inside) / total));
}

// The record list also holds heart rate variability entries without a timestamp.
// seconds = 0 means the whole ride.
function series(records, key, seconds = 0, maxPoints = 300) {
    let points = records.filter((r) => r.timestamp !== undefined);
    if(seconds > 0) points = points.slice(-seconds);
    const size = Math.max(1, Math.ceil(points.length / maxPoints));
    const out = [];
    for(let i = 0; i < points.length; i += size) {
        const values = points.slice(i, i + size)
              .map((r) => r[key]).filter((v) => key === 'power' || v > 0);
        out.push(values.length === 0 ? null :
                 Math.round(values.reduce((a, b) => a + b, 0) / values.length));
    }
    return {values: out, secondsPerPoint: size, seconds: points.length};
}

// One record per second -> seconds in each zone, coasting does not count
function zoneSeconds(records, toZoneIndex) {
    const seconds = ZONES.map(() => 0);
    records.forEach((r) => { if(r.power > 0) seconds[toZoneIndex(r.power)] += 1; });
    return seconds;
}

export {
    ZONES,
    formatTime,
    formatNumber,
    deviation,
    describeInterval,
    nextInterval,
    profile,
    progress,
    series,
    zoneSeconds,
};
