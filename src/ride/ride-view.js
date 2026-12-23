import { xf, exists, escapeHtml } from '../functions.js';
import { db } from '../db.js';
import { models } from '../models/models.js';
import { ControlMode } from '../ble/enums.js';
import * as helper from '../models/helper.js';
import { isSimulated, startSimulator } from './simulator.js';
import { startBackgroundTimer } from './background-timer.js';
import { ZONES, formatTime, formatNumber, deviation, nextInterval,
         profile, progress, series, zoneSeconds } from './model.js';

const VIEWS = ['focus', 'data', 'overlay', 'classic'];
const DEVICES = {
    controllable: 'Trainer',
    heartRateMonitor: 'Heart rate',
    speedCadenceSensor: 'Cadence',
};
const SERVICES = {intervals: 'intervals.icu', garmin: 'Garmin', local: 'this PC'};
const MIN_UPLOAD_SECONDS = 60;

// What +/- and the big target number act on in each trainer mode
const TARGETS = {
    [ControlMode.erg]:        {event: 'power-target',      text: () => `${db.powerTarget} W`},
    [ControlMode.sim]:        {event: 'slope-target',      text: () => `${db.slopeTarget} %`},
    [ControlMode.resistance]: {event: 'resistance-target', text: () => `${db.resistanceTarget} %`},
};

const toWatts = (power) => models.ftp.toAbsolute(power, db.ftp);

const beam = `
    <div class="beam" aria-hidden="true">
        <div class="beam-zone"></div>
        <div class="beam-marker" data-beam></div>
    </div>`;

const stepper = `
    <span class="stepper">
        <button data-do="dec" aria-label="Lower target">−</button>
        <button data-do="inc" aria-label="Raise target">+</button>
    </span>`;

const profileGraph = `
    <figure class="profile" aria-label="Workout profile">
        <svg data-profile viewBox="0 0 1000 100" preserveAspectRatio="none"></svg>
        <div class="profile-cursor" data-cursor></div>
    </figure>`;

const number = (label, field, unit = '') => `
    <div class="number">
        <span class="number-label" ${field === 'interval' ? 'data-f="intervalLabel"' : ''}>${label}</span>
        <span class="number-value"><b data-f="${field}">–</b>${unit ? `<small>${unit}</small>` : ''}</span>
    </div>`;

const chart = (key, title, unit) => `
    <figure class="chart" data-chart="${key}">
        <figcaption>${title}</figcaption>
        <div class="chart-plot">
            <svg viewBox="0 0 1000 200" preserveAspectRatio="none"></svg>
            <span class="chart-max"></span><span class="chart-min"></span>
            <div class="chart-hair" hidden></div>
            <output class="chart-tip" data-unit="${unit}" hidden></output>
        </div>
    </figure>`;

const template = `
    <header class="ride-top">
        <nav class="ride-views" aria-label="View">
            ${VIEWS.map((view, i) => `
                <button data-view="${view}" title="Key ${i + 1}">
                    ${view[0].toUpperCase() + view.slice(1)}</button>`).join('')}
        </nav>
        <div class="ride-devices">
            ${Object.entries(DEVICES).map(([id, name]) => `
                <button data-device="${id}" data-state="off">
                    <span>${name}</span> <em>Connect</em></button>`).join('')}
        </div>
    </header>
    <p class="ride-message" data-message role="status" hidden></p>
    <main>
        <section class="view-focus">
            <div class="focus-main">
                <div class="focus-power"><b data-f="power">–</b><small>W</small></div>
                ${beam}
                <div class="focus-target">
                    <span>Target <b data-f="target">–</b></span>
                    ${stepper}
                    <span class="focus-state" data-f="state"></span>
                </div>
            </div>
            <div class="focus-side">
                ${number('Heart rate', 'heartRate', 'bpm')}
                ${number('Interval left', 'interval')}
                ${number('Cadence', 'cadence', 'rpm')}
            </div>
            <p class="ride-next" data-f="next"></p>
        </section>

        <section class="view-data">
            <div class="numbers">
                ${number('Power', 'power', 'W')}
                <div class="number">
                    <span class="number-label">Target ${stepper}</span>
                    <span class="number-value"><b data-f="target">–</b></span>
                </div>
                ${number('Heart rate', 'heartRate', 'bpm')}
                ${number('Cadence', 'cadence', 'rpm')}
                ${number('Interval left', 'interval')}
                ${number('Elapsed', 'elapsed')}
                ${number('Average power', 'powerAvg', 'W')}
                ${number('Average heart rate', 'heartRateAvg', 'bpm')}
            </div>
            <div class="data-charts">
                <div class="chart-range">
                    <button data-range="600">Last 10 minutes</button>
                    <button data-range="0">Whole ride</button>
                </div>
                ${chart('power', 'Power (W)', 'W')}
                ${chart('heart_rate', 'Heart rate (bpm)', 'bpm')}
            </div>
            <div class="data-tables">
                <h2>Time in zone</h2>
                <div class="zones" data-zones></div>
                <h2>Laps</h2>
                <table>
                    <thead><tr><th>Lap</th><th>Time</th><th>W</th><th>bpm</th><th>rpm</th></tr></thead>
                    <tbody data-laps></tbody>
                </table>
            </div>
        </section>

        <section class="view-overlay">
            <p>A small bar that stays on top of Netflix, YouTube or any other window.
               Keep this tab open while you ride.</p>
            <button class="ride-primary" data-do="overlay" data-f="overlayButton">Open overlay</button>
            <p class="ride-next" data-f="next"></p>
        </section>
    </main>
    ${profileGraph}`;

const overlayTemplate = `
    <div class="bar">
        <div class="bar-power"><b data-f="power">–</b><small>W</small></div>
        <div class="bar-target">
            <span>Target <b data-f="target">–</b></span>${stepper}
            ${beam}
        </div>
        ${number('Heart rate', 'heartRate')}
        ${number('Cadence', 'cadence')}
        ${number('Interval left', 'interval')}
        <button data-do="toggle" data-f="toggle">Start</button>
    </div>
    ${profileGraph}`;

class RideView extends HTMLElement {
    connectedCallback() {
        this.classList.add('ride');
        this.innerHTML = template;
        this.range = 600;
        this.overlay = null;
        this.helper = {online: false, intervals: false, garmin: false, autoUpload: []};
        this.roots = [this];

        this.listen(this);
        this.addEventListener('pointermove', (e) => this.onChartHover(e));
        this.addEventListener('pointerout', () => this.hideTips());
        window.addEventListener('keydown', (e) => this.onKey(e));

        this.setView(VIEWS.includes(localStorage.getItem('ride-view')) ?
                     localStorage.getItem('ride-view') : 'focus');
        this.setRange(600);
        this.subscribe();
        this.renderAll();
        // The bar with the ride controls grows with the window
        const dock = document.querySelector('.fixed-bottom');
        new ResizeObserver(() => document.body.style.setProperty(
            '--dock-height', `${dock.offsetHeight}px`)).observe(dock);
        startBackgroundTimer();
        this.start();
    }

    subscribe() {
        ['power1s', 'heartRate', 'cadence', 'powerTarget', 'slopeTarget',
         'resistanceTarget', 'mode', 'lapTime', 'watchStatus', 'workoutStatus',
         'intervalIndex',
        ].forEach((prop) => xf.sub(`db:${prop}`, () => this.renderNumbers()));

        ['workout', 'ftp'].forEach((prop) => xf.sub(`db:${prop}`, () => {
            this.roots.forEach((root) => this.renderProfile(root));
            this.renderNumbers();
        }));

        xf.sub('watch:elapsed', () => { if(this.view === 'data') this.renderData(); });
        xf.sub('watch:lap', () => { if(this.view === 'data') this.renderData(); });

        Object.keys(DEVICES).forEach((id) => {
            xf.sub(`ble:${id}:connected`, () => this.renderDevice(id, 'on'));
            xf.sub(`ble:${id}:connecting`, () => this.renderDevice(id, 'busy'));
            xf.sub(`ble:${id}:disconnected`, () => this.renderDevice(id, 'off'));
        });

        // The D100 reports a made up cadence of about 30 rpm. Once there is a
        // real sensor use that, Auuki remembers the choice.
        xf.sub('ble:speedCadenceSensor:connected', () =>
            xf.dispatch('sources', {cadence: 'ble:speedCadenceSensor'}));

        xf.sub('activity:add', (activity) => this.onRideSaved(activity));
        // Overwrite the crash backup, or a finished ride could come back as an open one
        xf.sub('activity:save:success', () => setTimeout(() => models.session.backup(db)));
        xf.sub('activity:save:fail', () =>
            this.message('The ride could not be saved as a file. Keep this tab open, the data is still in it.'));
        xf.sub('ride:upload:error', ({service, message}) =>
            this.message(`Upload to ${SERVICES[service]} failed. ${message}`));
    }

    async start() {
        // db.js first restores an interrupted ride, if there is one
        await new Promise((resolve) => {
            xf.sub('session:restore', resolve, {once: true});
            setTimeout(resolve, 3000);
        });
        this.renderAll();

        if(isSimulated()) {
            startSimulator();
            this.message('Simulated trainer. Nothing gets uploaded.');
        }

        this.helper = await helper.status();
        // Loading selects today's workout, never do that in the middle of a ride
        if(this.helper.intervals && !(db.elapsed > 0)) {
            await models.planned.getAthlete('intervals');
            await models.planned.wod('intervals');
        }
    }

    async onRideSaved({id, duration}) {
        if(isSimulated()) {
            this.message('Simulated ride saved in the app. Nothing was uploaded.');
            return;
        }
        if(duration < MIN_UPLOAD_SECONDS) {
            this.message('Ride under a minute, so it was not uploaded.');
            return;
        }
        this.message('Saving ride…');
        // Ask again, the helper may have been started or set up since
        this.helper = await helper.status();
        if(!this.helper.online) {
            this.message('Ride saved in the browser only. Run start.bat, then upload it under Workouts.');
            return;
        }

        // Keep a file on disk first, whatever happens to the uploads
        const targets = ['local', ...this.helper.autoUpload];
        const done = [];
        const problems = [];
        const onError = ({service, message}) =>
            problems.push(`${SERVICES[service]} failed: ${message}`);
        const listening = new AbortController();
        xf.sub('ride:upload:error', onError, {signal: listening.signal});
        for(const service of targets) {
            const ok = await models.activity.upload(service, id);
            if(ok) done.push(SERVICES[service]);
        }
        listening.abort();
        const saved = done.length > 0 ? `Ride saved to ${done.join(', ')}.` : 'Ride saved in the browser only.';
        this.message([saved, ...problems].join(' '));
    }

    // Input

    listen(root) {
        root.addEventListener('click', (e) => {
            const button = e.target.closest('button');
            if(!button) return;
            const {view, device, range, do: action} = button.dataset;
            if(view) this.setView(view);
            if(device) xf.dispatch(`ui:ble:${device}:switch`);
            if(range) this.setRange(Number(range));
            if(action === 'inc' || action === 'dec') {
                xf.dispatch(`ui:${TARGETS[db.mode].event}-${action}`);
            }
            if(action === 'overlay') this.toggleOverlay();
            if(action === 'toggle') xf.dispatch('key:space');
            // otherwise the space bar presses the button again instead of pausing
            button.blur();
        });
    }

    onKey(e) {
        if(e.ctrlKey || e.altKey || e.metaKey || e.shiftKey) return;
        if(db.page !== 'home' || e.target.closest?.('input, textarea, select')) return;
        const view = VIEWS[Number(e.key) - 1];
        if(view) this.setView(view);
    }

    setView(view) {
        this.view = view;
        this.dataset.view = view;
        document.body.classList.toggle('ride-on', view !== 'classic');
        localStorage.setItem('ride-view', view);
        this.querySelectorAll('[data-view]').forEach((b) =>
            b.setAttribute('aria-pressed', b.dataset.view === view));
        if(view === 'data') this.renderData();
        // the classic graphs measure themselves, which only works while visible
        if(view === 'classic') window.dispatchEvent(new Event('resize'));
    }

    setRange(range) {
        this.range = range;
        this.querySelectorAll('[data-range]').forEach((b) =>
            b.setAttribute('aria-pressed', Number(b.dataset.range) === range));
        this.renderData();
    }

    // Overlay

    async toggleOverlay() {
        if(this.overlay) {
            this.overlay.close();
            return;
        }
        if(!('documentPictureInPicture' in window)) {
            this.message('This browser cannot open the overlay. Use Chrome or Edge, version 116 or newer.');
            return;
        }
        const overlay = await window.documentPictureInPicture.requestWindow({
            width: 840, height: 120,
        });
        const css = document.querySelector('link[data-ride-css]').cloneNode();
        css.href = document.querySelector('link[data-ride-css]').href;
        overlay.document.head.append(css);
        overlay.document.title = 'Auuki';
        overlay.document.body.className = 'ride ride-overlay';
        overlay.document.body.innerHTML = overlayTemplate;

        this.overlay = overlay;
        this.roots = [this, overlay.document.body];
        this.listen(overlay.document.body);
        overlay.addEventListener('pagehide', () => {
            this.overlay = null;
            this.roots = [this];
            this.renderNumbers();
        });
        this.renderProfile(overlay.document.body);
        this.renderNumbers();
    }

    // Output

    message(text) {
        const el = this.querySelector('[data-message]');
        el.textContent = text;
        el.hidden = false;
    }

    renderAll() {
        this.roots.forEach((root) => this.renderProfile(root));
        this.renderNumbers();
        this.renderData();
    }

    renderDevice(id, state) {
        const button = this.querySelector(`[data-device="${id}"]`);
        const lost = state === 'off' && button.dataset.state === 'on' && db.watchStatus === 'started';
        button.dataset.state = lost ? 'lost' : state;
        button.querySelector('em').textContent =
            {on: 'Connected', busy: 'Connecting…', off: 'Connect', lost: 'Lost, reconnect'}[button.dataset.state];
    }

    renderNumbers() {
        const erg = db.mode === ControlMode.erg;
        const inWorkout = db.workoutStatus === 'started';
        const gap = deviation(db.power1s, erg ? db.powerTarget : 0);

        const text = {
            power: formatNumber(db.power1s),
            target: erg && !(db.powerTarget > 0) ? '–' : (TARGETS[db.mode]?.text() ?? '–'),
            state: gap.text,
            heartRate: formatNumber(db.heartRate),
            cadence: formatNumber(db.cadence),
            interval: formatTime(db.lapTime),
            intervalLabel: inWorkout ? 'Interval left' : 'Lap time',
            elapsed: formatTime(db.elapsed),
            powerAvg: formatNumber(db.powerAvg),
            heartRateAvg: formatNumber(db.heartRateAvg),
            next: nextInterval(db, toWatts),
            toggle: db.watchStatus === 'started' ? 'Pause' : 'Start',
            overlayButton: this.overlay ? 'Close overlay' : 'Open overlay',
        };

        this.roots.forEach((root) => {
            root.querySelectorAll('[data-f]').forEach((el) => {
                const value = text[el.dataset.f];
                if(el.textContent !== value) el.textContent = value;
            });
            root.querySelectorAll('[data-beam]').forEach((el) => {
                el.style.left = `${gap.position}%`;
                el.dataset.state = gap.state;
            });
            const cursor = root.querySelector('[data-cursor]');
            cursor.style.width = `${progress(db) * 100}%`;
        });
    }

    renderProfile(root) {
        const bars = profile(db.workout, toWatts);
        const top = Math.max(db.ftp * 1.2, ...bars.map((b) => b.watts));
        root.querySelector('[data-profile]').innerHTML = bars.map((b) => {
            const height = Math.max(4, b.watts / top * 100);
            const zone = models.ftp.powerToZone(b.watts, db.ftp).index + 1;
            return `<rect class="z${zone}" x="${(b.x * 1000).toFixed(2)}" y="${(100 - height).toFixed(2)}"
                width="${(b.width * 1000).toFixed(2)}" height="${height.toFixed(2)}"/>`;
        }).join('');
    }

    renderData() {
        this.renderChart('power');
        this.renderChart('heart_rate');

        const weights = zoneSeconds(db.records, (w) => models.ftp.powerToZone(w, db.ftp).index);
        const total = weights.reduce((a, b) => a + b, 0);
        this.querySelector('[data-zones]').innerHTML = ZONES.map((name, i) => `
            <span>${name}</span>
            <div><i class="z${i + 1}" style="width:${total ? weights[i] / total * 100 : 0}%"></i></div>
            <span>${formatTime(weights[i])}</span>`).join('');

        this.querySelector('[data-laps]').innerHTML = db.laps.map((lap, i) => `
            <tr><td>${i + 1}</td><td>${formatTime(lap.totalElapsedTime)}</td>
            <td>${formatNumber(lap.avgPower)}</td><td>${formatNumber(lap.avgHeartRate)}</td>
            <td>${formatNumber(lap.avgCadence)}</td></tr>`).reverse().join('') ||
            '<tr><td colspan="5">No laps yet</td></tr>';
    }

    renderChart(key) {
        const el = this.querySelector(`[data-chart="${key}"]`);
        const data = series(db.records, key, this.range);
        el.data = data;
        const present = data.values.filter((v) => v !== null);
        const svg = el.querySelector('svg');
        if(present.length < 2) {
            svg.innerHTML = '';
            el.querySelector('.chart-max').textContent = 'Appears once you ride';
            el.querySelector('.chart-min').textContent = '';
            return;
        }
        // power starts at zero, heart rate zooms in on the range that is used
        const step = key === 'power' ? 50 : 10;
        const min = key === 'power' ? 0 : Math.floor((Math.min(...present) - 3) / step) * step;
        const max = Math.ceil((Math.max(...present) + 3) / step) * step;
        el.scale = {min, max};

        let pen = 'M';
        const last = data.values.length - 1;
        const path = data.values.map((v, i) => {
            if(v === null) { pen = 'M'; return ''; }
            const point = `${pen}${(i / last * 1000).toFixed(1)} ${(200 - (v - min) / (max - min) * 200).toFixed(1)}`;
            pen = 'L';
            return point;
        }).join('');
        svg.innerHTML = `<path d="M0 100H1000" class="chart-grid"/><path d="${path}" class="chart-line"/>`;
        el.querySelector('.chart-max').textContent = max;
        el.querySelector('.chart-min').textContent = min;
    }

    onChartHover(e) {
        const plot = e.target.closest?.('.chart-plot');
        this.hideTips();
        if(!plot) return;
        const { data } = plot.parentElement;
        if(!data || data.values.length < 2) return;
        const box = plot.getBoundingClientRect();
        const share = Math.max(0, Math.min(1, (e.clientX - box.left) / box.width));
        const index = Math.round(share * (data.values.length - 1));
        const value = data.values[index];
        if(!exists(value)) return;
        const ago = (data.values.length - 1 - index) * data.secondsPerPoint;
        const tip = plot.querySelector('.chart-tip');
        const hair = plot.querySelector('.chart-hair');
        tip.textContent = `${value} ${escapeHtml(tip.dataset.unit)}, ${ago ? `${formatTime(ago)} ago` : 'now'}`;
        tip.style.left = `${Math.min(80, share * 100)}%`;
        hair.style.left = `${share * 100}%`;
        tip.hidden = hair.hidden = false;
    }

    hideTips() {
        this.querySelectorAll('.chart-tip, .chart-hair').forEach((el) => el.hidden = true);
    }
}

customElements.define('ride-view', RideView);
