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

interface HeadingMatch { level: number; title: string; start: number; end: number }

function plainText(value: string): string {
  return value.replace(/<!--([\s\S]*?)-->/g, ' ')
    .replace(/<br\s*\/?\s*>|<\/(?:p|li|div|h[1-6]|summary|blockquote|td|th)>/gi, ' ')
    .replace(/<[^>]*>/g, ' ').replace(/&nbsp;|&#160;/gi, ' ').replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<').replace(/&gt;/gi, '>').replace(/&quot;/gi, '"').replace(/&#39;|&apos;/gi, "'")
    .replace(/[\u200B-\u200D\uFEFF]/g, '').replace(/\s+/g, ' ').trim();
}

function normalizedTitle(value: string): string {
  return plainText(value).toLocaleLowerCase().normalize('NFKC')
    .replace(/[\u064B-\u065F\u0670\u0640]/g, '').replace(/[أإآٱ]/g, 'ا').replace(/ى/g, 'ي')
    .replace(/[^\p{L}\p{N}\s]/gu, ' ').replace(/\s+/g, ' ').trim();
}

function headingMatches(html: string): HeadingMatch[] {
  const results: HeadingMatch[] = [];
  for (const match of html.matchAll(/<h([1-6])\b[^>]*>([\s\S]*?)<\/h\1\s*>/gi)) {
    const start = match.index ?? 0;
    results.push({ level: Number(match[1]), title: plainText(match[2]), start, end: start + match[0].length });
  }
  return results;
}

function matchingItemTypeCount(html: string, schemaType: string): number {
  const pattern = new RegExp(`<[^>]+\\bitemtype\\s*=\\s*(["'])[^"']*schema\\.org/${schemaType}[^"']*\\1[^>]*>`, 'gi');
  return [...html.matchAll(pattern)].length;
}

function hasHeading(title: string, patterns: RegExp): boolean { return patterns.test(normalizedTitle(title)); }

function elementEnd(html: string, openIndex: number, tagName: string): number {
  const tokens = new RegExp(`<\\/?${tagName}\\b[^>]*>`, 'gi');
  tokens.lastIndex = openIndex;
  let depth = 0;
  for (let match = tokens.exec(html); match; match = tokens.exec(html)) {
    if (/^<\//.test(match[0])) depth -= 1;
    else if (!/\/>$/.test(match[0])) depth += 1;
    if (depth === 0) return tokens.lastIndex;
  }
  return -1;
}

function countReadableParagraphs(fragment: string): number {
  let html = fragment;
  // Paragraphs inside collapsible widgets, quotations and callouts do not substitute for section narration.
  for (let pass = 0; pass < 5; pass += 1) {
    html = html.replace(/<details\b[^>]*>[\s\S]*?<\/details\s*>/gi, ' ')
      .replace(/<blockquote\b[^>]*>[\s\S]*?<\/blockquote\s*>/gi, ' ')
      .replace(/<p\b[^>]*class\s*=\s*(["'])[^"']*\b(?:note|pRef)\b[^"']*\1[^>]*>[\s\S]*?<\/p\s*>/gi, ' ');
  }
  return [...html.matchAll(/<p\b[^>]*>([\s\S]*?)<\/p\s*>/gi)].filter((match) => plainText(match[1]).length > 0).length;
}

function componentNarration(fragment: string): { hasLead: boolean; hasClosing: boolean } {
  const components: Array<{ start: number; end: number }> = [];
  let skipUntil = 0;
  for (const match of fragment.matchAll(/<([a-z][\w:-]*)\b([^>]*)>/gi)) {
    const start = match.index ?? 0;
    if (start < skipUntil) continue;
    const tag = String(match[1]).toLowerCase();
    const attributes = String(match[2] || '');
    const standalone = ['ol','ul','table','pre','figure'].includes(tag)
      || (['div','p'].includes(tag) && /\bclass\s*=\s*(["'])[^"']*\b(?:alert|note|kp-wrap|dlBox|pRelate)\b[^"']*\1/i.test(attributes));
    if (!standalone) continue;
    const end = elementEnd(fragment, start, tag);
    const componentEnd = end >= 0 ? end : start + match[0].length;
    components.push({ start, end: componentEnd });
    skipUntil = componentEnd;
  }
  if (!components.length) return { hasLead: true, hasClosing: true };
  let cursor = 0;
  let hasLead = true;
  for (const component of components) {
    if (!countReadableParagraphs(fragment.slice(cursor, component.start))) hasLead = false;
    cursor = component.end;
  }
  /* The mandatory section accordion and closing quote sit after the final paragraph by design,
     so trailing collapsibles/quotations must not be treated as the thing a paragraph has to follow. */
  let tail = fragment.slice(cursor);
  for (let pass = 0; pass < 6; pass += 1) {
    const stripped = tail.replace(/(?:\s*<details\b[\s\S]*?<\/details\s*>|\s*<blockquote\b[\s\S]*?<\/blockquote\s*>)\s*$/i, '');
    if (stripped === tail) break;
    tail = stripped;
  }
  return { hasLead, hasClosing: countReadableParagraphs(tail) > 0 };
}

function balancedStructure(html: string): boolean {
  const paired = new Set(['div','details','summary','p','h1','h2','h3','h4','h5','h6','ol','ul','li','table','thead','tbody','tr','th','td','blockquote','pre','code','a','strong','b','em','i','mark','span','figure','figcaption']);
  const stack: string[] = [];
  const token = /<!--[\s\S]*?-->|<\/?([a-z][\w:-]*)\b[^>]*>/gi;
  for (const match of html.matchAll(token)) {
    if (match[0].startsWith('<!--')) continue;
    const name = String(match[1] || '').toLowerCase();
    if (!paired.has(name)) continue;
    if (/^<\//.test(match[0])) {
      if (stack.pop() !== name) return false;
    } else if (!/\/>$/.test(match[0])) stack.push(name);
  }
  return stack.length === 0;
}

function faqFraming(html: string): { intro: boolean; outro: boolean } {
  const questionPattern = /<[^>]*\bitemtype\s*=\s*(["'])[^"']*schema\.org\/Question[^"']*\1[^>]*>/i;
  const questions = [...html.matchAll(new RegExp(questionPattern.source, 'gi'))];
  if (!questions.length) return { intro: false, outro: false };
  const firstQuestion = questions[0].index ?? 0;
  const lastQuestion = questions.at(-1)!.index ?? firstQuestion;
  const lastOpening = questions.at(-1)![0];
  const lastTag = lastOpening.match(/^<([a-z][\w:-]*)/i)?.[1] || 'details';
  const lastQuestionEnd = elementEnd(html, lastQuestion, lastTag);
  const schemaStart = html.search(/<div\b[^>]*\bitemtype\s*=\s*(["'])[^"']*schema\.org\/FAQPage[^"']*\1[^>]*>/i);
  let outroStart = lastQuestionEnd;
  if (schemaStart >= 0) {
    const schemaTag = html.slice(schemaStart).match(/^<([a-z][\w:-]*)/i)?.[1] || 'div';
    const schemaEnd = elementEnd(html, schemaStart, schemaTag);
    if (schemaEnd >= 0 && schemaEnd > lastQuestion) outroStart = schemaEnd;
  }
  const before = html.slice(0, firstQuestion);
  const after = outroStart >= 0 ? html.slice(outroStart) : '';
  return {
    intro: [...before.matchAll(/<p\b[^>]*>([\s\S]*?)<\/p\s*>/gi)].some((match) => plainText(match[1]).length > 0),
    outro: [...after.matchAll(/<p\b[^>]*>([\s\S]*?)<\/p\s*>/gi)].some((match) => plainText(match[1]).length > 0),
  };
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
  const faqFrame = faqFraming(faqHtml);
  const conclusion = h2.find((heading) => hasHeading(heading.title, /(?:الخاتمة|الخاتمه|الخلاصة|الخلاصه|conclusion)/i));
  const pRefIndex = html.search(/<p\b[^>]*class\s*=\s*(["'])[^"']*\bpRef\b/i);
  /* Only a source paragraph that comes after the conclusion heading may end it; earlier pRef blocks
     (duplicates, or a source line placed mid-article) must not collapse the conclusion slice to nothing. */
  const conclusionEnd = conclusion
    ? Math.min(h2.find((heading) => heading.start > conclusion.start)?.start ?? html.length, pRefIndex > conclusion.start ? pRefIndex : html.length)
    : -1;
  const conclusionHtml = conclusion ? html.slice(conclusion.end, conclusionEnd) : '';
  const conclusionParagraphs = countReadableParagraphs(conclusionHtml);
  const contentSections = h2.filter((heading) => !hasHeading(heading.title, /(?:الاسئلة الشائعة|faq|الخاتمة|الخاتمه|الخلاصة|الخلاصه|conclusion)/i));
  const sectionProblems = contentSections.flatMap((heading) => {
    const end = h2.find((next) => next.start > heading.start)?.start ?? html.length;
    const sectionHtml = html.slice(heading.end, end);
    const readable = countReadableParagraphs(sectionHtml);
    const narration = componentNarration(sectionHtml);
    return readable < 2 || !narration.hasLead || !narration.hasClosing
      ? [{ title: heading.title, readable, hasLead: narration.hasLead, hasClosing: narration.hasClosing }]
      : [];
  });
  const proceduralSections = contentSections.filter((heading) => hasHeading(heading.title, /(?:كيفية|كيفيه|كيف|طريقة|طريقه|خطوات|دليل البدء|تثبيت|استخدام|شرح اعداد|دليل استخدام|how to|install|setup|quick start|getting started)/i));
  const missingStepsSections = proceduralSections.filter((heading) => {
    const end = h2.find((next) => next.start > heading.start)?.start ?? html.length;
    return !/<ol\b[^>]*\bclass\s*=\s*(["'])[^"']*\bsteps\b[^"']*\1[^>]*>/i.test(html.slice(heading.end, end));
  });
  const externalLinks = (html.match(/<a\b[^>]*\bhref\s*=\s*(["'])https?:\/\/[^"']+\1/gi) || []).length;
  const tables = (html.match(/<table\b/gi) || []).length;
  const stepsLists = (html.match(/<ol\b[^>]*\bclass\s*=\s*(["'])[^"']*\bsteps\b[^"']*\1[^>]*>/gi) || []).length;
  const hasAnySteps = stepsLists > 0;
  const h1End = h1[0]?.end ?? -1;
  const firstH2Start = h2[0]?.start ?? -1;
  const introHtml = h1End >= 0 && firstH2Start > h1End ? html.slice(h1End, firstH2Start) : '';
  const introParagraphs = [...introHtml.matchAll(/<p\b(?![^>]*\bclass\s*=\s*(["'])[^"']*\b(?:pRef|note)\b[^"']*\1)[^>]*>([\s\S]*?)<\/p\s*>/gi)]
    .filter((match) => plainText(match[2]).length > 0).length;
  const pRefAtEnd = /<p\b[^>]*\bclass\s*=\s*(["'])[^"']*\bpRef\b[^"']*\1[^>]*>[\s\S]*?<\/p\s*>(?:\s*<!--(?:[\s\S]*?)-->\s*)*$/i.test(html);
  const nestedValid = balancedStructure(html);
  const checks: ArticleStructureCheck[] = [
    {
      id: 'h1', label: 'عنوان H1 رئيسي واحد', state: h1.length === 1 ? 'pass' : h1.length === 0 ? 'missing' : 'warning',
      detail: h1.length === 1 ? 'وجد عنوان H1 واحد.' : h1.length === 0 ? 'لا يوجد عنوان H1.' : `وُجد ${h1.length} من عناوين H1؛ يُفضّل عنوان رئيسي واحد.`,
      repairInstruction: 'أضف أو صحّح عنوان H1 رئيسياً واحداً فقط مع إبقاء بقية المقال كما هي.',
    },
    {
      id: 'intro', label: 'مقدمة من ثلاث فقرات مترابطة', state: introParagraphs >= 3 ? 'pass' : 'warning',
      detail: `عدد فقرات المقدمة المكتشفة قبل أول H2: ${introParagraphs}.`,
      repairInstruction: 'أكمل المقدمة لتتكون من ثلاث فقرات مختلفة ومترابطة قبل أول H2، دون إعادة صياغة الفكرة نفسها أو تغيير الأقسام الأخرى.',
    },
    {
      id: 'h2', label: 'أقسام بعناوين H2', state: h2.length > 0 ? 'pass' : 'missing',
      detail: h2.length ? `وجد ${h2.length} عنواناً من المستوى H2.` : 'لم يُعثر على عناوين H2 للأقسام.',
      repairInstruction: 'قسّم متن المقال إلى عناوين H2 موضوعية وواضحة مع الحفاظ على ترتيب المحتوى الحالي.',
    },
    {
      id: 'section-shape', label: 'تمهيد وشرح وانتقال مناسب داخل الأقسام', state: !contentSections.length ? 'missing' : sectionProblems.length ? 'warning' : 'pass',
      detail: !contentSections.length ? 'لا توجد أقسام H2 موضوعية يمكن فحصها.' : sectionProblems.length ? `تحتاج أقسام إلى فقرات شرح/سياق أو تمهيد قبل عناصرها أو فقرة ختامية: ${sectionProblems.map((item) => `«${item.title}»`).join('، ')}.` : 'تتضمن الأقسام فقرات شارحة وسياقاً قبل العناصر المستقلة وخاتمة عند وجودها.',
      repairInstruction: `أضف فقط الشرح أو السياق أو الفقرة الختامية الناقصة للأقسام التالية: ${sectionProblems.map((item) => `«${item.title}»`).join('، ') || 'لا توجد نواقص'}. لا تضف اقتباساً أو تنبيهاً أو قائمة أو أكورديوناً لمجرد استيفاء عدد؛ استخدم العنصر فقط إذا خدم المحتوى.`,
    },
    {
      id: 'faq', label: 'FAQ مستقل بمقدمة وخاتمة وأربعة أسئلة', state: faqHeading && faqItems >= 4 && faqFrame.intro && faqFrame.outro ? 'pass' : faqHeading ? 'warning' : 'missing',
      detail: !faqHeading ? 'لم يُعثر على عنوان «الأسئلة الشائعة» أو FAQ.' : `أسئلة FAQ المنظمة: ${faqItems}؛ المقدمة ${faqFrame.intro ? 'موجودة' : 'مفقودة'}؛ الفقرة الختامية ${faqFrame.outro ? 'موجودة' : 'مفقودة'}.`,
      repairInstruction: 'أضف أو أكمل قسماً مستقلاً بعنوان «الأسئلة الشائعة» قبل الخاتمة، وفقرة تمهيد قبله وفقرة ربط بعده، مع 4–5 أسئلة حقيقية وإجابات مرتبطة بالمقال. لا تختلق حقائق أو روابط ولا تكرر أسئلة المتن.',
    },
    {
      id: 'steps', label: 'خطوات مرقمة عند وجود إجراء فعلي', state: !proceduralSections.length || missingStepsSections.length < proceduralSections.length || hasAnySteps ? 'pass' : 'warning',
      detail: !proceduralSections.length ? 'لم يُكتشف عنوان إجرائي؛ لا تُطلب خطوات مرقمة.' : hasAnySteps ? `يوجد ${stepsLists} قائمة خطوات؛ يمكن إضافة خطوات أيضاً بعد: ${missingStepsSections.map((heading) => `«${heading.title}»`).join('، ') || 'لا يوجد'}.` : `لا توجد قائمة ol.steps؛ الأقسام المرشحة: ${proceduralSections.map((heading) => `«${heading.title}»`).join('، ')}.`,
      repairInstruction: `أضف قائمة <ol class='steps'> من 3–7 خطوات عملية متسلسلة داخل الأقسام الإجرائية التي تفتقدها فقط: ${missingStepsSections.map((heading) => `«${heading.title}»`).join('، ') || 'لا توجد نواقص'}. لا تضف خطوات إلى أقسام المقارنة أو الوصف غير الإجرائي.`,
    },
    {
      id: 'links', label: 'روابط خارجية موثوقة داخل المتن', state: externalLinks >= 2 ? 'pass' : externalLinks === 1 ? 'warning' : 'missing',
      detail: externalLinks ? `عدد الروابط الخارجية: ${externalLinks}.` : 'لم يُعثر على أي رابط خارجي داخل المقال.',
      repairInstruction: 'أضف 2–4 روابط خارجية بصيغة <a class="extL" href="https://..." rel="nofollow noreferrer noopener" target="_blank">اسم المصدر</a> إلى مواقع رسمية معروفة للموضوع (التوثيق الرسمي أو الصفحة الرسمية)، موزعة داخل فقرات المتن مع جملة سياق لكل رابط. لا تخترع مساراً غير موجود؛ استخدم الصفحة الرئيسية الرسمية إن لم تكن متأكداً.',
    },
    {
      id: 'table', label: 'جدول يلخص المقارنة أو البيانات', state: tables >= 1 ? 'pass' : 'warning',
      detail: tables ? `عدد الجداول: ${tables}.` : 'لا يوجد جدول في المقال.',
      repairInstruction: 'أضف جدولاً واحداً على الأقل بفقرة تمهيدية تشرح ما يعرضه، مستخدماً بيانات وردت في المقال نفسه أو معلومات عامة مؤكدة؛ لا تختلق أرقاماً.',
    },
    {
      id: 'conclusion', label: 'خاتمة بفقرتين أو أكثر', state: conclusion && conclusionParagraphs >= 2 ? 'pass' : 'warning',
      detail: conclusion ? `عدد فقرات الخاتمة الواضحة: ${conclusionParagraphs}.` : 'لم يُكتشف عنوان خاتمة واضح.',
      repairInstruction: 'أضف خاتمة بعنوان H2 مناسب وفقرتين أو أكثر تلخصان النتائج وتقدمان خلاصة عملية، قبل فقرة المصدر النهائية، دون تكرار المقدمة.',
    },
    {
      id: 'source', label: 'فقرة المصدر pRef في نهاية المقال', state: pRefAtEnd ? 'pass' : 'warning',
      detail: pRefAtEnd ? 'فقرة pRef موجودة في نهاية HTML.' : 'فقرة pRef غير موجودة في نهاية المقال أو لا تبدو العنصر الأخير.',
      repairInstruction: "أضف في نهاية المقال فقط التعليق <!--[ Post Reference paragraph ]--> ثم <p class='pRef'>المصدر: ModWeeb<br>تم إعداد وتنسيق المقال عبر ModWeeb AI</p>، ولا تضع أي محتوى بعدها.",
    },
    {
      id: 'nested', label: 'تداخل HTML سليم ومتوازن', state: nestedValid ? 'pass' : 'warning',
      detail: nestedValid ? 'وسوم الحاويات والعناصر المتداخلة متوازنة في المخرجات.' : 'اكتُشف وسم حاوية غير متوازن أو متداخل بترتيب غير صالح.',
      repairInstruction: 'أصلح فقط إغلاق وسوم HTML المتداخلة أو ترتيبها؛ احتفظ بمحتواها وخصائص العناصر، ولا تحول محتوى المقال أو تفاصيل الكود إلى عناصر غير مدعومة.',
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
    'حافظ حرفياً على كل المحتوى والروابط والعناصر غير المرتبطة بهذه النواقص. لا تختلق بيانات أو مصادر أو روابط. لا تضف عناصر حشو؛ إذا تعذّر تحديد موضع فريد وآمن، اسأل للتوضيح ولا تنشئ رقعة تخمينية. أظهر المعاينة قبل التطبيق.',
  ].join('\n');
}
