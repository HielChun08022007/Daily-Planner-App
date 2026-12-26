'use strict';

const path = require('path');
const { Menu, Tray, nativeImage } = require('electron');

const APP_TITLE = 'Trợ Lý Học Tập';

function loadTrayIcon(iconPath) {
  const icon = nativeImage.createFromPath(iconPath);
  if (!icon.isEmpty()) return icon;
  console.warn('[tray] could not load icon, falling back to PNG:', iconPath);
  // Still empty if the PNG is missing too: Tray accepts that and shows a blank icon
  return nativeImage.createFromPath(path.join(path.dirname(iconPath), 'icon16.png'));
}

function buildTooltip({ overdueCount = 0, pendingCount = 0 } = {}) {
  const parts = [];
  if (overdueCount > 0) parts.push(`${overdueCount} quá hạn`);
  if (pendingCount > 0) parts.push(`${pendingCount} việc chờ`);
  return parts.length > 0 ? `${APP_TITLE} — ${parts.join(', ')}` : APP_TITLE;
}

function createAppTray({ iconPath, onShowWindow, onNavigate, onTestNotification, onQuit }) {
  const tray = new Tray(loadTrayIcon(iconPath));

  tray.setToolTip(APP_TITLE);
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: 'Mở Trợ Lý Học Tập', click: () => onShowWindow() },
    { label: 'Nhắc việc', click: () => onNavigate('#tasks') },
    { label: 'Kế hoạch', click: () => onNavigate('#planner') },
    { label: 'Chi tiêu', click: () => onNavigate('#expenses') },
    { label: 'Lịch học', click: () => onNavigate('#schedule') },
    { type: 'separator' },
    { label: 'Gửi thông báo thử', click: () => onTestNotification() },
    { type: 'separator' },
    { label: 'Thoát hẳn', click: () => onQuit() },
  ]));
  tray.on('click', () => onShowWindow());

  return {
    updateCounts(counts) {
      if (!tray.isDestroyed()) tray.setToolTip(buildTooltip(counts));
    },
    destroy() {
      if (!tray.isDestroyed()) tray.destroy();
    },
  };
}

module.exports = { createAppTray };
