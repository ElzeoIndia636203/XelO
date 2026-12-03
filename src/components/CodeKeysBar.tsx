import { useEffect, useState } from 'react';
import type { EditorView } from '@codemirror/view';

export const CODE_KEYS = [
  'Tab',
  '{',
  '}',
  '(',
  ')',
  '[',
  ']',
  ';',
  ':',
  '"',
  "'",
  '<',
  '>',
  '=',
  '+',
  '-',
  '*',
  '/',
  '\\',
  '&',
  '|',
  '!',
  '#',
  '_',
  ',',
  '.',
] as const;

const ALLOWED_KEY_SET = new Set<string>(CODE_KEYS);

/**
 * Inserts only a whitelisted character/Tab from CODE_KEYS at the current cursor/selection.
 * Cannot be used to insert arbitrary clipboard text (preserves proctored paste blocking).
 */
export function insertCodeKey(view: EditorView | null, keyLabel: string): boolean {
  if (!view || !ALLOWED_KEY_SET.has(keyLabel)) return false;
  const insert = keyLabel === 'Tab' ? '  ' : keyLabel;
  const sel = view.state.selection.main;
  view.dispatch({
    changes: { from: sel.from, to: sel.to, insert },
    selection: { anchor: sel.from + insert.length },
  });
  view.focus();
  return true;
}

export function CodeKeysBar({
  editorView,
  visible,
}: {
  editorView: EditorView | null;
  visible: boolean;
}) {
  const [bottomOffset, setBottomOffset] = useState(0);
  const [isCoarse, setIsCoarse] = useState(() =>
    typeof window !== 'undefined' && typeof window.matchMedia === 'function'
      ? window.matchMedia('(pointer: coarse)').matches
      : false,
  );

  useEffect(() => {
    if (typeof window === 'undefined') return;
    if (typeof window.matchMedia === 'function') {
      const mq = window.matchMedia('(pointer: coarse)');
      const onChange = () => setIsCoarse(mq.matches);
      mq.addEventListener?.('change', onChange);
      return () => mq.removeEventListener?.('change', onChange);
    }
    return undefined;
  }, []);

  useEffect(() => {
    if (!visible || !isCoarse || typeof window === 'undefined' || !window.visualViewport) {
      return undefined;
    }
    const vv = window.visualViewport;
    const sync = () => {
      const offset = Math.max(0, Math.round(window.innerHeight - (vv.offsetTop + vv.height)));
      setBottomOffset(offset);
    };
    sync();
    vv.addEventListener('resize', sync);
    vv.addEventListener('scroll', sync);
    return () => {
      vv.removeEventListener('resize', sync);
      vv.removeEventListener('scroll', sync);
    };
  }, [visible, isCoarse]);

  if (!visible || !isCoarse || !editorView) return null;

  return (
    <div
      role="toolbar"
      aria-label="Code symbols keyboard bar"
      className="code-keys-bar"
      style={{ bottom: bottomOffset }}
    >
      {CODE_KEYS.map((key) => (
        <button
          key={key}
          type="button"
          className="code-key-btn mono"
          aria-label={key === 'Tab' ? 'Insert Tab' : `Insert ${key}`}
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => insertCodeKey(editorView, key)}
        >
          {key}
        </button>
      ))}
    </div>
  );
}
