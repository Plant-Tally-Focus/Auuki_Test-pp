import { xf } from '../functions.js';

// Fake trainer, heart rate strap and cadence sensor. Open the app with ?sim
const isSimulated = () =>
    new URL(document.location).searchParams.has('sim');

function startSimulator() {
    let target = 0;
    let power = 0;
    let heartRate = 95;

    xf.sub('db:powerTarget', (x) => target = x);

    ['controllable', 'heartRateMonitor', 'speedCadenceSensor'].forEach((device) => {
        xf.dispatch(`ble:${device}:connected`);
        xf.dispatch(`ble:${device}:name`, 'Simulated');
    });

    setInterval(() => {
        const goal = target > 0 ? target : 130;
        power += (goal - power) * 0.25 + (Math.random() - 0.5) * 8;
        heartRate += ((85 + power * 0.33) - heartRate) * 0.01;
        xf.dispatch('power', Math.max(0, Math.round(power)));
        xf.dispatch('heartRate', Math.round(heartRate));
        xf.dispatch('cadence', Math.round(87 + Math.random() * 4));
        xf.dispatch('speed', 8);
    }, 250);
}

export { isSimulated, startSimulator };
