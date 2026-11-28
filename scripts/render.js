'use strict';

/**
 * Noumena - Zero-Dependency SSR & Static Pre-Render Engine
 *
 * Shared between:
 *  - `node scripts/render.js` (pre-renders index.html, about.html, and sitemap.xml for static hosts)
 *  - `node server.js` (live SSR HTTP server rendering pages dynamically from data/photos.json)
 */

const fs = require('node:fs');
const path = require('node:path');
const M = require('../state-machines.js');

const REPO_ROOT = path.resolve(__dirname, '..');
const SITE_URL = 'https://gallery.jakubpacocha.com';
const DEFAULT_CLOUD_NAME = 'den0uvu8n';

const AUTHOR = {
    '@type': 'Person',
    '@id': `${SITE_URL}/about.html#jakub-pacocha`,
    name: 'Jakub Pacocha',
    url: 'https://www.jakubpacocha.com/',
    email: 'mailto:pacochp@gmail.com',
    jobTitle: 'Computer Engineer & Photographer',
    description:
        'Computer engineer and photographer from Bydgoszcz, Poland shooting cityscapes, landscapes, and 35mm film.',
    homeLocation: {
        '@type': 'Place',
        name: 'Bydgoszcz, Poland',
    },
    sameAs: [
        'https://www.jakubpacocha.com/',
        'https://www.instagram.com/jacquespacocha/',
        'https://linktr.ee/jakubpacocha',
    ],
    knowsAbout: [
        'Cityscape Photography',
        'Landscape Photography',
        '35mm Film Photography',
        'Micro Four-Thirds Photography',
    ],
};

const INDEX_FAQ = [
    {
        question: 'How can I view camera EXIF details and 35mm film stocks?',
        answer:
            'Click or press Enter on any photograph to open Focus Mode. Digital images display the camera body, lens, aperture, shutter speed, and ISO; 35mm film scans list the analog camera, lens, and film stock such as Kodak Ultramax, Fomapan 400, or AgfaPhoto APX. Use Left and Right arrow keys to step between frames.',
    },
    {
        question: 'What cameras and lenses are used in Noumena?',
        answer:
            'Digital photographs are mostly shot on an Olympus OM-D E-M5 Mk III paired with M. Zuiko 12-45mm f/4 PRO and 20mm f/1.4 PRO lenses. Film frames are shot on 35mm bodies including Canon EOS 300, Canon EOS 30, Minolta X570, Minolta Dynax 505si Super, and Zenith E.',
    },
    {
        question: 'Can I license or request prints of these photographs?',
        answer:
            'All photographs in Noumena are copyright Jakub Pacocha. For print requests, licensing, or collaborations, email pacochp@gmail.com with the frame number and title.',
    },
];

const ABOUT_FAQ = INDEX_FAQ;

function escapeHTML(value) {
    return String(value || '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

function escapeXML(value) {
    return escapeHTML(value);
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

function getPhotoSrc(photo, cloudName, width) {
    const directSrc = (photo && (photo.src || photo.url || photo.image)) || '';
    if (directSrc) return directSrc;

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

    return M.getCloudinaryWebpURL(cloudName, publicId, width);
}

function isCloudinaryPhoto(photo) {
    const directSrc = (photo && (photo.src || photo.url || photo.image)) || '';
    if (directSrc) return false;
    const publicId = (photo && photo.publicId) || '';
    return Boolean(
        publicId &&
        !/^https?:\/\//.test(publicId) &&
        !publicId.startsWith('data:') &&
        !publicId.startsWith('./') &&
        !publicId.startsWith('/') &&
        !/\.(avif|webp|jpe?g|png|gif|svg)$/i.test(publicId)
    );
}

function loadCatalog(rootDir = REPO_ROOT) {
    const configPath = path.join(rootDir, 'data', 'config.json');
    const photosPath = path.join(rootDir, 'data', 'photos.json');

    let cloudName = DEFAULT_CLOUD_NAME;
    try {
        const cfg = JSON.parse(fs.readFileSync(configPath, 'utf8'));
        if (cfg && cfg.cloudName) {
            cloudName = String(cfg.cloudName).trim();
        }
    } catch (_err) {
        // Fallback to default cloudName
    }

    let rawPhotos = [];
    let lastmod = new Date().toISOString().slice(0, 10);
    try {
        const stat = fs.statSync(photosPath);
        lastmod = stat.mtime.toISOString().slice(0, 10);
        const parsed = JSON.parse(fs.readFileSync(photosPath, 'utf8'));
        rawPhotos = Array.isArray(parsed && parsed.photos) ? parsed.photos : [];
    } catch (_err) {
        rawPhotos = [];
    }

    const photos = sortPhotosDesc(rawPhotos.map(normalizePhoto));
    return { cloudName, photos, lastmod };
}

function renderGalleryHtml(photos, cloudName) {
    if (!photos.length) {
        return '<p class="gallery-empty">No images available. Update <code>data/photos.json</code> and reload.</p>';
    }

    const lines = photos.map((photo, idx) => {
        const num = String(parseInt(photo.id, 10) || idx + 1).padStart(2, '0');
        const src = getPhotoSrc(photo, cloudName, 800);
        const alt = M.buildPhotoAlt(photo, idx);
        const dims = M.computeImageDimensions(photo.aspectRatio, 800);
        const parsedRatio = M.parseAspectRatio(photo.aspectRatio);
        const styleAttr = parsedRatio ? ` style="aspect-ratio: auto ${parsedRatio.css};"` : '';
        const eager = idx < 3;
        const loadingAttr = eager ? 'eager' : 'lazy';
        const priorityAttr = eager ? ' fetchpriority="high"' : '';

        let srcsetAttr = '';
        if (isCloudinaryPhoto(photo)) {
            const w480 = M.getCloudinaryWebpURL(cloudName, photo.publicId, 480);
            const w800 = M.getCloudinaryWebpURL(cloudName, photo.publicId, 800);
            const w1200 = M.getCloudinaryWebpURL(cloudName, photo.publicId, 1200);
            srcsetAttr = ` srcset="${escapeHTML(w480)} 480w, ${escapeHTML(w800)} 800w, ${escapeHTML(w1200)} 1200w" sizes="(max-width: 768px) 92vw, (max-width: 1200px) 46vw, 31vw"`;
        }

        const ariaTitle = /^untitled$/i.test(String(photo.title || '').trim())
            ? `${photo.category} photograph #${num}`
            : photo.title;

        return [
            `            <figure class="gallery-item" data-index="${idx}" data-photo-id="${escapeHTML(photo.id)}" tabindex="0" role="button" aria-label="Inspect ${escapeHTML(ariaTitle)}">`,
            `                <div class="gallery-item__wrapper">`,
            `                    <img src="${escapeHTML(src)}"${srcsetAttr} alt="${escapeHTML(alt)}" width="${dims.width}" height="${dims.height}" loading="${loadingAttr}" decoding="async"${priorityAttr}${styleAttr} />`,
            `                    <figcaption class="gallery-item__meta">`,
            `                        <span class="gallery-item__title">${num}. ${escapeHTML(photo.title)}</span>`,
            `                        <span class="gallery-item__category">${escapeHTML(photo.category)}</span>`,
            `                    </figcaption>`,
            `                </div>`,
            `            </figure>`,
        ].join('\n');
    });

    return '\n' + lines.join('\n') + '\n        ';
}

function renderIndexJsonLd(photos, cloudName, lastmod) {
    const galleryImages = photos.map((photo, idx) => {
        const dims = M.computeImageDimensions(photo.aspectRatio, 1200);
        const url = getPhotoSrc(photo, cloudName, 1200);
        const alt = M.buildPhotoAlt(photo, idx);
        return {
            '@type': 'ImageObject',
            contentUrl: url,
            name: /^untitled$/i.test(photo.title) ? `${photo.category} #${photo.id}` : photo.title,
            description: alt,
            width: dims.width,
            height: dims.height,
            encodingFormat: 'image/webp',
            creator: { '@id': AUTHOR['@id'] },
            copyrightNotice: '© 2026 Jakub Pacocha',
        };
    });

    const graph = {
        '@context': 'https://schema.org',
        '@graph': [
            {
                '@type': 'WebSite',
                '@id': `${SITE_URL}/#website`,
                url: `${SITE_URL}/`,
                name: 'Noumena - Photo Gallery',
                description:
                    'Cityscape, landscape, travel, and 35mm film photography by Jakub Pacocha.',
                inLanguage: 'en',
                author: { '@id': AUTHOR['@id'] },
            },
            AUTHOR,
            {
                '@type': 'ImageGallery',
                '@id': `${SITE_URL}/#gallery`,
                url: `${SITE_URL}/`,
                name: 'Noumena Selected Works',
                description:
                    'Selected cityscape, landscape, travel, and 35mm film frames.',
                author: { '@id': AUTHOR['@id'] },
                numberOfItems: photos.length,
                associatedMedia: galleryImages,
            },
            {
                '@type': 'Article',
                '@id': `${SITE_URL}/#article`,
                mainEntityOfPage: {
                    '@type': 'WebPage',
                    '@id': `${SITE_URL}/`,
                },
                headline: 'Noumena - Cityscape, Landscape & 35mm Film Photography by Jakub Pacocha',
                description:
                    'Selected digital Micro Four-Thirds and 35mm analog photographs.',
                image: `${SITE_URL}/assets/og-home.jpg`,
                author: { '@id': AUTHOR['@id'] },
                publisher: { '@id': AUTHOR['@id'] },
                datePublished: '2026-01-01',
                dateModified: lastmod,
                inLanguage: 'en',
            },
            {
                '@type': 'BreadcrumbList',
                '@id': `${SITE_URL}/#breadcrumb`,
                itemListElement: [
                    {
                        '@type': 'ListItem',
                        position: 1,
                        name: 'Home',
                        item: `${SITE_URL}/`,
                    },
                ],
            },
            {
                '@type': 'FAQPage',
                '@id': `${SITE_URL}/#faq`,
                mainEntity: INDEX_FAQ.map((item) => ({
                    '@type': 'Question',
                    name: item.question,
                    acceptedAnswer: {
                        '@type': 'Answer',
                        text: item.answer,
                    },
                })),
            },
        ],
    };

    return JSON.stringify(graph, null, 2);
}

function renderAboutJsonLd(lastmod) {
    const graph = {
        '@context': 'https://schema.org',
        '@graph': [
            {
                '@type': 'ProfilePage',
                '@id': `${SITE_URL}/about.html#webpage`,
                url: `${SITE_URL}/about.html`,
                name: 'About Jakub Pacocha - Gear, 35mm Film & Photography Approach | Noumena',
                mainEntity: { '@id': AUTHOR['@id'] },
                inLanguage: 'en',
            },
            AUTHOR,
            {
                '@type': 'Article',
                '@id': `${SITE_URL}/about.html#article`,
                mainEntityOfPage: {
                    '@type': 'WebPage',
                    '@id': `${SITE_URL}/about.html`,
                },
                headline: 'Behind the Lens: Jakub Pacocha on Micro Four-Thirds, 35mm Film & Plain-Web Craft',
                description:
                    'Photographer bio, digital Olympus OM-D and analog 35mm camera kit, and the zero-framework engineering behind Noumena.',
                image: `${SITE_URL}/assets/og-about.jpg`,
                author: { '@id': AUTHOR['@id'] },
                publisher: { '@id': AUTHOR['@id'] },
                datePublished: '2026-01-01',
                dateModified: lastmod,
                inLanguage: 'en',
            },
            {
                '@type': 'BreadcrumbList',
                '@id': `${SITE_URL}/about.html#breadcrumb`,
                itemListElement: [
                    {
                        '@type': 'ListItem',
                        position: 1,
                        name: 'Home',
                        item: `${SITE_URL}/`,
                    },
                    {
                        '@type': 'ListItem',
                        position: 2,
                        name: 'About',
                        item: `${SITE_URL}/about.html`,
                    },
                ],
            },
            {
                '@type': 'FAQPage',
                '@id': `${SITE_URL}/about.html#faq`,
                mainEntity: ABOUT_FAQ.map((item) => ({
                    '@type': 'Question',
                    name: item.question,
                    acceptedAnswer: {
                        '@type': 'Answer',
                        text: item.answer,
                    },
                })),
            },
        ],
    };

    return JSON.stringify(graph, null, 2);
}

function renderSitemapXml(photos, cloudName, lastmod) {
    const imageEntries = photos
        .map((photo, idx) => {
            const loc = getPhotoSrc(photo, cloudName, 1200);
            const title = /^untitled$/i.test(photo.title)
                ? `${photo.category} photograph #${photo.id}`
                : photo.title;
            const caption = M.buildPhotoAlt(photo, idx);
            return [
                '    <image:image>',
                `      <image:loc>${escapeXML(loc)}</image:loc>`,
                `      <image:title>${escapeXML(title)}</image:title>`,
                `      <image:caption>${escapeXML(caption)}</image:caption>`,
                '    </image:image>',
            ].join('\n');
        })
        .join('\n');

    return [
        '<?xml version="1.0" encoding="UTF-8"?>',
        '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"',
        '        xmlns:image="http://www.google.com/schemas/sitemap-image/1.1">',
        '  <url>',
        `    <loc>${SITE_URL}/</loc>`,
        `    <lastmod>${escapeXML(lastmod)}</lastmod>`,
        '    <changefreq>weekly</changefreq>',
        '    <priority>1.0</priority>',
        imageEntries,
        '  </url>',
        '  <url>',
        `    <loc>${SITE_URL}/about.html</loc>`,
        `    <lastmod>${escapeXML(lastmod)}</lastmod>`,
        '    <changefreq>monthly</changefreq>',
        '    <priority>0.8</priority>',
        '  </url>',
        '</urlset>',
        '',
    ].join('\n');
}

function replaceMarkerBlock(html, markerName, replacement) {
    const startTag = `<!-- SSR:${markerName}:START -->`;
    const endTag = `<!-- SSR:${markerName}:END -->`;
    const startIdx = html.indexOf(startTag);
    const endIdx = html.indexOf(endTag);
    if (startIdx === -1 || endIdx === -1 || endIdx < startIdx) {
        throw new Error(`Missing SSR marker block: ${markerName}`);
    }
    return (
        html.slice(0, startIdx + startTag.length) +
        replacement +
        html.slice(endIdx)
    );
}

function renderIndexPage(rootDir = REPO_ROOT) {
    const { cloudName, photos, lastmod } = loadCatalog(rootDir);
    const template = fs.readFileSync(path.join(rootDir, 'index.html'), 'utf8');
    let out = replaceMarkerBlock(template, 'COUNT', `${photos.length} Works`);
    out = replaceMarkerBlock(out, 'GALLERY', renderGalleryHtml(photos, cloudName));
    out = replaceMarkerBlock(
        out,
        'JSONLD',
        `\n    <script type="application/ld+json">\n${renderIndexJsonLd(photos, cloudName, lastmod)}\n    </script>\n    `
    );
    return out;
}

function renderAboutPage(rootDir = REPO_ROOT) {
    const { lastmod } = loadCatalog(rootDir);
    const template = fs.readFileSync(path.join(rootDir, 'about.html'), 'utf8');
    return replaceMarkerBlock(
        template,
        'JSONLD',
        `\n    <script type="application/ld+json">\n${renderAboutJsonLd(lastmod)}\n    </script>\n    `
    );
}

function prerenderSite(rootDir = REPO_ROOT) {
    const { cloudName, photos, lastmod } = loadCatalog(rootDir);
    const indexHtml = renderIndexPage(rootDir);
    const aboutHtml = renderAboutPage(rootDir);
    const sitemapXml = renderSitemapXml(photos, cloudName, lastmod);

    fs.writeFileSync(path.join(rootDir, 'index.html'), indexHtml, 'utf8');
    fs.writeFileSync(path.join(rootDir, 'about.html'), aboutHtml, 'utf8');
    fs.writeFileSync(path.join(rootDir, 'sitemap.xml'), sitemapXml, 'utf8');

    return {
        photoCount: photos.length,
        lastmod,
        files: ['index.html', 'about.html', 'sitemap.xml'],
    };
}

if (require.main === module) {
    const result = prerenderSite(REPO_ROOT);
    console.log(
        `Pre-rendered ${result.photoCount} photos into ${result.files.join(', ')} (lastmod: ${result.lastmod})`
    );
}

module.exports = {
    SITE_URL,
    AUTHOR,
    INDEX_FAQ,
    ABOUT_FAQ,
    loadCatalog,
    renderGalleryHtml,
    renderIndexJsonLd,
    renderAboutJsonLd,
    renderSitemapXml,
    renderIndexPage,
    renderAboutPage,
    prerenderSite,
};
