// xterm cells store three 32-bit fields. Allow extra room for attributes and line metadata.
// This is a scrollback budget, not a process working-set limit.
export function scrollbackLines(requested: number, columns: number, mib: number) {
  return Math.min(requested, Math.floor(mib * 1048576 / (256 + 16 * Math.max(1, columns))));
}

export class RepeatGuard {
  private history = new Map<string, { text: string; times: number[] }[]>();
  check(client: string, tab: string, commands: string[], now = performance.now()) {
    const key = JSON.stringify([client, tab]);
    const recent = (this.history.get(key) ?? []).map(item => ({
      text: item.text, times: item.times.filter(time => now - time < 30000)
    })).filter(item => item.times.length);
    for (const command of commands) {
      const text = command.trim();
      if (!text) continue;
      let item = recent.find(entry => entry.text === text);
      if (!item) {
        item = { text, times: [] };
        if (recent.length >= 32) recent.shift();
        recent.push(item);
      }
      if (item.times.length >= 5) throw new Error('동일 명령 반복 차단 · 30초 후 결과를 확인하고 다시 시도하세요.');
      item.times.push(now);
    }
    if (this.history.size >= 128 && !this.history.has(key)) this.history.delete(this.history.keys().next().value!);
    this.history.set(key, recent);
  }
  prune(now = performance.now()) {
    for (const [key, history] of this.history) {
      const live = history.filter(item => now - item.times[item.times.length - 1] < 30000);
      if (live.length) this.history.set(key, live);
      else this.history.delete(key);
    }
  }
  forget(tab: string) {
    for (const key of this.history.keys()) if (JSON.parse(key)[1] === tab) this.history.delete(key);
  }
  clear() { this.history.clear(); }
}

// Only tabs explicitly created as disposable may be reaped. Never infer ownership from a PID.
export class TemporaryTabs {
  private entries = new Map<string, { owner: string; offline?: number }>();
  add(tab: string, owner: string) { this.entries.set(tab, { owner }); }
  has(tab: string) { return this.entries.has(tab); }
  reassign(tab: string, owner: string) {
    if (this.entries.has(tab) && this.entries.get(tab)?.owner !== owner) this.add(tab, owner);
  }
  keep(tab: string) { return this.entries.delete(tab); }
  expired(online: Set<string>, busy: (tab: string) => boolean, now = performance.now()) {
    const due: string[] = [];
    for (const [id, state] of this.entries) {
      if (online.has(state.owner) || busy(id)) { delete state.offline; continue; }
      state.offline ??= now;
      if (now - state.offline >= 90000) due.push(id);
    }
    return due;
  }
}
