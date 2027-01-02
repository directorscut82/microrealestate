/**
 * @jest-environment jsdom
 */
import { act } from 'react-dom/test-utils';
import BillSourceDialog from '../components/buildings/BillSourceDialog';
import { billFileKind, picturesOfPhotosPdf } from '../utils/billFileKind';
import { PHOTOS_PDF, PICTURES } from './fixtures/photosPdf';
import { createRoot } from 'react-dom/client';
import { ExpenseBills } from '../components/buildings/BuildingExpensePanel';
import React from 'react';

// ALBUM-2, repair 1. The bot keeps a bill sent as several PHOTOS as one PDF of them, at the place
// `tg-<first message>/photos-<first message>.pdf` (services/api/src/jobs/telegramInboxScanner.ts;
// repair 3: the whole place, not the name alone, pinned by the api's albumFile.test.js with the
// same examples: a PDF of his own that he named so lives under its bill's id). Its figures were read off
// pictures, so the file browser calls it what a photo is called: the pill «OCR», the scan icon,
// «Άνοιγμα της σαρωμένης εικόνας», the window «Λογαριασμός · OCR». Repair 2: that window shows
// the PICTURES of the file, one under the other (a phone's browser draws no PDF in a frame),
// taken out of the file the api's writer made (fixtures/photosPdf.js: its real bytes); a file it
// does not recognise is shown as the PDF. An ordinary PDF keeps «PDF» and its frame. In Greek
// through the real el strings; invented keys and pictures only.

global.IS_REACT_ACT_ENVIRONMENT = true;
// jsdom has no object URLs: every one made and every one freed is counted
const made = [];
const freed = [];
URL.createObjectURL = () => {
  made.push(`blob:picture-${made.length + 1}`);
  return made[made.length - 1];
};
URL.revokeObjectURL = (url) => freed.push(url);
// the bytes behind the file's object URL, as the browser's fetch gives them
let mockBytes = Buffer.from(PHOTOS_PDF, 'base64');
global.fetch = async () => ({
  arrayBuffer: async () =>
    mockBytes.buffer.slice(
      mockBytes.byteOffset,
      mockBytes.byteOffset + mockBytes.length
    )
});
const B64 = (bytes) => Buffer.from(bytes).toString('base64');

// one `t` for every render, as the real hook gives (the window fetches again when `t` changes)
jest.mock('next-translate/useTranslation', () => {
  // eslint-disable-next-line global-require
  const strings = require('../../locales/el/common.json');
  const translation = {
    lang: 'el',
    t: (key) => String(strings[key] || key || '')
  };
  return { __esModule: true, default: () => translation };
});
let mockServed = { url: 'blob:invented', mimeType: 'application/pdf' };
jest.mock('../utils/fetch', () => ({
  apiFetcher: () => ({}),
  setOrganizationId: () => {},
  fetchDocumentObjectUrl: () => Promise.resolve(mockServed)
}));
jest.mock('../hooks/useFormatNumber', () => ({
  __esModule: true,
  default: () => (value) => `${value}`
}));
// the window's own choices, without the dialog / drawer around them
jest.mock('../components/ResponsiveDialog', () => ({
  __esModule: true,
  default: ({ open, renderHeader, renderContent }) =>
    open ? (
      <div>
        <header data-cy="header">{renderHeader()}</header>
        {renderContent()}
      </div>
    ) : null
}));

// eslint-disable-next-line global-require
const EL = require('../../locales/el/common.json');
const t = (key) => String(EL[key] || key || '');
const PREFIX = 'ΔΟΚΙΜΗ-64b000000000000000000001/bills';
// the same literal examples as the api's albumFile.test.js
const PHOTOS = `${PREFIX}/tg-301/photos-301.pdf`;
const PHOTO = `${PREFIX}/tg-301/photo-301.jpg`;
const ISSUERS = `${PREFIX}/64b0000000000000000000aa/bill-123456789.pdf`;
// a PDF of his own that he named as the bot names its file, uploaded («Εισαγωγή λογαριασμού»,
// attach-source): under its bill's id
const UPLOADED = `${PREFIX}/64b0000000000000000000ab/photos-1500002.pdf`;

describe('billFileKind: what a bill\u2019s stored file is, from its key', () => {
  it.each([
    [PHOTOS, 'photos'],
    [`${PREFIX}/tg-9/photos-9.pdf`, 'photos'],
    ['tg-7/photos-7.pdf', 'photos'],
    [PHOTO, 'image'],
    [ISSUERS, 'pdf'],
    // repair 3: only the bot's own place is photos, the same digits in its folder and its name
    [UPLOADED, 'pdf'],
    ['tg-7/photos-8.pdf', 'pdf'],
    ['photos-301.pdf', 'pdf'],
    [`${PREFIX}/xtg-301/photos-301.pdf`, 'pdf'],
    [`${PREFIX}/tg-301/photos-301.pdf/bill.pdf`, 'pdf'],
    [`${PREFIX}/tg-301/my-photos-301.pdf`, 'pdf'],
    [`${PREFIX}/tg-301/photos-.pdf`, 'pdf'],
    [`${PREFIX}/tg-301/photos-30a1.pdf`, 'pdf'],
    [`${PREFIX}/tg-301/photos-301.PDF`, 'pdf'],
    [`${PREFIX}/tg-301/document-photos-301.pdf`, 'pdf'],
    [`${PREFIX}/tg-301/photos-301.pdf.jpg`, 'image'],
    ['bill.PDF', 'pdf'],
    ['', 'image'],
    [null, 'image'],
    [undefined, 'image']
  ])('%s → %s', (key, kind) => {
    expect(billFileKind(key)).toBe(kind);
  });
});

describe('picturesOfPhotosPdf: the pictures of a file the api\u2019s writer made, in page order', () => {
  const pdf = () => Buffer.from(PHOTOS_PDF, 'base64');
  it('the three pictures of the fixture, each its own bytes, in the order of the pages', () => {
    expect(picturesOfPhotosPdf(pdf()).map(B64)).toEqual(PICTURES);
    expect(picturesOfPhotosPdf(new Uint8Array(pdf()).buffer).map(B64)).toEqual(
      PICTURES
    );
  });
  it('[] for what it does not recognise exactly', () => {
    const text = pdf().toString('latin1');
    const changed = (from, to) => Buffer.from(text.replace(from, to), 'latin1');
    expect(picturesOfPhotosPdf(Buffer.from('not a pdf'))).toEqual([]);
    expect(picturesOfPhotosPdf(Buffer.alloc(0))).toEqual([]);
    expect(picturesOfPhotosPdf(pdf().subarray(0, pdf().length - 700))).toEqual(
      []
    );
    // a picture that is no JPEG, a length that does not end at `endstream`, a count that does not add up
    expect(
      picturesOfPhotosPdf(changed('stream\n\xff\xd8', 'stream\n\x00\xd8'))
    ).toEqual([]);
    const length = /\/DCTDecode \/Length (\d+)/.exec(text)[1];
    expect(
      picturesOfPhotosPdf(
        changed(`/Length ${length} >>`, `/Length ${Number(length) - 1} >>`)
      )
    ).toEqual([]);
    expect(picturesOfPhotosPdf(changed('/Count 3 ', '/Count 4 '))).toEqual([]);
    // another writer's PDF (no such image objects)
    expect(
      picturesOfPhotosPdf(
        Buffer.from('%PDF-1.7\n1 0 obj << /Type /Catalog >> endobj\n%%EOF')
      )
    ).toEqual([]);
    expect(picturesOfPhotosPdf(null)).toEqual([]);
  });
});

let container;
let root;
beforeEach(() => {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
});
const bill = (id, pdfUrl) => ({
  _id: id,
  totalAmount: 41.2,
  status: 'pending',
  pdfUrl
});

describe('the pill of a bill\u2019s file (BillPills)', () => {
  it('«OCR», the scan icon and the photo\u2019s title for photos and a photo; «PDF» only for an ordinary PDF', () => {
    act(() =>
      root.render(
        <ExpenseBills
          bills={[
            bill('b1', PHOTOS),
            bill('b2', PHOTO),
            bill('b3', ISSUERS),
            bill('b4', UPLOADED)
          ]}
          onOpen={() => {}}
          t={t}
        />
      )
    );
    const pills = [...container.querySelectorAll('[data-cy=billSourcePill]')];
    expect(pills.map((p) => [p.textContent, p.getAttribute('title')])).toEqual([
      ['OCR', 'Άνοιγμα της σαρωμένης εικόνας'],
      ['OCR', 'Άνοιγμα της σαρωμένης εικόνας'],
      ['PDF', 'Άνοιγμα του λογαριασμού'],
      // his own PDF named as the bot names its file: his own PDF
      ['PDF', 'Άνοιγμα του λογαριασμού']
    ]);
    // the same icon as a photo's
    const icon = (p) => p.querySelector('svg').innerHTML;
    expect(icon(pills[0])).toBe(icon(pills[1]));
    expect(icon(pills[0])).not.toBe(icon(pills[2]));
  });
});

describe('the window of a bill\u2019s file (BillSourceDialog)', () => {
  const open = async (
    pdfUrl,
    served,
    bytes = Buffer.from(PHOTOS_PDF, 'base64')
  ) => {
    mockServed = served;
    mockBytes = bytes;
    made.length = 0;
    freed.length = 0;
    await act(async () => {
      root.render(
        <BillSourceDialog open setOpen={() => {}} bill={bill('b1', pdfUrl)} />
      );
    });
    await act(async () => {});
    const pages = container.querySelector('[data-cy=billPhotoPages]');
    return {
      title: container.querySelector('[data-cy=header]').textContent,
      frame: container.querySelectorAll('[data-cy=billPdfFrame]').length,
      img: container.querySelectorAll('img').length,
      pictures: pages
        ? [...pages.querySelectorAll('img')].map((i) => i.getAttribute('src'))
        : null
    };
  };
  const link = () =>
    container.querySelector('[data-cy=billOpenInTab]')?.getAttribute('href');

  it('photos: its pictures one under the other, as a photo is drawn, called «OCR»; the link still opens the PDF', async () => {
    const got = await open(PHOTOS, {
      url: 'blob:a',
      mimeType: 'application/pdf'
    });
    expect(got).toEqual({
      title: 'Λογαριασμός · OCR',
      frame: 0,
      img: 3,
      pictures: ['blob:picture-1', 'blob:picture-2', 'blob:picture-3']
    });
    const imgs = [
      ...container.querySelectorAll('[data-cy=billPhotoPages] img')
    ];
    // the element, the words and the classes of a single photo's
    expect(imgs.map((i) => [i.getAttribute('alt'), i.className])).toEqual(
      Array(3).fill([
        'Λογαριασμός',
        'w-full max-h-[70vh] object-contain rounded-md border border-stone-line bg-white'
      ])
    );
    expect(
      container.querySelector('[data-cy=billPhotoPages]').className
    ).toContain('overflow-y-auto');
    expect(link()).toBe('blob:a');
  });

  it('photos served without a type: its pictures still (the name says what it is)', async () => {
    expect(await open(PHOTOS, { url: 'blob:b', mimeType: '' })).toMatchObject({
      title: 'Λογαριασμός · OCR',
      frame: 0,
      img: 3
    });
  });

  it('photos whose file is not recognised: the PDF frame of repair 1, nothing lost', async () => {
    expect(
      await open(
        PHOTOS,
        { url: 'blob:c', mimeType: 'application/pdf' },
        Buffer.from('%PDF-1.7 other')
      )
    ).toEqual({
      title: 'Λογαριασμός · OCR',
      frame: 1,
      img: 0,
      pictures: null
    });
    expect(link()).toBe('blob:c');
  });

  it('the pictures\u2019 object URLs are freed when the window closes', async () => {
    await open(PHOTOS, { url: 'blob:d', mimeType: 'application/pdf' });
    await act(async () =>
      root.render(
        <BillSourceDialog
          open={false}
          setOpen={() => {}}
          bill={bill('b1', PHOTOS)}
        />
      )
    );
    expect(freed.sort()).toEqual([
      'blob:d',
      'blob:picture-1',
      'blob:picture-2',
      'blob:picture-3'
    ]);
  });

  it('closed while its pictures are taken out: none is made, the file\u2019s URL is freed', async () => {
    let release;
    const held = new Promise((r) => (release = r));
    const real = global.fetch;
    global.fetch = async (url) => {
      await held;
      return real(url);
    };
    try {
      made.length = 0;
      freed.length = 0;
      mockServed = { url: 'blob:g', mimeType: 'application/pdf' };
      mockBytes = Buffer.from(PHOTOS_PDF, 'base64');
      await act(async () =>
        root.render(
          <BillSourceDialog open setOpen={() => {}} bill={bill('b1', PHOTOS)} />
        )
      );
      await act(async () =>
        root.render(
          <BillSourceDialog
            open={false}
            setOpen={() => {}}
            bill={bill('b1', PHOTOS)}
          />
        )
      );
      await act(async () => {
        release();
        await held;
      });
      await act(async () => {});
      expect([made, freed]).toEqual([[], ['blob:g']]);
    } finally {
      global.fetch = real;
    }
  });

  it('as before: an ordinary PDF «PDF» in the viewer; a photo «OCR» as a picture', async () => {
    expect(
      await open(ISSUERS, { url: 'blob:e', mimeType: 'application/pdf' })
    ).toEqual({
      title: 'Λογαριασμός · PDF',
      frame: 1,
      img: 0,
      pictures: null
    });
    expect(
      await open(PHOTO, { url: 'blob:f', mimeType: 'image/jpeg' })
    ).toEqual({
      title: 'Λογαριασμός · OCR',
      frame: 0,
      img: 1,
      pictures: null
    });
    // no picture was taken out of either
    expect(made).toEqual([]);
    // repair 3: his own PDF named photos-<digits>.pdf, even holding pictures: «PDF», its frame
    expect(
      await open(UPLOADED, { url: 'blob:h', mimeType: 'application/pdf' })
    ).toEqual({ title: 'Λογαριασμός · PDF', frame: 1, img: 0, pictures: null });
    expect(made).toEqual([]);
  });
});
