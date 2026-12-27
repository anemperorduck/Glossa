import type { AnchorRect } from '../../shared/types';

export interface PdfSnipResult {
  dataUrl: string;
  pageNumber: number;
  width: number;
  height: number;
}

/**
 * Crops a user-drawn rectangle (in viewportContainer coordinate space) directly from
 * the high-DPI PDF.js rendered <canvas> elements without any external dependencies.
 */
export function cropPdfRegionToDataUrl(
  viewportContainer: HTMLElement,
  rectInViewport: AnchorRect,
  maxDimension = 1280
): PdfSnipResult | null {
  const selW = Math.round(rectInViewport.width);
  const selH = Math.round(rectInViewport.height);
  if (selW < 12 || selH < 12) return null;

  const containerRect = viewportContainer.getBoundingClientRect();
  const selLeft = containerRect.left + rectInViewport.x;
  const selTop = containerRect.top + rectInViewport.y;
  const selRight = selLeft + rectInViewport.width;
  const selBottom = selTop + rectInViewport.height;

  const pageEls = Array.from(
    viewportContainer.querySelectorAll<HTMLElement>('.glossa-pdf-page')
  );

  // Collect all rendered canvases intersecting the drawn rectangle
  const hits: Array<{
    pageNumber: number;
    canvas: HTMLCanvasElement;
    canvasRect: DOMRect;
    interLeft: number;
    interTop: number;
    interRight: number;
    interBottom: number;
  }> = [];

  for (const pageEl of pageEls) {
    const canvas = pageEl.querySelector<HTMLCanvasElement>('canvas');
    if (!canvas || canvas.width === 0 || canvas.height === 0) continue;
    const cRect = canvas.getBoundingClientRect();
    const interLeft = Math.max(selLeft, cRect.left);
    const interTop = Math.max(selTop, cRect.top);
    const interRight = Math.min(selRight, cRect.right);
    const interBottom = Math.min(selBottom, cRect.bottom);
    if (interRight - interLeft > 2 && interBottom - interTop > 2) {
      const pageNum = Number.parseInt(pageEl.dataset.pageNumber || '1', 10) || 1;
      hits.push({
        pageNumber: pageNum,
        canvas,
        canvasRect: cRect,
        interLeft,
        interTop,
        interRight,
        interBottom
      });
    }
  }

  if (hits.length === 0) return null;

  // Use high-DPI source density (capped to maxDimension so payload stays fast & compact)
  const sampleDpr = Math.min(
    2,
    Math.max(1, hits[0].canvas.width / Math.max(1, hits[0].canvasRect.width))
  );
  const rawOutW = rectInViewport.width * sampleDpr;
  const rawOutH = rectInViewport.height * sampleDpr;
  const downscale = Math.min(1, maxDimension / Math.max(rawOutW, rawOutH));
  const outW = Math.max(1, Math.round(rawOutW * downscale));
  const outH = Math.max(1, Math.round(rawOutH * downscale));

  const outCanvas = document.createElement('canvas');
  outCanvas.width = outW;
  outCanvas.height = outH;
  const ctx = outCanvas.getContext('2d');
  if (!ctx) return null;

  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(0, 0, outW, outH);

  for (const hit of hits) {
    const scaleX = hit.canvas.width / Math.max(1, hit.canvasRect.width);
    const scaleY = hit.canvas.height / Math.max(1, hit.canvasRect.height);

    const sx = (hit.interLeft - hit.canvasRect.left) * scaleX;
    const sy = (hit.interTop - hit.canvasRect.top) * scaleY;
    const sw = (hit.interRight - hit.interLeft) * scaleX;
    const sh = (hit.interBottom - hit.interTop) * scaleY;

    const dx = ((hit.interLeft - selLeft) / rectInViewport.width) * outW;
    const dy = ((hit.interTop - selTop) / rectInViewport.height) * outH;
    const dw = ((hit.interRight - hit.interLeft) / rectInViewport.width) * outW;
    const dh = ((hit.interBottom - hit.interTop) / rectInViewport.height) * outH;

    ctx.drawImage(hit.canvas, sx, sy, sw, sh, dx, dy, dw, dh);
  }

  let dataUrl = '';
  try {
    dataUrl = outCanvas.toDataURL('image/webp', 0.88);
  } catch {
    dataUrl = '';
  }
  if (!dataUrl || !dataUrl.startsWith('data:image/webp')) {
    dataUrl = outCanvas.toDataURL('image/png');
  }

  return {
    dataUrl,
    pageNumber: hits[0].pageNumber,
    width: outW,
    height: outH
  };
}
