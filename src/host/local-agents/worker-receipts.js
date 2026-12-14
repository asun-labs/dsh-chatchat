import { workerReceipt, workerRequest } from '../../core/runtime/adapter.js'
import * as sessionApi from '@deepseek-ai/dsh-session'

// DSH 0.3 moved both record helpers to the session store.
const { appendPluginRecord, pluginRecordOf } = typeof sessionApi.appendPluginRecord === 'function'
  ? sessionApi
  : await import('@deepseek-ai/dsh-session-store')

const REQUEST_RECORD = 'plugin:dsh-chatchat/worker-request'
export const recordWorkerRequest = (session, request) => appendPluginRecord(session, REQUEST_RECORD, request)

const receiptOf = event => event.type === 'assistant/message' && !event.data?.interrupted ? workerReceipt(event.data?.message?.source?.replayState) : undefined

// Native projections replay complete events, including the interrupted flag lost in derived messages.
export const workerReceipts = {
  key: 'chatchatWorkerReceipts',
  stateVersion: 1,
  stateSchema: { parse(value) {
    if (!Array.isArray(value) || value.some(receipt => !workerReceipt({ response: receipt }))) throw new Error('Invalid worker receipt projection')
    return value
  } },
  init: () => [],
  apply(state, event) {
    const saved = receiptOf(event)
    if (!saved) return state
    const { native, ...receipt } = saved
    return [...state.filter(previous => previous.runId !== receipt.runId), receipt]
  },
}

export const workerRequests = {
  key: 'chatchatWorkerRequests',
  stateVersion: 1,
  stateSchema: { parse(value) {
    if (value !== null && !workerRequest(value)) throw new Error('Invalid worker request projection')
    return value
  } },
  init: () => null,
  apply(state, event) {
    if (pluginRecordOf(event)?.type === REQUEST_RECORD) {
      const request = workerRequest(event.data)
      if (!request) throw new Error('Invalid worker admission event')
      return request
    }
    if (state && receiptOf(event)?.requestId === state.requestId) return null
    if (event.type === 'turn/end' && event.data?.reason?.kind === 'aborted' && event.data.reason.reason?.kind !== 'disposed') return null
    return state
  },
}
