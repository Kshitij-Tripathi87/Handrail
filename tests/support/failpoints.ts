import type { FailpointPhase, FaultInjector } from "@handrail/db-adapters";

export class TestFaultInjector implements FaultInjector {
  private readonly handlers = new Map<FailpointPhase, () => Promise<void> | void>();
  public readonly triggered: FailpointPhase[] = [];

  injectOnce(phase: FailpointPhase, fn: () => Promise<void> | void): void {
    this.handlers.set(phase, () => {
      this.handlers.delete(phase);
      return fn();
    });
  }

  injectAlways(phase: FailpointPhase, fn: () => Promise<void> | void): void {
    this.handlers.set(phase, fn);
  }

  clear(phase?: FailpointPhase): void {
    if (phase) {
      this.handlers.delete(phase);
    } else {
      this.handlers.clear();
    }
  }

  async check(phase: FailpointPhase): Promise<void> {
    this.triggered.push(phase);
    const fn = this.handlers.get(phase);
    if (fn) {
      await fn();
    }
  }
}
