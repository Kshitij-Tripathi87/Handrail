export interface Clock {
  nowMs(): number;
  nowDate(): Date;
  nowIso(): string;
}

export class MutableTestClock implements Clock {
  private currentMs: number;

  constructor(initialIso = "2026-12-25T10:00:00.000Z") {
    this.currentMs = new Date(initialIso).getTime();
  }

  advanceByMs(ms: number): void {
    this.currentMs += ms;
  }

  setIso(iso: string): void {
    this.currentMs = new Date(iso).getTime();
  }

  nowMs(): number {
    return this.currentMs;
  }

  nowDate(): Date {
    return new Date(this.currentMs);
  }

  nowIso(): string {
    return new Date(this.currentMs).toISOString();
  }
}

export const systemClock: Clock = {
  nowMs: () => Date.now(),
  nowDate: () => new Date(Date.now()),
  nowIso: () => new Date(Date.now()).toISOString(),
};
