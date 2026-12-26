import { app, session, shell, type BrowserWindow } from 'electron';

export interface NetworkBlockStats {
  blockedUrls: string[];
}

export function buildContentSecurityPolicy(isDev: boolean, devOrigin?: string): string {
  const scriptSrc = isDev && devOrigin ? `'self' 'unsafe-inline' ${devOrigin}` : `'self'`;
  const connectSrc =
    isDev && devOrigin
      ? `'self' app-book: blob: data: ${devOrigin} ws://localhost:* ws://127.0.0.1:*`
      : `'self' app-book: blob: data:`;

  return [
    `default-src 'self'`,
    `script-src ${scriptSrc}`,
    `style-src 'self' 'unsafe-inline'`,
    `frame-src blob:`,
    `worker-src 'self' blob:`,
    `connect-src ${connectSrc}`,
    `img-src 'self' blob: data: app-book:`,
    `font-src 'self' blob: data: app-book:`,
    `object-src 'none'`,
    `base-uri 'self'`
  ].join('; ');
}

export function isAllowedRendererUrl(rawUrl: string, isDev: boolean, devOrigin?: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return false;
  }

  const proto = parsed.protocol.toLowerCase();
  if (
    proto === 'app-book:' ||
    proto === 'file:' ||
    proto === 'blob:' ||
    proto === 'data:' ||
    proto === 'devtools:' ||
    proto === 'chrome-extension:'
  ) {
    return true;
  }

  if (isDev && devOrigin) {
    try {
      const devUrl = new URL(devOrigin);
      const isLocalHost =
        parsed.hostname === devUrl.hostname ||
        parsed.hostname === 'localhost' ||
        parsed.hostname === '127.0.0.1';
      if (isLocalHost && (proto === 'http:' || proto === 'ws:')) {
        return true;
      }
    } catch {
      return false;
    }
  }

  return false;
}

export function installSessionSecurity(stats?: NetworkBlockStats): void {
  const isDev = !app.isPackaged && Boolean(process.env['ELECTRON_RENDERER_URL']);
  const devOrigin = process.env['ELECTRON_RENDERER_URL'];
  const csp = buildContentSecurityPolicy(isDev, devOrigin);

  // 1. Block all outbound HTTP/HTTPS requests initiated by the renderer process
  // (e.g., remote tracking pixels, remote CSS/fonts/scripts embedded inside EPUBs).
  session.defaultSession.webRequest.onBeforeRequest((details, callback) => {
    const allowed = isAllowedRendererUrl(details.url, isDev, devOrigin);
    if (!allowed) {
      stats?.blockedUrls.push(details.url);
      callback({ cancel: true });
      return;
    }
    callback({ cancel: false });
  });

  // 2. Enforce strict CSP headers on renderer responses
  session.defaultSession.webRequest.onHeadersReceived((details, callback) => {
    const headers = { ...(details.responseHeaders ?? {}) };
    if (
      details.resourceType === 'mainFrame' ||
      details.resourceType === 'subFrame' ||
      details.url.startsWith('blob:')
    ) {
      headers['Content-Security-Policy'] = [csp];
    }
    callback({ responseHeaders: headers });
  });
}

export function hardenWindow(win: BrowserWindow): void {
  // Block any unexpected navigation away from the app shell
  win.webContents.on('will-navigate', (event, targetUrl) => {
    const isDev = !app.isPackaged && Boolean(process.env['ELECTRON_RENDERER_URL']);
    const devOrigin = process.env['ELECTRON_RENDERER_URL'];
    if (isDev && devOrigin && targetUrl.startsWith(devOrigin)) {
      return;
    }
    event.preventDefault();
  });

  // Deny all new windows; user-clicked http(s) links go through explicit IPC openExternal
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) {
      void shell.openExternal(url);
    }
    return { action: 'deny' };
  });
}
