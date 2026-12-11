export class ReviewRound {
  constructor(ids) {
    this.ids = ids;
    this.index = 0;
    this.results = new Map();
    this.revealed = false;
    this.saving = false;
    this.error = '';
  }

  get currentId() { return this.ids[this.index]; }
  get complete() { return this.ids.length > 0 && this.results.size === this.ids.length; }
  get retryIds() { return this.ids.filter(id => this.results.get(id) === false); }

  move(direction) {
    const next = this.index + direction;
    if (this.saving || this.complete || next < 0 || next >= this.ids.length) return false;
    this.index = next;
    this.revealed = false;
    this.error = '';
    return true;
  }

  async rate(remembered, save) {
    const id = this.currentId;
    if (!id || !this.revealed || this.saving || this.results.has(id)) return false;
    this.saving = true;
    this.error = '';
    try {
      await save(id, remembered);
      this.results.set(id, remembered);
      if (!this.complete) {
        let next = this.index;
        do { next = (next + 1) % this.ids.length; } while (this.results.has(this.ids[next]));
        this.index = next;
      }
      this.revealed = false;
      return true;
    } catch (error) {
      this.error = error.message || '复习结果未能保存，请重试。';
      return false;
    } finally {
      this.saving = false;
    }
  }
}
