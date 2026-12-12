import { describe, expect, it } from 'vitest';
import { buildStructureRepairPrompt, inspectArticleStructure } from './article-structure-checklist';

const validArticle = [
  '<h1>دليل آمن</h1>',
  '<p>مقدمة أولى واضحة.</p><p>مقدمة ثانية تشرح السياق.</p><p>مقدمة ثالثة تعرض الفائدة والمحاور.</p>',
  '<h2>طريقة الاستخدام</h2><p>يمهد هذا القسم للعملية ويوضح متى تكون مفيدة.</p><ol class="steps"><li>ابدأ بفتح الإعداد.</li><li>اختر القيمة المناسبة.</li><li>احفظ التغيير.</li></ol><p>توضح النتيجة كيف يمكن الانتقال إلى الإعداد التالي.</p>',
  '<h2>تفاصيل إضافية</h2><p>شرح القسم الأول مع مرجع <a class="extL" href="https://example.org/docs">التوثيق الرسمي</a> و<a class="extL alt" href="https://example.org/guide">دليل آخر</a>.</p><table><tbody><tr><td>خيار</td><td>فائدة</td></tr><tr><td>أ</td><td>ب</td></tr></tbody></table><details class="ac"><summary>معلومة إضافية</summary><p>تفصيل داخل الأكورديون.</p></details><p>تساعد هذه المعلومة على فهم الخيار التالي.</p>',
  '<h2>الأسئلة الشائعة</h2><p>تتناول هذه الأسئلة نقاطاً عملية مرتبطة بموضوع الدليل.</p><div class="showH" itemscope itemtype="https://schema.org/FAQPage">',
  ...Array.from({ length: 4 }, (_, index) => `<details class="ac" itemscope itemprop="mainEntity" itemtype="https://schema.org/Question"><summary itemprop="name">سؤال ${index + 1}</summary><div itemprop="acceptedAnswer" itemscope itemtype="https://schema.org/Answer"><p itemprop="text">إجابة مفيدة.</p></div></details>`),
  '</div><p>تربط هذه الإجابات الأسئلة بالتفاصيل الواردة في الأقسام السابقة.</p><h2>الخاتمة</h2><p>تلخص الفقرة الأولى الفكرة الأساسية.</p><p>وتقترح الفقرة الثانية خطوة عملية مناسبة.</p>',
  '<!--[ Post Reference paragraph ]--><p class="pRef">المصدر: ModWeeb<br>تم إعداد وتنسيق المقال عبر ModWeeb AI</p>',
].join('');

describe('article structure checklist', () => {
  it('recognizes the required introduction, coherent sections, framed FAQ and conclusion', () => {
    const report = inspectArticleStructure(validArticle);
    expect(report.hasIssues).toBe(false);
    expect(report.passed).toBe(11);
    expect(report.checks.find((check) => check.id === 'faq')).toMatchObject({ state: 'pass' });
    expect(report.checks.find((check) => check.id === 'section-shape')).toMatchObject({ state: 'pass' });
    expect(report.checks.find((check) => check.id === 'source')).toMatchObject({ state: 'pass' });
    expect(report.checks.some((check) => check.id === 'accordions')).toBe(false);
  });

  it('detects a missing FAQ outro even when the FAQ contains several answer paragraphs', () => {
    const faq = '<h2>الأسئلة الشائعة</h2><p>تمهيد للأسئلة.</p><div itemscope itemtype="https://schema.org/FAQPage">'
      + Array.from({ length: 4 }, (_, index) => `<details itemtype="https://schema.org/Question"><summary>سؤال ${index}</summary><p>إجابة داخل السؤال.</p></details>`).join('')
      + '</div><h2>الخاتمة</h2><p>خاتمة أولى.</p><p>خاتمة ثانية.</p>';
    const report = inspectArticleStructure(`<h1>عنوان</h1><p>مقدمة أولى.</p><p>مقدمة ثانية.</p><p>مقدمة ثالثة.</p><h2>قسم</h2><p>شرح أول.</p><p>شرح ثانٍ.</p>${faq}`);
    expect(report.checks.find((check) => check.id === 'faq')?.state).toBe('warning');
    expect(report.checks.find((check) => check.id === 'faq')?.detail).toContain('الفقرة الختامية مفقودة');
  });

  it('flags consecutive standalone elements when the later element has no local lead paragraph', () => {
    const html = '<h1>عنوان</h1><p>مقدمة أولى.</p><p>مقدمة ثانية.</p><p>مقدمة ثالثة.</p>'
      + '<h2>قائمة التفاصيل</h2><p>شرح أول.</p><p>شرح ثانٍ.</p>'
      + '<ul><li>عنصر أول</li><li>عنصر ثانٍ</li></ul><ul><li>عنصر ثالث</li><li>عنصر رابع</li></ul><p>فقرة ختامية.</p>';
    const report = inspectArticleStructure(html);
    expect(report.checks.find((check) => check.id === 'section-shape')?.state).toBe('warning');
    expect(report.checks.find((check) => check.id === 'section-shape')?.detail).toContain('قائمة التفاصيل');
  });

  it('flags incomplete mandatory structure and procedural steps without requiring decorative blocks', () => {
    const report = inspectArticleStructure('<h1>عنوان</h1><p>مقدمة واحدة.</p><h2>طريقة البدء</h2><p>شرح.</p><h2>الأسئلة الشائعة</h2><p>تمهيد.</p><details itemtype="https://schema.org/Question"><summary>سؤال</summary></details>');
    expect(report.hasIssues).toBe(true);
    expect(report.checks.find((check) => check.id === 'intro')?.state).toBe('warning');
    expect(report.checks.find((check) => check.id === 'faq')?.state).toBe('warning');
    expect(report.checks.find((check) => check.id === 'steps')?.state).toBe('warning');
    expect(report.checks.find((check) => check.id === 'conclusion')?.state).toBe('warning');
    expect(report.checks.find((check) => check.id === 'source')?.state).toBe('warning');
    expect(report.checks.some((check) => /أكورديون/.test(check.label))).toBe(false);
  });

  it('accepts FAQs without a schema wrapper when intro and outro are outside the questions', () => {
    const html = '<h2>FAQ</h2><p>مقدمة.</p>'
      + Array.from({ length: 4 }, (_, index) => `<details itemtype="https://schema.org/Question"><summary>سؤال ${index}</summary><p>إجابة.</p></details>`).join('')
      + '<p>فقرة ختامية.</p>';
    const report = inspectArticleStructure(`<h1>عنوان</h1><p>أ.</p><p>ب.</p><p>ج.</p><h2>قسم</h2><p>شرح أول.</p><p>شرح ثانٍ.</p>${html}<h2>الخاتمة</h2><p>خاتمة أولى.</p><p>خاتمة ثانية.</p>`);
    expect(report.checks.find((check) => check.id === 'faq')).toMatchObject({ state: 'pass' });
  });

  it('builds a targeted, non-destructive AI repair request only for missing checks', () => {
    const report = inspectArticleStructure('<h1>عنوان</h1><h2>قسم</h2><p>نص</p>');
    const prompt = buildStructureRepairPrompt(report);
    expect(prompt).toContain('FAQ');
    expect(prompt).toContain('أقل رقع موضعية');
    expect(prompt).toContain('لا تختلق');
    expect(prompt).not.toContain('أضف أكورديون');
    expect(buildStructureRepairPrompt({ ...report, checks: report.checks.map((check) => ({ ...check, state: 'pass' })) })).toContain('لا تنشئ رقعاً');
  });

  it('passes generated sections whose closing paragraph precedes the mandatory quote and accordion', () => {
    const section = (title: string, withSteps: boolean) => `<h2>${title}</h2><p>تمهيد يشرح ما سيعرضه القسم في هذا المقال.</p><p class="pIndent">شرح مفصل للفكرة الأساسية مع سياق كافٍ.</p>${withSteps ? "<ol class='steps'><li>خطوة</li><li>خطوة</li><li>خطوة</li></ol>" : ''}<blockquote class="s2"><p>خلاصة القسم.</p></blockquote><p>فقرة ختامية تربط القسم بما يليه.</p><details class="ac"><summary>تفصيل</summary><p>محتوى مكمّل.</p></details>`;
    const html = '<h1>عنوان</h1><p class="dropCap">مقدمة أولى.</p><p>مقدمة ثانية.</p><p>مقدمة ثالثة.</p><p>مقدمة رابعة.</p><blockquote class="s1"><p>اقتباس.</p></blockquote>'
      + section('كيف تبدأ', true) + section('شرح الأدوات', false)
      + '<h2>الأسئلة الشائعة</h2><p>مقدمة.</p>'
      + Array.from({ length: 5 }, (_, index) => `<details itemtype="https://schema.org/Question"><summary>سؤال ${index}</summary><p>إجابة.</p></details>`).join('')
      + '<p>فقرة ربط.</p><h2>الخاتمة</h2><p>خاتمة أولى.</p><p>خاتمة ثانية.</p><p class="pRef">المصدر: ModWeeb</p>';
    const report = inspectArticleStructure(html);
    const state = (id: string) => report.checks.find((check) => check.id === id)?.state;
    expect(state('intro')).toBe('pass');
    expect(state('section-shape')).toBe('pass');
    expect(state('steps')).toBe('pass');
    expect(state('conclusion')).toBe('pass');
  });
});
