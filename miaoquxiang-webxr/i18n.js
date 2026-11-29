// The desktop workbench and task view use the same Host-selected language.
const WebXRLocale = (() => {
  let locale = 'en';
  let messages = {};
  const supported = new Set(['zh-CN', 'en', 'ja', 'ko']);

  async function load() {
    try {
      const response = await fetch('/app-context');
      if (!response.ok) throw new Error('HTTP ' + response.status);
      const { context } = await response.json();
      const selected = context?.uiLocale ?? context?.locale;
      if (supported.has(selected)) locale = selected;
    } catch (error) {
      console.error('WEBXR_HOST_LOCALE_UNAVAILABLE', error);
    }
    if (locale !== 'zh-CN') {
      try {
        const response = await fetch('ui-locales/' + locale + '.json');
        if (!response.ok) throw new Error('HTTP ' + response.status);
        messages = await response.json();
      } catch (error) {
        console.error('WEBXR_UI_LOCALE_UNAVAILABLE', locale, error);
        if (locale !== 'en') {
          locale = 'en';
          const response = await fetch('ui-locales/en.json');
          if (!response.ok) throw new Error('HTTP ' + response.status);
          messages = await response.json();
        }
      }
    }
    document.documentElement.lang = locale;
  }

  function text(source, values = {}) {
    const message = messages[source] ?? source;
    return message.replace(/\{(\w+)\}/g, (match, key) => Object.hasOwn(values, key) ? values[key] : match);
  }

  function applyPage() {
    if (locale === 'zh-CN') return;
    document.title = text(document.title);
    const tree = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let node; (node = tree.nextNode());) {
      const source = node.nodeValue.trim();
      if (Object.hasOwn(messages, source)) node.nodeValue = node.nodeValue.replace(source, () => messages[source]);
    }
    const attributes = ['aria-label', 'title', 'alt', 'placeholder'];
    document.querySelectorAll(attributes.map(name => '[' + name + ']').join(',')).forEach(element => {
      for (const name of attributes) {
        const source = element.getAttribute(name);
        if (Object.hasOwn(messages, source)) element.setAttribute(name, messages[source]);
      }
    });
  }

  return { load, applyPage, text, get locale() { return locale; } };
})();
