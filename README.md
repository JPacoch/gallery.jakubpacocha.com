# Noumena - Photo Gallery

<p align="center">
  <img src="assets/favicon.webp" alt="Noumena logo" width="200">
</p>

Cityscape, landscape, travel, and 35mm film photography gallery by Jakub Pacocha, built with plain HTML, CSS, vanilla JavaScript state machines, server-side/pre-rendered HTML, GSAP animations, Lenis smooth scrolling, and Cloudinary WebP delivery.

## Server-Side Rendering & Pre-Rendering

Both static hosting (pre-rendered HTML) and live Node.js SSR share the same zero-dependency renderer in [scripts/render.js](scripts/render.js):

```bash
# Pre-render index.html, about.html, and sitemap.xml from data/photos.json
node scripts/render.js

# Run the live zero-dependency Node.js SSR server
node server.js
```


## Verification

```bash
node --test tests/state-machines.test.js tests/seo-ssr.test.js
python3 -m unittest discover -s tests -p "test_*.py" -v
```
