import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, test } from '@jest/globals'
import { confirmErrorMessage } from '../../admin/src/utils/confirmError'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const read = (rel: string) => fs.readFileSync(path.join(root, rel), 'utf8')
const FALLBACK = 'LOAD_FAILED_RETRY'
const TIMEOUT = 'TIMEOUT_CHECK'

describe('return confirm error truth (23 Dec screenshot)', () => {
  test('plain localized validation error is shown, not connection fallback', () => {
    expect(confirmErrorMessage(new Error('RETURN_FUEL_REQUIRED_TEXT'), FALLBACK, TIMEOUT)).toBe('RETURN_FUEL_REQUIRED_TEXT')
    expect(confirmErrorMessage(new Error('PHOTO_REQUIRED_TEXT'), FALLBACK, TIMEOUT)).toBe('PHOTO_REQUIRED_TEXT')
  })
  test('HTTP response messages still win', () => {
    expect(confirmErrorMessage({ response: { data: 'A photo is required' } }, FALLBACK, TIMEOUT)).toBe('A photo is required')
    expect(confirmErrorMessage({ response: { data: { message: 'conflict' } } }, FALLBACK, TIMEOUT)).toBe('conflict')
  })
  test('timeout and true network failures keep their messages', () => {
    expect(confirmErrorMessage({ code: 'ECONNABORTED', message: 'timeout' }, FALLBACK, TIMEOUT)).toBe(TIMEOUT)
    expect(confirmErrorMessage({ code: 'ERR_NETWORK', message: 'Network Error', request: {}, isAxiosError: true }, FALLBACK, TIMEOUT)).toBe(FALLBACK)
    expect(confirmErrorMessage({ response: { data: '' }, message: 'Request failed with status code 500', isAxiosError: true }, FALLBACK, TIMEOUT)).toBe(FALLBACK)
  })
  test('dialog uses extractor and inspection pre-validates before confirm', () => {
    expect(read('admin/src/components/ConfirmActionDialog.tsx')).toContain('confirmErrorMessage(err, strings.LOAD_FAILED_RETRY, strings.TIMEOUT_CHECK)')
    const ops = read('admin/src/components/ContractOperations.tsx')
    expect(ops).toContain('Pre-validate before opening confirm')
    expect(ops).toContain('strings.RETURN_FUEL_REQUIRED')
  })
})
