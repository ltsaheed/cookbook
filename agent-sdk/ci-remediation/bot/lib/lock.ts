const locks = new Map<string, Promise<unknown>>();

/** Serialize state updates per key in this process (KV has no compare-and-set). */
export async function withLock<T>(key: string, task: () => Promise<T>): Promise<T> {
  const previous = locks.get(key) ?? Promise.resolve();
  const run = previous.then(task, task);
  const settled = run.then(
    () => undefined,
    () => undefined,
  );
  locks.set(key, settled);

  try {
    return await run;
  } finally {
    if (locks.get(key) === settled) {
      locks.delete(key);
    }
  }
}
