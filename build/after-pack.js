// Sets the app icon and version info on the Windows exe without Wine (pure JS via resedit).
'use strict';
const path = require('path');
const fs = require('fs');

exports.default = async function afterPack(ctx) {
  if (ctx.electronPlatformName !== 'win32') return;
  const RE = await import('resedit');
  const { NtExecutable, NtExecutableResource, Resource, Data } = RE;
  const name = ctx.packager.appInfo.productFilename;
  const version = ctx.packager.appInfo.version.split('.').map(n => parseInt(n, 10) || 0);
  while (version.length < 4) version.push(0);
  const exe = path.join(ctx.appOutDir, name + '.exe');

  const ne = NtExecutable.from(fs.readFileSync(exe), { ignoreCert: true });
  const res = NtExecutableResource.from(ne);

  const icon = Data.IconFile.from(fs.readFileSync(path.join(__dirname, 'icon.ico')));
  const groups = Resource.IconGroupEntry.fromEntries(res.entries);
  const gid = groups.length ? groups[0].id : 1;
  const glang = groups.length ? groups[0].lang : 1033;
  Resource.IconGroupEntry.replaceIconsForResource(res.entries, gid, glang, icon.icons.map(i => i.data));

  const vis = Resource.VersionInfo.fromEntries(res.entries);
  const vi = vis.length ? vis[0] : Resource.VersionInfo.createEmpty();
  const langs = vi.getAllLanguagesForStringValues();
  const target = langs.length ? langs : [{ lang: 1033, codepage: 1200 }];
  for (const l of target) {
    vi.setStringValues(l, {
      FileDescription: 'CCTV Storage Planner',
      ProductName: 'CCTV Storage Planner',
      CompanyName: 'CCTV Storage Planner',
      LegalCopyright: 'CCTV Storage Planner',
      InternalName: name,
      OriginalFilename: name + '.exe',
      FileVersion: version.join('.'),
      ProductVersion: version.join('.')
    });
  }
  vi.setFileVersion(...version);
  vi.setProductVersion(...version);
  vi.outputToResourceEntries(res.entries);
  res.outputResource(ne);
  fs.writeFileSync(exe, Buffer.from(ne.generate()));
  console.log('  • afterPack: icon and version info set on ' + path.basename(exe));
};
