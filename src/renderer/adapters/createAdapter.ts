import type { BookFormat, ReaderAdapter } from '../../shared/types';
import { FoliateReaderAdapter } from './foliateAdapter';
import { PdfReaderAdapter } from './pdfAdapter';
import { TxtReaderAdapter } from './txtAdapter';

export function createReaderAdapter(format: BookFormat): ReaderAdapter {
  switch (format) {
    case 'txt':
      return new TxtReaderAdapter((bookId) => window.glossa.readBookTextDecoded(bookId));
    case 'pdf':
      return new PdfReaderAdapter();
    case 'epub':
    case 'mobi':
    case 'azw3':
      return new FoliateReaderAdapter(format);
  }
}
