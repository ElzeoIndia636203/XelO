import { describe, expect, it } from 'vitest';
import { EditorState } from '@codemirror/state';
import { CODE_KEYS, insertCodeKey } from '../../src/components/CodeKeysBar';
import { matchWorkbenchShortcut } from '../../src/components/Workbench';

describe('CodeKeysBar insertCodeKey', () => {
  it('inserts whitelisted keys at the cursor and rejects arbitrary strings', () => {
    let state = EditorState.create({ doc: 'int main()', selection: { anchor: 10 } });
    const mockView = {
      get state() {
        return state;
      },
      dispatch(spec: Parameters<EditorState['update']>[0]) {
        state = state.update(spec).state;
      },
      focus() {},
    } as unknown as Parameters<typeof insertCodeKey>[0];

    expect(insertCodeKey(mockView, '{')).toBe(true);
    expect(state.doc.toString()).toBe('int main(){');

    expect(insertCodeKey(mockView, 'Tab')).toBe(true);
    expect(state.doc.toString()).toBe('int main(){  ');

    // Arbitrary multi-char / paste-bypass payload must be rejected
    expect(insertCodeKey(mockView, 'copied_secret')).toBe(false);
    expect(state.doc.toString()).toBe('int main(){  ');

    expect(CODE_KEYS).toContain('Tab');
    expect(CODE_KEYS).toContain('{');
    expect(CODE_KEYS).toContain(';');
  });
});

describe('Workbench keyboard shortcuts', () => {
  it('matches Ctrl/Cmd+Enter for Run and Ctrl/Cmd+Shift+Enter for Submit', () => {
    expect(matchWorkbenchShortcut({ key: 'Enter', ctrlKey: true, metaKey: false, shiftKey: false })).toBe('run');
    expect(matchWorkbenchShortcut({ key: 'Enter', ctrlKey: false, metaKey: true, shiftKey: false })).toBe('run');
    expect(matchWorkbenchShortcut({ key: 'Enter', ctrlKey: true, metaKey: false, shiftKey: true })).toBe('submit');
    expect(matchWorkbenchShortcut({ key: 'Enter', ctrlKey: false, metaKey: true, shiftKey: true })).toBe('submit');
    expect(matchWorkbenchShortcut({ key: 'Enter', ctrlKey: false, metaKey: false, shiftKey: false })).toBeNull();
  });
});
