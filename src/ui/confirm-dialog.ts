export type ConfirmIntent = 'primary' | 'warning' | 'danger';

export interface ConfirmDialogOptions {
  message: string;
  title?: string;
  confirmLabel?: string;
  cancelLabel?: string;
  intent?: ConfirmIntent;
}

interface ConfirmRequest {
  options: ConfirmDialogOptions;
  resolve: (confirmed: boolean) => void;
}

const queue: ConfirmRequest[] = [];
let activeRequest: ConfirmRequest | null = null;
let installed = false;

const confirmSheet = (): HTMLElement | null => document.getElementById('confirmSheet');
const isOpen = (): boolean => !!confirmSheet()?.classList.contains('show');
const translate = (text: string): string => {
  const i18n = (window as any).modweebI18n;
  return typeof i18n?.translate === 'function' ? i18n.translate(text) || text : text;
};

function settle(request: ConfirmRequest, confirmed: boolean): void {
  if (activeRequest !== request) return;
  activeRequest = null;
  request.resolve(confirmed);
  window.setTimeout(showNext, 0);
}

function showNext(): void {
  if (activeRequest || queue.length === 0) return;
  const request = queue.shift()!;
  const show = (window as any).showConfirmPopup;
  if (typeof show !== 'function' || !confirmSheet()) {
    console.error('The in-app confirmation dialog is unavailable.');
    request.resolve(false);
    window.setTimeout(showNext, 0);
    return;
  }

  activeRequest = request;
  const { options } = request;
  try {
    show(
      translate(options.message),
      () => settle(request, true),
      () => settle(request, false),
      translate(options.confirmLabel || 'موافق'),
      translate(options.cancelLabel || 'إلغاء'),
      translate(options.title || 'تأكيد العملية'),
      options.intent || 'primary',
    );
    window.requestAnimationFrame(() => {
      if (activeRequest === request && isOpen()) {
        document.getElementById('confirmCancelBtn')?.focus({ preventScroll: true });
      }
    });
  } catch (error) {
    console.error('Unable to open the in-app confirmation dialog.', error);
    settle(request, false);
  }
}

export function installConfirmDialog(): void {
  if (installed) return;
  installed = true;

  window.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape' || !activeRequest || !isOpen()) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    const close = (window as any).closeConfirmSheet;
    if (typeof close === 'function') close(false);
    if (activeRequest) settle(activeRequest, false);
  }, true);

  window.addEventListener('click', (event) => {
    if (!activeRequest || !isOpen()) return;
    const target = event.target;
    if (!(target instanceof Element) || !target.closest('#aiOverlay.active, #genericOverlay.active, .ai-overlay.active')) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    const close = (window as any).closeConfirmSheet;
    if (typeof close === 'function') close(false);
    if (activeRequest) settle(activeRequest, false);
  }, true);

  const sheet = confirmSheet();
  if (sheet && typeof MutationObserver !== 'undefined') {
    new MutationObserver(() => {
      const request = activeRequest;
      if (request && !isOpen()) {
        const close = (window as any).closeConfirmSheet;
        if (typeof close === 'function') close(false);
        if (activeRequest === request) settle(request, false);
      }
    }).observe(sheet, { attributes: true, attributeFilter: ['class'] });
  }
}

export function confirmInApp(options: ConfirmDialogOptions): Promise<boolean> {
  installConfirmDialog();
  return new Promise((resolve) => {
    queue.push({ options, resolve });
    showNext();
  });
}
