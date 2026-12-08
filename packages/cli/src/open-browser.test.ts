import { describe, expect, it } from 'vitest';
import { resolveBrowserLaunch } from './open-browser.js';

describe('resolveBrowserLaunch', () => {
  it('invokes real Google Chrome directly on macOS when Chrome is the default handler', () => {
    expect(resolveBrowserLaunch('http://127.0.0.1:7788/#token=abc', {
      platform: 'darwin',
      chromeExists: true,
      defaultHandler: 'com.google.chrome',
      realChromeRunning: false,
    })).toEqual({
      command: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
      args: ['http://127.0.0.1:7788/#token=abc'],
    });
  });

  it('falls back to macOS open for non-Chrome default browsers', () => {
    expect(resolveBrowserLaunch('http://127.0.0.1:7788/', {
      platform: 'darwin',
      chromeExists: true,
      defaultHandler: 'com.apple.Safari',
      realChromeRunning: true,
    })).toEqual({
      command: 'open',
      args: ['http://127.0.0.1:7788/'],
    });
  });

  it('honors explicit browser overrides on macOS', () => {
    expect(resolveBrowserLaunch('http://127.0.0.1:7788/', {
      platform: 'darwin',
      browser: 'Arc',
    })).toEqual({
      command: 'open',
      args: ['-a', 'Arc', 'http://127.0.0.1:7788/'],
    });
  });
});
