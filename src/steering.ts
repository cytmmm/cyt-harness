export class Steering {
  private controller?: AbortController;
  private paused?: Promise<void>;
  private resume?: () => void;
  private changed = false;

  round(signal?: AbortSignal) {
    this.controller = new AbortController();
    this.changed = false;
    return signal ? AbortSignal.any([signal, this.controller.signal]) : this.controller.signal;
  }

  interrupt(pause = false) {
    if (pause && !this.paused) this.paused = new Promise(resolve => { this.resume = resolve; });
    this.changed = true;
    this.controller?.abort(new Error('用户要求暂停当前步骤'));
    if (!pause) {
      this.resume?.();
      this.paused = undefined;
    }
  }

  get interrupted() { return this.changed; }
  get waiting() { return !!this.paused; }

  async ready(signal?: AbortSignal) {
    signal?.throwIfAborted();
    if (!this.paused) return;
    const wake = this.resume!;
    signal?.addEventListener('abort', wake, { once: true });
    try { await this.paused; }
    finally { signal?.removeEventListener('abort', wake); }
    signal?.throwIfAborted();
  }
}
