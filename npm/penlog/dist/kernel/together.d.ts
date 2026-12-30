/**
 * Work that arrives while other work is under way is done together in the next round, so many small
 * writes share one trip to the disk. Nothing waits when nothing else is going on.
 */
export declare class Together<I, O> {
    private readonly round;
    /** The size of a round, beyond its first item. */
    private readonly most;
    private waiting;
    private running;
    /**
     * `round` gives one result for each item, in order, and an `Error` for one that failed alone. When it
     * throws, every item of the round failed.
     */
    constructor(round: (items: readonly I[]) => Promise<readonly (O | Error)[]>, 
    /** The size of a round, beyond its first item. */
    most: number);
    add(item: I, size: number): Promise<O>;
    private run;
}
