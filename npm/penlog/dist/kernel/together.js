/**
 * Work that arrives while other work is under way is done together in the next round, so many small
 * writes share one trip to the disk. Nothing waits when nothing else is going on.
 */
export class Together {
    round;
    most;
    waiting = [];
    running = false;
    /**
     * `round` gives one result for each item, in order, and an `Error` for one that failed alone. When it
     * throws, every item of the round failed.
     */
    constructor(round, 
    /** The size of a round, beyond its first item. */
    most) {
        this.round = round;
        this.most = most;
    }
    add(item, size) {
        return new Promise((done, failed) => {
            this.waiting.push({ item, size, done, failed });
            if (!this.running)
                void this.run();
        });
    }
    async run() {
        this.running = true;
        // What is asked for in the same breath goes together.
        await Promise.resolve();
        while (this.waiting.length > 0) {
            let [n, size] = [0, 0];
            while (n < this.waiting.length &&
                (n === 0 || size + (this.waiting[n]?.size ?? 0) <= this.most))
                size += this.waiting[n++]?.size ?? 0;
            const now = this.waiting.splice(0, n);
            try {
                const results = await this.round(now.map((x) => x.item));
                now.forEach(({ done, failed }, i) => {
                    const r = results[i];
                    if (r instanceof Error)
                        failed(r);
                    else
                        done(r);
                });
            }
            catch (e) {
                for (const { failed } of now)
                    failed(e);
            }
        }
        this.running = false;
    }
}
