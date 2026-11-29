import { test } from 'node:test';
import assert from 'node:assert/strict';
import { emptyWorkspace, fields, listeners, S } from './app-harness.js';

const activations = [
  [
    'Enter',
    [
      ['keydown', { key: 'Enter' }],
      ['click', { detail: 0 }],
    ],
  ],
  [
    'Space',
    [
      ['keydown', { key: ' ' }],
      ['keyup', { key: ' ' }],
      ['click', { detail: 0 }],
    ],
  ],
  [
    'pointer',
    [
      ['mousedown', { button: 0 }],
      ['click', { detail: 1 }],
    ],
  ],
];

for (const [name, steps] of activations) {
  test(`${name} formats the description once using the editor selection`, t => {
    const data = emptyWorkspace();
    S.data = { ...data, tasks: [{ id: 't1', desc: 'hello' }] };
    const button = {
      tagName: 'BUTTON',
      dataset: { cmd: 'bold' },
      matches: () => false,
      closest: selector => (selector === '[data-cmd]' ? button : null),
    };
    const editor = {
      dataset: { rte: 't1' },
      innerHTML: 'hello',
      contains: node => node === textNode,
      focus() {},
    };
    const textNode = {};
    const savedRange = { commonAncestorContainer: textNode };
    let range = { ...savedRange, cloneRange: () => savedRange };
    const selection = {
      get rangeCount() {
        return Number(range !== null);
      },
      getRangeAt: () => range,
      removeAllRanges: () => {
        range = null;
      },
      addRange: value => {
        range = value;
      },
    };
    const calls = [];
    const document = globalThis.document;
    t.after(() => {
      globalThis.document = document;
      delete fields['#d-desc'];
    });
    fields['#d-desc'] = editor;
    globalThis.document = new Proxy(document, {
      get(target, key) {
        if (key === 'getSelection') return () => selection;
        if (key === 'execCommand') return (...args) => calls.push({ args, range: range?.commonAncestorContainer });
        return Reflect.get(target, key);
      },
    });

    const fire = (type, event) => listeners[type]?.forEach(listener => listener(event));
    fire('selectionchange', { target: document });
    if (name !== 'pointer') {
      fire('focusout', { target: editor, relatedTarget: button });
      range = null;
    }
    let mouseDownPrevented = false;
    for (const [type, props] of steps) {
      fire(type, {
        target: button,
        preventDefault() {
          if (type === 'mousedown') mouseDownPrevented = true;
        },
        stopPropagation() {},
        ...props,
      });
    }

    assert.deepEqual(calls, [{ args: ['bold', false, null], range: textNode }]);
    if (name === 'pointer') assert.ok(mouseDownPrevented);
  });
}
