import type { WorkerAIRequest } from '../main';

export interface WorkerAIClient {
  configured: boolean;
  manusConfigured: boolean | null;
  baseUrl: string | null;
  generate(request: WorkerAIRequest): Promise<string>;
  generateManus(request: WorkerAIRequest): Promise<string>;
  adminStatus(): Promise<{
    authenticated: boolean;
    email: string;
    manusConfigured: boolean;
    providerConfigured: boolean;
    modelConfigured: boolean;
    settingsReady: boolean;
    allowedModels: string[];
    currentModel: string;
  }>;
  saveModel(model: string): Promise<void>;
}

const configuredUrl = String(import.meta.env.VITE_WORKER_URL || '').trim();
const baseUrl = configuredUrl ? configuredUrl.replace(/\/+$/, '') : '';
const configured = /^https:\/\//i.test(baseUrl);
const MANUS_POLL_INTERVAL_MS = 4_000;
const MANUS_TASK_TIMEOUT_MS = 15 * 60_000;
let manusConfigured: boolean | null = null;

async function request(path: string, init: RequestInit): Promise<unknown> {
  if (!configured) throw new Error('الخادم الآمن غير مضبوط في إعدادات البناء بعد.');
  let response: Response;
  try {
    response = await fetch(`${baseUrl}${path}`, {
      ...init,
      credentials: 'include',
      headers: { ...(init.body ? { 'Content-Type': 'text/plain;charset=UTF-8' } : {}), ...(init.headers || {}) },
    });
  } catch {
    throw new Error('تعذر الاتصال بالخادم الآمن. تحقق من إعداد Cloudflare Access وCORS والاتصال.');
  }
  let data: Record<string, unknown> = {};
  try { data = await response.json() as Record<string, unknown>; } catch { /* generic message below */ }
  if (!response.ok) {
    const errors: Record<string, string> = {
      unauthorized: 'سجّل الدخول بحساب المالك عبر Cloudflare Access ثم أعد المحاولة.',
      origin_not_allowed: 'عنوان هذه الصفحة غير مسموح به في إعداد الخادم.',
      invalid_request: 'رفض الخادم الطلب بسبب صيغة غير صالحة أو طول يتجاوز الحد؛ قلّل التعليمات الإضافية ثم أعد المحاولة.',
      rate_limited: 'تم تجاوز حد الطلبات المؤقت. انتظر قليلاً ثم حاول مجدداً.',
      provider_not_configured: 'مسار API العام غير مهيأ لغياب مفتاح المزوّد. لتوليد المقال عبر Manus، اختر Manus Lite في «طريقة التوليد»؛ لا يلزم مفتاح مزوّد لهذا الخيار.',
      service_not_configured: 'لم تكتمل إعدادات خدمة الذكاء الاصطناعي بعد.',
      upstream_error: 'تعذر إكمال الطلب لدى مزود الذكاء الاصطناعي.',
      generation_failed: 'تعذر توليد المحتوى حالياً.',
      model_not_allowed: 'النموذج المطلوب غير مسموح به على الخادم.',
      manus_not_configured: 'خدمة Manus Lite غير مهيأة. أضف MANUS_API_KEY كسرّ في Cloudflare Worker ثم أعد التحقق.',
      manus_auth_failed: 'رفض Manus المفتاح السري؛ تحقق من صلاحية MANUS_API_KEY في Cloudflare Worker.',
      manus_rate_limited: 'حد Manus المؤقت للطلبات مكتمل. انتظر قليلاً ثم حاول مجدداً.',
      manus_request_rejected: 'رفض Manus الطلب؛ قد يتجاوز طول المطالبة الحد المسموح أو يحتوي على تنسيق غير صالح.',
      manus_upstream_error: 'تعذر إنشاء مهمة Manus Lite حالياً.',
      manus_service_unavailable: 'تعذر الاتصال بخدمة Manus حالياً.',
      manus_invalid_response: 'أعاد Manus استجابة غير متوقعة.',
      manus_task_registry_failed: 'تعذر حفظ حالة مهمة Manus بأمان؛ تحقق من Cloudflare KV قبل إعادة المحاولة.',
      manus_task_not_found: 'انتهت صلاحية مهمة Manus أو لم تعد متاحة لهذا الحساب.',
      manus_status_unavailable: 'تعذر جلب حالة مهمة Manus حالياً.',
    };
    const code = typeof data.error === 'string' ? data.error : '';
    throw new Error(errors[code] || 'تعذر تنفيذ الطلب الآمن.');
  }
  return data;
}

export const workerAI: WorkerAIClient = {
  configured,
  get manusConfigured() { return manusConfigured; },
  baseUrl: configured ? baseUrl : null,
  async generate(input) {
    const data = await request('/api/generate', {
      method: 'POST',
      body: JSON.stringify({
        systemPrompt: input.systemPrompt,
        userPrompt: input.userPrompt,
        jsonMode: input.jsonMode === true,
        ...(input.model ? { model: input.model } : {}),
      }),
    }) as { text?: unknown };
    if (typeof data.text !== 'string' || !data.text.trim()) throw new Error('لم يُرجع الخادم الآمن محتوى صالحاً.');
    return data.text;
  },
  async generateManus(input) {
    if (!configured) throw new Error('الخادم الآمن غير مضبوط في إعدادات البناء بعد.');
    const created = await request('/api/manus/create', {
      method: 'POST',
      body: JSON.stringify({ systemPrompt: input.systemPrompt, userPrompt: input.userPrompt }),
    }) as { jobId?: unknown };
    if (typeof created.jobId !== 'string' || !created.jobId) throw new Error('لم يُرجع الخادم معرّف مهمة Manus صالحاً.');
    const onProgress = input.onProgress;
    onProgress?.('أُنشئت مهمة Manus Lite؛ يجري توليد المقال في الخلفية…');
    const startedAt = Date.now();
    const deadline = startedAt + MANUS_TASK_TIMEOUT_MS;
    while (Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, MANUS_POLL_INTERVAL_MS));
      const status = await request(`/api/manus/status?job_id=${encodeURIComponent(created.jobId)}`, { method: 'GET' }) as {
        status?: unknown;
        text?: unknown;
      };
      if (status.status === 'completed' && typeof status.text === 'string' && status.text.trim()) return status.text;
      if (status.status === 'failed') throw new Error('انتهت مهمة Manus دون نتيجة صالحة؛ راجع سجل المهام في حساب Manus.');
      if (status.status === 'waiting') throw new Error('توقفت مهمة Manus بانتظار تفاعل؛ افتحها من حساب Manus ثم أعد التوليد.');
      if (status.status !== 'running') throw new Error('أعاد الخادم حالة غير معروفة لمهمة Manus.');
      const minutes = Math.floor((Date.now() - startedAt) / 60_000);
      onProgress?.(`Manus Lite يعمل على المقال… مضت ${minutes} دقيقة.`);
    }
    throw new Error('استغرقت مهمة Manus أكثر من 15 دقيقة؛ قد يستمر تنفيذها في حساب Manus، فتحقق من سجل المهام قبل إعادة المحاولة.');
  },
  async adminStatus() {
    const result = await request('/api/admin/status', { method: 'GET' }) as {
      authenticated: boolean; email: string; manusConfigured: boolean; providerConfigured: boolean; modelConfigured: boolean; settingsReady: boolean;
      allowedModels: string[]; currentModel: string;
    };
    manusConfigured = result.manusConfigured === true;
    return result;
  },
  async saveModel(model) {
    await request('/api/admin/settings', { method: 'POST', body: JSON.stringify({ model }) });
  },
};
