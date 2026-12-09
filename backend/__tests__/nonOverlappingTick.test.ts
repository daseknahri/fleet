import { jest } from '@jest/globals'
import { createNonOverlappingTick } from '../src/utils/nonOverlappingTick'

// R13-ROB-08 - pure unit tests, no database: the guard is a small
// wrapper, and the sweeper / reminder scheduler both use it.
describe('R13-ROB-08 non-overlapping tick', () => {
  it('skips ticks while one is running and runs again after it finishes', async () => {
    let calls = 0
    let release!: () => void
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const run = jest.fn(async () => {
      calls += 1
      await gate
    })
    const skipped: number[] = []
    const tick = createNonOverlappingTick(run, () => {
      skipped.push(1)
    })
    const first = tick()
    await tick()
    await tick()
    expect(calls).toBe(1)
    expect(run).toHaveBeenCalledTimes(1)
    expect(skipped).toHaveLength(2)
    release()
    await first
    await tick()
    expect(calls).toBe(2)
    expect(run).toHaveBeenCalledTimes(2)
    expect(skipped).toHaveLength(2)
  })

  it('a throwing run releases the guard', async () => {
    const run = jest.fn(async () => {
      throw new Error('boom')
    })
    const tick = createNonOverlappingTick(run)
    await expect(tick()).rejects.toThrow('boom')
    await expect(tick()).rejects.toThrow('boom')
    expect(run).toHaveBeenCalledTimes(2)
  })

  it('passes the run result through', async () => {
    const tick = createNonOverlappingTick(async () => 'done')
    await expect(tick()).resolves.toBe('done')
  })
})
