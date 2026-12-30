import type { EditorView } from '@codemirror/view'
import type { EditorState } from '@codemirror/state'
export const editor: { current?: EditorView; tab?: string; states: Map<string, EditorState> } = {
  states: new Map(),
}
export function insertText(text: string) {
  const v = editor.current
  if (!v) return
  v.dispatch(v.state.replaceSelection(text))
  v.focus()
}
