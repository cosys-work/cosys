/** Tiles kept at hand, by the size of their bytes. The ones asked for longest ago go first. */
export class Cache<T> {
  private readonly map = new Map<string, { value: T; size: number }>();
  private total = 0;

  constructor(private readonly most: number) {}

  get(id: string): T | undefined {
    const hit = this.map.get(id);
    if (!hit) return undefined;
    this.map.delete(id);
    this.map.set(id, hit);
    return hit.value;
  }

  set(id: string, value: T, size: number): void {
    this.delete(id);
    this.map.set(id, { value, size });
    this.total += size;
    for (const old of this.map.keys()) {
      if (this.total <= this.most) break;
      this.delete(old);
    }
  }

  delete(id: string): void {
    const old = this.map.get(id);
    if (!old) return;
    this.map.delete(id);
    this.total -= old.size;
  }

  /** Lets go of every one that passes the test. */
  drop(test: (value: T) => boolean): void {
    for (const [id, { value }] of [...this.map]) if (test(value)) this.delete(id);
  }
}
