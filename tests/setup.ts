import '@testing-library/jest-dom/vitest';

if (typeof HTMLElement !== 'undefined') {
  const originalGetBoundingClientRect = HTMLElement.prototype.getBoundingClientRect;

  if (typeof Element.prototype.scrollTo !== 'function') {
    Element.prototype.scrollTo = function scrollTo(
      optionsOrX?: ScrollToOptions | number,
      y?: number,
    ) {
      if (typeof optionsOrX === 'number') {
        this.scrollLeft = optionsOrX;
        if (typeof y === 'number') this.scrollTop = y;
      } else if (optionsOrX && typeof optionsOrX === 'object') {
        if (typeof optionsOrX.left === 'number') this.scrollLeft = optionsOrX.left;
        if (typeof optionsOrX.top === 'number') this.scrollTop = optionsOrX.top;
      }
      this.dispatchEvent(new Event('scroll'));
    };
  }

  function getDirectTreeChild(el: HTMLElement): HTMLElement | undefined {
    const children = el.children;
    if (!children) return undefined;
    for (let i = 0; i < children.length; i++) {
      const child = children[i] as HTMLElement | undefined;
      if (child?.getAttribute?.('role') === 'tree') return child;
    }
    return undefined;
  }

  Object.defineProperty(HTMLElement.prototype, 'clientHeight', {
    configurable: true,
    get(this: HTMLElement) {
      return getDirectTreeChild(this) ? 420 : 0;
    },
  });

  Object.defineProperty(HTMLElement.prototype, 'clientWidth', {
    configurable: true,
    get(this: HTMLElement) {
      return getDirectTreeChild(this) ? 420 : 0;
    },
  });

  Object.defineProperty(HTMLElement.prototype, 'scrollHeight', {
    configurable: true,
    get(this: HTMLElement) {
      const treeEl = getDirectTreeChild(this);
      if (!treeEl) return 0;
      return Number.parseFloat(treeEl.style.height || '0') || 420;
    },
  });

  HTMLElement.prototype.getBoundingClientRect = function getBoundingClientRect(this: HTMLElement) {
    if (getDirectTreeChild(this)) {
      return {
        x: 0,
        y: 0,
        top: 0,
        left: 0,
        right: 420,
        bottom: 420,
        width: 420,
        height: 420,
        toJSON: () => ({}),
      };
    }
    return originalGetBoundingClientRect.call(this);
  };
}
