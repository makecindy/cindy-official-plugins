// A DOM just large enough for the settings page and the help MCP App page.
class FakeNode {
  constructor(tag, id = '') {
    Object.assign(this, {
      tagName: tag.toUpperCase(), id, hidden: false, disabled: false, value: '', checked: false, open: false,
      className: '', placeholder: '', type: '', alt: '', src: '', lang: '', dataset: {}, children: [], text: '',
    });
    this.style = { setProperty() {} };
    this.attributes = new Map();
    this.listeners = new Map();
  }
  get textContent() { return this.text + this.children.map((child) => child.textContent).join(''); }
  set textContent(value) { this.text = String(value); this.children = []; }
  append(...nodes) { this.children.push(...nodes); }
  appendChild(node) { this.children.push(node); return node; }
  setAttribute(name, value) { this.attributes.set(name, String(value)); }
  getAttribute(name) { return this.attributes.get(name) ?? null; }
  addEventListener(type, listener) { this.listeners.set(type, [...(this.listeners.get(type) ?? []), listener]); }
  removeEventListener(type, listener) { this.listeners.set(type, (this.listeners.get(type) ?? []).filter((l) => l !== listener)); }
  async dispatch(type, event = {}) {
    for (const listener of this.listeners.get(type) ?? []) await listener({ target: this, preventDefault() {}, ...event });
  }
  click() { return this.dispatch('click'); }
  querySelectorAll() { return []; }
  findAll(match) {
    return this.children.flatMap((child) => [...(match(child) ? [child] : []), ...child.findAll(match)]);
  }
}

export function fakeDocument() {
  const nodes = new Map();
  return {
    documentElement: new FakeNode('html'),
    getElementById(id) {
      if (!nodes.has(id)) nodes.set(id, new FakeNode('div', id));
      return nodes.get(id);
    },
    createElement: (tag) => new FakeNode(tag),
    querySelectorAll: () => [],
  };
}

export const quietTimers = {
  setTimeout: (fn, ms) => { const handle = setTimeout(fn, ms); handle.unref?.(); return handle; },
  setInterval: (fn, ms) => { const handle = setInterval(fn, ms); handle.unref?.(); return handle; },
  clearTimeout,
  clearInterval,
};

export async function until(check, what, timeoutMs = 3000) {
  const deadline = Date.now() + timeoutMs;
  while (!check()) {
    if (Date.now() > deadline) throw new Error('Timed out waiting for ' + what);
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}
