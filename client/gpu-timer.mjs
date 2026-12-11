import { percentile } from './motion.mjs';

export function createGpuTimer(context) {
  const extension = context.getExtension('EXT_disjoint_timer_query_webgl2');
  const pending = [];
  const samples = [];
  let active;
  let enabled = false;
  let discarded = 0;

  function poll() {
    if (!extension) return;
    if (context.getParameter(extension.GPU_DISJOINT_EXT)) {
      discarded += samples.length + pending.length;
      samples.length = 0;
      pending.splice(0).forEach(query => context.deleteQuery(query));
      return;
    }
    while (pending.length && context.getQueryParameter(pending[0], context.QUERY_RESULT_AVAILABLE)) {
      const query = pending.shift();
      samples.push(context.getQueryParameter(query, context.QUERY_RESULT) / 1e6);
      context.deleteQuery(query);
    }
  }

  function end() {
    if (!active) return;
    context.endQuery(extension.TIME_ELAPSED_EXT);
    pending.push(active);
    active = undefined;
  }

  function clear() {
    end();
    pending.splice(0).forEach(query => context.deleteQuery(query));
    samples.length = 0;
    discarded = 0;
  }

  return {
    start() { clear(); enabled = true; },
    begin() {
      if (!enabled || !extension || active) return;
      poll();
      if (pending.length >= 8) return;
      active = context.createQuery();
      if (active) context.beginQuery(extension.TIME_ELAPSED_EXT, active);
    },
    end,
    finish() {
      end();
      poll();
      enabled = false;
      return { supported: Boolean(extension), samples: samples.length, pending: pending.length, discarded, medianMs: percentile(samples, .5), p95Ms: percentile(samples, .95) };
    },
    dispose() { enabled = false; clear(); },
  };
}
