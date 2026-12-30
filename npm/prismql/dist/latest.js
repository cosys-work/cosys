/**
 * An answer that is kept current, taken once or for as long as someone looks.
 *
 * @module
 */
/** Where libraries look for an observable. */
const OBSERVABLE = (Symbol.observable ??
    '@@observable');
/**
 * The current versions, as a promise or as a stream of them:
 *
 * - `await latest` reads once.
 * - `latest.subscribe(next)` calls `next` with the answer now and with each one that differs from the last. Libraries
 *   that take an observable take this.
 * - `for await (const answer of latest)` is the same in a loop, and ends with it.
 *
 * Nothing is read before one of these is asked for. When changes come faster than they are read, those in between
 * are passed over, since only the newest answer is the latest. An async function that returns one gives its first
 * answer, as with any promise, so hand it on from a plain function.
 */
export class Latest {
    read;
    watch;
    textOf;
    once;
    /** @param watch calls back after each change, and gives a function that stops it. */
    constructor(read, watch, 
    /** Two answers with one text are the same to a subscriber. */
    textOf = (value) => JSON.stringify(value)) {
        this.read = read;
        this.watch = watch;
        this.textOf = textOf;
    }
    then(done, failed) {
        this.once ??= this.read();
        return this.once.then(done, failed);
    }
    subscribe(to) {
        const observer = typeof to === 'function' ? { next: to } : to;
        let [changed, reading, over] = [true, false, false];
        let last;
        let stop = () => undefined;
        const end = () => {
            if (over)
                return;
            over = true;
            stop();
        };
        const run = async () => {
            if (reading)
                return;
            reading = true;
            while (changed && !over) {
                changed = false;
                let value;
                try {
                    value = await this.read();
                }
                catch (why) {
                    // One that unsubscribed in the meantime is told nothing.
                    if (over)
                        return;
                    end();
                    if (!observer.error)
                        throw why;
                    observer.error(why);
                    return;
                }
                const text = this.textOf(value);
                if (over || text === last)
                    continue;
                last = text;
                try {
                    observer.next?.(value);
                }
                catch (why) {
                    end();
                    throw why;
                }
            }
            reading = false;
        };
        // Before the first read, so that a change during it is not missed.
        stop = this.watch(() => {
            changed = true;
            void run();
        });
        void run();
        return { unsubscribe: end };
    }
    [OBSERVABLE]() {
        return this;
    }
    async *[Symbol.asyncIterator]() {
        let newest;
        let wake = () => undefined;
        const has = (x) => {
            newest = x;
            wake();
        };
        const { unsubscribe } = this.subscribe({
            next: (value) => has({ value }),
            error: (why) => has({ why }),
        });
        try {
            for (;;) {
                if (!newest)
                    await new Promise((go) => (wake = go));
                const now = newest;
                newest = undefined;
                if ('why' in now)
                    throw now.why;
                yield now.value;
            }
        }
        finally {
            unsubscribe();
        }
    }
}
