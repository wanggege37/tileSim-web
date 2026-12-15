type Timing = { startPs: string; endPs: string } | { atPs: string };

// Prefix maxima let a seek skip all earlier, already completed intervals.
// Preserve report order for simultaneous events, including exact point events.
export function intervalIndex<T extends { timing?: Timing }>(items: readonly T[]) {
  const rows = items.flatMap((item, order) => {
    const { timing } = item;
    if (!timing) return [];
    const instant = "atPs" in timing;
    const start = BigInt(instant ? timing.atPs : timing.startPs);
    const end = instant ? start + 1n : BigInt(timing.endPs);
    return [{ item, order, start, end, maxEnd: end }];
  });
  rows.sort((a, b) => (a.start < b.start ? -1 : a.start > b.start ? 1 : 0));
  for (let i = 1; i < rows.length; i++) {
    if (rows[i - 1].maxEnd > rows[i].end) rows[i].maxEnd = rows[i - 1].maxEnd;
  }
  return (cursorPs: string | null | undefined): T[] => {
    if (!cursorPs) return [];
    const cursor = BigInt(cursorPs);
    let low = 0;
    let high = rows.length;
    while (low < high) {
      const mid = Math.floor((low + high) / 2);
      if (rows[mid].start <= cursor) low = mid + 1;
      else high = mid;
    }
    const active = [];
    for (let i = low - 1; i >= 0 && rows[i].maxEnd > cursor; i--) {
      if (rows[i].end > cursor) active.push(rows[i]);
    }
    return active.sort((a, b) => a.order - b.order).map((row) => row.item);
  };
}
