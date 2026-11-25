import type { TraceSink } from './ports.js';
import type { TraceEvent } from './types.js';

/** Keep a per-run record even when the host exporter is unavailable. */
export class RunTrace implements TraceSink {
  private readonly events: TraceEvent[] = [];

  constructor(private readonly sink: TraceSink) {}

  emit(event: TraceEvent): void {
    const recorded = Object.freeze({ ...event, attributes: Object.freeze({ ...event.attributes }) });
    this.events.push(recorded);
    try {
      this.sink.emit(recorded);
    } catch {
      // Export is best effort. The receipt retains this event.
    }
  }

  snapshot(): readonly TraceEvent[] {
    return Object.freeze([...this.events]);
  }
}
