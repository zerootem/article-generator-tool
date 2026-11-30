export type ArticleCheckState = 'pass' | 'warning' | 'missing';

export interface ArticleStructureCheck {
  id: string;
  label: string;
  state: ArticleCheckState;
  detail: string;
  repairInstruction: string;
}

export interface ArticleStructureReport {
  checks: ArticleStructureCheck[];
  passed: number;
  warning: number;
  missing: number;
  hasIssues: boolean;
}

interface HeadingMatch {
  level: number;
  title: string;
  start: number;
  end: number;
}

function plainText(value: string): string {
  return value
    .replace(/<!--([\s\S]*?)-->/g, ' ')
    .replace(/<br\s*\/?\s*>|<\/[^>]+>/gi, ' ')
    .replace(/<[^>]*>/g, ' ')
    .replace(/&nbsp;|&#160;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/[\u200B-\u200D\uFEFF]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function normalizedTitle(value: string): string {
  return plainText(value).toLocaleLowerCase()
    .normalize('NFKC')
    .replace(/[\u064B-\u065F\u0670\u0640]/g, '')
    .replace(/[أإآٱ]/g, 'ا')
    .replace(/ى/g, 'ي')
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function headingMatches(html: string): HeadingMatch[] {
  const results: HeadingMatch[] = [];
  const pattern = /<h([1-6])\b[^>]*>([\s\S]*?)<\/h\1\s*>/gi;
  for (const match of html.matchAll(pattern)) {
    const start = match.index ?? 0;
    results.push({ level: Number(match[1]), title: plainText(match[2]), start, end: start + match[0].length });
  }
  return results;
}

function matchingItemTypeCount(html: string, schemaType: string): number {
  const pattern = new RegExp(`<[^>]+\\bitemtype\\s*=\\s*(["'])[^"']*schema\\.org/${schemaType}[^"']*\\1[^>]*>`, 'gi');
  return [...html.matchAll(pattern)].length;
}

function accordionCount(html: string): number {
  const tags = html.match(/<details\b[^>]*>/gi) || [];
  return tags.filter((tag) => {
    const classMatch = tag.match(/\bclass\s*=\s*(["'])([^"']*)\1/i);
    return !!classMatch && /(?:^|\s)ac(?:\s+alt)?(?:\s|$)/i.test(classMatch[2]) && !/schema\.org\/Question/i.test(tag);
  }).length;
}

function hasHeading(title: string, patterns: RegExp): boolean {
  return patterns.test(normalizedTitle(title));
}

export function inspectArticleStructure(value: unknown): ArticleStructureReport {
  const html = String(value ?? '');
  const headings = headingMatches(html);
  const h1 = headings.filter((heading) => heading.level === 1);
  const h2 = headings.filter((heading) => heading.level === 2);
  const faqHeadingIndex = h2.findIndex((heading) => hasHeading(heading.title, /(?:الاسئلة الشائعة|faq)/i));
  const faqHeading = faqHeadingIndex >= 0 ? h2[faqHeadingIndex] : null;
  const faqEnd = faqHeading ? (h2[faqHeadingIndex + 1]?.start ?? html.length) : html.length;
  const faqHtml = faqHeading ? html.slice(faqHeading.end, faqEnd) : '';
  const faqItems = matchingItemTypeCount(faqHtml, 'Question');
  const faqHeadingFound = !!faqHeading;

  const contentSections = h2.filter((heading) =>
    !hasHeading(heading.title, /(?:الاسئلة الشائعة|faq|الخاتمة|الخاتمه|الخلاصة|الخلاصه|conclusion)/i),
  );
  const missingAccordionSections = contentSections.filter((heading) => {
    const end = h2.find((next) => next.start > heading.start)?.start ?? html.length;
    return accordionCount(html.slice(heading.end, end)) === 0;
  });
  const proceduralSections = contentSections.filter((heading) => hasHeading(heading.title, /(?:كيفية|كيفيه|كيف|طريقة|طريقه|خطوات|دليل البدء|تثبيت|استخدام|شرح اعداد|دليل استخدام|how to|install|setup|quick start|getting started)/i));
  const missingStepsSections = proceduralSections.filter((heading) => {
    const end = h2.find((next) => next.start > heading.start)?.start ?? html.length;
    return !/<ol\b[^>]*\bclass\s*=\s*(["'])[^"']*\bsteps\b[^"']*\1[^>]*>/i.test(html.slice(heading.end, end));
  });
  const h1End = h1[0]?.end ?? -1;
  const firstH2Start = h2[0]?.start ?? -1;
  const introHtml = h1End >= 0 && firstH2Start > h1End ? html.slice(h1End, firstH2Start) : '';
  const introParagraphs = [...introHtml.matchAll(/<p\b(?![^>]*\bclass\s*=\s*(["'])[^"']*\bpRef\b[^"']*\1)[^>]*>([\s\S]*?)<\/p\s*>/gi)]
    .filter((match) => plainText(match[2]).length > 0).length;
  const hasConclusion = h2.some((heading) => hasHeading(heading.title, /(?:الخاتمة|الخاتمه|الخلاصة|الخلاصه|conclusion)/i));
  const pRefAtEnd = /<p\b[^>]*\bclass\s*=\s*(["'])[^"']*\bpRef\b[^"']*\1[^>]*>[\s\S]*?<\/p\s*>(?:\s*<!--(?:[\s\S]*?)-->\s*)*$/i.test(html);
  const noteCount = (html.match(/\bclass\s*=\s*(["'])[^"']*(?:\bnote\b|\balert\b)[^"']*\1/gi) || []).length;
  const quoteCount = (html.match(/<blockquote\b/gi) || []).length;

  const checks: ArticleStructureCheck[] = [
    {
      id: 'h1', label: 'عنوان H1 رئيسي واحد', state: h1.length === 1 ? 'pass' : h1.length === 0 ? 'missing' : 'warning',
      detail: h1.length === 1 ? 'وجد عنوان H1 واحد.' : h1.length === 0 ? 'لا يوجد عنوان H1.' : `وُجد ${h1.length} من عناوين H1؛ يُفضّل عنوان رئيسي واحد.`,
      repairInstruction: 'أضف أو صحّح عنوان H1 رئيسياً واحداً فقط مع إبقاء بقية المقال كما هي.',
    },
    {
      id: 'intro', label: 'مقدمتان قبل أول قسم', state: introParagraphs >= 2 ? 'pass' : 'warning',
      detail: `عدد فقرات المقدمة المكتشفة: ${introParagraphs}.`,
      repairInstruction: 'أكمل مقدمة المقال لتضم فقرتين واضحتين قبل أول H2، دون تكرار ملاحظة المصدر أو تغيير الأقسام الأخرى.',
    },
    {
      id: 'h2', label: 'أقسام بعناوين H2', state: h2.length > 0 ? 'pass' : 'missing',
      detail: h2.length ? `وجد ${h2.length} عنواناً من المستوى H2.` : 'لم يُعثر على عناوين H2 للأقسام.',
      repairInstruction: 'قسّم متن المقال إلى عناوين H2 موضوعية وواضحة مع الحفاظ على ترتيب المحتوى الحالي.',
    },
    {
      id: 'faq', label: 'قسم FAQ بأربعة أسئلة على الأقل', state: faqHeadingFound && faqItems >= 4 ? 'pass' : faqHeadingFound && faqItems > 0 ? 'warning' : 'missing',
      detail: !faqHeadingFound ? 'لم يُعثر على عنوان «الأسئلة الشائعة» أو FAQ.' : `عنوان FAQ موجود، والأسئلة المنظمة المكتشفة: ${faqItems}.`,
      repairInstruction: 'أضف أو أكمل قسماً واحداً بعنوان «الأسئلة الشائعة» (FAQ) قبل الخاتمة، وفيه 4–5 أسئلة واقعية مع إجابات مرتبطة بالمقال. لا تخترع حقائق أو روابط، ولا تكرر أسئلة المتن.',
    },
    {
      id: 'accordions', label: 'أكورديون في نهاية كل قسم H2 موضوعي', state: missingAccordionSections.length === 0 && contentSections.length > 0 ? 'pass' : missingAccordionSections.length ? 'warning' : 'missing',
      detail: !contentSections.length ? 'لا توجد أقسام H2 موضوعية يمكن التحقق منها.' : missingAccordionSections.length ? `الأكورديون مفقود بعد: ${missingAccordionSections.map((heading) => `«${heading.title}»`).join('، ')}.` : `وجد أكورديوناً في الأقسام الموضوعية (${contentSections.length}).`,
      repairInstruction: `أضف أكورديوناً واحداً من نمط details.ac أو details.ac.alt في نهاية كل قسم H2 موضوعي يفتقده: ${missingAccordionSections.map((heading) => `«${heading.title}»`).join('، ') || 'الأقسام التي لا تحتويه'}. لا تضف واحداً إلى قسم FAQ ولا تغيّر النص الموجود.`,
    },
    {
      id: 'steps', label: 'قائمة ol.steps للأقسام الإجرائية', state: !proceduralSections.length || !missingStepsSections.length ? 'pass' : 'warning',
      detail: !proceduralSections.length ? 'لم يُكتشف عنوان إجرائي؛ لا تُطلب خطوات مرقمة.' : missingStepsSections.length ? `قائمة الخطوات مفقودة بعد: ${missingStepsSections.map((heading) => `«${heading.title}»`).join('، ')}.` : 'تتضمن الأقسام الإجرائية قائمة ol.steps.',
      repairInstruction: `أضف قائمة <ol class='steps'> من 3–7 خطوات عملية متسلسلة داخل الأقسام الإجرائية التي تفتقدها فقط: ${missingStepsSections.map((heading) => `«${heading.title}»`).join('، ') || 'لا توجد نواقص'}. لا تضف خطوات إلى أقسام المقارنة أو الوصف غير الإجرائي.`,
    },
    {
      id: 'conclusion', label: 'خاتمة واضحة', state: hasConclusion ? 'pass' : 'warning',
      detail: hasConclusion ? 'وجد عنواناً للخاتمة.' : 'لم يُكتشف عنوان خاتمة واضح.',
      repairInstruction: 'أضف خاتمة موجزة تلخص فائدة المقال، مع عنوان H2 مناسب، قبل فقرة المصدر النهائية.',
    },
    {
      id: 'source', label: 'فقرة المصدر pRef في نهاية المقال', state: pRefAtEnd ? 'pass' : 'warning',
      detail: pRefAtEnd ? 'فقرة pRef موجودة في نهاية HTML.' : 'فقرة pRef غير موجودة في نهاية المقال أو لا تبدو العنصر الأخير.',
      repairInstruction: "أضف في نهاية المقال فقط التعليق <!--[ Post Reference paragraph ]--> ثم <p class='pRef'>المصدر: ModWeeb<br>تم إعداد وتنسيق المقال عبر ModWeeb AI</p>، ولا تضع أي محتوى بعدها.",
    },
    {
      id: 'notes-quotes', label: 'ملاحظات واقتباسات مساندة', state: noteCount > 0 && quoteCount > 0 ? 'pass' : 'warning',
      detail: `عناصر الملاحظة/التنبيه: ${noteCount}؛ الاقتباسات: ${quoteCount}.`,
      repairInstruction: 'أضف ملاحظة مفيدة واقتباساً ذا صلة في الأقسام التي تحتاجهما فقط، مع عدم اختلاق اقتباس منسوب إلى شخص أو جهة.',
    },
  ];
  const passed = checks.filter((check) => check.state === 'pass').length;
  const warning = checks.filter((check) => check.state === 'warning').length;
  const missing = checks.filter((check) => check.state === 'missing').length;
  return { checks, passed, warning, missing, hasIssues: warning > 0 || missing > 0 };
}

export function buildStructureRepairPrompt(report: ArticleStructureReport): string {
  const repairs = report.checks.filter((check) => check.state !== 'pass');
  if (!repairs.length) return 'راجع بنية المقال الحالي دون تغيير أي شيء؛ لا تنشئ رقعاً إلا إذا اكتشفت نقصاً مؤكداً.';
  return [
    'افحص بنية المقال الحالية وأصلح النواقص المؤكدة التالية فقط، باستخدام أقل رقع موضعية ممكنة:',
    ...repairs.map((check) => `- ${check.label}: ${check.repairInstruction}`),
    'حافظ حرفياً على كل المحتوى والروابط والعناصر غير المرتبطة بهذه النواقص. لا تخترع بيانات أو مصادر أو روابط. إذا تعذّر تحديد موضع فريد وآمن، اسأل للتوضيح ولا تنشئ رقعة تخمينية. أظهر المعاينة قبل التطبيق.',
  ].join('\n');
}
