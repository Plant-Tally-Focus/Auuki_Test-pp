import { models } from '../models/models.js';

// Browsers slow page timers down to once a minute in a tab that has been in the
// background for a while, which is exactly where Auuki is while the overlay sits
// on top of a video. Worker timers are not slowed down, so the 1 and 3 second
// power averages (which feed the recording) are driven from one.
function startBackgroundTimer() {
    const worker = new Worker(new URL('../timer.js', import.meta.url), {type: 'module'});
    clearInterval(models.power1s.intervalId);
    clearInterval(models.power3s.intervalId);

    let count = 0;
    worker.addEventListener('message', () => {
        count += 1;
        models.power1s.onInterval();
        if(count % 3 === 0) models.power3s.onInterval();
    });
    worker.postMessage('start');
}

export { startBackgroundTimer };
