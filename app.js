(function () {
    'use strict';

    const THEME_STORAGE_KEY = 'neb-theme';
    const LOADER_SEEN_KEY = 'noumena-loader-seen';
    const FOCUS_CLOSE_DURATION_MS = 400;

    const CONFIG = {
        photosPath: './data/photos.json',
        configPath: './data/config.json',
        cloudName: 'den0uvu8n',
    };

    const M = window.NoumenaMachines;
    if (!M) {
        console.error('NoumenaMachines not loaded. Ensure state-machines.js is included before app.js.');
        const stuckLoader = document.querySelector('.loader');
        if (stuckLoader) stuckLoader.style.display = 'none';
        document.documentElement.setAttribute('data-reveal-state', 'immediate');
        return;
    }

    // ── Safe Browser Capability Helpers ──

    function safeStorageGet(key) {
        try {
            return { ok: true, value: window.localStorage.getItem(key) };
        } catch (err) {
            return { ok: false, value: null, error: err };
        }
    }

    function safeStorageSet(key, value) {
        try {
            window.localStorage.setItem(key, value);
            return true;
        } catch (err) {
            return false;
        }
    }

    function detectCapabilities() {
        const storageProbe = safeStorageGet(THEME_STORAGE_KEY);
        const reducedMotion = Boolean(
            window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches
        );
        return {
            gsap: typeof window.gsap !== 'undefined',
            scrollTrigger: typeof window.ScrollTrigger !== 'undefined',
            lenis: typeof window.Lenis !== 'undefined',
            reducedMotion,
            storage: storageProbe.ok,
        };
    }

    function detectPage() {
        if (document.querySelector('.about-hero')) return 'about';
        if (document.querySelector('.hero')) return 'index';
        return 'unknown';
    }

    // ── State Machine Registry ──

    const initialDomTheme = document.documentElement.getAttribute('data-theme');
    const registry = M.createRegistry({ maxHistory: 100 });

    const appMachine = registry.register(M.specs.createAppMachineSpec('waiting_dom'));
    const themeMachine = registry.register(M.specs.createThemeMachineSpec(initialDomTheme));
    const loaderMachine = registry.register(M.specs.createLoaderMachineSpec());
    const scrollMachine = registry.register(M.specs.createScrollMachineSpec());
    const jsonFetchMachine = registry.register(M.specs.createJsonFetchMachineSpec());
    const galleryMachine = registry.register(M.specs.createGalleryMachineSpec(CONFIG.cloudName));
    const focusMachine = registry.register(M.specs.createFocusMachineSpec());
    const focusImageMachine = registry.register(M.specs.createFocusImageMachineSpec());
    const revealMachine = registry.register(M.specs.createRevealMachineSpec());

    // Runtime side-effect handles (never stored in pure machine context)
    let lenisInstance = null;
    let loaderTimeline = null;
    let currentPhotos = [];
    let activeFocusTween = null;
    let focusCloseTimer = null;
    let focusOverlayRefs = null;
    let focusAbortController = null;
    let scrollTriggerRefreshTimer = null;

    // ── URL & Escaping Helpers ──

    function safeSessionGet(key) {
        try {
            return window.sessionStorage ? window.sessionStorage.getItem(key) : null;
        } catch (_err) {
            return null;
        }
    }

    function safeSessionSet(key, value) {
        try {
            if (window.sessionStorage) window.sessionStorage.setItem(key, value);
        } catch (_err) {
            // Ignore restricted sessionStorage
        }
    }

    function getCloudinaryURL(publicId, width) {
        const cloudName = galleryMachine.getSnapshot().context.cloudName || CONFIG.cloudName;
        return M.getCloudinaryWebpURL(cloudName, publicId, width);
    }

    function getPhotoSrc(photo, width) {
        const directSrc = (photo && (photo.src || photo.url || photo.image)) || '';
        if (directSrc) {
            return directSrc;
        }

        const publicId = (photo && photo.publicId) || '';
        if (
            publicId &&
            (/^https?:\/\//.test(publicId) ||
                publicId.startsWith('data:') ||
                publicId.startsWith('./') ||
                publicId.startsWith('/') ||
                /\.(avif|webp|jpe?g|png|gif|svg)$/i.test(publicId))
        ) {
            return publicId;
        }

        return getCloudinaryURL(publicId, width);
    }

    function escapeHTML(value) {
        return String(value || '')
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#39;');
    }

    function scheduleScrollTriggerRefresh() {
        if (typeof window.ScrollTrigger === 'undefined') return;
        if (scrollTriggerRefreshTimer) {
            window.clearTimeout(scrollTriggerRefreshTimer);
        }
        scrollTriggerRefreshTimer = window.setTimeout(() => {
            scrollTriggerRefreshTimer = null;
            window.ScrollTrigger.refresh();
        }, 120);
    }

    // ── 1. App Lifecycle DOM Mirror ──

    function syncAppDom(snapshot) {
        document.documentElement.setAttribute('data-app-state', snapshot.state);
        document.documentElement.setAttribute('data-page', snapshot.context.page);
        document.documentElement.setAttribute(
            'data-motion',
            snapshot.context.capabilities.reducedMotion ? 'reduced' : 'full'
        );
    }

    appMachine.subscribe((detail) => {
        syncAppDom({ state: detail.state, context: detail.context });
    });

    // ── 2. Theme Machine Integration ──

    function syncThemeDom(themeState) {
        document.documentElement.setAttribute('data-theme', themeState);
        const toggle = document.getElementById('themeToggle');
        if (toggle) {
            const isDark = themeState === 'dark';
            toggle.setAttribute('aria-pressed', String(isDark));
            toggle.setAttribute(
                'aria-label',
                isDark ? 'Switch to light theme' : 'Switch to dark theme'
            );
        }
    }

    themeMachine.subscribe((detail) => {
        syncThemeDom(detail.state);
        if (detail.context.source === 'user') {
            safeStorageSet(THEME_STORAGE_KEY, detail.state);
        }
    });

    function toggleTheme() {
        const canPersist = appMachine.getSnapshot().context.capabilities.storage;
        return themeMachine.send('TOGGLE', { persisted: canPersist });
    }

    function initTheme() {
        const stored = safeStorageGet(THEME_STORAGE_KEY);
        if (stored.ok && M.isValidTheme(stored.value)) {
            themeMachine.send('HYDRATE', { theme: stored.value });
        }
        syncThemeDom(themeMachine.getSnapshot().state);

        const toggle = document.getElementById('themeToggle');
        if (toggle) {
            toggle.addEventListener('click', () => {
                toggleTheme();
            });
        }

        window.addEventListener('storage', (e) => {
            if (e.key === THEME_STORAGE_KEY && M.isValidTheme(e.newValue)) {
                themeMachine.send('SYNC_EXTERNAL', { theme: e.newValue });
            }
        });
    }

    // ── 3. Loader Machine Integration ──

    function syncLoaderDom(state) {
        const loader = document.querySelector('.loader');
        if (!loader) return;
        loader.setAttribute('data-state', state);
        if (state === 'dismissed' || state === 'skipped') {
            if (loaderTimeline) {
                loaderTimeline.kill();
                loaderTimeline = null;
            }
            loader.style.display = 'none';
        }
    }

    loaderMachine.subscribe((detail) => {
        syncLoaderDom(detail.state);
    });

    function initLoader(capabilities) {
        const loader = document.querySelector('.loader');
        if (!loader) {
            loaderMachine.send('SKIP', { reason: 'missing_element' });
            return;
        }

        if (capabilities.reducedMotion) {
            loaderMachine.send('SKIP', { reason: 'reduced_motion' });
            return;
        }

        if (!capabilities.gsap) {
            loaderMachine.send('SKIP', { reason: 'no_gsap' });
            return;
        }

        if (safeSessionGet(LOADER_SEEN_KEY) === '1') {
            loaderMachine.send('SKIP', { reason: 'already_seen' });
            return;
        }

        const loaderText = loader.querySelector('.loader__text');
        if (!loaderText) {
            loaderMachine.send('SKIP', { reason: 'missing_element' });
            return;
        }

        safeSessionSet(LOADER_SEEN_KEY, '1');
        loaderMachine.send('START');

        loaderTimeline = window.gsap.timeline();
        loaderTimeline
            .to(loaderText, {
                opacity: 1,
                duration: 0.18,
                ease: 'power2.out',
                onComplete: () => {
                    loaderMachine.send('BRAND_REVEALED');
                },
            })
            .to(loaderText, {
                opacity: 0,
                duration: 0.12,
                delay: 0.08,
                ease: 'power2.in',
                onStart: () => {
                    loaderMachine.send('HOLD_COMPLETE');
                },
                onComplete: () => {
                    loaderMachine.send('BRAND_HIDDEN');
                },
            })
            .to(loader, {
                yPercent: -100,
                duration: 0.25,
                ease: 'power4.inOut',
                onComplete: () => {
                    loaderMachine.send('EXIT_COMPLETE');
                },
            });
    }

    // ── 4. Scroll & Smooth Anchor Machine Integration ──

    let anchorArrivalTimer = null;

    function clearAnchorArrivalTimer() {
        if (anchorArrivalTimer) {
            window.clearTimeout(anchorArrivalTimer);
            anchorArrivalTimer = null;
        }
    }

    scrollMachine.subscribe((detail) => {
        document.documentElement.setAttribute('data-scroll-state', detail.state);

        if (detail.state === 'locked' && detail.prevState !== 'locked') {
            clearAnchorArrivalTimer();
            if (lenisInstance) lenisInstance.stop();
            document.body.style.overflow = 'hidden';
            return;
        }

        if (detail.prevState === 'locked' && detail.state !== 'locked') {
            document.body.style.overflow = '';
            if (lenisInstance) lenisInstance.start();
        }

        if (detail.state === 'scrolling_to_anchor' && detail.context.targetId) {
            const targetEl = document.getElementById(detail.context.targetId);
            if (!targetEl) {
                scrollMachine.send('ANCHOR_ARRIVED');
                return;
            }

            clearAnchorArrivalTimer();
            const reducedMotion = appMachine.getSnapshot().context.capabilities.reducedMotion;

            if (lenisInstance && detail.context.mode === 'lenis') {
                lenisInstance.scrollTo(targetEl, {
                    offset: -20,
                    duration: 1.8,
                    easing: (t) => Math.min(1, 1.001 - Math.pow(2, -10 * t)),
                    onComplete: () => {
                        clearAnchorArrivalTimer();
                        scrollMachine.send('ANCHOR_ARRIVED');
                    },
                });
                // Guard against interrupted programmatic scroll (e.g. user grabs scrollbar)
                anchorArrivalTimer = window.setTimeout(() => {
                    anchorArrivalTimer = null;
                    if (scrollMachine.matches('scrolling_to_anchor')) {
                        scrollMachine.send('ANCHOR_ARRIVED');
                    }
                }, 2000);
            } else {
                targetEl.scrollIntoView({
                    behavior: reducedMotion ? 'auto' : 'smooth',
                    block: 'start',
                });
                scrollMachine.send('ANCHOR_ARRIVED');
            }
        }
    });

    function initScrollEngine(capabilities) {
        if (capabilities.lenis && capabilities.gsap && !capabilities.reducedMotion) {
            try {
                const lenis = new window.Lenis({
                    duration: 1.3,
                    easing: (t) => Math.min(1, 1.001 - Math.pow(2, -10 * t)),
                    direction: 'vertical',
                    gestureDirection: 'vertical',
                    smooth: true,
                    smoothTouch: false,
                });

                if (capabilities.scrollTrigger) {
                    lenis.on('scroll', window.ScrollTrigger.update);
                }

                window.gsap.ticker.add((time) => {
                    lenis.raf(time * 1000);
                });

                window.gsap.ticker.lagSmoothing(0);
                lenisInstance = lenis;
                scrollMachine.send('INIT_LENIS');
                return;
            } catch (err) {
                appMachine.send('DEGRADE', { reason: 'lenis_init_failed' });
            }
        }

        scrollMachine.send('INIT_NATIVE');
    }

    function initSmoothAnchorLinks(capabilities) {
        document.querySelectorAll('a[href^="#"]').forEach((anchor) => {
            anchor.addEventListener('click', function (e) {
                const href = this.getAttribute('href') || '';
                const targetId = href.substring(1);
                if (!targetId) return;

                const targetElement = document.getElementById(targetId);
                if (!targetElement) return;

                if (scrollMachine.matches('locked')) {
                    e.preventDefault();
                    return;
                }

                e.preventDefault();

                if (capabilities.gsap && !capabilities.reducedMotion) {
                    window.gsap.to(this, {
                        scale: 0.95,
                        duration: 0.15,
                        yoyo: true,
                        repeat: 1,
                        ease: 'power2.inOut',
                    });
                }

                scrollMachine.send('SCROLL_TO_ANCHOR', { targetId });
            });
        });
    }

    // ── 5. Reveal Visibility Machine & HTML Text-Split Lexer ──

    revealMachine.subscribe((detail) => {
        document.documentElement.setAttribute('data-reveal-state', detail.state);
    });

    function splitTextIntoChars(element) {
        const lines = element.querySelectorAll('.hero__line');
        const plainParts = [];

        lines.forEach((line) => {
            const { html, plainText } = M.renderSplitHeroHTML(line.innerHTML);
            line.innerHTML = html;
            if (plainText) {
                plainParts.push(plainText);
            }
        });

        if (plainParts.length > 0 && !element.getAttribute('aria-label')) {
            element.setAttribute('aria-label', plainParts.join(' '));
        }
    }

    function initHero(capabilities) {
        const hero = document.querySelector('.hero');
        const heroTitle = document.querySelector('.hero__title');
        if (!hero || !heroTitle) return;

        splitTextIntoChars(heroTitle);

        if (capabilities.reducedMotion || !capabilities.gsap) {
            revealMachine.send('BYPASS', {
                reason: capabilities.reducedMotion ? 'reduced_motion' : 'no_gsap',
            });
            return;
        }

        revealMachine.send('START_ANIMATIONS');

        const chars = heroTitle.querySelectorAll('.hero__char');
        const eyebrow = hero.querySelector('.hero__eyebrow');
        const subtitle = hero.querySelector('.hero__subtitle');

        const intro = window.gsap.timeline({
            delay: loaderMachine.matches('skipped') ? 0.05 : 0.18,
            defaults: { ease: 'power3.out' },
            onComplete: () => {
                revealMachine.send('REVEAL_COMPLETE');
            },
        });

        if (eyebrow) {
            intro.from(eyebrow, {
                opacity: 0,
                y: 16,
                duration: 0.45,
            });
        }

        intro.to(
            chars,
            {
                y: 0,
                duration: 0.65,
                stagger: 0.012,
                ease: 'power4.out',
            },
            eyebrow ? '-=0.15' : 0
        );

        if (subtitle) {
            intro.to(
                subtitle,
                {
                    opacity: 1,
                    y: 0,
                    duration: 0.5,
                },
                '-=0.35'
            );
        }

        if (capabilities.scrollTrigger) {
            const heroScrollTl = window.gsap.timeline({
                scrollTrigger: {
                    trigger: hero,
                    start: 'top top',
                    end: 'bottom top',
                    scrub: 1.15,
                },
            });

            heroScrollTl.to(
                '.hero__content',
                {
                    y: -130,
                    opacity: 0.28,
                    ease: 'none',
                },
                0
            );
        }
    }

    function initParallax(capabilities) {
        if (capabilities.reducedMotion || !capabilities.gsap || !capabilities.scrollTrigger) {
            return;
        }

        const layers = window.gsap.utils.toArray('[data-parallax]');
        layers.forEach((layer) => {
            const speed = parseFloat(layer.getAttribute('data-speed') || '0.2');
            if (Number.isNaN(speed)) return;

            window.gsap.to(layer, {
                yPercent: speed * 26,
                ease: 'none',
                scrollTrigger: {
                    trigger: '.hero',
                    start: 'top top',
                    end: 'bottom top',
                    scrub: true,
                },
            });
        });
    }

    // ── 6. JSON Fetch Transport Fallback Machine & Gallery Pipeline ──

    async function loadJson(path) {
        jsonFetchMachine.send('START', { path });

        if (typeof window.fetch === 'function') {
            try {
                const res = await window.fetch(path, { cache: 'no-store' });
                if (!res.ok) {
                    throw new Error(`HTTP ${res.status}`);
                }
                const data = await res.json();
                jsonFetchMachine.send('FETCH_SUCCESS', { status: res.status });
                return { ok: true, data, transport: 'fetch', error: null };
            } catch (err) {
                jsonFetchMachine.send('FETCH_FAILED', {
                    error: err && err.message ? err.message : 'fetch_failed',
                });
            }
        } else {
            jsonFetchMachine.send('FETCH_FAILED', { error: 'fetch_unavailable' });
        }

        return new Promise((resolve) => {
            try {
                const xhr = new XMLHttpRequest();
                xhr.open('GET', path, true);
                xhr.onreadystatechange = () => {
                    if (xhr.readyState !== 4) return;

                    const validStatus = xhr.status === 200 || xhr.status === 0;
                    if (!validStatus || !xhr.responseText) {
                        const errMsg = `XHR status ${xhr.status}`;
                        jsonFetchMachine.send('XHR_FAILED', {
                            status: xhr.status,
                            error: errMsg,
                        });
                        resolve({ ok: false, data: null, transport: 'xhr', error: errMsg });
                        return;
                    }

                    try {
                        const parsed = JSON.parse(xhr.responseText);
                        jsonFetchMachine.send('XHR_SUCCESS', { status: xhr.status });
                        resolve({ ok: true, data: parsed, transport: 'xhr', error: null });
                    } catch (parseError) {
                        const errMsg = 'Invalid JSON payload';
                        jsonFetchMachine.send('XHR_FAILED', {
                            status: xhr.status,
                            error: errMsg,
                        });
                        resolve({ ok: false, data: null, transport: 'xhr', error: errMsg });
                    }
                };
                xhr.onerror = () => {
                    jsonFetchMachine.send('XHR_FAILED', { error: 'xhr_network_error' });
                    resolve({ ok: false, data: null, transport: 'xhr', error: 'xhr_network_error' });
                };
                xhr.send();
            } catch (xhrError) {
                const errMsg = xhrError && xhrError.message ? xhrError.message : 'xhr_exception';
                jsonFetchMachine.send('XHR_FAILED', { error: errMsg });
                resolve({ ok: false, data: null, transport: 'xhr', error: errMsg });
            }
        });
    }

    function normalizePhoto(photo, index) {
        const source = photo || {};
        return {
            id: source.id || `photo-${index + 1}`,
            title: source.title || `Untitled ${index + 1}`,
            alt: source.alt || '',
            category: source.category || 'Portfolio',
            year: source.year || '',
            aspectRatio: source.aspectRatio || '',
            orientation: source.orientation || '',
            publicId: source.publicId || source.cloudinaryPublicId || '',
            src: source.src || source.url || source.image || source.path || '',
            exif: source.exif || {},
        };
    }

    function sortPhotosDesc(photos) {
        return [...photos].sort((a, b) => {
            const idA = parseInt(a.id, 10);
            const idB = parseInt(b.id, 10);
            if (Number.isNaN(idA)) return 1;
            if (Number.isNaN(idB)) return -1;
            return idB - idA;
        });
    }

    function syncGalleryDom(state, context) {
        const galleryEl = document.querySelector('.gallery');
        if (galleryEl) {
            galleryEl.setAttribute('data-state', state);
            galleryEl.setAttribute('data-photo-count', String(context.photoCount));
        }

        const grid = document.querySelector('.masonry-grid');
        const countEl = document.querySelector('.section-header__count');
        if (!grid) return;

        if (state === 'empty') {
            grid.innerHTML =
                '<p class="gallery-empty">No images available. Update <code>data/photos.json</code> and reload.</p>';
            if (countEl) countEl.textContent = '0 Works';
        } else if (state === 'error' && !grid.querySelectorAll('.gallery-item').length) {
            grid.innerHTML =
                '<p class="gallery-empty" role="alert">Unable to load gallery data. Check <code>data/photos.json</code> and reload.</p>';
            if (countEl) countEl.textContent = '0 Works';
        }
    }

    galleryMachine.subscribe((detail) => {
        syncGalleryDom(detail.state, detail.context);
    });

    function renderGalleryDOM(photos) {
        const grid = document.querySelector('.masonry-grid');
        const countEl = document.querySelector('.section-header__count');
        if (!grid) return [];

        const sortedPhotos = sortPhotosDesc(photos);

        // Hydrate SSR / pre-rendered DOM without tearing down nodes (prevents CLS & image flash)
        const ssrItems = grid.getAttribute('data-ssr') === 'true'
            ? grid.querySelectorAll('.gallery-item')
            : [];
        if (
            ssrItems.length === sortedPhotos.length &&
            ssrItems.length > 0 &&
            String(ssrItems[0].getAttribute('data-photo-id') || '') === String(sortedPhotos[0].id)
        ) {
            ssrItems.forEach((item) => {
                const img = item.querySelector('img');
                if (img && !img.complete) {
                    img.addEventListener('load', scheduleScrollTriggerRefresh, { once: true });
                }
            });
            if (countEl) {
                countEl.textContent = `${sortedPhotos.length} Works`;
            }
            return sortedPhotos;
        }

        grid.innerHTML = '';

        sortedPhotos.forEach((photo, idx) => {
            const num = String(parseInt(photo.id, 10) || idx + 1).padStart(2, '0');
            const src = getPhotoSrc(photo, 800);
            const alt = M.buildPhotoAlt(photo, idx);
            const dims = M.computeImageDimensions(photo.aspectRatio, 800);
            const parsedRatio = M.parseAspectRatio(photo.aspectRatio);
            const aspectStyle = parsedRatio ? ` style="aspect-ratio: auto ${parsedRatio.css};"` : '';
            const eager = idx < 3;

            const item = document.createElement('figure');
            item.className = 'gallery-item';
            item.dataset.index = String(idx);
            item.setAttribute('data-photo-id', String(photo.id));
            item.setAttribute('tabindex', '0');
            item.setAttribute('role', 'button');
            item.setAttribute('aria-label', `Inspect ${photo.title}`);
            item.innerHTML = `
                <div class="gallery-item__wrapper">
                    <img
                        src="${escapeHTML(src)}"
                        alt="${escapeHTML(alt)}"
                        width="${dims.width}"
                        height="${dims.height}"
                        loading="${eager ? 'eager' : 'lazy'}"
                        decoding="async"${aspectStyle}
                    />
                    <figcaption class="gallery-item__meta">
                        <span class="gallery-item__title">${num}. ${escapeHTML(photo.title)}</span>
                        <span class="gallery-item__category">${escapeHTML(photo.category)}</span>
                    </figcaption>
                </div>
            `;

            const img = item.querySelector('img');
            if (img) {
                img.addEventListener('load', scheduleScrollTriggerRefresh, { once: true });
            }

            grid.appendChild(item);
        });

        if (countEl) {
            countEl.textContent = `${sortedPhotos.length} Works`;
        }

        return sortedPhotos;
    }

    function initGalleryAnimations(capabilities) {
        if (capabilities.reducedMotion || !capabilities.gsap || !capabilities.scrollTrigger) {
            if (!revealMachine.matches('immediate')) {
                revealMachine.send('BYPASS', {
                    reason: capabilities.reducedMotion
                        ? 'reduced_motion'
                        : !capabilities.gsap
                            ? 'no_gsap'
                            : 'no_scroll_trigger',
                });
            }
            return;
        }

        const items = document.querySelectorAll('.gallery-item');

        window.gsap.from('.section-header__title', {
            y: 42,
            opacity: 0,
            duration: 1,
            ease: 'power3.out',
            scrollTrigger: {
                trigger: '.section-header',
                start: 'top 85%',
            },
        });

        window.gsap.from('.section-header__count', {
            y: 20,
            opacity: 0,
            duration: 0.9,
            ease: 'power3.out',
            scrollTrigger: {
                trigger: '.section-header',
                start: 'top 82%',
            },
        });

        items.forEach((item) => {
            window.gsap.to(item, {
                clipPath: 'inset(0 0 0% 0)',
                opacity: 1,
                y: 0,
                scale: 1,
                duration: 1.05,
                ease: 'power3.out',
                scrollTrigger: {
                    trigger: item,
                    start: 'top 88%',
                    toggleActions: 'play none none none',
                },
            });
        });
    }

    // ── 7. Focus Mode (Lightbox) & Progressive Image Upgrade Machines ──

    function applyPreviewSizing(overlayImg, naturalAspect) {
        if (!overlayImg || !naturalAspect || naturalAspect <= 0) {
            if (overlayImg) {
                overlayImg.style.width = '';
                overlayImg.style.height = '';
            }
            return;
        }

        const isMobile = window.innerWidth <= 768;
        const maxWidthVw = isMobile ? 92 : 85;
        const maxHeightVh = isMobile ? 66 : 80;
        const boxAspect = (window.innerWidth * (maxWidthVw / 100)) /
            Math.max(window.innerHeight * (maxHeightVh / 100), 1);

        if (naturalAspect > boxAspect) {
            overlayImg.style.width = `${maxWidthVw}vw`;
            overlayImg.style.height = 'auto';
        } else {
            overlayImg.style.width = 'auto';
            overlayImg.style.height = `${maxHeightVh}vh`;
        }
    }

    function formatExposureChip(field) {
        if (field.key === 'iso') {
            return /^iso\b/i.test(field.value) ? field.value : `ISO ${field.value}`;
        }
        if (field.key === 'shutter') {
            return /s$/i.test(field.value) ? field.value : `${field.value}s`;
        }
        return field.value;
    }

    function renderExifPanel(refs, exifMode, exifFields) {
        if (!refs) return;
        refs.overlay.setAttribute('data-exif-mode', exifMode);
        refs.exifPanel.innerHTML = '';

        if (!exifFields || !exifFields.length) {
            return;
        }

        const cameraField = exifFields.find((f) => f.key === 'camera');
        const lensField = exifFields.find((f) => f.key === 'lens');
        const filmField = exifFields.find((f) => f.key === 'film');
        const metricFields = exifFields.filter(
            (f) => f.key === 'aperture' || f.key === 'shutter' || f.key === 'iso'
        );

        const parts = [];

        if (cameraField || lensField) {
            const gearLines = [];
            if (cameraField) {
                gearLines.push(`<span class="exif-hud__camera">${escapeHTML(cameraField.value)}</span>`);
            }
            if (lensField) {
                gearLines.push(`<span class="exif-hud__lens">${escapeHTML(lensField.value)}</span>`);
            }
            parts.push(`<div class="exif-hud__gear">${gearLines.join('')}</div>`);
        }

        const chips = [];
        if (exifMode === 'film') {
            chips.push('<span class="exif-chip exif-chip--film-tag">35mm</span>');
            if (filmField) {
                chips.push(`<span class="exif-chip exif-chip--film">${escapeHTML(filmField.value)}</span>`);
            }
        }
        metricFields.forEach((field) => {
            chips.push(
                `<span class="exif-chip" title="${escapeHTML(field.label)}">${escapeHTML(formatExposureChip(field))}</span>`
            );
        });

        if (chips.length) {
            if (parts.length) {
                parts.push('<span class="exif-hud__divider" aria-hidden="true"></span>');
            }
            parts.push(`<div class="exif-hud__metrics">${chips.join('')}</div>`);
        }

        refs.exifPanel.innerHTML = parts.join('');
    }

    function startHighResDownload(url, requestToken) {
        const highResImg = new Image();
        highResImg.onload = () => {
            focusImageMachine.send('HIGHRES_LOADED', { requestToken });
        };
        highResImg.onerror = () => {
            focusImageMachine.send('HIGHRES_FAILED', { requestToken });
        };
        highResImg.src = url;
    }

    function preloadAdjacentPhotos(index) {
        if (!currentPhotos.length || currentPhotos.length < 2) return;
        const nextIdx = (index + 1) % currentPhotos.length;
        const nextSrc = getPhotoSrc(currentPhotos[nextIdx], 2400);
        if (nextSrc) {
            const preloader = new Image();
            preloader.src = nextSrc;
        }
    }

    function loadFocusPhotoImage(photo, index) {
        if (!focusOverlayRefs) return;

        const grid = focusOverlayRefs.grid;
        const sourceEl = grid ? grid.querySelector(`.gallery-item[data-index="${index}"]`) : null;
        const thumbImg = sourceEl ? sourceEl.querySelector('img') : null;
        const hasThumb = Boolean(
            thumbImg && thumbImg.src && thumbImg.naturalWidth > 0 && thumbImg.naturalHeight > 0
        );
        const previewSrc = hasThumb ? thumbImg.src : '';
        const parsedRatio = M.parseAspectRatio(photo.aspectRatio);
        const naturalAspect = hasThumb
            ? thumbImg.naturalWidth / thumbImg.naturalHeight
            : parsedRatio
                ? parsedRatio.ratio
                : null;
        const highResSrc = getPhotoSrc(photo, 2400);

        focusImageMachine.send('LOAD_START', {
            photoId: photo.id,
            previewSrc,
            highResSrc,
            naturalAspect,
        });
    }

    focusImageMachine.subscribe((detail) => {
        if (!focusOverlayRefs) return;
        const { overlay, overlayImg } = focusOverlayRefs;
        overlay.setAttribute('data-image-state', detail.state);

        if (detail.event === 'LOAD_START') {
            if (detail.state === 'preview') {
                overlayImg.src = detail.context.previewSrc;
                applyPreviewSizing(overlayImg, detail.context.naturalAspect);
                startHighResDownload(detail.context.highResSrc, detail.context.requestToken);
            } else if (detail.state === 'loaded') {
                overlayImg.src = detail.context.previewSrc || detail.context.highResSrc;
                overlayImg.style.width = '';
                overlayImg.style.height = '';
            } else if (detail.state === 'loading') {
                overlayImg.removeAttribute('src');
                overlayImg.style.width = '';
                overlayImg.style.height = '';
                startHighResDownload(detail.context.highResSrc, detail.context.requestToken);
            } else if (detail.state === 'error') {
                overlayImg.removeAttribute('src');
                overlayImg.style.width = '';
                overlayImg.style.height = '';
            }
            return;
        }

        if (detail.event === 'HIGHRES_LOADED' && detail.state === 'loaded') {
            overlayImg.src = detail.context.highResSrc;
            overlayImg.style.width = '';
            overlayImg.style.height = '';
            return;
        }

        if (detail.event === 'HIGHRES_FAILED' && detail.state === 'error') {
            overlayImg.removeAttribute('src');
            overlayImg.style.width = '';
            overlayImg.style.height = '';
        }
    });

    function clearFocusCloseTimer() {
        if (focusCloseTimer) {
            window.clearTimeout(focusCloseTimer);
            focusCloseTimer = null;
        }
    }

    function killActiveFocusTween() {
        if (activeFocusTween) {
            activeFocusTween.kill();
            activeFocusTween = null;
        }
    }

    focusMachine.subscribe((detail) => {
        if (!focusOverlayRefs) return;
        const { overlay, overlayImg, imgContainer, closeBtn, grid } = focusOverlayRefs;
        const capabilities = appMachine.getSnapshot().context.capabilities;

        overlay.setAttribute('data-state', detail.state);

        if (detail.event === 'OPEN' && detail.state === 'opening') {
            clearFocusCloseTimer();
            killActiveFocusTween();

            const photo = currentPhotos[detail.context.activeIndex];
            if (!photo) return;

            const photoAlt = M.buildPhotoAlt(photo, detail.context.activeIndex);
            overlay.setAttribute('aria-hidden', 'false');
            overlay.setAttribute('aria-label', photoAlt);
            overlayImg.alt = photoAlt;

            renderExifPanel(focusOverlayRefs, detail.context.exifMode, detail.context.exifFields);
            loadFocusPhotoImage(photo, detail.context.activeIndex);
            preloadAdjacentPhotos(detail.context.activeIndex);

            scrollMachine.send('LOCK', { owner: 'focus' });
            overlay.classList.add('active');

            if (closeBtn && typeof closeBtn.focus === 'function') {
                closeBtn.focus({ preventScroll: true });
            }

            if (capabilities.gsap && !capabilities.reducedMotion) {
                window.gsap.set(imgContainer, {
                    clearProps: 'top,left,xPercent,yPercent,x,y',
                    opacity: 0,
                    scale: 0.92,
                });
                activeFocusTween = window.gsap.to(imgContainer, {
                    opacity: 1,
                    scale: 1,
                    duration: 0.55,
                    ease: 'power3.out',
                    onComplete: () => {
                        activeFocusTween = null;
                        focusMachine.send('OPEN_COMPLETE');
                    },
                });
            } else {
                imgContainer.style.opacity = '1';
                imgContainer.style.transform = '';
                focusMachine.send('OPEN_COMPLETE');
            }
            return;
        }

        if (detail.event === 'SELECT') {
            const photo = currentPhotos[detail.context.activeIndex];
            if (!photo) return;

            const photoAlt = M.buildPhotoAlt(photo, detail.context.activeIndex);
            overlay.setAttribute('aria-label', photoAlt);
            overlayImg.alt = photoAlt;
            renderExifPanel(focusOverlayRefs, detail.context.exifMode, detail.context.exifFields);
            loadFocusPhotoImage(photo, detail.context.activeIndex);
            preloadAdjacentPhotos(detail.context.activeIndex);
            return;
        }

        if (detail.event === 'CLOSE' && detail.state === 'closing') {
            killActiveFocusTween();
            clearFocusCloseTimer();
            focusImageMachine.send('RESET');

            overlay.setAttribute('aria-hidden', 'true');
            overlay.classList.remove('active');
            scrollMachine.send('UNLOCK', { owner: 'focus' });

            const triggerIdx = detail.context.triggerIndex;
            if (
                grid &&
                triggerIdx >= 0 &&
                document.activeElement &&
                overlay.contains(document.activeElement)
            ) {
                const triggerEl = grid.querySelector(`.gallery-item[data-index="${triggerIdx}"]`);
                if (triggerEl && typeof triggerEl.focus === 'function') {
                    triggerEl.focus({ preventScroll: true });
                }
            }

            const delay = capabilities.reducedMotion ? 0 : FOCUS_CLOSE_DURATION_MS;
            if (delay === 0) {
                focusMachine.send('CLOSE_COMPLETE');
            } else {
                focusCloseTimer = window.setTimeout(() => {
                    focusCloseTimer = null;
                    focusMachine.send('CLOSE_COMPLETE');
                }, delay);
            }
            return;
        }

        if (detail.event === 'CLOSE_COMPLETE' && detail.state === 'closed') {
            overlayImg.removeAttribute('src');
            overlayImg.style.width = '';
            overlayImg.style.height = '';
            renderExifPanel(focusOverlayRefs, 'empty', []);
        }
    });

    function openFocusByIndex(index) {
        const photo = currentPhotos[index];
        if (!photo) return null;
        return focusMachine.send('OPEN', {
            index,
            photo,
            photoCount: currentPhotos.length,
        });
    }

    function stepFocusPhoto(delta) {
        if (currentPhotos.length < 2) return null;
        const snapshot = focusMachine.getSnapshot();
        if (snapshot.state !== 'open' && snapshot.state !== 'opening') return null;

        const nextIndex = (snapshot.context.activeIndex + delta + currentPhotos.length) % currentPhotos.length;
        const photo = currentPhotos[nextIndex];
        if (!photo) return null;

        return focusMachine.send('SELECT', {
            index: nextIndex,
            photo,
            photoCount: currentPhotos.length,
        });
    }

    function closeFocus() {
        return focusMachine.send('CLOSE');
    }

    function initFocusMode(photos) {
        currentPhotos = Array.isArray(photos) ? photos : [];
        focusMachine.send('SYNC_PHOTOS', { photoCount: currentPhotos.length });

        const overlay = document.querySelector('.focus-overlay');
        const grid = document.querySelector('.masonry-grid');
        if (!overlay || !grid) return;

        const imgContainer = overlay.querySelector('.focus-overlay__image-container');
        if (!imgContainer) return;

        const overlayImg = imgContainer.querySelector('img');
        const closeBtn = overlay.querySelector('.focus-overlay__close');
        const exifPanel = overlay.querySelector('.focus-overlay__exif');
        if (!overlayImg || !closeBtn || !exifPanel) return;

        focusOverlayRefs = { overlay, grid, imgContainer, overlayImg, closeBtn, exifPanel };

        overlay.setAttribute('role', 'dialog');
        overlay.setAttribute('aria-modal', 'true');
        overlay.setAttribute('data-state', focusMachine.getSnapshot().state);
        overlay.setAttribute('data-image-state', focusImageMachine.getSnapshot().state);
        overlay.setAttribute('data-exif-mode', focusMachine.getSnapshot().context.exifMode);

        if (focusAbortController) {
            focusAbortController.abort();
        }
        focusAbortController = typeof AbortController !== 'undefined' ? new AbortController() : null;
        const listenerOpts = focusAbortController ? { signal: focusAbortController.signal } : undefined;

        grid.addEventListener(
            'click',
            (e) => {
                const item = e.target.closest('.gallery-item');
                if (!item) return;

                const idx = parseInt(item.dataset.index || '-1', 10);
                if (Number.isNaN(idx) || idx < 0) return;

                openFocusByIndex(idx);
            },
            listenerOpts
        );

        grid.addEventListener(
            'keydown',
            (e) => {
                if (e.key !== 'Enter' && e.key !== ' ') return;
                const item = e.target.closest('.gallery-item');
                if (!item) return;

                e.preventDefault();
                const idx = parseInt(item.dataset.index || '-1', 10);
                if (Number.isNaN(idx) || idx < 0) return;

                openFocusByIndex(idx);
            },
            listenerOpts
        );

        closeBtn.addEventListener('click', () => closeFocus(), listenerOpts);

        overlay.addEventListener(
            'click',
            (e) => {
                if (e.target === overlay) closeFocus();
            },
            listenerOpts
        );

        document.addEventListener(
            'keydown',
            (e) => {
                const state = focusMachine.getSnapshot().state;
                if (state !== 'open' && state !== 'opening') return;

                if (e.key === 'Escape') {
                    e.preventDefault();
                    closeFocus();
                } else if (e.key === 'ArrowRight') {
                    e.preventDefault();
                    stepFocusPhoto(1);
                } else if (e.key === 'ArrowLeft') {
                    e.preventDefault();
                    stepFocusPhoto(-1);
                } else if (e.key === 'Home' && currentPhotos.length > 0) {
                    e.preventDefault();
                    focusMachine.send('SELECT', {
                        index: 0,
                        photo: currentPhotos[0],
                        photoCount: currentPhotos.length,
                    });
                } else if (e.key === 'End' && currentPhotos.length > 0) {
                    e.preventDefault();
                    const lastIdx = currentPhotos.length - 1;
                    focusMachine.send('SELECT', {
                        index: lastIdx,
                        photo: currentPhotos[lastIdx],
                        photoCount: currentPhotos.length,
                    });
                }
            },
            listenerOpts
        );

        window.addEventListener(
            'resize',
            () => {
                const imgSnap = focusImageMachine.getSnapshot();
                if (
                    (imgSnap.state === 'preview' || imgSnap.state === 'fallback') &&
                    imgSnap.context.naturalAspect
                ) {
                    applyPreviewSizing(overlayImg, imgSnap.context.naturalAspect);
                }
            },
            listenerOpts
        );
    }

    // ── 8. Footer & About Page Orchestration ──

    function initFooter(capabilities) {
        if (capabilities.reducedMotion || !capabilities.gsap || !capabilities.scrollTrigger) {
            return;
        }
        const cta = document.querySelector('.footer__cta');
        if (cta) {
            window.gsap.from(cta, {
                y: 60,
                opacity: 0,
                duration: 1.2,
                ease: 'power3.out',
                scrollTrigger: {
                    trigger: '.footer',
                    start: 'top 80%',
                },
            });
        }
    }

    function initAboutPage(capabilities) {
        const aboutHero = document.querySelector('.about-hero');
        if (!aboutHero) return;

        const eyebrow = document.querySelector('.about-hero__eyebrow');
        const title = document.querySelector('.about-hero__title');
        const subtitle = document.querySelector('.about-hero__subtitle');
        const quote = document.querySelector('.about-content__quote');
        const body = document.querySelector('.about-content__body');
        const dividers = document.querySelectorAll('.about-divider');
        const socialLinks = document.querySelectorAll('.social-link');

        if (title) {
            splitTextIntoChars(title);
        }

        if (capabilities.reducedMotion || !capabilities.gsap) {
            revealMachine.send('BYPASS', {
                reason: capabilities.reducedMotion ? 'reduced_motion' : 'no_gsap',
            });
            return;
        }

        revealMachine.send('START_ANIMATIONS');

        const tl = window.gsap.timeline({
            delay: loaderMachine.matches('skipped') ? 0.05 : 0.18,
            defaults: { ease: 'power3.out' },
            onComplete: () => {
                revealMachine.send('REVEAL_COMPLETE');
            },
        });

        if (eyebrow) {
            tl.to(eyebrow, {
                opacity: 1,
                y: 0,
                duration: 0.8,
            });
        }

        if (title) {
            const chars = title.querySelectorAll('.hero__char');
            tl.to(
                chars,
                {
                    y: 0,
                    duration: 1.15,
                    stagger: 0.018,
                    ease: 'power4.out',
                },
                eyebrow ? '-=0.4' : 0
            );
        }

        if (subtitle) {
            tl.to(
                subtitle,
                {
                    opacity: 1,
                    y: 0,
                    duration: 0.9,
                },
                '-=0.6'
            );
        }

        if (!capabilities.scrollTrigger) {
            revealMachine.send('BYPASS', { reason: 'no_scroll_trigger' });
            return;
        }

        if (quote) {
            window.gsap.to(quote, {
                opacity: 1,
                y: 0,
                duration: 1,
                ease: 'power3.out',
                scrollTrigger: {
                    trigger: quote,
                    start: 'top 75%',
                },
            });
        }

        if (body) {
            window.gsap.to(body, {
                opacity: 1,
                y: 0,
                duration: 1,
                ease: 'power3.out',
                scrollTrigger: {
                    trigger: body,
                    start: 'top 75%',
                },
            });
        }

        dividers.forEach((divider) => {
            window.gsap.to(divider, {
                opacity: 0.5,
                scaleX: 1,
                duration: 0.8,
                ease: 'power2.out',
                scrollTrigger: {
                    trigger: divider,
                    start: 'top 80%',
                },
            });
        });

        socialLinks.forEach((link, idx) => {
            window.gsap.from(link, {
                opacity: 0,
                y: 20,
                duration: 0.6,
                delay: idx * 0.1,
                ease: 'power3.out',
                scrollTrigger: {
                    trigger: link,
                    start: 'top 85%',
                },
            });
        });
    }

    // ── 9. Gallery Pipeline Execution ──

    async function runGalleryPipeline(capabilities) {
        galleryMachine.send('START');

        const configRes = await loadJson(CONFIG.configPath);
        if (configRes.ok && configRes.data && configRes.data.cloudName) {
            const cloudName = String(configRes.data.cloudName).trim();
            CONFIG.cloudName = cloudName;
            galleryMachine.send('CONFIG_LOADED', { cloudName });
        } else {
            galleryMachine.send('CONFIG_FALLBACK');
        }

        const photosRes = await loadJson(CONFIG.photosPath);
        if (!photosRes.ok || !photosRes.data) {
            console.warn('Unable to load photo data from data/photos.json');
            galleryMachine.send('PHOTOS_FAILED', {
                error: photosRes.error || 'Failed to load data/photos.json',
            });
            appMachine.send('DEGRADE', { reason: 'gallery_load_failed' });
            initFooter(capabilities);
            return;
        }

        const rawPhotos = Array.isArray(photosRes.data.photos) ? photosRes.data.photos : [];
        const normalized = rawPhotos.map(normalizePhoto);

        galleryMachine.send('PHOTOS_LOADED', {
            count: normalized.length,
            transport: photosRes.transport,
        });

        if (!normalized.length) {
            console.warn('No photo data found from data/photos.json');
            initFooter(capabilities);
            return;
        }

        const renderedPhotos = renderGalleryDOM(normalized);
        galleryMachine.send('RENDER_COMPLETE', { count: renderedPhotos.length });

        await new Promise((resolve) => {
            requestAnimationFrame(() => {
                requestAnimationFrame(() => {
                    initGalleryAnimations(capabilities);
                    initFocusMode(renderedPhotos);
                    initFooter(capabilities);
                    if (capabilities.scrollTrigger) {
                        window.ScrollTrigger.refresh();
                    }
                    galleryMachine.send('LAYOUT_SETTLED');
                    resolve();
                });
            });
        });
    }

    // ── 10. Public DX / AX Introspection & Control Facade ──

    window.Noumena = Object.freeze({
        version: '1.0.0',
        getSnapshot: () => registry.getSnapshot(),
        getHistory: (limit) => registry.getHistory(limit),
        getMachines: () => registry.getMachines(),
        toMermaid: (machineId) => registry.toMermaid(machineId),
        dispatch: (machineId, event, payload) => registry.dispatch(machineId, event, payload),
        openPhoto: (index) => openFocusByIndex(index),
        nextPhoto: () => stepFocusPhoto(1),
        prevPhoto: () => stepFocusPhoto(-1),
        closePhoto: () => closeFocus(),
        toggleTheme: () => toggleTheme(),
    });

    // ── 11. Application Boot ──

    async function init() {
        const page = detectPage();
        const capabilities = detectCapabilities();

        appMachine.send('DOM_READY', { page, capabilities });

        if (!capabilities.gsap) {
            appMachine.send('DEGRADE', { reason: 'gsap_unavailable' });
        } else if (!capabilities.scrollTrigger) {
            appMachine.send('DEGRADE', { reason: 'scroll_trigger_unavailable' });
        } else {
            window.gsap.registerPlugin(window.ScrollTrigger);
        }

        if (!capabilities.lenis && !capabilities.reducedMotion) {
            appMachine.send('DEGRADE', { reason: 'lenis_unavailable' });
        }

        if (!capabilities.storage) {
            appMachine.send('DEGRADE', { reason: 'storage_unavailable' });
        }

        initTheme();
        initLoader(capabilities);
        initScrollEngine(capabilities);
        initSmoothAnchorLinks(capabilities);

        if (page === 'about') {
            initAboutPage(capabilities);
            initFooter(capabilities);
        } else if (page === 'index') {
            initHero(capabilities);
            initParallax(capabilities);
            await runGalleryPipeline(capabilities);
        } else {
            revealMachine.send('BYPASS', { reason: 'unknown_page' });
        }

        appMachine.send('BOOT_COMPLETE');
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', init, { once: true });
    } else {
        init();
    }
})();
