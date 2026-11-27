// Reading uploaded photos/PDFs and loading the bundled PDF libraries only when they're needed.
const loaded = {};
function loadScript(src) {
  if (!loaded[src]) {
    loaded[src] = new Promise((resolve, reject) => {
      const s = document.createElement('script');
      s.src = src; s.onload = resolve; s.onerror = () => reject(new Error('Could not load ' + src));
      document.head.appendChild(s);
    });
  }
  return loaded[src];
}

const MAX_PX = 2600;

/** Downscale an image source to at most MAX_PX on its long side; returns a JPEG data URL. */
function toDataURL(source, w, h) {
  const k = Math.min(1, MAX_PX / Math.max(w, h));
  const c = document.createElement('canvas');
  c.width = Math.round(w * k); c.height = Math.round(h * k);
  const x = c.getContext('2d');
  x.fillStyle = '#fff'; x.fillRect(0, 0, c.width, c.height);
  x.drawImage(source, 0, 0, c.width, c.height);
  return { src: c.toDataURL('image/jpeg', 0.86), width: c.width, height: c.height };
}

export function readImageFile(file) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => { const out = toDataURL(img, img.naturalWidth, img.naturalHeight); URL.revokeObjectURL(url); resolve(out); };
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('That file could not be read as an image.')); };
    img.src = url;
  });
}

/** Open a PDF. Returns { pages, render(pageNumber) -> {src,width,height} }. */
export async function openPdf(file) {
  await loadScript('vendor/pdf.min.js');
  const lib = window.pdfjsLib;
  lib.GlobalWorkerOptions.workerSrc = 'vendor/pdf.worker.min.js';
  const pdf = await lib.getDocument({ data: await file.arrayBuffer() }).promise;
  return {
    pages: pdf.numPages,
    async render(n) {
      const page = await pdf.getPage(n);
      const base = page.getViewport({ scale: 1 });
      const scale = Math.min(4, MAX_PX / Math.max(base.width, base.height));
      const vp = page.getViewport({ scale });
      const c = document.createElement('canvas');
      c.width = Math.round(vp.width); c.height = Math.round(vp.height);
      const x = c.getContext('2d');
      x.fillStyle = '#fff'; x.fillRect(0, 0, c.width, c.height);
      await page.render({ canvasContext: x, viewport: vp }).promise;
      return toDataURL(c, c.width, c.height);
    },
  };
}

export async function jsPDF() {
  await loadScript('vendor/jspdf.umd.min.js');
  return window.jspdf.jsPDF;
}

export function download(filename, blobOrUrl) {
  const a = document.createElement('a');
  const url = typeof blobOrUrl === 'string' ? blobOrUrl : URL.createObjectURL(blobOrUrl);
  a.href = url; a.download = filename;
  document.body.appendChild(a); a.click(); a.remove();
  if (typeof blobOrUrl !== 'string') setTimeout(() => URL.revokeObjectURL(url), 4000);
}

export const safeName = s => (s || 'plan').replace(/[\\/:*?"<>|]+/g, '').trim().slice(0, 60) || 'plan';
