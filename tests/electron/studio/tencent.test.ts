import { expect, it } from 'vitest'
import { tencentSdk } from '../../../electron/studio/tencent'

// Import the real Node entry under Electron's ABI. Do not call create here:
// even an SDK instance without login can initiate a network connection.
it('resolves the Tencent SDK transport without initializing a client', () => {
  const sdk = tencentSdk()
  expect(sdk.create).toBeTypeOf('function')
  expect(sdk.TYPES.CONV_C2C).toBe('C2C')
  expect(sdk.TYPES.MSG_CUSTOM).toBe('TIMCustomElem')
  expect(sdk.EVENT.MESSAGE_RECEIVED).toBeTypeOf('string')
})
