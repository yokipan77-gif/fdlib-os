export class AreaFullError extends Error {
  constructor(area, free, total) {
    const details = Number.isInteger(total) ? `（空闲 ${free} / 总数 ${total}）` : `（空闲 ${free}）`;
    super(`【已满】${area}${details}，程序退出。`);
    this.name = 'AreaFullError';
    this.nonRetryable = true;
  }
}

export function parseAvailability(text) {
  const freeMatch = text.match(/空[余闲]\s*[:：]?\s*(\d+)/);
  const totalMatch = text.match(/(?:总数\s*[:：]|座\s*位\s*)(\d+)/);
  return {
    free: freeMatch ? Number(freeMatch[1]) : null,
    total: totalMatch ? Number(totalMatch[1]) : null,
  };
}
