'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const M = require('../state-machines.js');

// ── 1. FSM Kernel Validation & Registry Introspection ──

test('createMachine validates unknown initial or target states', () => {
    assert.throws(() => {
        M.createMachine({ id: 'bad', initial: 'missing', states: { a: {} } });
    }, /initial state/);

    assert.throws(() => {
        M.createMachine({
            id: 'badTarget',
            initial: 'a',
            states: { a: { on: { GO: { target: 'ghost' } } } },
        });
    }, /targets unknown state/);
});

test('registry tracks bounded history, snapshots, and Mermaid diagrams', () => {
    const registry = M.createRegistry({ maxHistory: 3 });
    const theme = registry.register(M.specs.createThemeMachineSpec('light'));
    registry.register(M.specs.createLoaderMachineSpec());

    theme.send('TOGGLE');
    theme.send('TOGGLE');
    theme.send('SET', { theme: 'invalid-theme' }); // rejected by guard
    theme.send('TOGGLE');

    const history = registry.getHistory();
    assert.equal(history.length, 3);
    assert.equal(history[0].seq, 2);
    assert.equal(history[1].accepted, false);
    assert.equal(history[1].reason, 'guard_rejected');
    assert.equal(history[2].to, 'dark');

    const snapshot = registry.getSnapshot();
    assert.equal(snapshot.machines.theme.state, 'dark');
    assert.ok(Array.isArray(snapshot.machines.theme.availableEvents));
    assert.equal(snapshot.totalEvents, 4);

    // Must be cleanly JSON-serializable for AX inspection
    assert.doesNotThrow(() => JSON.stringify(snapshot));
    assert.doesNotThrow(() => JSON.stringify(registry.getMachines()));

    const mermaid = registry.toMermaid('theme');
    assert.match(mermaid, /^stateDiagram-v2/);
    assert.match(mermaid, /light --> dark: TOGGLE/);
    assert.match(mermaid, /dark --> light: TOGGLE/);
});

// ── 2. App Boot & Capability Resilience Machine ──

test('app machine transitions to ready or degraded depending on recorded reasons', () => {
    const clean = M.createMachine(M.specs.createAppMachineSpec());
    clean.send('DOM_READY', { page: 'index', capabilities: { gsap: true, scrollTrigger: true, lenis: true } });
    assert.equal(clean.getSnapshot().state, 'booting');
    clean.send('BOOT_COMPLETE');
    assert.equal(clean.getSnapshot().state, 'ready');

    const offline = M.createMachine(M.specs.createAppMachineSpec());
    offline.send('DOM_READY', { page: 'index', capabilities: { gsap: false } });
    offline.send('DEGRADE', { reason: 'gsap_unavailable' });
    offline.send('DEGRADE', { reason: 'gsap_unavailable' }); // deduplicated
    offline.send('BOOT_COMPLETE');
    assert.equal(offline.getSnapshot().state, 'degraded');
    assert.deepEqual(offline.getSnapshot().context.degradedReasons, ['gsap_unavailable']);
});

// ── 3. Theme Preference Machine ──

test('theme machine validates inputs, toggles, and syncs externally', () => {
    const theme = M.createMachine(M.specs.createThemeMachineSpec('corrupted'));
    assert.equal(theme.getSnapshot().state, 'light');

    const badHydrate = theme.send('HYDRATE', { theme: 'neon' });
    assert.equal(badHydrate.accepted, false);
    assert.equal(theme.getSnapshot().state, 'light');

    theme.send('HYDRATE', { theme: 'dark' });
    assert.equal(theme.getSnapshot().state, 'dark');
    assert.equal(theme.getSnapshot().context.source, 'storage');

    theme.send('TOGGLE', { persisted: true });
    assert.equal(theme.getSnapshot().state, 'light');
    assert.equal(theme.getSnapshot().context.source, 'user');

    theme.send('SYNC_EXTERNAL', { theme: 'dark' });
    assert.equal(theme.getSnapshot().state, 'dark');
    assert.equal(theme.getSnapshot().context.source, 'external');
});

// ── 4. Intro Loader Machine ──

test('loader machine follows full choreography and supports safe skip', () => {
    const loader = M.createMachine(M.specs.createLoaderMachineSpec());
    assert.equal(loader.send('START').state, 'revealing_brand');
    assert.equal(loader.send('BRAND_REVEALED').state, 'holding');
    assert.equal(loader.send('HOLD_COMPLETE').state, 'hiding_brand');
    assert.equal(loader.send('BRAND_HIDDEN').state, 'exiting');
    assert.equal(loader.send('EXIT_COMPLETE').state, 'dismissed');
    assert.equal(loader.send('SKIP').accepted, false);

    const skipped = M.createMachine(M.specs.createLoaderMachineSpec());
    skipped.send('SKIP', { reason: 'reduced_motion' });
    assert.equal(skipped.getSnapshot().state, 'skipped');
    assert.equal(skipped.getSnapshot().context.skipReason, 'reduced_motion');
});

// ── 5. Smooth Scroll & Ref-Counted Lock Machine ──

test('scroll machine manages Lenis/native modes, anchor jumps, and ref-counted locks', () => {
    const scroll = M.createMachine(M.specs.createScrollMachineSpec());
    scroll.send('INIT_LENIS');
    assert.equal(scroll.getSnapshot().state, 'active');

    scroll.send('SCROLL_TO_ANCHOR', { targetId: 'footer' });
    assert.equal(scroll.getSnapshot().state, 'scrolling_to_anchor');
    assert.equal(scroll.getSnapshot().context.targetId, 'footer');

    // Locking interrupts anchor jump cleanly
    scroll.send('LOCK', { owner: 'focus' });
    scroll.send('LOCK', { owner: 'menu' });
    assert.equal(scroll.getSnapshot().state, 'locked');
    assert.deepEqual(scroll.getSnapshot().context.lockOwners, ['focus', 'menu']);

    // Unlocking one owner keeps scroll locked until all owners release
    scroll.send('UNLOCK', { owner: 'focus' });
    assert.equal(scroll.getSnapshot().state, 'locked');
    scroll.send('UNLOCK', { owner: 'menu' });
    assert.equal(scroll.getSnapshot().state, 'active');

    // Native mode restores native_fallback after unlock
    const nativeScroll = M.createMachine(M.specs.createScrollMachineSpec());
    nativeScroll.send('INIT_NATIVE');
    nativeScroll.send('LOCK', { owner: 'focus' });
    nativeScroll.send('UNLOCK', { owner: 'focus' });
    assert.equal(nativeScroll.getSnapshot().state, 'native_fallback');
});

// ── 6. JSON Fetch Fallback & Gallery Pipeline Machines ──

test('jsonFetch machine handles fetch success and XHR fallback cleanly', () => {
    const fetcher = M.createMachine(M.specs.createJsonFetchMachineSpec('./data/config.json'));
    fetcher.send('START', { path: './data/config.json' });
    fetcher.send('FETCH_FAILED', { error: 'TypeError: Failed to fetch' });
    assert.equal(fetcher.getSnapshot().state, 'fallback_xhr');
    fetcher.send('XHR_SUCCESS', { status: 0 });
    assert.equal(fetcher.getSnapshot().state, 'resolved');
    assert.equal(fetcher.getSnapshot().context.transport, 'xhr');

    // Reusable for subsequent sequential requests
    fetcher.send('START', { path: './data/photos.json' });
    fetcher.send('FETCH_SUCCESS', { status: 200 });
    assert.equal(fetcher.getSnapshot().state, 'resolved');
    assert.equal(fetcher.getSnapshot().context.transport, 'fetch');
});

test('gallery machine distinguishes ready, empty, and error states', () => {
    const g = M.createMachine(M.specs.createGalleryMachineSpec('den0uvu8n'));
    g.send('START');
    g.send('CONFIG_LOADED', { cloudName: 'custom-cloud' });
    assert.equal(g.getSnapshot().context.cloudName, 'custom-cloud');
    g.send('PHOTOS_LOADED', { count: 46, transport: 'fetch' });
    assert.equal(g.getSnapshot().state, 'rendering');
    g.send('RENDER_COMPLETE', { count: 46 });
    assert.equal(g.getSnapshot().state, 'settling_layout');
    g.send('LAYOUT_SETTLED');
    assert.equal(g.getSnapshot().state, 'ready');

    const gEmpty = M.createMachine(M.specs.createGalleryMachineSpec('den0uvu8n'));
    gEmpty.send('START');
    gEmpty.send('CONFIG_FALLBACK');
    gEmpty.send('PHOTOS_LOADED', { count: 0, transport: 'fetch' });
    assert.equal(gEmpty.getSnapshot().state, 'empty');

    const gErr = M.createMachine(M.specs.createGalleryMachineSpec('den0uvu8n'));
    gErr.send('START');
    gErr.send('CONFIG_FALLBACK');
    gErr.send('PHOTOS_FAILED', { error: 'HTTP 500' });
    assert.equal(gErr.getSnapshot().state, 'error');
});

// ── 7. Focus Mode & Token-Guarded High-Res Image Upgrade Machines ──

test('focus machine supports opening, switching, interruption during closing, and EXIF modes', () => {
    const focus = M.createMachine(M.specs.createFocusMachineSpec());
    const filmPhoto = {
        id: '1',
        title: 'road',
        category: '35mm',
        exif: { camera: 'Zenith E', lens: 'Helios 44-2', filmStock: '' },
    };
    const digitalPhoto = {
        id: '2',
        title: 'yield',
        category: 'Tromso',
        exif: { camera: 'OM-D EM-5 MkIII', lens: '12-45mm', aperture: 'f/4', shutter: '1/250s', iso: '200' },
    };
    const barePhoto = { id: '3', title: 'bare', category: 'General', exif: { aperture: 'N/A', shutter: 'N/A', iso: 'Unknown' } };

    focus.send('OPEN', { index: 0, photo: filmPhoto, photoCount: 3 });
    assert.equal(focus.getSnapshot().state, 'opening');
    assert.equal(focus.getSnapshot().context.exifMode, 'film');
    assert.equal(focus.getSnapshot().context.exifFields.length, 2);

    focus.send('OPEN_COMPLETE');
    assert.equal(focus.getSnapshot().state, 'open');

    // Switch photo in-place via SELECT
    focus.send('SELECT', { index: 1, photo: digitalPhoto, photoCount: 3 });
    assert.equal(focus.getSnapshot().state, 'open');
    assert.equal(focus.getSnapshot().context.activeIndex, 1);
    assert.equal(focus.getSnapshot().context.triggerIndex, 0);
    assert.equal(focus.getSnapshot().context.exifMode, 'digital');
    assert.equal(focus.getSnapshot().context.exifFields.length, 5);

    // Selecting the same index is rejected cleanly
    assert.equal(focus.send('SELECT', { index: 1, photo: digitalPhoto }).accepted, false);

    // Interrupting close by immediately opening another photo
    focus.send('CLOSE');
    assert.equal(focus.getSnapshot().state, 'closing');
    focus.send('OPEN', { index: 2, photo: barePhoto, photoCount: 3 });
    assert.equal(focus.getSnapshot().state, 'opening');
    assert.equal(focus.getSnapshot().context.exifMode, 'empty');

    focus.send('CLOSE');
    focus.send('CLOSE_COMPLETE');
    assert.equal(focus.getSnapshot().state, 'closed');
    assert.equal(focus.getSnapshot().context.activeIndex, -1);
});

test('focusImage machine rejects stale async onload callbacks across photo switch and close', () => {
    const img = M.createMachine(M.specs.createFocusImageMachineSpec());

    img.send('LOAD_START', {
        photoId: '1',
        previewSrc: 'thumb-1.jpg',
        highResSrc: 'full-1.jpg',
        naturalAspect: 1.5,
    });
    const token1 = img.getSnapshot().context.requestToken;
    assert.equal(img.getSnapshot().state, 'preview');

    // Rapid switch to photo 2 before photo 1 finishes loading
    img.send('LOAD_START', {
        photoId: '2',
        previewSrc: 'thumb-2.jpg',
        highResSrc: 'full-2.jpg',
        naturalAspect: 0.75,
    });
    const token2 = img.getSnapshot().context.requestToken;
    assert.ok(token2 > token1);

    // Stale completion for photo 1 MUST be rejected
    const stale = img.send('HIGHRES_LOADED', { requestToken: token1 });
    assert.equal(stale.accepted, false);
    assert.equal(img.getSnapshot().state, 'preview');

    // Close overlay invalidates token2
    img.send('RESET');
    assert.equal(img.getSnapshot().state, 'idle');
    assert.equal(img.send('HIGHRES_LOADED', { requestToken: token2 }).accepted, false);

    // Fallback when preview exists but high-res fails
    img.send('LOAD_START', {
        photoId: '3',
        previewSrc: 'thumb-3.jpg',
        highResSrc: 'full-3.jpg',
    });
    const token3 = img.getSnapshot().context.requestToken;
    img.send('HIGHRES_FAILED', { requestToken: token3 });
    assert.equal(img.getSnapshot().state, 'fallback');

    // Error when neither preview nor high-res works
    img.send('LOAD_START', { photoId: '4', previewSrc: '', highResSrc: 'broken.jpg' });
    const token4 = img.getSnapshot().context.requestToken;
    assert.equal(img.getSnapshot().state, 'loading');
    img.send('HIGHRES_FAILED', { requestToken: token4 });
    assert.equal(img.getSnapshot().state, 'error');
});

// ── 8. HTML Text-Split Lexer FSM ──

test('textSplitLexer preserves inline tags, HTML entities, and normalizes whitespace', () => {
    const res1 = M.renderSplitHeroHTML('for <i>things</i>');
    assert.equal(res1.plainText, 'for things');
    assert.ok(res1.html.includes('<i><span class="hero__char" aria-hidden="true">t</span>'));
    assert.ok(res1.html.includes('aria-hidden="true">&nbsp;</span><i>'));

    // HTML entity stays atomic instead of breaking into 5 spans
    const res2 = M.renderSplitHeroHTML('  Light   &amp; <i>Shadow</i>\n  ');
    assert.equal(res2.plainText, 'Light & Shadow');
    assert.ok(res2.html.includes('<span class="hero__char" aria-hidden="true">&amp;</span>'));
    assert.ok(!res2.html.includes('>a</span><span class="hero__char" aria-hidden="true">m</span>'));

    // Bare ampersand without entity terminator degrades cleanly to text
    const res3 = M.tokenizeHeroHTML('A & B');
    assert.equal(res3.plainText, 'A & B');
    assert.equal(res3.finalState, 'TEXT');
});

test('parseAspectRatio validates and formats ratios safely', () => {
    assert.deepEqual(M.parseAspectRatio('4:3'), { width: 4, height: 3, ratio: 4 / 3, css: '4 / 3' });
    assert.equal(M.parseAspectRatio('Unknown'), null);
    assert.equal(M.parseAspectRatio('0:4'), null);
});

// ── 9. End-to-End Degraded / Reduced-Motion Boot Integration (app.js in sandbox VM) ──

test('app.js boots cleanly without GSAP/Lenis, reveals content, and exposes window.Noumena', async () => {
    const stateMachinesSrc = fs.readFileSync(path.join(__dirname, '..', 'state-machines.js'), 'utf8');
    const appSrc = fs.readFileSync(path.join(__dirname, '..', 'app.js'), 'utf8');
    const photosJson = JSON.parse(
        fs.readFileSync(path.join(__dirname, '..', 'data', 'photos.json'), 'utf8')
    );

    function createFakeEl(tag, attrs = {}) {
        const listeners = new Map();
        const classes = new Set();
        const children = [];
        const el = {
            tagName: tag.toUpperCase(),
            attributes: Object.assign({}, attrs),
            dataset: {},
            style: {},
            innerHTML: '',
            textContent: '',
            children,
            className: '',
            classList: {
                add: (c) => classes.add(c),
                remove: (c) => classes.delete(c),
                contains: (c) => classes.has(c),
            },
            setAttribute(k, v) {
                this.attributes[k] = String(v);
            },
            getAttribute(k) {
                return Object.prototype.hasOwnProperty.call(this.attributes, k)
                    ? this.attributes[k]
                    : null;
            },
            removeAttribute(k) {
                delete this.attributes[k];
            },
            addEventListener(type, fn) {
                if (!listeners.has(type)) listeners.set(type, []);
                listeners.get(type).push(fn);
            },
            dispatchEvent(type, eventObj = {}) {
                const fns = listeners.get(type) || [];
                fns.forEach((fn) => fn.call(el, eventObj));
            },
            appendChild(child) {
                children.push(child);
                return child;
            },
            querySelector(sel) {
                if (sel === 'img') return children.find((c) => c.tagName === 'IMG') || null;
                if (sel === '.loader__text') return children[0] || null;
                if (sel.startsWith('.gallery-item[data-index="')) {
                    const idx = sel.slice('.gallery-item[data-index="'.length, -2);
                    return children.find((c) => c.dataset.index === idx) || null;
                }
                return null;
            },
            querySelectorAll() {
                return [];
            },
            contains() {
                return false;
            },
            focus() {},
            scrollIntoView() {
                el.scrolledIntoView = true;
            },
        };
        return el;
    }

    const docEl = createFakeEl('html', { 'data-theme': 'light' });
    const bodyEl = createFakeEl('body');
    const loaderText = createFakeEl('span');
    const loaderEl = createFakeEl('div');
    loaderEl.appendChild(loaderText);
    const themeToggle = createFakeEl('button');
    const heroLine = createFakeEl('span');
    heroLine.innerHTML = 'Photo <i>album</i>';
    const heroTitle = createFakeEl('h1');
    heroTitle.querySelectorAll = (sel) => (sel === '.hero__line' ? [heroLine] : []);
    const heroEl = createFakeEl('header');
    const galleryEl = createFakeEl('section');
    const gridEl = createFakeEl('div');
    const countEl = createFakeEl('span');
    const overlayImg = createFakeEl('img');
    const imgContainer = createFakeEl('div');
    imgContainer.appendChild(overlayImg);
    const closeBtn = createFakeEl('button');
    const exifPanel = createFakeEl('div');
    const overlayEl = createFakeEl('div', { 'aria-hidden': 'true' });
    overlayEl.querySelector = (sel) => {
        if (sel === '.focus-overlay__image-container') return imgContainer;
        if (sel === '.focus-overlay__close') return closeBtn;
        if (sel === '.focus-overlay__exif') return exifPanel;
        return null;
    };
    const footerEl = createFakeEl('footer');
    const anchorEl = createFakeEl('a', { href: '#footer' });

    const docListeners = new Map();
    const winListeners = new Map();
    const storageMap = new Map([['neb-theme', 'dark']]);

    const fakeDocument = {
        readyState: 'complete',
        documentElement: docEl,
        body: bodyEl,
        activeElement: null,
        createElement: (tag) => createFakeEl(tag),
        getElementById: (id) => {
            if (id === 'themeToggle') return themeToggle;
            if (id === 'footer') return footerEl;
            return null;
        },
        querySelector: (sel) => {
            const map = {
                '.loader': loaderEl,
                '.hero': heroEl,
                '.hero__title': heroTitle,
                '.gallery': galleryEl,
                '.masonry-grid': gridEl,
                '.section-header__count': countEl,
                '.focus-overlay': overlayEl,
                '.footer__cta': null,
                '.about-hero': null,
            };
            return Object.prototype.hasOwnProperty.call(map, sel) ? map[sel] : null;
        },
        querySelectorAll: (sel) => {
            if (sel === 'a[href^="#"]') return [anchorEl];
            return [];
        },
        addEventListener: (type, fn) => {
            if (!docListeners.has(type)) docListeners.set(type, []);
            docListeners.get(type).push(fn);
        },
    };

    const createdImages = [];
    class FakeImage {
        constructor() {
            this._src = '';
            createdImages.push(this);
        }
        set src(val) {
            this._src = val;
        }
        get src() {
            return this._src;
        }
    }

    const fakeWindow = {
        document: fakeDocument,
        innerWidth: 1280,
        innerHeight: 800,
        localStorage: {
            getItem: (k) => (storageMap.has(k) ? storageMap.get(k) : null),
            setItem: (k, v) => storageMap.set(k, String(v)),
        },
        matchMedia: () => ({ matches: false }),
        fetch: async (url) => {
            if (url.includes('config.json')) {
                return { ok: true, status: 200, json: async () => ({ cloudName: 'den0uvu8n' }) };
            }
            if (url.includes('photos.json')) {
                return { ok: true, status: 200, json: async () => photosJson };
            }
            return { ok: false, status: 404, json: async () => null };
        },
        addEventListener: (type, fn) => {
            if (!winListeners.has(type)) winListeners.set(type, []);
            winListeners.get(type).push(fn);
        },
        setTimeout,
        clearTimeout,
        requestAnimationFrame: (cb) => setTimeout(cb, 0),
        Image: FakeImage,
        AbortController,
        console,
    };
    fakeWindow.window = fakeWindow;
    fakeWindow.globalThis = fakeWindow;

    const ctx = vm.createContext(fakeWindow);
    vm.runInContext(stateMachinesSrc, ctx);
    vm.runInContext(appSrc, ctx);

    // Wait for async fetch + double rAF settlement
    await new Promise((r) => setTimeout(r, 40));

    assert.ok(fakeWindow.Noumena, 'window.Noumena facade must be exposed');
    const snap = fakeWindow.Noumena.getSnapshot();

    assert.equal(snap.machines.app.state, 'degraded');
    assert.equal(snap.machines.theme.state, 'dark');
    assert.equal(docEl.getAttribute('data-theme'), 'dark');
    assert.equal(snap.machines.loader.state, 'skipped');
    assert.equal(loaderEl.style.display, 'none');
    assert.equal(snap.machines.reveal.state, 'immediate');
    assert.equal(docEl.getAttribute('data-reveal-state'), 'immediate');
    assert.equal(snap.machines.scroll.state, 'native_fallback');
    assert.equal(snap.machines.gallery.state, 'ready');
    assert.equal(snap.machines.gallery.context.photoCount, photosJson.photos.length);
    assert.equal(heroTitle.getAttribute('aria-label'), 'Photo album');

    // Native anchor fallback works even without Lenis
    let prevented = false;
    anchorEl.dispatchEvent('click', { preventDefault: () => { prevented = true; } });
    assert.equal(prevented, true);
    assert.equal(footerEl.scrolledIntoView, true);

    // Lightbox open -> arrow next -> close flow via facade
    fakeWindow.Noumena.openPhoto(0);
    assert.equal(fakeWindow.Noumena.getSnapshot().machines.focus.state, 'open');
    assert.equal(overlayEl.getAttribute('aria-hidden'), 'false');
    assert.equal(fakeWindow.Noumena.getSnapshot().machines.scroll.state, 'locked');

    fakeWindow.Noumena.nextPhoto();
    assert.equal(fakeWindow.Noumena.getSnapshot().machines.focus.context.activeIndex, 1);

    fakeWindow.Noumena.closePhoto();
    assert.equal(overlayEl.getAttribute('aria-hidden'), 'true');
    assert.equal(fakeWindow.Noumena.getSnapshot().machines.scroll.state, 'native_fallback');
    assert.equal(fakeWindow.Noumena.getSnapshot().machines.focusImage.state, 'idle');
});

test('app.js full GSAP/Lenis flow handles loader phases, Lenis lock/unlock, stale high-res race, XHR fallback, and storage errors', async () => {
    const stateMachinesSrc = fs.readFileSync(path.join(__dirname, '..', 'state-machines.js'), 'utf8');
    const appSrc = fs.readFileSync(path.join(__dirname, '..', 'app.js'), 'utf8');

    function createFakeEl(tag, attrs = {}) {
        const listeners = new Map();
        const classes = new Set();
        const children = [];
        return {
            tagName: tag.toUpperCase(),
            attributes: Object.assign({}, attrs),
            dataset: {},
            style: {},
            innerHTML: '',
            textContent: '',
            children,
            className: '',
            naturalWidth: 0,
            naturalHeight: 0,
            src: '',
            classList: {
                add: (c) => classes.add(c),
                remove: (c) => classes.delete(c),
                contains: (c) => classes.has(c),
            },
            setAttribute(k, v) { this.attributes[k] = String(v); },
            getAttribute(k) { return Object.prototype.hasOwnProperty.call(this.attributes, k) ? this.attributes[k] : null; },
            removeAttribute(k) { delete this.attributes[k]; if (k === 'src') this.src = ''; },
            addEventListener(type, fn) {
                if (!listeners.has(type)) listeners.set(type, []);
                listeners.get(type).push(fn);
            },
            appendChild(child) { children.push(child); return child; },
            querySelector(sel) {
                if (sel === 'img') return children.find((c) => c.tagName === 'IMG') || null;
                if (sel === '.loader__text') return children[0] || null;
                if (sel.startsWith('.gallery-item[data-index="')) {
                    const idx = sel.slice('.gallery-item[data-index="'.length, -2);
                    return children.find((c) => c.dataset.index === idx) || null;
                }
                return null;
            },
            querySelectorAll() { return []; },
            contains() { return false; },
            focus() {},
        };
    }

    const docEl = createFakeEl('html', { 'data-theme': 'light' });
    const bodyEl = createFakeEl('body');
    const loaderEl = createFakeEl('div');
    loaderEl.appendChild(createFakeEl('span'));
    const heroLine = createFakeEl('span');
    heroLine.innerHTML = 'Light &amp; <i>Shadow</i>';
    const heroTitle = createFakeEl('h1');
    heroTitle.querySelectorAll = (sel) => (sel === '.hero__line' ? [heroLine] : []);
    const heroEl = createFakeEl('header');
    const galleryEl = createFakeEl('section');
    const gridEl = createFakeEl('div');
    const countEl = createFakeEl('span');
    const overlayImg = createFakeEl('img');
    const imgContainer = createFakeEl('div');
    imgContainer.appendChild(overlayImg);
    const closeBtn = createFakeEl('button');
    const exifPanel = createFakeEl('div');
    const overlayEl = createFakeEl('div', { 'aria-hidden': 'true' });
    overlayEl.querySelector = (sel) => {
        if (sel === '.focus-overlay__image-container') return imgContainer;
        if (sel === '.focus-overlay__close') return closeBtn;
        if (sel === '.focus-overlay__exif') return exifPanel;
        return null;
    };

    const lenisEvents = { stopped: 0, started: 0 };
    class FakeLenis {
        on() {}
        raf() {}
        stop() { lenisEvents.stopped += 1; }
        start() { lenisEvents.started += 1; }
        scrollTo(_target, opts) { if (opts && opts.onComplete) opts.onComplete(); }
    }

    const gsapPendingTweens = [];
    const fakeGsap = {
        registerPlugin() {},
        set() {},
        from() { return { kill() {} }; },
        to(_target, vars) {
            const tween = {
                killed: false,
                kill() { this.killed = true; },
                complete() {
                    if (!this.killed && vars && typeof vars.onComplete === 'function') {
                        vars.onComplete();
                    }
                },
            };
            gsapPendingTweens.push(tween);
            return tween;
        },
        timeline(opts) {
            const steps = [];
            const tl = {
                killed: false,
                kill() { this.killed = true; },
                from(_t, vars) { steps.push(vars || {}); return tl; },
                to(_t, vars) { steps.push(vars || {}); return tl; },
                runAll() {
                    steps.forEach((s) => {
                        if (!tl.killed && typeof s.onStart === 'function') s.onStart();
                        if (!tl.killed && typeof s.onComplete === 'function') s.onComplete();
                    });
                    if (!tl.killed && opts && typeof opts.onComplete === 'function') opts.onComplete();
                },
            };
            // Run timeline steps asynchronously on next microtask
            queueMicrotask(() => tl.runAll());
            return tl;
        },
        ticker: { add() {}, lagSmoothing() {} },
        utils: { toArray: () => [] },
    };

    const fakeScrollTrigger = { update() {}, refresh() {} };

    const sampleCatalog = {
        photos: [
            { id: '1', publicId: 'p1', title: 'First', category: '35mm', aspectRatio: '3:2', exif: { camera: 'EOS 30', filmStock: 'Portra 400' } },
            { id: '2', publicId: 'p2', title: 'Second', category: 'Scotland', aspectRatio: '4:3', exif: { camera: 'OM-D', aperture: 'f/4' } },
        ],
    };

    // Simulate file:// where fetch rejects and XMLHttpRequest succeeds with status 0
    class FakeXHR {
        open(_m, pathUrl) { this._url = pathUrl; }
        send() {
            queueMicrotask(() => {
                this.readyState = 4;
                this.status = 0;
                this.responseText = this._url.includes('config.json')
                    ? JSON.stringify({ cloudName: 'den0uvu8n' })
                    : JSON.stringify(sampleCatalog);
                if (this.onreadystatechange) this.onreadystatechange();
            });
        }
    }

    const images = [];
    class FakeImage {
        constructor() { this._src = ''; images.push(this); }
        set src(v) { this._src = v; }
        get src() { return this._src; }
    }

    const fakeDocument = {
        readyState: 'complete',
        documentElement: docEl,
        body: bodyEl,
        activeElement: null,
        createElement: (tag) => createFakeEl(tag),
        getElementById: () => null,
        querySelector: (sel) => ({
            '.loader': loaderEl,
            '.hero': heroEl,
            '.hero__title': heroTitle,
            '.gallery': galleryEl,
            '.masonry-grid': gridEl,
            '.section-header__count': countEl,
            '.focus-overlay': overlayEl,
            '.footer__cta': null,
            '.about-hero': null,
        }[sel] ?? null),
        querySelectorAll: () => [],
        addEventListener() {},
    };

    const fakeWindow = {
        document: fakeDocument,
        innerWidth: 1440,
        innerHeight: 900,
        gsap: fakeGsap,
        ScrollTrigger: fakeScrollTrigger,
        Lenis: FakeLenis,
        XMLHttpRequest: FakeXHR,
        // Throwing storage (private browsing / sandboxed iframe) must NOT crash boot
        localStorage: {
            getItem() { throw new Error('SecurityError'); },
            setItem() { throw new Error('SecurityError'); },
        },
        matchMedia: () => ({ matches: false }),
        fetch: async () => { throw new Error('Failed to fetch on file://'); },
        addEventListener() {},
        setTimeout,
        clearTimeout,
        requestAnimationFrame: (cb) => setTimeout(cb, 0),
        Image: FakeImage,
        AbortController,
        console,
    };
    fakeWindow.window = fakeWindow;
    fakeWindow.globalThis = fakeWindow;

    const ctx = vm.createContext(fakeWindow);
    vm.runInContext(stateMachinesSrc, ctx);
    vm.runInContext(appSrc, ctx);

    await new Promise((r) => setTimeout(r, 40));

    const snap = fakeWindow.Noumena.getSnapshot();
    assert.equal(snap.machines.loader.state, 'dismissed');
    assert.equal(loaderEl.style.display, 'none');
    assert.equal(snap.machines.scroll.state, 'active');
    assert.equal(snap.machines.jsonFetch.state, 'resolved');
    assert.equal(snap.machines.jsonFetch.context.transport, 'xhr');
    assert.equal(snap.machines.gallery.state, 'ready');
    assert.equal(snap.machines.reveal.state, 'revealed');
    assert.equal(heroTitle.getAttribute('aria-label'), 'Light & Shadow');
    assert.deepEqual(Array.from(snap.machines.app.context.degradedReasons), ['storage_unavailable']);

    // Simulate loaded thumbnail on first rendered card (sorted desc -> index 0 is photo id "2")
    const thumb0 = createFakeEl('img');
    thumb0.src = 'https://res.cloudinary.com/den0uvu8n/image/upload/f_auto,q_auto:good,w_1200,c_limit,dpr_auto/p2';
    thumb0.naturalWidth = 1200;
    thumb0.naturalHeight = 900;
    gridEl.children[0].appendChild(thumb0);

    fakeWindow.Noumena.openPhoto(0);
    assert.equal(lenisEvents.stopped, 1);
    assert.equal(fakeWindow.Noumena.getSnapshot().machines.focus.state, 'opening');
    assert.equal(fakeWindow.Noumena.getSnapshot().machines.focusImage.state, 'preview');

    // Capture in-flight high-res download for photo 0 before closing
    const highResDownloadFor0 = images.find((im) => im.src.includes('w_2400') && im.src.includes('/p2'));
    assert.ok(highResDownloadFor0, 'high-res image download should have started');

    // Close overlay BEFORE high-res finishes, then trigger stale onload
    fakeWindow.Noumena.closePhoto();
    assert.equal(lenisEvents.started, 1);
    assert.equal(fakeWindow.Noumena.getSnapshot().machines.focusImage.state, 'idle');

    // Stale onload fires after close: must be rejected and NOT overwrite overlayImg.src!
    const srcBeforeStale = overlayImg.src;
    if (highResDownloadFor0.onload) highResDownloadFor0.onload();
    assert.equal(fakeWindow.Noumena.getSnapshot().machines.focusImage.state, 'idle');
    assert.equal(overlayImg.src, srcBeforeStale);
});

