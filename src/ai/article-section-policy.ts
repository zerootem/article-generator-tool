import { analyzeArticleSections } from './article-output';

export interface ArticleSectionPolicyOptions {
  topic?: string;
  customRequest?: string;
  articleType?: string;
  hasTables?: boolean;
  hasH3?: boolean;
  hasH4?: boolean;
  hasLists?: boolean;
  hasInstructions?: boolean;
  hasQuotes?: boolean;
  hasKeyPoints?: boolean;
  hasNotes?: boolean;
  hasAlerts?: boolean;
  hasBlur?: boolean;
  hasMark?: boolean;
  hasAccordionVariants?: boolean;
  hasCode?: boolean;
  hasImages?: boolean;
  hasYoutube?: boolean;
  youtubeReference?: string;
  language?: string;
  mainKeyword?: string;
  keywords?: string;
  enforceRequiredStructure?: boolean;
}

type RecordValue = Record<string, unknown>;
export type NormalizedArticleOutput = RecordValue & { sections: RecordValue[] };

const SECTION_FIELDS: Record<string, string[]> = {
  basics: ['type', 'basicsMode', 'metaDescription', 'thumbnailUrl', 'subtitle'],
  heading: ['type', 'content', 'headingLevel', 'headingBefore', 'headingAfter'],
  paragraph: ['type', 'content', 'paragraphStyle', 'dropCapChar', 'refSource'],
  toc: ['type', 'tocLabel', 'tocStyle', 'tocOpen', 'tocManualItems'],
  note: ['type', 'content', 'noteStyle', 'noteTitle'],
  alert: ['type', 'content', 'alertStyle', 'alertOutlined', 'alertTitle'],
  blockquote: ['type', 'content', 'quoteAuthor', 'quoteStyle'],
  steps: ['type', 'steps'],
  list: ['type', 'listItems', 'listStyle'],
  keyPoints: ['type', 'items'],
  table: ['type', 'tableRows', 'tableCols', 'tableData', 'tableClasses'],
  accordion: ['type', 'summary', 'content', 'accordionType', 'accordions', 'children'],
  accordionGroup: ['type', 'summary', 'content', 'accordionType', 'accordions', 'children'],
  faq: ['type', 'faqItems'],
  spoiler: ['type', 'summary', 'content', 'accordionType', 'spoilerBlurText', 'children'],
  code: ['type', 'codeContent', 'codeLanguage', 'codeComment', 'codeSource', 'codeLines', 'codeCopy', 'codeHighlight', 'codeSyntax'],
  codeTabs: ['type', 'tabHtml', 'tabHtmlSource', 'tabCss', 'tabCssSource', 'tabJs', 'tabJsSource', 'tabJson', 'tabJsonSource'],
  inlineCode: ['type', 'inlineCode'],
  kbd: ['type', 'kbdText'],
  mark: ['type', 'markText', 'markClass', 'markBefore', 'markAfter'],
  image: ['type', 'imageStyle', 'imageUrl', 'imageAlt', 'imageWidth', 'imageHeight', 'imageLightbox', 'imageCaptionStyle', 'imageDisableCaption', 'caption', 'gridUrls', 'scrollHeight', 'imageScrollStyle'],
  lazyYt: ['type', 'youtubeId', 'youtubeMode', 'ratio'],
  link: ['type', 'linkText', 'linkUrl', 'linkStyle'],
  button: ['type', 'buttonText', 'buttonUrl', 'buttonIcon', 'buttonOutlined'],
  downloadBox: ['type', 'fileName', 'fileSize', 'downloadFile', 'downloadType'],
  audioPlayer: ['type', 'audioUrl', 'audioTitle', 'audioPreload', 'audioAutoplay', 'audioLoop', 'audioMuted'],
  videoPlayer: ['type', 'videoUrl', 'videoPoster', 'videoType', 'videoPreload', 'videoWidth', 'videoHeight', 'videoAutoplay', 'videoLoop', 'videoMuted'],
  relatedManual: ['type', 'relatedTitle', 'relatedLinks'],
  relatedAuto: ['type', 'relatedAutoLabel', 'relatedMax', 'relatedDataLabel', 'relatedSortBy', 'relatedRandom'],
};
const REQUIRED_POST_REFERENCE = "<!--[ Post Reference paragraph ]--><p class='pRef'>المصدر: ModWeeb<br>تم إعداد وتنسيق المقال عبر ModWeeb AI</p>";

function decodeHeadingEntities(value: string): string {
  return value
    .replace(/&nbsp;|&#0*160;|&#x0*a0;/gi, ' ')
    .replace(/&lt;|&#0*60;|&#x0*3c;/gi, '<')
    .replace(/&gt;|&#0*62;|&#x0*3e;/gi, '>')
    .replace(/&quot;|&#0*34;|&#x0*22;/gi, '"')
    .replace(/&#0*39;|&#x0*27;|&apos;/gi, "'")
    .replace(/&#(\d+);/g, (_match, code: string) => {
      const point = Number(code);
      return point >= 0 && point <= 0x10ffff ? String.fromCodePoint(point) : ' ';
    })
    .replace(/&#x([\da-f]+);/gi, (_match, code: string) => {
      const point = parseInt(code, 16);
      return point >= 0 && point <= 0x10ffff ? String.fromCodePoint(point) : ' ';
    })
    .replace(/&amp;/gi, '&');
}

/** Return a display-safe heading string: decoded, tag-free, and never inline HTML. */
export function normalizeHeadingText(value: unknown, maxLength = 240): string {
  let text = String(value ?? '');
  // Two decode passes also catch double-escaped tags such as &amp;lt;code&amp;gt;.
  for (let pass = 0; pass < 2; pass += 1) text = decodeHeadingEntities(text);
  return text
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<\/?[a-z][\w:-]*(?:\s[^<>]*?)?\s*\/?>/gi, '')
    .replace(/[\u200B-\u200D\uFEFF]/g, '')
    .replace(/\s+/g, ' ')
    .replace(/\s+([،؛,.!?؟:])/g, '$1')
    .trim()
    .slice(0, maxLength)
    .trim();
}

/** Return a display-safe title string, never inline HTML. */
export function normalizeArticleTitle(value: unknown): string {
  return normalizeHeadingText(value, 180);
}

function isRecord(value: unknown): value is RecordValue {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function text(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

function inputText(options: ArticleSectionPolicyOptions): string {
  return [options.topic, options.customRequest, options.mainKeyword, options.keywords].filter(Boolean).join('\n');
}

function isSafeExternalHttps(value: unknown): boolean {
  try {
    const url = new URL(String(value));
    return url.protocol === 'https:' && !url.username && !url.password && !url.port
      && !!url.hostname && !/(^|\.)(?:localhost|local|internal|test|invalid)$/i.test(url.hostname);
  } catch {
    return false;
  }
}

function userUrls(options: ArticleSectionPolicyOptions): Set<string> {
  const candidates = inputText(options).match(/https?:\/\/[^\s<>"']+/gi) || [];
  const paths = inputText(options).match(/(?:^|\s)\/(?!\/)[A-Za-z0-9_\-./?=&%#\u0600-\u06ff]+/g) || [];
  return new Set([...candidates, ...paths].map((url) => url.trim().replace(/[),.;!?،؛]+$/g, '')));
}

function validUrl(value: unknown, allowed: Set<string>, allowKnownPublicHttps = false): string | undefined {
  const candidate = text(value)?.replace(/[),.;!?،؛]+$/g, '');
  if (!candidate) return undefined;
  if (allowed.has(candidate) && candidate.startsWith('/') && !candidate.startsWith('//') && !/[\s<>"'\\]/.test(candidate)
      && !candidate.split(/[/?#]/).some((part) => part === '.' || part === '..')) return candidate;
  try {
    const parsed = new URL(candidate);
    if (allowed.has(candidate) && (parsed.protocol === 'https:' || parsed.protocol === 'http:')) return candidate;
    if (!allowKnownPublicHttps || parsed.protocol !== 'https:' || parsed.username || parsed.password || parsed.port) return undefined;
    const host = parsed.hostname.toLowerCase();
    if (!host.includes('.') || !/^[a-z0-9.-]+$/.test(host) || host.startsWith('.') || host.endsWith('.')
      || /(^|\.)(?:localhost|local|internal|test|invalid)$/.test(host)) return undefined;
    return candidate;
  } catch {
    return undefined;
  }
}

function wrapTechnicalTokens(value: string): string {
  let insideCode = 0;
  return value.replace(/<[^>]*>|[^<]+/g, (token) => {
    if (token.startsWith('<')) {
      if (/^<code\b/i.test(token)) insideCode += 1;
      if (/^<\/code\s*>/i.test(token)) insideCode = Math.max(0, insideCode - 1);
      return token;
    }
    if (insideCode) return token;
    return token.replace(/(?<![\w@])(?:[A-Za-z][A-Za-z0-9+._#-]*|\d+(?:[.,]\d+)?%?|[٠-٩۰-۹]+)(?![\w@])/g, '<code>$&</code>');
  });
}

function decodeInlineEntities(value: string): string {
  let text = value;
  for (let pass = 0; pass < 2; pass += 1) {
    text = text.replace(/&nbsp;|&#160;/gi, ' ')
      .replace(/&lt;/gi, '<').replace(/&gt;/gi, '>')
      .replace(/&quot;|&#0*34;/gi, '"').replace(/&#0*39;|&apos;/gi, "'")
      .replace(/&amp;/gi, '&');
  }
  return text;
}

function sanitizeInlineHtml(value: string, urls: Set<string>): string {
  if (value === REQUIRED_POST_REFERENCE) return value;
  /* Models sometimes escape inline markup (&lt;code&gt;…&lt;/code&gt;); decode it before sanitizing so
     the preview and the published HTML receive real tags instead of visible angle brackets. */
  const input = decodeInlineEntities(value).replace(/<(script|style|iframe|object|embed|form)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, '');
  const sanitized = input.replace(/<!--[\s\S]*?-->|<\/?([a-z][\w-]*)\b([^>]*)>/gi, (tag, name: string, attributes: string) => {
    if (tag.startsWith('<!--')) return tag === '<!--[ Post Reference paragraph ]-->' ? tag : '';
    const type = String(name || '').toLowerCase();
    const closing = /^<\//.test(tag);
    if (['strong','b','em','i','code','br','u','small','sup','sub'].includes(type)) return type === 'br' ? '<br>' : closing ? `</${type}>` : `<${type}>`;
    if (type === 'mark') {
      if (closing) return '</mark>';
      const markClass = attributes.match(/\bclass\s*=\s*(["'])(.*?)\1/i)?.[2] || '';
      const safeMark = markClass.split(/\s+/).filter((item) => ['block','red','gray','orange','blue','green','gold','purple'].includes(item));
      return safeMark.length ? `<mark class="${[...new Set(safeMark)].join(' ')}">` : '<mark>';
    }
    if (type === 'span') {
      if (closing) return '</span>';
      const spanClass = attributes.match(/\bclass\s*=\s*(["'])(.*?)\1/i)?.[2] || '';
      return /(^|\s)blur(\s|$)/.test(spanClass) ? '<span class="blur">' : '';
    }
    if (type === 'a') {
      if (closing) return '</a>';
      const href = attributes.match(/\bhref\s*=\s*(["'])(.*?)\1/i)?.[2] || '';
      const safeUrl = validUrl(href, urls, true);
      if (!safeUrl || (!safeUrl.startsWith('/') && !isSafeExternalHttps(safeUrl))) return '';
      const rawClass = attributes.match(/\bclass\s*=\s*(["'])(.*?)\1/i)?.[2] || '';
      const safeClass = ['extL', 'extL alt'].includes(rawClass.trim()) ? ` class="${rawClass.trim()}"` : '';
      return `<a${safeClass} href="${safeUrl.replace(/&/g, '&amp;').replace(/"/g, '&quot;')}" target="_blank" rel="nofollow noreferrer noopener">`;
    }
    if (type === 'p') {
      if (closing) return '</p>';
      const className = attributes.match(/\bclass\s*=\s*(["'])(note|pRef)\1/i)?.[2];
      return className ? `<p class="${className}">` : '<p>';
    }
    return '';
  });
  return wrapTechnicalTokens(sanitized);
}

function sanitizePlainText(value: string, urls: Set<string>): string {
  return sanitizeInlineHtml(value, urls).replace(/<[^>]*>/g, '').replace(/\s+/g, ' ').trim();
}

function positiveRequest(customRequest: string, english: RegExp, arabic: RegExp): boolean {
  return english.test(customRequest) || arabic.test(customRequest);
}

function allowedSectionTypes(options: ArticleSectionPolicyOptions, urls: Set<string>): Set<string> {
  const custom = options.customRequest || '';
  const types = new Set(['basics', 'heading', 'paragraph', 'toc', 'faq']);
  if (options.hasAccordionVariants !== false) types.add('accordion');
  if (options.hasInstructions !== false) types.add('steps');
  if (options.hasAccordionVariants) types.add('accordionGroup');
  if (options.hasNotes || positiveRequest(custom, /\b(?:add|include|create|insert)\b.{0,35}\bnote\b/i, /(?:أضف|اضف|أدرج|ادرج|أنشئ|انشئ).{0,35}(?:ملاحظة|تنويه)/i)) types.add('note');
  if (options.hasAlerts || positiveRequest(custom, /\b(?:add|include|create|insert)\b.{0,35}\balert\b/i, /(?:أضف|اضف|أدرج|ادرج|أنشئ|انشئ).{0,35}(?:تنبيه)/i)) types.add('alert');
  if (options.hasQuotes || positiveRequest(custom, /\b(?:add|include|insert)\b.{0,35}\bquote\b/i, /(?:أضف|اضف|أدرج|ادرج).{0,35}(?:اقتباس)/i)) types.add('blockquote');
  if (options.hasLists || positiveRequest(custom, /\b(?:add|include|create|insert)\b.{0,35}\blist\b/i, /(?:أضف|اضف|أدرج|ادرج|أنشئ|انشئ).{0,35}(?:قائمة)/i)) types.add('list');
  if (options.hasInstructions || positiveRequest(custom, /\b(?:add|include|create|insert)\b.{0,35}\bsteps?\b/i, /(?:أضف|اضف|أدرج|ادرج|أنشئ|انشئ).{0,35}(?:خطوات|خطوة بخطوة)/i)) types.add('steps');
  if (options.hasKeyPoints || positiveRequest(custom, /\b(?:add|include|create)\b.{0,40}\b(?:key points|keypoints)\b/i, /(?:أضف|اضف|أدرج|ادرج).{0,40}(?:نقاط رئيسية|أهم النقاط)/i)) types.add('keyPoints');
  if (options.hasTables || positiveRequest(custom, /\b(?:add|include|create|insert)\b.{0,40}\btable\b/i, /(?:أضف|اضف|أدرج|ادرج|أنشئ|انشئ|استخدم).{0,40}(?:جدول)/i)) types.add('table');
  if (options.hasBlur || positiveRequest(custom, /\b(?:add|include|create|insert)\b.{0,40}\b(?:spoiler|blur)\b/i, /(?:أضف|اضف|أدرج|ادرج|أنشئ|انشئ).{0,40}(?:إخفاء|تمويه|حرق)/i)) types.add('spoiler');
  const codeRequested = options.hasCode || positiveRequest(custom, /\b(?:add|include|create|show)\b.{0,40}\b(?:code|code tabs|inline code)\b/i, /(?:أضف|اضف|أدرج|ادرج|اكتب|أنشئ|انشئ).{0,40}(?:كود|شفرة|مثال برمجي|كود متعدد)/i);
  if (codeRequested) {
    types.add('code');
    types.add('codeTabs');
    types.add('inlineCode');
  }
  if (positiveRequest(custom, /\b(?:add|include|show)\b.{0,40}\b(?:kbd|keyboard shortcut)\b/i, /(?:أضف|اضف|أدرج|ادرج|اعرض).{0,40}(?:اختصار لوحة المفاتيح|مفتاح الاختصار)/i)) types.add('kbd');
  if (options.hasImages && urls.size > 0) types.add('image');
  if (options.hasYoutube && !!text(options.youtubeReference)) types.add('lazyYt');

  if (urls.size > 0 && positiveRequest(custom, /\b(?:add|include|create|insert|use)\b.{0,50}\b(?:links?|sources?|references?)\b/i, /(?:أضف|اضف|أدرج|ادرج|أنشئ|انشئ|استخدم).{0,50}(?:رابط|روابط|مصدر|مصادر|مرجع|مراجع)/i)) types.add('link');
  if (urls.size > 0 && positiveRequest(custom, /\b(?:add|include|create|insert)\b.{0,40}\bbutton\b/i, /(?:أضف|اضف|أدرج|ادرج|أنشئ|انشئ).{0,40}(?:زر)/i)) types.add('button');
  if (urls.size > 0 && positiveRequest(custom, /\b(?:add|include|create|insert)\b.{0,40}\bdownload\s*box\b/i, /(?:أضف|اضف|أدرج|ادرج|أنشئ|انشئ).{0,40}(?:صندوق|مربع|كتلة)\s*(?:ال)?(?:تحميل|تنزيل)/i)) types.add('downloadBox');
  if (urls.size > 0 && positiveRequest(custom, /\b(?:add|include|insert|embed)\b.{0,45}\baudio(?:\s+player)?\b/i, /(?:أضف|اضف|أدرج|ادرج|ضمّن|ضمن).{0,45}(?:مشغل\s*(?:الصوت|صوت)|ملف\s*صوتي)/i)) types.add('audioPlayer');
  if (urls.size > 0 && positiveRequest(custom, /\b(?:add|include|insert|embed)\b.{0,45}\bvideo(?:\s+player)?\b/i, /(?:أضف|اضف|أدرج|ادرج|ضمّن|ضمن).{0,45}(?:مشغل\s*(?:الفيديو|فيديو)|ملف\s*فيديو)/i)) types.add('videoPlayer');
  if (urls.size > 0 && positiveRequest(custom, /\b(?:add|include|create|insert)\b.{0,55}\bmanual related links?\b/i, /(?:أضف|اضف|أدرج|ادرج|أنشئ|انشئ).{0,55}(?:روابط|منشورات)\s*(?:يدوية\s*)?(?:ذات صلة|مشابهة)/i)) types.add('relatedManual');
  if (positiveRequest(custom, /\b(?:add|include|create|insert)\b.{0,55}\b(?:auto(?:matic)? related posts?|related posts?)\b/i, /(?:أضف|اضف|أدرج|ادرج|أنشئ|انشئ).{0,55}(?:منشورات|مقالات)\s*(?:تلقائية\s*)?(?:ذات صلة|مشابهة)/i)) types.add('relatedAuto');

  if (positiveRequest(custom, /\b(?:add|include|create|use)\b.{0,40}\baccordion\b/i, /(?:أضف|اضف|أدرج|ادرج|أنشئ|انشئ|استخدم).{0,40}(?:قسم مطوي|أكورديون|قائمة قابلة للطي)/i)) types.add('accordion');
  if (positiveRequest(custom, /\b(?:add|include|create|use)\b.{0,40}\baccordion group\b/i, /(?:أضف|اضف|أدرج|ادرج|أنشئ|انشئ|استخدم).{0,40}(?:مجموعة أقسام مطوية|مجموعة أكورديون)/i)) types.add('accordionGroup');
  if (positiveRequest(custom, /\b(?:add|include|create|highlight)\b.{0,40}\bmark\b/i, /(?:أضف|اضف|أبرز|استخدم).{0,40}(?:تمييز|نص مميز|تظليل)/i)) types.add('mark');
  if (options.hasMark) types.add('mark');
  return types;
}

function inputContains(value: string, source: string): boolean {
  const normalizedSource = source.toLocaleLowerCase();
  return normalizedSource.includes(value.trim().toLocaleLowerCase());
}

function filenameFromUrl(value: string): string | undefined {
  try {
    const path = new URL(value).pathname.split('/').filter(Boolean).pop();
    return path ? decodeURIComponent(path) : undefined;
  } catch {
    return undefined;
  }
}

interface NestedSectionBudget { count: number }
const NESTED_SECTION_TYPES = new Set(['heading', 'paragraph', 'note', 'alert', 'blockquote', 'steps', 'list', 'keyPoints', 'table', 'accordion', 'accordionGroup', 'spoiler', 'code', 'inlineCode', 'kbd', 'mark']);

function normalizeNestedSections(value: unknown, urls: Set<string>, options: ArticleSectionPolicyOptions, depth: number, budget: NestedSectionBudget): RecordValue[] {
  if (!Array.isArray(value) || depth > 3 || budget.count >= 80) return [];
  const allowed = allowedSectionTypes(options, urls);
  const result: RecordValue[] = [];
  for (const candidate of value.slice(0, 24)) {
    if (budget.count >= 80) break;
    budget.count += 1;
    if (!isRecord(candidate) || typeof candidate.type !== 'string') continue;
    const rawType = candidate.type.trim().toLocaleLowerCase();
    const alias = SECTION_FIELDS[rawType] ? rawType : (SECTION_TYPE_ALIASES[rawType] || rawType);
    if (!NESTED_SECTION_TYPES.has(alias) || !allowed.has(alias)) continue;
    const normalized: RecordValue = { ...candidate, type: alias };
    if (alias === 'heading') {
      const level = String(normalized.headingLevel || (/^h[1-6]$/.test(rawType) ? rawType : 'h3'));
      if (!['h3', 'h4', 'h5', 'h6'].includes(level)) continue;
      normalized.headingLevel = level;
    }
    const section = copyKnownFields(normalized, alias, urls, options, depth, budget);
    if (section) result.push(section);
  }
  return result;
}

function copyKnownFields(section: RecordValue, type: string, urls: Set<string>, options: ArticleSectionPolicyOptions, depth = 0, budget: NestedSectionBudget = { count: 0 }): RecordValue | null {
  const result: RecordValue = { type };
  const sourceText = inputText(options);
  for (const key of SECTION_FIELDS[type]) {
    if (key === 'type' || section[key] === undefined) continue;
    const value = section[key];
    if (key === 'children') {
      const children = normalizeNestedSections(value, urls, options, depth + 1, budget);
      if (children.length) result.children = children;
      continue;
    }
    if (['headingLevel', 'paragraphStyle', 'tocStyle', 'noteStyle', 'alertStyle', 'quoteStyle', 'listStyle', 'accordionType', 'codeLanguage', 'imageStyle', 'imageCaptionStyle', 'imageScrollStyle', 'scrollHeight', 'markClass', 'youtubeMode', 'ratio', 'linkStyle', 'buttonIcon', 'audioPreload', 'videoPreload', 'videoType', 'relatedSortBy', 'basicsMode', 'downloadType'].includes(key)) {
      const validValues: Record<string, string[]> = {
        headingLevel: ['h1','h2','h3','h4','h5','h6'], paragraphStyle: ['normal','indent','dropcap','ref'], tocStyle: ['automatic','manual'], basicsMode: ['all','snippet','thumbnail'], downloadType: ['zip','rar','pdf','apk','docx','xlsx','mp3','mp4'], imageScrollStyle: ['glImg','psImg'],
        noteStyle: ['info','warning','question'], alertStyle: ['default','info','warning','success','error','tip','question'], quoteStyle: ['normal','s1','s2'],
        listStyle: ['default','s1'], accordionType: ['ac','ac alt','sp','group','blur'], codeLanguage: ['html','css','js','json'],
        imageStyle: ['standard','full','figure','grid','scroll','scroll2','lazyload','showall'], imageCaptionStyle: ['figure','table'], scrollHeight: ['h150','h200','h250'],
        markClass: ['','block','red','gray','orange','blue','green','gold','purple'], youtubeMode: ['lazy','defer'], ratio: ['16/9','4/3','1/1','21/9'],
        linkStyle: ['extL','extL alt','alt','sec','button','buttonLn'], buttonIcon: ['','dl','demo'], audioPreload: ['none','metadata','auto'],
        videoPreload: ['none','metadata','auto'], videoType: ['video/mp4','video/webm','video/ogg'], relatedSortBy: ['updated','published'],
      };
      if (typeof value === 'string' && validValues[key].includes(value) && (key !== 'accordionType' || value !== 'blur' || type === 'spoiler')) result[key] = value;
      continue;
    }
    if (['content','metaDescription','subtitle','headingBefore','headingAfter','dropCapChar','refSource','tocLabel','noteTitle','alertTitle','quoteAuthor','summary','spoilerBlurText','codeContent','codeComment','codeSource','codeLines','tabHtml','tabHtmlSource','tabCss','tabCssSource','tabJs','tabJsSource','tabJson','tabJsonSource','inlineCode','kbdText','markText','markBefore','markAfter','imageAlt','caption','linkText','buttonText','fileName','fileSize','audioTitle','relatedTitle','relatedAutoLabel','relatedDataLabel','videoHeight'].includes(key)) {
      if (typeof value === 'string' && ((key !== 'audioTitle' && key !== 'relatedDataLabel') || inputContains(value, sourceText))) {
        result[key] = type === 'heading' && key === 'content'
          ? normalizeHeadingText(value)
          : type === 'paragraph' && key === 'content' && value === REQUIRED_POST_REFERENCE
            ? REQUIRED_POST_REFERENCE
            : ['content','summary','spoilerBlurText'].includes(key) ? sanitizeInlineHtml(value, urls)
              : ['refSource','tocLabel','quoteAuthor','markText','caption','linkText','buttonText','fileName','fileSize','relatedTitle','relatedAutoLabel'].includes(key) ? sanitizePlainText(value, urls) : value;
      }
      continue;
    }
    if (key === 'tableClasses' && typeof value === 'string') {
      const safeClasses = value.split(/\s+/).filter((item) => ['bordered','noborder','cborder','stripped','hovered','sticky','vab','full','mh100','mhvh','mh200','mh300','sp5','sp10','sp20','primary','warning','success','error','clr','clb'].includes(item));
      if (safeClasses.length) result[key] = [...new Set(safeClasses)].join(' ');
      continue;
    }
    if (['alertOutlined','codeCopy','codeHighlight','codeSyntax','imageLightbox','imageDisableCaption','buttonOutlined','relatedRandom','tocOpen','audioAutoplay','audioLoop','audioMuted','videoAutoplay','videoLoop','videoMuted'].includes(key)) {
      if (typeof value === 'boolean') result[key] = value;
      continue;
    }
    if (['steps','listItems','items'].includes(key)) {
      if (Array.isArray(value)) result[key] = value.map(text).filter((item): item is string => !!item).map((item) => sanitizeInlineHtml(item, urls));
      continue;
    }
    if (key === 'faqItems' && Array.isArray(value)) {
      result[key] = value.filter(isRecord).map((item) => {
        const faqItem: RecordValue = { question: sanitizeInlineHtml(text(item.question) || '', urls), answer: sanitizeInlineHtml(text(item.answer) || '', urls) };
        const answerChildren = normalizeNestedSections(item.answerChildren, urls, options, depth + 1, budget);
        if (answerChildren.length) faqItem.answerChildren = answerChildren;
        return faqItem;
      }).filter((item) => item.question && (item.answer || Array.isArray(item.answerChildren))).slice(0, 5);
      continue;
    }
    if (key === 'tocManualItems' && Array.isArray(value)) {
      result[key] = value.filter(isRecord).map((item) => ({ text: sanitizePlainText(text(item.text) || '', urls), id: text(item.id) || '' })).filter((item) => item.text);
      continue;
    }
    if (key === 'accordions' && Array.isArray(value)) {
      result[key] = value.filter(isRecord).map((item) => {
        const accordion: RecordValue = { summary: sanitizeInlineHtml(text(item.summary) || '', urls), content: sanitizeInlineHtml(text(item.content) || '', urls), alt: item.alt === true };
        const children = normalizeNestedSections(item.children, urls, options, depth + 1, budget);
        if (children.length) accordion.children = children;
        return accordion;
      }).filter((item) => item.summary && (item.content || Array.isArray(item.children)));
      continue;
    }
    if (key === 'relatedLinks' && Array.isArray(value)) {
      result[key] = value.filter(isRecord).map((item) => ({ text: sanitizePlainText(text(item.text) || '', urls), url: validUrl(item.url, urls) || '' }))
        .filter((item) => item.text && item.url && (inputContains(item.text, sourceText) || item.text === filenameFromUrl(item.url)));
      continue;
    }
    if (key === 'relatedMax') {
      const number = typeof value === 'number' ? value : Number(value);
      if (Number.isFinite(number)) result[key] = Math.max(1, Math.min(10, Math.floor(number)));
      continue;
    }
    if (key === 'videoWidth' && typeof value === 'string' && /^(?:100%|[1-9]\d{0,3})$/.test(value)) {
      result[key] = value;
      continue;
    }
    if (key === 'imageWidth' || key === 'imageHeight') {
      const number = typeof value === 'number' ? value : Number(value);
      if (Number.isFinite(number)) result[key] = Math.max(1, Math.min(5000, Math.floor(number)));
      continue;
    }
    if (key === 'tableRows' || key === 'tableCols') {
      if (typeof value === 'number' && Number.isFinite(value)) result[key] = Math.max(1, Math.min(10, Math.floor(value)));
      continue;
    }
    if (key === 'tableData' && Array.isArray(value)) {
      result[key] = value.slice(0, 10).filter(Array.isArray).map((row) => (row as unknown[]).slice(0, 10).map((cell) => sanitizeInlineHtml(String(cell ?? '').slice(0, 500), urls)));
      continue;
    }
    if (['imageUrl','thumbnailUrl','linkUrl','buttonUrl','downloadFile','audioUrl','videoUrl','videoPoster'].includes(key)) {
      const url = validUrl(value, urls);
      if (url) result[key] = url;
      continue;
    }
    if (key === 'gridUrls' && typeof value === 'string') {
      result[key] = value.split(/\r?\n/).map((url) => validUrl(url, urls)).filter((url): url is string => !!url).join('\n');
      continue;
    }
    if (key === 'youtubeId' && typeof value === 'string' && /^[A-Za-z0-9_-]{11}$/.test(value)) result[key] = value;
  }

  if (type === 'faq' && (!Array.isArray(result.faqItems) || result.faqItems.length < 4)) return null;
  if (type === 'image' && !result.imageUrl && !result.gridUrls) return null;
  if (type === 'table' && (!Array.isArray(result.tableData) || result.tableData.length === 0)) return null;
  if (type === 'heading' && !text(result.content)) return null;
  if (type === 'heading' && result.headingLevel === 'h3' && options.hasH3 === false) return null;
  if (type === 'heading' && ['h4', 'h5', 'h6'].includes(String(result.headingLevel)) && options.hasH4 === false) return null;
  if (type === 'paragraph' && !text(result.content)) return null;
  // Headings are plain-text slots in the exported HTML; never let inline tags such as <code> reach H1–H6.
  if (type === 'heading') result.content = normalizeHeadingText(result.content);
  if (type === 'blockquote') {
    const quote = text(result.content);
    if (!quote) return null;
    /* الاقتباس غير المنسوب مسموح (حكمة أو خلاصة عامة)؛ النسبة لا تُقبل إلا إذا وردت في مدخلات المستخدم. */
    if (text(result.quoteAuthor) && !inputContains(String(result.quoteAuthor), sourceText)) delete result.quoteAuthor;
  }
  if (type === 'list' && (!Array.isArray(result.listItems) || result.listItems.length === 0)) return null;
  if (type === 'steps') {
    if (!Array.isArray(result.steps) || result.steps.length < 3) return null;
    result.steps = result.steps.slice(0, 7);
  }
  if (type === 'keyPoints') {
    if (!Array.isArray(result.items) || result.items.length < 5) return null;
    result.items = result.items.slice(0, 7);
  }
  if (['accordion','accordionGroup'].includes(type) && !text(result.summary) && (!Array.isArray(result.accordions) || result.accordions.length === 0)) return null;
  if (type === 'accordion') {
    const requested = String(result.accordionType || 'ac');
      result.accordionType = options.hasAccordionVariants && ['ac alt','sp','group','blur'].includes(requested) ? requested : 'ac';
  }
  if (type === 'accordionGroup') result.accordionType = 'group';
  if (type === 'code' && !text(result.codeContent)) return null;
  if (type === 'codeTabs' && !['tabHtml','tabCss','tabJs','tabJson'].some((key) => text(result[key]))) return null;
  if (type === 'inlineCode' && !text(result.inlineCode)) return null;
  if (type === 'kbd' && !text(result.kbdText)) return null;
  if (type === 'mark' && !text(result.markText)) return null;
  if (type === 'link' && (!text(result.linkText) || !validUrl(result.linkUrl, urls) || !isSafeExternalHttps(result.linkUrl))) return null;
  if (type === 'button' && (!text(result.buttonText) || !validUrl(result.buttonUrl, urls))) return null;
  if (type === 'downloadBox') {
    const fileUrl = validUrl(result.downloadFile, urls);
    const fileName = text(result.fileName);
    const fileSize = text(result.fileSize);
    const urlFileName = fileUrl ? filenameFromUrl(fileUrl) : undefined;
    const knownName = fileName && (inputContains(fileName, sourceText) || (!!urlFileName && fileName.toLocaleLowerCase() === urlFileName.toLocaleLowerCase()));
    if (!fileUrl || !knownName || !fileSize || !inputContains(fileSize, sourceText)) return null;
  }
  if (type === 'audioPlayer' && !validUrl(result.audioUrl, urls)) return null;
  if (type === 'videoPlayer' && !validUrl(result.videoUrl, urls)) return null;
  if (type === 'relatedManual' && (!Array.isArray(result.relatedLinks) || result.relatedLinks.length === 0)) return null;
  if (type === 'relatedAuto' && !result.relatedMax) result.relatedMax = 6;
  return result;
}

function firstSentence(value: unknown): string {
  const plain = String(value || '').replace(/<[^>]*>/g, ' ').replace(/&(?:nbsp|amp|lt|gt|quot);/g, ' ').replace(/\s+/g, ' ').trim();
  if (!plain) return '';
  return (plain.match(/^.{1,220}?(?:[.!?؟](?:\s|$)|$)/)?.[0] || plain.slice(0, 180)).trim();
}

function ensureRequiredArticleStructure(
  sourceSections: RecordValue[],
  titleValue: unknown,
  descriptionValue: unknown,
  options: ArticleSectionPolicyOptions,
  urls: Set<string>,
): { title: string; metaDescription: string; sections: RecordValue[] } {
  const english = options.language === 'en';
  const sections = sourceSections.filter((section) => !(section.type === 'paragraph' && section.content === REQUIRED_POST_REFERENCE));
  const title = normalizeArticleTitle(titleValue || sections.find((section) => section.type === 'heading' && section.headingLevel === 'h1')?.content || options.topic)
    || (english ? 'Article guide' : 'مقال إرشادي');
  const metaDescription = (sanitizePlainText(text(descriptionValue) || text(sections.find((section) => section.type === 'basics')?.metaDescription) || '', urls)
    || (english ? `A concise guide to ${title} and its main aspects.` : `دليل موجز يوضح موضوع ${title} وأهم جوانبه.`)).slice(0, 180);
  const basics = sections.find((section) => section.type === 'basics') || { type: 'basics', basicsMode: 'all' };
  basics.metaDescription = metaDescription;
  const h1 = sections.find((section) => section.type === 'heading' && section.headingLevel === 'h1') || { type: 'heading', headingLevel: 'h1', content: title };
  h1.content = title;

  const isFaqHeading = (section: RecordValue) => section.type === 'heading' && section.headingLevel === 'h2'
    && /^(?:الأسئلة الشائعة|faq)$/i.test(String(section.content || '').trim());
  const isConclusionHeading = (section: RecordValue) => section.type === 'heading' && section.headingLevel === 'h2'
    && /^(?:خاتمة|الخاتمة|الخلاصة|conclusion)$/i.test(String(section.content || '').trim());
  const firstH2Index = sections.findIndex((section) => section.type === 'heading' && section.headingLevel === 'h2' && !isFaqHeading(section) && !isConclusionHeading(section));
  const prefaceEnd = firstH2Index >= 0 ? firstH2Index : sections.length;
  const preface = sections.slice(0, prefaceEnd);
  const introParagraphs = preface.filter((section) => section.type === 'paragraph' && !/class=["']pRef["']/i.test(String(section.content || ''))).slice(0, 3);
  const additionalIntroParagraphs = preface.filter((section) => section.type === 'paragraph'
    && !/class=["']pRef["']/i.test(String(section.content || '')) && !introParagraphs.includes(section));
  const introFallbacks = english ? [
    `This guide introduces ${title} and answers the main question a reader is likely to have about it.`,
    `It then connects the central idea to the practical details that matter, distinguishing general explanation from points that depend on context.`,
    `The sections below develop these aspects in order, with a concise conclusion and related questions to help readers decide what to explore next.`,
  ] : [
    `يقدّم هذا الدليل موضوع «${title}» ويجيب عن الفكرة الأساسية التي يحتاج القارئ إلى فهمها أولاً.`,
    `ثم يربط المفهوم بجوانبه العملية، مع التمييز بين الشرح العام والتفاصيل التي تختلف باختلاف السياق أو الحالة.`,
    `وتعرض الأقسام التالية المحاور بترتيب مترابط، قبل خلاصة عملية وأسئلة شائعة تساعد على استكمال الفهم.`,
  ];
  while (introParagraphs.length < 3) {
    const index = introParagraphs.length;
    introParagraphs.push({ type: 'paragraph', paragraphStyle: index === 0 ? 'dropcap' : 'normal', content: introFallbacks[index] });
  }
  introParagraphs[0].paragraphStyle = 'dropcap';
  introParagraphs[1].paragraphStyle = 'normal';
  introParagraphs[2].paragraphStyle = 'normal';
  const prefaceExtras = preface.filter((section) => section !== basics && section !== h1
    && !(section.type === 'heading' && section.headingLevel === 'h1')
    && section.type !== 'paragraph'
    && !(section.type === 'paragraph' && /class=["']pRef["']/i.test(String(section.content || ''))));
  const start: RecordValue[] = [basics, h1, ...introParagraphs, ...prefaceExtras];

  const faqHeadingIndex = sections.findIndex(isFaqHeading);
  const faqBlockIndices = sections.map((section, index) => section.type === 'faq' ? index : -1).filter((index) => index >= 0);
  const conclusionHeadingIndex = sections.findIndex(isConclusionHeading);
  const firstFaqIndex = faqHeadingIndex >= 0 ? faqHeadingIndex : (faqBlockIndices[0] ?? -1);
  const bodyStart = firstH2Index >= 0 ? firstH2Index : sections.findIndex((section) => section.type === 'heading' && section.headingLevel === 'h2');
  const bodyEndCandidates = [firstFaqIndex, conclusionHeadingIndex].filter((index) => index >= 0 && (bodyStart < 0 || index > bodyStart));
  const bodyEnd = bodyEndCandidates.length ? Math.min(...bodyEndCandidates) : sections.length;
  let body = bodyStart >= 0 ? sections.slice(bodyStart, bodyEnd) : [];
  body = body.filter((section) => section !== basics && section !== h1 && section.type !== 'faq'
    && !(section.type === 'heading' && (section.headingLevel === 'h1' || isFaqHeading(section) || isConclusionHeading(section)))
    && !(section.type === 'paragraph' && /class=["']pRef["']/i.test(String(section.content || ''))));
  if (!body.some((section) => section.type === 'heading' && section.headingLevel === 'h2')) {
    body = [
      { type: 'heading', headingLevel: 'h2', content: english ? `Understanding ${title}` : `فهم ${title}` },
      { type: 'paragraph', paragraphStyle: 'normal', content: english ? `This section establishes the context for ${title}; use the later details that best match the reader's question.` : `يمهّد هذا القسم لفهم موضوع ${title}، ثم يمكن متابعة التفاصيل الأقرب إلى حاجة القارئ وسؤاله.` },
      ...body,
    ];
  }
  if (additionalIntroParagraphs.length) {
    const firstBodyHeading = body.findIndex((section) => section.type === 'heading' && section.headingLevel === 'h2');
    body.splice(firstBodyHeading + 1, 0, ...additionalIntroParagraphs);
  }

  const firstFaqBlockIndex = faqBlockIndices[0] ?? -1;
  const faqEnd = conclusionHeadingIndex >= 0 ? conclusionHeadingIndex : sections.length;
  const faqRegionStart = firstFaqIndex >= 0 ? firstFaqIndex : -1;
  const faqRegion = faqRegionStart >= 0 ? sections.slice(faqRegionStart, faqEnd) : [];
  const faqIntro = faqHeadingIndex >= 0
    ? sections.slice(faqHeadingIndex + 1, firstFaqBlockIndex >= 0 ? firstFaqBlockIndex : faqEnd).find((section) => section.type === 'paragraph')
    : undefined;
  const faqOutro = firstFaqBlockIndex >= 0
    ? sections.slice(firstFaqBlockIndex + 1, faqEnd).find((section) => section.type === 'paragraph')
    : undefined;
  const faqItems = faqBlockIndices.flatMap((index) => Array.isArray(sections[index].faqItems) ? sections[index].faqItems as RecordValue[] : []).slice(0, 5);
  const faqHeading: RecordValue = { type: 'heading', headingLevel: 'h2', content: english ? 'FAQ' : 'الأسئلة الشائعة' };
  const faqLeadText = english ? `These questions address common points readers may still have about ${title}.` : `تتناول الأسئلة التالية استفسارات مرتبطة بموضوع ${title}، وتكمل المحاور التي عرضها المقال.`;
  const faqTailText = english ? 'Use the answers with the relevant section above, and check an authoritative source when a detail depends on context or may change.' : 'تتكامل هذه الإجابات مع الشرح السابق؛ ارجع إلى القسم الأقرب لسؤالك، وتحقق من المصدر الأولي إذا كانت التفاصيل مرتبطة بسياق متغير.';
  const groups: Array<{ heading: RecordValue; children: RecordValue[] }> = [];
  let leading: RecordValue[] = [];
  for (const section of body) {
    if (section.type === 'heading' && section.headingLevel === 'h2') groups.push({ heading: section, children: [] });
    else if (groups.length) groups[groups.length - 1].children.push(section);
    else leading.push(section);
  }
  if (groups.length && leading.length) groups[0].children.unshift(...leading);
  const fallbackQuestionTemplates = english
    ? [`What should readers understand first about ${title}?`, `Which details about ${title} depend on context?`, `How can readers apply the ideas in this article about ${title}?`, `Where should readers verify changing information about ${title}?`]
    : [`ما الفكرة الأساسية التي ينبغي فهمها عن «${title}»؟`, `ما التفاصيل التي قد تختلف بحسب سياق «${title}»؟`, `كيف يمكن الاستفادة من الأفكار الواردة عن «${title}»؟`, `متى ينبغي التحقق من المعلومات المتعلقة بـ«${title}»؟`];
  const fallbackAnswers = groups.map((group) => firstSentence(group.children.find((section) => section.type === 'paragraph')?.content)).filter(Boolean);
  while (faqItems.length < 4) {
    const index = faqItems.length;
    const answer = fallbackAnswers[index % Math.max(1, fallbackAnswers.length)]
      || (english ? `The answer depends on the reader's goal and the context described in the relevant section about ${title}.` : `تعتمد الإجابة على هدف القارئ والسياق الموضح في القسم المرتبط بموضوع ${title}.`);
    faqItems.push({ question: fallbackQuestionTemplates[index], answer });
  }
  const faq: RecordValue = { type: 'faq', faqItems };
  const faqExtras = faqRegion.filter((section) => section.type !== 'faq'
    && !(section.type === 'heading' && isFaqHeading(section))
    && section !== faqIntro && section !== faqOutro);

  const conclusionHeadingSource = conclusionHeadingIndex >= 0 ? sections[conclusionHeadingIndex] : undefined;
  const conclusionHeading: RecordValue = { type: 'heading', headingLevel: 'h2', content: english ? 'Conclusion' : 'خاتمة' };
  if (conclusionHeadingSource) conclusionHeading.content = conclusionHeadingSource.content;
  const conclusionStart = conclusionHeadingIndex >= 0 ? conclusionHeadingIndex + 1 : faqEnd;
  const referenceIndex = sections.findIndex((section) => section.type === 'paragraph' && (section.content === REQUIRED_POST_REFERENCE || /class=["']pRef["']/i.test(String(section.content || ''))));
  const conclusionEnd = referenceIndex >= 0 && referenceIndex >= conclusionStart ? referenceIndex : sections.length;
  const conclusionContent = sections.slice(conclusionStart, conclusionEnd).filter((section) => section.type !== 'faq'
    && !(section.type === 'heading' && (section.headingLevel === 'h1' || section.headingLevel === 'h2'))
    && !(section.type === 'paragraph' && /class=["']pRef["']/i.test(String(section.content || ''))));
  const conclusionParagraphs = conclusionContent.filter((section) => section.type === 'paragraph' && !/class=["']note\b/i.test(String(section.content || '')));
  const conclusionFallbacks = english ? [
    `In summary, the article has connected the main aspects of ${title} to the reader's question and context.`,
    'A useful next step is to verify any situation-specific or changing detail against a primary source before acting on it.',
  ] : [
    `في المحصلة، ربط المقال الجوانب الأساسية لموضوع ${title} بحاجة القارئ والسياق الذي ينطبق عليه.`,
    'والخطوة العملية هي مراجعة ما يتغير باختلاف الحالة من مصدر أولي موثوق قبل اتخاذ قرار أو تعميم النتيجة.',
  ];
  while (conclusionParagraphs.length < 2) {
    const index = conclusionParagraphs.length;
    const paragraph = { type: 'paragraph', paragraphStyle: 'normal', content: conclusionFallbacks[index] };
    conclusionParagraphs.push(paragraph);
    conclusionContent.push(paragraph);
  }
  const reference = referenceIndex >= 0 ? sections[referenceIndex] : { type: 'paragraph', paragraphStyle: 'normal', content: REQUIRED_POST_REFERENCE };
  const postConclusionExtras = referenceIndex >= 0 ? sections.slice(referenceIndex + 1).filter((section) => section.type !== 'paragraph' || section.content !== REQUIRED_POST_REFERENCE) : [];
  return {
    title,
    metaDescription,
    sections: [
      ...start,
      ...body,
      ...faqExtras.filter((section) => section.type !== 'heading' || !isConclusionHeading(section)),
      faqHeading,
      faqIntro || { type: 'paragraph', paragraphStyle: 'normal', content: faqLeadText },
      faq,
      faqOutro || { type: 'paragraph', paragraphStyle: 'normal', content: faqTailText },
      conclusionHeading,
      ...conclusionContent,
      ...postConclusionExtras,
      reference,
    ],
  };
}

/** أسماء شائعة يخرجها بعض النماذج بدل أسماء الأنواع المعتمدة. */
const SECTION_TYPE_ALIASES: Record<string, string> = {
  h1: 'heading', h2: 'heading', h3: 'heading', h4: 'heading', h5: 'heading', h6: 'heading',
  title: 'heading', header: 'heading', subheading: 'heading',
  text: 'paragraph', p: 'paragraph', body: 'paragraph',
  quote: 'blockquote', quotation: 'blockquote',
  bullets: 'list', ul: 'list', ol: 'list', orderedlist: 'list', unorderedlist: 'list',
  faqsection: 'faq', questions: 'faq',
  notes: 'note', tip: 'note',
  callout: 'alert', warning: 'alert',
  codeblock: 'code', pre: 'code',
  points: 'keyPoints', keypoints: 'keyPoints', highlights: 'keyPoints',
  toclist: 'toc', tableofcontents: 'toc',
};

/** Strip unrequested or unsupported article blocks after any provider returns JSON. */
export function normalizeArticleSections(data: unknown, options: ArticleSectionPolicyOptions = {}): NormalizedArticleOutput | null {
  if (!isRecord(data) || !Array.isArray(data.sections)) return null;
  const effectiveOptions: ArticleSectionPolicyOptions = options;
  const urls = userUrls(options);
  const allowed = allowedSectionTypes(effectiveOptions, urls);
  const sections = data.sections.flatMap((candidate) => {
    if (!isRecord(candidate) || typeof candidate.type !== 'string') return [];
    const originalType = candidate.type.trim();
    const rawType = originalType.toLocaleLowerCase();
    const alias = SECTION_FIELDS[originalType] ? originalType : (SECTION_TYPE_ALIASES[rawType] || rawType);
    const type = SECTION_FIELDS[alias] ? alias : '';
    if (!type) return [];
    const normalized: RecordValue = { ...candidate, type };
    if (type === 'heading' && !normalized.headingLevel && /^h[1-6]$/.test(rawType)) normalized.headingLevel = rawType;
    if (!allowed.has(type)) return [];
    const section = copyKnownFields(normalized, type, urls, effectiveOptions);
    return section ? [section] : [];
  });
  let title = normalizeArticleTitle(data.title || sections.find((section) => section.type === 'heading' && section.headingLevel === 'h1')?.content) || '';
  let metaDescription = text(data.metaDescription) || sections.find((section) => section.type === 'basics')?.metaDescription as string || '';
  let outputSections = sections;
  if (options.enforceRequiredStructure) {
    const completed = ensureRequiredArticleStructure(sections, title, metaDescription, options, urls);
    title = completed.title;
    metaDescription = completed.metaDescription;
    outputSections = completed.sections;
  }
  const tags = Array.isArray(data.tags) ? [...new Set(data.tags.map(text).filter((tag): tag is string => !!tag))].slice(0, 12) : [];
  const analysis = analyzeArticleSections(outputSections, { keyword: options.mainKeyword || '', title, metaDescription });
  return { title, metaDescription, tags, sections: outputSections, ...analysis, htmlReady: '' };
}
