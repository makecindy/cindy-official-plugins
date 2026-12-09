// Stable event IDs are shared by rule input, the pre-run gate and card receipts.
'use strict';

const failed = state => ['failure', 'cancelled', 'timed_out', 'startup_failure', 'stale'].includes(state);

function eventsForRun(run) {
  const events = [];
  function add(key, kind, fields) {
    events.push({ id: run.attempt + ':' + key, kind, attempt: run.attempt, final: false, ...fields });
  }
  if (run.approval) add('approval', 'approval', { state: 'waiting' });
  for (const job of run.jobs) {
    if (!failed(job.state)) continue;
    const step = (job.steps || []).find(item => failed(item.state));
    add('failure:' + job.id, 'job_failure', { state: job.state, jobId: job.id, jobName: job.name,
      environment: job.environment || null, step: step?.name || null });
  }
  if (run.terminal) add('final:' + run.state, 'run_finished', { state: run.state, final: true });
  return events;
}

module.exports = { eventsForRun };
