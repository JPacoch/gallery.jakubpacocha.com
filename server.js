'use strict';

/**
 * Noumena - Zero-Dependency Node.js Server-Side Rendering (SSR) Server
 *
 * Serves dynamically SSR-rendered HTML for `/` and `/about.html`, live
 * `/sitemap.xml` and `/robots.txt`, single-hop canonical 301 redirects
 * (eliminating redirect chains), gzip compression, and immutable asset caching.
 *
 * Usage:
 *   node server.js
 *   PORT=8080 HOST=0.0.0.0 node server.js
 */

const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const zlib = require('node:zlib');
const renderer = require('./scripts/render.js');

const MIME_TYPES = {
    '.html': 'text/html; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.js': 'application/javascript; charset=utf-8',
    '.json': 'application/json; charset=utf-8',
    '.xml': 'application/xml; charset=utf-8',
    '.txt': 'text/plain; charset=utf-8',
    '.webp': 'image/webp',
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.svg': 'image/svg+xml',
    '.ico': 'image/x-icon',
};

const COMPRESSIBLE_EXTS = new Set(['.html', '.css', '.js', '.json', '.xml', '.txt', '.svg']);

const CANONICAL_REDIRECTS = {
    '/index.html': '/',
    '/about': '/about.html',
    '/about/': '/about.html',
};

function sendBody(req, res, statusCode, contentType, bodyBuffer, extraHeaders = {}) {
    const acceptEncoding = String(req.headers['accept-encoding'] || '');
    const isCompressible =
        contentType.startsWith('text/') ||
        contentType.includes('javascript') ||
        contentType.includes('json') ||
        contentType.includes('xml');

    const headers = Object.assign(
        {
            'Content-Type': contentType,
            'X-Content-Type-Options': 'nosniff',
            Vary: 'Accept-Encoding',
        },
        extraHeaders
    );

    let payload = bodyBuffer;
    if (isCompressible && acceptEncoding.includes('gzip') && bodyBuffer.length >= 256) {
        payload = zlib.gzipSync(bodyBuffer);
        headers['Content-Encoding'] = 'gzip';
    }

    headers['Content-Length'] = payload.length;
    res.writeHead(statusCode, headers);
    if (req.method === 'HEAD') {
        res.end();
    } else {
        res.end(payload);
    }
}

function createServer(rootDir = __dirname) {
    const resolvedRoot = path.resolve(rootDir);

    return http.createServer((req, res) => {
        if (req.method !== 'GET' && req.method !== 'HEAD') {
            sendBody(req, res, 405, 'text/plain; charset=utf-8', Buffer.from('Method Not Allowed'));
            return;
        }

        const parsedUrl = new URL(req.url || '/', 'http://localhost');
        const pathname = decodeURIComponent(parsedUrl.pathname);

        // Single-hop canonical 301 redirects (zero redirect chains)
        if (Object.prototype.hasOwnProperty.call(CANONICAL_REDIRECTS, pathname)) {
            const target = CANONICAL_REDIRECTS[pathname] + (parsedUrl.search || '');
            res.writeHead(301, {
                Location: target,
                'Cache-Control': 'public, max-age=3600',
            });
            res.end();
            return;
        }

        // Live SSR HTML routes
        if (pathname === '/') {
            const html = renderer.renderIndexPage(resolvedRoot);
            sendBody(req, res, 200, MIME_TYPES['.html'], Buffer.from(html, 'utf8'), {
                'Cache-Control': 'public, max-age=0, must-revalidate',
                'X-Rendered-By': 'noumena-ssr',
            });
            return;
        }

        if (pathname === '/about.html') {
            const html = renderer.renderAboutPage(resolvedRoot);
            sendBody(req, res, 200, MIME_TYPES['.html'], Buffer.from(html, 'utf8'), {
                'Cache-Control': 'public, max-age=0, must-revalidate',
                'X-Rendered-By': 'noumena-ssr',
            });
            return;
        }

        if (pathname === '/sitemap.xml') {
            const { cloudName, photos, lastmod } = renderer.loadCatalog(resolvedRoot);
            const xml = renderer.renderSitemapXml(photos, cloudName, lastmod);
            sendBody(req, res, 200, MIME_TYPES['.xml'], Buffer.from(xml, 'utf8'), {
                'Cache-Control': 'public, max-age=3600',
            });
            return;
        }

        // Safe static asset serving (block dotfiles, scripts, tests)
        const safeRel = pathname.replace(/^\/+/, '');
        if (
            !safeRel ||
            safeRel.startsWith('.') ||
            safeRel.startsWith('scripts/') ||
            safeRel.startsWith('tests/') ||
            safeRel === 'server.js'
        ) {
            sendBody(req, res, 404, 'text/plain; charset=utf-8', Buffer.from('Not Found'));
            return;
        }

        const absPath = path.resolve(resolvedRoot, safeRel);
        if (!absPath.startsWith(resolvedRoot + path.sep)) {
            sendBody(req, res, 403, 'text/plain; charset=utf-8', Buffer.from('Forbidden'));
            return;
        }

        if (!fs.existsSync(absPath) || !fs.statSync(absPath).isFile()) {
            sendBody(req, res, 404, 'text/plain; charset=utf-8', Buffer.from('Not Found'));
            return;
        }

        const ext = path.extname(absPath).toLowerCase();
        const mime = MIME_TYPES[ext] || 'application/octet-stream';
        const cacheControl = safeRel.startsWith('assets/')
            ? 'public, max-age=31536000, immutable'
            : safeRel.startsWith('data/')
                ? 'public, max-age=300'
                : COMPRESSIBLE_EXTS.has(ext)
                    ? 'public, max-age=3600'
                    : 'public, max-age=86400';

        const data = fs.readFileSync(absPath);
        sendBody(req, res, 200, mime, data, { 'Cache-Control': cacheControl });
    });
}

if (require.main === module) {
    const port = parseInt(process.env.PORT || '3000', 10);
    const host = process.env.HOST || '127.0.0.1';
    const server = createServer(__dirname);
    server.listen(port, host, () => {
        console.log(`Noumena SSR server listening at http://${host}:${port}/`);
    });
}

module.exports = { createServer, CANONICAL_REDIRECTS };
