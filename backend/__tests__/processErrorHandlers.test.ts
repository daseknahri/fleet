import { jest } from '@jest/globals'
import process from 'node:process'
import { registerProcessErrorHandlers } from '../src/utils/processErrorHandlers'

// R13-ROB-07 - the handlers log and exit(1); the exit function is
// injected so the tests can observe the decision without killing the
// jest worker. The listener itself is invoked directly (it is just a
// function); nothing here triggers a real unhandled rejection.
describe('R13-ROB-07 process error handlers', () => {
  let unregister: (() => void) | undefined

  afterEach(() => {
    unregister?.()
    unregister = undefined
  })

  it('logs and exits(1) on unhandledRejection', () => {
    const exit = jest.fn()
    unregister = registerProcessErrorHandlers(exit as unknown as (code: number) => void)
    const listeners = process.listeners('unhandledRejection')
    const handler = listeners[listeners.length - 1] as (reason: unknown) => void
    handler(new Error('floating promise'))
    expect(exit).toHaveBeenCalledWith(1)
  })

  it('logs and exits(1) on uncaughtException', () => {
    const exit = jest.fn()
    unregister = registerProcessErrorHandlers(exit as unknown as (code: number) => void)
    const listeners = process.listeners('uncaughtException')
    const handler = listeners[listeners.length - 1] as (err: Error) => void
    handler(new Error('boom'))
    expect(exit).toHaveBeenCalledWith(1)
  })

  it('unregister removes both listeners', () => {
    const beforeRejection = process.listeners('unhandledRejection').length
    const beforeException = process.listeners('uncaughtException').length
    unregister = registerProcessErrorHandlers(jest.fn() as unknown as (code: number) => void)
    expect(process.listeners('unhandledRejection').length).toBe(beforeRejection + 1)
    expect(process.listeners('uncaughtException').length).toBe(beforeException + 1)
    unregister()
    unregister = undefined
    expect(process.listeners('unhandledRejection').length).toBe(beforeRejection)
    expect(process.listeners('uncaughtException').length).toBe(beforeException)
  })
})
