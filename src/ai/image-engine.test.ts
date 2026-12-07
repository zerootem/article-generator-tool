import { describe, expect, it } from 'vitest';
import { isImageSource, pollinationsImageUrl, ratioSize } from './image-engine';

describe('image engine', () => {
  it('builds landscape dimensions from the selected ratio', () => {
    expect(ratioSize('16:9')).toEqual({ width: 1024, height: 576 });
    expect(ratioSize('1:1')).toEqual({ width: 1024, height: 1024 });
    expect(ratioSize('bad')).toEqual({ width: 1024, height: 576 });
  });

  it('encodes prompts into a free engine URL without a key', () => {
    const url = pollinationsImageUrl('صورة قطة <test>', '16:9');
    expect(url.startsWith('https://image.pollinations.ai/prompt/')).toBe(true);
    expect(url).toContain('width=1024');
    expect(url).toContain('nologo=true');
    expect(url).not.toContain('<test>');
  });

  it('accepts only displayable image sources', () => {
    expect(isImageSource('https://image.pollinations.ai/prompt/a')).toBe(true);
    expect(isImageSource('data:image/png;base64,iVBORw0KGgo=')).toBe(true);
    expect(isImageSource('/home/ubuntu/modweeb-tools-ui.png')).toBe(false);
    expect(isImageSource('ftp://example.com/a.png')).toBe(false);
  });
});
