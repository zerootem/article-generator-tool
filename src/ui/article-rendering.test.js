import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { normalizeArticleSections } from '../ai/article-section-policy';

const source = readFileSync(new URL('../../public/assets/js/legacy/10-app-core.js', import.meta.url), 'utf8');

function createRenderer() {
  const start = source.indexOf('function modweebRenderPreviewItem(b){');
  const end = source.indexOf('\n/* ============================================================\n   9. Render Blocks', start);
  if (start < 0 || end < 0) throw new Error('Could not locate the legacy preview renderer');
  const context = {
    modweebNormalizeMoreTag: value => String(value || ''),
    modweebSanitizeInlineHtml: value => String(value || ''),
    modweebEscapeAttr: value => String(value || '').replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;'),
    modweebEscapeHtml: value => String(value || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;'),
  };
  runInNewContext(source.slice(start, end) + '\nglobalThis.render = modweebRenderPreviewItem;', context);
  return context.render;
}

describe('nested article preview and HTML output', () => {
  it('renders real children inside accordion, accordion groups, and FAQ answers', () => {
    const official = 'https://example.org/guide';
    const output = normalizeArticleSections({ sections: [
      { type: 'accordion', accordionType: 'ac', summary: 'تفصيل إضافي', children: [
        { type: 'heading', headingLevel: 'h3', content: 'عنوان فرعي' },
        { type: 'paragraph', content: `شرح <a class="extL" href="${official}">الرابط الرسمي</a> مع <mark>تمييز</mark>.` },
        { type: 'steps', steps: ['الخطوة الأولى', 'الخطوة الثانية', 'الخطوة الثالثة'] },
      ] },
      { type: 'accordionGroup', accordionType: 'group', children: [
        { type: 'paragraph', content: 'تمهيد داخل المجموعة.' },
      ], accordions: [{ summary: 'قسم فرعي', content: 'نص احتياطي', children: [
        { type: 'paragraph', content: 'فقرة داخل القسم الفرعي.' },
      ] }] },
      { type: 'faq', faqItems: Array.from({ length: 4 }, (_, index) => ({
        question: `سؤال ${index + 1}`,
        answer: 'إجابة نصية احتياطية.',
        answerChildren: [
          { type: 'paragraph', content: `جواب متداخل ${index + 1}.` },
          { type: 'list', listItems: ['تفصيل أول', 'تفصيل ثانٍ'] },
        ],
      })) },
    ] }, { topic: `رابط الدليل ${official}`, hasH3: true, hasInstructions: true, hasLists: true, hasAccordionVariants: true });
    const render = createRenderer();
    const sections = output.sections;
    const accordion = render(sections.find(section => section.type === 'accordion'));
    const group = render(sections.find(section => section.type === 'accordionGroup'));
    const faq = render(sections.find(section => section.type === 'faq'));

    expect(accordion).toContain('<details class="ac"><summary>تفصيل إضافي</summary><div>');
    expect(accordion).toContain('<h3>عنوان فرعي</h3>');
    expect(accordion).toContain(`<a class="extL" href="${official}" target="_blank" rel="nofollow noreferrer noopener">الرابط الرسمي</a>`);
    expect(accordion).toContain('<mark>تمييز</mark>');
    expect(accordion).toContain('<ol class="steps">');
    expect(group).toContain('تمهيد داخل المجموعة.');
    expect(group).toContain('<summary>قسم فرعي</summary><div><p>فقرة داخل القسم الفرعي.</p></div>');
    expect(faq).toContain('<div itemprop="text"><p>جواب متداخل <code>1</code>.</p>');
    expect(faq).toContain('<ul>');
    expect(faq).not.toContain('<p itemprop="text">إجابة نصية احتياطية.');
  });

  it('keeps nested blur content readable in a collapsible template block', () => {
    const output = normalizeArticleSections({ sections: [{
      type: 'spoiler', accordionType: 'blur', summary: 'معلومة إضافية', spoilerBlurText: 'النص المكشوف',
      children: [{ type: 'paragraph', content: 'محتوى متداخل.' }],
    }] }, { hasBlur: true });
    const html = createRenderer()(output.sections[0]);
    expect(html).toContain('<details class="sp">');
    expect(html).toContain('<summary data-show="Show all" data-hide="Hide all">معلومة إضافية</summary>');
    expect(html).toContain('<p>محتوى متداخل.</p>');
  });
});
