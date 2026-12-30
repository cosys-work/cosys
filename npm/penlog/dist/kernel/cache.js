/** Tiles kept at hand, by the size of their bytes. The ones asked for longest ago go first. */
export class Cache {
    most;
    map = new Map();
    total = 0;
    constructor(most) {
        this.most = most;
    }
    get(id) {
        const hit = this.map.get(id);
        if (!hit)
            return undefined;
        this.map.delete(id);
        this.map.set(id, hit);
        return hit.value;
    }
    set(id, value, size) {
        this.delete(id);
        this.map.set(id, { value, size });
        this.total += size;
        for (const old of this.map.keys()) {
            if (this.total <= this.most)
                break;
            this.delete(old);
        }
    }
    delete(id) {
        const old = this.map.get(id);
        if (!old)
            return;
        this.map.delete(id);
        this.total -= old.size;
    }
    /** Lets go of every one that passes the test. */
    drop(test) {
        for (const [id, { value }] of [...this.map])
            if (test(value))
                this.delete(id);
    }
}
