import { xf } from '../functions.js';

// Talks to helper/server.py, the small program on this PC that serves the app
// and holds the intervals.icu key and the Garmin login.

async function status() {
    try {
        const response = await fetch('/api/helper/status');
        if(response.ok) return await response.json();
    } catch(error) {
        console.log(':helper :offline', error);
    }
    return {online: false, intervals: false, garmin: false, autoUpload: []};
}

// 'intervals' | 'garmin' | 'local' -> an object with the uploadWorkout method
// that models.activity expects. 'local' only keeps the file on this PC.
function Uploader(service) {
    async function uploadWorkout(record) {
        const params = new URLSearchParams({
            id: record.id,
            timestamp: record.summary.timestamp,
            name: record.summary.name,
        });
        try {
            const response = await fetch(`/api/upload/${service}?${params}`, {
                method: 'POST',
                headers: {'Content-Type': 'application/octet-stream'},
                body: record.blob,
            });
            if(response.ok) return ':success';
            const body = await response.json();
            xf.dispatch('ride:upload:error', {service, message: body.error});
        } catch(error) {
            xf.dispatch('ride:upload:error', {
                service, message: 'The helper window is closed. Run start.bat, then upload again.',
            });
        }
        return ':fail';
    }
    return Object.freeze({uploadWorkout});
}

export { status, Uploader };
