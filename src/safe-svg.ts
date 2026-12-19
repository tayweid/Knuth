// Project and kernel SVG is untrusted. Sanitize it, then render it as an
// image-backed Blob URL so its markup never joins the application's live DOM.

import DOMPurify from 'dompurify';

const SAFE_DATA_IMAGE = /^data:image\/(?:png|jpe?g|webp);base64,/i;

function hasExternalCssReference(value: string): boolean {
  if (/@import/i.test(value)) return true;
  for (const match of value.matchAll(/url\(\s*(['"]?)(.*?)\1\s*\)/gi)) {
    if (!match[2].trim().startsWith('#')) return true;
  }
  return false;
}

export function sanitizeSvg(svg: string): string | null {
  const purified = DOMPurify.sanitize(svg, {
    USE_PROFILES: { svg: true, svgFilters: true },
    // DOMPurify drops <use> by default, but matplotlib draws every glyph and
    // tick mark as <use href="#id"> into <defs>; without it figures lose all
    // their text and ticks. The attribute pass below limits href to same-
    // document fragments, so <use> cannot reach an external file.
    ADD_TAGS: ['use'],
    FORBID_TAGS: ['script', 'foreignObject', 'iframe', 'object', 'embed', 'a'],
    KEEP_CONTENT: true,
  });
  const document = new DOMParser().parseFromString(purified, 'image/svg+xml');
  const root = document.documentElement;
  if (root.localName !== 'svg' || document.querySelector('parsererror')) return null;

  for (const element of [root, ...root.querySelectorAll('*')]) {
    for (const attribute of [...element.attributes]) {
      const name = attribute.localName.toLowerCase();
      const value = attribute.value.trim();
      if (name.startsWith('on')) {
        element.removeAttributeNode(attribute);
      } else if (name === 'href') {
        if (value && !value.startsWith('#') && !SAFE_DATA_IMAGE.test(value)) {
          element.removeAttributeNode(attribute);
        }
      } else if (name === 'style' && hasExternalCssReference(value)) {
        element.removeAttributeNode(attribute);
      } else if (hasExternalCssReference(value)) {
        element.removeAttributeNode(attribute);
      }
    }
    if (element.localName === 'style' && hasExternalCssReference(element.textContent ?? '')) {
      element.remove();
    }
  }

  return new XMLSerializer().serializeToString(root);
}

export function createSafeSvgImage(svg: string, alt = 'Figure'): HTMLImageElement | null {
  const sanitized = sanitizeSvg(svg);
  if (!sanitized) return null;
  const url = URL.createObjectURL(new Blob([sanitized], { type: 'image/svg+xml' }));
  const image = document.createElement('img');
  image.alt = alt;
  image.decoding = 'async';
  image.draggable = false;
  image.src = url;
  image.dataset.knuthObjectUrl = url;
  return image;
}

export function clearSafeSvgImages(root: ParentNode): void {
  for (const image of root.querySelectorAll<HTMLImageElement>('img[data-knuth-object-url]')) {
    const url = image.dataset.knuthObjectUrl;
    if (url) URL.revokeObjectURL(url);
  }
  root.replaceChildren();
}

/** Rasterize the same inert image the cell shows. Fit the longer side
 *  to 1600 pixels, matching the engine's png.py. */
export async function figurePng(svg: string): Promise<Blob> {
  const image = createSafeSvgImage(svg);
  if (!image) throw new Error('Invalid SVG figure');
  try {
    await image.decode();
    const width = image.naturalWidth;
    const height = image.naturalHeight;
    if (!width || !height) throw new Error('Empty SVG figure');
    const scale = 1600 / Math.max(width, height);
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(width * scale));
    canvas.height = Math.max(1, Math.round(height * scale));
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Could not create PNG canvas');
    ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
    return await new Promise<Blob>((resolve, reject) =>
      canvas.toBlob((blob) => blob ? resolve(blob) : reject(new Error('Could not encode PNG')), 'image/png'),
    );
  } finally {
    URL.revokeObjectURL(image.src);
  }
}
