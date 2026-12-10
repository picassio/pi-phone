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

  // window.chrome as Chrome on Android has it (PP-620): loadTimes and csi, nothing else (no app: Android's Chrome has no
  // extensions; no runtime). The phone's WebView has none. Measured on Chrome 157: two plain functions, unnamed, with a
  // prototype; their answers come from the document's own navigation timing, as Chrome's do.
  if (config.chrome && typeof window !== 'undefined' && self === window && !('chrome' in window)) {
    const originOf = describe(Performance.prototype, 'timeOrigin').get;
    const entries = Performance.prototype.getEntriesByType, now = Performance.prototype.now;
    const perf = performance, round = Math.round;
    const timing = () => {
      const navs = apply(entries, perf, ['navigation']);
      const paints = apply(entries, perf, ['paint']);
      let paint = 0;
      for (let i = 0; i < paints.length; i++) if (paints[i].name === 'first-paint') paint = paints[i].startTime;
      return { origin: apply(originOf, perf, []), nav: navs.length > 0 ? navs[0] : null, paint };
    };
    // Chrome's names and csi's transition codes for a navigation's kind (a link and a typed address are both 'navigate').
    const kind = (nav) => (nav && nav.type === 'reload' ? ['Reload', 16] : nav && nav.type === 'back_forward' ? ['BackForward', 6] : ['Other', 15]);
    const seconds = (origin, ms) => (ms > 0 ? (origin + ms) / 1000 : 0);
    const loadTimes = [function () {
      const t = timing(), nav = t.nav;
      const protocol = nav ? nav.nextHopProtocol : '';
      const tls = location.protocol === 'https:' && protocol !== '';
      return {
        requestTime: t.origin / 1000,
        startLoadTime: t.origin / 1000,
        commitLoadTime: seconds(t.origin, nav ? nav.responseStart : 0),
        finishDocumentLoadTime: seconds(t.origin, nav ? nav.domContentLoadedEventEnd : 0),
        finishLoadTime: seconds(t.origin, nav ? nav.loadEventEnd : 0),
        firstPaintTime: seconds(t.origin, t.paint),
        firstPaintAfterLoadTime: 0,
        navigationType: kind(nav)[0],
        wasFetchedViaSpdy: protocol === 'h2' || protocol === 'h3',
        wasNpnNegotiated: tls,
        npnNegotiatedProtocol: tls ? protocol : '',
        wasAlternateProtocolAvailable: false,
        connectionInfo: protocol === '' ? 'unknown' : protocol,
      };
    }][0];
    const csi = [function () {
      const t = timing(), nav = t.nav;
      return { startE: round(t.origin), onloadT: nav && nav.loadEventEnd > 0 ? round(t.origin + nav.loadEventEnd) : 0, pageT: apply(now, perf, []), tran: kind(nav)[1] };
    }][0];
    native(loadTimes);
    native(csi);
    define(window, 'chrome', { value: { loadTimes, csi }, writable: true, enumerable: true, configurable: true });
  }

  // WebRTC without the device's own addresses (PP-620): the phone's WebView gives its LAN and IPv6 addresses as host
  // candidates, where Chrome gives an mDNS name (<uuid>.local) and a related address of 0.0.0.0 port 0. Each surface a
  // page reads its own candidates from says the same here: the icecandidate event, the local descriptions and the offers
  // and answers made, getStats' local candidates, the selected pair, an ICE error's address. Pi's names go back to the
  // addresses where they are handed to the browser (a description set, a candidate added: two connections in one page
  // still connect); a peer elsewhere cannot resolve them, as it cannot resolve Chrome's outside the device's network.
  if (config.webrtc && self.RTCPeerConnection && self.RTCSessionDescription && self.RTCIceCandidate) {
    const Peer = RTCPeerConnection, Desc = RTCSessionDescription, Candidate = RTCIceCandidate;
    const Bytes = Uint8Array, cryptoOf = self.crypto, random = Crypto.prototype.getRandomValues;
    const hex = Number.prototype.toString, indexOf = String.prototype.indexOf, slice = String.prototype.slice;
    const isArray = Array.isArray, protoOf = O.getPrototypeOf, then = Promise.prototype.then;
    const SimpleMap = Map, mapGet = Map.prototype.get, mapSet = Map.prototype.set, mapDelete = Map.prototype.delete, mapKeys = Map.prototype.keys;
    const iterNext = protoOf(new Map().keys()).next, sizeOf = describe(Map.prototype, 'size').get;
    const IPV4 = /^\d{1,3}(\.\d{1,3}){3}$/;
    const names = O.create(null), addresses = O.create(null);
    // The descriptions Pi changed, by what it made of them: set again as they were.
    const made = new SimpleMap();
    const hiddenCandidates = new WeakMap(), hiddenDescs = new WeakMap();
    const isIp = (a) => typeof a === 'string' && (apply(test, IPV4, [a]) || apply(indexOf, a, [':']) >= 0);
    const zero = (a) => (apply(indexOf, a, [':']) >= 0 ? '::' : '0.0.0.0');
    const uuid = () => {
      const b = new Bytes(16);
      apply(random, cryptoOf, [b]);
      b[6] = (b[6] & 0x0f) | 0x40;
      b[8] = (b[8] & 0x3f) | 0x80;
      let s = '';
      for (let i = 0; i < 16; i++) {
        if (i === 4 || i === 6 || i === 8 || i === 10) s += '-';
        const h = apply(hex, b[i], [16]);
        s += h.length < 2 ? '0' + h : h;
      }
      return s;
    };
    const nameFor = (address) => {
      let name = names[address];
      if (name === undefined) {
        name = uuid() + '.local';
        names[address] = name;
        addresses[name] = address;
      }
      return name;
    };
    // One candidate line ("candidate:<foundation> <component> <transport> <priority> <address> <port> typ <type> ..."):
    // a host's address as its name, a related address as 0.0.0.0 (or ::) port 0. `back`: Pi's names to the addresses.
    const candidateLine = (line, back) => {
      if (typeof line !== 'string') return line;
      const parts = apply(split, line, [' ']);
      let typ = -1;
      for (let i = 6; i < parts.length - 1; i++) if (parts[i] === 'typ') { typ = i; break; }
      if (typ < 0) return line;
      let changed = false;
      if (back) {
        const address = addresses[parts[4]];
        if (address !== undefined) { parts[4] = address; changed = true; }
      } else {
        if (parts[typ + 1] === 'host' && isIp(parts[4])) { parts[4] = nameFor(parts[4]); changed = true; }
        for (let i = typ + 2; i < parts.length - 1; i++) {
          if (parts[i] === 'raddr' && isIp(parts[i + 1]) && parts[i + 1] !== zero(parts[i + 1])) {
            parts[i + 1] = zero(parts[i + 1]);
            for (let j = typ + 2; j < parts.length - 1; j++) if (parts[j] === 'rport') parts[j + 1] = '0';
            changed = true;
          }
        }
      }
      return changed ? apply(join, parts, [' ']) : line;
    };
    // A description's SDP: its candidate lines as above; a connection line or RTCP address that is a hidden host's, 0.0.0.0.
    const sdpHidden = (sdp) => {
      if (typeof sdp !== 'string') return sdp;
      const lines = apply(split, sdp, ['\r\n']);
      let changed = false;
      for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        if (apply(indexOf, line, ['a=candidate:']) === 0) {
          const hidden = 'a=' + candidateLine(apply(slice, line, [2]), false);
          if (hidden !== line) { lines[i] = hidden; changed = true; }
        }
      }
      for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        if (apply(indexOf, line, ['c=IN IP']) === 0 || apply(indexOf, line, ['a=rtcp:']) === 0) {
          const parts = apply(split, line, [' ']);
          const last = parts[parts.length - 1];
          if (names[last] !== undefined) {
            parts[parts.length - 1] = zero(last);
            lines[i] = apply(join, parts, [' ']);
            changed = true;
          }
        }
      }
      if (!changed) return sdp;
      const out = apply(join, lines, ['\r\n']);
      apply(mapSet, made, [out, sdp]);
      if (apply(sizeOf, made, []) > 50) apply(mapDelete, made, [apply(iterNext, apply(mapKeys, made, []), []).value]);
      return out;
    };
    const hideCandidate = (c) => {
      if (!c || typeof c !== 'object') return c;
      const known = apply(weakGet, hiddenCandidates, [c]);
      if (known !== undefined) return known;
      const line = c.candidate;
      const hidden = candidateLine(line, false);
      const out = hidden === line ? c : new Candidate({ candidate: hidden, sdpMid: c.sdpMid, sdpMLineIndex: c.sdpMLineIndex, usernameFragment: c.usernameFragment });
      apply(weakSet, hiddenCandidates, [c, out]);
      return out;
    };
    const hideDesc = (d) => {
      if (!d || typeof d !== 'object') return d;
      const known = apply(weakGet, hiddenDescs, [d]);
      const sdp = d.sdp;
      if (known !== undefined && known.sdp === sdp) return known.out;
      const hidden = sdpHidden(sdp);
      const out = hidden === sdp ? d : new Desc({ type: d.type, sdp: hidden });
      apply(weakSet, hiddenDescs, [d, { sdp, out }]);
      return out;
    };
    // What a page hands back to the browser: as it was before Pi hid it.
    const restoreDesc = (d) => {
      if (!d || typeof d !== 'object') return d;
      const sdp = d.sdp;
      const original = typeof sdp === 'string' ? apply(mapGet, made, [sdp]) : undefined;
      return original === undefined ? d : { type: d.type, sdp: original };
    };
    const restoreCandidate = (c) => {
      if (!c || typeof c !== 'object') return c;
      const line = c.candidate;
      const back = candidateLine(line, true);
      return back === line ? c : { candidate: back, sdpMid: c.sdpMid, sdpMLineIndex: c.sdpMLineIndex, usernameFragment: c.usernameFragment };
    };
    const hidingPromise = (promise) => apply(then, promise, [hideDesc]);
    const P = Peer.prototype;
    for (const key of ['localDescription', 'currentLocalDescription', 'pendingLocalDescription']) getter(P, key, hideDesc);
    for (const key of ['createOffer', 'createAnswer']) {
      method(P, key, (own, self, args, fn) => {
        // The old form: (success, failure, options).
        if (typeof args[0] === 'function') {
          const success = args[0];
          args[0] = (d) => apply(success, undefined, [hideDesc(d)]);
          return call(own, self, args, fn);
        }
        return hidingPromise(call(own, self, args, fn));
      });
    }
    for (const key of ['setLocalDescription', 'setRemoteDescription']) {
      method(P, key, (own, self, args, fn) => {
        if (args.length > 0) args[0] = restoreDesc(args[0]);
        return call(own, self, args, fn);
      });
    }
    method(P, 'addIceCandidate', (own, self, args, fn) => {
      if (args.length > 0) args[0] = restoreCandidate(args[0]);
      return call(own, self, args, fn);
    });
    if (self.RTCPeerConnectionIceEvent) getter(RTCPeerConnectionIceEvent.prototype, 'candidate', hideCandidate);
    // An ICE error's local address: not yet given in a candidate, as the page would see it (null), and its port too.
    if (self.RTCPeerConnectionIceErrorEvent) {
      const E = RTCPeerConnectionIceErrorEvent.prototype;
      const addressOf = describe(E, 'address');
      getter(E, 'address', (value) => (isIp(value) ? null : value));
      if (addressOf && addressOf.get) getter(E, 'port', (value, self) => (isIp(apply(addressOf.get, self, [])) ? null : value));
    }
    if (self.RTCIceTransport) {
      method(RTCIceTransport.prototype, 'getSelectedCandidatePair', (own, self, args, fn) => {
        const pair = call(own, self, args, fn);
        if (pair && typeof pair === 'object' && pair.local) pair.local = hideCandidate(pair.local);
        return pair;
      });
    }
    // getStats' local candidates: their address as above, wherever the report is read (get, forEach, its iterators).
    if (self.RTCStatsReport) {
      const fix = (stat) => {
        if (!stat || typeof stat !== 'object' || stat.type !== 'local-candidate') return stat;
        if (stat.candidateType === 'host') {
          if (isIp(stat.address)) stat.address = nameFor(stat.address);
          if (isIp(stat.ip)) stat.ip = nameFor(stat.ip);
        } else if (isIp(stat.relatedAddress) && stat.relatedAddress !== zero(stat.relatedAddress)) {
          stat.relatedAddress = zero(stat.relatedAddress);
          stat.relatedPort = 0;
        }
        return stat;
      };
      const S = RTCStatsReport.prototype;
      method(S, 'get', (own, self, args, fn) => fix(call(own, self, args, fn)));
      method(S, 'forEach', (own, self, args, fn) => {
        const each = args[0];
        if (typeof each === 'function') args[0] = (value, key, report) => apply(each, args[1], [fix(value), key, report]);
        return call(own, self, args, fn);
      });
      let nextDone = false;
      const nextPatched = (iterator) => {
        if (nextDone || !iterator || typeof iterator !== 'object') return iterator;
        nextDone = true;
        method(protoOf(iterator), 'next', (own, self, args, fn) => {
          const step = call(own, self, args, fn);
          if (step && !step.done) {
            if (isArray(step.value)) fix(step.value[1]);
            else fix(step.value);
          }
          return step;
        });
        return iterator;
      };
      const sameIterator = S[Symbol.iterator] === S.entries;
      method(S, 'entries', (own, self, args, fn) => nextPatched(call(own, self, args, fn)));
      method(S, 'values', (own, self, args, fn) => nextPatched(call(own, self, args, fn)));
      if (sameIterator) define(S, Symbol.iterator, { ...describe(S, Symbol.iterator), value: S.entries });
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
