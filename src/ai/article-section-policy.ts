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
  accordion: ['type', 'summary', 'content', 'accordionType', 'accordions'],
  accordionGroup: ['type', 'summary', 'content', 'accordionType', 'accordions'],
  faq: ['type', 'faqItems'],
  spoiler: ['type', 'summary', 'content', 'accordionType', 'spoilerBlurText'],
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
const REQUIRED_OPENING_NOTE = 'تم إعداد هذا المقال عبر ModWeeb AI باستخدام تقنيات توليد المحتوى الحديثة مع التركيز على الوضوح والدقة.';
const REQUIRED_POST_REFERENCE = "<!--[ Post Reference paragraph ]--><p class='pRef'>المصدر: ModWeeb<br>تم إعداد وتنسيق المقال عبر ModWeeb AI</p>";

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

function sanitizeInlineHtml(value: string, urls: Set<string>): string {
  if (value === REQUIRED_POST_REFERENCE) return value;
  const input = value.replace(/<(script|style|iframe|object|embed|form)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, '');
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
  const types = new Set(['basics', 'heading', 'paragraph', 'toc', 'steps', 'accordion', 'faq']);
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

function copyKnownFields(section: RecordValue, type: string, urls: Set<string>, options: ArticleSectionPolicyOptions): RecordValue | null {
  const result: RecordValue = { type };
  const sourceText = inputText(options);
  for (const key of SECTION_FIELDS[type]) {
    if (key === 'type' || section[key] === undefined) continue;
    const value = section[key];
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
        result[key] = type === 'paragraph' && key === 'content' && value === REQUIRED_POST_REFERENCE
          ? REQUIRED_POST_REFERENCE
          : type === 'note' && key === 'content' && value === REQUIRED_OPENING_NOTE
            ? REQUIRED_OPENING_NOTE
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
      result[key] = value.filter(isRecord).map((item) => ({ question: sanitizeInlineHtml(text(item.question) || '', urls), answer: sanitizeInlineHtml(text(item.answer) || '', urls) })).filter((item) => item.question && item.answer).slice(0, 5);
      continue;
    }
    if (key === 'tocManualItems' && Array.isArray(value)) {
      result[key] = value.filter(isRecord).map((item) => ({ text: sanitizePlainText(text(item.text) || '', urls), id: text(item.id) || '' })).filter((item) => item.text);
      continue;
    }
    if (key === 'accordions' && Array.isArray(value)) {
      result[key] = value.filter(isRecord).map((item) => ({ summary: sanitizeInlineHtml(text(item.summary) || '', urls), content: sanitizeInlineHtml(text(item.content) || '', urls), alt: item.alt === true })).filter((item) => item.summary && item.content);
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
  if (type === 'note' && result.content === REQUIRED_OPENING_NOTE) result.noteStyle = 'info';
  if (type === 'image' && !result.imageUrl && !result.gridUrls) return null;
  if (type === 'table' && (!Array.isArray(result.tableData) || result.tableData.length === 0)) return null;
  if (type === 'heading' && !text(result.content)) return null;
  if (type === 'heading' && result.headingLevel === 'h3' && options.hasH3 === false) return null;
  if (type === 'heading' && ['h4', 'h5', 'h6'].includes(String(result.headingLevel)) && options.hasH4 === false) return null;
  if (type === 'paragraph' && !text(result.content)) return null;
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

function requiredPlainText(value: unknown, urls: Set<string>, fallback: string): string {
  return (sanitizePlainText(text(value) || '', urls) || fallback).slice(0, 180);
}

function firstSentence(value: unknown): string {
  const plain = String(value || '').replace(/<[^>]*>/g, ' ').replace(/&(?:nbsp|amp|lt|gt|quot);/g, ' ').replace(/\s+/g, ' ').trim();
  if (!plain) return '';
  return (plain.match(/^.{1,220}?(?:[.!?؟](?:\s|$)|$)/)?.[0] || plain.slice(0, 180)).trim();
}

function ensureInlineTag(value: string, tagName: 'b' | 'em' | 'mark'): string {
  if (new RegExp(`<${tagName}(?:\\s|>)`, 'i').test(value)) return value;
  let changed = false;
  return value.replace(/<[^>]*>|[^<]+/g, (token) => {
    if (changed || token.startsWith('<') || !token.trim()) return token;
    const updated = token.replace(/(\S+(?:\s+\S+){0,2})/, `<${tagName}>$1</${tagName}>`);
    if (updated !== token) changed = true;
    return updated;
  });
}

function ensureRequiredArticleStructure(
  sourceSections: RecordValue[],
  titleValue: unknown,
  descriptionValue: unknown,
  options: ArticleSectionPolicyOptions,
  urls: Set<string>,
): { title: string; metaDescription: string; sections: RecordValue[] } {
  const english = options.language === 'en';
  const sections = sourceSections.filter((section) => section.type !== 'toc');
  const title = requiredPlainText(titleValue || sections.find((section) => section.type === 'heading' && section.headingLevel === 'h1')?.content, urls, requiredPlainText(options.topic, urls, english ? 'Article guide' : 'مقال إرشادي'));
  const metaDescription = requiredPlainText(descriptionValue || sections.find((section) => section.type === 'basics')?.metaDescription, urls, english ? `A concise guide to ${title} and its most important considerations.` : `دليل موجز يشرح ${title} ويوضح أهم النقاط المرتبطة به.`);
  const basics = sections.find((section) => section.type === 'basics') || { type: 'basics', basicsMode: 'all' };
  basics.metaDescription = metaDescription;
  const h1 = sections.find((section) => section.type === 'heading' && section.headingLevel === 'h1') || { type: 'heading', headingLevel: 'h1', content: title };
  h1.content = title;
  const openingNote = sections.find((section) => section.type === 'note' && section.content === REQUIRED_OPENING_NOTE)
    || { type: 'note', noteStyle: 'info', content: REQUIRED_OPENING_NOTE };
  openingNote.noteStyle = 'info';

  const firstH2Index = sections.findIndex((section) => section.type === 'heading' && section.headingLevel === 'h2'
    && !/^(?:الأسئلة الشائعة|faq|خاتمة|conclusion)$/i.test(String(section.content || '').trim()));
  const preface = firstH2Index >= 0 ? sections.slice(0, firstH2Index) : sections;
  const introParagraphs = preface.filter((section) => section.type === 'paragraph' && section.content !== REQUIRED_POST_REFERENCE).slice(0, 2);
  const introFallbacks = [
    english ? `This article introduces ${title}, explains its central idea, and then examines the main aspects readers need to understand the subject clearly.` : `يتناول هذا المقال موضوع «${title}» بطريقة منظمة، فيبدأ بتوضيح الفكرة الأساسية ثم ينتقل إلى أهم جوانبها وما يحتاج القارئ إلى معرفته لفهمها.`,
    english ? `Connecting the details to their context makes the topic easier to assess; the following sections present the key points while distinguishing general guidance from details that require specific verification.` : `يساعد ربط التفاصيل بسياقها على تكوين صورة أوضح عن الموضوع؛ لذلك تعرض الأقسام التالية النقاط الرئيسية بأسلوب عملي، مع تجنب التعميم فيما يحتاج إلى تحقق خاص.`,
  ];
  while (introParagraphs.length < 2) {
    const index = introParagraphs.length;
    introParagraphs.push({ type: 'paragraph', paragraphStyle: index === 0 ? 'dropcap' : 'normal', content: introFallbacks[index] });
  }
  introParagraphs[0].paragraphStyle = 'dropcap';
  introParagraphs[1].paragraphStyle = 'normal';
  const extras = preface.filter((section) => section.type !== 'basics'
    && !(section.type === 'heading' && section.headingLevel === 'h1')
    && !(section.type === 'note' && section.content === REQUIRED_OPENING_NOTE)
    && !(section.type === 'paragraph' && section.content !== REQUIRED_POST_REFERENCE));
  const start: RecordValue[] = [basics, h1, openingNote, ...introParagraphs];
  const keyPoints = extras.filter((section) => section.type === 'keyPoints');
  const otherExtras = extras.filter((section) => section.type !== 'keyPoints' && section.type !== 'faq');
  start.push(...keyPoints, ...otherExtras);

  let body = firstH2Index >= 0 ? sections.slice(firstH2Index) : [];
  body = body.filter((section) => section.type !== 'basics' && section.type !== 'faq'
    && !(section.type === 'heading' && (section.headingLevel === 'h1'
      || /^(?:الأسئلة الشائعة|faq|خاتمة|conclusion)$/i.test(String(section.content || '').trim())))
    && !(section.type === 'paragraph' && (section.content === REQUIRED_POST_REFERENCE || /class=["']pRef["']/.test(String(section.content || '')))));
  if (!body.some((section) => section.type === 'heading' && section.headingLevel === 'h2')) {
    body.unshift({ type: 'heading', headingLevel: 'h2', content: english ? `Overview of ${title}` : `نظرة عامة حول ${title}` }, {
      type: 'paragraph', paragraphStyle: 'normal', content: english ? `This section outlines the central idea of ${title} and leaves details that require additional evidence tied to appropriate sources.` : `يعرض هذا القسم الفكرة الأساسية المرتبطة بموضوع ${title}، مع إبقاء التفاصيل التي تحتاج إلى معلومات إضافية مرتبطة بمصادرها المناسبة.`
    });
  }

  const groups: Array<{ heading: RecordValue; children: RecordValue[] }> = [];
  let leading: RecordValue[] = [];
  for (const section of body) {
    if (section.type === 'heading' && section.headingLevel === 'h2') groups.push({ heading: section, children: [] });
    else if (groups.length) groups[groups.length - 1].children.push(section);
    else leading.push(section);
  }
  if (leading.length) groups[0].children.unshift(...leading);

  const allBody = groups.flatMap((group) => [group.heading, ...group.children]);
  const faqExisting = sourceSections.find((section) => section.type === 'faq');
  const faqItems = Array.isArray(faqExisting?.faqItems) ? faqExisting.faqItems.slice(0, 5) as RecordValue[] : [];
  const leadSummary = firstSentence(groups[0]?.children.find((section) => section.type === 'paragraph')?.content) || (english ? `The article outlines the main points about ${title}.` : `يعرض المقال أهم ما يتصل بموضوع ${title}.`);
  const faqFallbacks = [
    { question: english ? `What is ${title}?` : `ما المقصود بـ «${title}»؟`, answer: english ? `${leadSummary} Details vary by context, so consult an authoritative source when you need current or specialized information.` : `${leadSummary} وتختلف التفاصيل بحسب السياق، لذا يُستحسن الرجوع إلى المرجع الرسمي عند الحاجة إلى معلومة تخصصية أو محدثة.` },
    { question: english ? `How can I start learning about ${title}?` : `كيف أبدأ بفهم ${title}؟`, answer: english ? `Begin by identifying the question or goal you have, then review the sections that address it. Compare the information with your context before applying a recommendation.` : `ابدأ بتحديد السؤال أو الهدف الذي تبحث عنه، ثم راجع الأقسام المرتبطة به في المقال. قارن المعلومات بسياقك قبل تطبيق أي توصية.` },
    { question: english ? `What should I consider when evaluating ${title}?` : `ما أهم ما ينبغي الانتباه إليه عند تناول ${title}؟`, answer: english ? `Separate claims supported by reliable sources from general conclusions, and verify details that may change over time or vary by situation.` : `ميّز بين الحقائق الواردة في مصدر موثوق والاستنتاجات العامة، وتحقق من التفاصيل التي قد تتغير بمرور الوقت أو باختلاف الحالة.` },
    { question: english ? `When should I verify information about ${title}?` : `متى أحتاج إلى التحقق من معلومات ${title}؟`, answer: english ? `Verify information whenever a decision depends on a date, version, price, or changing requirement. Prefer a primary or official source and avoid relying on outdated information for important decisions.` : `تحقق منها كلما ارتبط القرار بتاريخ أو إصدار أو سعر أو شرط متغير. استخدم مصدراً أولياً أو رسمياً، ولا تعتمد على معلومة قديمة عند اتخاذ قرار مهم.` },
  ];
  while (faqItems.length < 4) faqItems.push(faqFallbacks[faqItems.length]);
  const faq: RecordValue = { type: 'faq', faqItems };

  const conclusionHeading = sourceSections.find((section) => section.type === 'heading' && section.headingLevel === 'h2'
    && /^(?:خاتمة|conclusion)$/i.test(String(section.content || '').trim()));
  const conclusionStart = conclusionHeading ? sourceSections.indexOf(conclusionHeading) : -1;
  const existingConclusionParagraph = conclusionStart >= 0
    ? sourceSections.slice(conclusionStart + 1).find((section) => section.type === 'paragraph' && !/class=["']pRef["']/.test(String(section.content || '')) && !/class=["']note["']/.test(String(section.content || '')))
    : undefined;
  const conclusionText = existingConclusionParagraph?.content || (english
    ? `In summary, understanding ${title} in context helps readers form a clearer view and choose suitable next steps. Verify details with authoritative sources whenever accuracy or current information matters.`
    : `في النهاية، يساعد فهم ${title} من خلال جوانبه الأساسية على تكوين رؤية أكثر وضوحاً واتخاذ خطوات مناسبة للسياق. راجع التفاصيل ذات الصلة، واستند إلى مصادر موثوقة عندما يتطلب الأمر معلومات دقيقة أو حديثة.`);
  const conclusionNote = sourceSections.find((section) => section.type === 'paragraph' && /class=["']note["']/.test(String(section.content || '')))
    || { type: 'paragraph', paragraphStyle: 'normal', content: english ? `<p class='note'><b>Note!</b><br/>Check that the details are relevant to your situation before relying on them.</p>` : `<p class='note'><b>ملاحظة!</b><br/>تحقق من ملاءمة المعلومات والتفاصيل لموضوعك قبل الاعتماد عليها.</p>` };

  let hasH3 = allBody.some((section) => section.type === 'heading' && section.headingLevel === 'h3');
  let hasList = allBody.some((section) => section.type === 'list');
  let hasSteps = allBody.some((section) => section.type === 'steps');
  let hasBlur = allBody.some((section) => section.type === 'spoiler' && section.accordionType === 'blur');
  const processedGroups = groups.map((group, index) => {
    let children = group.children.filter((section) => !['accordion', 'accordionGroup'].includes(String(section.type)));
    if (!children.some((section) => section.type === 'paragraph')) {
      children.unshift({ type: 'paragraph', paragraphStyle: 'normal', content: english ? `This section focuses on ${requiredPlainText(group.heading.content, urls, title)} and places its details within the broader context of the article.` : `يركز هذا القسم على ${requiredPlainText(group.heading.content, urls, title)}، وتُقرأ تفاصيله ضمن سياق الموضوع وما يقدمه من معلومات.` });
    }
    const mainParagraph = children.find((section) => section.type === 'paragraph');
    if (!hasH3) {
      const h3Title = `تفاصيل ${requiredPlainText(group.heading.content, urls, title)}`;
      children.unshift({ type: 'heading', headingLevel: 'h3', content: h3Title });
      hasH3 = true;
    }
    if (mainParagraph && index === 0) {
      let formatted = String(mainParagraph.content || '');
      formatted = ensureInlineTag(formatted, 'b');
      formatted = ensureInlineTag(formatted, 'em');
      formatted = ensureInlineTag(formatted, 'mark');
      mainParagraph.content = formatted;
    }
    if (!children.some((section) => section.type === 'note' || section.type === 'alert')) {
      children.push(index % 2 === 0
        ? { type: 'note', noteStyle: 'info', noteTitle: english ? 'Context' : 'معلومة', content: english ? 'Interpret this point in context and verify its details before applying it to other cases.' : 'اربط هذه النقطة بسياق الموضوع، وراجع تفاصيلها قبل تعميمها على حالات أخرى.' }
        : { type: 'alert', alertStyle: 'tip', alertTitle: english ? 'Tip' : 'نصيحة', content: english ? 'Apply this idea only where it fits the situation discussed in this section.' : 'استفد من هذه الفكرة بما يلائم الحالة التي يناقشها القسم.' });
    }
    if (!children.some((section) => section.type === 'blockquote')) {
      const quote = firstSentence(mainParagraph?.content) || requiredPlainText(group.heading.content, urls, title);
      children.push({ type: 'blockquote', quoteStyle: 's2', content: quote });
    } else {
      const quote = children.find((section) => section.type === 'blockquote')!;
      quote.quoteStyle = 's2';
      delete quote.quoteAuthor;
    }
    if (!hasList && index === 0) {
      children.push({ type: 'list', listStyle: 's1', listItems: [
        english ? `Identify the main idea in “${requiredPlainText(group.heading.content, urls, title)}.”` : `حدد الفكرة التي يعالجها قسم «${requiredPlainText(group.heading.content, urls, title)}».`,
        english ? 'Review the available information and note what needs further verification.' : 'راجع المعلومات المتاحة وحدد ما يحتاج إلى تحقق إضافي.',
        english ? 'Connect the result to the article’s goal and the reader’s context.' : 'اربط النتيجة بهدف المقال وسياق القارئ.'
      ] });
      hasList = true;
    }
    if (!hasSteps && index === 0) {
      const steps: RecordValue = { type: 'steps', steps: [
        `حدد الهدف المرتبط بموضوع «${requiredPlainText(group.heading.content, urls, title)}».`,
        'راجع الخطوات أو المعلومات ذات الصلة وتأكد من ملاءمتها للسياق.',
        'طبّق ما يناسب الحالة، ثم راجع النتيجة قبل تعميمها.'
      ] };
      const indentIndex = children.findIndex((section) => section.type === 'paragraph' && section.paragraphStyle === 'indent');
      const lastParagraphIndex = children.map((section) => section.type).lastIndexOf('paragraph');
      children.splice(indentIndex >= 0 ? indentIndex + 1 : lastParagraphIndex + 1, 0, steps);
      hasSteps = true;
    }
    if (!hasBlur && index === 0) {
      children.push({ type: 'spoiler', accordionType: 'blur', spoilerBlurText: english ? 'Additional context: review this idea before applying it.' : 'معلومة إضافية: راجع سياق هذه الفكرة قبل تطبيقها.' });
      hasBlur = true;
    }
    const accordion = group.children.find((section) => section.type === 'accordion') || {
      type: 'accordion', summary: english ? `More about ${requiredPlainText(group.heading.content, urls, title)}` : `تفصيل إضافي: ${requiredPlainText(group.heading.content, urls, title)}`,
      content: english ? 'This note connects the section to the rest of the article without introducing a separate unsupported claim.' : 'هذه المعلومة التوضيحية تساعد على ربط القسم ببقية المقال، ولا تضيف ادعاءً مستقلاً عن محتواه.'
    };
    accordion.type = 'accordion';
    accordion.accordionType = accordion.accordionType === 'ac alt' ? 'ac alt' : 'ac';
    if (!text(accordion.summary)) accordion.summary = english ? `Related detail: ${requiredPlainText(group.heading.content, urls, title)}` : `معلومة مرتبطة بـ ${requiredPlainText(group.heading.content, urls, title)}`;
    if (!text(accordion.content)) accordion.content = english ? 'Review this section and its context when applying the information.' : 'راجع سياق هذا القسم والنقاط الواردة فيه عند تطبيق المعلومات.';
    return [group.heading, ...children, accordion];
  });

  const reference = { type: 'paragraph', paragraphStyle: 'normal', content: REQUIRED_POST_REFERENCE };
  return {
    title,
    metaDescription,
    sections: [
      ...start,
      ...processedGroups.flat(),
      { type: 'heading', headingLevel: 'h2', content: options.language === 'en' ? 'FAQ' : 'الأسئلة الشائعة' },
      { type: 'paragraph', paragraphStyle: 'normal', content: english ? `The following answers address common questions about ${title} and clarify what to consider in different situations.` : `فيما يلي إجابات موجزة عن أسئلة شائعة حول ${title}، تساعد على توضيح الفكرة وتحديد ما ينبغي مراجعته بحسب الحالة.` },
      faq,
      { type: 'paragraph', paragraphStyle: 'normal', content: english ? 'These answers complement the earlier explanation; revisit the relevant section and consult primary sources when needed.' : 'تتكامل هذه الإجابات مع الشرح السابق؛ ارجع إلى القسم الأقرب لسؤالك، وتحقق من المصادر الأولية عندما تتطلب المسألة ذلك.' },
      { type: 'heading', headingLevel: 'h2', content: options.language === 'en' ? 'Conclusion' : 'خاتمة' },
      { type: 'paragraph', paragraphStyle: 'normal', content: sanitizeInlineHtml(String(conclusionText), urls) },
      conclusionNote,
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
  const effectiveOptions: ArticleSectionPolicyOptions = options.enforceRequiredStructure ? {
    ...options,
    hasH3: true,
    hasLists: true,
    hasInstructions: true,
    hasQuotes: true,
    hasNotes: true,
    hasAlerts: true,
    hasBlur: true,
    hasMark: true,
    hasAccordionVariants: true,
    hasCode: true,
  } : options;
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
    const isRequiredOpeningNote = type === 'note' && normalized.content === REQUIRED_OPENING_NOTE;
    if (!allowed.has(type) && !isRequiredOpeningNote) return [];
    const section = copyKnownFields(normalized, type, urls, effectiveOptions);
    return section ? [section] : [];
  });
  let title = text(data.title) || '';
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
