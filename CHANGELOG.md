# Changelog

## 0.1.1 release candidate

- A task whose run throws unexpectedly now fails with `RUNTIME_ERROR`. Its parallel slot is freed and the phase still finishes; before, the run could wait forever.
- A worker that asks for a better brief no longer has that attempt counted as a failure in its track record or learning records.
- A revised brief that adds tools or skills now needs human approval before it runs.
- Serial-collapse findings no longer misreport tasks that overlapped in time (brought over from the Hive copy).

## 0.1.0 release candidate

- Route and validate workflow programs, match workers by skill, and run dependency-aware tasks within configured limits.
- Screen shared evidence, account for spending, and honor host approval and control.
- Revise briefs and reopen evidence gathering when host adapters support those operations.
- Return run receipts with worker attempts, spend, parallelism metrics, and trace events.
- Build as a standalone ESM package with TypeScript declarations and runnable research and build examples.
