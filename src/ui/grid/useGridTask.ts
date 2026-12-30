import { useEffect, useState } from 'react'

// The job is a memoized factory. A replaced job cannot publish a partial
// result, even during a tab switch or a second render in StrictMode.
export function useGridTask<T>(job?: () => Generator<void, T>) {
  const [ready, setReady] = useState<{ job: typeof job; value: T }>()
  useEffect(() => {
    if (!job) {
      setReady(undefined)
      return
    }
    const work = job()
    const run = () => {
      const end = performance.now() + 7
      do {
        const next = work.next()
        if (next.done) {
          setReady({ job, value: next.value })
          return
        }
      } while (performance.now() < end)
      timer = window.setTimeout(run, 0)
    }
    let timer = window.setTimeout(run, 35)
    return () => window.clearTimeout(timer)
  }, [job])
  return job && ready?.job === job ? ready.value : undefined
}
