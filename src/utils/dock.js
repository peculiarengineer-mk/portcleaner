function setDockVisible(app, visible, { onShow } = {}) {
  if (process.platform !== 'darwin' || !app || !app.dock) {
    return;
  }

  if (visible) {
    app.dock.show();
    if (typeof onShow === 'function') {
      onShow();
    }
  } else {
    app.dock.hide();
  }
}

module.exports = {
  setDockVisible
};
