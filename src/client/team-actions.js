import { teamActions as createCoreActions } from '../core/client/team-actions.js'
import { noteClientError } from './diagnostics.js'

export function teamActions(options) {
  return createCoreActions({
    ...options,
    directoryPicker: () => globalThis.window?.__DSH_DESKTOP_PICK_DIRECTORY__,
    noteClientError,
  })
}
