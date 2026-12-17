// App identity, used for the User-Agent that Open Food Facts asks apps to send.

declare const __APP_VERSION__: string; // injected by vite.config.ts from package.json

export const APP_NAME = 'ReacTrack';
export const APP_VERSION = typeof __APP_VERSION__ !== 'undefined' ? __APP_VERSION__ : 'dev';

// TODO(David): replace with a real way for Open Food Facts to reach you
// (an email address or a URL). OFF's API docs ask every app to send
// "User-Agent: AppName/Version (ContactEmail)", and they may block apps
// that send a generic one. Only the native build can set this header;
// browsers don't let pages change User-Agent.
export const OFF_CONTACT = 'CONTACT-PLACEHOLDER';

export const OFF_USER_AGENT = `${APP_NAME}/${APP_VERSION} (${OFF_CONTACT})`;
