const hex = Array.from({ length: 256 }, (_, byte) => byte.toString(16).padStart(2, '0'));

export class HexHistory {
  private bytes = new Uint8Array(16 * 1024);
  private length = 0;
  private received = 0;
  append(data: Uint8Array): void {
    const capacity = this.bytes.length;
    const tail = data.subarray(-capacity);
    this.received += data.length;
    const start = (this.received - tail.length) % capacity;
    const first = Math.min(tail.length, capacity - start);
    this.bytes.set(tail.subarray(0, first), start);
    if (first < tail.length) this.bytes.set(tail.subarray(first), 0);
    this.length = Math.min(capacity, this.length + tail.length);
  }
  clear(): void { this.length = 0; }
  format(): string {
    const lines: string[] = [];
    const offset = this.received - this.length;
    let remaining = 48000;
    for (let index = Math.floor((this.length - 1) / 16) * 16; index >= 0; index -= 16) {
      let values = ''; let text = '';
      for (let item = index; item < Math.min(index + 16, this.length); item++) {
        const byte = this.bytes[(offset + item) % this.bytes.length]; values += `${item === index ? '' : ' '}${hex[byte]}`;
        text += byte >= 32 && byte < 127 ? String.fromCharCode(byte) : '.';
      }
      const line = `${(offset + index).toString(16).padStart(8, '0')}  ${values.padEnd(47)}  ${text}\n`;
      if (line.length > remaining) break;
      remaining -= line.length;
      lines.push(line);
    }
    return lines.reverse().join('');
  }
}
