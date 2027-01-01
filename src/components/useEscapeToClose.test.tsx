import { fireEvent, render, renderHook, screen } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { DeduplicateModal } from './DeduplicateModal'
import { ImportCsvModal } from './ImportCsvModal'
import { InboxSortModal } from './InboxSortModal'
import { useEscapeToClose } from './useEscapeToClose'

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }))

import { invoke } from '@tauri-apps/api/core'

const pressEscape = () => fireEvent.keyDown(document, { key: 'Escape' })

describe('Escape', () => {
  const onClose = vi.fn()

  beforeEach(() => {
    onClose.mockClear()
    vi.mocked(invoke).mockReturnValue(new Promise(() => {}))
  })

  it.each([
    ['DeduplicateModal', () => <DeduplicateModal onClose={onClose} onDone={() => {}} />],
    ['InboxSortModal', () => <InboxSortModal bookmarks={[]} folders={[]} onClose={onClose} onDone={() => {}} />],
    ['ImportCsvModal', () => <ImportCsvModal onClose={onClose} onDone={() => {}} />],
  ])('closes %s', (_name, modal) => {
    render(modal())
    expect(screen.getByRole('dialog')).toBeInTheDocument()
    pressEscape()
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('does nothing while disabled', () => {
    const { rerender } = renderHook(({ enabled }) => useEscapeToClose(onClose, enabled), {
      initialProps: { enabled: false },
    })
    pressEscape()
    expect(onClose).not.toHaveBeenCalled()
    rerender({ enabled: true })
    pressEscape()
    expect(onClose).toHaveBeenCalledTimes(1)
  })
})
