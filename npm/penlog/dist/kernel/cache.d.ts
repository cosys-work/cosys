/** Tiles kept at hand, by the size of their bytes. The ones asked for longest ago go first. */
export declare class Cache<T> {
    private readonly most;
    private readonly map;
    private total;
    constructor(most: number);
    get(id: string): T | undefined;
    set(id: string, value: T, size: number): void;
    delete(id: string): void;
    /** Lets go of every one that passes the test. */
    drop(test: (value: T) => boolean): void;
}
