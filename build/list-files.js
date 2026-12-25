// Lists the packed app files so the uninstaller removes only those.
const fs = require('fs'), path = require('path'), root = path.join(__dirname, '..', 'dist', 'win-unpacked'), files = [], dirs = [];
(function walk(d) { for (const e of fs.readdirSync(path.join(root, d), { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) { walk(p); dirs.push(p); } else files.push(p); } })('');
const w = p => '"$INSTDIR\\' + p.split(path.sep).join('\\') + '"';
fs.writeFileSync(path.join(root, '..', 'uninstall-files.nsh'), [...files.map(f => '  Delete ' + w(f)), ...dirs.map(d => '  RMDir ' + w(d))].join('\n') + '\n');
