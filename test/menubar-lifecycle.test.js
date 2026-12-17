const { describe, it, expect, beforeEach, afterEach } = require('@jest/globals');
const { setDockVisible } = require('../src/utils/dock');

describe('setDockVisible', () => {
  let originalPlatform;
  let app;

  beforeEach(() => {
    originalPlatform = process.platform;
    app = {
      dock: {
        show: jest.fn(),
        hide: jest.fn()
      }
    };
  });

  afterEach(() => {
    Object.defineProperty(process, 'platform', { value: originalPlatform, configurable: true });
  });

  it('on darwin: setDockVisible(app, true) calls app.dock.show() once and not hide', () => {
    Object.defineProperty(process, 'platform', { value: 'darwin', configurable: true });

    setDockVisible(app, true);

    expect(app.dock.show).toHaveBeenCalledTimes(1);
    expect(app.dock.hide).not.toHaveBeenCalled();
  });

  it('on darwin: setDockVisible(app, false) calls app.dock.hide() once and not show', () => {
    Object.defineProperty(process, 'platform', { value: 'darwin', configurable: true });

    setDockVisible(app, false);

    expect(app.dock.hide).toHaveBeenCalledTimes(1);
    expect(app.dock.show).not.toHaveBeenCalled();
  });

  it('on darwin: setDockVisible(app, true, { onShow }) calls onShow after show', () => {
    Object.defineProperty(process, 'platform', { value: 'darwin', configurable: true });
    const onShow = jest.fn();

    setDockVisible(app, true, { onShow });

    expect(app.dock.show).toHaveBeenCalledTimes(1);
    expect(onShow).toHaveBeenCalledTimes(1);
  });

  it('when process.platform !== "darwin": neither show nor hide is called', () => {
    Object.defineProperty(process, 'platform', { value: 'linux', configurable: true });

    setDockVisible(app, true);

    expect(app.dock.show).not.toHaveBeenCalled();
    expect(app.dock.hide).not.toHaveBeenCalled();
  });

  it('when app.dock is absent: neither show nor hide is called (no throw)', () => {
    Object.defineProperty(process, 'platform', { value: 'darwin', configurable: true });
    const appWithoutDock = {};

    expect(() => setDockVisible(appWithoutDock, true)).not.toThrow();
    expect(() => setDockVisible(appWithoutDock, false)).not.toThrow();
  });

  it('when app.dock is null: neither show nor hide is called (no throw)', () => {
    Object.defineProperty(process, 'platform', { value: 'darwin', configurable: true });
    const appWithNullDock = { dock: null };

    expect(() => setDockVisible(appWithNullDock, true)).not.toThrow();
    expect(() => setDockVisible(appWithNullDock, false)).not.toThrow();
  });
});
