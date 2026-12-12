// Only adjacent pointer moves can supersede one another. A key, press,
// release or scroll always separates gestures, even on a blocked socket.
export class InputQueue {
  constructor(write, failed) {
    this.write = write;
    this.failed = failed;
    this.pending = [];
    this.running = null;
  }

  send(event, move = false) {
    const item = { event, move };
    const end = this.pending.length - 1;
    if (move && this.pending[end]?.move) this.pending[end] = item;
    else this.pending.push(item);
    if (!this.running) this.running = this.drain();
    return this.running;
  }

  async drain() {
    try {
      while (this.pending.length) await this.write(this.pending.shift().event);
    } catch (error) {
      this.pending.length = 0;
      this.failed(error);
    } finally {
      this.running = null;
    }
  }
}
