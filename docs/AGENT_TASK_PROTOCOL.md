# Agent task protocol (2.0.2)

The existing memo ID is the task ID. A separate task record is the authority;
the memo callout and tags are projections, not a lease. Existing journaling
and approval policies still apply. This is local to one running plugin
instance, not a distributed lease across multiple Obsidian Sync clients.

1. Discover manage_tasks with action status and the task id, and read revision.
2. Generate a random 32-byte hex lease token in the worker and retain it there.
   claim requires id, revision, a unique commandId, runId and leaseToken.
   Confirm-mode requests return a pending ID; read get_pending_status and
   task status: a pending reply does not signify ownership.
3. Lease lasts 30 minutes from actual claim approval/application. mine takes
   runId/leaseToken; status never returns a token or its digest. The agent
   display name is not authorization. checkpoint takes a non-secret opaque
   checkpoint reference and the current task revision plus command/lease fields;
   application advances revision and renews the lease. Poll status again before
   any new write. Do not checkpoint while waiting on old-revision proposals.
4. Task-dependent note writes should supply taskBinding:
   {taskId,commandId,revision,runId,leaseToken}. It is checked before writing, during actual
   mutation and at confirmation replay. The token is not stored in pending
   requests; only its digest is retained. Generic writes without a task binding
   are still governed by workspace permissions; this is not an identity or
   sandbox boundary for arbitrary bearer-token holders.
5. submit (or older name complete_agent) with same lease/current revision and
   existing resultPath (a separate file, not the task's own projected daily note) records result bytes' SHA-256 and enters pending
   acceptance after any required write approval. Owner acceptance verifies
   the digest again. Owner's additional instructions and correction revoke
   old lease and invalidate associated old task proposals; re-read and reclaim.
6. Task event history retains at most 1000 ordinary events and one reserved owner terminal event (cancel or verified acceptance); entries are never silently pruned. Blocked, expired and uncertain tasks require inspection. Owner requeue with
   inspection note is explicit; recovery never replays a potentially completed
   side effect. Malformed or duplicate ledger rows block persistence and preserve the original recovery copy for the owner. Keep source checkbox text unique: the line is a hint, not a
   mutation target; the source content fingerprint must match at claim/submit.
   Old #agent-in-progress becomes blocked (owner unknown), old #agent-done
   is historical only, not retroactively verified.

Keep raw worker lease tokens out of notes, logs and checkpoints. The OpenAI
Agents SDK v0.30.0 can be an **optional external adapter**: store its RunState
and pending_input separately in the worker; pass only an opaque checkpoint
reference, task ID, revision and command ID to Sediment. Use steering at safe
boundaries only; never assume a timed-out side-effecting tool did not execute.
SDK 24h persistent reasoning is opt-in and model-specific; it neither grants
a new lease nor authorizes automatic action or exposes private reasoning.
No SDK/Python or model credential is embedded in the plugin.

2.0.2 verification: isolated Node/Obsidian fixtures and loopback HTTP.
Real desktop interaction and external SDK/model runs require further testing.
