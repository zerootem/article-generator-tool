/* محرك صور موحد: يحاول Manus ثم Puter (عند تسجيل الدخول) ثم المحرك المجاني المدمج.
   يعيد رابط صورة قابلًا للعرض فقط بعد التحقق من تحميله فعليًا. */
const w = typeof window !== 'undefined' ? (window as any) : {} as any;
const t = (text: string): string => w.modweebI18n?.translate?.(text) || text;

export type ImageEngine = 'manus' | 'puter' | 'free';
export interface ImageEngineResult { source: string; engine: ImageEngine }
export interface ImageEngineOptions { prompt: string; ratio: string; includeManus?: boolean }

export function ratioSize(ratio: string): { width: number; height: number } {
  const [rw, rh] = String(ratio || '16:9').split(':').map((part) => Number(part));
  const width = 1024;
  const base = rw > 0 && rh > 0 ? rh / rw : 9 / 16;
  return { width, height: Math.max(256, Math.round(width * base)) };
}

export function pollinationsImageUrl(prompt: string, ratio: string): string {
  const { width, height } = ratioSize(ratio);
  const seed = Math.floor(Math.random() * 1_000_000_000);
  return `https://image.pollinations.ai/prompt/${encodeURIComponent(prompt.slice(0, 480))}?width=${width}&height=${height}&seed=${seed}&nologo=true&model=flux`;
}

export function isImageSource(source: string): boolean {
  return /^https:\/\/\S+$/i.test(source) || /^data:image\/[a-z+]+;base64,[a-z0-9+/=]+$/i.test(source) || /^blob:https?:\/\/\S+$/i.test(source);
}

function withTimeout<T>(promise: Promise<T>, ms: number, message: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(message)), ms);
    promise.then((value) => { clearTimeout(timer); resolve(value); }, (error) => { clearTimeout(timer); reject(error); });
  });
}

function preloadImage(source: string, timeoutMs = 75_000): Promise<string> {
  if (!/^https:/i.test(source)) return Promise.resolve(source);
  return new Promise((resolve, reject) => {
    const image = new Image();
    const timer = setTimeout(() => { image.onload = image.onerror = null; image.src = ''; reject(new Error(t('تأخر تحميل الصورة أكثر من اللازم.'))); }, timeoutMs);
    image.onload = () => { clearTimeout(timer); resolve(source); };
    image.onerror = () => { clearTimeout(timer); reject(new Error(t('تعذر تحميل الصورة الناتجة.'))); };
    image.src = source;
  });
}

async function puterSignedIn(): Promise<boolean> {
  const puter = w.puter;
  if (!puter?.ai?.txt2img) return false;
  if (!puter?.auth?.isSignedIn) return false;
  try { return !!(await withTimeout(Promise.resolve(puter.auth.isSignedIn()), 8_000, t('تعذر التحقق من جلسة Puter.'))); } catch { return false; }
}

export async function generateImageSource(options: ImageEngineOptions): Promise<ImageEngineResult> {
  const prompt = String(options.prompt || '').trim().slice(0, 500);
  if (!prompt) throw new Error(t('اكتب وصفًا للصورة أولاً.'));
  const ratio = options.ratio || '16:9';
  const attempts: Array<{ engine: ImageEngine; run: () => Promise<string> }> = [];

  if (options.includeManus) {
    attempts.push({
      engine: 'manus',
      run: async () => {
        const worker = w.modweebWorkerAI;
        if (!worker?.configured || typeof worker.generateManusResult !== 'function') throw new Error(t('خادم Manus غير مضبوط.'));
        const result = await worker.generateManusResult({
          systemPrompt: 'أعد رابط صورة مباشرًا فقط. لا تذكر مسارات ملفات محلية ولا وصفًا نصيًا.',
          userPrompt: `Create one original image (${ratio}) for: ${prompt}. Return the public image URL only.`,
          taskType: 'image',
          jsonMode: false,
        });
        const candidate = (result.images || []).map((item: any) => String(item?.url || '')).find((url: string) => /^https:\/\//i.test(url)) || '';
        if (!candidate) throw new Error(t('لم تُرجع مهمة Manus رابط صورة صالحًا.'));
        return candidate;
      },
    });
  }

  if (await puterSignedIn()) {
    attempts.push({
      engine: 'puter',
      run: async () => {
        const model = (document.getElementById('aiImageModel') as HTMLSelectElement | null)?.value || 'gpt-image-2.6-flare';
        const image = await w.puter.ai.txt2img(
          `Create an original image based only on this description: ${prompt}. ${ratio} composition. No text, logos, watermarks, or fake interface screenshots.`,
          { model, aspect_ratio: ratio },
        );
        const raw = typeof image === 'string' ? image : String(image?.src || '');
        if (!isImageSource(raw)) throw new Error(t('لم يُرجع محرك Puter رابط صورة صالحًا.'));
        return raw;
      },
    });
  }

  attempts.push({ engine: 'free', run: async () => pollinationsImageUrl(prompt, ratio) });

  const failures: string[] = [];
  for (const attempt of attempts) {
    try {
      const raw = await withTimeout(attempt.run(), attempt.engine === 'free' ? 90_000 : 60_000, t('لم يستجب محرك الصور في الوقت المتوقع.'));
      if (!isImageSource(raw)) throw new Error(t('مصدر الصورة غير صالح.'));
      const source = await preloadImage(raw);
      return { source, engine: attempt.engine };
    } catch (error) {
      failures.push(error instanceof Error ? error.message : t('خطأ غير معروف'));
    }
  }
  throw new Error(failures[failures.length - 1] || t('تعذر إنشاء الصورة.'));
}
