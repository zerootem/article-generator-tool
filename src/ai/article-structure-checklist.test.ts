import { describe, expect, it } from 'vitest';
import { buildStructureRepairPrompt, inspectArticleStructure } from './article-structure-checklist';

const validArticle = [
  '<h1>دليل آمن</h1>',
  '<p>مقدمة أولى واضحة.</p><p>مقدمة ثانية تشرح الفائدة.</p>',
  '<h2>طريقة الاستخدام</h2><p>شرح القسم.</p><ol class="steps"><li>ابدأ بفتح الإعداد.</li><li>اختر القيمة المناسبة.</li><li>احفظ التغيير.</li></ol><blockquote>اقتباس ذو صلة.</blockquote><p class="note">نصيحة مفيدة.</p><details class="ac"><summary>معلومة إضافية</summary><p>تفصيل.</p></details>',
  '<h2>الأسئلة الشائعة</h2><div itemscope itemtype="https://schema.org/FAQPage">',
  ...Array.from({ length: 4 }, (_, index) => `<details class="ac" itemscope itemprop="mainEntity" itemtype="https://schema.org/Question"><summary itemprop="name">سؤال ${index + 1}</summary><div itemprop="acceptedAnswer" itemscope itemtype="https://schema.org/Answer"><p itemprop="text">إجابة مفيدة.</p></div></details>`),
  '</div><h2>الخاتمة</h2><p>خلاصة المقال.</p>',
  '<!--[ Post Reference paragraph ]--><p class="pRef">المصدر: ModWeeb<br>تم إعداد وتنسيق المقال عبر ModWeeb AI</p>',
].join('');

describe('article structure checklist', () => {
  it('recognizes a well-formed article with FAQ schema and an accordion in its content section', () => {
    const report = inspectArticleStructure(validArticle);
    expect(report.hasIssues).toBe(false);
    expect(report.passed).toBe(9);
    expect(report.checks.find((check) => check.id === 'faq')).toMatchObject({ state: 'pass' });
    expect(report.checks.find((check) => check.id === 'accordions')).toMatchObject({ state: 'pass' });
    expect(report.checks.find((check) => check.id === 'source')).toMatchObject({ state: 'pass' });
  });

  it('flags missing required sections, short FAQ, missing accordions and missing pRef', () => {
    const report = inspectArticleStructure('<h1>عنوان</h1><p>مقدمة واحدة.</p><h2>طريقة البدء</h2><p>شرح.</p><h2>الأسئلة الشائعة</h2><details class="ac" itemscope itemtype="https://schema.org/Question"><summary>سؤال</summary></details>');
    expect(report.hasIssues).toBe(true);
    expect(report.checks.find((check) => check.id === 'intro')?.state).toBe('warning');
    expect(report.checks.find((check) => check.id === 'faq')?.state).toBe('warning');
    expect(report.checks.find((check) => check.id === 'accordions')?.state).toBe('warning');
    expect(report.checks.find((check) => check.id === 'steps')?.state).toBe('warning');
    expect(report.checks.find((check) => check.id === 'conclusion')?.state).toBe('warning');
    expect(report.checks.find((check) => check.id === 'source')?.state).toBe('warning');
  });

  it('does not count FAQ question details as section accordions and excludes FAQ/conclusion from accordion requirements', () => {
    const html = '<h1>عنوان</h1><p>مقدمة.</p><p>مقدمة أخرى.</p><h2>قسم معلومات</h2><details class="ac"><summary>تفصيل</summary></details><h2>الأسئلة الشائعة</h2><details class="ac" itemtype="https://schema.org/Question"><summary>سؤال</summary></details><h2>الخاتمة</h2><p>النهاية.</p>';
    const report = inspectArticleStructure(html);
    expect(report.checks.find((check) => check.id === 'accordions')?.state).toBe('pass');
  });

  it('builds a targeted, non-destructive AI repair request from failed checks only', () => {
    const report = inspectArticleStructure('<h1>عنوان</h1><h2>قسم</h2><p>نص</p>');
    const prompt = buildStructureRepairPrompt(report);
    expect(prompt).toContain('FAQ');
    expect(prompt).toContain('أكورديون');
    expect(prompt).toContain('أقل رقع موضعية');
    expect(prompt).toContain('لا تخترع');
  });
});
