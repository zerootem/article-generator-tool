/** UI-only enhancements; never persist data or inspect credential values. */
export function boundedFieldHeight(contentHeight: number, minHeight: number, viewportHeight: number): number {
  const cap = Math.max(minHeight, Math.min(192, viewportHeight * 0.24));
  return Math.ceil(Math.max(minHeight, Math.min(contentHeight, cap)));
}

export function modalViewportMetrics(visualHeight: number, visualTop: number, fallbackHeight: number): { height: number; top: number } {
  const fallback = Number.isFinite(fallbackHeight) && fallbackHeight > 0 ? fallbackHeight : 1;
  const height = Number.isFinite(visualHeight) && visualHeight > 0 ? visualHeight : fallback;
  const top = Number.isFinite(visualTop) && visualTop > 0 ? visualTop : 0;
  return { height: Math.round(height), top: Math.round(top) };
}

export function viewportNeedsAdaptation(visualHeight: number, layoutHeight: number, visualTop: number, screenHeight: number, mobileKeyboardFocus: boolean): boolean {
  if (Number.isFinite(visualTop) && visualTop > 1) return true;
  if (Number.isFinite(visualHeight) && Number.isFinite(layoutHeight) && layoutHeight - visualHeight > 80) return true;
  return mobileKeyboardFocus && Number.isFinite(screenHeight) && screenHeight > 0 && Number.isFinite(visualHeight) && visualHeight < screenHeight * 0.78;
}

/** Returns the focusable index to wrap to, or null when native Tab order can continue. */
export function tabCycleIndex(count: number, activeIndex: number, shiftKey: boolean): number | null {
  if (count <= 0) return null;
  if (activeIndex < 0) return shiftKey ? count - 1 : 0;
  if (shiftKey && activeIndex === 0) return count - 1;
  if (!shiftKey && activeIndex === count - 1) return 0;
  return null;
}

const shortLabels: Record<string, string> = {
  'رجوع للتوليد': 'رجوع',
  'العودة للنشر': 'رجوع',
  'قفل الجلسة': 'قفل',
  'اختبار الاتصال': 'اختبار',
  'حفظ مشفَّر': 'حفظ',
  'حفظ مشفّر': 'حفظ',
  'تحديث كتالوج النماذج': 'تحديث النماذج',
  'التحقق من إعداد الخادم': 'فحص الخادم',
  'تطبيق المحدد كتصنيفات': 'تطبيق التصنيفات',
  'إنشاء كلمة المرور': 'إنشاء القفل',
};

export function installModalDensity(): void {
  let scheduled = false;
  let lastActiveSheet: HTMLElement | null = null;
  let returnFocus: HTMLElement | null = null;
  const activeSheet = (): HTMLElement | null => {
    const openSheets = document.querySelectorAll<HTMLElement>('.ai-bottom-sheet.show, .bb-sheet.show');
    return openSheets.length ? openSheets[openSheets.length - 1] : null;
  };
  const syncModalViewport = () => {
    const root = document.documentElement;
    const sheet = activeSheet();
    const viewport = window.visualViewport;
    if (!sheet || !viewport) {
      root.classList.remove('mw-visual-viewport-active');
      return;
    }
    const activeElement = document.activeElement;
    const editableFocus = activeElement instanceof HTMLElement && sheet.contains(activeElement) && activeElement.matches('input:not([type="hidden"]),textarea,select,[contenteditable="true"]');
    const mobileKeyboardFocus = !!editableFocus && typeof window.matchMedia === 'function' && window.matchMedia('(pointer: coarse) and (max-width: 700px)').matches;
    if (!viewportNeedsAdaptation(viewport.height, window.innerHeight, viewport.offsetTop, window.screen?.height || 0, mobileKeyboardFocus)) {
      root.classList.remove('mw-visual-viewport-active');
      return;
    }
    const metrics = modalViewportMetrics(viewport.height, viewport.offsetTop, window.innerHeight);
    root.style.setProperty('--mw-visible-viewport-height', `${metrics.height}px`);
    root.style.setProperty('--mw-visible-viewport-top', `${metrics.top}px`);
    root.classList.add('mw-visual-viewport-active');
  };
  const focusDialogHeading = (sheet: HTMLElement) => {
    const target = sheet.querySelector<HTMLElement>('.sheet-header h3') || sheet;
    if (!target.hasAttribute('tabindex')) target.tabIndex = -1;
    target.focus({ preventScroll: true });
  };
  const syncDialogFocus = () => {
    const next = activeSheet();
    if (next === lastActiveSheet) return;
    const previous = lastActiveSheet;
    if (!previous && next) {
      const focused = document.activeElement;
      returnFocus = focused instanceof HTMLElement && focused !== document.body && !next.contains(focused) ? focused : null;
    }
    lastActiveSheet = next;
    if (next) {
      focusDialogHeading(next);
    } else if (previous) {
      const restore = returnFocus;
      returnFocus = null;
      if (restore?.isConnected && !restore.hasAttribute('disabled')) restore.focus({ preventScroll: true });
    }
  };
  const handleDialogKeys = (event: KeyboardEvent) => {
    const sheet = activeSheet();
    if (!sheet) return;
    if (event.key === 'Escape' && !event.isComposing) {
      if (sheet.id === 'unifiedElementSheet' && sheet.querySelector('.unified-menu.open')) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      if (sheet.id === 'unifiedElementSheet') {
        (window as Window & { modweebShowStatus?: (message: string, duration?: number) => void }).modweebShowStatus?.('احفظ العنصر أو استخدم «إلغاء» لإغلاقه دون حفظ التغييرات');
        return;
      }
      const closeButton = sheet.querySelector<HTMLButtonElement>('.sheet-close-btn:not(:disabled)');
      if (closeButton) {
        closeButton.click();
        return;
      }
      const appWindow = window as Window & { closeSheet?: (id: string) => void; closeAllSheets?: () => void };
      if (appWindow.closeSheet && sheet.id) appWindow.closeSheet(sheet.id);
      else if (appWindow.closeAllSheets) appWindow.closeAllSheets();
      else sheet.classList.remove('show');
      return;
    }
    if (event.key !== 'Tab') return;
    const selector = 'a[href], area[href], button:not(:disabled), input:not(:disabled):not([type="hidden"]), select:not(:disabled), textarea:not(:disabled), summary, [contenteditable="true"], [tabindex]:not([tabindex="-1"])';
    const focusable = Array.from(sheet.querySelectorAll<HTMLElement>(selector)).filter(element =>
      !element.closest('[hidden], [aria-hidden="true"]') && element.getClientRects().length > 0,
    );
    if (!focusable.length) {
      event.preventDefault();
      focusDialogHeading(sheet);
      return;
    }
    const index = focusable.indexOf(document.activeElement as HTMLElement);
    const wrapIndex = tabCycleIndex(focusable.length, index, event.shiftKey);
    if (wrapIndex !== null) {
      event.preventDefault();
      focusable[wrapIndex].focus();
    }
  };
  const resizeField = (field: HTMLTextAreaElement) => {
    if (!field.getClientRects().length || field.closest('[hidden]') || field.id === 'unifiedRawHTML') return;
    if (!field.classList.contains('modal-autogrow')) field.classList.add('modal-autogrow');
    const min = Number.parseFloat(getComputedStyle(field).minHeight) || 54;
    field.style.height = 'auto';
    const measured = field.scrollHeight + 2;
    const height = boundedFieldHeight(measured, min, window.visualViewport?.height || window.innerHeight);
    field.style.height = `${height}px`;
    field.style.overflowY = measured > height ? 'auto' : 'hidden';
  };
  const refresh = () => {
    scheduled = false;
    const sheets = Array.from(document.querySelectorAll<HTMLElement>('.ai-bottom-sheet'));
    const openSheets = sheets.filter(sheet => sheet.classList.contains('show'));
    const active = openSheets.length ? openSheets[openSheets.length - 1] : null;
    syncModalViewport();
    sheets.forEach(sheet => {
      const title = sheet.querySelector<HTMLElement>('.sheet-header h3');
      if (title && !title.id) title.id = `${sheet.id}Title`;
      sheet.setAttribute('role', 'dialog');
      sheet.setAttribute('aria-modal', String(sheet === active));
      sheet.setAttribute('aria-hidden', String(sheet !== active));
      if (title) sheet.setAttribute('aria-labelledby', title.id);
      sheet.querySelectorAll<HTMLButtonElement>('button').forEach(button => {
        if (button.classList.contains('sheet-close-btn')) {
          button.setAttribute('aria-label', 'إغلاق النافذة');
          button.title = 'إغلاق';
        }
        const label = button.textContent?.trim() || '';
        const replacement = shortLabels[label];
        if (replacement) {
          if (!button.hasAttribute('aria-label')) button.setAttribute('aria-label', label);
          if (!button.title) button.title = label;
          const span = button.querySelector('span');
          if (span) span.textContent = replacement;
          else if (!button.querySelector('svg')) button.textContent = replacement;
        }
        if (!button.hasAttribute('aria-label') && !button.textContent?.trim() && button.querySelector('svg')) {
          button.setAttribute('aria-label', button.title || (button.classList.contains('danger') ? 'حذف العنصر' : 'إجراء'));
        }
        button.querySelectorAll('svg').forEach(svg => svg.setAttribute('aria-hidden', 'true'));
      });
      sheet.querySelectorAll<HTMLButtonElement>('.writing-mode-btn').forEach(button => {
        button.setAttribute('aria-pressed', String(button.classList.contains('active')));
      });
      if (sheet.classList.contains('show')) sheet.querySelectorAll<HTMLTextAreaElement>('textarea').forEach(resizeField);
      sheet.querySelectorAll<HTMLElement>('.tmpl-card, .export-card').forEach(card => {
        card.setAttribute('role', 'button');
        card.tabIndex = 0;
      });
    });
    syncDialogFocus();
  };
  const schedule = () => {
    if (scheduled) return;
    scheduled = true;
    requestAnimationFrame(refresh);
  };
  const handleViewportChange = () => {
    syncModalViewport();
    schedule();
  };
  document.addEventListener('input', event => {
    const target = event.target;
    if (target instanceof HTMLTextAreaElement && target.closest('.ai-bottom-sheet')) resizeField(target);
  });
  document.addEventListener('keydown', event => {
    if (event.key !== 'Enter' && event.key !== ' ') return;
    const target = event.target;
    if (!(target instanceof HTMLElement) || !target.matches('.tmpl-card, .export-card')) return;
    event.preventDefault();
    target.click();
  });
  document.addEventListener('keydown', handleDialogKeys, true);
  new MutationObserver(schedule).observe(document.body, {
    subtree: true, childList: true, attributes: true,
    attributeFilter: ['class', 'hidden', 'open'],
  });
  window.addEventListener('resize', handleViewportChange);
  window.visualViewport?.addEventListener('resize', handleViewportChange);
  window.visualViewport?.addEventListener('scroll', handleViewportChange);
  window.addEventListener('modweebSheetOpened', handleViewportChange);
  refresh();
}
