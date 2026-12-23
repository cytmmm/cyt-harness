import { test } from 'node:test';

// Node 22 also applies --test-timeout to the worker running the entire file.
// Set the deadline on each case so earlier cases cannot consume its time.
export default function timedTest(name, options, fn) {
  if (typeof options === 'function') return test(name, { timeout: 60_000 }, options);
  return test(name, { ...options, timeout: 60_000 }, fn);
}
