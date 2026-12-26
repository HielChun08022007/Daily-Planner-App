'use strict';

// Writes the app name, version and icon into the .exe. electron-builder's own step
// (signAndEditExecutable) needs the winCodeSign package, whose macOS symlinks cannot be
// extracted on Windows without Admin rights or Developer Mode.
const fs = require('fs');
const path = require('path');
const ResEdit = require('resedit');

const DISPLAY_NAME = 'Trợ Lý Học Tập';
const DEFAULT_LANG = { lang: 1033, codepage: 1200 }; // en-US, Unicode

module.exports = async function afterPack(context) {
  if (context.electronPlatformName !== 'win32') return;
  const { appInfo, projectDir } = context.packager;
  const exePath = path.join(context.appOutDir, `${appInfo.productFilename}.exe`);
  const iconPath = path.join(projectDir, 'app', 'assets', 'icons', 'icon.ico');

  const exe = ResEdit.NtExecutable.from(fs.readFileSync(exePath));
  const resources = ResEdit.NtExecutableResource.from(exe);

  const [versionInfo] = ResEdit.Resource.VersionInfo.fromEntries(resources.entries);
  const lang = versionInfo.getAllLanguagesForStringValues()[0] || DEFAULT_LANG;
  versionInfo.setFileVersion(appInfo.version, lang.lang);
  versionInfo.setProductVersion(appInfo.version, lang.lang);
  versionInfo.setStringValues(lang, {
    ProductName: DISPLAY_NAME,
    FileDescription: DISPLAY_NAME,
    CompanyName: appInfo.companyName || appInfo.productName,
    LegalCopyright: appInfo.copyright,
    InternalName: appInfo.productFilename,
    OriginalFilename: `${appInfo.productFilename}.exe`,
  });
  versionInfo.outputToResourceEntries(resources.entries);

  const icon = ResEdit.Data.IconFile.from(fs.readFileSync(iconPath));
  const [iconGroup] = ResEdit.Resource.IconGroupEntry.fromEntries(resources.entries);
  ResEdit.Resource.IconGroupEntry.replaceIconsForResource(
    resources.entries,
    iconGroup.id,
    iconGroup.lang,
    icon.icons.map((item) => item.data)
  );

  resources.outputResource(exe);
  fs.writeFileSync(exePath, Buffer.from(exe.generate()));
};
