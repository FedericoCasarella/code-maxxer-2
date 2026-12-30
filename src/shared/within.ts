/** The promise's result, or an error with this text after ms: what never answers doesn't hold up the agent */
export function within<T>(p: Promise<T>, ms: number, text: string): Promise<T> {
  let t: ReturnType<typeof setTimeout>
  return Promise.race([p, new Promise<never>((_, fail) => (t = setTimeout(() => fail(new Error(text)), ms)))]).finally(() => clearTimeout(t))
}

/** Tries again when it fails or doesn't answer in time; the last error is the one that counts */
export async function retried<T>(run: () => Promise<T>, o: { times: number; ms: number; text: string; between?: () => unknown }): Promise<T> {
  for (let i = 1; ; i++) {
    try {
      return await within(run(), o.ms, o.text)
    } catch (e) {
      if (i >= o.times) throw e
      await o.between?.()
    }
  }
}
