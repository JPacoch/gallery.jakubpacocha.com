'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const zlib = require('node:zlib');

const renderer = require('../scripts/render.js');
const { createServer } = require('../server.js');

const ROOT = path.resolve(__dirname, '..');

function extractJsonLdBlocks(html) {
    const matches = [...html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)];
    return matches.map((m) => JSON.parse(m[1]));
}

function getTagMatches(html, regex) {
    return [...html.matchAll(regex)].map((m) => m[1]);
}

function httpRequest(port, reqPath, headers = {}) {
    return new Promise((resolve, reject) => {
        const start = performance.now();
        const req = http.request(
            {
                hostname: '127.0.0.1',
                port,
                path: reqPath,
                method: 'GET',
                headers,
            },
            (res) => {
                const chunks = [];
                res.on('data', (chunk) => chunks.push(chunk));
                res.on('end', () => {
                    const raw = Buffer.concat(chunks);
                    const body =
                        res.headers['content-encoding'] === 'gzip'
                            ? zlib.gunzipSync(raw).toString('utf8')
                            : raw.toString('utf8');
                    resolve({
                        statusCode: res.statusCode,
                        headers: res.headers,
                        body,
                        rawLength: raw.length,
                        elapsedMs: performance.now() - start,
                    });
                });
            }
        );
        req.on('error', reject);
        req.end();
    });
}

test('pre-rendered index.html and about.html meet crawlability, canonical, heading, alt, schema, and copy standards', () => {
    const indexHtml = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
    const aboutHtml = fs.readFileSync(path.join(ROOT, 'about.html'), 'utf8');
    const { photos } = renderer.loadCatalog(ROOT);

    // Zero noindex directives
    assert.ok(!/noindex/i.test(indexHtml), 'index.html must not contain noindex');
    assert.ok(!/noindex/i.test(aboutHtml), 'about.html must not contain noindex');

    // Exactly one H1 per page
    assert.equal((indexHtml.match(/<h1\b/gi) || []).length, 1);
    assert.equal((aboutHtml.match(/<h1\b/gi) || []).length, 1);

    // About page uses proper H2 sections (never skips H1 -> H3)
    assert.ok((aboutHtml.match(/<h2\b/gi) || []).length >= 4);
    assert.equal((aboutHtml.match(/<h3\b/gi) || []).length, 0);

    // Unique titles and rich meta descriptions
    const indexTitle = indexHtml.match(/<title>([\s\S]*?)<\/title>/i)[1].trim();
    const aboutTitle = aboutHtml.match(/<title>([\s\S]*?)<\/title>/i)[1].trim();
    assert.notEqual(indexTitle, aboutTitle);
    assert.ok(indexTitle.length >= 25 && indexTitle.length <= 80);
    assert.ok(aboutTitle.length >= 25 && aboutTitle.length <= 80);

    const indexDesc = indexHtml.match(/<meta name="description"\s+content="([^"]+)"/i)[1];
    const aboutDesc = aboutHtml.match(/<meta name="description"\s+content="([^"]+)"/i)[1];
    assert.notEqual(indexDesc, aboutDesc);
    assert.ok(indexDesc.length >= 100 && indexDesc.length <= 185);
    assert.ok(aboutDesc.length >= 100 && aboutDesc.length <= 185);

    // Canonical URLs & real author meta
    assert.ok(indexHtml.includes('<link rel="canonical" href="https://gallery.jakubpacocha.com/">'));
    assert.ok(aboutHtml.includes('<link rel="canonical" href="https://gallery.jakubpacocha.com/about.html">'));
    assert.ok(indexHtml.includes('<meta name="author" content="Jakub Pacocha">'));
    assert.ok(aboutHtml.includes('<meta name="author" content="Jakub Pacocha">'));

    // Removed chrome stays gone (no visible breadcrumbs, scroll indicator, author colophon, or about eyebrow)
    assert.ok(!indexHtml.includes('class="breadcrumb"'));
    assert.ok(!aboutHtml.includes('class="breadcrumb"'));
    assert.ok(!indexHtml.includes('class="hero__scroll"'));
    assert.ok(!indexHtml.includes('class="author-colophon"'));
    assert.ok(!aboutHtml.includes('class="about-hero__eyebrow"'));

    // All 46 gallery photos pre-rendered in SSR HTML with WebP, srcset, width/height, and rich alt text
    const figures = indexHtml.match(/<figure class="gallery-item"/g) || [];
    assert.equal(figures.length, photos.length);

    // No empty src="" anywhere (prevents self-requesting broken image)
    assert.ok(!/<img[^>]*\bsrc=""/i.test(indexHtml), 'No empty img src="" allowed');

    // Every gallery <img> uses f_webp, width, height, and descriptive non-Untitled alt
    const galleryBlock = indexHtml.split('<!-- SSR:GALLERY:START -->')[1].split('<!-- SSR:GALLERY:END -->')[0];
    const imgs = [...galleryBlock.matchAll(/<img\b([^>]+)>/g)].map((m) => m[1]);
    assert.equal(imgs.length, photos.length);
    for (const attrs of imgs) {
        assert.ok(attrs.includes('f_webp'), `Expected WebP Cloudinary URL in: ${attrs}`);
        assert.ok(/\bwidth="\d+"/.test(attrs), `Missing width attribute in: ${attrs}`);
        assert.ok(/\bheight="\d+"/.test(attrs), `Missing height attribute in: ${attrs}`);
        const altMatch = /\balt="([^"]+)"/.exec(attrs);
        assert.ok(altMatch && altMatch[1].length >= 20, `Alt text missing or too short in: ${attrs}`);
        assert.ok(!/^untitled$/i.test(altMatch[1]), `Generic Untitled alt found: ${altMatch[1]}`);
    }

    // Valid JSON-LD containing Article, FAQPage, BreadcrumbList, and Person on both pages
    for (const [name, html] of [['index', indexHtml], ['about', aboutHtml]]) {
        const blocks = extractJsonLdBlocks(html);
        assert.equal(blocks.length, 1, `${name} should have 1 JSON-LD @graph block`);
        const types = new Set(blocks[0]['@graph'].map((node) => node['@type']));
        assert.ok(types.has('Article'), `${name} missing Article schema`);
        assert.ok(types.has('FAQPage'), `${name} missing FAQPage schema`);
        assert.ok(types.has('BreadcrumbList'), `${name} missing BreadcrumbList schema`);
        assert.ok(types.has('Person'), `${name} missing Person author schema`);
    }

    // Zero AI slop clichés or typos
    const combinedCopy = indexHtml + '\n' + aboutHtml;
    for (const banned of ['Minimalist visual storytelling', 'stories found in travel', 'citiscapes', 'utm_source=linktree']) {
        assert.ok(!combinedCopy.includes(banned), `Found uncleaned phrase: ${banned}`);
    }
});

test('internal links, orphan check, robots.txt, sitemap.xml, WebP assets, and .gitignore are valid', () => {
    const indexHtml = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
    const aboutHtml = fs.readFileSync(path.join(ROOT, 'about.html'), 'utf8');
    const robots = fs.readFileSync(path.join(ROOT, 'robots.txt'), 'utf8');
    const sitemap = fs.readFileSync(path.join(ROOT, 'sitemap.xml'), 'utf8');
    const gitignore = fs.readFileSync(path.join(ROOT, '.gitignore'), 'utf8');
    const { photos } = renderer.loadCatalog(ROOT);

    // No orphan pages: index <-> about bidirectional links, and no index.html duplicate links
    assert.ok(indexHtml.includes('href="about.html"'));
    assert.ok(aboutHtml.includes('href="./"'));
    assert.ok(!indexHtml.includes('href="index.html"'), 'Avoid /index.html duplicate link');
    assert.ok(!aboutHtml.includes('href="index.html"'), 'Avoid /index.html duplicate link');

    // Every local href/src resolves cleanly
    const pages = { 'index.html': indexHtml, 'about.html': aboutHtml };
    for (const [pageName, html] of Object.entries(pages)) {
        const refs = getTagMatches(html, /\b(?:href|src)="([^"]+)"/g);
        for (const ref of refs) {
            if (/^(https?:|mailto:|data:)/.test(ref)) continue;
            if (ref === './') continue;
            if (ref.startsWith('#')) {
                const targetId = ref.slice(1);
                assert.ok(html.includes(`id="${targetId}"`), `Broken anchor ${ref} in ${pageName}`);
                continue;
            }
            const [filePart, hashPart] = ref.split('#');
            const targetFile = filePart === './' || filePart === '' ? 'index.html' : filePart;
            const fullPath = path.join(ROOT, targetFile);
            assert.ok(fs.existsSync(fullPath), `Broken local asset/link "${ref}" in ${pageName}`);
            if (hashPart && pages[targetFile]) {
                assert.ok(
                    pages[targetFile].includes(`id="${hashPart}"`),
                    `Broken cross-page anchor "${ref}" in ${pageName}`
                );
            }
        }
    }

    // robots.txt allows Googlebot and references sitemap
    assert.match(robots, /User-agent:\s*\*/);
    assert.match(robots, /Allow:\s*\//);
    assert.ok(robots.includes('Sitemap: https://gallery.jakubpacocha.com/sitemap.xml'));

    // sitemap.xml lists both pages and all 46 WebP images
    assert.ok(sitemap.includes('<loc>https://gallery.jakubpacocha.com/</loc>'));
    assert.ok(sitemap.includes('<loc>https://gallery.jakubpacocha.com/about.html</loc>'));
    assert.equal((sitemap.match(/<image:loc>/g) || []).length, photos.length);
    assert.ok(sitemap.includes('f_webp'));

    // Dedicated 1200x630 Open Graph banners wired per page and under 300KB social scraper limit
    assert.ok(indexHtml.includes('property="og:image" content="https://gallery.jakubpacocha.com/assets/og-home.jpg"'));
    assert.ok(indexHtml.includes('property="og:image:width" content="1200"'));
    assert.ok(indexHtml.includes('property="og:image:height" content="630"'));
    assert.ok(indexHtml.includes('property="og:image:alt"'));
    assert.ok(aboutHtml.includes('property="og:image" content="https://gallery.jakubpacocha.com/assets/og-about.jpg"'));
    assert.ok(aboutHtml.includes('property="og:image:width" content="1200"'));
    assert.ok(aboutHtml.includes('property="og:image:height" content="630"'));
    assert.ok(aboutHtml.includes('property="og:image:alt"'));
    for (const ogName of ['og-home', 'og-about']) {
        const jpgBuf = fs.readFileSync(path.join(ROOT, 'assets', `${ogName}.jpg`));
        const webpBuf = fs.readFileSync(path.join(ROOT, 'assets', `${ogName}.webp`));
        assert.equal(jpgBuf[0], 0xff);
        assert.equal(jpgBuf[1], 0xd8);
        assert.ok(jpgBuf.length < 300 * 1024, `${ogName}.jpg must stay under 300KB for WhatsApp/OG`);
        assert.equal(webpBuf.subarray(0, 4).toString('ascii'), 'RIFF');
        assert.equal(webpBuf.subarray(8, 12).toString('ascii'), 'WEBP');
    }

    // Local WebP assets are valid RIFF/WEBP and smaller than PNG originals
    for (const base of ['thumbnail', 'favicon']) {
        const pngBuf = fs.readFileSync(path.join(ROOT, 'assets', `${base}.png`));
        const webpBuf = fs.readFileSync(path.join(ROOT, 'assets', `${base}.webp`));
        assert.equal(webpBuf.subarray(0, 4).toString('ascii'), 'RIFF');
        assert.equal(webpBuf.subarray(8, 12).toString('ascii'), 'WEBP');
        assert.ok(webpBuf.length < pngBuf.length, `${base}.webp should be smaller than ${base}.png`);
    }

    // .gitignore clean with no duplicate .env entries
    const envLines = gitignore.split(/\r?\n/).filter((line) => line.trim() === '.env');
    assert.equal(envLines.length, 1);
    assert.ok(gitignore.includes('data/backups/'));
    assert.ok(gitignore.includes('__pycache__/'));
});

test('Node SSR server serves live SSR HTML, gzip, single-hop canonical 301s, robots.txt, and sitemap.xml fast', async () => {
    const server = createServer(ROOT);
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address();

    try {
        const home = await httpRequest(port, '/', { 'Accept-Encoding': 'gzip' });
        assert.equal(home.statusCode, 200);
        assert.equal(home.headers['x-rendered-by'], 'noumena-ssr');
        assert.equal(home.headers['content-encoding'], 'gzip');
        assert.ok(home.body.includes('<figure class="gallery-item"'));
        assert.ok(home.elapsedMs < 500, `SSR homepage took ${home.elapsedMs}ms`);

        const about = await httpRequest(port, '/about.html', { 'Accept-Encoding': 'gzip' });
        assert.equal(about.statusCode, 200);
        assert.equal(about.headers['x-rendered-by'], 'noumena-ssr');
        assert.ok(about.body.includes('About Jakub Pacocha'));
        assert.ok(about.elapsedMs < 500, `SSR about page took ${about.elapsedMs}ms`);

        // Single-hop canonical 301 redirects (zero redirect chains)
        const r1 = await httpRequest(port, '/index.html');
        assert.equal(r1.statusCode, 301);
        assert.equal(r1.headers.location, '/');

        const r2 = await httpRequest(port, '/about');
        assert.equal(r2.statusCode, 301);
        assert.equal(r2.headers.location, '/about.html');

        const robots = await httpRequest(port, '/robots.txt');
        assert.equal(robots.statusCode, 200);
        assert.ok(robots.body.includes('Sitemap: https://gallery.jakubpacocha.com/sitemap.xml'));

        const sitemap = await httpRequest(port, '/sitemap.xml');
        assert.equal(sitemap.statusCode, 200);
        assert.ok(sitemap.headers['content-type'].includes('application/xml'));
        assert.ok(sitemap.body.includes('<urlset'));

        const webp = await httpRequest(port, '/assets/thumbnail.webp');
        assert.equal(webp.statusCode, 200);
        assert.equal(webp.headers['content-type'], 'image/webp');
        assert.ok(webp.headers['cache-control'].includes('immutable'));

        // Sensitive/internal paths blocked
        const blocked = await httpRequest(port, '/server.js');
        assert.equal(blocked.statusCode, 404);
    } finally {
        await new Promise((resolve) => server.close(resolve));
    }
});
