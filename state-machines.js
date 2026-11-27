/**
 * Noumena - Explicit Finite State Machine Kernel & Specs
 *
 * Zero-dependency, zero-build-step state machines designed for:
 *  - UX: eliminates race conditions, stuck screens, and broken fallbacks
 *  - DX: declarative transition tables, validated targets, pure unit-testable logic
 *  - AX: machine-readable topology, live snapshots, bounded transition history, Mermaid export
 *
 * Dual-compatible:
 *  - Browser classic <script defer src="state-machines.js"> (works over HTTP and file://)
 *  - Node.js CommonJS require('./state-machines.js') for automated testing
 */
(function (root, factory) {
    'use strict';

    const api = factory();
    if (typeof module !== 'undefined' && module.exports) {
        module.exports = api;
    }
    if (root) {
        root.NoumenaMachines = api;
    }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
    'use strict';

    const VALID_THEMES = new Set(['light', 'dark']);
    const DEFAULT_HISTORY_LIMIT = 100;

    function cloneValue(value) {
        if (value === null || typeof value !== 'object') {
            return value;
        }
        if (Array.isArray(value)) {
            return value.map(cloneValue);
        }
        const out = {};
        const keys = Object.keys(value);
        for (let i = 0; i < keys.length; i++) {
            const key = keys[i];
            out[key] = cloneValue(value[key]);
        }
        return out;
    }

    function normalizeTransitions(def) {
        if (!def) return [];
        return Array.isArray(def) ? def : [def];
    }

    function validateMachineSpec(spec) {
        if (!spec || typeof spec !== 'object') {
            throw new Error('Machine spec must be an object');
        }
        if (!spec.id || typeof spec.id !== 'string') {
            throw new Error('Machine spec requires a non-empty string id');
        }
        if (!spec.states || typeof spec.states !== 'object') {
            throw new Error(`Machine "${spec.id}" requires a states map`);
        }
        if (!Object.prototype.hasOwnProperty.call(spec.states, spec.initial)) {
            throw new Error(
                `Machine "${spec.id}" initial state "${spec.initial}" is not declared in states`
            );
        }

        const stateNames = Object.keys(spec.states);
        for (let i = 0; i < stateNames.length; i++) {
            const stateName = stateNames[i];
            const stateConfig = spec.states[stateName] || {};
            const events = stateConfig.on || {};
            const eventNames = Object.keys(events);
            for (let j = 0; j < eventNames.length; j++) {
                const eventName = eventNames[j];
                const candidates = normalizeTransitions(events[eventName]);
                for (let k = 0; k < candidates.length; k++) {
                    const candidate = candidates[k];
                    if (
                        candidate &&
                        candidate.target != null &&
                        !Object.prototype.hasOwnProperty.call(spec.states, candidate.target)
                    ) {
                        throw new Error(
                            `Machine "${spec.id}" state "${stateName}" event "${eventName}" targets unknown state "${candidate.target}"`
                        );
                    }
                }
            }
        }
    }

    /**
     * Create a deterministic finite state machine instance from a declarative spec.
     */
    function createMachine(spec, options) {
        validateMachineSpec(spec);

        const opts = options || {};
        const onRecord = typeof opts.onRecord === 'function' ? opts.onRecord : null;

        let currentState = spec.initial;
        let currentContext = cloneValue(spec.context || {});
        const listeners = new Set();

        function findTransition(stateName, event, payload) {
            const stateConfig = spec.states[stateName];
            if (!stateConfig || !stateConfig.on) {
                return { transition: null, reason: 'no_transition' };
            }
            const raw = stateConfig.on[event];
            if (!raw) {
                return { transition: null, reason: 'no_transition' };
            }
            const candidates = normalizeTransitions(raw);
            for (let i = 0; i < candidates.length; i++) {
                const candidate = candidates[i];
                if (!candidate) continue;
                if (typeof candidate.guard === 'function') {
                    const passed = Boolean(candidate.guard(currentContext, payload));
                    if (!passed) continue;
                }
                return { transition: candidate, reason: null };
            }
            return { transition: null, reason: 'guard_rejected' };
        }

        function getAvailableEvents() {
            const stateConfig = spec.states[currentState];
            if (!stateConfig || !stateConfig.on) return [];
            return Object.keys(stateConfig.on);
        }

        function getSnapshot() {
            return {
                id: spec.id,
                state: currentState,
                context: cloneValue(currentContext),
                availableEvents: getAvailableEvents(),
            };
        }

        function getDefinition() {
            const states = {};
            const stateNames = Object.keys(spec.states);
            for (let i = 0; i < stateNames.length; i++) {
                const stateName = stateNames[i];
                const stateConfig = spec.states[stateName] || {};
                const transitions = [];
                const events = stateConfig.on || {};
                const eventNames = Object.keys(events);
                for (let j = 0; j < eventNames.length; j++) {
                    const eventName = eventNames[j];
                    const candidates = normalizeTransitions(events[eventName]);
                    for (let k = 0; k < candidates.length; k++) {
                        const candidate = candidates[k];
                        if (!candidate) continue;
                        transitions.push({
                            event: eventName,
                            target: candidate.target == null ? stateName : candidate.target,
                            guarded: typeof candidate.guard === 'function',
                            description: candidate.description || '',
                        });
                    }
                }
                states[stateName] = {
                    description: stateConfig.description || '',
                    transitions,
                };
            }
            return {
                id: spec.id,
                description: spec.description || '',
                initial: spec.initial,
                currentState,
                states,
            };
        }

        function can(event, payload) {
            return Boolean(findTransition(currentState, event, payload).transition);
        }

        function matches(stateName) {
            return currentState === stateName;
        }

        function subscribe(listener) {
            if (typeof listener !== 'function') {
                return function noop() {};
            }
            listeners.add(listener);
            return function unsubscribe() {
                listeners.delete(listener);
            };
        }

        function send(event, payload) {
            const prevState = currentState;
            const prevContext = cloneValue(currentContext);
            const lookup = findTransition(prevState, event, payload);

            if (!lookup.transition) {
                if (onRecord) {
                    onRecord({
                        machine: spec.id,
                        event,
                        from: prevState,
                        to: prevState,
                        accepted: false,
                        changed: false,
                        reason: lookup.reason,
                    });
                }
                return {
                    machine: spec.id,
                    event,
                    accepted: false,
                    changed: false,
                    reason: lookup.reason,
                    state: prevState,
                    prevState,
                    context: prevContext,
                };
            }

            const transition = lookup.transition;
            const nextState = transition.target == null ? prevState : transition.target;
            let nextContext = cloneValue(currentContext);

            if (typeof transition.assign === 'function') {
                const patch = transition.assign(cloneValue(currentContext), payload);
                if (patch && typeof patch === 'object' && !Array.isArray(patch)) {
                    nextContext = Object.assign(nextContext, cloneValue(patch));
                }
            }

            currentState = nextState;
            currentContext = nextContext;

            const changed = nextState !== prevState || JSON.stringify(prevContext) !== JSON.stringify(nextContext);

            if (onRecord) {
                onRecord({
                    machine: spec.id,
                    event,
                    from: prevState,
                    to: nextState,
                    accepted: true,
                    changed,
                    reason: null,
                });
            }

            const detail = {
                machine: spec.id,
                event,
                payload,
                accepted: true,
                changed,
                state: nextState,
                prevState,
                context: cloneValue(currentContext),
                prevContext,
            };

            listeners.forEach((listener) => {
                listener(detail);
            });

            return detail;
        }

        return {
            id: spec.id,
            send,
            can,
            matches,
            subscribe,
            getSnapshot,
            getDefinition,
        };
    }

    /**
     * Render a machine definition as a Mermaid stateDiagram-v2 string.
     */
    function definitionToMermaid(definition) {
        const lines = ['stateDiagram-v2', `    [*] --> ${definition.initial}`];
        const stateNames = Object.keys(definition.states);
        for (let i = 0; i < stateNames.length; i++) {
            const stateName = stateNames[i];
            const transitions = definition.states[stateName].transitions || [];
            for (let j = 0; j < transitions.length; j++) {
                const tr = transitions[j];
                const guardMarker = tr.guarded ? ' [guard]' : '';
                lines.push(`    ${stateName} --> ${tr.target}: ${tr.event}${guardMarker}`);
            }
        }
        return lines.join('\n');
    }

    /**
     * Central registry for observability, bounded transition history, and AX introspection.
     */
    function createRegistry(options) {
        const opts = options || {};
        const maxHistory = Number.isInteger(opts.maxHistory) && opts.maxHistory > 0
            ? opts.maxHistory
            : DEFAULT_HISTORY_LIMIT;

        const machines = new Map();
        const history = [];
        let seq = 0;

        function record(entry) {
            seq += 1;
            history.push({
                seq,
                timestamp: new Date().toISOString(),
                machine: entry.machine,
                event: entry.event,
                from: entry.from,
                to: entry.to,
                accepted: entry.accepted,
                changed: entry.changed,
                reason: entry.reason,
            });
            if (history.length > maxHistory) {
                history.shift();
            }
        }

        function register(spec) {
            if (machines.has(spec.id)) {
                throw new Error(`Machine "${spec.id}" is already registered`);
            }
            const machine = createMachine(spec, { onRecord: record });
            machines.set(spec.id, machine);
            return machine;
        }

        function get(id) {
            return machines.get(id) || null;
        }

        function dispatch(machineId, event, payload) {
            const machine = machines.get(machineId);
            if (!machine) {
                throw new Error(`Unknown machine "${machineId}"`);
            }
            return machine.send(event, payload);
        }

        function getSnapshot() {
            const out = {};
            machines.forEach((machine, id) => {
                out[id] = machine.getSnapshot();
            });
            return {
                machines: out,
                historyCount: history.length,
                totalEvents: seq,
            };
        }

        function getHistory(limit) {
            if (typeof limit === 'number' && limit > 0) {
                return cloneValue(history.slice(-limit));
            }
            return cloneValue(history);
        }

        function getMachines() {
            const out = {};
            machines.forEach((machine, id) => {
                out[id] = machine.getDefinition();
            });
            return out;
        }

        function toMermaid(machineId) {
            if (machineId) {
                const machine = machines.get(machineId);
                if (!machine) {
                    throw new Error(`Unknown machine "${machineId}"`);
                }
                return definitionToMermaid(machine.getDefinition());
            }
            const blocks = [];
            machines.forEach((machine, id) => {
                blocks.push(`%% ${id}\n${definitionToMermaid(machine.getDefinition())}`);
            });
            return blocks.join('\n\n');
        }

        return {
            register,
            get,
            dispatch,
            getSnapshot,
            getHistory,
            getMachines,
            toMermaid,
        };
    }

    // ──────────────────────────────────────────────────────────────────────────
    // Domain Helpers (Pure)
    // ──────────────────────────────────────────────────────────────────────────

    function isValidTheme(value) {
        return typeof value === 'string' && VALID_THEMES.has(value);
    }

    function parseAspectRatio(ratio) {
        if (typeof ratio !== 'string') return null;
        const match = /^\s*(\d+)\s*:\s*(\d+)\s*$/.exec(ratio);
        if (!match) return null;
        const width = parseInt(match[1], 10);
        const height = parseInt(match[2], 10);
        if (!width || !height || width <= 0 || height <= 0) return null;
        return {
            width,
            height,
            ratio: width / height,
            css: `${width} / ${height}`,
        };
    }

    function computeImageDimensions(aspectRatio, targetWidth) {
        const parsed = parseAspectRatio(aspectRatio);
        const width = targetWidth && targetWidth > 0 ? Math.round(targetWidth) : 1200;
        if (!parsed) {
            return { width, height: Math.round(width * 0.75) };
        }
        return {
            width,
            height: Math.max(1, Math.round(width / parsed.ratio)),
        };
    }

    function getCloudinaryWebpURL(cloudName, publicId, width) {
        if (!cloudName || !publicId) return '';
        const cleanId = String(publicId).replace(/^\/+/, '');
        const transforms = `f_webp,q_auto:good,w_${width || 'auto'},c_limit`;
        return `https://res.cloudinary.com/${cloudName}/image/upload/${transforms}/${cleanId}`;
    }

    function buildPhotoAlt(photo, index) {
        const p = photo || {};
        if (p.alt && String(p.alt).trim()) {
            return String(p.alt).trim();
        }

        const rawTitle = String(p.title || '').trim();
        const isGenericTitle = !rawTitle || /^untitled(\s+\d+)?$/i.test(rawTitle);
        const rawCategory = String(p.category || '').trim();
        const categoryDisplay = rawCategory === 'Tromso'
            ? 'Tromsø'
            : rawCategory === '35mm'
                ? '35mm film'
                : rawCategory.toLowerCase() === 'general' || rawCategory.toLowerCase() === 'portfolio'
                    ? ''
                    : rawCategory;

        const orientation = p.orientation === 'portrait'
            ? 'portrait'
            : p.orientation === 'landscape'
                ? 'landscape'
                : '';

        const num = String(parseInt(p.id, 10) || (typeof index === 'number' ? index + 1 : 1)).padStart(2, '0');
        const exif = p.exif || {};
        const cleanField = (val) => {
            const str = String(val || '').trim();
            return str && str.toLowerCase() !== 'n/a' && str.toLowerCase() !== 'unknown' ? str : '';
        };

        const camera = cleanField(exif.camera);
        const lens = cleanField(exif.lens);
        const filmStock = cleanField(exif.filmStock);

        let lead = '';
        if (!isGenericTitle) {
            const titled = rawTitle.charAt(0).toUpperCase() + rawTitle.slice(1);
            lead = categoryDisplay
                ? `${titled} - ${categoryDisplay} photograph`
                : `${titled} - ${orientation ? `${orientation} ` : ''}photograph`;
        } else if (categoryDisplay) {
            lead = `${categoryDisplay}${orientation ? ` ${orientation}` : ''} photograph #${num}`;
        } else {
            lead = `${orientation ? orientation.charAt(0).toUpperCase() + orientation.slice(1) : 'Selected'} photograph #${num}`;
        }

        const details = [];
        if (filmStock) {
            details.push(`on ${filmStock}`);
        }
        if (camera && lens) {
            details.push(`shot on ${camera} with ${lens}`);
        } else if (camera) {
            details.push(`shot on ${camera}`);
        }

        const suffix = details.length ? ` ${details.join(' ')}` : '';
        return `${lead}${suffix} by Jakub Pacocha`;
    }

    function cleanExifValue(value) {
        if (value === undefined || value === null) return '';
        const str = String(value).trim();
        if (!str) return '';
        const lower = str.toLowerCase();
        if (lower === 'n/a' || lower === 'unknown' || lower === 'none' || lower === '-') {
            return '';
        }
        return str;
    }

    function deriveExifView(photo) {
        if (!photo || !photo.exif || typeof photo.exif !== 'object') {
            return { exifMode: 'empty', exifFields: [] };
        }

        const is35mm = photo.category === '35mm';
        const candidates = is35mm
            ? [
                { key: 'camera', label: 'Camera', value: photo.exif.camera },
                { key: 'lens', label: 'Lens', value: photo.exif.lens },
                { key: 'film', label: 'Film', value: photo.exif.filmStock },
            ]
            : [
                { key: 'camera', label: 'Camera', value: photo.exif.camera },
                { key: 'lens', label: 'Lens', value: photo.exif.lens },
                { key: 'aperture', label: 'Aperture', value: photo.exif.aperture },
                { key: 'shutter', label: 'Shutter', value: photo.exif.shutter },
                { key: 'iso', label: 'ISO', value: photo.exif.iso },
            ];

        const exifFields = candidates
            .map((field) => ({
                key: field.key,
                label: field.label,
                value: cleanExifValue(field.value),
            }))
            .filter((field) => field.value !== '');

        if (!exifFields.length) {
            return { exifMode: 'empty', exifFields: [] };
        }

        return {
            exifMode: is35mm ? 'film' : 'digital',
            exifFields,
        };
    }

    // ──────────────────────────────────────────────────────────────────────────
    // Explicit Machine 1: App Boot & Page Lifecycle
    // ──────────────────────────────────────────────────────────────────────────

    function createAppMachineSpec(initialState) {
        return {
            id: 'app',
            description: 'Application boot, page detection, and capability resilience lifecycle',
            initial: initialState === 'booting' ? 'booting' : 'waiting_dom',
            context: {
                page: 'unknown',
                capabilities: {
                    gsap: false,
                    scrollTrigger: false,
                    lenis: false,
                    reducedMotion: false,
                    storage: false,
                },
                degradedReasons: [],
            },
            states: {
                waiting_dom: {
                    description: 'Script evaluated while document is still parsing',
                    on: {
                        DOM_READY: {
                            target: 'booting',
                            assign: (ctx, payload) => ({
                                page: (payload && payload.page) || 'unknown',
                                capabilities: Object.assign({}, ctx.capabilities, (payload && payload.capabilities) || {}),
                            }),
                        },
                    },
                },
                booting: {
                    description: 'Initializing theme, loader, scroll engine, and page modules',
                    on: {
                        DEGRADE: {
                            target: 'booting',
                            guard: (ctx, payload) => Boolean(payload && payload.reason),
                            assign: (ctx, payload) => {
                                const reasons = ctx.degradedReasons.slice();
                                if (reasons.indexOf(payload.reason) === -1) {
                                    reasons.push(payload.reason);
                                }
                                return { degradedReasons: reasons };
                            },
                        },
                        BOOT_COMPLETE: [
                            {
                                target: 'degraded',
                                guard: (ctx) => ctx.degradedReasons.length > 0,
                                description: 'Boot finished with degraded optional capabilities',
                            },
                            {
                                target: 'ready',
                                description: 'Boot finished with full capabilities',
                            },
                        ],
                    },
                },
                ready: {
                    description: 'Application fully initialized and interactive',
                    on: {
                        DEGRADE: {
                            target: 'degraded',
                            guard: (ctx, payload) => Boolean(payload && payload.reason),
                            assign: (ctx, payload) => {
                                const reasons = ctx.degradedReasons.slice();
                                if (reasons.indexOf(payload.reason) === -1) {
                                    reasons.push(payload.reason);
                                }
                                return { degradedReasons: reasons };
                            },
                        },
                    },
                },
                degraded: {
                    description: 'Application interactive with graceful fallback for unavailable dependency',
                    on: {
                        DEGRADE: {
                            target: 'degraded',
                            guard: (ctx, payload) => Boolean(payload && payload.reason),
                            assign: (ctx, payload) => {
                                const reasons = ctx.degradedReasons.slice();
                                if (reasons.indexOf(payload.reason) === -1) {
                                    reasons.push(payload.reason);
                                }
                                return { degradedReasons: reasons };
                            },
                        },
                    },
                },
            },
        };
    }

    // ──────────────────────────────────────────────────────────────────────────
    // Explicit Machine 2: Theme Preference
    // ──────────────────────────────────────────────────────────────────────────

    function createThemeMachineSpec(initialTheme) {
        const initial = isValidTheme(initialTheme) ? initialTheme : 'light';
        return {
            id: 'theme',
            description: 'Validated light/dark theme preference with persistence and cross-tab sync',
            initial,
            context: {
                source: 'default',
                persisted: false,
            },
            states: {
                light: {
                    description: 'Light visual theme active',
                    on: {
                        HYDRATE: [
                            {
                                target: 'dark',
                                guard: (ctx, payload) => payload && payload.theme === 'dark',
                                assign: () => ({ source: 'storage', persisted: true }),
                            },
                            {
                                target: 'light',
                                guard: (ctx, payload) => payload && payload.theme === 'light',
                                assign: () => ({ source: 'storage', persisted: true }),
                            },
                        ],
                        TOGGLE: {
                            target: 'dark',
                            assign: (ctx, payload) => ({
                                source: 'user',
                                persisted: Boolean(payload && payload.persisted),
                            }),
                        },
                        SET: [
                            {
                                target: 'dark',
                                guard: (ctx, payload) => payload && payload.theme === 'dark',
                                assign: (ctx, payload) => ({
                                    source: 'user',
                                    persisted: Boolean(payload && payload.persisted),
                                }),
                            },
                            {
                                target: 'light',
                                guard: (ctx, payload) => payload && payload.theme === 'light',
                                assign: (ctx, payload) => ({
                                    source: 'user',
                                    persisted: Boolean(payload && payload.persisted),
                                }),
                            },
                        ],
                        SYNC_EXTERNAL: [
                            {
                                target: 'dark',
                                guard: (ctx, payload) => payload && payload.theme === 'dark',
                                assign: () => ({ source: 'external', persisted: true }),
                            },
                            {
                                target: 'light',
                                guard: (ctx, payload) => payload && payload.theme === 'light',
                                assign: () => ({ source: 'external', persisted: true }),
                            },
                        ],
                    },
                },
                dark: {
                    description: 'Dark visual theme active',
                    on: {
                        HYDRATE: [
                            {
                                target: 'light',
                                guard: (ctx, payload) => payload && payload.theme === 'light',
                                assign: () => ({ source: 'storage', persisted: true }),
                            },
                            {
                                target: 'dark',
                                guard: (ctx, payload) => payload && payload.theme === 'dark',
                                assign: () => ({ source: 'storage', persisted: true }),
                            },
                        ],
                        TOGGLE: {
                            target: 'light',
                            assign: (ctx, payload) => ({
                                source: 'user',
                                persisted: Boolean(payload && payload.persisted),
                            }),
                        },
                        SET: [
                            {
                                target: 'light',
                                guard: (ctx, payload) => payload && payload.theme === 'light',
                                assign: (ctx, payload) => ({
                                    source: 'user',
                                    persisted: Boolean(payload && payload.persisted),
                                }),
                            },
                            {
                                target: 'dark',
                                guard: (ctx, payload) => payload && payload.theme === 'dark',
                                assign: (ctx, payload) => ({
                                    source: 'user',
                                    persisted: Boolean(payload && payload.persisted),
                                }),
                            },
                        ],
                        SYNC_EXTERNAL: [
                            {
                                target: 'light',
                                guard: (ctx, payload) => payload && payload.theme === 'light',
                                assign: () => ({ source: 'external', persisted: true }),
                            },
                            {
                                target: 'dark',
                                guard: (ctx, payload) => payload && payload.theme === 'dark',
                                assign: () => ({ source: 'external', persisted: true }),
                            },
                        ],
                    },
                },
            },
        };
    }

    // ──────────────────────────────────────────────────────────────────────────
    // Explicit Machine 3: Page Intro Loader Curtain
    // ──────────────────────────────────────────────────────────────────────────

    function createLoaderMachineSpec() {
        const skipTransition = {
            target: 'skipped',
            assign: (ctx, payload) => ({
                skipReason: (payload && payload.reason) || 'unspecified',
            }),
        };

        return {
            id: 'loader',
            description: 'Fullscreen brand intro curtain phases with safe reduced-motion and fallback bypass',
            initial: 'idle',
            context: {
                skipReason: null,
            },
            states: {
                idle: {
                    description: 'Loader mounted, waiting to start or skip',
                    on: {
                        START: { target: 'revealing_brand' },
                        SKIP: skipTransition,
                    },
                },
                revealing_brand: {
                    description: 'Fading brand wordmark into view',
                    on: {
                        BRAND_REVEALED: { target: 'holding' },
                        SKIP: skipTransition,
                    },
                },
                holding: {
                    description: 'Brief pause with brand wordmark visible',
                    on: {
                        HOLD_COMPLETE: { target: 'hiding_brand' },
                        SKIP: skipTransition,
                    },
                },
                hiding_brand: {
                    description: 'Fading brand wordmark out',
                    on: {
                        BRAND_HIDDEN: { target: 'exiting' },
                        SKIP: skipTransition,
                    },
                },
                exiting: {
                    description: 'Sliding loader curtain upward out of viewport',
                    on: {
                        EXIT_COMPLETE: { target: 'dismissed' },
                        SKIP: skipTransition,
                    },
                },
                dismissed: {
                    description: 'Loader finished normally and removed from layout',
                    on: {},
                },
                skipped: {
                    description: 'Loader bypassed immediately (reduced motion, missing GSAP, or absent DOM)',
                    on: {},
                },
            },
        };
    }

    // ──────────────────────────────────────────────────────────────────────────
    // Explicit Machine 4: Smooth Scroll & Anchor Navigation Engine
    // ──────────────────────────────────────────────────────────────────────────

    function createScrollMachineSpec() {
        function addOwner(owners, owner) {
            const key = owner || 'default';
            const next = owners.slice();
            if (next.indexOf(key) === -1) {
                next.push(key);
            }
            return next;
        }

        function removeOwner(owners, owner) {
            const key = owner || 'default';
            return owners.filter((item) => item !== key);
        }

        const lockFromRunning = {
            target: 'locked',
            assign: (ctx, payload) => ({
                lockOwners: addOwner(ctx.lockOwners, payload && payload.owner),
                targetId: null,
            }),
        };

        const anchorScrollTransition = {
            target: 'scrolling_to_anchor',
            guard: (ctx, payload) => Boolean(payload && payload.targetId),
            assign: (ctx, payload) => ({
                targetId: String(payload.targetId),
            }),
        };

        return {
            id: 'scroll',
            description: 'Coordinated Lenis/native scroll engine, anchor jumps, and ref-counted modal scroll locking',
            initial: 'idle',
            context: {
                mode: 'native',
                targetId: null,
                lockOwners: [],
            },
            states: {
                idle: {
                    description: 'Scroll engine not yet initialized',
                    on: {
                        INIT_LENIS: {
                            target: 'active',
                            assign: () => ({ mode: 'lenis' }),
                        },
                        INIT_NATIVE: {
                            target: 'native_fallback',
                            assign: () => ({ mode: 'native' }),
                        },
                    },
                },
                active: {
                    description: 'Lenis smooth scrolling active',
                    on: {
                        SCROLL_TO_ANCHOR: anchorScrollTransition,
                        LOCK: lockFromRunning,
                    },
                },
                native_fallback: {
                    description: 'Native browser scrolling active (reduced motion or Lenis unavailable)',
                    on: {
                        SCROLL_TO_ANCHOR: anchorScrollTransition,
                        LOCK: lockFromRunning,
                    },
                },
                scrolling_to_anchor: {
                    description: 'Programmatic smooth scroll to an in-page anchor target',
                    on: {
                        SCROLL_TO_ANCHOR: anchorScrollTransition,
                        ANCHOR_ARRIVED: [
                            {
                                target: 'active',
                                guard: (ctx) => ctx.mode === 'lenis',
                                assign: () => ({ targetId: null }),
                            },
                            {
                                target: 'native_fallback',
                                assign: () => ({ targetId: null }),
                            },
                        ],
                        LOCK: lockFromRunning,
                    },
                },
                locked: {
                    description: 'Background scroll suspended by one or more modal owners',
                    on: {
                        LOCK: {
                            target: 'locked',
                            assign: (ctx, payload) => ({
                                lockOwners: addOwner(ctx.lockOwners, payload && payload.owner),
                            }),
                        },
                        UNLOCK: [
                            {
                                target: 'locked',
                                guard: (ctx, payload) => removeOwner(ctx.lockOwners, payload && payload.owner).length > 0,
                                assign: (ctx, payload) => ({
                                    lockOwners: removeOwner(ctx.lockOwners, payload && payload.owner),
                                }),
                                description: 'Still held by another lock owner',
                            },
                            {
                                target: 'active',
                                guard: (ctx) => ctx.mode === 'lenis',
                                assign: () => ({ lockOwners: [] }),
                                description: 'Resume Lenis smooth scrolling',
                            },
                            {
                                target: 'native_fallback',
                                assign: () => ({ lockOwners: [] }),
                                description: 'Resume native scrolling',
                            },
                        ],
                    },
                },
            },
        };
    }

    // ──────────────────────────────────────────────────────────────────────────
    // Explicit Machine 5a: JSON Fetch Transport Fallback (fetch -> XHR)
    // ──────────────────────────────────────────────────────────────────────────

    function createJsonFetchMachineSpec(path) {
        return {
            id: 'jsonFetch',
            description: 'JSON asset loader with fetch-first and XMLHttpRequest file:// fallback',
            initial: 'idle',
            context: {
                path: path || '',
                transport: null,
                status: null,
                error: null,
            },
            states: {
                idle: {
                    description: 'Ready to fetch JSON resource',
                    on: {
                        START: {
                            target: 'fetching',
                            assign: (ctx, payload) => ({
                                path: (payload && payload.path) || ctx.path,
                                transport: 'fetch',
                                status: null,
                                error: null,
                            }),
                        },
                    },
                },
                fetching: {
                    description: 'Attempting Fetch API request',
                    on: {
                        FETCH_SUCCESS: {
                            target: 'resolved',
                            assign: (ctx, payload) => ({
                                transport: 'fetch',
                                status: payload && payload.status != null ? payload.status : 200,
                                error: null,
                            }),
                        },
                        FETCH_FAILED: {
                            target: 'fallback_xhr',
                            assign: (ctx, payload) => ({
                                transport: 'xhr',
                                error: (payload && payload.error) || 'fetch_failed',
                            }),
                        },
                    },
                },
                fallback_xhr: {
                    description: 'Retrying via XMLHttpRequest for file:// or restricted environments',
                    on: {
                        XHR_SUCCESS: {
                            target: 'resolved',
                            assign: (ctx, payload) => ({
                                transport: 'xhr',
                                status: payload && payload.status != null ? payload.status : 0,
                                error: null,
                            }),
                        },
                        XHR_FAILED: {
                            target: 'failed',
                            assign: (ctx, payload) => ({
                                status: payload && payload.status != null ? payload.status : null,
                                error: (payload && payload.error) || 'xhr_failed',
                            }),
                        },
                    },
                },
                resolved: {
                    description: 'JSON parsed successfully',
                    on: {
                        START: {
                            target: 'fetching',
                            assign: (ctx, payload) => ({
                                path: (payload && payload.path) || ctx.path,
                                transport: 'fetch',
                                status: null,
                                error: null,
                            }),
                        },
                    },
                },
                failed: {
                    description: 'All transports failed to load valid JSON',
                    on: {
                        START: {
                            target: 'fetching',
                            assign: (ctx, payload) => ({
                                path: (payload && payload.path) || ctx.path,
                                transport: 'fetch',
                                status: null,
                                error: null,
                            }),
                        },
                    },
                },
            },
        };
    }

    // ──────────────────────────────────────────────────────────────────────────
    // Explicit Machine 5b: Gallery Data & Render Pipeline
    // ──────────────────────────────────────────────────────────────────────────

    function createGalleryMachineSpec(defaultCloudName) {
        return {
            id: 'gallery',
            description: 'Config loading, photo catalog loading, masonry rendering, and layout settlement pipeline',
            initial: 'idle',
            context: {
                cloudName: defaultCloudName || 'den0uvu8n',
                configSource: 'default',
                photoCount: 0,
                photosTransport: null,
                error: null,
            },
            states: {
                idle: {
                    description: 'Gallery not yet loaded',
                    on: {
                        START: {
                            target: 'loading_config',
                            assign: () => ({ error: null }),
                        },
                    },
                },
                loading_config: {
                    description: 'Loading data/config.json for Cloudinary cloudName',
                    on: {
                        CONFIG_LOADED: {
                            target: 'loading_photos',
                            guard: (ctx, payload) => Boolean(payload && payload.cloudName),
                            assign: (ctx, payload) => ({
                                cloudName: String(payload.cloudName).trim(),
                                configSource: 'file',
                            }),
                        },
                        CONFIG_FALLBACK: {
                            target: 'loading_photos',
                            assign: () => ({
                                configSource: 'default',
                            }),
                        },
                    },
                },
                loading_photos: {
                    description: 'Loading data/photos.json catalog',
                    on: {
                        PHOTOS_LOADED: [
                            {
                                target: 'rendering',
                                guard: (ctx, payload) => Boolean(payload && payload.count > 0),
                                assign: (ctx, payload) => ({
                                    photoCount: payload.count,
                                    photosTransport: payload.transport || null,
                                    error: null,
                                }),
                                description: 'Catalog contains at least one photo',
                            },
                            {
                                target: 'empty',
                                assign: (ctx, payload) => ({
                                    photoCount: 0,
                                    photosTransport: (payload && payload.transport) || null,
                                    error: null,
                                }),
                                description: 'Catalog loaded cleanly with zero photos',
                            },
                        ],
                        PHOTOS_FAILED: {
                            target: 'error',
                            assign: (ctx, payload) => ({
                                photoCount: 0,
                                error: (payload && payload.error) || 'Failed to load photo catalog',
                            }),
                        },
                    },
                },
                rendering: {
                    description: 'Populating masonry grid DOM items',
                    on: {
                        RENDER_COMPLETE: {
                            target: 'settling_layout',
                            assign: (ctx, payload) => ({
                                photoCount: payload && typeof payload.count === 'number'
                                    ? payload.count
                                    : ctx.photoCount,
                            }),
                        },
                    },
                },
                settling_layout: {
                    description: 'Waiting for initial paint frames before binding ScrollTrigger and Focus Mode',
                    on: {
                        LAYOUT_SETTLED: {
                            target: 'ready',
                        },
                    },
                },
                ready: {
                    description: 'Gallery rendered, animated, and interactive',
                    on: {
                        START: {
                            target: 'loading_config',
                            assign: () => ({ error: null }),
                        },
                    },
                },
                empty: {
                    description: 'Photo catalog loaded successfully but contains no entries',
                    on: {
                        START: {
                            target: 'loading_config',
                            assign: () => ({ error: null }),
                        },
                    },
                },
                error: {
                    description: 'Photo catalog failed to load or parse',
                    on: {
                        START: {
                            target: 'loading_config',
                            assign: () => ({ error: null }),
                        },
                    },
                },
            },
        };
    }

    // ──────────────────────────────────────────────────────────────────────────
    // Explicit Machine 6: Focus Mode (Lightbox) Overlay
    // ──────────────────────────────────────────────────────────────────────────

    function createFocusMachineSpec() {
        function hasValidSelection(ctx, payload) {
            return Boolean(
                payload &&
                payload.photo &&
                typeof payload.index === 'number' &&
                payload.index >= 0
            );
        }

        function assignSelection(ctx, payload, preserveTrigger) {
            const exifView = deriveExifView(payload.photo);
            return {
                activeIndex: payload.index,
                photoId: payload.photo.id || null,
                photoTitle: payload.photo.title || '',
                photoCategory: payload.photo.category || '',
                photoCount: typeof payload.photoCount === 'number' ? payload.photoCount : ctx.photoCount,
                exifMode: exifView.exifMode,
                exifFields: exifView.exifFields,
                triggerIndex: preserveTrigger ? ctx.triggerIndex : payload.index,
            };
        }

        const openTransition = {
            target: 'opening',
            guard: hasValidSelection,
            assign: (ctx, payload) => assignSelection(ctx, payload, false),
        };

        const selectTransition = {
            target: null,
            guard: (ctx, payload) => hasValidSelection(ctx, payload) && payload.index !== ctx.activeIndex,
            assign: (ctx, payload) => assignSelection(ctx, payload, true),
            description: 'Switch to another photo while keeping lightbox open',
        };

        const syncPhotosTransition = {
            target: null,
            assign: (ctx, payload) => ({
                photoCount: payload && typeof payload.photoCount === 'number' ? payload.photoCount : ctx.photoCount,
            }),
        };

        return {
            id: 'focus',
            description: 'Lightbox overlay visibility, photo selection, keyboard navigation, and EXIF presentation state',
            initial: 'closed',
            context: {
                activeIndex: -1,
                triggerIndex: -1,
                photoCount: 0,
                photoId: null,
                photoTitle: '',
                photoCategory: '',
                exifMode: 'empty',
                exifFields: [],
            },
            states: {
                closed: {
                    description: 'Overlay hidden and inert',
                    on: {
                        SYNC_PHOTOS: syncPhotosTransition,
                        OPEN: openTransition,
                    },
                },
                opening: {
                    description: 'Overlay visible and running entrance animation',
                    on: {
                        SYNC_PHOTOS: syncPhotosTransition,
                        OPEN_COMPLETE: { target: 'open' },
                        SELECT: selectTransition,
                        CLOSE: { target: 'closing' },
                    },
                },
                open: {
                    description: 'Overlay active and ready for inspection or navigation',
                    on: {
                        SYNC_PHOTOS: syncPhotosTransition,
                        SELECT: selectTransition,
                        CLOSE: { target: 'closing' },
                    },
                },
                closing: {
                    description: 'Overlay fading out; can be cleanly interrupted by reopening',
                    on: {
                        SYNC_PHOTOS: syncPhotosTransition,
                        OPEN: openTransition,
                        CLOSE_COMPLETE: {
                            target: 'closed',
                            assign: () => ({
                                activeIndex: -1,
                                triggerIndex: -1,
                                photoId: null,
                                photoTitle: '',
                                photoCategory: '',
                                exifMode: 'empty',
                                exifFields: [],
                            }),
                        },
                    },
                },
            },
        };
    }

    // ──────────────────────────────────────────────────────────────────────────
    // Explicit Machine 7: Focus Mode High-Res Image Upgrade Sub-Machine
    // ──────────────────────────────────────────────────────────────────────────

    function createFocusImageMachineSpec() {
        function isCurrentRequest(ctx, payload) {
            return Boolean(payload && payload.requestToken === ctx.requestToken);
        }

        function assignLoadStart(ctx, payload) {
            const p = payload || {};
            return {
                requestToken: ctx.requestToken + 1,
                photoId: p.photoId || null,
                previewSrc: p.previewSrc || '',
                highResSrc: p.highResSrc || '',
                naturalAspect: typeof p.naturalAspect === 'number' && p.naturalAspect > 0
                    ? p.naturalAspect
                    : null,
            };
        }

        const loadStartTransitions = [
            {
                target: 'preview',
                guard: (ctx, payload) => Boolean(
                    payload &&
                    payload.previewSrc &&
                    payload.highResSrc &&
                    payload.highResSrc !== payload.previewSrc
                ),
                assign: assignLoadStart,
                description: 'Display thumbnail immediately while high-res loads',
            },
            {
                target: 'loaded',
                guard: (ctx, payload) => Boolean(
                    payload &&
                    payload.previewSrc &&
                    (!payload.highResSrc || payload.highResSrc === payload.previewSrc)
                ),
                assign: assignLoadStart,
                description: 'Preview already matches target resolution',
            },
            {
                target: 'loading',
                guard: (ctx, payload) => Boolean(payload && !payload.previewSrc && payload.highResSrc),
                assign: assignLoadStart,
                description: 'No preview available; loading high-res directly',
            },
            {
                target: 'error',
                assign: assignLoadStart,
                description: 'No valid preview or high-res source available',
            },
        ];

        const resetTransition = {
            target: 'idle',
            assign: (ctx) => ({
                requestToken: ctx.requestToken + 1,
                photoId: null,
                previewSrc: '',
                highResSrc: '',
                naturalAspect: null,
            }),
            description: 'Invalidate in-flight loads and clear image state',
        };

        return {
            id: 'focusImage',
            description: 'Token-guarded progressive thumbnail-to-high-res image upgrade lifecycle',
            initial: 'idle',
            context: {
                requestToken: 0,
                photoId: null,
                previewSrc: '',
                highResSrc: '',
                naturalAspect: null,
            },
            states: {
                idle: {
                    description: 'No lightbox image active',
                    on: {
                        LOAD_START: loadStartTransitions,
                    },
                },
                preview: {
                    description: 'Showing thumbnail preview while higher-resolution image downloads',
                    on: {
                        LOAD_START: loadStartTransitions,
                        HIGHRES_LOADED: {
                            target: 'loaded',
                            guard: isCurrentRequest,
                        },
                        HIGHRES_FAILED: {
                            target: 'fallback',
                            guard: isCurrentRequest,
                            description: 'Keep preview image visible when high-res upgrade fails',
                        },
                        RESET: resetTransition,
                    },
                },
                loading: {
                    description: 'Waiting directly for high-resolution image (no thumbnail ready)',
                    on: {
                        LOAD_START: loadStartTransitions,
                        HIGHRES_LOADED: {
                            target: 'loaded',
                            guard: isCurrentRequest,
                        },
                        HIGHRES_FAILED: {
                            target: 'error',
                            guard: isCurrentRequest,
                        },
                        RESET: resetTransition,
                    },
                },
                loaded: {
                    description: 'High-resolution image active in lightbox',
                    on: {
                        LOAD_START: loadStartTransitions,
                        RESET: resetTransition,
                    },
                },
                fallback: {
                    description: 'High-res download failed; gracefully displaying thumbnail preview',
                    on: {
                        LOAD_START: loadStartTransitions,
                        RESET: resetTransition,
                    },
                },
                error: {
                    description: 'Image failed to load with no preview fallback',
                    on: {
                        LOAD_START: loadStartTransitions,
                        RESET: resetTransition,
                    },
                },
            },
        };
    }

    // ──────────────────────────────────────────────────────────────────────────
    // Explicit Machine 8: Reveal Visibility Lifecycle (Hero / About / Gallery)
    // ──────────────────────────────────────────────────────────────────────────

    function createRevealMachineSpec() {
        return {
            id: 'reveal',
            description: 'Scroll and intro reveal visibility guarantee for motion-enabled and reduced/fallback modes',
            initial: 'hidden',
            context: {
                bypassReason: null,
            },
            states: {
                hidden: {
                    description: 'Initial pre-reveal state defined by CSS',
                    on: {
                        START_ANIMATIONS: { target: 'animating' },
                        BYPASS: {
                            target: 'immediate',
                            assign: (ctx, payload) => ({
                                bypassReason: (payload && payload.reason) || 'reduced_motion',
                            }),
                        },
                    },
                },
                animating: {
                    description: 'GSAP intro and ScrollTrigger reveal animations active',
                    on: {
                        REVEAL_COMPLETE: { target: 'revealed' },
                        BYPASS: {
                            target: 'immediate',
                            assign: (ctx, payload) => ({
                                bypassReason: (payload && payload.reason) || 'fallback',
                            }),
                        },
                    },
                },
                revealed: {
                    description: 'Primary intro reveal animations completed',
                    on: {
                        BYPASS: {
                            target: 'immediate',
                            assign: (ctx, payload) => ({
                                bypassReason: (payload && payload.reason) || 'fallback',
                            }),
                        },
                    },
                },
                immediate: {
                    description: 'Animations bypassed; CSS immediately reveals all hidden elements',
                    on: {},
                },
            },
        };
    }

    // ──────────────────────────────────────────────────────────────────────────
    // Explicit Machine 9: HTML Text-Split Lexer (TEXT <-> TAG <-> ENTITY)
    // ──────────────────────────────────────────────────────────────────────────

    const BASIC_ENTITIES = {
        '&amp;': '&',
        '&lt;': '<',
        '&gt;': '>',
        '&quot;': '"',
        '&#39;': "'",
        '&apos;': "'",
        '&nbsp;': ' ',
        '&mdash;': '-',
        '&ndash;': '–',
        '&hellip;': '…',
        '&copy;': '©',
    };

    function decodeBasicEntity(entity) {
        if (Object.prototype.hasOwnProperty.call(BASIC_ENTITIES, entity)) {
            return BASIC_ENTITIES[entity];
        }
        const hexMatch = /^&#x([0-9a-fA-F]+);$/.exec(entity);
        if (hexMatch) {
            const code = parseInt(hexMatch[1], 16);
            return Number.isNaN(code) ? entity : String.fromCodePoint(code);
        }
        const decMatch = /^&#(\d+);$/.exec(entity);
        if (decMatch) {
            const code = parseInt(decMatch[1], 10);
            return Number.isNaN(code) ? entity : String.fromCodePoint(code);
        }
        return entity;
    }

    /**
     * Explicit 3-state lexer (TEXT, TAG, ENTITY) for splitting hero headings
     * into animatable character spans without corrupting inline tags or HTML entities.
     */
    function tokenizeHeroHTML(input) {
        const source = String(input || '');
        const tokens = [];
        let state = 'TEXT';
        let buffer = '';
        let lastWasSpace = false;

        function pushTextChar(ch) {
            if (/\s/.test(ch)) {
                if (!lastWasSpace) {
                    tokens.push({ type: 'space', value: ' ' });
                    lastWasSpace = true;
                }
            } else {
                tokens.push({ type: 'char', value: ch });
                lastWasSpace = false;
            }
        }

        function flushBufferAsText() {
            for (let j = 0; j < buffer.length; j++) {
                pushTextChar(buffer[j]);
            }
            buffer = '';
        }

        for (let i = 0; i < source.length; i++) {
            const ch = source[i];

            if (state === 'TEXT') {
                if (ch === '<') {
                    state = 'TAG';
                    buffer = '<';
                } else if (ch === '&') {
                    state = 'ENTITY';
                    buffer = '&';
                } else {
                    pushTextChar(ch);
                }
            } else if (state === 'TAG') {
                buffer += ch;
                if (ch === '>') {
                    tokens.push({ type: 'tag', value: buffer });
                    buffer = '';
                    state = 'TEXT';
                }
            } else if (state === 'ENTITY') {
                if (ch === ';') {
                    buffer += ';';
                    if (/^&(?:#\d+|#x[0-9a-fA-F]+|[a-zA-Z][a-zA-Z0-9]+);$/.test(buffer)) {
                        tokens.push({ type: 'entity', value: buffer });
                        lastWasSpace = false;
                    } else {
                        flushBufferAsText();
                    }
                    buffer = '';
                    state = 'TEXT';
                } else if (ch === '<') {
                    flushBufferAsText();
                    state = 'TAG';
                    buffer = '<';
                } else if (ch === '&') {
                    flushBufferAsText();
                    buffer = '&';
                } else if (/\s/.test(ch) || buffer.length >= 16) {
                    flushBufferAsText();
                    pushTextChar(ch);
                    state = 'TEXT';
                } else {
                    buffer += ch;
                }
            }
        }

        // Handle unterminated TAG or ENTITY cleanly at EOF
        if (buffer.length > 0) {
            flushBufferAsText();
            state = 'TEXT';
        }

        // Trim leading/trailing space tokens (outside or across tags)
        let firstContent = -1;
        let lastContent = -1;
        for (let i = 0; i < tokens.length; i++) {
            if (tokens[i].type === 'char' || tokens[i].type === 'entity') {
                if (firstContent === -1) firstContent = i;
                lastContent = i;
            }
        }

        const trimmed = [];
        for (let i = 0; i < tokens.length; i++) {
            const tok = tokens[i];
            if (tok.type === 'space' && (firstContent === -1 || i < firstContent || i > lastContent)) {
                continue;
            }
            trimmed.push(tok);
        }

        let plainText = '';
        for (let i = 0; i < trimmed.length; i++) {
            const tok = trimmed[i];
            if (tok.type === 'char') {
                plainText += tok.value;
            } else if (tok.type === 'space') {
                plainText += ' ';
            } else if (tok.type === 'entity') {
                plainText += decodeBasicEntity(tok.value);
            }
        }

        return {
            tokens: trimmed,
            plainText,
            finalState: state,
        };
    }

    function renderSplitHeroHTML(input) {
        const { tokens, plainText } = tokenizeHeroHTML(input);
        let html = '';
        for (let i = 0; i < tokens.length; i++) {
            const tok = tokens[i];
            if (tok.type === 'tag') {
                html += tok.value;
            } else if (tok.type === 'space') {
                html += '<span class="hero__char" aria-hidden="true">&nbsp;</span>';
            } else {
                html += `<span class="hero__char" aria-hidden="true">${tok.value}</span>`;
            }
        }
        return { html, plainText };
    }

    return {
        createMachine,
        createRegistry,
        definitionToMermaid,
        isValidTheme,
        parseAspectRatio,
        computeImageDimensions,
        getCloudinaryWebpURL,
        buildPhotoAlt,
        deriveExifView,
        tokenizeHeroHTML,
        renderSplitHeroHTML,
        specs: {
            createAppMachineSpec,
            createThemeMachineSpec,
            createLoaderMachineSpec,
            createScrollMachineSpec,
            createJsonFetchMachineSpec,
            createGalleryMachineSpec,
            createFocusMachineSpec,
            createFocusImageMachineSpec,
            createRevealMachineSpec,
        },
    };
});
