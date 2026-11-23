/**
 * Noct Synaxis: the ports a host plugs in. Synaxis owns the orchestration; the host owns
 * the models, tools, people and storage behind these interfaces.
 */
import type { RouteDecision } from './router.js';
import type {
  ApprovalDecision,
  ApprovalRequest,
  Assignment,
  BoardPost,
  ControlSignal,
  IntegrationVerdict,
  Phase,
  RevisionRequest,
  ScreenVerdict,
  TaskNode,
  TraceEvent,
  TrackRecord,
  WorkerReport,
  WorkflowProgram,
} from './types.js';

/** The lead. Writes the program, revises one node on request, and adds a gather phase on reopen. */
export interface PlannerPort {
  plan(input: { readonly runId: string; readonly goal: string; readonly route: RouteDecision }): Promise<WorkflowProgram>;
  /** Return the changed node, or undefined to refuse the revision. */
  reviseNode(input: {
    readonly program: WorkflowProgram;
    readonly phaseId: string;
    readonly node: TaskNode;
    readonly request: RevisionRequest;
  }): Promise<TaskNode | undefined>;
  /** Return a new gather phase, or undefined when nothing more can be gathered. */
  reopen(input: {
    readonly program: WorkflowProgram;
    readonly problems: readonly string[];
    readonly board: readonly BoardPost[];
  }): Promise<Phase | undefined>;
}

/** Does one node's work with the worker the matcher chose. */
export interface WorkerPort {
  execute(assignment: Assignment): Promise<WorkerReport>;
}

/** Checks the candidate answer against the shared evidence. Ideally a different model from the workers. */
export interface VerifierPort {
  integrate(input: { readonly goal: string; readonly board: readonly BoardPost[] }): Promise<IntegrationVerdict>;
}

/** Human authority. Anything other than APPROVED, including an error, is treated as a denial. */
export interface ApprovalPort {
  request(request: ApprovalRequest): Promise<ApprovalDecision>;
}

/** Read before every node starts. A read failure stops the run with all finished work kept. */
export interface ControlPort {
  read(): Promise<ControlSignal>;
}

/** Screens every agent-to-agent message for prompt injection and other threats. */
export interface ScreenPort {
  screen(input: { readonly text: string; readonly source: string }): Promise<ScreenVerdict>;
}

/** Where track records live between runs. */
export interface TrackRecordStore {
  load(): Promise<readonly TrackRecord[]>;
  save(records: readonly TrackRecord[]): Promise<void>;
}

/** Receives every trace event. Must not throw; the runtime ignores sink failures. */
export interface TraceSink {
  emit(event: TraceEvent): void;
}

/** Everything a run needs from its host. */
export interface SynaxisPorts {
  readonly planner: PlannerPort;
  readonly worker: WorkerPort;
  readonly verifier: VerifierPort;
  readonly approval: ApprovalPort;
  readonly control: ControlPort;
  readonly screen: ScreenPort;
  readonly trackRecords: TrackRecordStore;
  readonly trace: TraceSink;
  /** The host's clock, in milliseconds since the epoch. Injected so runs can be replayed. */
  readonly now: () => number;
}
