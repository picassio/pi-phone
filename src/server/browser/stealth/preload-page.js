(function (config) {
  'use strict';
  // Pi's browser's stealth preload (PP-619, `preload.ts`): runs in the page's own world before its scripts, in every
  // frame. It fixes only what the browser gives away by itself, leaves no global behind, and every function it puts in
  // place reads as native code: its toString, name, length, no prototype, not a constructor, and errors thrown through
  // it carry the stack a native one would (no frame of this script).
  const O = Object, R = Reflect;
  const define = O.defineProperty, describe = O.getOwnPropertyDescriptor;
  const apply = R.apply, capture = Error.captureStackTrace;
  const nativeToString = Function.prototype.toString;
  // The page's scripts may change these later: only the browser's own are used (no iterator, no spread at run time).
  const split = String.prototype.split, join = Array.prototype.join, test = RegExp.prototype.test;
  const push = Array.prototype.push, splice = Array.prototype.splice;
  const natives = new WeakMap();
  const weakGet = WeakMap.prototype.get, weakSet = WeakMap.prototype.set;
  const POSITION = /:\d+:\d+\)?$/;

  /** An error thrown through `wrapper`, its stack as if `wrapper` were native: its frames (and those above it) gone. */
  const clean = (error, wrapper) => {
    if (error === null || typeof error !== 'object' || typeof error.stack !== 'string' || typeof capture !== 'function') return error;
    try {
      const before = apply(split, error.stack, ['\n']);
      const lines = [];
      capture(error, wrapper);
      const after = apply(split, error.stack, ['\n']);
      lines[0] = after[0];
      for (let i = 1; i < before.length; i++) {
        if (apply(test, POSITION, [before[i]])) break;
        lines[lines.length] = before[i];
      }
      for (let i = 1; i < after.length; i++) lines[lines.length] = after[i];
      error.stack = apply(join, lines, ['\n']);
    } catch (ignored) {}
    return error;
  };
  /** Call the browser's own `fn`, as `wrapper` would natively. */
  const call = (fn, self, args, wrapper) => {
    try {
      return apply(fn, self, args);
    } catch (error) {
      throw clean(error, wrapper);
    }
  };
  /** Make `fn` read as native code, named and as long as `like` (the function it stands for) or as given. */
  const native = (fn, like, name) => {
    const length = like ? like.length : fn.length;
    define(fn, 'length', { value: length, writable: false, enumerable: false, configurable: true });
    if (name !== undefined) define(fn, 'name', { value: name, writable: false, enumerable: false, configurable: true });
    apply(weakSet, natives, [fn, 'function ' + fn.name + '() { [native code] }']);
    return fn;
  };

  // This frame's functions, and those of the same-origin frames around it and in it (each frame's own lookup, swapped
  // through toString with the secret below), so a function of one reads as native code from another's realm too.
  const own = (fn) => apply(weakGet, natives, [fn]);
  const others = [];
  try {
    for (let w = typeof window === 'undefined' ? null : window; w !== null && w !== w.parent; ) {
      w = w.parent;
      const theirs = apply(w.Function.prototype.toString, undefined, [config.secret, own]);
      if (typeof theirs === 'function') others[others.length] = theirs;
    }
  } catch (ignored) {}
  const lookup = (fn) => {
    const known = own(fn);
    if (known !== undefined) return known;
    for (let i = 0; i < others.length; i++) {
      const theirs = others[i](fn);
      if (theirs !== undefined) return theirs;
    }
    return undefined;
  };

  // Function.prototype.toString: native code for the functions above, the browser's own answer for every other. Given
  // `undefined` for this, the tab's secret (a random string only Pi's preload knows: a native toString ignores its
  // arguments) and a frame's own lookup, it keeps that lookup and hands back its own.
  const toString = {
    toString() {
      if (this === undefined && arguments.length === 2 && arguments[0] === config.secret && typeof arguments[1] === 'function') {
        others[others.length] = arguments[1];
        return own;
      }
      const known = lookup(this);
      return known !== undefined ? known : call(nativeToString, this, arguments, toString);
    },
  }.toString;
  native(toString, nativeToString);
  define(Function.prototype, 'toString', { ...describe(Function.prototype, 'toString'), value: toString });

  /** Put a getter in place of `owner[key]`'s, answering `get(original)` where `when(original)` holds. */
  const getter = (owner, key, answer) => {
    const was = owner && describe(owner, key);
    if (!was || typeof was.get !== 'function') return;
    const own = was.get;
    const holder = {
      get [key]() {
        const value = call(own, this, [], fn);
        return answer(value, this);
      },
    };
    const fn = native(describe(holder, key).get, own, 'get ' + key);
    define(owner, key, { ...was, get: fn });
  };
  /** Put a method in place of `owner[key]`, given the original, `this` and the arguments. */
  const method = (owner, key, run) => {
    const was = owner && describe(owner, key);
    if (!was || typeof was.value !== 'function') return;
    const own = was.value;
    const holder = {
      [key](...args) {
        return run(own, this, args, fn);
      },
    };
    const fn = native(holder[key], own);
    define(owner, key, { ...was, value: fn });
  };

  // navigator.webdriver: false, as a person's Chrome says (the launch flags make it so; a browser that ignores them).
  // A worker's navigator has none.
  if (config.webdriver && self.Navigator) getter(Navigator.prototype, 'webdriver', () => false);

  // WebGL's GPU: a software renderer (SwiftShader, llvmpipe, Windows' Basic Render Driver) is a computer with no GPU,
  // which a person's is not: the platform's usual GPU instead. A real GPU is left as it is.
  if (config.webgl) {
    const software = /SwiftShader|llvmpipe|softpipe|Basic Render Driver/i;
    for (const name of ['WebGLRenderingContext', 'WebGL2RenderingContext']) {
      const type = self[name];
      if (!type) continue;
      method(type.prototype, 'getParameter', (own, self, args, fn) => {
        const value = call(own, self, args, fn);
        if (typeof value === 'string' && (args[0] === 0x9245 || args[0] === 0x9246)) {
          const renderer = call(own, self, [0x9246], fn);
          if (typeof renderer === 'string' && apply(test, software, [renderer])) return args[0] === 0x9245 ? config.webgl.vendor : config.webgl.renderer;
        }
        return value;
      });
    }
  }

  // The window around the page: a headless browser has none of its own (its outer size is its window's, whatever size
  // the page is laid out at); a person's window is the page with its tabs and toolbar above.
  if (config.outer && typeof window !== 'undefined' && self === window) {
    const inner = describe(window, 'innerHeight');
    const innerW = describe(window, 'innerWidth');
    if (inner && inner.get && innerW && innerW.get) {
      getter(window, 'outerHeight', (value, self) => apply(inner.get, self, []) + config.outer.height);
      getter(window, 'outerWidth', (value, self) => apply(innerW.get, self, []));
    }
  }

  // The permissions a page asks for (Pi's browser's permission watch, PP-376): noted where the page cannot see them,
  // and told to Pi's own world on a channel only it knows the name of (a DOM event of a random name).
  if (config.channel && typeof window !== 'undefined' && self === window) {
    const asked = [];
    const add = EventTarget.prototype.addEventListener;
    const send = EventTarget.prototype.dispatchEvent;
    // Entries are strings ("<name> <origin>"), so nothing the page can hook (toJSON, iterators) runs on them.
    const Custom = CustomEvent;
    const keep = (entry) => {
      apply(push, asked, [entry]);
      if (asked.length > 10) apply(splice, asked, [0, asked.length - 10]);
    };
    const note = (names) => {
      for (let i = 0; i < names.length; i++) {
        const entry = names[i] + ' ' + location.origin;
        let top = null;
        try { top = window.top !== window && window.top.location.origin === location.origin ? window.top : null; } catch (ignored) {}
        if (top) apply(send, top, [new Custom(config.channel + '-note', { detail: entry })]);
        else keep(entry);
      }
    };
    apply(add, window, [config.channel + '-note', (event) => {
      if (typeof event.detail === 'string') keep(event.detail);
    }]);
    apply(add, window, [config.channel, () => {
      const list = apply(splice, asked, [0, asked.length]);
      apply(send, window, [new Custom(config.channel + '-answer', { detail: apply(join, list, ['\n']) })]);
    }]);
    const watch = (owner, key, names) => {
      method(owner, key, (own, self, args, fn) => {
        note(typeof names === 'function' ? apply(names, undefined, args) : names);
        return call(own, self, args, fn);
      });
    };
    if (self.Geolocation) {
      watch(Geolocation.prototype, 'getCurrentPosition', ['geolocation']);
      watch(Geolocation.prototype, 'watchPosition', ['geolocation']);
    }
    if (self.MediaDevices) watch(MediaDevices.prototype, 'getUserMedia', (want) => {
      const names = [];
      if (want && want.video) names[names.length] = 'camera';
      if (want && want.audio) names[names.length] = 'microphone';
      return names;
    });
    if (self.Notification) watch(Notification, 'requestPermission', ['notifications']);
    if (self.Clipboard) {
      watch(Clipboard.prototype, 'readText', ['clipboard']);
      watch(Clipboard.prototype, 'read', ['clipboard']);
    }
  }
})
