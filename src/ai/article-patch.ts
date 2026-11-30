export type ArticlePatchOperation =
  | { op: 'replace'; targetHtml: string; replacementHtml: string }
  | { op: 'delete'; targetHtml: string }
  | { op: 'insertBefore' | 'insertAfter'; targetHtml: string; html: string }
  | { op: 'prepend' | 'append'; html: string };

export interface ArticlePatchResult {
  html: string;
  operationCount: number;
}

const MAX_OPERATIONS = 12;
const MAX_PATCH_HTML_LENGTH = 60_000;
const MAX_RESULT_HTML_LENGTH = 100_000;

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function requiredText(value: unknown, field: string): string {
  if (typeof value !== 'string' || !value.trim()) {
    throw new Error(`قيمة ${field} مفقودة أو فارغة.`);
  }
  if (value.length > MAX_PATCH_HTML_LENGTH) {
    throw new Error(`قيمة ${field} أطول من الحد المسموح للتعديل الآمن.`);
  }
  return value;
}

function findUniqueRange(source: string, target: string): number {
  const first = source.indexOf(target);
  if (first < 0) throw new Error('مقتطف التعديل لا يطابق المقال الحالي حرفياً؛ لم يُطبّق أي تغيير.');
  if (source.indexOf(target, first + target.length) >= 0) {
    throw new Error('مقتطف التعديل يتكرر في المقال؛ حدّد موضعاً أدق لتجنب تعديل المكان الخطأ.');
  }
  return first;
}

/** Apply exact, unique HTML patches. The input string is never mutated on failure. */
export function applyArticlePatchOperations(baseHtml: string, value: unknown): ArticlePatchResult {
  if (typeof baseHtml !== 'string') throw new Error('محتوى المقال غير صالح.');
  if (baseHtml.length > MAX_RESULT_HTML_LENGTH) throw new Error('المقال طويل جداً للتعديل الآمن بهذه الطريقة.');
  if (!Array.isArray(value)) throw new Error('صيغة رقع التعديل غير صالحة.');
  if (value.length > MAX_OPERATIONS) throw new Error(`تجاوزت التعديلات الحد الأقصى (${MAX_OPERATIONS}).`);

  let html = baseHtml;
  for (const item of value) {
    if (!isRecord(item) || typeof item.op !== 'string') throw new Error('إحدى رقع التعديل لا تتبع المخطط المطلوب.');
    const op = item.op;

    if (op === 'append' || op === 'prepend') {
      const fragment = requiredText(item.html, 'html');
      html = op === 'append' ? html + fragment : fragment + html;
    } else if (op === 'replace' || op === 'delete' || op === 'insertBefore' || op === 'insertAfter') {
      const target = requiredText(item.targetHtml, 'targetHtml');
      const index = findUniqueRange(html, target);
      const after = index + target.length;
      if (op === 'delete') {
        html = html.slice(0, index) + html.slice(after);
      } else if (op === 'replace') {
        const replacement = requiredText(item.replacementHtml, 'replacementHtml');
        html = html.slice(0, index) + replacement + html.slice(after);
      } else {
        const fragment = requiredText(item.html, 'html');
        html = op === 'insertBefore'
          ? html.slice(0, index) + fragment + html.slice(index)
          : html.slice(0, after) + fragment + html.slice(after);
      }
    } else {
      throw new Error(`نوع رقعة غير مدعوم: ${op}`);
    }

    if (html.length > MAX_RESULT_HTML_LENGTH) throw new Error('نتيجة التعديل أطول من الحد المسموح؛ لم يُطبّق أي تغيير.');
  }

  if (html === baseHtml) throw new Error('لم ينتج عن الرقع تغيير فعلي في المقال.');
  return { html, operationCount: value.length };
}

export function normalizeArticlePatchOperations(value: unknown, sanitize: (html: string) => string): ArticlePatchOperation[] {
  if (!Array.isArray(value)) throw new Error('لم يُرجع النموذج قائمة رقع تعديل صالحة.');
  if (value.length > MAX_OPERATIONS) throw new Error(`تجاوزت التعديلات الحد الأقصى (${MAX_OPERATIONS}).`);
  return value.map((item): ArticlePatchOperation => {
    if (!isRecord(item) || typeof item.op !== 'string') throw new Error('إحدى رقع التعديل لا تتبع المخطط المطلوب.');
    const op = item.op;
    if (op === 'append' || op === 'prepend') return { op, html: sanitize(requiredText(item.html, 'html')) };
    if (op === 'delete') return { op, targetHtml: requiredText(item.targetHtml, 'targetHtml') };
    if (op === 'replace') return {
      op,
      targetHtml: requiredText(item.targetHtml, 'targetHtml'),
      replacementHtml: sanitize(requiredText(item.replacementHtml, 'replacementHtml')),
    };
    if (op === 'insertBefore' || op === 'insertAfter') return {
      op,
      targetHtml: requiredText(item.targetHtml, 'targetHtml'),
      html: sanitize(requiredText(item.html, 'html')),
    };
    throw new Error(`نوع رقعة غير مدعوم: ${op}`);
  });
}
