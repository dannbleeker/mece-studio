/**
 * Export the rendered canvas image as a single-page PDF.
 *
 * `jspdf` is imported lazily so it stays off the eager bundle. The page embeds
 * the same raster PNG the other image exporters use — no live markup. Mirrors
 * TP Studio's `services/exporters/pdf.ts`.
 */

import type { ExportHeader, RenderedImage } from './image';

const HEADER_H = 64; // px band above the image when a one-line title header is given
const TITLE_PT = 16;

/** Build a single-page PDF of `image`, optionally with a title band, and save it. */
export async function saveTreePdf(
  image: RenderedImage,
  fileName: string,
  header?: ExportHeader
): Promise<void> {
  const { jsPDF } = await import('jspdf');
  const maxWidth = image.width - 40;
  // A long key question wraps, so the band grows with it. Measured before the
  // real page exists, because the page's height depends on the answer.
  const probe = new jsPDF({ unit: 'px' });
  probe.setFontSize(TITLE_PT);
  const title: string[] = header ? probe.splitTextToSize(header.title, maxWidth) : [];
  const extra =
    (Math.max(1, title.length) - 1) * (probe.getLineHeight() / probe.internal.scaleFactor);
  const bandH = header ? HEADER_H + extra : 0;
  const pageH = image.height + bandH;
  const pdf = new jsPDF({
    orientation: image.width >= pageH ? 'landscape' : 'portrait',
    unit: 'px',
    format: [image.width, pageH],
  });
  if (header) {
    pdf.setFillColor(63, 111, 176); // #3f6fb0 accent
    pdf.rect(0, 0, image.width, 5, 'F'); // accent bar
    pdf.setTextColor(31, 41, 55); // #1f2937
    pdf.setFontSize(TITLE_PT);
    pdf.text(title, 20, 34);
    if (header.subtitle) {
      pdf.setTextColor(107, 114, 128); // #6b7280
      pdf.setFontSize(10);
      pdf.text(header.subtitle, 20, 52 + extra, { maxWidth });
    }
  }
  pdf.addImage(image.dataUrl, 'PNG', 0, bandH, image.width, image.height, undefined, 'FAST');
  pdf.save(fileName);
}
