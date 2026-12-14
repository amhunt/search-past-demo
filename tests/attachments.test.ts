// Unit tests for shared/attachments.ts (preview format detection and the attachment-root guard).

import { describe, expect, test } from 'bun:test';
import { expandHome, isInsideRoots, messagesAttachmentRoots, previewFormatOf } from '../shared/attachments.ts';

describe('previewFormatOf', () => {
  test('file extension wins, case-insensitively', () => {
    expect(previewFormatOf('/x/IMG_0001.HEIC', null, null)).toBe('heic');
    expect(previewFormatOf('/x/photo.JPG', null, null)).toBe('jpeg');
    expect(previewFormatOf('/x/a.jpeg', 'image/png', null)).toBe('jpeg');
    expect(previewFormatOf('/x/live.heics', null, null)).toBe('heic');
    expect(previewFormatOf('/x/scan.tif', null, null)).toBe('tiff');
    expect(previewFormatOf('/x/anim.gif', null, null)).toBe('gif');
  });

  test('falls back to MIME type, then UTI', () => {
    expect(previewFormatOf('/x/noext', 'image/png', null)).toBe('png');
    expect(previewFormatOf(null, null, 'public.heic')).toBe('heic');
    expect(previewFormatOf('/x/weird.bin', 'IMAGE/JPEG', null)).toBe('jpeg');
  });

  test('non-images and SVG have no preview', () => {
    expect(previewFormatOf('/x/clip.mov', 'video/quicktime', 'com.apple.quicktime-movie')).toBeNull();
    expect(previewFormatOf('/x/drawing.svg', 'image/svg+xml', 'public.svg-image')).toBeNull();
    expect(previewFormatOf('/x/a.pluginPayloadAttachment', null, null)).toBeNull();
    expect(previewFormatOf(null, null, null)).toBeNull();
  });
});

describe('attachment roots', () => {
  const roots = messagesAttachmentRoots('/Users/someone');

  test('Messages attachment and sticker folders', () => {
    expect(roots).toEqual(['/Users/someone/Library/Messages/Attachments', '/Users/someone/Library/Messages/StickerCache']);
  });

  test('expandHome only expands a leading ~', () => {
    expect(expandHome('~/Library/Messages/Attachments/a/b.jpg', '/Users/someone')).toBe('/Users/someone/Library/Messages/Attachments/a/b.jpg');
    expect(expandHome('/var/folders/x.jpg', '/Users/someone')).toBe('/var/folders/x.jpg');
    expect(expandHome('a~/b', '/Users/someone')).toBe('a~/b');
  });

  test('isInsideRoots accepts files under a root and rejects everything else', () => {
    expect(isInsideRoots('/Users/someone/Library/Messages/Attachments/ab/12/x.heic', roots)).toBe(true);
    expect(isInsideRoots('/Users/someone/Library/Messages/StickerCache/s.png', roots)).toBe(true);
    expect(isInsideRoots('/Users/someone/Library/Messages/Attachments', roots)).toBe(false);
    expect(isInsideRoots('/Users/someone/Library/Messages/AttachmentsEvil/x.jpg', roots)).toBe(false);
    expect(isInsideRoots('/Users/someone/Library/Messages/Attachments/../chat.db', roots)).toBe(false);
    expect(isInsideRoots('/Users/someone/Library/Messages/chat.db', roots)).toBe(false);
    expect(isInsideRoots('/etc/passwd', roots)).toBe(false);
  });
});
