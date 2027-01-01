import { useEffect } from 'react'
import { matchesShortcut } from '../shortcuts'

/** Closes a dialog on Escape, for dialogs that don't use ModalShell. Pass
 *  `enabled: false` while a step must not be interrupted. */
export function useEscapeToClose(onClose: () => void, enabled: boolean) {
  useEffect(() => {
    if (!enabled) return
    function onKey(e: KeyboardEvent) {
      if (matchesShortcut(e, 'closeDialog')) onClose()
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [onClose, enabled])
}
