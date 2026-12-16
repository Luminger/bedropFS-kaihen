let verboseLogging = false;

export function setVerboseLogging(enabled) {
    const previous = verboseLogging;
    verboseLogging = enabled === true;
    return previous;
}

export function isVerboseLogging() {
    return verboseLogging;
}

export function log(message) {
    /*
     * The runner's log wrapper forwards the line over its socket synchronously and then
     * returns a promise that resolves on the next display frame. Awaiting that promise on
     * every line turns each log into a frame-long pause while the live game keeps moving
     * the fsp-srv heap. Fire it, absorb any late rejection, and return immediately so
     * logging never gates the exploit timeline.
     */
    const pending = globalThis.log(message);

    if (pending && typeof pending.then === "function" &&
        typeof pending.catch === "function") {
        pending.catch(() => {});
    }

    return Promise.resolve();
}

export async function logMilestone(message) {
    log(message);
}

export async function verboseLog(message) {
    if (!verboseLogging || !message) {
        return;
    }

    await log(message);
}
